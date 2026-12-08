import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { Accounts, type AccountDependencies } from "../imessage/src/accounts";
import { createHandler } from "../imessage/src/http";
import type { MessagePreferences } from "../src/lib/messaging";

const connections: Database[] = [];
afterEach(() => { for (const db of connections.splice(0)) db.close(); });
const alice = "+15555550101", bob = "+15555550102";
const prefs = (name = "Test track", enabled = false): MessagePreferences => ({
  track: { name, lat: 22.5, lon: 114, timezone: "client-supplied-zone" },
  mornings: { enabled, time: "07:00", weekdays: [0, 6] },
});
function setup() {
  const db = new Database(":memory:"); connections.push(db);
  let now = Date.parse("2026-12-05T23:10:00Z"); // Sunday 07:10 at the track.
  const sent: { phone: string; body: string }[] = [];
  const removed: string[] = [];
  const deps: AccountDependencies = {
    now: () => now, website: "https://grip.test", timezone: async () => "Asia/Hong_Kong", digest: async track => `Forecast for ${track.name}`,
    provider: { register: async phone => ({ id: `user-${phone}`, assignedNumber: "+15555550999" }),
      prepare: async phone => async body => { sent.push({ phone, body }); return crypto.randomUUID(); },
      remove: async id => { removed.push(id); } },
  };
  const service = new Accounts(db, deps);
  const activate = async (phone = alice, preferences = prefs()) => {
    const signup = await service.signup({ phone, preferences }, phone);
    service.receive({ id: crypto.randomUUID(), sender: phone, text: `JOIN ${signup.code}` });
    await service.drain(); sent.length = 0;
    return signup;
  };
  return { service, db, deps, sent, removed, activate, advance: (ms: number) => { now += ms; } };
}

test("signup sends nothing and only its phone can activate the saved preferences", async () => {
  const { service, sent } = setup();
  const signup = await service.signup({ phone: alice, preferences: prefs() }, "client-a");
  expect(sent).toHaveLength(0);
  expect(() => service.account(signup.token)).toThrow();
  service.receive({ id: "wrong-person", sender: bob, text: `JOIN ${signup.code}` });
  expect(service.signupStatus(signup.id, signup.token).activated).toBe(false);
  service.receive({ id: "activation", sender: alice, text: `JOIN ${signup.code}` });
  expect(service.account(signup.token).preferences.track.timezone).toBe("Asia/Hong_Kong");
  expect(service.account(signup.token).preferences.mornings.enabled).toBe(false);
  expect(() => service.signupStatus(signup.id, "wrong-token")).toThrow();
});
test("a new unverified signup cannot change an existing karter's track", async () => {
  const { service, activate } = setup();
  const original = await activate(alice, prefs("Original track"));
  const pending = await service.signup({ phone: alice, preferences: prefs("Different track", true) }, "another-client");
  expect(service.account(original.token).preferences.track.name).toBe("Original track");
  expect(() => service.account(pending.token)).toThrow();
});
test("two karters get their own track; duplicate inbound messages survive a restart without another reply", async () => {
  const { service, db, deps, sent, activate } = setup();
  await activate(alice, prefs("Track A")); await activate(bob, prefs("Track B"));
  service.receive({ id: "a", sender: alice, text: "conditions" });
  service.receive({ id: "b", sender: bob, text: "conditions" });
  await service.drain();
  expect(sent).toEqual([{ phone: alice, body: "Forecast for Track A" }, { phone: bob, body: "Forecast for Track B" }]);
  const restarted = new Accounts(db, deps);
  restarted.receive({ id: "a", sender: alice, text: "conditions" });
  await restarted.drain(); expect(sent).toHaveLength(2);
});
test("private hosting accepts only the owner and disables webhook ingress", async () => {
  const { db, deps, sent, activate, service } = setup();
  const previous = await activate(bob, prefs("Other track", true));
  service.receive({ id: "already-queued", sender: bob, text: "CONDITIONS" });
  const personal = new Accounts(db, { ...deps, ownerPhone: alice });
  const handler = createHandler(personal, { allowedOrigins: ["http://127.0.0.1:4561"], webhookSecret: null });
  const signup = await personal.signup({ phone: alice, preferences: prefs("Home track", true) }, "local");
  await expect(personal.signup({ phone: bob, preferences: prefs() }, "local")).rejects.toThrow("private");
  expect(() => personal.account(previous.token)).toThrow();
  const join = `JOIN ${signup.code}`;
  expect((await handler(new Request("http://127.0.0.1:4561/api/imessage/webhook", { method: "POST" }))).status).toBe(404);
  personal.receive({ id: "foreign", sender: bob, text: join });
  expect(personal.signupStatus(signup.id, signup.token).activated).toBe(false);
  personal.receive({ id: "owner", sender: alice, text: join });
  personal.schedule();
  await personal.drain();
  expect(sent.map(message => message.phone)).toEqual([alice, alice]);
});
test("morning opt-in follows the track timezone and sends at most once per day across restarts", async () => {
  const { service, db, deps, sent, activate } = setup();
  await activate(alice, prefs("Opted in", true)); await activate(bob, prefs("Opted out"));
  service.schedule(); service.schedule(); await service.drain();
  expect(sent).toEqual([{ phone: alice, body: "Forecast for Opted in" }]);
  const restarted = new Accounts(db, deps); restarted.schedule(); await restarted.drain();
  expect(sent).toHaveLength(1);
});
test("STOP cancels a morning forecast that is still being prepared", async () => {
  const { service, deps, sent, activate } = setup();
  const signup = await activate(alice, prefs("Track", true));
  let finish!: (text: string) => void;
  deps.digest = () => new Promise(resolve => { finish = resolve; });
  service.schedule(); const processing = service.drain();
  service.receive({ id: "stop", sender: alice, text: "STOP" });
  finish("Should not send"); await processing; await service.drain();
  expect(service.account(signup.token).paused).toBe(true);
  expect(sent).toHaveLength(1); expect(sent[0].body).toContain("paused");
});
test("weather failures are retried; an ambiguous send is not resent after restart", async () => {
  const { service, db, deps, sent, activate, advance } = setup();
  await activate(); let attempts = 0;
  deps.digest = async () => { if (++attempts === 1) throw new Error("weather offline"); return "Recovered forecast"; };
  service.receive({ id: "retry", sender: alice, text: "CONDITIONS" });
  await service.drain(); expect(sent).toHaveLength(0);
  advance(11000); await service.drain(); expect(sent[0].body).toBe("Recovered forecast");
  deps.provider.prepare = async () => async () => { throw new Error("Connection lost after dispatch"); };
  service.receive({ id: "ambiguous", sender: alice, text: "CONDITIONS" }); await service.drain();
  expect(service.health()).toContainEqual({ status: "uncertain", count: 1 });
  deps.provider.prepare = async phone => async body => { sent.push({ phone, body }); return "would-duplicate"; };
  const restarted = new Accounts(db, deps); advance(60000); await restarted.drain(); expect(sent).toHaveLength(1);
});
test("a save started before STOP cannot silently resume messaging", async () => {
  const { service, deps, activate } = setup(); const signup = await activate();
  let finish!: (timezone: string) => void;
  deps.timezone = () => new Promise(resolve => { finish = resolve; });
  const updating = service.update(signup.token, prefs("New track", true));
  service.receive({ id: "stop-during-save", sender: alice, text: "STOP" });
  finish("Asia/Hong_Kong");
  await expect(updating).rejects.toThrow("changed while saving");
  expect(service.account(signup.token).paused).toBe(true);
});
test("disconnect deletes only the authenticated account and its queued messages", async () => {
  const { service, activate, removed, sent } = setup();
  const a = await activate(), b = await activate(bob);
  service.receive({ id: "queued", sender: alice, text: "CONDITIONS" });
  await service.remove(a.token); await service.drain();
  expect(removed).toEqual([`user-${alice}`]); expect(sent).toHaveLength(0);
  expect(() => service.account(a.token)).toThrow(); expect(service.account(b.token)).toBeDefined();
});
test("HTTP webhook rejects forged or expired signatures and durably accepts an activation", async () => {
  const { service, db } = setup(), secret = "test-signing-secret";
  const signup = await service.signup({ phone: alice, preferences: prefs() }, "web-client");
  const handler = createHandler(service, { allowedOrigins: ["https://grip.test"], webhookSecret: secret });
  const raw = JSON.stringify({ event: "messages", message: { id: "hook-activation", platform: "iMessage", direction: "inbound", space: { id: "opaque-dm", platform: "iMessage", type: "dm" }, sender: { id: alice }, content: { type: "text", text: `JOIN ${signup.code}` } } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${raw}`).digest("hex");
  const request = (sig: string, time = timestamp) => new Request("https://api.test/api/imessage/webhook", { method: "POST", body: raw, headers: { "x-spectrum-timestamp": time, "x-spectrum-signature": sig } });
  expect((await handler(request("v0=forged"))).status).toBe(401);
  expect((await handler(request(signature, "1"))).status).toBe(401);
  expect(service.signupStatus(signup.id, signup.token).activated).toBe(false);
  expect((await handler(request(signature))).status).toBe(200);
  expect((await handler(request(signature))).status).toBe(200);
  expect(db.query("SELECT COUNT(*) AS count FROM inbox").get()).toEqual({ count: 1 });
  expect(service.signupStatus(signup.id, signup.token).activated).toBe(true);
});
test("account API requires a token, rejects foreign origins and always disables caching", async () => {
  const { service, activate } = setup(), signup = await activate();
  const handler = createHandler(service, { allowedOrigins: ["https://grip.test"], webhookSecret: "test" });
  const url = "https://api.test/api/imessage/account";
  expect((await handler(new Request(url))).status).toBe(401);
  expect((await handler(new Request(url, { headers: { Origin: "https://other.test", Authorization: `Bearer ${signup.token}` } }))).status).toBe(403);
  const response = await handler(new Request(url, { headers: { Origin: "https://grip.test", Authorization: `Bearer ${signup.token}` } }));
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
});

test("changing track after STOP preserves pause until an explicit resume", async () => {
  const { service, activate } = setup(); const signup = await activate(alice, prefs("Original", true));
  service.receive({ id: "paused", sender: alice, text: "STOP" });
  await service.update(signup.token, prefs("Different", true));
  expect(service.account(signup.token).paused).toBe(true);
  service.resume(signup.token);
  expect(service.account(signup.token).paused).toBe(false);
});
test("a never-dispatched morning job can move to a later time without duplicating a sent one", async () => {
  const { service, activate, advance, sent } = setup(); const signup = await activate(alice, prefs("Track", true));
  service.schedule();
  const updated = prefs("Track", true); updated.mornings.time = "08:00";
  await service.update(signup.token, updated);
  advance(3600000); service.schedule(); await service.drain();
  expect(sent).toHaveLength(1);
  await service.update(signup.token, updated); service.schedule(); await service.drain();
  expect(sent).toHaveLength(1);
});
test("deletion invalidates old challenges and a concurrent signup waits for removal", async () => {
  const { service, activate, deps } = setup(); const original = await activate();
  const oldPending = await service.signup({ phone: alice, preferences: prefs("Old pending") }, "old-pending");
  let finish!: () => void;
  deps.provider.remove = () => new Promise(resolve => { finish = resolve; });
  const removal = service.remove(original.token);
  while (!finish) await Bun.sleep(0);
  service.receive({ id: "old-join", sender: alice, text: `JOIN ${oldPending.code}` });
  expect(() => service.account(oldPending.token)).toThrow();
  expect(service.account(original.token).deleting).toBe(true);
  const nextSignup = service.signup({ phone: alice, preferences: prefs("New pending") }, "new-pending");
  finish(); await removal;
  const signup = await nextSignup;
  service.receive({ id: "new-join", sender: alice, text: `JOIN ${signup.code}` });
  expect(service.account(signup.token).preferences.track.name).toBe("New pending");
});
test("control replies are bounded while STOP always takes effect", async () => {
  const { service, activate, sent } = setup(); const signup = await activate();
  for (let i = 0; i < 100; i++) service.receive({ id: `help-${i}`, sender: alice, text: "HELP" });
  await service.drain(100);
  expect(sent).toHaveLength(10);
  service.receive({ id: "stop-after-help", sender: alice, text: "STOP" });
  expect(service.account(signup.token).paused).toBe(true);
});
test("a timely activation is still confirmed after the signup deadline", async () => {
  const { service, activate, advance } = setup(); const signup = await activate();
  advance(16 * 60000);
  expect(service.signupStatus(signup.id, signup.token).activated).toBe(true);
});
test("expired registrations free only numbers created by this service", async () => {
  const { service, deps, advance, removed } = setup();
  deps.provider.register = async phone => ({ id: `user-${phone}`, assignedNumber: "+15555550999", created: phone === alice });
  await service.signup({ phone: alice, preferences: prefs() }, "a");
  await service.signup({ phone: bob, preferences: prefs() }, "b");
  advance(16 * 60000); await service.cleanupRegistrations();
  expect(removed).toEqual([`user-${alice}`]);
});
