import { expect, test } from "bun:test";
import { flushSync } from "svelte";
import { createClassComponent } from "svelte/legacy";
import SearchModal from "../src/components/SearchModal.svelte";

function mountSearch() {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const search = createClassComponent({ component: SearchModal, target, props: { open: true } });
  flushSync();
  const input = target.querySelector("input")!;
  return {
    target, search, input,
    type(value: string) {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    },
    dispose() {
      search.$destroy();
      target.remove();
    },
  };
}

test.each(["clearing", "closing and reopening"])("%s search cancels the pending lookup", async (action) => {
  const picker = mountSearch();
  try {
    picker.type("51.5,-0.12");
    if (action === "clearing") {
      picker.target.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click();
    } else {
      picker.search.$set({ open: false });
      flushSync();
      picker.search.$set({ open: true });
      flushSync();
    }
    await Bun.sleep(280);
    flushSync();
    expect(picker.target.querySelector("input")?.value).toBe("");
    expect(picker.target.querySelector(".sugg")?.textContent).toContain("South Garda Karting");
    expect(picker.target.textContent).not.toContain("51.5000, -0.1200");
  } finally {
    picker.dispose();
  }
});

test("a late place lookup cannot replace a newer coordinate result", async () => {
  const originalFetch = globalThis.fetch;
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  globalThis.fetch = Object.assign((input: RequestInfo | URL) => {
    if (String(input).includes("photon.komoot.io")) {
      started.resolve();
      return response.promise;
    }
    return Promise.resolve(Response.json({ elements: [] }));
  }, { preconnect: originalFetch.preconnect });
  const picker = mountSearch();
  try {
    picker.type("Previous place");
    await started.promise;
    picker.type("51.5,-0.12");
    await Bun.sleep(280);
    flushSync();
    expect(picker.target.textContent).toContain("51.5000, -0.1200");

    response.resolve(Response.json({ features: [{
      geometry: { type: "Point", coordinates: [10, 20] },
      properties: { name: "Previous place" },
    }] }));
    await Bun.sleep(0);
    flushSync();
    expect(picker.target.textContent).toContain("51.5000, -0.1200");
    expect(picker.target.textContent).not.toContain("Previous place");
  } finally {
    picker.dispose();
    globalThis.fetch = originalFetch;
  }
});
