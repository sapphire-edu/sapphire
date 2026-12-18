#!/usr/bin/env python3
"""Regression test: a forged share string must not run script in the app's origin.

Share strings are unsigned, so anyone can hand-build one. This drives the real import path
(paste into Settings -> Import, confirm) in a headless Chromium against the checkout, with a
subject name carrying an `<img onerror>` payload, and fails if the payload lands in the DOM
as markup or runs.

    python3 server/test_share_import.py [--keep]

The app is served from this checkout on an ephemeral loopback port. Only Python's standard
library is used; Chromium is found from $CHROME, a PATH binary, or a Playwright/Chrome install.
"""

import argparse
from base64 import b64encode
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import glob
import shutil
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parent.parent
HARNESS_PATH = "/__share-xss-test.html"
PAYLOAD = '<img src=x onerror="window.__xss=1">'
BENIGN = "Physics Extension"

HARNESS = """<!doctype html>
<html lang="en-AU">
  <head>
    <meta charset="utf-8" />
    <title>share import regression</title>
  </head>
  <body>
    <pre id="result">pending</pre>
    <script>
      var RESULT = document.getElementById('result');
      var PAYLOAD = __PAYLOAD__;
      var BENIGN = __BENIGN__;
      var SHARE = __SHARE__;
      function finish(ok, detail) {
        RESULT.textContent = (ok ? 'PASS ' : 'FAIL ') + detail;
        document.documentElement.dataset.testResult = ok ? 'pass' : 'fail';
      }
      // Headless Chromium runs this page under virtual time, where the wall clock jumps, so
      // timeouts count attempts rather than milliseconds.
      function waitFor(step, check) {
        return new Promise(function (resolve, reject) {
          var attempts = 0;
          (function poll() {
            var value = null;
            try {
              value = check();
            } catch (error) {
              value = null;
            }
            if (value) return resolve(value);
            if (++attempts > 2000) return reject(new Error('timed out at ' + step));
            setTimeout(poll, 25);
          })();
        });
      }
      (async function () {
        var doc = null;
        try {
          // A stored gradebook means the app boots straight into the dashboard, no onboarding.
          localStorage.setItem('nsw-grade-tracker-v1', JSON.stringify({ subjects: [], userName: 'QA' }));
          var frame = document.createElement('iframe');
          frame.id = 'app';
          frame.style.width = '1200px';
          frame.style.height = '900px';
          var appLoaded = new Promise(function (resolve) {
            frame.addEventListener('load', resolve, { once: true });
          });
          document.body.appendChild(frame);
          frame.src = '/index.html';
          await appLoaded;
          var win = await waitFor('app boot', function () {
            return frame.contentWindow && typeof frame.contentWindow.bindShareEvents === 'function'
              ? frame.contentWindow
              : null;
          });
          doc = frame.contentDocument;
          await waitFor('import controls', function () {
            return doc.getElementById('import-input') && doc.getElementById('import-restore');
          });
          doc.getElementById('import-input').value = SHARE;
          doc.getElementById('import-restore').click();
          var accept = await waitFor('confirm dialog', function () {
            var button = doc.getElementById('confirm-accept');
            return button && button.closest('.modal.is-open') ? button : null;
          });
          accept.click();
          await waitFor('imported subject', function () {
            return Array.from(doc.querySelectorAll('#subjects-grid .v2-subject-name')).some(function (node) {
              return node.textContent.trim() === BENIGN;
            });
          });

          var names = Array.from(doc.querySelectorAll('#subjects-grid .v2-subject-name')).map(function (node) {
            return node.textContent;
          });
          var injected = doc.querySelectorAll('#subjects-grid img, #subjects-grid script');
          var problems = [];
          if (win.__xss) problems.push('payload ran');
          if (injected.length) problems.push('payload became ' + injected.length + ' element(s)');
          if (!names.some(function (name) { return name.indexOf('<img src=x') !== -1; })) {
            problems.push('payload name did not render as text');
          }
          if (!names.some(function (name) { return name === BENIGN; })) problems.push('benign subject missing');
          var stored = JSON.parse(win.localStorage.getItem('nsw-grade-tracker-v1') || '{}');
          var storedName = (stored.subjects || []).map(function (subject) { return subject.name; }).join('|');
          if (storedName.indexOf(PAYLOAD) === -1) problems.push('payload was not the imported name');
          finish(problems.length === 0, problems.length ? problems.join('; ') : 'imported ' + names.length + ' subjects');
        } catch (error) {
          var diagnostics = '';
          try {
            var message = doc && doc.getElementById('import-message');
            diagnostics = ' | import message: ' + (message ? JSON.stringify(message.textContent) : 'none')
              + ' | subjects: ' + (doc ? doc.querySelectorAll('#subjects-grid .v2-subject-name').length : '-');
          } catch (inner) {}
          finish(false, 'harness error: ' + error.message + diagnostics);
        }
      })();
    </script>
  </body>
</html>
"""


def share_string():
    payload = {
        "schema": 1,
        "profile": {"name": "QA"},
        "subjects": [
            {"id": "xss-subject", "name": PAYLOAD, "color": "#123456", "icon": "", "assessments": [], "upcoming": []},
            {"id": "benign-subject", "name": BENIGN, "color": "#abcdef", "icon": "", "assessments": [], "upcoming": []},
        ],
    }
    encoded = b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")
    return f"SAPPHIRE::{encoded}"


def harness_html():
    return (
        HARNESS.replace("__PAYLOAD__", json.dumps(PAYLOAD))
        .replace("__BENIGN__", json.dumps(BENIGN))
        .replace("__SHARE__", json.dumps(share_string()))
    )


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        if self.path.split("?")[0] == HARNESS_PATH:
            body = harness_html().encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def find_chromium():
    override = os.environ.get("CHROME")
    if override:
        return override
    candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
        shutil.which("google-chrome"),
        shutil.which("google-chrome-stable"),
    ]
    patterns = [
        "~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium",
        "~/.cache/ms-playwright/chromium-*/chrome-linux/chrome",
    ]
    for pattern in patterns:
        candidates.extend(sorted(glob.glob(os.path.expanduser(pattern)), reverse=True))
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return candidate
    return None


def run_browser(chromium, url, profile):
    command = [
        chromium,
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        # Only this checkout is reachable, so font and icon CDNs fail fast instead of hanging.
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        f"--user-data-dir={profile}",
        "--virtual-time-budget=120000",
        "--dump-dom",
        url,
    ]
    completed = subprocess.run(command, capture_output=True, text=True, timeout=120)
    return completed.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keep", action="store_true", help="keep the browser profile and dumped DOM")
    args = parser.parse_args()

    chromium = find_chromium()
    if not chromium:
        print("Could not find Chromium or Chrome. Set CHROME to a browser binary.", file=sys.stderr)
        return 2

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    profile = tempfile.mkdtemp(prefix="sapphire-share-test-")
    try:
        dump = run_browser(chromium, f"http://127.0.0.1:{port}{HARNESS_PATH}", profile)
    finally:
        server.shutdown()
        server.server_close()
        if args.keep:
            print(f"Kept browser profile at {profile}")
        else:
            shutil.rmtree(profile, ignore_errors=True)

    if not dump.strip():
        print("Chromium returned no DOM; it may have crashed.", file=sys.stderr)
        return 2
    if 'data-test-result="pass"' in dump:
        print("Share-import XSS regression: PASS")
        return 0
    detail = "no harness result in the dumped DOM"
    marker = '<pre id="result">'
    if marker in dump:
        detail = dump.split(marker, 1)[1].split("</pre>", 1)[0]
    print(f"Share-import XSS regression: FAIL ({detail})", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
