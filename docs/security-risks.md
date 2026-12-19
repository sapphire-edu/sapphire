# Accepted security risks

A risk is added here when it is accepted and removed when it is fixed. Entries record the decision and its reason; they are not edited into an argument as the situation changes.

## The app origin sends no security headers

Accepted by neonxsl on 19 December 2026, in consultation with mission ctrl.

`app.sapphire.neonxsl.dev` sends no `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` or `Content-Security-Policy` response header. The policy the app does have ships as a `<meta http-equiv="Content-Security-Policy">` tag, written by `csp_for()` in `server/package_site.py`. `frame-ancestors` is ignored in a meta tag, so the origin is still frameable.

The page is served by GitHub Pages, which cannot set response headers. There are two routes to them. Proxy the host through Cloudflare, which was tried and broke TLS: Universal SSL does not cover a two-level subdomain, and `app.sapphire.` is one. Or move the app onto the Caddy origin in `server/Caddyfile`, whose vhosts send all five (`security-headers` on staging, `product-static` on the product vhost).

### Why it is tolerable now

The stored XSS that motivated this hardening is fixed. Share strings are still unsigned, so anyone can hand-build one, but the import path escapes names and IDs before they reach the DOM. `server/test_share_import.py` drives a forged share string carrying `<img src=x onerror=…>` through the real Settings → Import path in headless Chromium and fails if the payload lands in the DOM as markup or runs; `server/test.sh` runs it as part of `test`.

What remains is clickjacking. It needs a signed-in student to be induced into framing the page and then interacting with it, on a page the attacker controls, and what is exposed is that student's own grades. That is a real risk rather than a harmless one, and it is the reason this section exists instead of the gap being closed.

### What would reopen it

Moving the app off GitHub Pages onto the Caddy origin closes the gap outright. So does any future finding that needs a response header on this origin, since there is no way to send one from where the app is served today.
