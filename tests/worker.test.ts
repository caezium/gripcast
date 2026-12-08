import { expect, test } from "bun:test";
import worker from "../worker/src/index";

test("an oversized ignored multipart field is rejected before any storage write", async () => {
  let writes = 0;
  const env = { ALLOWED_ORIGIN: "*", XRK_BUCKET: { put: async () => { writes++; } }, DB: { prepare: () => { writes++; throw new Error("unexpected write"); } } } as unknown as Env;
  const body = new FormData();
  body.set("meta", JSON.stringify({ laps: [50] }));
  body.set("ignored", new Blob([new Uint8Array(13 * 1024 * 1024)]));
  const request = new Request("https://test/contribute", { method: "POST", body });
  expect(request.headers.has("content-length")).toBe(false);
  const response = await worker.fetch(request, env);
  expect(response.status).toBe(413);
  expect(writes).toBe(0);
});
test("unknown coordinates stay null and lap count is derived from actual laps", async () => {
  let args: unknown[] = [];
  const env = { ALLOWED_ORIGIN: "*", DB: { prepare: () => ({ bind: (...values: unknown[]) => { args = values; return { run: async () => ({ success: true }) }; } }) } } as unknown as Env;
  const body = new FormData();
  body.set("meta", JSON.stringify({ track: "Test", lat: null, lon: null, nLaps: 1000, laps: [50, 51] }));
  expect((await worker.fetch(new Request("https://test/contribute", { method: "POST", body }), env)).status).toBe(200);
  expect(args[2]).toBeNull(); expect(args[3]).toBeNull(); expect(args[8]).toBe(2);
});
