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

test("saved forecasts keep the original estimate and match only one valid session", async () => {
  const db = new Database(":memory:");
  try {
    const origin = "http://127.0.0.1:4561";
    const handle = privateContributions(db, origin);
    const id = crypto.randomUUID();
    const date = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const forecast = { id, track: "Test track", lat: 50, lon: 1.2, klass: "IAME X30 Senior",
      date, hour: 12, timezone: "Europe/London", predicted: 48.2 };
    const endpoint = origin + "/api/lap-forecasts";
    const save = (body = forecast, source = origin) =>
      handle(new Request(endpoint, { method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
    const list = (lat = 50, source?: string) =>
      handle(new Request(endpoint + "?lat=" + lat + "&lon=1.2", { headers: source ? { Origin: source } : undefined }));
    const undo = (uploadId: string, source = origin) =>
      handle(new Request(`${endpoint}/${id}/comparison/${uploadId}`, { method: "DELETE", headers: { Origin: source } }));
    const meta = {
      track: forecast.track, lat: forecast.lat, lon: forecast.lon, klass: forecast.klass,
      date: "", time: "", laps: [3, 190, 51.8, 49.37, 50.1],
    };
    const upload = (uploadId: string, data = meta, match?: string) => {
      const body = new FormData();
      body.set("id", uploadId);
      body.set("meta", JSON.stringify(data));
      if (match) body.set("forecastId", match);
      return handle(new Request(origin + "/api/contribute", { method: "POST", headers: { Origin: origin }, body }));
    };

    expect((await save(forecast, "https://other.test")).status).toBe(403);
    expect((await list(50, "https://other.test")).status).toBe(403);
    expect((await save({ ...forecast, date: "2000-01-01" })).status).toBe(400);
    expect((await save({ ...forecast, date: "2050-02-30" })).status).toBe(400);
    const savedResponse = await save();
    expect(savedResponse.status).toBe(201);
    const { forecast: snapshot } = await savedResponse.json();
    expect(snapshot).toEqual({ ...forecast, capturedAt: expect.any(String), actual: null, contributionId: null });
    expect((await save()).status).toBe(200);
    expect((await save({ ...forecast, predicted: 49 })).status).toBe(409);
    expect(await (await list(52)).json()).toEqual({ forecasts: [] });

    const uploadId = crypto.randomUUID();
    expect((await upload(uploadId, { ...meta, lat: 50.1 }, id)).status).toBe(400);
    expect((await upload(uploadId, { ...meta, klass: "Rental" }, id)).status).toBe(400);
    expect((await upload(uploadId, { ...meta, laps: [3, 190] }, id)).status).toBe(400);
    expect(db.query("SELECT id FROM lap_contributions").all()).toEqual([]);
    const uploaded = await upload(uploadId, meta, id);
    expect(uploaded.status).toBe(201);
    const result = { ok: true, id: uploadId, comparison: { ...snapshot, actual: 49.37, contributionId: uploadId } };
    expect(await uploaded.json()).toEqual(result);
    const retried = await upload(uploadId, meta, id);
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual(result);
    expect((await upload(uploadId)).status).toBe(409);
    expect((await upload(crypto.randomUUID(), meta, id)).status).toBe(409);
    expect(await (await list(50.0001)).json()).toEqual({ forecasts: [result.comparison] });
    expect(db.query("SELECT id FROM lap_contributions").all()).toEqual([{ id: uploadId }]);

    expect((await undo(uploadId, "https://other.test")).status).toBe(403);
    expect((await undo(crypto.randomUUID())).status).toBe(409);
    expect(await (await list()).json()).toEqual({ forecasts: [result.comparison] });
    const undone = await undo(uploadId);
    expect(undone.status).toBe(200);
    expect(await undone.json()).toEqual({ forecast: snapshot });
    expect((await undo(uploadId)).status).toBe(200);
    expect(await (await list()).json()).toEqual({ forecasts: [snapshot] });
    expect(db.query("SELECT id, metadata FROM lap_contributions").all()).toEqual([{ id: uploadId, metadata: JSON.stringify(meta) }]);
    expect((await upload(uploadId, meta, id)).status).toBe(409);

    const replacementId = crypto.randomUUID();
    const replacement = {
      ...snapshot, contributionId: replacementId, actual: 48.9,
    };
    expect((await upload(replacementId, { ...meta, laps: [48.9, 50] }, id)).status).toBe(201);
    const stale = await undo(uploadId);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ forecast: replacement });
    expect(await (await list()).json()).toEqual({ forecasts: [replacement] });
    expect(db.query("SELECT count(*) AS total FROM lap_contributions").get()).toEqual({ total: 2 });
  } finally {
    db.close();
  }
});
