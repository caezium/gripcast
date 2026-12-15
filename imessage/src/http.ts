import { Accounts, PublicError } from "./accounts";
import { inboundMessage, verifyWebhook } from "./webhook";
import { readLimitedBody, PayloadTooLarge } from "../../worker/src/body";

export interface HttpConfig {
  allowedOrigins: string[];
  webhookSecret: string | null;
  contribute?: (request: Request) => Promise<Response>;
}
export function createHandler(accounts: Accounts, config: HttpConfig) {
  return async (request: Request, client = "unknown"): Promise<Response> => {
    const headers = new Headers({ "Cache-Control": "no-store", "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", "Vary": "Origin" });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
    try {
      const url = new URL(request.url), origin = request.headers.get("origin");
      if (origin) {
        if (!config.allowedOrigins.includes(origin)) throw new PublicError(403, "This website is not allowed to use this service.");
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
        headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      }
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method === "GET" && url.pathname === "/health") return json({ ok: true });
      if (config.contribute && (url.pathname === "/api/contribute" || url.pathname === "/api/lap-forecasts"
        || url.pathname.startsWith("/api/lap-forecasts/"))) {
        return await config.contribute(request);
      }
      if (request.method === "POST" && url.pathname === "/api/imessage/webhook") {
        if (!config.webhookSecret) return json({ error: "Not found." }, 404);
        const raw = new TextDecoder().decode(await readLimitedBody(request, 128 * 1024));
        verifyWebhook(raw, request.headers, config.webhookSecret);
        const message = inboundMessage(JSON.parse(raw));
        if (message) accounts.receive(message);
        return json({ ok: true });
      }
      const body = async () => {
        if (!request.headers.get("content-type")?.startsWith("application/json")) throw new PublicError(415, "Use JSON for this request.");
        return JSON.parse(new TextDecoder().decode(await readLimitedBody(request, 8192)));
      };
      if (request.method === "POST" && url.pathname === "/api/imessage/signup") return json(await accounts.signup(await body(), client), 201);
      const secret = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
      if (!secret) throw new PublicError(401, "Connect your number to continue.");
      const signupId = url.pathname.match(/^\/api\/imessage\/signup\/([\w-]+)$/)?.[1];
      if (request.method === "GET" && signupId) return json(accounts.signupStatus(signupId, secret));
      if (request.method === "POST" && url.pathname === "/api/imessage/resume") return json(accounts.resume(secret));
      if (url.pathname === "/api/imessage/account") {
        if (request.method === "GET") return json(accounts.account(secret));
        if (request.method === "PUT") return json(await accounts.update(secret, await body()));
        if (request.method === "DELETE") { await accounts.remove(secret); return json({ ok: true }); }
      }
      return json({ error: "Not found." }, 404);
    } catch (error) {
      if (error instanceof PayloadTooLarge) return json({ error: "Request too large." }, 413);
      if (error instanceof SyntaxError) return json({ error: "Invalid JSON." }, 400);
      if (error instanceof PublicError) {
        if (error.status === 429) headers.set("Retry-After", "3600");
        return json({ error: error.message }, error.status);
      }
      console.error("iMessage request failed", error instanceof Error ? error.name : "unknown error");
      return json({ error: "The iMessage service is temporarily unavailable. Please try again." }, 503);
    }
  };
}
