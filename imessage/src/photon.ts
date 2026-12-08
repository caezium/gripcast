import { Spectrum, text, type SpectrumInstance } from "spectrum-ts";
import { imessage } from "spectrum-ts/providers/imessage";
import { PublicError, type Inbound, type MessagingProvider } from "./accounts";

type PhotonUser = { id: string; phoneNumber: string; assignedPhoneNumber: string };
function user(value: unknown): PhotonUser {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string"
    || !("phoneNumber" in value) || typeof value.phoneNumber !== "string"
    || !("assignedPhoneNumber" in value) || typeof value.assignedPhoneNumber !== "string"
    || !/^\+[1-9]\d{7,14}$/.test(value.assignedPhoneNumber)) throw new Error("Photon did not assign an iMessage number");
  return { id: value.id, phoneNumber: value.phoneNumber, assignedPhoneNumber: value.assignedPhoneNumber };
}
async function deadline<T>(operation: Promise<T>, ms = 20000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Photon timed out")), ms); })]);
  } finally { clearTimeout(timer); }
}
export function photonProvider(projectId: string, projectSecret: string, maxUsers = 25, ownerPhone?: string): MessagingProvider & {
  listen(receive: (message: Inbound) => void, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
} {
  let appPromise: Promise<SpectrumInstance> | null = null;
  const app = () => appPromise ||= Spectrum({ projectId, projectSecret, providers: [imessage.config()] }).catch(error => { appPromise = null; throw error; });
  async function request(path: string, method = "GET", body?: unknown): Promise<unknown> {
    const response = await fetch(`https://spectrum.photon.codes/projects/${encodeURIComponent(projectId)}/${path}`, {
      method, headers: { Authorization: `Basic ${Buffer.from(`${projectId}:${projectSecret}`).toString("base64")}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
    if (method === "DELETE" && response.status === 404) return null;
    if (!response.ok) throw new Error(`Photon request failed (${response.status})`);
    if (response.status === 204) return null;
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("succeed" in result) || result.succeed !== true || !("data" in result)) throw new Error("Invalid Photon response");
    return result.data;
  }
  return {
    async register(phone) {
      // In private mode the owner uses their existing Photon assignment.
      const result = await request(ownerPhone ? "users/?limit=100" : `users/?search=${encodeURIComponent(phone)}&limit=100`);
      if (!result || typeof result !== "object" || !("users" in result) || !Array.isArray(result.users)) throw new Error("Invalid Photon user list");
      const matching = result.users.filter(value => value?.phoneNumber === phone);
      if (matching.length > 1) throw new Error("Multiple Photon registrations for this number");
      if (!matching.length) {
        if (ownerPhone) throw new PublicError(503, "Register your number in the Photon project before connecting GripCast.");
        const capacity = await request("users/?limit=1");
        if (!capacity || typeof capacity !== "object" || !("total" in capacity) || typeof capacity.total !== "number") throw new Error("Photon capacity unavailable");
        if (capacity.total >= maxUsers) throw new PublicError(503, "iMessage signup is currently full. Please try again later; the website remains available.");
      }
      const registered = user(matching[0] || await request("users/", "POST", { type: "shared", phoneNumber: phone }));
      if (registered.phoneNumber !== phone) throw new Error("Photon returned a different recipient");
      return { id: registered.id, assignedNumber: registered.assignedPhoneNumber, created: !matching.length };
    },
    async prepare(phone) {
      const im = imessage(await deadline(app()));
      const space = await deadline(im.space.create(await im.user(phone)));
      return async body => (await deadline(space.send(text(body))))?.id || "";
    },
    async remove(id) {
      if (!ownerPhone) await request(`users/${encodeURIComponent(id)}/`, "DELETE");
    },
    async listen(receive, signal) {
      const client = imessage(await app());
      if (signal.aborted) return;
      for await (const [space, message] of client.messages) {
        if (signal.aborted) return;
        if (space.type !== "dm" || message.direction !== "inbound" || message.content.type !== "text") continue;
        const sender = message.sender?.id;
        if (sender && sender === ownerPhone) receive({ id: message.id, sender, text: message.content.text });
      }
    },
    async stop() { if (appPromise) await (await appPromise).stop(); },
  };
}
