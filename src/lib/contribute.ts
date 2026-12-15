import type { ContribMeta } from "./contribution-data";
import type { LapForecastInput, SavedLapForecast } from "./lap-forecast";

const worker = (import.meta.env.VITE_CONTRIBUTE_URL || "").replace(/\/$/, "");
export const CONTRIBUTION_ENDPOINT = worker ? worker + "/contribute" : "./api/contribute";
const FORECAST_ENDPOINT = "/api/lap-forecasts";

export async function loadLapForecasts(query: string): Promise<SavedLapForecast[] | null> {
  if (worker) return null;
  try {
    const response = await fetch(`${FORECAST_ENDPOINT}?${query}`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return null;
    const result: { forecasts?: SavedLapForecast[] } = await response.json();
    return Array.isArray(result.forecasts) ? result.forecasts : null;
  } catch { return null; }
}

export async function saveLapForecast(data: LapForecastInput, id: string): Promise<{ forecast: SavedLapForecast } | { error: string }> {
  try {
    const response = await fetch(FORECAST_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...data, id }),
      signal: AbortSignal.timeout(15000),
    });
    const result: { forecast?: SavedLapForecast; error?: string } = await response.json();
    if (response.ok && result.forecast?.id === id) return { forecast: result.forecast };
    if (typeof result.error === "string") return { error: result.error };
  } catch { /* Leave the current estimate available for retry. */ }
  return { error: "Couldn't save this forecast. Try again." };
}

export async function undoLapComparison(id: string, contributionId: string): Promise<{ forecast?: SavedLapForecast; error?: string }> {
  try {
    const path = `${FORECAST_ENDPOINT}/${encodeURIComponent(id)}/comparison/${encodeURIComponent(contributionId)}`;
    const response = await fetch(path, { method: "DELETE", signal: AbortSignal.timeout(15000) });
    const result: { forecast?: SavedLapForecast; error?: string } = await response.json();
    const forecast = result.forecast?.id === id ? result.forecast : undefined;
    if (response.ok && forecast?.contributionId === null) return { forecast };
    if (typeof result.error === "string") return { error: result.error, forecast };
  } catch { /* The original comparison stays visible for retry. */ }
  return { error: "Couldn't undo this comparison. Try again." };
}

export async function uploadContribution(meta: ContribMeta, id: string, forecastId?: string): Promise<{ comparison?: SavedLapForecast } | { error: string }> {
  const body = new FormData();
  body.set("id", id);
  body.set("meta", JSON.stringify(meta));
  if (forecastId && !worker) body.set("forecastId", forecastId);
  try {
    const response = await fetch(CONTRIBUTION_ENDPOINT, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 413) return { error: "This session is too large to upload." };
    const result: { ok?: boolean; comparison?: SavedLapForecast; error?: string } = await response.json();
    if (response.ok && result.ok === true) return { comparison: result.comparison };
    if (typeof result.error === "string") return { error: result.error };
  } catch { /* Keep the preview available for retry when the server is unreachable. */ }
  return { error: "Couldn't upload these laps. Try again." };
}
