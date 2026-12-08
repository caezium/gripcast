import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { deliveryState } from "../imessage/src/delivery";

test("only this digest's delivered row counts; sent and unrelated messages do not", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE message (is_from_me INTEGER, text TEXT, attributedBody BLOB, is_delivered INTEGER, is_sent INTEGER, error INTEGER);
    CREATE TABLE chat (chat_identifier TEXT); CREATE TABLE chat_message_join (message_id INTEGER, chat_id INTEGER);
    INSERT INTO chat VALUES ('test-recipient');
    INSERT INTO message VALUES (1,'digest',NULL,0,1,0),(1,'unrelated',NULL,1,1,0);
    INSERT INTO chat_message_join VALUES (1,1),(2,1);`);
  expect(deliveryState(db, "test-recipient", 0, "digest").state).toBe("pending");
  db.exec("UPDATE message SET error=22 WHERE ROWID=1");
  expect(deliveryState(db, "test-recipient", 0, "digest")).toEqual({ state: "failed", error: 22 });
  db.exec("UPDATE message SET error=0,is_delivered=1 WHERE ROWID=1");
  expect(deliveryState(db, "test-recipient", 0, "digest").state).toBe("delivered");
  db.exec("INSERT INTO message VALUES (1,'digest',NULL,1,1,0); INSERT INTO chat_message_join VALUES(3,1)");
  expect(deliveryState(db, "test-recipient", 0, "digest").state).toBe("ambiguous");
  expect(deliveryState(db, "test-recipient", 3, "digest").state).toBe("pending");
  db.close();
});
