// GripCast → iMessage config. Env-overridable; sensible defaults for local use.
import { PERSONAL } from "../../src/lib/personal";

export interface Track { name: string; lat: number; lon: number; }

const env = (k: string) => process.env[k]?.trim() || undefined;

/** Local CLI sends require an explicitly configured recipient. */
export const RECIPIENT = env("GRIPCAST_TO") ?? "";

/** Home track for the digest. Defaults to the example calibration track. */
export const TRACK: Track = {
  name: env("GRIPCAST_TRACK") ?? PERSONAL.track,
  lat: env("GRIPCAST_LAT") ? +env("GRIPCAST_LAT")! : PERSONAL.lat,
  lon: env("GRIPCAST_LON") ? +env("GRIPCAST_LON")! : PERSONAL.lon,
};
