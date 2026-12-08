import type { Database } from "bun:sqlite";
import { isLapTime, MAX_CONTRIBUTION_LAPS, type ContribMeta } from "../../src/lib/contribution-data";
import { PayloadTooLarge, readLimitedBody } from "../../worker/src/body";

const MAX_BODY_BYTES = 128 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function metadata(input: unknown): ContribMeta | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const data: Record<string, unknown> = Object.fromEntries(Object.entries(input));
  const { track, lat, lon, klass, date, time, laps } = data;
  const coordinate = (value: unknown, max: number): value is number | null =>
    value === null || (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= max);
  if (typeof track !== "string" || typeof klass !== "string" || typeof date !== "string" || typeof time !== "string"
    || !coordinate(lat, 90) || !coordinate(lon, 180)
    || !Array.isArray(laps) || !laps.length || laps.length > MAX_CONTRIBUTION_LAPS || !laps.every(isLapTime)) return null;
  return { track: track.trim().slice(0, 120), lat, lon, klass: klass.trim().slice(0, 40), date: date.slice(0, 40), time: time.slice(0, 40), laps };
}

function json(body: object, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export function privateContributions(db: Database, origin: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS lap_contributions (
    id TEXT PRIMARY KEY,
    metadata TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  const insert = db.query("INSERT INTO lap_contributions (id, metadata, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING");
  const lookup = db.query<{ metadata: string }, [string]>("SELECT metadata FROM lap_contributions WHERE id = ?");

  return async (request: Request) => {
    if (request.method !== "POST") return json({ error: "Use POST to upload laps." }, 405);
    if (request.headers.get("origin") !== origin) return json({ error: "Upload from the GripCast dashboard." }, 403);
    const contentType = request.headers.get("content-type");
    if (!contentType?.startsWith("multipart/form-data;")) return json({ error: "Invalid upload format." }, 415);

    let id: string;
    let data: ContribMeta | null;
    try {
      const body = await readLimitedBody(request, MAX_BODY_BYTES);
      const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
      const key = form.get("id"), meta = form.get("meta");
      if ([...form.keys()].length !== 2 || typeof key !== "string" || !uuid.test(key) || typeof meta !== "string") {
        return json({ error: "Expected lap data." }, 400);
      }
      id = key.toLowerCase();
      data = metadata(JSON.parse(meta));
    } catch (error) {
      if (error instanceof PayloadTooLarge) return json({ error: "This session is too large to upload." }, 413);
      return json({ error: "Couldn't read this lap data." }, 400);
    }
    if (!data) return json({ error: "Invalid lap times or session details." }, 400);

    const payload = JSON.stringify(data);
    try {
      if (insert.run(id, payload, new Date().toISOString()).changes) return json({ ok: true, id }, 201);
      if (lookup.get(id)?.metadata === payload) return json({ ok: true, id }, 200);
      return json({ error: "This upload changed. Reopen the form and try again." }, 409);
    } catch {
      return json({ error: "Couldn't store these laps. Try again." }, 503);
    }
  };
}
