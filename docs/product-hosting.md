# Product page hosting

Keep `sapphire.neonxsl.dev` proxied to the existing tunnel. The `sapphire-product-proxy`
Worker (`server/product-proxy.mjs`) on `sapphire.neonxsl.dev/*` serves static files from
GitHub Pages over HTTPS. Until the route is attached, all requests reach Caddy. Once
attached, `/api` and `/api/*` still pass to Caddy, as do requests on upstream network
errors, redirects or unexpected statuses. `product.yml` keeps that fallback current.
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

Do not bind a custom domain to the Pages destination or publish a CNAME file:
that redirects the project URL back to the Worker. Check that Pages reports no custom
domain and compare the project URL without following redirects:

```sh
python3 server/test_product_package.py
python3 server/package_product.py _product_site
curl -fsS https://sapphire-edu.github.io/sapphire-product-site/ | cmp - _product_site/index.html
```

Test the Worker on a narrow probe route before attaching the wildcard. Verify
`X-Sapphire-Origin: github-pages`, CSP including frame-ancestors, HSTS, nosniff,
framing and referrer headers, packaged asset bytes and a nested branded 404.
Check anonymous `/api/me` and `https://api.sapphire.neonxsl.dev/me` both return 401.
Remove only the product Worker route to roll back, then repeat those checks against
Caddy (without the origin marker). Keep DNS, the tunnel and the API Worker intact.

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
