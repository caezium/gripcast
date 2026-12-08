import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { get } from "svelte/store";
import { app, loadPlace, selectDay, refreshPlace, view } from "../src/lib/stores";

const originalFetch = globalThis.fetch;
let latitude = 10;
const dates = ["2026-12-05", "2026-12-06", "2026-12-07"];
const hourly = (date: string, peak = 12) => ({ hourly: {
  time: Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, "0")}:00`),
  weather_code: Array(24).fill(0), temperature_2m: Array.from({ length: 24 }, (_, h) => h === peak ? 22 : 42),
  apparent_temperature: Array(24).fill(22), precipitation: Array(24).fill(0), cloud_cover: Array(24).fill(5),
  wind_speed_10m: Array(24).fill(5), wind_gusts_10m: Array(24).fill(7), relative_humidity_2m: Array(24).fill(50),
  surface_pressure: Array(24).fill(1013), wind_direction_10m: Array(24).fill(0),
} });
const weather = () => ({ utc_offset_seconds: 0, timezone_abbreviation: "UTC", current: {
  temperature_2m: 22, apparent_temperature: 22, precipitation: 0, weather_code: 0, cloud_cover: 5,
  wind_speed_10m: 5, wind_gusts_10m: 7, relative_humidity_2m: 50, surface_pressure: 1013, wind_direction_10m: 0,
}, daily: { time: dates, sunrise: dates.map(d => `${d}T06:00`), sunset: dates.map(d => `${d}T18:00`) } });
let onHourly: (date: string) => Response | Promise<Response>;
beforeEach(() => {
  setSystemTime(new Date("2026-12-05T10:00:00Z"));
  onHourly = date => Response.json(hourly(date));
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.searchParams.has("current")) return Response.json(weather());
    if (url.searchParams.has("hourly")) return onHourly(url.searchParams.get("start_date")!);
    return Response.json({ elements: [] });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; setSystemTime(); });
const load = () => loadPlace(++latitude, 10, "Test track");

test("a failed selected date never displays live conditions under the future date", async () => {
  await load();
  onHourly = () => new Response("offline", { status: 503 });
  await selectDay(1);
  expect(get(app).selDate).toBe(dates[1]);
  expect(get(app).hourlyStatus).toBe("error");
  expect(get(view)).toBeNull();
});
test("a slow prior day cannot change the newer date's selected peak hour", async () => {
  await load();
  let resolveOld!: (r: Response) => void;
  onHourly = date => date === dates[1] ? new Promise(r => { resolveOld = r; }) : Response.json(hourly(date, 16));
  const old = selectDay(1);
  await selectDay(2);
  const selectedHour = get(app).selHour;
  resolveOld(Response.json(hourly(dates[1], 8)));
  await old;
  expect(get(app).selDate).toBe(dates[2]);
  expect(get(app).selHour).toBe(selectedHour);
  expect(get(app).hourly[dates[1]]).toBeDefined();
});
test("live refresh rolls the date over at track-local midnight", async () => {
  await load();
  setSystemTime(new Date("2026-12-06T00:01:00Z"));
  await refreshPlace();
  expect(get(app).todayISO).toBe(dates[1]);
  expect(get(app).selDate).toBe(dates[1]);
  expect(get(app).selHour).toBe(0);
  expect(get(app).hourlyStatus).toBe("ready");
});
test("a failed refresh does not clobber a newer selection's loading state", async () => {
  await load();
  let rejectRefresh!: (e: Error) => void, resolveSelection!: (r: Response) => void;
  onHourly = date => date === dates[0] ? new Promise((_, reject) => { rejectRefresh = reject; }) : new Promise(resolve => { resolveSelection = resolve; });
  const refreshing = refreshPlace(true);
  while (!rejectRefresh) await Bun.sleep(0);
  const selection = selectDay(1);
  rejectRefresh(new Error("offline"));
  await refreshing;
  expect(get(app).hourlyStatus).toBe("loading");
  resolveSelection(Response.json(hourly(dates[1])));
  await selection;
  expect(get(app).hourlyStatus).toBe("ready");
});
