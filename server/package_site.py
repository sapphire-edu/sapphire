"""Package the public static assets and configure the Clerk frontend."""

import argparse
from base64 import b64decode
from hashlib import sha256
from html import escape
from pathlib import Path
import re
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent.parent
APPWRITE_TAG = '<script src="https://cdn.jsdelivr.net/npm/appwrite@13.0.1/dist/iife/sdk.min.js"></script>'
LOCAL_ASSET = re.compile(r'(src|href)="(js/[\w-]+\.js|css/[\w/-]+\.css|favicon\.png)"')


def package(destination, key, api_base):
    if api_base != "/api":
        parsed = urlsplit(api_base)
        if (parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password
                or parsed.path not in ("", "/") or parsed.query or parsed.fragment):
            raise ValueError("Expected /api (same origin) or an absolute API origin")
        if parsed.scheme == "http" and parsed.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise ValueError("The API needs HTTPS outside localhost")
    match = re.fullmatch(r"pk_(?:test|live)_([A-Za-z0-9+/=_-]+)", key)
    if not match:
        raise ValueError("Expected a Clerk publishable key (pk_test_… or pk_live_…)")
    decoded = b64decode(match[1] + "=" * (-len(match[1]) % 4), altchars=b"-_", validate=True).decode("ascii")
    if not re.fullmatch(r"[a-zA-Z0-9.-]+\$", decoded):
        raise ValueError("The publishable key does not contain a Clerk Frontend API hostname")
    cdn = f"https://{decoded[:-1]}/npm/@clerk"
    sdk = (f'<script crossorigin="anonymous" src="{cdn}/ui@1/dist/ui.browser.js"></script>\n    '
           f'<script crossorigin="anonymous" data-clerk-publishable-key="{key}" '
           f'data-sapphire-api="{escape(api_base.rstrip("/"), quote=True)}" '
           f'src="{cdn}/clerk-js@6/dist/clerk.browser.js"></script>')
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    if html.count(APPWRITE_TAG) != 1:
        raise ValueError("The SDK tag in index.html has changed; update the site template")
    destination.mkdir(parents=True, exist_ok=False)
    # Only the public static assets referenced by the entry page belong on the web host.
    def copy_asset(match):
        attribute, asset = match.groups()
        contents = (ROOT / asset).read_bytes()
        target = destination / asset
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(contents)
        version = sha256(contents).hexdigest()[:12]
        return f'{attribute}="{asset}?v={version}"'

    html = LOCAL_ASSET.sub(copy_asset, html)
    (destination / "index.html").write_text(html.replace(APPWRITE_TAG, sdk), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--publishable-key", required=True)
    parser.add_argument("--api-base", "--api-origin", required=True, help="/api or an absolute API origin")
    args = parser.parse_args()
    try:
        package(args.destination, args.publishable_key, args.api_base)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Could not package site: {error}\n")
