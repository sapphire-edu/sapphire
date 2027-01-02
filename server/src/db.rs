use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::http::StatusCode;
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use tokio::sync::Semaphore;

use crate::{Error, Result};

/// Restored databases carry an older schema; each entry upgrades it in place, inside its own
/// transaction, and raises `user_version` to its number. Additions only: no migration may drop
/// or rewrite a column a restored row depends on.
const MIGRATIONS: &[(u32, &str)] = &[
    (2, include_str!("../migrations/002-profiles.sql")),
    (3, include_str!("../migrations/003-friendships.sql")),
    (4, include_str!("../migrations/004-legacy-friends.sql")),
    (5, include_str!("../migrations/005-assessment-shares.sql")),
    (6, include_str!("../migrations/006-calendars.sql")),
    (7, include_str!("../migrations/007-badges.sql")),
    (8, include_str!("../migrations/008-calendar-dates.sql")),
    (9, include_str!("../migrations/009-study.sql")),
    (10, include_str!("../migrations/010-study-records.sql")),
    (11, include_str!("../migrations/011-study-circle-dates.sql")),
    (12, include_str!("../migrations/012-classes.sql")),
    (13, include_str!("../migrations/013-calendar-kind.sql")),
];

/// The version this binary writes and expects. A database at any lower version is upgraded at
/// startup; a higher one means the file was written by a newer API and is left untouched.
pub(crate) const SCHEMA_VERSION: u32 = 13;

/// Connections held open for concurrent requests (`SAPPHIRE_DB_POOL` overrides it). Reads run in
/// parallel in WAL mode; writes take one turn each through `run_write`.
const DEFAULT_POOL_SIZE: usize = 8;

const PRAGMAS: &str = "PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    PRAGMA cache_size=-16000;
    PRAGMA mmap_size=268435456;
    PRAGMA temp_store=MEMORY;";

// Restored databases carry the version 1 schema, so these are created at startup: the first
// sign-in of a migrated account no longer scans users, the schedules page walks an index instead
// of sorting the whole table for every request, and the presence sweep (api::prune_presence)
// deletes its expired rows without reading the table.
const INDEXES: &str = "CREATE INDEX IF NOT EXISTS users_email ON users(email COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS schedules_created ON schedules(julianday(created_at) DESC, id DESC);
    CREATE INDEX IF NOT EXISTS presence_last_seen ON presence(last_seen);";

#[derive(Clone)]
pub(crate) struct Database {
    pool: Arc<Pool>,
}

struct Pool {
    path: Option<PathBuf>,
    capacity: usize,
    permits: Arc<Semaphore>,
    writer: tokio::sync::Mutex<()>,
    idle: Mutex<Vec<Connection>>,
}

fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.execute_batch(PRAGMAS)
}

/// Brings a restored database up to `SCHEMA_VERSION`. An empty file (version 0) is refused
/// rather than migrated: that is a wrong `SAPPHIRE_DB`, not a database to upgrade.
fn migrate(conn: &mut Connection) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut version: u32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version == 0 || version > SCHEMA_VERSION {
        return Err(format!(
            "expected a restored Sapphire schema (version 1 to {SCHEMA_VERSION}), found {version}"
        )
        .into());
    }
    for &(target, sql) in MIGRATIONS {
        if target <= version {
            continue;
        }
        // IMMEDIATE takes the write lock up front, so the busy timeout applies and a second
        // instance starting at the same moment sees the committed version, not a half-migration.
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", target)?;
        tx.commit()?;
        eprintln!("Migrated the Sapphire schema to version {target}");
        version = target;
    }
    Ok(())
}

impl Database {
    pub(crate) fn open(path: &Path) -> std::result::Result<Self, Box<dyn std::error::Error>> {
        // A typo in the service configuration must not start serving a new, empty gradebook.
        let mut conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        configure(&conn)?;
        migrate(&mut conn)?;
        seed_legacy_friends(&mut conn, std::env::var("SAPPHIRE_LEGACY_FRIENDS").ok().as_deref())?;
        conn.execute_batch(INDEXES)?;
        let capacity = std::env::var("SAPPHIRE_DB_POOL")
            .ok()
            .and_then(|size| size.parse().ok())
            .unwrap_or(DEFAULT_POOL_SIZE)
            .clamp(1, 32);
        Ok(Self::with_pool(Some(path.to_path_buf()), capacity, conn))
    }

    #[cfg(test)]
    pub(crate) fn in_memory() -> Self {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(include_str!("../schema.sql")).unwrap();
        migrate(&mut conn).unwrap();
        conn.execute_batch(INDEXES).unwrap();
        Self::with_pool(None, 1, conn)
    }

    /// A file-backed pool for tests that need real concurrency (WAL, several connections).
    #[cfg(test)]
    pub(crate) fn pooled(path: &Path, capacity: usize) -> Self {
        let mut conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )
        .unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(include_str!("../schema.sql")).unwrap();
        migrate(&mut conn).unwrap();
        conn.execute_batch(INDEXES).unwrap();
        Self::with_pool(Some(path.to_path_buf()), capacity, conn)
    }

    fn with_pool(path: Option<PathBuf>, capacity: usize, conn: Connection) -> Self {
        Self {
            pool: Arc::new(Pool {
                path,
                capacity,
                permits: Arc::new(Semaphore::new(capacity)),
                writer: tokio::sync::Mutex::new(()),
                idle: Mutex::new(vec![conn]),
            }),
        }
    }

    pub(crate) async fn run<T, F>(&self, operation: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        self.execute(operation, false).await
    }

    /// Writes take a process-wide turn before touching SQLite. WAL allows a single writer
    /// anyway, so queueing here is fair (FIFO) instead of leaving connections to fight over the
    /// write lock and come back with SQLITE_BUSY up to `busy_timeout` later.
    pub(crate) async fn run_write<T, F>(&self, operation: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        self.execute(operation, true).await
    }

    async fn execute<T, F>(&self, operation: F, writer: bool) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        let _turn = match writer {
            true => Some(self.pool.writer.lock().await),
            false => None,
        };
        let pool = self.pool.clone();
        let permit = pool
            .permits
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| Error::new(StatusCode::INTERNAL_SERVER_ERROR))?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let mut conn = pool.take()?;
            let result = operation(&mut conn);
            pool.put(conn);
            result
        })
        .await
        .map_err(|_| Error::new(StatusCode::INTERNAL_SERVER_ERROR))?
    }
}

impl Pool {
    fn take(&self) -> Result<Connection> {
        let mut idle = self
            .idle
            .lock()
            .map_err(|_| Error::new(StatusCode::INTERNAL_SERVER_ERROR))?;
        if let Some(conn) = idle.pop() {
            return Ok(conn);
        }
        drop(idle);
        let path = self
            .path
            .as_deref()
            .ok_or(Error::new(StatusCode::INTERNAL_SERVER_ERROR))?;
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        configure(&conn)?;
        Ok(conn)
    }

    fn put(&self, conn: Connection) {
        if let Ok(mut idle) = self.idle.lock()
            && idle.len() < self.capacity
        {
            idle.push(conn);
        }
    }
}

/// The one-off step that carries the accounts Clerk still flags as friends into the graph, before
/// the flag stops being read. Which accounts those are is Clerk's knowledge, not SQLite's, so the
/// list arrives as comma-separated emails in `SAPPHIRE_LEGACY_FRIENDS`.
///
/// Every listed account that resolves becomes accepted friends with every other listed account.
/// The run is recorded, so a restart never repeats it, and pairs that already exist are skipped.
pub(crate) const LEGACY_FRIENDS_RUN: &str = "legacy-friends-v1";

pub(crate) fn seed_legacy_friends(
    conn: &mut Connection,
    list: Option<&str>,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let done: bool = conn
        .query_row(
            "SELECT 1 FROM data_migrations WHERE name=?1",
            [LEGACY_FRIENDS_RUN],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    if done {
        return Ok(());
    }
    let listed: Vec<&str> = list
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|email| !email.is_empty())
        .collect();
    if listed.is_empty() {
        // Deliberately not recorded: the step still has to run once the list is supplied.
        eprintln!("No SAPPHIRE_LEGACY_FRIENDS set; nothing to carry over from the Clerk friend flag");
        return Ok(());
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut ids = Vec::new();
    for email in listed {
        let id: Option<String> = tx
            .prepare_cached("SELECT id FROM users WHERE email=?1 COLLATE NOCASE AND enabled=1")?
            .query_row([email], |r| r.get(0))
            .optional()?;
        match id {
            Some(id) => ids.push(id),
            None => eprintln!("Legacy friends: no enabled account for {email}"),
        }
    }
    ids.sort();
    ids.dedup();
    let mut created = 0;
    for (index, requester) in ids.iter().enumerate() {
        for addressee in &ids[index + 1..] {
            let inserted = tx
                .prepare_cached(
                    "INSERT INTO friendships (id,requester,addressee,state,created_at,updated_at)
                    SELECT lower(hex(randomblob(12))),?1,?2,'accepted',
                        strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                        strftime('%Y-%m-%dT%H:%M:%fZ','now')
                    WHERE NOT EXISTS (
                        SELECT 1 FROM friendships
                        WHERE min(requester, addressee)=min(?1, ?2)
                            AND max(requester, addressee)=max(?1, ?2))",
                )?
                .execute(params![requester, addressee])?;
            if inserted == 1 {
                tx.prepare_cached(
                    "INSERT INTO friendship_seed (run,requester,addressee,created_at)
                    VALUES (?1,?2,?3,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                )?
                .execute(params![LEGACY_FRIENDS_RUN, requester, addressee])?;
                created += 1;
            }
        }
    }
    tx.prepare_cached(
        "INSERT INTO data_migrations (name,applied_at)
        VALUES (?1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
    )?
    .execute([LEGACY_FRIENDS_RUN])?;
    tx.commit()?;
    eprintln!(
        "Carried {created} friendships over from the Clerk friend flag ({} accounts matched)",
        ids.len()
    );
    Ok(())
}
