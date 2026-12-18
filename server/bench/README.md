# API benchmark

Repeatable before/after measurement for `server/`. Same seed, same machine, same commands.

```bash
cargo build --release --manifest-path server/Cargo.toml   # once per build you want to compare
server/bench/bench.sh server/target/release/sapphire-api before
# ...change the server...
server/bench/bench.sh server/target/release/sapphire-api after
```

`bench.sh` seeds a scratch database (400 users, 30,000 leaderboard rows, 300 schedules, and a
190 KiB gradebook for the bench user), mints an RS256 bearer token, starts the binary on
`127.0.0.1:8099`, and runs [oha](https://github.com/hatoo/oha) for 5 s per endpoint at
concurrency 1, 8 and 32. Results land in `bench/results/<label>/` with a `summary.md` table.

Requirements: `python3`, `openssl`, `oha` (`OHA=/path/to/oha` to override), and a release
binary. `BENCH_PORT` and `BENCH_DURATION` override the defaults.

Files:

- `seed.py` — deterministic dataset (fixed RNG seed, so every run starts from the same rows).
- `mint_token.py` — signs a Clerk-shaped JWT with the throwaway key the script generates.
- `bench.sh` — the run itself; the only command needed for a before/after pair.
- `summarize.py` — folds one run's oha JSON into `summary.md`.
- `plans.py` — prints `EXPLAIN QUERY PLAN` for every query the API runs, with and without the
  indexes the server creates at startup.

The host is a WSL2 Ubuntu VM on an AMD laptop, so absolute numbers are not a VPS forecast;
the before/after ratio is what the benchmark is for.
