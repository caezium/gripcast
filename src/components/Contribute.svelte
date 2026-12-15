<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { dialogFocus } from "../lib/a11y";
  import { get } from "svelte/store";
  import { app } from "../lib/stores";
  import { parseXrk, type XrkParse } from "../lib/xrk";
  import { CONTRIBUTION_ENDPOINT, uploadContribution } from "../lib/contribute";
  import { fastestFlyingLap, isLapTime, MAX_CONTRIBUTION_LAPS, type ContribMeta } from "../lib/contribution-data";
  import { fmtLap, KART_CLASS } from "../lib/laptime";
  import { forecastLabel, lapDifference, type SavedLapForecast } from "../lib/lap-forecast";

  export let open = false;
  export let forecasts: SavedLapForecast[] = [];
  export let requestedForecastId = "";
  const dispatch = createEventDispatcher<{ close: void; compared: SavedLapForecast }>();

  const CLASSES = [
    KART_CLASS, "IAME X30 Junior", "Rotax Senior", "Rotax Junior", "Rotax DD2",
    "KA100", "OK", "OK-Junior", "Briggs LO206", "Other",
  ];

  let fileInput: HTMLInputElement;
  let fileName = "";
  let parsed: XrkParse | null = null;
  let pasteVal = "";
  let klass = localStorage.getItem("gc_class") || CLASSES[0];
  let status: "idle" | "parsing" | "ready" | "sending" | "done" | "error" = "idle";
  let errMsg = "";
  let dragOver = false;
  let revision = 0;
  let submission: { id: string; payload: string } | undefined;

  let forecastId = "";
  let comparison: SavedLapForecast | undefined;
  let prevOpen = false;
  $: {
    if (open && !prevOpen) {
      reset();
      const selected = forecasts.find((forecast) => forecast.id === requestedForecastId);
      if (selected) { klass = selected.klass; forecastId = selected.id; }
    }
    prevOpen = open;
  }
  $: availableForecasts = forecasts.filter((forecast) => forecast.actual === null && forecast.klass === klass);
  function reset() {
    revision++;
    submission = undefined; forecastId = ""; comparison = undefined;
    fileName = ""; parsed = null; pasteVal = ""; status = "idle"; errMsg = ""; dragOver = false;
  }
  function close() { dispatch("close"); }

  function showError(message: string) {
    errMsg = message;
    status = "error";
  }
  function preview(data: XrkParse, name = "") {
    const laps = data.laps.filter(isLapTime);
    if (!laps.length) { showError("No valid lap times found."); return; }
    if (laps.length > MAX_CONTRIBUTION_LAPS) {
      showError(`Choose a session with at most ${MAX_CONTRIBUTION_LAPS.toLocaleString()} laps.`);
      return;
    }
    parsed = { ...data, laps };
    fileName = name;
    status = "ready";
  }

  async function onFile(f: File | null) {
    if (!f || status === "sending") return;
    const current = ++revision;
    parsed = null; fileName = ""; submission = undefined; errMsg = "";
    if (!f.name.toLowerCase().endsWith(".xrk")) { showError("Choose an AiM .xrk file."); return; }
    if (f.size > 8 * 1024 * 1024) { showError("Choose an .xrk file up to 8 MB."); return; }
    status = "parsing";
    try {
      const data = await f.arrayBuffer();
      if (current === revision) preview(parseXrk(data), f.name);
    } catch {
      if (current === revision) showError("Couldn't read that .xrk file.");
    }
  }
  function onPick(e: Event) {
    if (!(e.currentTarget instanceof HTMLInputElement)) return;
    void onFile(e.currentTarget.files?.[0] ?? null);
    e.currentTarget.value = "";
  }
  function onDrop(e: DragEvent) {
    e.preventDefault(); dragOver = false;
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) onFile(f);
  }
  function applyPaste() {
    if (status === "sending") return;
    revision++;
    parsed = null; fileName = ""; submission = undefined; errMsg = "";
    const laps = pasteVal.split(/[\s,;]+/).map(Number).filter(isLapTime);
    if (!laps.length || laps.length > MAX_CONTRIBUTION_LAPS) {
      preview({ date: "", time: "", laps, best: null });
      return;
    }
    preview({ date: "", time: "", laps, best: fastestFlyingLap(laps) ?? Math.min(...laps) });
  }

  async function submit() {
    if (status === "sending" || status === "parsing") return;
    if (!parsed) { showError("Choose an AiM file or paste your lap times first."); return; }
    try { localStorage.setItem("gc_class", klass); } catch { /* A preference must not block upload. */ }
    const s = get(app);
    const meta: ContribMeta = {
      track: s.name || "", lat: s.lat, lon: s.lon,
      klass, date: parsed.date.slice(0, 40), time: parsed.time.slice(0, 40),
      laps: parsed.laps,
    };
    const selected = availableForecasts.find((forecast) => forecast.id === forecastId);
    const payload = JSON.stringify({ meta, forecastId: selected?.id });
    if (submission?.payload !== payload) submission = { id: crypto.randomUUID(), payload };
    const current = revision;
    status = "sending"; errMsg = "";
    const result = await uploadContribution(meta, submission.id, selected?.id);
    if (!("error" in result) && result.comparison) dispatch("compared", result.comparison);
    if (current !== revision) return;
    if ("error" in result) showError(result.error);
    else { comparison = result.comparison; status = "done"; }
  }

  $: best = parsed ? parsed.best : null;
  $: lapCount = parsed ? parsed.laps.length : 0;
  $: vizLaps = parsed ? parsed.laps.filter((x) => x >= 10 && x <= 200).slice(0, 72) : [];
  $: vizMin = vizLaps.length ? Math.min(...vizLaps) : 0;
  $: vizMax = vizLaps.length ? Math.max(...vizLaps) : 1;
  $: vizBars = vizLaps.map((l) => ({ l, h: 5 + 26 * (vizMax - l) / ((vizMax - vizMin) || 1), best: l === best }));
</script>

{#if open}
<div class="cmodal" on:click|self={close} role="presentation">
  <div class="cbox" role="dialog" aria-modal="true" aria-labelledby="contribute-title" tabindex="-1" use:dialogFocus>
    <div class="chead">
      <h2 class="ctitle" id="contribute-title">Contribute your laps</h2>
      <button class="cx" on:click={close} aria-label="close">✕</button>
    </div>

    {#if status === "done"}
      <div class="cdone">
        <div class="cbig" role="status">Laps uploaded.</div>
        {#if parsed}
          <div class="cprev">
            <div class="cstat"><span class="cnum">{best != null ? fmtLap(best) : "—"}</span><span class="clab">best</span></div>
            <div class="cstat"><span class="cnum">{lapCount}</span><span class="clab">laps</span></div>
            {#if parsed.date}<div class="cstat"><span class="cnum">{parsed.date}</span><span class="clab">session</span></div>{/if}
          </div>
        {/if}
        {#if comparison && comparison.actual !== null}
          <p class="comparison" role="status">
            Estimate {fmtLap(comparison.predicted)} · Best lap {fmtLap(comparison.actual)}
            <strong>{lapDifference(comparison.predicted, comparison.actual)}</strong>
          </p>
        {/if}
        <button class="cbtn" on:click={close}>Done</button>
        <button class="clink" on:click={reset}>Add another</button>
      </div>
    {:else}
      <form class="cbody" aria-labelledby="contribute-title" action={CONTRIBUTION_ENDPOINT} method="post" on:submit|preventDefault={submit}>
        <button type="button" class="cdrop" class:over={dragOver} class:has={!!parsed}
             disabled={status === "sending"}
             on:click={() => fileInput.click()}
             on:dragover|preventDefault={() => (dragOver = true)}
             on:dragleave={() => (dragOver = false)}
             on:drop={onDrop}>
          {#if status === "parsing"}
            <span class="cdrop-h">reading…</span>
          {:else if parsed}
            <span class="cdrop-h">{fileName || "lap times"} · {lapCount} laps</span>
            <span class="cdrop-s">tap to choose a different file</span>
          {:else}
            <span class="cdrop-h">Drop an AiM .xrk file</span>
            <span class="cdrop-s">or tap to browse</span>
          {/if}
        </button>
        <input bind:this={fileInput} type="file" accept=".xrk" on:change={onPick} hidden />

        <details class="cpaste">
          <summary>or paste lap times (from any logger)</summary>
          <textarea name="lap-times" bind:value={pasteVal} rows="2" maxlength="100000" aria-label="Lap times in seconds" placeholder="e.g. 42.9, 43.1, 42.7"></textarea>
          <button type="button" class="csm" disabled={status === "sending"} on:click={applyPaste}>use these</button>
        </details>

        {#if parsed}
          <div class="cprev">
            <div class="cstat"><span class="cnum">{best != null ? fmtLap(best) : "—"}</span><span class="clab">best</span></div>
            <div class="cstat"><span class="cnum">{lapCount}</span><span class="clab">laps</span></div>
            {#if parsed.date}<div class="cstat"><span class="cnum">{parsed.date}</span><span class="clab">{parsed.time || "session"}</span></div>{/if}
          </div>
          {#if vizBars.length}
            <div class="cbars" aria-hidden="true">
              {#each vizBars as b}<i style="height:{b.h}px" class:best={b.best}></i>{/each}
            </div>
          {/if}
        {/if}

        <label class="cf">
          <span>class</span>
          <select name="class" bind:value={klass} on:change={() => (forecastId = "")} disabled={status === "sending"}>{#each CLASSES as c}<option value={c}>{c}</option>{/each}</select>
        </label>

        {#if availableForecasts.length}
          <label class="cf">
            <span>Saved forecast (optional)</span>
            <select name="forecastId" bind:value={forecastId} disabled={status === "sending"}>
              <option value="">Upload laps only</option>
              {#each availableForecasts as forecast (forecast.id)}
                <option value={forecast.id}>
                  {forecastLabel(forecast)} · {fmtLap(forecast.predicted)} · saved {new Date(forecast.capturedAt).toLocaleString()}
                </option>
              {/each}
            </select>
          </label>
        {/if}

        {#if errMsg}<div class="cerr" role="alert">{errMsg}</div>{/if}

        <button type="submit" class="cbtn" disabled={status === "sending" || status === "parsing"}>
          {status === "sending" ? "Uploading…" : "Upload laps"}
        </button>
      </form>
    {/if}
  </div>
</div>
{/if}

<style>
  .cmodal {
    position: fixed; inset: 0; z-index: 1200;
    display: flex; align-items: center; justify-content: center; padding: 20px;
    background: rgba(8, 8, 14, 0.55); backdrop-filter: blur(6px);
  }
  .cbox {
    width: min(420px, 100%); max-height: 88vh; overflow: auto;
    background: rgba(22, 22, 32, 0.94); border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 18px; box-shadow: 0 24px 70px rgba(0, 0, 0, 0.5);
    color: #fff; font-size: 14px;
  }
  .chead { display: flex; align-items: center; justify-content: space-between; padding: 16px 18px 10px; }
  .ctitle { font-weight: 700; font-size: 16px; letter-spacing: -0.2px; }
  .cx { background: none; border: 0; color: rgba(255, 255, 255, 0.6); font-size: 16px; cursor: pointer; }
  .cbody, .cdone { padding: 4px 18px 18px; display: flex; flex-direction: column; gap: 12px; }
  .cdone { align-items: center; text-align: center; padding-top: 18px; gap: 14px; }
  .comparison { margin: 0; line-height: 1.5; }
  .comparison strong { display: block; }
  select[name="forecastId"] { width: 100%; min-height: 48px; font-size: 1rem; }
  .cbig { font-size: 16px; font-weight: 600; line-height: 1.4; }

  .cdrop {
    border: 1.5px dashed rgba(255, 255, 255, 0.22); border-radius: 13px;
    padding: 22px 14px; text-align: center; cursor: pointer; transition: border-color 0.15s, background 0.15s;
    display: flex; flex-direction: column; gap: 4px;
  }
  .cdrop.over, .cdrop:hover { border-color: rgb(var(--accent)); background: rgba(255, 255, 255, 0.03); }
  .cdrop.has { border-style: solid; border-color: rgba(var(--accent), 0.6); }
  .cdrop-h { font-weight: 600; overflow-wrap: anywhere; }
  .cdrop-s { font-size: 12px; color: rgba(255, 255, 255, 0.5); }

  .cpaste { font-size: 12.5px; color: rgba(255, 255, 255, 0.62); }
  .cpaste summary { cursor: pointer; }
  .cpaste textarea {
    width: 100%; margin-top: 8px; box-sizing: border-box; resize: vertical;
    background: rgba(0, 0, 0, 0.28); border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9px; color: #fff; padding: 8px; font: inherit;
  }
  .csm, .clink { background: none; border: 0; color: rgb(var(--accent)); cursor: pointer; font: inherit; padding: 6px 0; }
  .csm { margin-top: 4px; }

  .cprev { display: flex; gap: 10px; }
  .cstat {
    flex: 1; background: rgba(255, 255, 255, 0.05); border-radius: 11px; padding: 9px 6px;
    display: flex; flex-direction: column; align-items: center; gap: 2px;
  }
  .cnum { font-weight: 700; font-size: 17px; font-variant-numeric: tabular-nums; }
  .clab { font-size: 11px; color: rgba(255, 255, 255, 0.5); }

  .cbars { display: flex; align-items: flex-end; gap: 2px; height: 32px; padding: 0 2px; }
  .cbars i { flex: 1; min-width: 2px; background: rgba(255, 255, 255, 0.28); border-radius: 1px; }
  .cbars i.best { background: rgb(var(--accent)); }

  .cf { flex: 1; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: rgba(255, 255, 255, 0.6); }
  .cf select {
    background: rgba(0, 0, 0, 0.28); border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9px; color: #fff; padding: 8px; font: inherit;
  }

  .cerr { color: #ff9a8a; font-size: 12.5px; }

  .cbtn {
    background: rgb(var(--accent)); color: #0b0b12; border: 0; border-radius: 11px;
    padding: 12px; font-weight: 700; font-size: 14px; cursor: pointer; margin-top: 2px;
  }
  .cbtn:disabled { opacity: 0.45; cursor: default; }
</style>
