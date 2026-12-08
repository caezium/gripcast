<script lang="ts">
  import { createEventDispatcher, onDestroy } from "svelte";
  import { dialogFocus } from "../lib/a11y";
  import type { MessageTrack, MessagePreferences, MessageAccount, PendingSignup } from "../lib/messaging";

  export let open = false;
  export let currentTrack: MessageTrack | null = null;
  const dispatch = createEventDispatcher();
  const endpoint = (import.meta.env.VITE_IMESSAGE_URL || "").replace(/\/$/, "");
  const storageKey = "gc_imessage_session";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  let phone = "", error = "", notice = "", busy = false, wasOpen = false, keepDraft = false;
  let secret = "", pending: PendingSignup | null = null, account: MessageAccount | null = null;
  let draftTrack: MessageTrack | null = null;
  let enabled = false, time = "07:00", weekdays = [6, 0];
  let poll: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  export function useTrack(track: MessageTrack) { draftTrack = { ...track }; keepDraft = true; }
  $: if (open && !wasOpen) { wasOpen = true; void restore(); }
  $: if (!open) wasOpen = false;
  $: if (!draftTrack && currentTrack) draftTrack = { ...currentTrack };

  async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    if (!endpoint) throw new Error("iMessage signup isn't available on this deployment yet.");
    const requestSecret = secret;
    const response = await fetch(endpoint + "/api/imessage" + path, {
      method, headers: { "Content-Type": "application/json", ...(requestSecret ? { Authorization: `Bearer ${requestSecret}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(20000),
    });
    const value = await response.json();
    if (!response.ok) {
      if (response.status === 401 && requestSecret === secret) { secret = ""; account = null; pending = null; remember(); }
      throw new Error(value.error || "Couldn't reach the iMessage service.");
    }
    return value;
  }
  const message = (e: unknown) => e instanceof Error ? e.message : "Something went wrong. Please try again.";
  function remember() {
    try { sessionStorage.setItem(storageKey, JSON.stringify({ secret, pending })); }
    catch { notice = "Keep this tab open to finish signup. This browser can't save your session."; }
  }
  function applyAccount(value: MessageAccount) {
    account = value; draftTrack = value.preferences.track;
    ({ enabled, time, weekdays } = value.preferences.mornings);
  }
  async function restore() {
    busy = true;
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (!saved) return;
      const value = JSON.parse(saved);
      if (typeof value.secret !== "string") return;
      secret = value.secret; pending = value.pending || null;
      if (pending) { await checkActivation(); return; }
      const expectedSecret = secret;
      const restored = await api<MessageAccount>("/account");
      if (secret !== expectedSecret) return;
      if (keepDraft) account = restored;
      else applyAccount(restored);
    } catch (e) { error = message(e); }
    finally { busy = false; keepDraft = false; }
  }
  function prefs(): MessagePreferences {
    if (!draftTrack) throw new Error("Choose your track first.");
    return { track: draftTrack, mornings: { enabled, time, weekdays } };
  }
  async function submit() {
    busy = true; error = ""; notice = "";
    try {
      if (account) {
        applyAccount(await api<MessageAccount>("/account", "PUT", prefs()));
        notice = "Your preferences are saved.";
      } else {
        pending = await api<PendingSignup>("/signup", "POST", { phone, preferences: prefs() });
        secret = pending.token; remember();
        void checkActivation();
      }
    } catch (e) { error = message(e); }
    finally { busy = false; }
  }
  async function checkActivation() {
    if (!pending || checking) return;
    clearTimeout(poll); checking = true;
    const id = pending.id, expectedSecret = secret;
    try {
      const status = await api<{ activated: boolean }>(`/signup/${id}`);
      if (pending?.id !== id || secret !== expectedSecret) return;
      if (status.activated) {
        const value = await api<MessageAccount>("/account");
        if (pending?.id !== id || secret !== expectedSecret) return;
        applyAccount(value);
        pending = null; error = ""; notice = "Connected. Text CONDITIONS for your track's forecast."; remember();
      }
    } catch (e) { error = message(e); }
    finally {
      checking = false;
      if (pending && Date.now() < pending.expiresAt) poll = setTimeout(() => { void checkActivation(); }, 4000);
    }
  }
  function startAgain() { clearTimeout(poll); pending = null; secret = ""; error = ""; account = null; remember(); }
  function toggleDay(day: number) { weekdays = weekdays.includes(day) ? weekdays.filter(d => d !== day) : [...weekdays, day]; }
  async function resume() {
    busy = true; error = "";
    try { applyAccount(await api<MessageAccount>("/resume", "POST")); notice = "Messages have resumed with your saved preferences."; }
    catch (e) { error = message(e); }
    finally { busy = false; }
  }
  async function disconnect() {
    if (!confirm("Disconnect GripCast and delete your saved iMessage preferences?")) return;
    busy = true; error = "";
    try { await api("/account", "DELETE"); startAgain(); notice = "Disconnected. Your iMessage preferences have been deleted."; }
    catch (e) { error = message(e); }
    finally { busy = false; }
  }
  onDestroy(() => clearTimeout(poll));
</script>

{#if open}
<div class="message-backdrop" role="presentation" on:click|self={() => dispatch("close")}>
  <div class="message-dialog" role="dialog" aria-modal="true" aria-labelledby="message-title" tabindex="-1" use:dialogFocus>
    <div class="message-head"><h2 id="message-title">Your track, by iMessage</h2><button aria-label="Close iMessage settings" on:click={() => dispatch("close")}>✕</button></div>
    <p>Text CONDITIONS when you're planning a session. Add morning forecasts on the days you choose.</p>
    {#if !endpoint}<p role="status">iMessage signup isn't available on this deployment yet.</p>{/if}
    {#if pending}
      <div class="activation">
        <h3>Send this from your iMessage number</h3>
        <p>To <strong>{pending.assignedNumber}</strong></p>
        <code>JOIN {pending.code}</code>
        <a class="message-primary" href={`sms:${pending.assignedNumber}&body=${encodeURIComponent("JOIN " + pending.code)}`}>Open Messages</a>
        <p>Your preferences activate after that message arrives. The code expires in 15 minutes.</p>
        <button class="message-link" on:click={checkActivation} disabled={checking}>I've sent it — check again</button>
        <button class="message-link" on:click={startAgain}>Start again</button>
      </div>
    {:else}
      {#if account?.deleting}<p role="status">Disconnection is pending. Retry disconnecting below.</p>
      {:else if account?.paused}<p role="status">Messages are paused. Saving settings keeps them paused.</p><button class="message-link" disabled={busy} on:click={resume}>Resume messages with saved preferences</button>{/if}
      <form on:submit|preventDefault={submit}>
        {#if !account}<label>iMessage phone number<input type="tel" autocomplete="tel" placeholder="+44 7700 900000" required bind:value={phone} /></label>{/if}
        <div class="track-choice"><span>Your track</span><strong>{draftTrack?.name || "Choose a track"}</strong><button type="button" class="message-link" on:click={() => dispatch("track")}>Choose track</button></div>
        <label class="check"><input type="checkbox" bind:checked={enabled} /> Send me morning forecasts</label>
        {#if enabled}
          <fieldset><legend>On these days</legend><div class="days">{#each days as day, i}<button type="button" aria-pressed={weekdays.includes(i)} class:selected={weekdays.includes(i)} on:click={() => toggleDay(i)}>{day}</button>{/each}</div></fieldset>
          <label>Time at the track<input type="time" required bind:value={time} /></label>
          <p class="small">{draftTrack?.timezone || "The track's timezone is confirmed when you save."} · At most one morning text per selected day. Text STOP to pause.</p>
        {/if}
        {#if !account}<p class="small">We'll store your number, track and preferences to run this service, and register your number with Photon to route iMessages. Signup doesn't send you an unsolicited text.</p>{/if}
        <button class="message-primary" type="submit" disabled={busy || account?.deleting || !endpoint || !draftTrack || (enabled && !weekdays.length)}>{busy ? "Saving…" : account ? "Save preferences" : "Connect my number"}</button>
        {#if account}<p class="small">Connected via {account.assignedNumber}. Text CONDITIONS for your track, or STOP to pause.</p><button type="button" class="message-link" disabled={busy} on:click={disconnect}>Disconnect and delete preferences</button>{/if}
      </form>
    {/if}
    {#if error}<p class="message-error" role="alert">{error}</p>{/if}
    {#if notice}<p role="status">{notice}</p>{/if}
  </div>
</div>
{/if}

<style>
  .message-backdrop { position:fixed; inset:0; z-index:210; display:grid; place-items:center; padding:20px; background:rgba(0,0,0,.55); backdrop-filter:blur(10px); }
  .message-dialog { width:min(100%,470px); max-height:90dvh; overflow:auto; padding:26px; border:1px solid var(--panelBorder); border-radius:18px; background:var(--panel); color:var(--ink); box-shadow:0 16px 60px #0005; user-select:text; }
  .message-head { display:flex; align-items:center; gap:20px; justify-content:space-between; }
  h2 { font-size:21px; } h3 { font-size:16px; margin-top:20px; }
  p { font-size:13px; line-height:1.6; margin:14px 0; } .small { color:var(--dim); font-size:12px; }
  form, label { display:grid; gap:9px; } form { gap:18px; margin-top:24px; } label { font-size:13px; }
  input[type="tel"],input[type="time"] { font:inherit; padding:11px; width:100%; border:1px solid var(--panelBorder); border-radius:8px; color:var(--ink); background:transparent; user-select:text; }
  .check { display:flex; gap:10px; align-items:center; } .check input { width:18px; height:18px; }
  .track-choice { display:grid; gap:8px; font-size:13px; } .track-choice strong { font-size:16px; }
  fieldset { border:0; } legend { font-size:13px; margin-bottom:10px; } .days { display:flex; gap:6px; flex-wrap:wrap; }
  .days button { padding:9px; border:1px solid var(--panelBorder); border-radius:7px; font-size:12px; } .days .selected { background:rgb(var(--accent)); color:#122033; }
  .message-primary { display:block; width:100%; border-radius:9px; padding:13px; text-align:center; background:rgb(var(--accent)); color:#122033; font-weight:600; font-size:14px; text-decoration:none; }
  .message-primary:disabled { opacity:.5; cursor:default; } .message-link { color:var(--ink); text-decoration:underline; font-size:12px; text-align:left; }
  .activation { display:grid; gap:12px; } .activation p { margin:0; } code { display:block; padding:14px; border:1px solid var(--panelBorder); border-radius:8px; font-family:var(--mono); overflow-wrap:anywhere; }
  .message-error { color:#ffb0a8; }
</style>
