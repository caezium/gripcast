// GripCast → iMessage CLI (Spectrum, local mode).
//   bun run src/cli.ts digest   → compute + PRINT the digest (dry run, no send)
//   bun run src/cli.ts send     → compute + SEND one digest now, then verify delivery
//   bun run src/cli.ts listen   → two-way: reply to "conditions" with the scorecard
import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { text } from "spectrum-ts";
import { buildDigest } from "./digest";
import { createApp, recipientSpace } from "./spectrum-app";
import { verifyDelivery } from "./delivery";
import { RECIPIENT, TRACK } from "./config";

const DB_PATH = `${homedir()}/Library/Messages/chat.db`;

/** Highest message ROWID right now — captured before a send so we can find
 *  exactly the row our send produces (robust vs time-arithmetic/type pitfalls). */
function maxRowId(): number {
  const db = new Database(DB_PATH, { readonly: true });
  try { return (db.query(`SELECT MAX(ROWID) AS r FROM message`).get() as { r: number }).r ?? 0; }
  finally { db.close(); }
}

async function dryRun() {
  const dg = await buildDigest(TRACK);
  console.log("─".repeat(40));
  console.log(dg.text);
  console.log("─".repeat(40));
  console.log(`(peak ${dg.peak.toFixed(1)}/10 · now ${dg.now.toFixed(1)}/10 · recipient ${RECIPIENT} · not sent)`);
}

async function sendOnce() {
  if (!RECIPIENT) throw new Error("Set GRIPCAST_TO before sending a local digest.");
  const dg = await buildDigest(TRACK);
  const app = await createApp();
  try {
    const space = await recipientSpace(app);
    const before = maxRowId();
    await space.send(text(dg.text));
    const v = await verifyDelivery(DB_PATH, RECIPIENT, before, dg.text);
    if (v.state === "delivered") console.log(`✅ delivered to ${RECIPIENT} (peak ${dg.peak.toFixed(1)}/10)`);
    else if (v.state === "failed") {
      console.error(`❌ dispatched but iMessage returned error ${v.error} to ${RECIPIENT} — not delivered.`);
      console.error("Check GRIPCAST_TO and confirm the recipient can receive iMessages.");
      process.exitCode = 1;
    } else {
      process.exitCode = 1;
      console.warn(`⚠️  sent to ${RECIPIENT}; delivery not yet confirmed in chat.db (may still be in flight; status: ${v.state}).`);
    }
  } finally {
    await app.stop();
  }
}

const cmd = process.argv[2] ?? "digest";
if (cmd === "digest") await dryRun();
else if (cmd === "send") await sendOnce();
else if (cmd === "listen") await import("./listen");
else {
  console.error(`unknown command: ${cmd} (use: digest | send | listen)`);
  process.exitCode = 1;
}
