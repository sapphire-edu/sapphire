#!/usr/bin/env python3
"""Fold oha JSON results into one markdown table.

    python3 bench/summarize.py bench/results/before
"""

import glob
import json
import os
import sys

ORDER = ["me-data", "me-data-put", "leaderboard", "leaderboard-page", "presence-put", "schedules"]


def main():
    directory = sys.argv[1]
    rows = {}
    for path in glob.glob(os.path.join(directory, "*.json")):
        name, concurrency = os.path.basename(path)[:-5].rsplit("-c", 1)
        result = json.load(open(path))
        summary, latency = result["summary"], result["latencyPercentiles"]
        rows[(name, int(concurrency))] = {
            "rps": summary["requestsPerSec"],
            "p50": latency["p50"] * 1000,
            "p95": latency["p95"] * 1000,
            "p99": latency["p99"] * 1000,
            "kb": summary["sizePerRequest"] / 1024,
            "ok": summary["successRate"],
            "status": result.get("statusCodeDistribution", {}),
        }
    lines = ["| endpoint | c | req/s | p50 ms | p95 ms | p99 ms | KiB/req | success |",
             "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for name in ORDER + sorted({key[0] for key in rows} - set(ORDER)):
        for concurrency in (1, 8, 32):
            row = rows.get((name, concurrency))
            if row is None:
                continue
            lines.append(
                f"| {name} | {concurrency} | {row['rps']:.0f} | {row['p50']:.2f} | {row['p95']:.2f} | "
                f"{row['p99']:.2f} | {row['kb']:.0f} | {row['ok'] * 100:.0f}% {row['status']} |")
    table = "\n".join(lines)
    with open(os.path.join(directory, "summary.md"), "w", encoding="utf-8") as handle:
        handle.write(table + "\n")
    with open(os.path.join(directory, "summary.json"), "w", encoding="utf-8") as handle:
        json.dump({f"{name}-c{concurrency}": row for (name, concurrency), row in sorted(rows.items())},
                  handle, indent=1)
    print(table)


if __name__ == "__main__":
    main()
