// Give the nested API hostname TLS at Cloudflare. The Rust API handles all routes and access checks.
export default {
  fetch(request) {
    const url = new URL(request.url);
    const upstream = new URL('https://sapphire-origin.neonxsl.dev');
    upstream.pathname = `/api${url.pathname}`;
    upstream.search = url.search;
    const forwarded = new Request(upstream, request);
    forwarded.headers.delete('Cookie');
    return fetch(forwarded, { cache: 'no-store', redirect: 'manual' });
  },
};
