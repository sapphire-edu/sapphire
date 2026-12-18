"""Package the public product page as a static site for GitHub Pages.

The product host used to be Caddy on the VPS, which sent the policy as a response header. GitHub
Pages cannot send headers, so the same policy ships as a meta tag, written here rather than by hand.
"""

import argparse
from hashlib import sha256
from html import escape
from pathlib import Path
import re
import shutil
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent.parent
CSP_META = re.compile(r'<meta http-equiv="Content-Security-Policy" content="[^"]*" />')
LOCAL_PATH = r'(?:css|js|docs/screenshots)/[\w./-]+|favicon\.png'
ASSET = re.compile(rf'(src|href)="({LOCAL_PATH})(?:\?v=[\w.-]+)?"')
META_IMAGE = re.compile(rf'content="({LOCAL_PATH})"')
STYLESHEET_URL = re.compile(r'url\("([^"?#]+)')
LOCAL_FILES = ("product.html", "404.html")
# Only the files the page needs: the stylesheets it links, the scripts it runs, the vendored fonts
# and icons its CSS pulls in, and the screenshots it shows.
TREES = ("css/vendor",)


def csp_for():
    """The policy the Caddy product vhost sent, minus frame-ancestors.

    A meta policy cannot carry frame-ancestors, so framing stays the proxy's job, the same split the
    app host uses. static.cloudflareinsights.com is Cloudflare Web Analytics, which Cloudflare
    injects into the response when the record is proxied; it is the only third-party origin here.
    """
    policy = [
        "default-src 'self'",
        "script-src 'self' https://static.cloudflareinsights.com",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:",
        "img-src 'self' data:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ]
    return "; ".join(policy)


def policy_meta(policy):
    return f'<meta http-equiv="Content-Security-Policy" content="{escape(policy, quote=True)}" />'


def copy_asset(destination, relative):
    source = ROOT / relative
    if not source.is_file():
        raise ValueError(f"The page references {relative}, which is not in the repository")
    contents = source.read_bytes()
    target = destination / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        target.write_bytes(contents)
    return sha256(contents).hexdigest()[:12]


def package(destination, cname=None):
    policy = csp_for()
    if "'unsafe-inline'" in policy.split("script-src")[1].split(";")[0]:
        raise ValueError("The Content-Security-Policy must not allow inline script")
    html = (ROOT / "product.html").read_text(encoding="utf-8")
    if len(CSP_META.findall(html)) != 1:
        raise ValueError("The Content-Security-Policy meta tag in product.html has changed; update the site template")
    html = CSP_META.sub(policy_meta(policy), html)
    destination.mkdir(parents=True, exist_ok=False)

    def copy_and_version(match):
        attribute, relative = match.groups()
        version = copy_asset(destination, relative)
        return f'{attribute}="{relative}?v={version}"'

    html = ASSET.sub(copy_and_version, html)
    for relative in META_IMAGE.findall(html):
        copy_asset(destination, relative)
    for tree in TREES:
        shutil.copytree(ROOT / tree, destination / tree, dirs_exist_ok=True)
    not_found = (ROOT / "404.html").read_text(encoding="utf-8")
    if len(CSP_META.findall(not_found)) != 1:
        raise ValueError("The Content-Security-Policy meta tag in 404.html has changed; update the site template")
    not_found = CSP_META.sub(policy_meta(policy), not_found)

    # GitHub Pages serves index.html at the root, and the old host answered /product.html too.
    (destination / "index.html").write_text(html, encoding="utf-8")
    (destination / "product.html").write_text(html, encoding="utf-8")
    (destination / "404.html").write_text(not_found, encoding="utf-8")
    if cname:
        host = urlsplit(f"//{cname}")
        if host.scheme or host.port or host.path or host.query or host.fragment or not host.hostname:
            raise ValueError("Expected a bare hostname for --cname")
        (destination / "CNAME").write_text(f"{cname}\n", encoding="utf-8")
    verify(destination)
    return policy


def verify(destination):
    """Every path the packaged pages use must be a file in the packaged site."""
    for name in LOCAL_FILES:
        page = (destination / name).read_text(encoding="utf-8")
        references = [match[1] for match in re.findall(r'(src|href)="([^"]+)"', page)]
        references += META_IMAGE.findall(page)
        for reference in references:
            if urlsplit(reference).scheme or reference.startswith(("#", "data:")):
                continue
            if not (destination / (urlsplit(reference).path.lstrip("/") or "index.html")).is_file():
                raise ValueError(f"{name} references {reference}, which is not in the packaged site")
    for stylesheet in destination.rglob("*.css"):
        for reference in STYLESHEET_URL.findall(stylesheet.read_text(encoding="utf-8")):
            if urlsplit(reference).scheme or reference.startswith("data:"):
                continue
            if not (stylesheet.parent / reference).resolve().is_file():
                raise ValueError(f"{stylesheet.name} references {reference}, which is not in the packaged site")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--cname", help="custom domain to serve the site at")
    args = parser.parse_args()
    try:
        package(args.destination, args.cname)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Could not package the product page: {error}\n")
    print(f"Packaged the product page into {args.destination}")
