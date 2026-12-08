import { afterEach, expect, test } from "bun:test";
import { createClassComponent } from "svelte/legacy";
import { flushSync } from "svelte";
import MessageSignup from "../src/components/MessageSignup.svelte";
import type { MessageAccount } from "../src/lib/messaging";

const originalFetch = globalThis.fetch;
const secret = "a".repeat(43);
const track = { name: "Original track", lat: 22.5, lon: 114, timezone: "Asia/Hong_Kong" };
let component: ReturnType<typeof createClassComponent> | null = null;
afterEach(() => { component?.$destroy(); component = null; document.body.innerHTML = ""; sessionStorage.clear(); globalThis.fetch = originalFetch; });
function open() {
  const target = document.createElement("div"); document.body.appendChild(target);
  component = createClassComponent({ component: MessageSignup, target, props: { open: true, currentTrack: track } });
  flushSync(); return component;
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 100; i++) { flushSync(); if (condition()) return; await Bun.sleep(1); }
  throw new Error("The component did not reach the expected state");
}
const account = (): MessageAccount => ({ preferences: { track, mornings: { enabled: true, time: "07:00", weekdays: [0, 6] } }, paused: false, deleting: false, assignedNumber: "+15555550999" });

test("reopening refreshes STOP status and saving preferences never invokes Resume", async () => {
  let profile = account(); const methods: string[] = [];
  sessionStorage.setItem("gc_imessage_session", JSON.stringify({ secret, pending: null }));
  globalThis.fetch = (async (url, options) => { methods.push(`${options?.method} ${url}`); return Response.json(profile); }) as typeof fetch;
  const comp = open();
  await until(() => !!document.querySelector("form") && document.body.textContent!.includes("Connected via"));
  comp.$set({ open: false }); flushSync(); profile = { ...profile, paused: true };
  comp.$set({ open: true });
  await until(() => document.body.textContent!.includes("Messages are paused"));
  document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await until(() => document.body.textContent!.includes("preferences are saved"));
  expect(methods.filter(method => method.startsWith("GET"))).toHaveLength(2);
  expect(methods.some(method => method.includes("/resume"))).toBe(false);
  expect(document.body.textContent).toContain("Messages are paused");
});
test("an activated signup completes even when the user returns after its deadline", async () => {
  sessionStorage.setItem("gc_imessage_session", JSON.stringify({ secret, pending: { id: "pending-id", token: secret, code: "A".repeat(16), assignedNumber: "+15555550999", expiresAt: Date.now() - 1000 } }));
  globalThis.fetch = (async url => Response.json(String(url).includes("/signup/") ? { activated: true } : account())) as typeof fetch;
  open();
  await until(() => document.body.textContent!.includes("Connected. Text CONDITIONS"));
  expect(document.body.textContent).not.toContain("expired");
  expect(JSON.parse(sessionStorage.getItem("gc_imessage_session")!).pending).toBeNull();
});
test("a chosen track survives returning from the track picker", async () => {
  sessionStorage.setItem("gc_imessage_session", JSON.stringify({ secret, pending: null }));
  globalThis.fetch = (async () => Response.json(account())) as typeof fetch;
  const comp = open(); await until(() => document.body.textContent!.includes("Connected via"));
  comp.$set({ open: false }); flushSync();
  comp.useTrack({ ...track, name: "Chosen track" }); comp.$set({ open: true });
  await until(() => document.body.textContent!.includes("Chosen track") && !document.querySelector("button[type=submit]:disabled"));
  expect(document.body.textContent).toContain("Chosen track");
});
test("a revoked session returns to the signup form", async () => {
  sessionStorage.setItem("gc_imessage_session", JSON.stringify({ secret, pending: null }));
  globalThis.fetch = (async () => Response.json({ error: "Connect your number again." }, { status: 401 })) as typeof fetch;
  open(); await until(() => document.body.textContent!.includes("Connect your number again."));
  expect(document.querySelector('input[type="tel"]')).not.toBeNull();
  expect(JSON.parse(sessionStorage.getItem("gc_imessage_session")!).secret).toBe("");
});
