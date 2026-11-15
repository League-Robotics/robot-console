import type { ChannelScore } from "../mbregistry/channelMap.js";

export function bisectionOrder(channels: readonly number[]): number[] {
  const n = channels.length;
  if (n === 0) return [];
  const out = [channels[0]!];
  if (n === 1) return out;
  out.push(channels[n - 1]!);
  const gaps: Array<[number, number]> = [[0, n - 1]];
  for (let i = 0; i < gaps.length; i++) {
    const [lo, hi] = gaps[i]!;
    if (hi - lo < 2) continue;
    const mid = Math.floor((lo + hi) / 2);
    out.push(channels[mid]!);
    gaps.push([lo, mid], [mid, hi]);
  }
  return out;
}

export function surveyOrder(scores: readonly Pick<ChannelScore, "channel" | "score" | "reports" | "newest">[]): number[] {
  const unmeasured: number[] = [];
  const measured: typeof scores[number][] = [];
  for (const s of scores) {
    if (s.reports === 0 || s.score === null) unmeasured.push(s.channel);
    else measured.push(s);
  }
  unmeasured.sort((a, b) => a - b);
  measured.sort((a, b) => (a.newest ?? -Infinity) - (b.newest ?? -Infinity) || a.channel - b.channel);
  return [...bisectionOrder(unmeasured), ...measured.map((s) => s.channel)];
}
