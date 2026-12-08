// Builds the morning track-day digest text by REUSING gripcast's own scoring
// logic (src/lib) — no re-measuring, no duplicated physics.
//
// The digest is PEAK-WINDOW based on purpose. gripcast's daily aggregate
// (`dayW`) derives wetness from the day's WMO *code*, so a day that rains for
// one hour reads "full wet" even when the evening is dry and fast — which is
// exactly why the app's own headline uses the live/hourly score, never `dayW`.
// A morning-of digest is a planning tool, so we headline the best session
// window (what you'd actually run) and compare peak-vs-peak against yesterday.
import { fetchWeather, fetchHourly, liveW, hourW, hourIndex, type Hourly } from "../../src/lib/weather";
import { scoreOf, decode, verdict, type W } from "../../src/lib/score";
import { bestWindow, airDensity } from "../../src/lib/karting";
import { theoreticalLap, fmtLap, defaultBaseline, KART_CLASS } from "../../src/lib/laptime";
import { trackNow, pad } from "../../src/lib/util";
import type { Track } from "./config";
import type { SessionWindow } from "../../src/lib/session-window";

// Open-Meteo occasionally drops the socket (ECONNRESET); retry a few times so
// an unattended morning cron doesn't fail on a transient blip.
async function withRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) { last = e; await new Promise((r) => setTimeout(r, 400 * (i + 1))); }
  }
  throw last;
}

// tagKey (from score.ts verdict) → short karting phrase for a text bubble.
const TAG: Record<string, string> = {
  send: "send it 🚀", grip: "grip city", good: "solid day", ok: "okay-ish",
  patchy: "patchy", tough: "tough day", wet: "wet line", fullwet: "full wet 🌧️",
};

export interface Digest {
  text: string;
  peak: number;                                       // today's best-window score (headline)
  now: number;                                        // current live score
  window: SessionWindow | null;
}

function arrow(delta: number): string {
  return delta > 0.15 ? "▲" : delta < -0.15 ? "▼" : "▬";
}

/** what changed between yesterday's and today's session window, in plain words. */
function changedPhrase(today: W | null, yest: W | null): string {
  if (!today || !yest) return "";
  const dTemp = today.temp - yest.temp;
  const dWet = decode(today.code)[1] - decode(yest.code)[1];
  const bits: string[] = [];
  if (Math.abs(dTemp) >= 1.5) bits.push(dTemp > 0 ? `warmer +${dTemp.toFixed(0)}°C` : `cooler ${dTemp.toFixed(0)}°C`);
  if (Math.abs(dWet) >= 0.15) bits.push(dWet > 0 ? "wetter" : "drier");
  return bits.length ? " — " + bits.join(", ") : "";
}

/** W at a day's best-window peak hour (has pressure/humidity), or null. */
function peakW(hd: Hourly, fromHour = 0): { w: W; win: SessionWindow } | null {
  const win = bestWindow(hd, fromHour);
  if (!win) return null;
  const hi = hourIndex(hd, win.peakHour);
  if (hi < 0) return null;
  return { w: hourW(hd, hi), win };
}

export async function buildDigest(track: Track, options: { mode?: "remaining" | "day"; baselineSeconds?: number } = {}): Promise<Digest> {
  const d = await withRetry(() => fetchWeather(track.lat, track.lon));
  const tz = d.utc_offset_seconds || 0;
  const now = trackNow(tz);
  const todayISO = now.dateISO;
  let ti = (d.daily?.time || []).indexOf(todayISO);
  if (ti < 0) ti = d.todayIdx ?? 60;
  const yestISO = ti > 0 ? d.daily.time[ti - 1] : null;

  const nowScore = scoreOf(liveW(d));

  // today's + yesterday's real hourly curves → peak session window on each
  const hd = await withRetry(() => fetchHourly(track.lat, track.lon, todayISO));
  const todayPeak = peakW(hd, options.mode === "day" ? 0 : now.h + (now.m > 0 ? 1 : 0));
  let yestPeak: ReturnType<typeof peakW> = null;
  if (yestISO) {
    try { yestPeak = peakW(await withRetry(() => fetchHourly(track.lat, track.lon, yestISO))); } catch { /* keep null */ }
  }

  const peakScore = todayPeak ? scoreOf(todayPeak.w) : nowScore;
  const windowScore = todayPeak?.win.score ?? nowScore.s10;
  const windowVerdict = verdict(windowScore, decode(todayPeak?.w.code ?? liveW(d).code)[1]);
  const delta = yestPeak ? windowScore - yestPeak.win.score : 0;

  // jetting note + predicted lap, sourced at today's peak hour
  let airLine = "", lapLine = "";
  if (todayPeak) {
    const wh = todayPeak.w;
    const air = wh.pressure != null ? airDensity(wh.temp, wh.pressure, wh.humidity) : null;
    if (air) {
      const rad = air.relPct;
      airLine = rad > 101.2 ? `⚙️ Dense air ${rad.toFixed(0)}% — jet richer`
        : rad < 98.8 ? `⚙️ Thin air ${rad.toFixed(0)}% — jet leaner`
        : `⚙️ Air density ${rad.toFixed(0)}% — near baseline`;
    }
    const baseline = options.baselineSeconds ?? defaultBaseline(track.name);
    if (baseline) {
      const lap = theoreticalLap({ grip: peakScore.grip, pace: peakScore.pace, mood: peakScore.mood }, baseline);
      lapLine = `⏱️ Estimated ${KART_CLASS} lap ~${fmtLap(lap.sec)}s`;
    }
  }

  // rain timing from now onward — same shape (and 0.3mm threshold) as the app's highlights()
  const ahead = hd.time.map((t, i) => ({ h: +t.slice(11, 13), p: hd.precip[i] ?? 0 })).filter((x) => x.h >= now.h);
  const nowPrecip = hd.precip[hourIndex(hd, now.h)] ?? 0;
  const rainAhead = ahead.filter((x) => x.p >= 0.3);
  let rainLine: string;
  if (!rainAhead.length) rainLine = "☀️ Dry the rest of the day";
  else if (nowPrecip >= 0.3) {
    const dry = ahead.find((x) => x.p < 0.3);
    rainLine = dry ? `🌧️ Wet now — drying around ${pad(dry.h)}:00` : "🌧️ Wet all day — wet-line setup";
  } else rainLine = `🌧️ Dry until ${pad(rainAhead[0].h)}:00, then rain`;

  const lines = [
    `🏁 GripCast · ${track.name}`,
    `${todayISO} · ${now.h}:${pad(now.m)} local`,
    "",
    todayPeak
      ? `Best ${options.mode === "day" ? "today" : "remaining window"}: ${windowScore.toFixed(1)}/10 · ${TAG[windowVerdict.tagKey] ?? windowVerdict.tagKey}`
      : "No two-hour session window remains today",
    todayPeak ? `Window ${pad(todayPeak.win.start)}:00–${pad(todayPeak.win.end)}:00` : "",
    `Now: ${nowScore.s10.toFixed(1)}/10`,
    todayPeak && yestPeak ? `${arrow(delta)} ${delta >= 0 ? "+" : ""}${delta.toFixed(1)} vs yesterday's best window (${yestPeak.win.score.toFixed(1)}/10)${changedPhrase(todayPeak.w, yestPeak.w)}` : "",
    "",
    rainLine,
    airLine,
    lapLine,
  ].filter(Boolean);

  return { text: lines.join("\n"), peak: windowScore, now: nowScore.s10, window: todayPeak?.win ?? null };
}
