use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::http::StatusCode;
use rusqlite::{Connection, OpenFlags};
use tokio::sync::Semaphore;

use crate::{Error, Result};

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

impl Database {
    pub(crate) fn open(path: &Path) -> std::result::Result<Self, Box<dyn std::error::Error>> {
        // A typo in the service configuration must not start serving a new, empty gradebook.
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let version: u32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version != 1 {
            return Err("expected a restored Sapphire schema (version 1)".into());
        }
        configure(&conn)?;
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
        let conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(include_str!("../schema.sql")).unwrap();
        conn.execute_batch(INDEXES).unwrap();
        Self::with_pool(None, 1, conn)
    }

    /// A file-backed pool for tests that need real concurrency (WAL, several connections).
    #[cfg(test)]
    pub(crate) fn pooled(path: &Path, capacity: usize) -> Self {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )
        .unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(include_str!("../schema.sql")).unwrap();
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
