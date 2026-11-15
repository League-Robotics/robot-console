// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Snapshot, SnapshotDevice, SnapshotLink } from "@robot-console/host/src/wsMessages.js";
import type { SurveyState } from "@robot-console/host/src/radio/radioWire.js";
import { RadioSurveyPage } from "./RadioSurveyPage";
import { WsProvider } from "../ws/WsProvider";
import { FakeSocket } from "../testing/FakeSocket";
import { withRouter } from "../testing/renderWithRouter";

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

function link(id: string, overrides: Partial<SnapshotLink> = {}): SnapshotLink {
  return {
    id,
    transport: "mbregistry",
    label: id,
    state: "connectable",
    reason: null,
    since: 0,
    lastSeen: 0,
    nextRetryAt: null,
    capabilities: { open: true, close: false, flash: false, provisionWifi: false },
    ...overrides,
  };
}

function relay(id: number, linkOverrides: Partial<SnapshotLink> = {}, kind: SnapshotDevice["kind"] = "relay"): SnapshotDevice {
  return {
    id,
    name: `bridge-${id}`,
    kind,
    role: null,
    commonName: null,
    program: null,
    version: null,
    owned: true,
    radio: { channel: 1, group: 1, source: "derived" },
    lastSeen: 0,
    lastChecked: null,
    links: [link(`mbregistry-${id}`, linkOverrides)],
  };
}

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    type: "snapshot",
    seq: 1,
    at: 0,
    devices: [],
    unassigned: [],
    relays: [],
    firmware: { relay: { configured: false }, robot: { configured: false }, joystick: { configured: false } },
    wifi: { ssid: null, source: null },
    tasks: [],
    ...overrides,
  };
}

function surveyState(overrides: Partial<SurveyState> = {}): SurveyState {
  return {
    status: "idle",
    relayA: null,
    relayB: null,
    runId: null,
    channel: null,
    total: 73,
    results: [],
    held: 0,
    error: null,
    notice: null,
    ...overrides,
  };
}

function mountPage(): { el: HTMLDivElement; socket: FakeSocket } {
  let socket!: FakeSocket;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const node: ReactElement = withRouter(
    <WsProvider url="ws://test/" socketFactory={() => (socket = new FakeSocket())}>
      <RadioSurveyPage />
    </WsProvider>,
    { initialEntries: ["/radio-survey"] },
  );
  act(() => root!.render(node));
  act(() => socket.emitOpen());
  return { el: container, socket };
}

const bridgeSnapshot = () =>
  snapshot({ devices: [relay(1), relay(2), relay(3), relay(4, { state: "connected" }), relay(5, {}, "robot")] });

function select(el: HTMLElement, id: string, value: string): void {
  const node = el.querySelector<HTMLSelectElement>(`[data-testid="${id}"]`)!;
  act(() => {
    node.value = value;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function sentMessages(socket: FakeSocket): Array<Record<string, unknown>> {
  return socket.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
}

describe("RadioSurveyPage", () => {
  it("asks for the map on mount and draws it", () => {
    const { el, socket } = mountPage();
    expect(sentMessages(socket)).toContainEqual({ type: "radio-map-get" });
    act(() =>
      socket.emitMessage({
        type: "radio-map",
        seq: 1,
        available: true,
        networkMac: "aa",
        scores: [{ channel: 20, score: 30, reports: 3, newest: 1, occupant: null }],
        robots: [{ name: "zetuv", channel: 41, kind: "reserved", conflict: false, mismatch: false, lossPct: null }],
      }),
    );
    expect(el.querySelector("svg")).not.toBeNull();
    expect(el.textContent).toContain("zetuv");
  });

  it("shows the plain no-map message instead of the chart", () => {
    const { el, socket } = mountPage();
    act(() => socket.emitMessage({ type: "radio-map", seq: 1, available: false, networkMac: null, scores: [], robots: [] }));
    expect(el.querySelector('[data-testid="radio-no-map"]')?.textContent).toContain("no channel map");
    expect(el.querySelector("svg")).toBeNull();
  });

  it("lists only free bridges and starts only with two different ones", () => {
    const { el, socket } = mountPage();
    act(() =>
      socket.emitMessage(
        snapshot({
          devices: [relay(1), relay(2), relay(3), relay(4, { state: "connected" }), relay(5, {}, "robot"), relay(6, { state: "discovered", userClosed: true }), relay(7, { state: "stale" })],
          relays: [{ linkId: "mbregistry-3", lease: "sweep" }],
        }),
      ),
    );
    const values = Array.from(el.querySelectorAll<HTMLOptionElement>('[data-testid="survey-relay-a"] option')).map((o) => o.value);
    expect(values).toEqual(["", "mbregistry-1", "mbregistry-2", "mbregistry-6"]);
    const start = el.querySelector<HTMLButtonElement>('[data-testid="survey-start"]')!;
    expect(start.disabled).toBe(true);
    select(el, "survey-relay-a", "mbregistry-1");
    select(el, "survey-relay-b", "mbregistry-1");
    expect(start.disabled).toBe(true);
    select(el, "survey-relay-b", "mbregistry-2");
    expect(start.disabled).toBe(false);
    act(() => start.click());
    expect(sentMessages(socket)).toContainEqual({ type: "survey-start", relayA: "mbregistry-1", relayB: "mbregistry-2" });
  });

  it("excludes a bridge carrying a session", () => {
    const { el, socket } = mountPage();
    const busy = relay(1);
    busy.links[0]!.session = { seq: 0, pending: 0, lastDone: null, lastDoneReason: null, robotStatus: null, functions: null } as never;
    act(() => socket.emitMessage(snapshot({ devices: [busy, relay(2)] })));
    const values = Array.from(el.querySelectorAll<HTMLOptionElement>('[data-testid="survey-relay-a"] option')).map((o) => o.value);
    expect(values).toEqual(["", "mbregistry-2"]);
  });

  it("shows a run started elsewhere: pickers locked on its bridges, progress, Stop sends survey-stop", () => {
    const { el, socket } = mountPage();
    act(() => socket.emitMessage(bridgeSnapshot()));
    act(() =>
      socket.emitMessage({
        type: "survey-state",
        seq: 1,
        state: surveyState({
          status: "running",
          relayA: "mbregistry-3",
          relayB: "mbregistry-4",
          channel: 47,
          results: [{ channel: 11, outcome: "measured", lossPct: 5, pollsSent: 20, pollsLost: 1 }],
        }),
      }),
    );
    expect(el.querySelector<HTMLButtonElement>('[data-testid="survey-start"]')!.disabled).toBe(true);
    expect(el.querySelector<HTMLSelectElement>('[data-testid="survey-relay-a"]')!.disabled).toBe(true);
    expect(el.querySelector<HTMLSelectElement>('[data-testid="survey-relay-a"]')!.value).toBe("mbregistry-3");
    expect(el.querySelector('[data-testid="survey-progress"]')?.textContent).toContain("channel 47");
    expect(el.querySelector('[data-testid="survey-progress"]')?.textContent).toContain("1 of 73");
    const stop = el.querySelector<HTMLButtonElement>('[data-testid="survey-stop"]')!;
    expect(stop.disabled).toBe(false);
    act(() => stop.click());
    expect(sentMessages(socket)).toContainEqual({ type: "survey-stop" });
  });

  it("shows the survey's error and notice, and a refused start", () => {
    const { el, socket } = mountPage();
    act(() => socket.emitMessage({ type: "survey-state", seq: 1, state: surveyState({ error: "bridge gone", notice: "2 held" }) }));
    expect(el.querySelector('[data-testid="survey-error"]')?.textContent).toBe("bridge gone");
    expect(el.querySelector('[data-testid="survey-notice"]')?.textContent).toBe("2 held");
    act(() => socket.emitMessage({ type: "notice", level: "warn", text: "survey not started: nope", at: 1 }));
    expect(el.querySelector('[data-testid="survey-host-notice"]')?.textContent).toBe("survey not started: nope");
  });
});
