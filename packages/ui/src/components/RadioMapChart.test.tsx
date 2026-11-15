// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ChannelScore, RadioMapRobot, SurveyChannelResult } from "@robot-console/host/src/radio/radioWire.js";
import { RadioMapChart } from "./RadioMapChart";

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = root = null;
});

const score = (channel: number, loss: number | null): ChannelScore => ({
  channel,
  score: loss,
  reports: loss === null ? 0 : 3,
  newest: null,
  occupant: null,
});
const result = (channel: number, lossPct: number): SurveyChannelResult => ({
  channel,
  outcome: "measured",
  lossPct,
  pollsSent: 20,
  pollsLost: 0,
});
const robot = (name: string, channel: number | null, extra: Partial<RadioMapRobot> = {}): RadioMapRobot => ({
  name,
  channel,
  kind: "reserved",
  conflict: false,
  mismatch: false,
  lossPct: null,
  ...extra,
});

function mount(props: Partial<Parameters<typeof RadioMapChart>[0]> = {}): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <RadioMapChart scores={[]} results={[]} robots={[]} currentChannel={null} {...props} />,
    ),
  );
  return container;
}

const q = (c: HTMLElement, id: string) => c.querySelector(`[data-testid="${id}"]`);

describe("RadioMapChart", () => {
  it("draws ghost bars at 100 - loss and nothing for unmeasured channels", () => {
    const c = mount({ scores: [score(20, 30), score(21, null)] });
    expect(q(c, "radio-chart")).not.toBeNull();
    expect(q(c, "radio-ghost-20")?.getAttribute("data-success")).toBe("70");
    expect(q(c, "radio-ghost-21")).toBeNull();
    expect(q(c, "radio-bar-21")).toBeNull();
  });

  it("scales ghost height with success", () => {
    const c = mount({ scores: [score(20, 0), score(21, 50)] });
    const full = Number(q(c, "radio-ghost-20")!.getAttribute("height"));
    const half = Number(q(c, "radio-ghost-21")!.getAttribute("height"));
    expect(half).toBeCloseTo(full / 2);
  });

  it("a live result replaces the ghost for that channel", () => {
    const c = mount({ scores: [score(20, 30), score(22, 5)], results: [result(20, 4)] });
    expect(q(c, "radio-ghost-20")).toBeNull();
    expect(q(c, "radio-bar-20")?.getAttribute("data-success")).toBe("96");
    expect(q(c, "radio-ghost-22")).not.toBeNull();
    expect(q(c, "radio-bar-22")).toBeNull();
  });

  it("ignores skipped results", () => {
    const skipped: SurveyChannelResult = { ...result(20, 0), outcome: "skipped", lossPct: null };
    const c = mount({ scores: [score(20, 30)], results: [skipped] });
    expect(q(c, "radio-ghost-20")).not.toBeNull();
    expect(q(c, "radio-bar-20")).toBeNull();
  });

  it("labels robots at their channels, including two on one channel", () => {
    const c = mount({ robots: [robot("zetuv", 40), robot("tigez", 40), robot("loose", null)] });
    expect(q(c, "radio-robot-zetuv")?.getAttribute("data-channel")).toBe("40");
    expect(q(c, "radio-robot-tigez")?.getAttribute("data-channel")).toBe("40");
    expect(q(c, "radio-robot-loose")).toBeNull();
    expect(q(c, "radio-robot-zetuv")?.textContent).toBe("zetuv");
  });

  it("marks a robot on a channel with 10% or worse loss", () => {
    const c = mount({
      scores: [score(40, 10), score(41, 9)],
      results: [result(42, 25)],
      robots: [robot("a", 40), robot("b", 41), robot("c", 42), robot("d", 50)],
    });
    expect(q(c, "radio-robot-a")?.getAttribute("data-warning")).toBe("true");
    expect(q(c, "radio-robot-b")?.getAttribute("data-warning")).toBe("false");
    expect(q(c, "radio-robot-c")?.getAttribute("data-warning")).toBe("true");
    expect(q(c, "radio-robot-d")?.getAttribute("data-warning")).toBe("false");
  });

  it("marks conflict and mismatch rows", () => {
    const c = mount({ robots: [robot("a", 40, { conflict: true }), robot("b", 41, { mismatch: true })] });
    expect(q(c, "radio-robot-a")?.getAttribute("data-conflict")).toBe("true");
    expect(q(c, "radio-robot-b")?.getAttribute("data-mismatch")).toBe("true");
    expect(q(c, "radio-robot-a")?.textContent).toContain("!");
  });

  it("marks the channel in progress", () => {
    expect(q(mount({ currentChannel: 37 }), "radio-current")?.getAttribute("data-channel")).toBe("37");
  });

  it("shows no in-progress marker when idle", () => {
    expect(q(mount(), "radio-current")).toBeNull();
  });
});
