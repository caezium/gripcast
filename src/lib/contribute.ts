import type { ContribMeta } from "./contribution-data";

const worker = (import.meta.env.VITE_CONTRIBUTE_URL || "").replace(/\/$/, "");
export const CONTRIBUTION_ENDPOINT = worker ? worker + "/contribute" : "./api/contribute";

export async function uploadContribution(meta: ContribMeta, id: string): Promise<string | null> {
  const body = new FormData();
  body.set("id", id);
  body.set("meta", JSON.stringify(meta));
  try {
    const response = await fetch(CONTRIBUTION_ENDPOINT, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 413) return "This session is too large to upload.";
    const result: unknown = await response.json();
    if (result && typeof result === "object") {
      if (response.ok && "ok" in result && result.ok === true) return null;
      if ("error" in result && typeof result.error === "string") return result.error;
    }
  } catch { /* Keep the preview available for retry when the server is unreachable. */ }
  return "Couldn't upload these laps. Try again.";
}
