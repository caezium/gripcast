import { createHmac, timingSafeEqual } from "node:crypto";
import { PublicError, type Inbound } from "./accounts";

export function verifyWebhook(raw: string, headers: Headers, secret: string, now = Date.now()) {
  const timestamp = headers.get("x-spectrum-timestamp") || "";
  const signature = headers.get("x-spectrum-signature") || "";
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) throw new PublicError(401, "Invalid webhook timestamp.");
  const expected = "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${raw}`).digest("hex");
  if (!/^v0=[a-f0-9]{64}$/.test(signature) || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new PublicError(401, "Invalid webhook signature.");
}
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : null;

export function inboundMessage(value: unknown): Inbound | null {
  const envelope = object(value);
  if (!envelope || envelope.event !== "messages") throw new PublicError(422, "Unsupported webhook envelope.");
  const message = object(envelope.message), space = object(message?.space), sender = object(message?.sender), content = object(message?.content);
  if (!message || !space || !content) throw new PublicError(400, "Malformed webhook message.");
  if ((message.platform || space.platform) !== "iMessage" || message.direction === "outbound" || space.type !== "dm" || content.type !== "text") return null;
  if (typeof message.id !== "string" || !message.id || message.id.length > 256 || typeof sender?.id !== "string" || !/^\+[1-9]\d{7,14}$/.test(sender.id)
    || typeof content.text !== "string" || content.text.length > 10000) throw new PublicError(400, "Malformed inbound text.");
  return { id: message.id, sender: sender.id, text: content.text };
}
