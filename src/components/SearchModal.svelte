<script lang="ts">
  import { createEventDispatcher, onDestroy, tick } from "svelte";
  import { t as trStore } from "../lib/i18n";
  import { lang } from "../lib/i18n";
  import { recentsStore, FEATURED } from "../lib/stores";
  import { photon, overpassAround, dist, dedupe, parseCoords, type Place } from "../lib/geo";
  import MapView from "./MapView.svelte";
  import { dialogFocus } from "../lib/a11y";

  export let open = false;
  export let pickMode: "select" | "compare" = "select";
  const dispatch = createEventDispatcher();
  $: tr = $trStore;

  let q = "";
  let inputEl: HTMLInputElement;
  let loading = false;
  let viewMode: "list" | "map" = "list";
  let screen: "browse" | "results" | "nearby" = "browse";
  let tracks: Place[] = [], places: Place[] = [], near: Place[] = [];
  let myLoc: { lat: number; lon: number } | null = null;
  let collapsed: Record<string, boolean> = { tracks: false, places: false };
  let trackLoading = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let reqId = 0;
  let selIdx = -1;

  $: if (open) reset();
  else invalidateLookup();
  onDestroy(invalidateLookup);

  function invalidateLookup() {
    clearTimeout(debounce);
    debounce = undefined;
    loading = false;
    trackLoading = false;
    return ++reqId;
  }

  async function reset() {
    invalidateLookup();
    q = ""; viewMode = "list"; screen = "browse"; selIdx = -1;
    await tick();
    if (open) inputEl?.focus();
  }

  function onInput() {
    const id = invalidateLookup();
    selIdx = -1;
    const v = q.trim();
    if (v.length < 2) { screen = "browse"; return; }
    tracks = []; places = []; screen = "results";
    debounce = setTimeout(() => {
      debounce = undefined;
      void doSearch(v, id);
    }, 230);
  }
  async function doSearch(v: string, id: number) {
    if (id !== reqId) return;
    const co = parseCoords(v);
    if (co) { tracks = [{ name: `${co.lat.toFixed(4)}, ${co.lon.toFixed(4)}`, lat: co.lat, lon: co.lon, isTrack: true }]; places = []; trackLoading = false; screen = "results"; return; }
    loading = true;
    let gen: Place[] = [];
    try { gen = await photon(v, undefined, $lang); } catch {}
    if (id !== reqId) return;
    tracks = gen.filter((r) => r.isTrack); places = gen.filter((r) => !r.isTrack);
    loading = false;
    const top = places[0] || gen[0];
    trackLoading = !!top;
    if (top) {
      let nb: Place[] = [];
      try { nb = await overpassAround(top.lat, top.lon, 40, 20); }
      catch {
        if (id !== reqId) return;
        try { nb = (await photon("karting", top, $lang)).map((r) => ({ ...r, isTrack: true })); } catch {}
      }
      if (id !== reqId) return;
      tracks = dedupe([...tracks, ...nb]).sort((a, b) => (b.kart ? 1 : 0) - (a.kart ? 1 : 0) || dist(top.lat, top.lon, a.lat, a.lon) - dist(top.lat, top.lon, b.lat, b.lon));
      trackLoading = false;
    }
  }
  function doGeo() {
    if (!open || !navigator.geolocation) return;
    const id = invalidateLookup();
    navigator.geolocation.getCurrentPosition(async (p) => {
      if (id !== reqId) return;
      const location = { lat: p.coords.latitude, lon: p.coords.longitude };
      myLoc = location;
      screen = "nearby"; near = []; selIdx = -1; trackLoading = true;
      let nearby: Place[] = [];
      try { nearby = await overpassAround(location.lat, location.lon, 60, 30); } catch {}
      if (id !== reqId) return;
      near = nearby.sort((a, b) => dist(location.lat, location.lon, a.lat, a.lon) - dist(location.lat, location.lon, b.lat, b.lon));
      trackLoading = false;
    });
  }
  function choose(p: Place) { dispatch(pickMode === "compare" ? "compare" : "select", { lat: p.lat, lon: p.lon, name: p.name }); }
  function chooseMyLoc() { if (myLoc) choose({ name: tr("myLoc"), lat: myLoc.lat, lon: myLoc.lon }); }
  function clear() { invalidateLookup(); q = ""; screen = "browse"; selIdx = -1; inputEl?.focus(); }
  export function triggerGeo() { doGeo(); }

  // flat list for keyboard nav
  $: navRows = (() => {
    if (viewMode === "map") return [];
    if (screen === "browse") return [{ geo: true } as any, ...$recentsStore.map((r) => ({ ...r, isTrack: false })), ...FEATURED.map((f: any) => ({ ...f, isTrack: true }))];
    if (screen === "nearby") return [...(myLoc ? [{ name: tr("myLoc"), lat: myLoc.lat, lon: myLoc.lon } as any] : []), ...near];
    return [...tracks, ...places];
  })();
  function onKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") { e.preventDefault(); selIdx = Math.min(selIdx + 1, navRows.length - 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); selIdx = Math.max(selIdx - 1, 0); }
    else if (e.key === "Enter") {
      e.preventDefault();
      if (selIdx >= 0) { const r = navRows[selIdx]; if (r) { if (r.geo) doGeo(); else choose(r); } }
      else if (screen === "results" || screen === "nearby") { const r = navRows.find((x: any) => !x.geo); if (r) choose(r); }
    }
  }
</script>

{#if open}
<div class="search" on:click|self={() => dispatch("close")} role="presentation">
  <div class="search-box" role="dialog" aria-modal="true" aria-label="Choose a track" tabindex="-1" use:dialogFocus>
    <div class="search-top">
      <div class="input-wrap" class:loading class:has-val={!!q}>
        <span class="mag" aria-hidden="true">🔍</span>
        <input class="search-input" bind:this={inputEl} bind:value={q} on:input={onInput} on:keydown={onKey} type="text" aria-label="Search for a track or place" placeholder={tr("ph")} autocomplete="off" autocapitalize="none" spellcheck="false" />
        <span class="spin" aria-hidden="true"></span><button type="button" class="clr" on:click={clear} aria-label="Clear search">✕</button>
      </div>
      <div class="seg">
        <button type="button" class:active={viewMode === "list"} aria-pressed={viewMode === "list"} on:click={() => (viewMode = "list")}>{tr("list")}</button>
        <button type="button" class:active={viewMode === "map"} aria-pressed={viewMode === "map"} on:click={() => (viewMode = "map")}>{tr("map")}</button>
      </div>
      <button type="button" class="search-close" on:click={() => dispatch("close")} aria-label="Close track search">✕</button>
    </div>

    <div class="panelbody">
      {#if viewMode === "map"}
        <MapView active={open && viewMode === "map"} lat={myLoc?.lat ?? 45.42} lon={myLoc?.lon ?? 10.5} on:select={(e) => choose(e.detail)} />
      {:else}
        <div class="sugg">
          {#if screen === "browse"}
            <button type="button" class="row geo" class:sel={selIdx === 0} on:click={doGeo}  ><span class="ic">◎</span><span class="nm">{tr("nearMe")}</span></button>
            {#if $recentsStore.length}
              <div class="secthead"><span class="tw">▾</span>{tr("recent")}<span class="cnt">{$recentsStore.length}</span></div>
              {#each $recentsStore as r}<button type="button" class="row" on:click={() => choose({ ...r })}  ><span class="ic">◷</span><span class="nm">{r.name}</span></button>{/each}
            {/if}
            <div class="secthead"><span class="tw">▾</span>{tr("featured")}<span class="cnt">{FEATURED.length}</span></div>
            {#each FEATURED as f}<button type="button" class="row" on:click={() => choose(f)}  ><span class="ic">🏁</span><span class="nm">{f.name}</span><span class="sub">{f.sub}</span></button>{/each}
          {:else if screen === "nearby"}
            {#if myLoc}<button type="button" class="row" on:click={chooseMyLoc}  ><span class="ic">📍</span><span class="nm">{tr("myLoc")}</span></button>{/if}
            <div class="secthead"><span class="tw">▾</span>{tr("tracks")}<span class="cnt">{near.length}</span>{#if trackLoading}<span class="mini"></span>{/if}</div>
            {#each near as r}<button type="button" class="row" on:click={() => choose(r)}  ><span class="ic">🏁</span><span class="nm">{r.name}</span>{#if myLoc}<span class="dist">{dist(myLoc.lat, myLoc.lon, r.lat, r.lon).toFixed(0)} km</span>{/if}</button>{/each}
            {#if !near.length && !trackLoading}<div class="empty">{tr("noMatch")}</div>{/if}
          {:else}
            {#if tracks.length || trackLoading}
              <button type="button" class="secthead" class:collapsed={collapsed.tracks} on:click={() => (collapsed.tracks = !collapsed.tracks)}  ><span class="tw">▾</span>{tr("tracks")}<span class="cnt">{tracks.length}</span>{#if trackLoading}<span class="mini"></span>{/if}</button>
              {#if !collapsed.tracks}<div class="sect">{#each tracks as r}<button type="button" class="row" on:click={() => choose(r)}  ><span class="ic">🏁</span><span class="nm">{r.name}</span>{#if r.sub}<span class="sub">{r.sub}</span>{/if}</button>{/each}</div>{/if}
            {/if}
            {#if places.length}
              <button type="button" class="secthead" class:collapsed={collapsed.places} on:click={() => (collapsed.places = !collapsed.places)}  ><span class="tw">▾</span>{tr("places")}<span class="cnt">{places.length}</span></button>
              {#if !collapsed.places}<div class="sect">{#each places as r}<button type="button" class="row" on:click={() => choose(r)}  ><span class="ic">◷</span><span class="nm">{r.name}</span>{#if r.sub}<span class="sub">{r.sub}</span>{/if}</button>{/each}</div>{/if}
            {/if}
            {#if !tracks.length && !places.length && !debounce && !loading && !trackLoading}<div class="empty">{tr("noMatch")}</div>{/if}
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>
{/if}
