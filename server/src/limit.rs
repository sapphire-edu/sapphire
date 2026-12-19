// Coarse token buckets for the whole API. They live in this process: no extra service, no new
// dependency, and a rejected request costs one map lookup.
//
// Two tiers, because a school or carrier NAT puts a whole classroom behind one address:
//
// - Signed-in traffic is limited per account (small bucket) and per client address (large
//   ceiling). The ceiling has to cover the presence fanout in js/presence.js: every client sends a
//   heartbeat every 25 s, every heartbeat is broadcast to every subscriber app-wide, and each
//   subscriber refetches the whole presence list after a 200 ms debounce. One address therefore
//   carries about (devices here x friends active app-wide x pages)/25 requests a second: 30
//   students with 60 people online is ~72/s, and it grows with the user base, not with the room.
// - Requests with no credentials have no legitimate high-volume use, so they get a small bucket. A
//   bearer token that fails verification gets a middle one: generous enough for a classroom whose
//   tokens all expired at once during a Clerk wobble, tight enough that junk headers are useless.
//
// Buckets refill continuously rather than resetting on a window boundary, so a client that is
// throttled recovers as soon as it slows down, and bursts spread across a minute are not merged.

use std::{
    collections::HashMap,
    hash::Hash,
    io,
    net::{IpAddr, Ipv4Addr},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use axum::{
    extract::{Request, State},
    http::{HeaderMap, Method, header},
    middleware::Next,
    response::{IntoResponse, Response},
};

use crate::App;

/// Cloudflare sets this at the edge and drops any copy the client sends, and only the tunnel can
/// reach this service. A request without it is local (the deploy readiness check, for instance).
const CLIENT_IP_HEADER: &str = "cf-connecting-ip";

/// Enough for a burst and any idle client; past this, refilled buckets are dropped instead.
pub(crate) const MAX_TRACKED: usize = 4096;

/// Burst is this many seconds of the bucket's rate.
const BURST_SECONDS: f64 = 30.0;

pub(crate) const UNAUTHENTICATED_PER_MINUTE: f64 = 60.0;
/// Ceiling for all signed-in traffic from one address, in requests per minute. A credential-less
/// flood does not reach it — that pays the bucket above, and so does a bearer token that fails
/// verification.
///
/// Sizing, from the fanout above: one address carries `devices x rows x pages / 25` requests a
/// second, where `rows` is how many presence rows are heartbeating app-wide and `pages` is
/// `rows / 100 + 1`, because `listAll` asks for another page whenever one comes back full
/// (js/backend-clerk.js) — 100 rows is already two requests per refetch. One page (at most 99 rows)
/// tops out at 118/s for 30 devices, while 100 rows takes that room to 240/s, so this ceiling binds
/// at 100 heartbeating users. At the cutover export's 14 accounts a 30-device classroom is ~17/s.
/// Raise `SAPPHIRE_AUTHENTICATED_PER_MINUTE` when a real room needs more; the per-account tier
/// below is what keeps a single client from spending it.
pub(crate) const AUTHENTICATED_PER_MINUTE: f64 = 12000.0;
/// One account, so a single client cannot spend the address ceiling on its own. A client refetches
/// `rows x pages / 25` times a second: a single page (at most 99 rows) is at most 3.96/s and cannot
/// bind, and paging starts to bind at ~125 rows. Also `SAPPHIRE_USER_PER_MINUTE`. `rows` is capped
/// by `api::PRESENCE_TTL_SECONDS`: presence rows are swept once they are five minutes old, so the
/// list counts accounts seen in the last few minutes rather than every account that ever
/// opened the app.
pub(crate) const USER_PER_MINUTE: f64 = 600.0;

pub(crate) const UNVERIFIED_PER_MINUTE: f64 = 600.0;

/// Exact-username lookups per account per minute: friend requests, accepts, declines and blocks.
/// The username space is small and guessable, so this is what makes it useless for working out
/// who has an account. Twenty a minute is far more than adding a few friends needs.
pub(crate) const LOOKUP_PER_MINUTE: f64 = 20.0;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Class {
    Unauthenticated,
    Unverified,
    Authenticated,
}

struct Bucket {
    tokens: f64,
    capacity: f64,
    per_second: f64,
    updated: Instant,
}

impl Bucket {
    fn new(per_minute: f64, now: Instant) -> Self {
        // A bucket must always be able to hold one request, whatever the configured rate is.
        let capacity = (per_minute / 60.0 * BURST_SECONDS).max(1.0);
        Self {
            tokens: capacity,
            capacity,
            per_second: per_minute / 60.0,
            updated: now,
        }
    }

    fn take(&mut self, now: Instant) -> Option<Duration> {
        let elapsed = now.saturating_duration_since(self.updated).as_secs_f64();
        self.tokens = (self.tokens + elapsed * self.per_second).min(self.capacity);
        self.updated = now;
        if self.tokens < 1.0 {
            return Some(Duration::from_secs_f64(
                (1.0 - self.tokens) / self.per_second,
            ));
        }
        self.tokens -= 1.0;
        None
    }

    /// A bucket that has refilled to capacity is indistinguishable from an absent one.
    fn refilled(&self, now: Instant) -> bool {
        self.tokens + now.saturating_duration_since(self.updated).as_secs_f64() * self.per_second
            >= self.capacity
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn evict<K: Eq + Hash>(buckets: &mut HashMap<K, Bucket>, now: Instant) {
    if buckets.len() < MAX_TRACKED {
        return;
    }
    buckets.retain(|_, bucket| !bucket.refilled(now));
    if buckets.len() >= MAX_TRACKED {
        // An address flood still filling buckets: bounded memory is worth a coarse reset, and
        // every client keeps its own burst either way.
        buckets.clear();
    }
}

#[derive(Clone)]
pub(crate) struct Limiter {
    unauthenticated_per_minute: f64,
    authenticated_per_minute: f64,
    user_per_minute: f64,
    lookup_per_minute: f64,
    addresses: Arc<Mutex<HashMap<(IpAddr, Class), Bucket>>>,
    users: Arc<Mutex<HashMap<String, Bucket>>>,
    lookups: Arc<Mutex<HashMap<String, Bucket>>>,
}

impl Limiter {
    pub(crate) fn new(
        unauthenticated_per_minute: f64,
        authenticated_per_minute: f64,
        user_per_minute: f64,
    ) -> Self {
        Self {
            unauthenticated_per_minute,
            authenticated_per_minute,
            user_per_minute,
            lookup_per_minute: LOOKUP_PER_MINUTE,
            addresses: Arc::new(Mutex::new(HashMap::new())),
            users: Arc::new(Mutex::new(HashMap::new())),
            lookups: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// The rates are operational knobs (the benchmark raises them); the defaults are the policy.
    pub(crate) fn from_env() -> io::Result<Self> {
        let rate = |name: &str, default: f64| match std::env::var(name) {
            Ok(value) => match value.trim().parse::<f64>() {
                // Below 2 per minute a bucket could not hold a single request.
                Ok(per_minute) if per_minute >= 2.0 && per_minute.is_finite() => Ok(per_minute),
                _ => Err(io::Error::other(format!(
                    "{name} must be at least 2 requests per minute"
                ))),
            },
            Err(_) => Ok(default),
        };
        let mut limiter = Self::new(
            rate(
                "SAPPHIRE_UNAUTHENTICATED_PER_MINUTE",
                UNAUTHENTICATED_PER_MINUTE,
            )?,
            rate(
                "SAPPHIRE_AUTHENTICATED_PER_MINUTE",
                AUTHENTICATED_PER_MINUTE,
            )?,
            rate("SAPPHIRE_USER_PER_MINUTE", USER_PER_MINUTE)?,
        );
        limiter.lookup_per_minute = rate("SAPPHIRE_LOOKUP_PER_MINUTE", LOOKUP_PER_MINUTE)?;
        Ok(limiter)
    }

    fn rate(&self, class: Class) -> f64 {
        match class {
            Class::Unauthenticated => self.unauthenticated_per_minute,
            Class::Unverified => UNVERIFIED_PER_MINUTE,
            Class::Authenticated => self.authenticated_per_minute,
        }
    }

    /// The address ceiling. `None` lets the request through; otherwise this is how long until it
    /// would be served.
    pub(crate) fn check(&self, ip: IpAddr, class: Class, now: Instant) -> Option<Duration> {
        let per_minute = self.rate(class);
        let mut buckets = lock(&self.addresses);
        evict(&mut buckets, now);
        buckets
            .entry((ip, class))
            .or_insert_with(|| Bucket::new(per_minute, now))
            .take(now)
    }

    /// The per-account bucket, counted only for a verified token.
    pub(crate) fn check_user(&self, id: &str, now: Instant) -> Option<Duration> {
        let mut buckets = lock(&self.users);
        evict(&mut buckets, now);
        if let Some(bucket) = buckets.get_mut(id) {
            return bucket.take(now);
        }
        let mut bucket = Bucket::new(self.user_per_minute, now);
        let outcome = bucket.take(now);
        buckets.insert(id.to_owned(), bucket);
        outcome
    }

    /// The exact-username bucket: one account cannot spend its allowance guessing names, and a
    /// classroom behind one address never shares it.
    pub(crate) fn check_lookup(&self, id: &str, now: Instant) -> Option<Duration> {
        let mut buckets = lock(&self.lookups);
        evict(&mut buckets, now);
        if let Some(bucket) = buckets.get_mut(id) {
            return bucket.take(now);
        }
        let mut bucket = Bucket::new(self.lookup_per_minute, now);
        let outcome = bucket.take(now);
        buckets.insert(id.to_owned(), bucket);
        outcome
    }

    #[cfg(test)]
    pub(crate) fn tracked(&self) -> usize {
        lock(&self.addresses).len()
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
    match app
        .limiter
        .check(client_ip(request.headers()), class, Instant::now())
    {
        None => next.run(request).await,
        Some(retry) => crate::Error::limited(retry).into_response(),
    }
}

pub(crate) fn client_ip(headers: &HeaderMap) -> IpAddr {
    headers
        .get(CLIENT_IP_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST))
}
