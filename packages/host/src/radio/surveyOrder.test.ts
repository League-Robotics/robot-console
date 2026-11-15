import { describe, expect, it } from "vitest";
import { bisectionOrder, surveyOrder } from "./surveyOrder.js";

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const row = (channel: number, score: number | null, reports: number, newest: number | null) => ({
  channel,
  score,
  reports,
  newest,
});

describe("bisectionOrder", () => {
  it("starts 11, 83, 47, 29, 65, 20 for channels 11-83", () => {
    // midpoint of index gap (lo, hi) is floor((lo + hi) / 2); gaps are visited breadth-first
    expect(bisectionOrder(range(11, 83)).slice(0, 6)).toEqual([11, 83, 47, 29, 65, 20]);
  });

  it.each([0, 1, 2, 3, 4, 73])("is a permutation for length %i", (n) => {
    const input = range(0, n - 1);
    expect([...bisectionOrder(input)].sort((a, b) => a - b)).toEqual(input);
  });

  it("does not mutate its input", () => {
    const input = range(11, 20);
    const copy = [...input];
    bisectionOrder(input);
    expect(input).toEqual(copy);
  });
});

describe("surveyOrder", () => {
  it("is plain bisection when nothing is measured", () => {
    const rows = range(11, 83).map((c) => row(c, null, 0, null));
    expect(surveyOrder(rows)).toEqual(bisectionOrder(range(11, 83)));
  });

  it("puts unmeasured first, then measured oldest first, ties by channel", () => {
    const rows = [
      row(11, 5, 2, 300),
      row(12, null, 0, null),
      row(13, 1, 1, 100),
      row(14, 2, 1, 100),
      row(15, null, 3, 50),
      row(16, null, 0, null),
      row(17, 0, 1, 200),
    ];
    const copy = JSON.parse(JSON.stringify(rows));
    expect(surveyOrder(rows)).toEqual([12, 16, 15, 13, 14, 17, 11]);
    expect(rows).toEqual(copy);
  });
});
