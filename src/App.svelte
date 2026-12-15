<script lang="ts">
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import { app, view, loadPlace, setLive, selectDay, setHour, refreshPlace, retrySelection, recentsStore, FEATURED } from "./lib/stores";
  import { t as trStore, tg as tgStore, lang, setLang, LANGS, HINT_RECENTS, SHARE_LABEL, COPIED_LABEL, COMPARE_LABEL, NEXTGOOD_LABEL, NOTIFY_LABEL, TOOLS_LABEL, LAP_LABEL } from "./lib/i18n";
  import { theoreticalLap, fmtLap, defaultBaseline, lengthBaseline, KART_CLASS } from "./lib/laptime";
  import { PERSONAL, isPersonalTrack, personalLimit } from "./lib/personal";
  import MyLaps from "./components/MyLaps.svelte";
  import { buildHours, highlights } from "./lib/dash";
  import Dashboard from "./components/Dashboard.svelte";
  import { fmt, toggleUnits } from "./lib/units";
  import { airDensity, trackTemp, bestWindow } from "./lib/karting";
  import { ENGINES, ENGINE_MAP, jet, turnsStr, vsBaseline } from "./lib/jetting";
  import { COMPOUNDS, COMPOUND_MAP, coldPressure } from "./lib/tyres";
  import { fetchWeather, liveW, dayW, hourW, type Weather } from "./lib/weather";
  import { trackNow, pad, lsGet } from "./lib/util";
  import { scoreOf, precipCat } from "./lib/score";
  import { computeSky, type SkyOut } from "./lib/sky";
  import Clouds from "./components/Clouds.svelte";
  import Fx from "./components/Fx.svelte";
  import SearchModal from "./components/SearchModal.svelte";
  import TrendsGraph from "./components/TrendsGraph.svelte";
  import RainTimeline from "./components/RainTimeline.svelte";
  import Contribute from "./components/Contribute.svelte";
  import { loadLapForecasts, saveLapForecast, undoLapComparison } from "./lib/contribute";
  import { isLapTime } from "./lib/contribution-data";
  import { forecastLabel, forecastSlot, lapDifference, type LapForecastInput, type SavedLapForecast } from "./lib/lap-forecast";
  import MessageSignup from "./components/MessageSignup.svelte";

  $: tr = $trStore;
  $: tg = $tgStore;

  let searchOpen = false, quickOpen = false, detailsOpen = false, langOpen = false, timelineOpen = false, graphOpen = false;
  let contribOpen = false;
  let requestedForecastId = "";
  function openContribution(forecastId = "") {
    quickOpen = false;
    requestedForecastId = forecastId;
    contribOpen = true;
  }
  let messageOpen = false, pickingMessageTrack = false;
  let messageComp: MessageSignup;
  let quickPos = { left: 0, top: 0 }, detailsPos = { left: 0, top: 0 }, langPos = { left: 0, top: 0 };
  let placeEl: HTMLElement, condDetEl: HTMLElement, globeEl: HTMLElement, quickEl: HTMLElement, detailsEl: HTMLElement, langEl: HTMLElement;
  let searchComp: any;

  // sky
  let skyOut: SkyOut = computeSky({ phase: "night", cloud: 30, wind: 6, temp: 12 });
  $: if ($view) skyOut = $view.sky;
  function applySkyRaw(s: SkyOut) {
    const r = document.documentElement.style;
    s.stops.forEach((c, i) => r.setProperty(`--sky${i + 1}`, c));
    document.body.classList.toggle("light-sky", s.lightSky);
  }
  $: applySkyRaw(skyOut);
  $: windVal = $view ? $view.w.wind : 6;
  $: phaseLabel = tg("phases", $view ? $view.phase : "night");

  // clock + countdown
  let timeStr = "--:--", tzStr = "", cdStr = "", cdLabel = "";
  // cache the peak-grip scan so the 24-hour rescore runs on hour/day change, not every second
  let _clkKey = "", _clkPeak: { hour: number; better: boolean } | null = null;
  function updateClock() {
    const s = get(app);
    if (!s.data) { timeStr = "--:--"; tzStr = ""; cdStr = ""; cdLabel = ""; _clkKey = ""; return; }
    const p = trackNow(s.tzOffset);
    timeStr = pad(p.h) + ":" + pad(p.m); tzStr = s.tzAbbr || "";
    const hd = s.live ? (s.todayISO ? s.hourly[s.todayISO] : null) : (s.selDate ? s.hourly[s.selDate] : null);
    if (!hd || !hd.code.length) { cdStr = ""; cdLabel = ""; _clkKey = ""; return; }
    const key = s.live ? "live:" + s.todayISO + "@" + p.h : "sel:" + s.selDate;
    if (key !== _clkKey) {
      _clkKey = key;
      let bh = -1, bg = -Infinity, ng = 0;
      for (let i = 0; i < hd.code.length; i++) {
        const hour = hd.time[i] ? +hd.time[i].slice(11, 13) : i;
        const sc = scoreOf(hourW(hd, i)).s10;
        if (s.live) { if (hour === p.h) ng = sc; if (hour > p.h && sc > bg) { bg = sc; bh = hour; } }
        else if (sc > bg) { bg = sc; bh = hour; }
      }
      _clkPeak = bh >= 0 ? { hour: bh, better: !s.live || bg > ng + 0.15 } : null;
    }
    if (!s.live) { cdStr = _clkPeak ? pad(_clkPeak.hour) + ":00" : ""; cdLabel = _clkPeak ? $trStore("peakGrip") : ""; }
    else if (_clkPeak && _clkPeak.better) { const sec = (_clkPeak.hour * 60 - p.min) * 60 - p.s; cdStr = `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`; cdLabel = $trStore("toPeak"); }
    else { cdStr = "✓"; cdLabel = $trStore("peakNow"); }
  }
  $: { void $app; void $lang; updateClock(); }

  $: dateLabel = $view ? new Date($view.selDate + "T00:00").toLocaleDateString($lang, { month: "short", day: "numeric" }) : "";
  $: scoreText = $view ? $view.score.s10.toFixed(1) : "?";
  $: moodClass = $view ? "m-" + $view.score.mood : "";
  $: tagline = $view ? tg("tags", $view.score.tagKey)
    : $app.error || $app.hourlyStatus === "error" ? "Conditions unavailable"
    : $app.loading || $app.hourlyStatus === "loading" ? tr("reading") : tr("tapBegin");
  $: placeName = $app.name || tr("tapBegin");

  $: detailRows = $view ? [
    [tr("temp"), $fmt.tempU($view.w.temp)],
    [tr("feelsLike"), $fmt.tempU($view.w.feels)],
    [tr("humidity"), $view.w.humidity != null ? Math.round($view.w.humidity) + "%" : "—"],
    [tr("cloud"), $view.w.cloud != null ? Math.round($view.w.cloud) + "%" : "—"],
    [tr("wind"), $fmt.speed($view.w.wind)],
    [tr("gusts"), $fmt.speed($view.w.gust)],
    [tr("precip"), precipLabel($view.w.precip)],
    [tr("pressure"), $view.w.pressure != null ? Math.round($view.w.pressure) + " hPa" : "—"],
  ] : [];
  $: dryScore = $view ? scoreOf($view.w, "dry").s10.toFixed(1) : "";
  $: wetScore = $view ? scoreOf($view.w, "wet").s10.toFixed(1) : "";
  $: curHourly = $app.selDate ? $app.hourly[$app.selDate] : null;
  $: fromHour = $view && $view.live ? trackNow($app.tzOffset).h : ($view ? $view.selHour : 0);
  function precipLabel(mm: number | null | undefined) { if (mm == null) return "—"; const c = precipCat(mm); return c ? tr(c) + " · " + mm.toFixed(1) + " mm" : mm.toFixed(1) + " mm"; }
  // karting tools
  $: daylight = $view ? ["day", "golden", "dawn"].includes($view.phase) : false;
  $: air = $view && $view.w.pressure != null ? airDensity($view.w.temp, $view.w.pressure, $view.w.humidity) : null;
  $: tTrack = $view ? trackTemp($view.w.temp, $view.w.cloud, daylight) : null;
  $: bWindow = curHourly ? bestWindow(curHourly, fromHour) : null;
  // inline jetting (per-engine needle) + tyre (per-compound cold pressure)
  let jetEngine = localStorage.getItem("gc_engine") || "x30jr";
  let tyreCompound = localStorage.getItem("gc_tyre") || "Mojo|D2";
  function setEngine(e: Event) { jetEngine = (e.target as HTMLSelectElement).value; localStorage.setItem("gc_engine", jetEngine); }
  function setTyre(e: Event) { tyreCompound = (e.target as HTMLSelectElement).value; localStorage.setItem("gc_tyre", tyreCompound); }
  $: jetEng = ENGINE_MAP[jetEngine] || ENGINES[0];
  $: jetOut = air ? jet(jetEng, air.relPct) : null;
  $: jetBase = jet(jetEng, 100);
  $: tyreSel = COMPOUND_MAP[tyreCompound] || COMPOUNDS[0];
  $: tyreOut = $view ? coldPressure(tyreSel.brand, tyreSel.model, $view.w.temp) : null;
  $: toolL = TOOLS_LABEL[$lang] || TOOLS_LABEL.en;
  // mock lap-time mode
  let lapMode = localStorage.getItem("gc_lapmode") === "1";
  let baseBump = 0;
  function baseKey() { return `gc_base:${$app.lat?.toFixed(3)},${$app.lon?.toFixed(3)}`; }
  // personalization (Shenzhen only — calibrated from the user's .xrk telemetry)
  let personalOn = localStorage.getItem("gc_personal") === "1";
  let myLapsOpen = false;
  $: isPersonal = $app.lat != null && $app.lon != null && isPersonalTrack($app.lat, $app.lon);
  $: personalActive = personalOn && isPersonal;
  function togglePersonal() { personalOn = !personalOn; localStorage.setItem("gc_personal", personalOn ? "1" : "0"); }

  function computeBase(a: typeof $app, _b: number, personal: boolean): { sec: number | null; src: string } {
    if (a.lat == null) return { sec: null, src: "" };
    const ov = localStorage.getItem(`gc_base:${a.lat.toFixed(3)},${a.lon?.toFixed(3)}`);
    if (ov) return { sec: +ov, src: "set" }; // a manual baseline always wins, even in personal mode
    if (personal) return { sec: personalLimit(a.selDate || trackNow(a.tzOffset).dateISO), src: "personal" };
    const known = defaultBaseline(a.name);
    if (known) return { sec: known, src: "typical" };
    if (a.trackLengthM) return { sec: lengthBaseline(a.trackLengthM), src: "length" };
    return { sec: null, src: "" };
  }
  $: baseInfo = computeBase($app, baseBump, personalActive);
  $: baseline = baseInfo.sec;
  function setBaseline(e: Event) { const v = +(e.target as HTMLInputElement).value; if (v > 0 && $app.lat != null) { localStorage.setItem(baseKey(), String(v)); baseBump++; } }
  $: lap = $view && baseline ? theoreticalLap({ grip: $view.score.grip, pace: $view.score.pace, mood: $view.score.mood }, baseline) : null;
  $: baseSrcTag = baseInfo.src === "personal" ? "★ from your laps" : baseInfo.src === "length" && $app.trackLengthM ? `≈ ${$app.trackLengthM} m` : baseInfo.src === "set" ? "set" : "";
  $: lapL = LAP_LABEL[$lang] || LAP_LABEL.en;
  function scoreClick() { if (!$view) { openSearch(); return; } lapMode = !lapMode; localStorage.setItem("gc_lapmode", lapMode ? "1" : "0"); }

  let forecasts: SavedLapForecast[] | null = null;
  let forecastMessage = "";
  let comparisonMessage = "";
  let undoingForecastId: string | null = null;
  let savingForecast = false;
  let pendingForecast: { id: string; payload: string } | undefined;
  let forecastQuery = "";
  let forecastLoad = 0;
  $: forecastQuery = $app.lat !== null && $app.lon !== null
    ? new URLSearchParams({ lat: String($app.lat), lon: String($app.lon) }).toString() : "";
  $: void refreshForecasts(forecastQuery);

  async function refreshForecasts(query: string) {
    const current = ++forecastLoad;
    forecasts = null;
    forecastMessage = "";
    comparisonMessage = "";
    pendingForecast = undefined;
    if (!query) return;
    const result = await loadLapForecasts(query);
    if (current === forecastLoad) forecasts = result;
  }

  $: currentTrackTime = $view && timeStr !== "--:--" ? trackNow($app.tzOffset) : null;
  $: forecastDraft = $view && currentTrackTime && lap && isLapTime(lap.sec)
    && $app.lat !== null && $app.lon !== null && $app.data?.timezone
    ? {
        track: $app.name, lat: $app.lat, lon: $app.lon, klass: KART_CLASS,
        date: $view.live ? currentTrackTime.dateISO : $view.selDate,
        hour: $view.live ? currentTrackTime.h : $view.selHour,
        timezone: $app.data.timezone, predicted: Math.round(lap.sec * 10) / 10,
      } satisfies LapForecastInput
    : null;
  $: canSaveForecast = !!(forecastDraft && currentTrackTime
    && forecastSlot(forecastDraft.date, forecastDraft.hour) >= forecastSlot(currentTrackTime.dateISO, currentTrackTime.h));

  async function saveForecast(data: LapForecastInput) {
    if (savingForecast || forecasts === null || !canSaveForecast) return;
    const query = forecastQuery;
    const current = forecastLoad;
    const payload = JSON.stringify(data);
    if (pendingForecast?.payload !== payload) pendingForecast = { id: crypto.randomUUID(), payload };
    forecastMessage = "";
    savingForecast = true;
    const result = await saveLapForecast(data, pendingForecast.id);
    savingForecast = false;
    if (query !== forecastQuery || forecasts === null) return;
    if (current !== forecastLoad) { void refreshForecasts(query); return; }
    if ("error" in result) { forecastMessage = result.error; return; }
    pendingForecast = undefined;
    forecasts = [result.forecast, ...forecasts.filter((forecast) => forecast.id !== result.forecast.id)];
    forecastMessage = `Saved ${forecastLabel(result.forecast)}.`;
  }

  function updateComparison(comparison: SavedLapForecast) {
    if (forecasts) forecasts = forecasts.map((forecast) => forecast.id === comparison.id ? comparison : forecast);
  }

  async function actOnForecast(forecast: SavedLapForecast) {
    if (!forecast.contributionId) {
      comparisonMessage = "";
      openContribution(forecast.id);
      return;
    }
    if (undoingForecastId) return;
    undoingForecastId = forecast.id;
    comparisonMessage = "";
    const query = forecastQuery;
    const current = forecastLoad;
    const result = await undoLapComparison(forecast.id, forecast.contributionId);
    undoingForecastId = null;
    if (query !== forecastQuery) return;
    if (current !== forecastLoad) { void refreshForecasts(query); return; }
    if (result.forecast) updateComparison(result.forecast);
    comparisonMessage = result.error ?? "Comparison undone. You can choose another session.";
  }

  // ---- conditions dashboard (Apple-Weather-inspired) ----
  let showSidebar = localStorage.getItem("gc_layout") === "twopane";
  let scrolled = false;
  function toggleSidebar() {
    showSidebar = !showSidebar;
    localStorage.setItem("gc_layout", showSidebar ? "twopane" : "scroll");
  }
  $: dayHourly = $app.selDate ? $app.hourly[$app.selDate] : null;
  $: dashHours = dayHourly ? buildHours(dayHourly, baseline) : [];
  $: nowHour = $view ? ($view.live ? trackNow($app.tzOffset).h : $view.selHour) : 12;
  $: hl = dashHours.length ? highlights(dashHours, nowHour) : [];
  $: sun = $view && $app.data ? { rise: hm($app.data.daily.sunrise[$view.idx]), set: hm($app.data.daily.sunset[$view.idx]) } : null;
  function hm(iso: string) { const t = (iso || "").split("T")[1] || ""; return t.slice(0, 5); }
  function onPaneScroll(e: Event) { scrolled = (e.target as HTMLElement).scrollTop > 80; }
  $: if (typeof document !== "undefined") document.body.classList.toggle("lay-twopane", showSidebar);

  function onHour(e: Event) { setHour(+(e.target as HTMLInputElement).value); }
  // per-day scores — recomputed once per forecast (data ref change), not on every hour-scrub
  let _dsData: Weather | null = null, dayScores: number[] = [];
  $: if ($app.data !== _dsData) { _dsData = $app.data; dayScores = $app.data ? $app.data.daily.time.map((_, i) => scoreOf(dayW($app.data!, i)).s10) : []; }
  function dayScore(i: number) { return dayScores[i] ?? 0; }
  function fmtDay(ds: string) { return new Date(ds + "T00:00").toLocaleDateString($lang, { day: "numeric", month: "short" }); }
  function fmtFullDay(ds: string) { if (!ds) return ""; const d = new Date(ds + "T00:00"); if (isNaN(+d)) return ds; return d.toLocaleDateString($lang, { weekday: "short", day: "numeric", month: "short" }); }
  $: canNotify = typeof Notification !== "undefined";

  function toggleQuick() { detailsOpen = false; langOpen = false; if (quickOpen) { quickOpen = false; return; } const r = placeEl.getBoundingClientRect(); quickPos = { left: Math.max(16, r.left + r.width / 2 - 160), top: r.bottom + 10 }; quickOpen = true; }
  function toggleDetails() { if (!$view) return; quickOpen = false; if (detailsOpen) { detailsOpen = false; return; } const r = condDetEl.getBoundingClientRect(); detailsPos = { left: Math.min(innerWidth - 360, Math.max(16, r.left - 40)), top: r.top - 10 }; detailsOpen = true; }
  function toggleLang() { quickOpen = false; detailsOpen = false; if (langOpen) { langOpen = false; return; } const r = globeEl.getBoundingClientRect(); langPos = { left: r.left, top: r.bottom + 8 }; langOpen = true; }
  function pick(p: any) { quickOpen = false; loadPlace(p.lat, p.lon, p.name); }
  function onSelect(e: CustomEvent) {
    searchOpen = false;
    if (pickingMessageTrack) {
      pickingMessageTrack = false; messageComp.useTrack({ ...e.detail, timezone: "" }); messageOpen = true;
    } else loadPlace(e.detail.lat, e.detail.lon, e.detail.name);
  }
  function openSearch() { quickOpen = false; searchOpen = true; }
  function geoFromQuick() { quickOpen = false; searchOpen = true; setTimeout(() => searchComp?.triggerGeo(), 60); }

  function onWindowClick(e: MouseEvent) {
    const tgt = e.target as Node;
    if (quickOpen && !placeEl?.contains(tgt) && !quickEl?.contains(tgt)) quickOpen = false;
    if (langOpen && !globeEl?.contains(tgt) && !langEl?.contains(tgt)) langOpen = false;
    if (detailsOpen && !condDetEl?.contains(tgt) && !detailsEl?.contains(tgt) && !(e.target as HTMLElement)?.id?.includes("blurbDet")) detailsOpen = false;
  }
  function onKey(e: KeyboardEvent) {
    const editing = (e.target as HTMLElement)?.closest("input, textarea, select, [contenteditable=true]");
    if (e.key === "/" && !searchOpen && !editing) { e.preventDefault(); openSearch(); }
    if (e.key === "Escape") { searchOpen = false; quickOpen = false; detailsOpen = false; langOpen = false; myLapsOpen = false; contribOpen = false; messageOpen = false; pickingMessageTrack = false; }
  }
  function onBlurbClick(e: MouseEvent) { if ((e.target as HTMLElement).id === "blurbDet") toggleDetails(); }
  function toggleTimeline() { timelineOpen = !timelineOpen; }
  function toggleGraph() { if ($app.data) graphOpen = !graphOpen; }

  // ---- deep-link routing (#/lat,lon/date?n=Name) ----
  function parseHash() {
    const h = location.hash.replace(/^#\/?/, "");
    if (!h) return null;
    const [path, query] = h.split("?");
    const [coords, date] = path.split("/");
    const m = coords && coords.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    if (!m) return null;
    const p = new URLSearchParams(query || "");
    return { lat: +m[1], lon: +m[2], date: date || null, name: decodeURIComponent(p.get("n") || "track") };
  }
  function buildHash(s: typeof $app) {
    if (s.lat == null || s.lon == null) return "";
    return `#/${s.lat.toFixed(4)},${s.lon.toFixed(4)}/${s.selDate || ""}?n=${encodeURIComponent(s.name)}`;
  }
  let lastHash = "";
  function updateHash() {
    const s = get(app); const h = buildHash(s);
    if (h && h !== location.hash) { lastHash = h; history.replaceState(null, "", h); }
  }
  $: { void $app.lat; void $app.lon; void $app.selDate; void $app.name; updateHash(); }
  async function onHashChange() {
    if (location.hash === lastHash) return;
    const r = parseHash(); if (!r) return;
    const s = get(app);
    if (s.lat != null && s.lon != null && Math.abs(s.lat - r.lat) < 1e-4 && Math.abs(s.lon - r.lon) < 1e-4) return;
    await loadPlace(r.lat, r.lon, r.name);
    if (r.date) { const idx = get(app).data?.daily.time.indexOf(r.date) ?? -1; if (idx >= 0) selectDay(idx); }
  }

  // ---- compare mode ----
  let searchMode: "select" | "compare" = "select";
  let compare: { name: string; score: ReturnType<typeof scoreOf>; w: any } | null = null;
  let compareOpen = false;
  function openCompare() { quickOpen = false; searchMode = "compare"; searchOpen = true; }
  async function onCompare(e: CustomEvent) {
    searchOpen = false; searchMode = "select";
    try {
      const d = await fetchWeather(e.detail.lat, e.detail.lon);
      const w = liveW(d);
      compare = { name: e.detail.name, score: scoreOf(w), w };
      compareOpen = true;
    } catch {}
  }
  function closeCompare() { compareOpen = false; compare = null; }

  // ---- next strong day (forecast scan) ----
  $: nextGood = (() => {
    void $lang; // re-label on language change
    const d = $app.data; if (!d) return null;
    for (let i = $app.todayIdx + 1; i < dayScores.length; i++) {
      if (dayScores[i] >= 7.5) { const ds = d.daily.time[i]; return { date: ds, label: fmtFullDay(ds), idx: i, s: dayScores[i] }; }
    }
    return null;
  })();
  async function notifyMe() {
    if (!("Notification" in window) || !nextGood) return;
    let perm = Notification.permission;
    if (perm === "default") perm = await Notification.requestPermission();
    if (perm === "granted") {
      const dl = new Date(nextGood.date + "T00:00").toLocaleDateString($lang, { weekday: "short", month: "short", day: "numeric" });
      new Notification("GripCast — " + $app.name, { body: `${NEXTGOOD_LABEL[$lang] || NEXTGOOD_LABEL.en}: ${dl} · ${nextGood.s.toFixed(1)}/10`, icon: "./gripcast-cloud-192.png" });
      copied = true; setTimeout(() => (copied = false), 1600);
    }
  }

  let copied = false;
  function shareLink() {
    quickOpen = false;
    const p = navigator.clipboard?.writeText(location.href);
    if (!p) return; // no clipboard API / blocked — don't claim success
    p.then(() => { copied = true; setTimeout(() => (copied = false), 1600); }).catch(() => {});
  }

  onMount(() => {
    const iv = setInterval(() => {
      updateClock();
      if (document.visibilityState === "visible") void refreshPlace();
    }, 1000);
    const onVisible = () => { if (document.visibilityState === "visible") void refreshPlace(); };
    document.addEventListener("visibilitychange", onVisible);
    updateClock();
    (async () => {
      const r = parseHash();
      if (r) {
        await loadPlace(r.lat, r.lon, r.name);
        if (r.date) { const idx = get(app).data?.daily.time.indexOf(r.date) ?? -1; if (idx >= 0) selectDay(idx); }
      } else {
        const last = lsGet<{ lat: number; lon: number; name: string }>("gc_last");
        if (last) loadPlace(last.lat, last.lon, last.name);
      }
    })();
    addEventListener("hashchange", onHashChange);
    return () => { clearInterval(iv); removeEventListener("hashchange", onHashChange); document.removeEventListener("visibilitychange", onVisible); };
  });
</script>

<svelte:window on:click={onWindowClick} on:keydown={onKey} />

<svg width="0" height="0" style="position:absolute"><defs>
  <filter id="cw0"><feTurbulence type="fractalNoise" baseFrequency="0.012 0.04" numOctaves="2" seed="7" /><feDisplacementMap in="SourceGraphic" scale="60" /></filter>
  <filter id="cw1"><feTurbulence type="fractalNoise" baseFrequency="0.01 0.05" numOctaves="2" seed="22" /><feDisplacementMap in="SourceGraphic" scale="70" /></filter>
  <filter id="cw2"><feTurbulence type="fractalNoise" baseFrequency="0.014 0.035" numOctaves="2" seed="41" /><feDisplacementMap in="SourceGraphic" scale="55" /></filter>
</defs></svg>

<div id="sky"></div>
<Clouds count={skyOut.cloudCount} wind={windVal} color={skyOut.cloudColor} />
<Fx mode={skyOut.fxMode} precip={$view ? $view.w.precip : 0} wind={windVal} dark={!skyOut.lightSky} />
<div class="vignette"></div>

{#if showSidebar}
  <aside class="sidebar">
    <div class="sb-title">tracks</div>
    {#each $recentsStore as r}<button class="sb-item" class:cur={Math.abs(r.lat - ($app.lat ?? 0)) < 1e-3 && Math.abs(r.lon - ($app.lon ?? 0)) < 1e-3} on:click={() => pick(r)}><span class="sb-nm">{r.name}</span></button>{/each}
    <div class="sb-title">featured</div>
    {#each FEATURED as f}<button class="sb-item" on:click={() => pick(f)}><span class="sb-nm">{f.name}</span><span class="sb-sub">{f.sub}</span></button>{/each}
  </aside>
{/if}

<div class="rightpane" on:scroll={onPaneScroll}>
<div class="stage">
  <div class="topbar">
    <div class="topleft">
      <button class="globe" bind:this={globeEl} on:click={toggleLang}>🌐 {$lang.toUpperCase()}</button>
      <button class="unit" on:click={toggleUnits} title="units">{$fmt.tUnit}</button>
      <span class="date">{dateLabel || "—"}</span>
    </div>
    <div class="mid">{$view ? phaseLabel : ""}</div>
    <div class="clock"><span>{timeStr}</span><span class="tz">{tzStr}</span><span class="cd">{cdStr}</span><span class="cdlabel">{cdLabel}</span></div>
  </div>

  <div class="center">
    <button type="button" class="place" bind:this={placeEl} on:click={toggleQuick}  ><span class="nm">{placeName}</span><span class="chev">▾</span></button>
    {#key (lapMode ? "lap" : scoreText) + moodClass}
      <button type="button" class="score {moodClass} fade" class:lapmode={lapMode && lap}   aria-label={lapMode && lap ? lapL.bestLap + " " + fmtLap(lap.sec) : scoreText + " / 10 — " + tagline} on:click={scoreClick} >
        {#if lapMode && lap}{fmtLap(lap.sec)}{:else if lapMode}—{:else}{scoreText}<span class="den">/10</span>{/if}
      </button>
    {/key}
    <div class="tagline">{tagline}</div>
    <button class="modetog" on:click={() => (messageOpen = true)}>Get conditions by iMessage</button>
    {#if $app.error || $app.hourlyStatus === "error"}
      <div class="subtag" role="status">Couldn't load conditions for this date. <button class="unit" on:click={retrySelection}>Try again</button></div>
    {:else if $app.stale}
      <div class="subtag" role="status">Couldn't refresh. Showing the last available conditions. <button class="unit" on:click={() => refreshPlace(true)}>Retry</button></div>
    {/if}
    {#if $view}
      <div class="subtag">{#if lapMode && lap}{#if personalActive}★ example calibration · {lap.gapSec >= 0 ? "+" : ""}{lap.gapSec.toFixed(1)}s vs fitted limit · PB {fmtLap(PERSONAL.fastest)}{:else}≈ {lapL.bestLap} · {KART_CLASS} · {lap.gapSec >= 0 ? "+" : ""}{lap.gapSec.toFixed(1)}s {lapL.vsIdeal}{/if}{:else if lapMode}{KART_CLASS} · ↓ {lapL.baseline}{:else}{tg("why", $view.score.whyKey)}{/if}</div>
      <div class="modetog-row">
        <button type="button" class="modetog" on:click={scoreClick}   >{lapMode ? lapL.showScore : lapL.showLap}</button>
        {#if isPersonal}
          <button type="button" class="modetog ptog" class:on={personalOn} on:click={togglePersonal}   >★ example calibration</button>
          <button type="button" class="modetog" on:click={() => (myLapsOpen = true)}   >📊 example laps</button>
        {/if}
      </div>
      {#if lapMode && forecasts !== null && forecastDraft}
        <div class="forecast-capture">
          {#if canSaveForecast}
            <button type="button" class="forecast-action" disabled={savingForecast}
              aria-describedby="forecast-slot" on:click={() => forecastDraft && saveForecast(forecastDraft)}>
              {savingForecast ? "Saving…" : "Save forecast"}
            </button>
            <span class="forecast-caption" id="forecast-slot">{forecastLabel(forecastDraft)} · track time</span>
          {/if}
          <span class="forecast-caption" role="status">{forecastMessage}</span>
        </div>
      {/if}
      <div class="stats">
        <span><span class="lab">{$view.live ? tr("nowLbl") : pad($app.selHour) + ":00"}</span> <b>{$fmt.temp($view.w.feels)}</b></span>
        <button type="button" class="det" bind:this={condDetEl} on:click={toggleDetails}  ><b>{$view.score.label}</b></button>
        <span><span class="lab">{tr("wind")}</span> <b>{$fmt.speed($view.w.wind)}</b>{#if $view.w.dir != null}<span class="wdir" style="transform:rotate({($view.w.dir + 180) % 360}deg)">↑</span>{/if}</span>
      </div>
      <div class="scrub show">
        <input type="range" min="0" max="23" step="1" value={$app.selHour} on:input={onHour} aria-label="hour" />
        <div class="lab"><span>{$view.live ? tr("nowLbl") : pad($app.selHour) + ":00"}</span><button type="button" class="nowbtn" on:click={setLive}  >{tr("scrubNow")}</button></div>
      </div>
      <RainTimeline hd={curHourly} {fromHour} live={$view.live} />
    {/if}
  </div>

  <div class="blurb" on:click={onBlurbClick} role="presentation">{@html tr("blurbHtml")}</div>
  <div class="hint">{HINT_RECENTS[$lang] || HINT_RECENTS.en} · <button type="button" on:click={toggleTimeline}  >▣ {tr("timeline")}</button> · <button type="button" on:click={toggleGraph}  >📈 {tr("trends")}</button> · <button type="button" aria-pressed={showSidebar} on:click={toggleSidebar}>▭ sidebar</button></div>
</div>

{#if $view}
  <section class="dashwrap">
    <Dashboard hours={dashHours} nowH={nowHour} live={$view.live} {hl} {sun} place={$app.name} />
    {#if forecasts?.length}
      <section class="forecast-history" aria-labelledby="forecast-history-title">
        <h2 id="forecast-history-title">Saved lap forecasts</h2>
        <p class="forecast-history-status" role="status">{comparisonMessage}</p>
        <ul>
          {#each forecasts as forecast (forecast.id)}
            <li>
              <div>
                <strong>{forecastLabel(forecast)} · track time</strong>
                <span>Estimate {fmtLap(forecast.predicted)}{#if forecast.actual !== null}{` · Best lap ${fmtLap(forecast.actual)}`}{/if}</span>
                <span class="forecast-caption">
                  Saved {new Date(forecast.capturedAt).toLocaleString($lang)}
                </span>
              </div>
              <div class="forecast-row-action">
                {#if forecast.actual !== null}
                  <strong class="forecast-result">{lapDifference(forecast.predicted, forecast.actual)}</strong>
                {/if}
                <button type="button" class="forecast-action" aria-disabled={!!forecast.contributionId && !!undoingForecastId}
                  on:click={() => actOnForecast(forecast)}>
                  {undoingForecastId === forecast.id ? "Undoing…" : forecast.contributionId ? "Undo comparison" : "Compare laps"}
                </button>
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </section>
{/if}
</div>

{#if scrolled}
  <div class="minihdr"><b>{$app.name}</b> · {lapMode && lap ? fmtLap(lap.sec) : scoreText + "/10"}</div>
{/if}

{#if quickOpen}
  <div class="popup anim-pop" bind:this={quickEl} style="left:{quickPos.left}px;top:{quickPos.top}px">
    <div class="head">{tr("jumpTo")}</div>
    <button type="button" class="row" on:click={openSearch}  ><span class="ic">🔍</span><span class="nm">{tr("searchPlaces")}</span></button>
    <button type="button" class="row" on:click={geoFromQuick}  ><span class="ic">◎</span><span class="nm">{tr("nearMe")}</span></button>
    {#if $app.lat != null}<button type="button" class="row" on:click={shareLink}   ><span class="ic">🔗</span><span class="nm">{SHARE_LABEL[$lang] || SHARE_LABEL.en}</span></button>{/if}
    {#if $app.data}<button type="button" class="row" on:click={openCompare}   ><span class="ic">⇄</span><span class="nm">{COMPARE_LABEL[$lang] || COMPARE_LABEL.en}</span></button>{/if}
    <button type="button" class="row" on:click={() => openContribution()}  ><span class="ic">📤</span><span class="nm">contribute laps</span></button>
    {#if $recentsStore.length}<div class="head">{tr("recent")}</div>{#each $recentsStore as r}<button type="button" class="row" on:click={() => pick(r)}  ><span class="ic">◷</span><span class="nm">{r.name}</span></button>{/each}{/if}
    <div class="head">{tr("featured")}</div>{#each FEATURED.slice(0, 5) as f}<button type="button" class="row" on:click={() => pick(f)}  ><span class="ic">🏁</span><span class="nm">{f.name}</span><span class="sub">{f.sub}</span></button>{/each}
  </div>
{/if}

{#if detailsOpen && $view}
  <div class="popup up anim-pop" bind:this={detailsEl} style="left:{detailsPos.left}px;top:{detailsPos.top}px">
    <div class="head">{tr("conditions")} · {$view.live ? tr("nowLbl") : dateLabel + " " + pad($app.selHour) + ":00"}</div>
    <div class="wx">
      <div class="explain">{tg("why", $view.score.whyKey)}</div>
      <div class="grid">{#each detailRows as [k, v]}<span class="k">{k}</span><span class="v">{v}</span>{/each}</div>
      <div class="bars">
        <div class="bar"><div class="lab"><span>{tr("trackGrip")}</span><b>{Math.round($view.score.grip * 100)}%</b></div><div class="track"><i style="width:{Math.round($view.score.grip * 100)}%;background:#3fb98c"></i></div></div>
        <div class="bar"><div class="lab"><span>{tr("lapPace")}</span><b>{Math.round($view.score.pace * 100)}%</b></div><div class="track"><i style="width:{Math.round($view.score.pace * 100)}%;background:#d7a84e"></i></div></div>
        <div class="bar"><div class="lab"><span>{tr("comfort")}</span><b>{Math.round($view.score.comfort * 100)}%</b></div><div class="track"><i style="width:{Math.round($view.score.comfort * 100)}%;background:#6fa8d8"></i></div></div>
      </div>
      <div class="head" style="padding-left:0">{tr("dryVsWet")}</div>
      <div class="wetcmp">
        <div class="c" class:active={$view.w.precip < 0.1}><div class="n">{dryScore}</div><div class="t">{tr("dryLine")}</div></div>
        <div class="c" class:active={$view.w.precip >= 0.1}><div class="n">{wetScore}</div><div class="t">{tr("wetLine")}</div></div>
      </div>
      {#if air}
        <div class="da">
          <div class="row1"><span>{tr("airDensity")}</span><span class="big">{air.relPct.toFixed(0)}%</span> <span class="dasub">· DA {Math.round(air.da)} m</span></div>
          {#if jetOut}
            <div class="jet">{tr("jetting")} · {toolL.engine}
              <select class="toolsel" bind:value={jetEngine} on:change={setEngine}>{#each ENGINES as e}<option value={e.key}>{e.name}</option>{/each}</select>
              → <b>H {turnsStr(jetOut.H)} · L {turnsStr(jetOut.L)}</b> <span class="dasub">({vsBaseline(jetOut.H, jetBase.H)})</span>
            </div>
          {/if}
          {#if tyreOut}
            <div class="jet">{toolL.tyre}
              <select class="toolsel" bind:value={tyreCompound} on:change={setTyre}>{#each COMPOUNDS as c}<option value={c.key}>{c.label}</option>{/each}</select>
              → <b>{tyreOut.bar.toFixed(2)} bar · {tyreOut.psi.toFixed(1)} psi</b> {toolL.cold}
            </div>
          {/if}
          <div class="jet">{tr("trackTemp")} ≈ <b>{$fmt.temp(tTrack)}</b>{#if bWindow} · {tr("bestWindow")} <b>{pad(bWindow.start)}:00–{pad(bWindow.end)}:00</b>{/if}</div>
          <div class="jet">{lapL.baseline} <span class="dasub">({KART_CLASS}{baseSrcTag ? " · " + baseSrcTag : ""})</span> <input class="baseinp" type="number" step="0.1" value={baseline ? baseline.toFixed(1) : ""} placeholder="—" on:change={setBaseline} /> s{#if lap} → {lapL.bestLap} <b>{fmtLap(lap.sec)}</b> <span class="dasub">({lap.gapSec >= 0 ? "+" : ""}{lap.gapSec.toFixed(1)}s)</span>{/if}</div>
        </div>
      {/if}
      {#if nextGood}
        <div class="jet" style="margin-top:11px">{NEXTGOOD_LABEL[$lang] || NEXTGOOD_LABEL.en}: <b>{nextGood.label}</b> · {nextGood.s.toFixed(1)}
          {#if canNotify}<button type="button" class="nowbtn" on:click={notifyMe}    style="margin-left:8px">🔔 {NOTIFY_LABEL[$lang] || NOTIFY_LABEL.en}</button>{/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if langOpen}
  <div class="popup anim-pop" bind:this={langEl} style="left:{langPos.left}px;top:{langPos.top}px">
    <div class="head">{tr("language")}</div>
    {#each LANGS as [c, n]}<button type="button" class="row" class:sel={c === $lang} on:click={() => { setLang(c); langOpen = false; }}  ><span class="ic">{c === $lang ? "●" : "○"}</span><span class="nm">{n}</span><span class="sub">{c.toUpperCase()}</span></button>{/each}
  </div>
{/if}

{#if graphOpen && $app.data}
  <div class="popup anim-pop" id="graph">
    <div class="head">{tr("trends")} · {$app.name}</div>
    <div class="glegend"><span class="lg b">{tr("trackGrip")}</span><span class="lg a">{tr("temp")}</span><span class="lg r">{tr("precip")}</span></div>
    <div class="gwrap"><TrendsGraph data={$app.data} selDate={$app.selDate} on:select={(e) => selectDay(e.detail)} /></div>
  </div>
{/if}

{#if myLapsOpen}
  <div class="popup anim-pop" id="mylaps">
    <button type="button" class="ml-close" on:click={() => (myLapsOpen = false)}   >✕</button>
    <MyLaps />
  </div>
{/if}

{#if timelineOpen && $app.data}
  <div class="timeline">
    {#each $app.data.daily.time as ds, i}
      <button type="button" class="tl-day" class:today={i === $app.todayIdx} class:sel={ds === $app.selDate} on:click={() => selectDay(i)}  >
        <div class="bar" style="height:{6 + dayScore(i) * 4}px"></div>
        <div class="d">{i === $app.todayIdx ? tr("nowLbl") : fmtDay(ds)}</div>
      </button>
    {/each}
  </div>
{/if}

{#if compareOpen && compare && $view}
  <div class="popup anim-pop cmp" id="compare">
    <div class="head">{COMPARE_LABEL[$lang] || COMPARE_LABEL.en}<button type="button" class="cmpclose" on:click={closeCompare}   >✕</button></div>
    <div class="cmpcols">
      <div class="cmpcol">
        <div class="cn">{$app.name}</div>
        <div class="cs m-{$view.score.mood}">{$view.score.s10.toFixed(1)}</div>
        <div class="ct">{tg("tags", $view.score.tagKey)}</div>
        <div class="cmeta">{$fmt.temp($view.w.feels)} · {$view.score.label} · {$fmt.speed($view.w.wind)}</div>
      </div>
      <div class="cmpvs">vs</div>
      <div class="cmpcol">
        <div class="cn">{compare.name}</div>
        <div class="cs m-{compare.score.mood}">{compare.score.s10.toFixed(1)}</div>
        <div class="ct">{tg("tags", compare.score.tagKey)}</div>
        <div class="cmeta">{$fmt.temp(compare.w.feels)} · {compare.score.label} · {$fmt.speed(compare.w.wind)}</div>
      </div>
    </div>
  </div>
{/if}

{#if copied}<div class="toast">{COPIED_LABEL[$lang] || COPIED_LABEL.en}</div>{/if}

<SearchModal bind:this={searchComp} open={searchOpen} pickMode={searchMode} on:select={onSelect} on:compare={onCompare} on:close={() => { searchOpen = false; searchMode = "select"; if (pickingMessageTrack) { pickingMessageTrack = false; messageOpen = true; } }} />
<Contribute open={contribOpen} forecasts={forecasts ?? []} {requestedForecastId}
  on:close={() => (contribOpen = false)} on:compared={(event) => updateComparison(event.detail)} />
<MessageSignup bind:this={messageComp} open={messageOpen}
  currentTrack={$app.lat != null && $app.lon != null ? { name: $app.name, lat: $app.lat, lon: $app.lon, timezone: $app.data?.timezone || "" } : null}
  on:close={() => (messageOpen = false)} on:track={() => { messageOpen = false; pickingMessageTrack = true; searchMode = "select"; openSearch(); }} />

<style>
  .forecast-action {
    min-height: 48px; padding: 0 14px; border: 1px solid var(--panelBorder);
    border-radius: 10px; background: var(--panel); color: var(--ink);
    font-family: var(--mono); font-size: 13px; cursor: pointer;
  }
  .forecast-action:hover { border-color: currentColor; }
  .forecast-action:disabled, .forecast-action[aria-disabled="true"] { opacity: .6; cursor: default; }
  .forecast-caption { font: 12px var(--mono); color: var(--dim); }
  .forecast-capture { position: relative; display: grid; justify-items: center; gap: 5px; }
  .forecast-caption:empty { position: absolute; }
  .forecast-history {
    margin-top: 14px; padding: 16px; border: 1px solid var(--panelBorder);
    border-radius: 16px; background: var(--panel); color: var(--ink);
  }
  .forecast-history h2 { margin: 0 0 12px; font: 600 14px var(--mono); }
  .forecast-history-status { margin: 0 0 12px; font-size: 13px; }
  .forecast-history-status:empty { position: absolute; margin: 0; }
  .forecast-history ul { display: grid; margin: 0; padding: 0; list-style: none; }
  .forecast-history li {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
    padding: 12px 0; border-top: 1px solid var(--panelBorder);
  }
  .forecast-history li:last-child { padding-bottom: 0; }
  .forecast-history li div { display: grid; gap: 5px; font-size: 13px; }
  .forecast-row-action { justify-items: start; }
  .forecast-result { font: 600 13px var(--mono); }
</style>
