import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { privateContributions } from "../imessage/src/private-contributions";

test("private uploads store validated lap data once and reject foreign origins and files", async () => {
  const db = new Database(":memory:");
  try {
    const origin = "http://127.0.0.1:4561";
    const handle = privateContributions(db, origin);
    const id = crypto.randomUUID();
    const meta = { track: "Test track", lat: null, lon: null, klass: "Rental", date: "", time: "", laps: [42.7, 42.9] };
    const request = (fields = { ...meta, handle: "discard me" }, source = origin, rawFile = false) => {
      const body = new FormData();
      body.set("id", id);
      body.set("meta", JSON.stringify(fields));
      if (rawFile) body.set("file", new File(["fixture"], "session.xrk"));
      return new Request(origin + "/api/contribute", { method: "POST", headers: { Origin: source }, body });
    };
    expect((await handle(request(undefined, "https://other.test"))).status).toBe(403);
    expect((await handle(request(undefined, origin, true))).status).toBe(400);
    expect((await handle(request({ ...meta, handle: "", laps: [600] }))).status).toBe(400);
    expect((await handle(request({ ...meta, handle: "x".repeat(128 * 1024) }))).status).toBe(413);
    expect((await handle(request())).status).toBe(201);
    expect((await handle(request())).status).toBe(200);
    expect((await handle(request({ ...meta, handle: "", laps: [42.8] }))).status).toBe(409);
    expect(db.query("SELECT metadata FROM lap_contributions").all()).toEqual([{ metadata: JSON.stringify(meta) }]);
  } finally {
    db.close();
  }
});
