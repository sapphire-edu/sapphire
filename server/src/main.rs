mod api;
mod auth;
mod calendars;
mod classes;
mod db;
mod flags;
mod friends;
mod invitations;
mod limit;
mod profile;
mod study;

use std::{convert::Infallible, env, fs, net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderName, HeaderValue, Method, StatusCode, header},
    middleware,
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{delete, get, post, put},
};
use futures_util::stream;
use tokio::{sync::broadcast, time::Instant};
use tower_http::{
    compression::{
        CompressionLayer, CompressionLevel,
        predicate::{NotForContentType, Predicate, SizeAbove},
    },
    cors::CorsLayer,
    set_header::SetResponseHeaderLayer,
};

use auth::{Clerk, User};
use db::Database;
use flags::Flags;
use limit::Limiter;

#[derive(Clone)]
struct App {
    db: Database,
    clerk: Arc<Clerk>,
    changes: broadcast::Sender<&'static str>,
    limiter: Limiter,
    flags: Flags,
}

#[derive(Debug)]
struct Error(StatusCode, Option<u64>);
type Result<T> = std::result::Result<T, Error>;

impl Error {
    fn new(status: StatusCode) -> Self {
        Self(status, None)
    }

    /// A throttled request; the seconds to wait travel in `Retry-After`.
    fn limited(retry: Duration) -> Self {
        Self(
            StatusCode::TOO_MANY_REQUESTS,
            Some(retry.as_secs_f64().ceil().max(1.0) as u64),
        )
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let Self(status, retry_after) = self;
        let mut response = (
            status,
            status.canonical_reason().unwrap_or("Request failed"),
        )
            .into_response();
        if let Some(seconds) = retry_after {
            let headers = response.headers_mut();
            headers.insert(header::RETRY_AFTER, HeaderValue::from(seconds));
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
        }
        response
    }
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        eprintln!("SQLite: {error}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR)
    }
}

async fn events(State(app): State<App>, user: User) -> impl IntoResponse {
    // Send invalidations, not student records. Reconnect with a fresh bearer token at expiry.
    let changes = app.changes.subscribe();
    let lifetime = user
        .expires
        .saturating_sub(jsonwebtoken::get_current_timestamp());
    let deadline = Instant::now() + Duration::from_secs(lifetime);
    let events = stream::unfold((changes, true), move |(mut rx, first)| async move {
        if Instant::now() >= deadline {
            return None;
        }
        let change = if first {
            "refresh" // Includes any writes made while disconnected.
        } else {
            match tokio::time::timeout_at(deadline, rx.recv()).await {
                Ok(Ok(change)) => change,
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => "refresh",
                _ => return None,
            }
        };
        Some((
            Ok::<_, Infallible>(Event::default().data(change)),
            (rx, false),
        ))
    });
    (
        [(header::CACHE_CONTROL, "private, no-store, no-transform")],
        Sse::new(events).keep_alive(KeepAlive::new().interval(Duration::from_secs(10))),
    )
}

fn router(app: App, origin: HeaderValue) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(origin)
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::IF_MATCH,
        ]);
    Router::new()
        .route("/me", get(api::me))
        .route("/study", get(study::get).post(study::change))
        .route(
            "/me/data",
            get(api::get_data)
                .put(api::save_data)
                .delete(api::delete_data),
        )
        .route(
            "/me/profile",
            get(profile::get_profile).put(profile::save_profile),
        )
        .route("/me/badges", put(profile::save_badges))
        .route("/leaderboard", get(api::list_marks))
        .route(
            "/leaderboard/{id}",
            get(api::get_mark)
                .put(api::save_mark)
                .delete(api::delete_mark),
        )
        .route("/friends", get(friends::list).post(friends::request))
        .route("/classes", get(classes::list).put(classes::share).post(classes::confirm))
        .route("/calendars", get(calendars::list).post(calendars::create))
        .route("/calendars/{id}", get(calendars::detail).post(calendars::change))
        .route("/assessment-shares", get(invitations::list).post(invitations::send))
        .route("/assessment-shares/{id}", delete(invitations::resolve))
        .route("/friends/{username}", delete(friends::remove))
        .route("/friends/{username}/accept", post(friends::accept))
        .route("/friends/{username}/decline", post(friends::decline))
        .route("/friends/{username}/block", put(friends::block).delete(friends::unblock))
        .route("/presence", put(api::heartbeat).get(api::list_presence))
        .route("/schedules", get(api::schedules))
        .route("/events", get(events))
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024))
        // Inside the header layers, so a 429 carries the same security headers as any other reply.
        .layer(middleware::from_fn_with_state(app.clone(), limit::throttle))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        ))
        // The API answers JSON only, so nothing it sends may load a document or be framed.
        .layer(SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static("content-security-policy"),
            HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static("referrer-policy"),
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static("strict-transport-security"),
            HeaderValue::from_static("max-age=31536000"),
        ))
        .layer(
            // Gradebooks are large JSON and compress ~10x; small bodies and the SSE stream
            // are left alone so keep-alive events are never buffered.
            CompressionLayer::new()
                .quality(CompressionLevel::Fastest)
                .compress_when(SizeAbove::new(1024).and(NotForContentType::SSE)),
        )
        .layer(cors)
        .with_state(app)
}

/// Presence rows are written by the heartbeat and by nothing else, so a tab that closes or a lid
/// that shuts would leak its row forever. Expire them instead of chasing every disconnect path:
/// the SSE stream also ends on token expiry, which is not a disconnect at all.
async fn sweep_presence(db: Database) {
    let mut tick = tokio::time::interval(Duration::from_secs(api::PRESENCE_SWEEP_SECONDS));
    loop {
        tick.tick().await;
        match api::prune_presence(&db).await {
            Ok(0) => {}
            Ok(removed) => eprintln!("Pruned {removed} stale presence rows"),
            Err(error) => eprintln!("Presence sweep failed: {error:?}"),
        }
    }
}

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let origin = env::var("SAPPHIRE_WEB_ORIGIN")?;
    let clerk = Clerk::new(
        env::var("CLERK_ISSUER")?,
        origin.clone(),
        &fs::read(env::var("CLERK_JWT_KEY_FILE")?)?,
    )?;
    let app = App {
        db: Database::open(std::path::Path::new(&env::var("SAPPHIRE_DB")?))?,
        clerk: Arc::new(clerk),
        changes: broadcast::channel(64).0,
        limiter: Limiter::from_env()?,
        flags: Flags::from_env()?,
    };
    let address: SocketAddr = env::var("SAPPHIRE_LISTEN")
        .unwrap_or_else(|_| "127.0.0.1:8080".into())
        .parse()?;
    tokio::spawn(sweep_presence(app.db.clone()));
    let listener = tokio::net::TcpListener::bind(address).await?;
    eprintln!("Sapphire API listening on {}", listener.local_addr()?);
    axum::serve(listener, router(app, origin.parse()?)).await?;
    Ok(())
}

#[cfg(test)]
mod tests;
