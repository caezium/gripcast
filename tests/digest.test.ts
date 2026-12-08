import { afterEach, expect, setSystemTime, test } from "bun:test";
import { buildDigest } from "../imessage/src/digest";
import { scoreOf } from "../src/lib/score";
import { theoreticalLap, fmtLap } from "../src/lib/laptime";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; setSystemTime(); });
function forecasts() {
  const good = { temp: 22, feels: 22, wind: 5, gust: 7, precip: 0, code: 0, cloud: 5, humidity: 50, pressure: 1013, dir: 0 };
  const lesser = { ...good, temp: 42, feels: 42 };
  globalThis.fetch = (async input => {
    const url = new URL(String(input));
    if (url.searchParams.has("current")) return Response.json({ utc_offset_seconds: 0, current: {
      temperature_2m: 22, apparent_temperature: 22, wind_speed_10m: 5, wind_gusts_10m: 7, precipitation: 0, weather_code: 0, cloud_cover: 5,
    }, daily: { time: ["2026-12-05"] } });
    const date = url.searchParams.get("start_date");
    return Response.json({ hourly: {
      time: Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, "0")}:00`),
      temperature_2m: Array.from({ length: 24 }, (_, h) => h === 12 ? 22 : 42),
      apparent_temperature: Array.from({ length: 24 }, (_, h) => h === 12 ? 22 : 42),
      weather_code: Array(24).fill(0), precipitation: Array(24).fill(0), cloud_cover: Array(24).fill(5),
      wind_speed_10m: Array(24).fill(5), wind_gusts_10m: Array(24).fill(7), relative_humidity_2m: Array(24).fill(50),
      surface_pressure: Array(24).fill(1013), wind_direction_10m: Array(24).fill(0),
    } });
  }) as typeof fetch;
  return { good, lesser };
}
test("digest headlines the two-hour average and estimates laps at the stronger hour", async () => {
  setSystemTime(new Date("2026-12-05T10:30:00Z"));
  const { good, lesser } = forecasts();
  const digest = await buildDigest({ name: "Test track", lat: 67.27, lon: 10 }, { baselineSeconds: 60 });
  expect(digest.window?.start).toBe(11);
  expect(digest.window?.peakHour).toBe(12);
  expect(digest.peak).toBeCloseTo((scoreOf(good).s10 + scoreOf(lesser).s10) / 2);
  const lap = theoreticalLap(scoreOf(good), 60);
  expect(digest.text).toContain(fmtLap(lap.sec));
});
test("late-night on-demand digests do not recommend an elapsed window", async () => {
  setSystemTime(new Date("2026-12-05T23:30:00Z")); forecasts();
  const digest = await buildDigest({ name: "Test track", lat: 67.28, lon: 10 });
  expect(digest.window).toBeNull();
  expect(digest.text).toContain("No two-hour session window remains today");
});
