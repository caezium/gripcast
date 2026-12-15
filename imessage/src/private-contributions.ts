import type { Database } from "bun:sqlite";
import { fastestFlyingLap, isLapTime, MAX_CONTRIBUTION_LAPS, type ContribMeta } from "../../src/lib/contribution-data";
import { forecastSlot, type LapForecastInput, type SavedLapForecast } from "../../src/lib/lap-forecast";
import { KART_CLASS } from "../../src/lib/laptime";
import { PayloadTooLarge, readLimitedBody } from "../../worker/src/body";

const MAX_BODY_BYTES = 128 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TRACK_TOLERANCE = 0.001;

function coordinate(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= max;
}

function metadata(input: unknown): ContribMeta | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const data: Record<string, unknown> = Object.fromEntries(Object.entries(input));
  const { track, lat, lon, klass, date, time, laps } = data;
  if (typeof track !== "string" || typeof klass !== "string" || typeof date !== "string" || typeof time !== "string"
    || (lat !== null && !coordinate(lat, 90)) || (lon !== null && !coordinate(lon, 180))
    || !Array.isArray(laps) || !laps.length || laps.length > MAX_CONTRIBUTION_LAPS || !laps.every(isLapTime)) return null;
  return { track: track.trim().slice(0, 120), lat, lon, klass: klass.trim().slice(0, 40), date: date.slice(0, 40), time: time.slice(0, 40), laps };
}

function forecastInput(input: unknown): (LapForecastInput & { id: string }) | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const data: Record<string, unknown> = Object.fromEntries(Object.entries(input));
  const { id, track, lat, lon, klass, date, hour, timezone, predicted } = data;
  if (typeof id !== "string" || !uuid.test(id) || typeof track !== "string" || !track.trim()
    || !coordinate(lat, 90) || !coordinate(lon, 180) || klass !== KART_CLASS
    || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || typeof hour !== "number" || !Number.isInteger(hour) || hour < 0 || hour > 23
    || typeof timezone !== "string" || !timezone || timezone.length > 100 || !isLapTime(predicted)) return null;
  const day = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date) return null;
  return { id: id.toLowerCase(), track: track.trim().slice(0, 120), lat, lon, klass, date, hour, timezone, predicted };
}

function localSlot(timezone: string, now: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  return forecastSlot(`${parts.year}-${parts.month}-${parts.day}`, Number(parts.hour));
}

function json(body: object, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export function privateContributions(db: Database, origin: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS lap_contributions (
    id TEXT PRIMARY KEY,
    metadata TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lap_forecasts (
    id TEXT PRIMARY KEY,
    track TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, klass TEXT NOT NULL,
    date TEXT NOT NULL, hour INTEGER NOT NULL, timezone TEXT NOT NULL, predicted REAL NOT NULL,
    capturedAt TEXT NOT NULL,
    contributionId TEXT UNIQUE REFERENCES lap_contributions(id),
    actual REAL
  )`);
  const insert = db.query("INSERT INTO lap_contributions (id, metadata, created_at) VALUES (?, ?, ?)");
  const lookup = db.query<{ metadata: string }, [string]>("SELECT metadata FROM lap_contributions WHERE id = ?");
  const columns = "id, track, lat, lon, klass, date, hour, timezone, predicted, capturedAt, actual, contributionId";
  const forecastById = db.query<SavedLapForecast, [string]>(`SELECT ${columns} FROM lap_forecasts WHERE id = ?`);
  const forecastByUpload = db.query<SavedLapForecast, [string]>(`SELECT ${columns} FROM lap_forecasts WHERE contributionId = ?`);
  const listForecasts = db.query<SavedLapForecast, [number, number, number]>(`
    SELECT ${columns} FROM lap_forecasts WHERE abs(lat - ?1) <= ?3 AND abs(lon - ?2) <= ?3
    ORDER BY capturedAt DESC, id DESC
  `);
  const insertForecast = db.query(`INSERT INTO lap_forecasts
    (id, track, lat, lon, klass, date, hour, timezone, predicted, capturedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const linkForecast = db.query("UPDATE lap_forecasts SET contributionId = ?, actual = ? WHERE id = ?");
  const unlinkForecast = db.query<SavedLapForecast, [string, string]>(`
    UPDATE lap_forecasts SET contributionId = NULL, actual = NULL WHERE id = ? AND contributionId = ?
    RETURNING ${columns}
  `);

  const undoComparison = db.transaction((id: string, contributionId: string) => {
    const undone = unlinkForecast.get(id, contributionId);
    if (undone) return json({ forecast: undone }, 200);
    const forecast = forecastById.get(id);
    if (!forecast) return json({ error: "That saved forecast is unavailable." }, 404);
    if (forecast.contributionId === null) return json({ forecast }, 200);
    return json({ error: "This comparison changed. Showing the latest session.", forecast }, 409);
  });

  const saveForecast = db.transaction((data: LapForecastInput & { id: string }) => {
    const existing = forecastById.get(data.id);
    if (existing) {
      const unchanged = Object.entries(data).every(([key, value]) => existing[key as keyof SavedLapForecast] === value);
      if (unchanged) return json({ forecast: existing }, 200);
      return json({ error: "This forecast changed. Try saving it again." }, 409);
    }
    const now = new Date();
    try {
      if (forecastSlot(data.date, data.hour) < localSlot(data.timezone, now)) {
        return json({ error: "Choose the current hour or a future hour to save a forecast." }, 400);
      }
    } catch {
      return json({ error: "Invalid track time zone." }, 400);
    }
    const capturedAt = now.toISOString();
    insertForecast.run(data.id, data.track, data.lat, data.lon, data.klass, data.date, data.hour, data.timezone, data.predicted, capturedAt);
    return json({ forecast: { ...data, capturedAt, actual: null, contributionId: null } }, 201);
  });

  async function forecasts(request: Request, url: URL) {
    if (url.pathname !== "/api/lap-forecasts") {
      const match = url.pathname.match(/^\/api\/lap-forecasts\/([^/]+)\/comparison\/([^/]+)$/);
      if (!match || !uuid.test(match[1]) || !uuid.test(match[2])) return json({ error: "Comparison not found." }, 404);
      if (request.method !== "DELETE") return json({ error: "Use DELETE to undo a comparison." }, 405);
      return undoComparison.immediate(match[1].toLowerCase(), match[2].toLowerCase());
    }
    if (request.method === "GET") {
      const lat = Number(url.searchParams.get("lat")?.trim() || NaN), lon = Number(url.searchParams.get("lon")?.trim() || NaN);
      if (!coordinate(lat, 90) || !coordinate(lon, 180)) return json({ error: "Choose a track first." }, 400);
      return json({ forecasts: listForecasts.all(lat, lon, TRACK_TOLERANCE) }, 200);
    }
    if (request.method !== "POST") return json({ error: "Use GET or POST for lap forecasts." }, 405);
    if (!request.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Use JSON to save a forecast." }, 415);
    let input: unknown;
    try {
      input = JSON.parse(new TextDecoder().decode(await readLimitedBody(request, 4096)));
    } catch (error) {
      if (error instanceof PayloadTooLarge) return json({ error: "This forecast is too large to save." }, 413);
      return json({ error: "Couldn't read this forecast." }, 400);
    }
    const data = forecastInput(input);
    if (!data) return json({ error: "Invalid lap forecast details." }, 400);
    return saveForecast.immediate(data);
  }

  const storeUpload = db.transaction((id: string, data: ContribMeta, forecastId: string | null) => {
    const payload = JSON.stringify(data);
    const existing = lookup.get(id);
    if (existing) {
      const comparison = forecastByUpload.get(id);
      if (existing.metadata === payload && (comparison?.id ?? null) === forecastId) {
        return json(comparison ? { ok: true, id, comparison } : { ok: true, id }, 200);
      }
      return json({ error: "This upload changed. Reopen the form and try again." }, 409);
    }

    let comparison: SavedLapForecast | null = null;
    if (forecastId) {
      const saved = forecastById.get(forecastId);
      if (!saved) return json({ error: "That saved forecast is unavailable." }, 400);
      if (saved.actual !== null) return json({ error: "That forecast already has an uploaded session." }, 409);
      if (data.lat === null || data.lon === null || data.klass !== saved.klass
        || Math.abs(data.lat - saved.lat) > TRACK_TOLERANCE || Math.abs(data.lon - saved.lon) > TRACK_TOLERANCE) {
        return json({ error: "Choose a forecast for this track and kart class." }, 400);
      }
      const actual = fastestFlyingLap(data.laps);
      if (actual === null) return json({ error: "A comparison needs a lap between 15 and 180 seconds." }, 400);
      comparison = { ...saved, actual, contributionId: id };
    }

    insert.run(id, payload, new Date().toISOString());
    if (comparison) linkForecast.run(id, comparison.actual, comparison.id);
    return json(comparison ? { ok: true, id, comparison } : { ok: true, id }, 201);
  });

  return async (request: Request) => {
    const url = new URL(request.url);
    const source = request.headers.get("origin");
    if (url.pathname === "/api/lap-forecasts" || url.pathname.startsWith("/api/lap-forecasts/")) {
      if (source !== origin && (source !== null || request.method !== "GET")) {
        return json({ error: "Open the GripCast dashboard to access lap forecasts." }, 403);
      }
      try { return await forecasts(request, url); }
      catch { return json({ error: "Couldn't access saved forecasts. Try again." }, 503); }
    }
    if (request.method !== "POST") return json({ error: "Use POST to upload laps." }, 405);
    if (source !== origin) return json({ error: "Upload from the GripCast dashboard." }, 403);
    const contentType = request.headers.get("content-type");
    if (!contentType?.startsWith("multipart/form-data;")) return json({ error: "Invalid upload format." }, 415);

    let id: string;
    let data: ContribMeta | null;
    let forecastId: string | null;
    try {
      const body = await readLimitedBody(request, MAX_BODY_BYTES);
      const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
      const key = form.get("id"), meta = form.get("meta"), forecast = form.get("forecastId");
      if ([...form.keys()].length !== (forecast === null ? 2 : 3) || typeof key !== "string" || !uuid.test(key)
        || typeof meta !== "string" || (forecast !== null && (typeof forecast !== "string" || !uuid.test(forecast)))) {
        return json({ error: "Expected lap data." }, 400);
      }
      id = key.toLowerCase();
      forecastId = forecast?.toLowerCase() ?? null;
      data = metadata(JSON.parse(meta));
    } catch (error) {
      if (error instanceof PayloadTooLarge) return json({ error: "This session is too large to upload." }, 413);
      return json({ error: "Couldn't read this lap data." }, 400);
    }
    if (!data) return json({ error: "Invalid lap times or session details." }, 400);
    try {
      return storeUpload.immediate(id, data, forecastId);
    } catch {
      return json({ error: "Couldn't store these laps. Try again." }, 503);
    }
  };
}
