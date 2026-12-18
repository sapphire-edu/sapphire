// Coarse per-IP token buckets for the whole API. They live in this process: no extra service,
// no new dependency, and a rejected request costs one map lookup.
//
// Requests carrying a bearer token share the generous bucket, because a shared school or carrier
// NAT puts a whole classroom behind one address and a lesson must never be cut off. Requests with
// no credentials have no legitimate high-volume use, so they get the small bucket.
//
// Buckets refill continuously rather than resetting on a window boundary, so a client that is
// throttled recovers as soon as it slows down, and bursts spread across a minute are not merged.

use std::{
    collections::HashMap,
    io,
    net::{IpAddr, Ipv4Addr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};

use crate::App;

/// Cloudflare sets this at the edge and drops any copy the client sends, and only the tunnel can
/// reach this service. A request without it is local (the deploy readiness check, for instance).
const CLIENT_IP_HEADER: &str = "cf-connecting-ip";

/// Enough for a burst and any idle client; past this, full buckets are dropped instead.
pub(crate) const MAX_TRACKED: usize = 4096;

/// Burst is this many seconds of the class's rate.
const BURST_SECONDS: f64 = 30.0;

const UNAUTHENTICATED_PER_MINUTE: f64 = 60.0;
const AUTHENTICATED_PER_MINUTE: f64 = 1200.0;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Class {
    Unauthenticated,
    Authenticated,
}

struct Bucket {
    tokens: f64,
    updated: Instant,
}

#[derive(Clone)]
pub(crate) struct Limiter {
    unauthenticated_per_second: f64,
    authenticated_per_second: f64,
    buckets: Arc<Mutex<HashMap<(IpAddr, Class), Bucket>>>,
}

impl Limiter {
    pub(crate) fn new(unauthenticated_per_minute: f64, authenticated_per_minute: f64) -> Self {
        Self {
            unauthenticated_per_second: unauthenticated_per_minute / 60.0,
            authenticated_per_second: authenticated_per_minute / 60.0,
            buckets: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// The rates are operational knobs (the benchmark raises them); the defaults are the policy.
    pub(crate) fn from_env() -> io::Result<Self> {
        let rate = |name: &str, default: f64| match std::env::var(name) {
            Ok(value) => match value.trim().parse::<f64>() {
                Ok(per_minute) if per_minute > 0.0 && per_minute.is_finite() => Ok(per_minute),
                _ => Err(io::Error::other(format!(
                    "{name} must be a positive number of requests per minute"
                ))),
            },
            Err(_) => Ok(default),
        };
        Ok(Self::new(
            rate(
                "SAPPHIRE_UNAUTHENTICATED_PER_MINUTE",
                UNAUTHENTICATED_PER_MINUTE,
            )?,
            rate(
                "SAPPHIRE_AUTHENTICATED_PER_MINUTE",
                AUTHENTICATED_PER_MINUTE,
            )?,
        ))
    }

    fn rate(&self, class: Class) -> f64 {
        match class {
            Class::Unauthenticated => self.unauthenticated_per_second,
            Class::Authenticated => self.authenticated_per_second,
        }
    }

    /// `None` lets the request through; otherwise this is how long until it would be served.
    pub(crate) fn check(&self, ip: IpAddr, class: Class, now: Instant) -> Option<Duration> {
        let rate = self.rate(class);
        let capacity = rate * BURST_SECONDS;
        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if buckets.len() >= MAX_TRACKED {
            // A bucket refilled to capacity is identical to an absent one, so dropping it is free.
            buckets.retain(|&(_, class), bucket| {
                let rate = self.rate(class);
                bucket.tokens + now.saturating_duration_since(bucket.updated).as_secs_f64() * rate
                    < rate * BURST_SECONDS
            });
            if buckets.len() >= MAX_TRACKED {
                // An address flood still filling buckets: bounded memory is worth a coarse reset,
                // and every client keeps its own burst either way.
                buckets.clear();
            }
        }
        let bucket = buckets.entry((ip, class)).or_insert(Bucket {
            tokens: capacity,
            updated: now,
        });
        let elapsed = now.saturating_duration_since(bucket.updated).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * rate).min(capacity);
        bucket.updated = now;
        if bucket.tokens < 1.0 {
            return Some(Duration::from_secs_f64((1.0 - bucket.tokens) / rate));
        }
        bucket.tokens -= 1.0;
        None
    }
}

pub(crate) async fn throttle(State(app): State<App>, request: Request, next: Next) -> Response {
    // Preflights are answered by the CORS layer and do no work worth counting.
    if request.method() == Method::OPTIONS {
        return next.run(request).await;
    }
    let class = if request.headers().contains_key(header::AUTHORIZATION) {
        Class::Authenticated
    } else {
        Class::Unauthenticated
    };
    let Some(retry) = app
        .limiter
        .check(client_ip(request.headers()), class, Instant::now())
    else {
        return next.run(request).await;
    };
    let seconds = retry.as_secs_f64().ceil().max(1.0) as u64;
    let mut response = (StatusCode::TOO_MANY_REQUESTS, "Too many requests").into_response();
    let headers = response.headers_mut();
    headers.insert(header::RETRY_AFTER, HeaderValue::from(seconds));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    response
}

#[cfg(test)]
impl Limiter {
    pub(crate) fn tracked(&self) -> usize {
        self.buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len()
    }
}

fn client_ip(headers: &HeaderMap) -> IpAddr {
    headers
        .get(CLIENT_IP_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST))
}
