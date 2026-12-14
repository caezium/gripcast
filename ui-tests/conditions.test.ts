import { expect, test } from "bun:test";
import { flushSync } from "svelte";
import { createClassComponent } from "svelte/legacy";
import ConditionsPanel from "../src/components/ConditionsPanel.svelte";
import type { HourPt } from "../src/lib/dash";

test("hour labels spread across the chart when forecast data arrives or changes", () => {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const panel = createClassComponent({ component: ConditionsPanel, target });
  const hours = Array.from({ length: 24 }, (_, h): HourPt => ({
    h, temp: 20, feels: 20, cloud: 10, precip: 0, wind: 5, gust: 8, dir: 0,
    code: 0, grip: 0.8, pace: 0.8, score: 8, mood: "good", lap: null, rad: null,
  }));
  const ticks = () => Array.from(target.querySelectorAll('svg text[text-anchor="middle"]'), node => ({
    hour: node.textContent,
    x: Number(node.getAttribute("x")),
  }));

  try {
    panel.$set({ hours });
    flushSync();
    const fullDay = ticks();
    expect(fullDay.map(tick => tick.hour)).toEqual(["00", "06", "12", "18", "23"]);
    expect(fullDay.every((tick, i) => i === 0 || tick.x > fullDay[i - 1].x)).toBe(true);

    panel.$set({ hours: hours.filter(hour => hour.h !== 2) });
    flushSync();
    const shorterDay = ticks();
    const [first, sixth, , , last] = shorterDay;
    expect(sixth.hour).toBe("06");
    expect(sixth.x).toBeCloseTo(first.x + (last.x - first.x) * 5 / 22);
  } finally {
    panel.$destroy();
    target.remove();
  }
});
