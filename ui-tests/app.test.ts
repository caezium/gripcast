import { afterEach, expect, test } from "bun:test";
import { createClassComponent } from "svelte/legacy";
import { flushSync } from "svelte";
import App from "../src/App.svelte";
import Contribute from "../src/components/Contribute.svelte";

let component: ReturnType<typeof createClassComponent> | null = null;
afterEach(() => { component?.$destroy(); component = null; document.body.innerHTML = ""; localStorage.clear(); });
test("the app mounts on the upgraded Svelte runtime and exposes signup", () => {
  const target = document.createElement("div"); document.body.appendChild(target);
  component = createClassComponent({ component: App, target }); flushSync();
  expect(document.body.textContent).toContain("Get conditions by iMessage");
});
test("uploading lap times requires an explicit submit and waits for a server receipt", async () => {
  const target = document.createElement("div"); document.body.appendChild(target);
  component = createClassComponent({ component: Contribute, target, props: { open: true } }); flushSync();
  const textarea = document.querySelector("textarea")!;
  textarea.value = "50.40\n50.30"; textarea.dispatchEvent(new Event("input", { bubbles: true })); flushSync();
  const use = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes("use these"))!;
  use.click(); flushSync();
  const original = globalThis.fetch;
  const uploads: FormData[] = [];
  globalThis.fetch = Object.assign(async (_input: unknown, init?: RequestInit) => {
    if (init?.body instanceof FormData) uploads.push(init.body);
    return Response.json({ ok: true }, { status: 201 });
  }, { preconnect: original.preconnect });
  try {
    expect(uploads).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/share my laps|save locally/i);
    document.querySelector("form")!.requestSubmit();
    for (let i = 0; i < 10; i++) { await Promise.resolve(); flushSync(); }
    expect(uploads).toHaveLength(1);
    expect(uploads[0].has("file")).toBe(false);
    expect(JSON.parse(String(uploads[0].get("meta"))).laps).toEqual([50.4, 50.3]);
    expect(document.body.textContent).toContain("Laps uploaded.");
    expect(localStorage.getItem("gc_saved_laps_v1")).toBeNull();
  } finally {
    globalThis.fetch = original;
  }
});
