export const MAX_CONTRIBUTION_LAPS = 5000;

export function isLapTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 600;
}

export function fastestFlyingLap(laps: number[]): number | null {
  const flying = laps.filter((lap) => lap >= 15 && lap <= 180);
  return flying.length ? Math.min(...flying) : null;
}

export interface ContribMeta {
  track: string;
  lat: number | null;
  lon: number | null;
  klass: string;
  date: string;
  time: string;
  laps: number[];
}
