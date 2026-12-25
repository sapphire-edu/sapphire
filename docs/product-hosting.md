# Product page hosting

`sapphire.neonxsl.dev` still reaches Caddy through the VPS tunnel. `product.yml` keeps
that deployment current. GitHub Pages runs alongside it, not yet as the public origin.
The app already uses this repository's Pages site, so the product has a separate
[destination](https://github.com/sapphire-edu/sapphire-product-site) serving `main` at `/`.

## Publishing

Set `PRODUCT_PAGES_TOKEN` in **sapphire-edu/sapphire → Settings → Secrets and variables →
Actions → Repository secrets**. Use a fine-grained token for `sapphire-edu` restricted to
`sapphire-product-site` with Contents read/write and implicit Metadata read. No Pages
administration permission is needed. Run **Publish product page** on `main` after setup
or rotation; subsequent product changes trigger it automatically.

The workflow tests and packages the site, then fast-forwards the destination. It accepts
the reviewed initial deployment or a commit whose package tree matches its recorded ID.
If it stops on unfamiliar content, inspect the destination diff before updating the guard.
Don't force-push. An unchanged package needs no new commit.

## Verify before cutover

The standard github.io URL redirects to the custom domain, which would test the VPS.
Instead, address Pages directly with the product Host header:

```sh
python3 server/test_product_package.py
python3 server/package_product.py _product_site --cname sapphire.neonxsl.dev
curl -fsS -H 'Host: sapphire.neonxsl.dev' https://sapphire-edu.github.io/ | cmp - _product_site/index.html
```

Check `/product.html`, referenced assets, and the custom 404 too. This checks content,
not a certificate for the product domain.

## Stage the API origin

Validate and reload `server/Caddyfile` on the VPS first. Validate `server/cloudflared.yml`
with `cloudflared tunnel --config server/cloudflared.yml ingress validate` and roll it
out to every connector of the existing Sapphire tunnel. Add a proxied CNAME for
`sapphire-origin.neonxsl.dev` to that tunnel, leaving the product record untouched.

Compare `https://sapphire-origin.neonxsl.dev/api` with `https://sapphire.neonxsl.dev/api`:
anonymous `/me` must return 401; `/`, `/api` and `/product.html` on the new host
must return 404. From an authorised test session verify `/me`, a read of `/me/data`
and a live `/events` SSE connection on both API bases. Never log tokens or user data.
Only then change the upstream hostname in `server/api-proxy.mjs`, deploy the Worker
and repeat the API checks through `https://api.sapphire.neonxsl.dev` without `/api`.
If checks fail, roll back to the previous Worker version while the old route is live.

## Cutover gates and rollback

- **Do not switch DNS yet.** The app calls `api.sapphire.neonxsl.dev`. Its Worker
  (`server/api-proxy.mjs`) forwards to `sapphire.neonxsl.dev/api/*`, where Caddy strips
  `/api` and proxies to port 8080. Pages returns HTML 404s there. Give the Worker an
  independent API origin first, preserve any direct `/api` callers, and verify anonymous
  `/me` returns 401 plus a signed-in app request before and after any switch.
- Verify custom-domain TLS and HTTPS enforcement. Existing clients may enforce HSTS
  even while Pages is waiting for its certificate. The packaged meta CSP cannot enforce
  `frame-ancestors`; Pages also lacks Caddy's X-Frame-Options, HSTS, nosniff and
  Referrer-Policy headers. Restore these at an edge or explicitly accept the difference.
- Keep the tunnel, Caddy, VPS publisher and previous DNS/proxy settings available.
  If a separately approved cutover fails, restore the prior tunnel record and proxy
  settings, then check the product assets and app API again. Don't remove the API
  ingress as part of retiring static hosting.
