use std::time::Instant;

use axum::{
    extract::FromRequestParts,
    http::{StatusCode, header, request::Parts},
};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::{App, Error, Result, limit};

pub(crate) struct Clerk {
    validation: Validation,
    key: DecodingKey,
    origin: String,
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    sid: String,
    azp: String,
    exp: u64,
    sapphire_id: String,
    name: Option<String>,
    email: String,
    email_verified: bool,
    friend: Option<bool>,
    sts: Option<String>,
}

impl Clerk {
    pub(crate) fn new(
        issuer: String,
        origin: String,
        pem: &[u8],
    ) -> jsonwebtoken::errors::Result<Self> {
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(&[issuer]);
        validation.set_audience(&["sapphire-api"]);
        validation.set_required_spec_claims(&["exp", "nbf", "iss", "aud", "sub"]);
        validation.validate_nbf = true;
        validation.leeway = 0;
        Ok(Self {
            validation,
            key: DecodingKey::from_rsa_pem(pem)?,
            origin,
        })
    }

    fn verify(&self, parts: &Parts) -> Result<Claims> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|h| h.strip_prefix("Bearer "))
            .ok_or(Error::new(StatusCode::UNAUTHORIZED))?;
        let claims = decode::<Claims>(token, &self.key, &self.validation)
            .map_err(|_| Error::new(StatusCode::UNAUTHORIZED))?
            .claims;
        if claims.azp != self.origin
            || claims.sid.is_empty()
            || claims.sub.is_empty()
            || claims.sapphire_id.is_empty()
            || claims.email.is_empty()
            || claims.sts.as_deref() == Some("pending")
        {
            return Err(Error::new(StatusCode::UNAUTHORIZED));
        }
        Ok(claims)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct User {
    pub(crate) id: String,
    pub(crate) name: String,
    email: String,
    is_friend: bool,
    #[serde(skip)]
    pub(crate) expires: u64,
}

impl FromRequestParts<App> for User {
    type Rejection = Error;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        let now = Instant::now();
        let claims = match app.clerk.verify(parts) {
            Ok(claims) => claims,
            Err(error) => {
                // Presenting a bearer token that does not verify buys the signed-in address
                // ceiling at the throttle, so it also pays its own bucket here; otherwise a junk
                // header would be a cheap way into the larger allowance.
                if parts.headers.contains_key(header::AUTHORIZATION) {
                    let address = limit::client_ip(&parts.headers);
                    if let Some(retry) = app.limiter.check(address, limit::Class::Unverified, now) {
                        return Err(Error::limited(retry));
                    }
                }
                return Err(error);
            }
        };
        // Counted per account as well as per address, so one client cannot spend a whole
        // classroom's allowance.
        if let Some(retry) = app.limiter.check_user(&claims.sapphire_id, now) {
            return Err(Error::limited(retry));
        }
        app.db
            .run(move |db| {
                let id = &claims.sapphire_id;
                let sub = &claims.sub;
                // Every request through a pooled connection is a read unless the account still
                // needs linking; a write transaction here would serialise the whole API.
                let linked = db
                    .prepare_cached(
                        "SELECT name FROM users WHERE id=?1 AND clerk_id=?2 AND enabled=1",
                    )?
                    .query_row(params![id, sub], |r| r.get::<_, String>(0))
                    .optional()?;
                let name = match linked {
                    Some(name) => name,
                    None => link(db, &claims)?,
                };
                Ok(User {
                    id: claims.sapphire_id,
                    name: claims.name.unwrap_or(name),
                    email: claims.email,
                    is_friend: claims.friend == Some(true),
                    expires: claims.exp,
                })
            })
            .await
    }
}

// Link only the external_id asserted by Clerk; never attach data based on a
// browser-supplied ID or email. An unknown migrated ID must not seed an empty copy.
fn link(db: &mut Connection, claims: &Claims) -> Result<String> {
    let id = &claims.sapphire_id;
    let sub = &claims.sub;
    // IMMEDIATE takes the write lock up front, so the busy timeout applies instead of a
    // deferred read-to-write upgrade failing immediately under concurrent sign-ins.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if id == sub {
        // A sign-in before the Clerk import must not fork an existing user's gradebook.
        tx.execute(
            "INSERT INTO users (id,clerk_id,email,name,email_verified,enabled,created_at)
            SELECT ?1,?1,?2,?3,?4,1,strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE NOT EXISTS (SELECT 1 FROM users WHERE email=?2 COLLATE NOCASE AND id<>?1)
            ON CONFLICT DO NOTHING",
            params![
                id,
                claims.email,
                claims.name.as_deref().unwrap_or(""),
                claims.email_verified
            ],
        )?;
    } else {
        tx.execute(
            "UPDATE users SET clerk_id=?1 WHERE id=?2 AND enabled=1 AND clerk_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM users WHERE clerk_id=?1)",
            params![sub, id],
        )?;
    }
    let name: String = tx
        .query_row(
            "SELECT name FROM users WHERE id=?1 AND clerk_id=?2 AND enabled=1",
            params![id, sub],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(Error::new(StatusCode::FORBIDDEN))?;
    tx.commit()?;
    Ok(name)
}

pub(crate) struct Friend(pub(crate) User);

impl FromRequestParts<App> for Friend {
    type Rejection = Error;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        let user = User::from_request_parts(parts, app).await?;
        if user.is_friend {
            Ok(Self(user))
        } else {
            Err(Error::new(StatusCode::FORBIDDEN))
        }
    }
}
