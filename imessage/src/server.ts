import { Database } from "bun:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { Accounts, phoneNumber } from "./accounts";
import { photonProvider } from "./photon";
import { createHandler } from "./http";
import { privateHost } from "./private-host";
import { privateContributions } from "./private-contributions";
import { buildDigest } from "./digest";
import { fetchWeather } from "../../src/lib/weather";

const required = (name: string) => { const value = process.env[name]?.trim(); if (!value) throw new Error(`Set ${name} before starting the service.`); return value; };
const projectId = required("PHOTON_PROJECT_ID"), projectSecret = required("PHOTON_PROJECT_SECRET");
const website = new URL(required("GRIPCAST_WEBSITE_URL"));
const ownerPhone = process.env.GRIPCAST_OWNER_PHONE === undefined ? undefined : phoneNumber(required("GRIPCAST_OWNER_PHONE"));
const port = Number(process.env.PORT || 3000);
const hostname = ownerPhone ? "127.0.0.1" : process.env.HOST || "127.0.0.1";
if (ownerPhone && website.origin !== `http://127.0.0.1:${port}`) throw new Error("Private GripCast requires a matching loopback website URL and port.");
const webRoot = ownerPhone ? required("GRIPCAST_WEB_ROOT") : null;
const webhookSecret = ownerPhone ? null : required("SPECTRUM_WEBHOOK_SECRET");
const allowedOrigins = ownerPhone ? [website.origin] : (process.env.GRIPCAST_ALLOWED_ORIGINS || website.origin).split(",").map(origin => new URL(origin.trim()).origin);
const path = process.env.GRIPCAST_DATABASE || new URL("../data/gripcast.sqlite", import.meta.url).pathname;
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
const db = new Database(path, { create: true });
chmodSync(path, 0o600);
const maxUsers = Number(process.env.GRIPCAST_MAX_USERS || 25);
if (!Number.isInteger(maxUsers) || maxUsers < 1) throw new Error("GRIPCAST_MAX_USERS must be a positive integer.");
const provider = photonProvider(projectId, projectSecret, maxUsers, ownerPhone);
const accounts = new Accounts(db, { provider, website: website.origin, ownerPhone,
  timezone: async track => {
    const data = await fetchWeather(track.lat, track.lon);
    if (!data.timezone) throw new Error("Track timezone unavailable");
    return data.timezone;
  },
  digest: async track => (await buildDigest(track)).text,
});
const api = createHandler(accounts, {
  allowedOrigins, webhookSecret,
  contribute: webRoot ? privateContributions(db, website.origin) : undefined,
});
const handle = webRoot ? privateHost(website, webRoot, api) : api;
const server = Bun.serve({
  hostname, port, maxRequestBodySize: 128 * 1024,
  idleTimeout: 30,
  fetch(request, server) {
    // Only enable this when the reverse proxy overwrites X-Forwarded-For.
    const forwarded = !ownerPhone && process.env.GRIPCAST_TRUST_PROXY === "1" ? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() : undefined;
    return handle(request, forwarded || server.requestIP(request)?.address || "unknown");
  },
});
let running: Promise<void> | null = null, ticks = 0;
function work() {
  if (running) return;
  running = (async () => {
    accounts.schedule();
    await accounts.drain();
    if (++ticks % 60 === 0) { await accounts.cleanupRegistrations(); accounts.prune(); }
  })().catch(() => console.error("iMessage queue pass failed; retrying on the next pass")).finally(() => { running = null; });
}
const timer = setInterval(work, 1000);
work();
let stopping = false;
const listener = new AbortController();
if (ownerPhone) {
  void provider.listen(message => accounts.receive(message), listener.signal).then(() => {
    if (!stopping) throw new Error("Photon message stream ended");
  }).catch(() => {
    if (!stopping) {
      console.error("Photon message listener stopped; restart the service.");
      process.exit(1);
    }
  });
}
async function stop() {
  if (stopping) return;
  stopping = true; clearInterval(timer);
  listener.abort();
  await server.stop(); await running;
  await provider.stop(); db.close();
}
process.on("SIGINT", () => { void stop(); });
process.on("SIGTERM", () => { void stop(); });
console.log(`GripCast iMessage service listening on port ${server.port}`);
