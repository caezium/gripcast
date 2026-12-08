// Spectrum app wiring — iMessage in LOCAL mode (reads ~/Library/Messages, sends
// via AppleScript; no network, no Photon cloud project needed).
import { Spectrum, type SpectrumInstance } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";
import { RECIPIENT } from "./config";

/** Build a projectless, local-only Spectrum app. */
export function createApp(): Promise<SpectrumInstance> {
  return Spectrum({ providers: [imessage.config({ local: true })] });
}

/** Resolve the DM space for the configured recipient. */
export async function recipientSpace(app: SpectrumInstance) {
  if (!RECIPIENT) throw new Error("Set GRIPCAST_TO before sending a local digest.");
  const im = imessage(app);
  const user = await im.user(RECIPIENT);
  // local mode: single-user create returns the DM space `any;-;<handle>`
  return im.space.create(user);
}
