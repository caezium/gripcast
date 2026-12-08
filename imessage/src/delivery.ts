import { Database } from "bun:sqlite";

export type Delivery = { state: "delivered" | "pending" | "ambiguous" } | { state: "failed"; error: number };

export function deliveryState(db: Database, to: string, sinceRowId: number, body: string): Delivery {
  // The local SDK returns a synthetic ID. Correlate the exact body after the
  // pre-send row boundary; a concurrent identical send cannot be disambiguated.
  const rows = db.query<{ delivered: number; error: number }, [string, number, string, string]>(
    `SELECT DISTINCT m.ROWID, m.is_delivered AS delivered, m.error AS error
     FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID
     JOIN chat c ON c.ROWID = j.chat_id
     WHERE m.is_from_me = 1 AND c.chat_identifier = ? AND m.ROWID > ?
       AND (m.text = ? OR instr(m.attributedBody, CAST(? AS BLOB)) > 0) LIMIT 2`,
  ).all(to, sinceRowId, body, body);
  if (rows.length > 1) return { state: "ambiguous" };
  const row = rows[0];
  if (row?.error) return { state: "failed", error: row.error };
  return { state: row?.delivered === 1 ? "delivered" : "pending" };
}

export async function verifyDelivery(path: string, to: string, sinceRowId: number, body: string): Promise<Delivery> {
  const db = new Database(path, { readonly: true });
  try {
    for (let i = 0; i < 8; i++) {
      const result = deliveryState(db, to, sinceRowId, body);
      if (result.state !== "pending") return result;
      await Bun.sleep(700);
    }
    return { state: "pending" };
  } finally { db.close(); }
}
