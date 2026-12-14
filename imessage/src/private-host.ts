import { join } from "node:path";

const rootAssets = new Set([
  "/index.html", "/icon.svg", "/gripcast-cloud-192.png", "/gripcast-cloud-512.png",
  "/manifest.webmanifest", "/og.png", "/og.svg", "/sw.js",
]);

export function privateHost(website: URL, root: string, api: (request: Request, client?: string) => Promise<Response>) {
  return async (request: Request, client?: string) => {
    if (request.headers.get("host") !== website.host) return new Response("Invalid host", { status: 421 });
    const pathname = new URL(request.url).pathname;
    if (pathname === "/health" || pathname.startsWith("/api/")) return api(request, client);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    const path = pathname === "/" ? "/index.html" : pathname;
    if (!rootAssets.has(path) && !/^\/assets\/[\w.-]+\.(?:css|js|png|svg|woff2)$/.test(path)) return new Response(null, { status: 404 });
    const file = Bun.file(join(root, path));
    if (!(await file.exists())) return new Response(null, { status: 404 });
    return new Response(request.method === "HEAD" ? null : file, {
      headers: {
        "Content-Type": file.type,
        "Cache-Control": path.startsWith("/assets/") ? "private, max-age=31536000, immutable" : "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    });
  };
}
