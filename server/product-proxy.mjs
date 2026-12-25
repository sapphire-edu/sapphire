const origin = "https://sapphire-edu.github.io/sapphire-product-site";
const policy = "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.hostname !== "sapphire.neonxsl.dev") return new Response(null, { status: 404 });
    if (url.protocol !== "https:") {
      url.protocol = "https:";
      return Response.redirect(url.href, 301);
    }
    const path = url.pathname;
    if (path === "/api" || path.startsWith("/api/")) return fetch(request);
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const asset = /^\/(?:css|js|docs\/screenshots)\/[\w./-]+\.(?:css|js|woff2|webp|png)$/;
    const known = ["/", "/product.html", "/index.html", "/404.html", "/favicon.png"].includes(path) || asset.test(path);
    const version = url.searchParams.get("v");
    const query = /^[\w.-]{1,64}$/.test(version ?? "") ? `?v=${version}` : "";
    try {
      const page = await fetch(origin + (known ? path + query : "/404.html"), {
        method: request.method,
        redirect: "manual",
      });
      if (page.status !== 200 && page.status !== 404) return fetch(request);
      const missing = !known || page.status === 404;
      const cached = path.startsWith("/css/") || path.startsWith("/docs/");
      return new Response(page.body, {
        status: missing ? 404 : 200,
        headers: {
          "Content-Type": page.headers.get("Content-Type") || "application/octet-stream",
          "Cache-Control": missing ? "no-store" : cached ? "public, max-age=604800" : "no-cache",
          "Content-Security-Policy": policy,
          "Strict-Transport-Security": "max-age=31536000",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
          "Referrer-Policy": "strict-origin-when-cross-origin",
          "X-Sapphire-Origin": "github-pages",
        },
      });
    } catch {
      return fetch(request);
    }
  },
};
