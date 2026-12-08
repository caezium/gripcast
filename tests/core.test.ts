import { test, expect } from "bun:test";
import { bestSessionWindow } from "../src/lib/session-window";
import { readLimitedBody, PayloadTooLarge } from "../worker/src/body";

test("window uses both hours and reports the stronger hour for lap estimates", () => {
  expect(bestSessionWindow([{ hour: 10, score: 6 }, { hour: 11, score: 9 }, { hour: 12, score: 5 }])).toEqual({ start: 10, end: 12, score: 7.5, peakHour: 11 });
});
test("remaining windows exclude the past, missing hours, and midnight overflow", () => {
  expect(bestSessionWindow([{ hour: 0, score: 10 }, { hour: 1, score: 10 }, { hour: 20, score: 6 }, { hour: 21, score: 7 }], 20)?.start).toBe(20);
  expect(bestSessionWindow([{ hour: 22, score: 8 }, { hour: 23, score: 9 }], 23)).toBeNull();
  expect(bestSessionWindow([{ hour: 1, score: 8 }, { hour: 3, score: 9 }])).toBeNull();
});
test("request limits count actual stream bytes even without Content-Length", async () => {
  let canceled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024)); }, cancel() { canceled = true; } });
  await expect(readLimitedBody(new Request("https://test/contribute", { method: "POST", body: stream }), 1500)).rejects.toBeInstanceOf(PayloadTooLarge);
  expect(canceled).toBe(true);
});
