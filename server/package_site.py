"""Package the public static assets and configure the Clerk frontend."""

import argparse
import json
from base64 import b64decode
from hashlib import sha256
from html import escape
from pathlib import Path
import re
import shutil
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent.parent
CLERK_PLACEHOLDER = '<!-- clerk-sdk: replaced with the Clerk script tags by server/package_site.py -->'
LOCAL_ASSET = re.compile(r'(src|href)="(js/[\w-]+\.js|css/[\w/-]+\.(?:css|png)|favicon\.png)"')
CSP_META = re.compile(r'<meta http-equiv="Content-Security-Policy" content="[^"]*" />')


def csp_for(clerk_origin, api_origin):
    """The app's policy, with only the origins this deployment actually uses.

    GitHub Pages cannot send response headers, so the policy ships as a meta tag. A meta policy
    cannot carry frame-ancestors, so framing has to be refused by a proxy in front of the host.
    cdn.protect.clerk.com is Clerk's own bot-protection script and *.client.protect.clerk.com the
    probe host it calls: the sign-in path expects both, so they are allowed rather than silently
    blocked by the policy.
    """
    protect = "https://cdn.protect.clerk.com"
    connect = ["'self'", clerk_origin, protect, "https://*.client.protect.clerk.com", "https://cdnjs.cloudflare.com"]
    if api_origin:
        connect.append(api_origin)
    policy = [
        "default-src 'self'",
        f"script-src 'self' {clerk_origin} {protect} https://cdnjs.cloudflare.com",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:",
        f"img-src 'self' data: blob: {clerk_origin} https://img.clerk.com",
        f"connect-src {' '.join(connect)}",
        f"frame-src 'self' {clerk_origin} {protect} https://challenges.cloudflare.com",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ]
    return "; ".join(policy)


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
    if html.count(CLERK_PLACEHOLDER) != 1:
        raise ValueError("The Clerk placeholder in index.html has changed; update the site template")
    if len(CSP_META.findall(html)) != 1:
        raise ValueError("The Content-Security-Policy meta tag in index.html has changed; update the site template")
    policy = csp_for(f"https://{decoded[:-1]}", None if api_base == "/api" else api_base.rstrip("/"))
    if "'unsafe-inline'" in policy.split("script-src")[1].split(";")[0]:
        raise ValueError("The Content-Security-Policy must not allow inline script")
    html = CSP_META.sub(f'<meta http-equiv="Content-Security-Policy" content="{escape(policy, quote=True)}" />', html)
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
    # Vendored fonts and their stylesheets are referenced from CSS, so they are copied whole.
    shutil.copytree(ROOT / "css" / "vendor", destination / "css" / "vendor", dirs_exist_ok=True)
    html = html.replace(CLERK_PLACEHOLDER, sdk)
    (destination / "index.html").write_text(html, encoding="utf-8")
    assets = re.findall(r'(?:src|href)="((?:js/|css/|favicon\.png)[^"]*)"', html)
    assets.extend(sorted(p.relative_to(destination).as_posix()
                         for p in (destination / "css/vendor/fonts").glob("*") if p.is_file()))
    worker = (ROOT / "js/offline-worker.js").read_text(encoding="utf-8")
    version = sha256((html + worker).encode()).hexdigest()[:16]
    (destination / "offline-worker.js").write_text(
        f'const name = "sapphire-shell-{version}";\nconst assets = {json.dumps(assets)};\n' + worker,
        encoding="utf-8")

    not_found = (ROOT / "404.html").read_text(encoding="utf-8")
    product_links = """<a class="primary" href="https://app.sapphire.neonxsl.dev/">Open Sapphire</a>
        <a href="/">Back to the home page</a>"""
    if not_found.count(product_links) != 1:
        raise ValueError("The recovery links in 404.html have changed; update the app template")
    not_found = not_found.replace(product_links, '<a class="primary" href="/">Open Sapphire</a>')
    (destination / "404.html").write_text(not_found, encoding="utf-8")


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
