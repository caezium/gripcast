export interface SessionWindow {
  start: number;
  end: number;
  score: number;
  peakHour: number;
}

export function bestSessionWindow(
  hours: readonly { hour: number; score: number }[],
  fromHour = 0,
): SessionWindow | null {
  let best: SessionWindow | null = null;
  for (let i = 0; i + 1 < hours.length; i++) {
    const first = hours[i], second = hours[i + 1];
    if (first.hour < fromHour || first.hour < 0 || first.hour > 22) continue;
    if (second.hour !== first.hour + 1) continue;
    if (!Number.isFinite(first.score) || !Number.isFinite(second.score)) continue;
    const score = (first.score + second.score) / 2;
    if (!best || score > best.score) {
      best = {
        start: first.hour, end: first.hour + 2, score,
        peakHour: second.score > first.score ? second.hour : first.hour,
      };
    }
  }
  return best;
}
