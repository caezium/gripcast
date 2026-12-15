import { fmtLap } from "./laptime";
import { pad } from "./util";

export interface LapForecastInput {
  track: string;
  lat: number;
  lon: number;
  klass: string;
  date: string;
  hour: number;
  timezone: string;
  predicted: number;
}

export interface SavedLapForecast extends LapForecastInput {
  id: string;
  capturedAt: string;
  actual: number | null;
  contributionId: string | null;
}

export function forecastSlot(date: string, hour: number): string {
  return `${date}T${pad(hour)}`;
}

export function forecastLabel(forecast: Pick<LapForecastInput, "date" | "hour">): string {
  return `${forecast.date} · ${pad(forecast.hour)}:00`;
}

export function lapDifference(predicted: number, actual: number): string {
  const delta = (Math.round(actual * 10) - Math.round(predicted * 10)) / 10;
  if (delta === 0) return "On estimate";
  return `${fmtLap(Math.abs(delta))} s ${delta > 0 ? "slower" : "faster"}`;
}
