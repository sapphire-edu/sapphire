#!/usr/bin/env bash
# Everything this repo tests: the API's Rust suite, then the static site's browser regression test.
# The notification test needs a Chromium or Chrome; set CHROME to point at one that isn't in a usual place.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/usr/local/cargo/bin:$PATH"
cargo test --locked --manifest-path server/Cargo.toml
python3 server/test_product_package.py
node --test server/test_school_year.mjs server/test_study_clock.mjs server/test_study_insights.mjs server/test_study_journal.mjs server/test_social_sync.mjs
node server/test_notifications.mjs
