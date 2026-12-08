import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

test("navigation updates online, falls back offline, and never caches account API data", async () => {
  const listeners: Record<string, (event: unknown) => void> = {};
  const stored = new Map<string, Response>([["https://grip.test/", new Response("old build")]]);
  let offline = false;
  const cache = { put: async (request: Request, response: Response) => { stored.set(request.url, response); } };
  runInNewContext(await Bun.file(new URL("../public/sw.js", import.meta.url)).text(), {
    self: { location: { origin: "https://grip.test" }, addEventListener: (name: string, fn: (e: unknown) => void) => { listeners[name] = fn; } },
    caches: { open: async () => cache, match: async (request: Request) => stored.get(request.url)?.clone() },
    fetch: async () => { if (offline) throw new Error("offline"); return new Response("new build"); },
    URL, Response, AbortSignal,
  });
  function fetchThroughWorker(url: string) {
    let result: Promise<Response> | undefined;
    listeners.fetch({ request: new Request(url), respondWith: (response: Promise<Response>) => { result = response; } });
    return result;
  }
  expect(await (await fetchThroughWorker("https://grip.test/"))!.text()).toBe("new build");
  offline = true;
  expect(await (await fetchThroughWorker("https://grip.test/"))!.text()).toBe("new build");
  expect(fetchThroughWorker("https://grip.test/api/profile")).toBeUndefined();
  expect(fetchThroughWorker("https://messages.test/api/profile")).toBeUndefined();
  expect(fetchThroughWorker("https://messages.test/profile")).toBeUndefined();
  await expect(fetchThroughWorker("https://api.open-meteo.com/v1/forecast")).rejects.toThrow("offline");
});
