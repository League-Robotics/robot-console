// @vitest-environment jsdom
/**
 * DriveTab.test.tsx — cursor-key and gamepad driving (OOP 2026-09-10;
 * migrated to the `Snapshot` contract, sprint 015 ticket 009). Both
 * must speak DriveControls' held-button dialect exactly: `WHEELS_V left
 * right 400` on press, re-sent every 150 ms, one `STOP` on release.
 *
 * Sprint 022 ticket 007: this tab's own `ConsolePane` mount (left
 * column, below the pad/aids/Functions block) is deleted -- `ConsoleDock`
 * is the one place a student watches this robot's log now, regardless of
 * tab. This file never had its own console-presence assertions to
 * rewrite (that coverage lived in `RobotPage.test.tsx`, which now
 * asserts absence instead -- see that file's own doc comment), so the
 * one addition here is the absence check below, per this ticket's own
 * "replace coverage, don't just delete it" requirement.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotLink } from "@robot-console/host/src/wsMessages.js";
import { DriveTab, gamepadTarget, keyboardTarget, mixWheels } from "./DriveTab";
import { WsProvider } from "../ws/WsProvider";
import { FakeSocket } from "../testing/FakeSocket";

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(node: ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
  return container;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  vi.useRealTimers();
  delete (navigator as unknown as { getGamepads?: unknown }).getGamepads;
});

const LINK_ID = "usb-ROBOT-A";

function openLink(overrides: Partial<SnapshotLink> = {}): SnapshotLink {
  return {
    id: LINK_ID,
    transport: "usb",
    label: "USB · /dev/cu.usbmodemC",
    state: "connected",
    reason: null,
    since: 0,
    lastSeen: 0,
    nextRetryAt: null,
    capabilities: { open: false, close: true, flash: true, provisionWifi: true },
    session: { seq: 0, pending: 0, lastDone: null, lastDoneReason: null, robotStatus: null, functions: null },
    ...overrides,
  };
}

function closedLink(overrides: Partial<Omit<SnapshotLink, "session">> = {}): SnapshotLink {
  return {
    id: LINK_ID,
    transport: "usb",
    label: "USB · /dev/cu.usbmodemC",
    state: "connectable",
    reason: null,
    since: 0,
    lastSeen: 0,
    nextRetryAt: null,
    capabilities: { open: true, close: false, flash: true, provisionWifi: false },
    ...overrides,
  };
}

function mountTab(link: SnapshotLink = openLink()): { el: HTMLDivElement; socket: FakeSocket } {
  let socket: FakeSocket | null = null;
  const el = mount(
    <WsProvider url="ws://test/" socketFactory={() => (socket = new FakeSocket())}>
      <DriveTab link={link} name="vevav" />
    </WsProvider>,
  );
  act(() => {
    socket!.emitOpen();
  });
  act(() => {
    // An effective track on which 90 deg/s is 100 mm/s of wheel speed.
    socket!.emitMessage({ type: "line", linkId: LINK_ID, direction: "rx", line: `get track_width ${400 / Math.PI}` });
    socket!.emitMessage({ type: "line", linkId: LINK_ID, direction: "rx", line: "get rotational_slip 1" });
  });
  socket!.sent.length = 0;
  return { el, socket: socket! };
}

function sent(socket: FakeSocket): Array<{ verb: string; fields?: number[] }> {
  return socket.sent.map((raw) => JSON.parse(raw) as { verb: string; fields?: number[] });
}

function key(type: "keydown" | "keyup", code: string, target: EventTarget = window, repeat = false): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent(type, { code, repeat, bubbles: true }));
  });
}

describe("wheel mixing", () => {
  it("keyboardTarget: up drives, left/right turn in place, diagonals arc, nothing held is null", () => {
    expect(keyboardTarget(new Set())).toBeNull();
    expect(keyboardTarget(new Set(["ArrowUp"]))).toEqual([150, 150]);
    expect(keyboardTarget(new Set(["ArrowDown"]))).toEqual([-150, -150]);
    expect(keyboardTarget(new Set(["ArrowLeft"]))).toEqual([-150, 150]);
    expect(keyboardTarget(new Set(["KeyD"]))).toEqual([150, -150]);
    expect(keyboardTarget(new Set(["ArrowUp", "ArrowRight"]))).toEqual([300, 0]);
    expect(keyboardTarget(new Set(["ArrowUp", "ArrowDown"]))).toBeNull();
    // A separate turn wheel speed: forward and turn are each as asked.
    expect(keyboardTarget(new Set(["ArrowLeft"]), 400, 100)).toEqual([-100, 100]);
    expect(keyboardTarget(new Set(["ArrowUp", "ArrowRight"]), 400, 100)).toEqual([500, 300]);
    // An unknown turn speed drives no turn, but straight still drives.
    expect(keyboardTarget(new Set(["ArrowLeft"]), 400, null)).toBeNull();
    expect(keyboardTarget(new Set(["ArrowUp"]), 400, null)).toEqual([400, 400]);
  });

  it("gamepadTarget: dead zone, proportional speed, browser y-up-is-negative convention", () => {
    expect(gamepadTarget(0.05, -0.05)).toBeNull();
    expect(gamepadTarget(0, -1)).toEqual([150, 150]);
    expect(gamepadTarget(0, -0.5)).toEqual([75, 75]);
    expect(gamepadTarget(1, 0)).toEqual([150, -150]);
    expect(gamepadTarget(0.4, -1)).toEqual([210, 90]);
    expect(gamepadTarget(0.4, -1, 150, 100)).toEqual([190, 110]);
    expect(gamepadTarget(0.4, -1, 150, null)).toBeNull();
    expect(mixWheels(300, 0)).toEqual([300, 300]);
  });
});

describe("DriveTab keyboard", () => {
  it("ArrowUp sends WHEELS_V immediately, re-sends while held, and STOPs on release", () => {
    const { socket } = mountTab();
    key("keydown", "ArrowUp");
    expect(sent(socket)).toEqual([{ type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [150, 150, 400] }]);
    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(sent(socket).filter((m) => m.verb === "WHEELS_V")).toHaveLength(3);
    key("keydown", "ArrowUp", window, true); // auto-repeat: ignored
    expect(sent(socket).filter((m) => m.verb === "WHEELS_V")).toHaveLength(3);
    key("keyup", "ArrowUp");
    expect(sent(socket).at(-1)).toEqual({ type: "send-command", linkId: LINK_ID, verb: "STOP" });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(sent(socket).filter((m) => m.verb === "WHEELS_V")).toHaveLength(3);
  });

  it("adding ArrowRight to a held ArrowUp changes the target to an arc; space stops everything", () => {
    const { socket } = mountTab();
    key("keydown", "ArrowUp");
    key("keydown", "ArrowRight");
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(sent(socket).at(-1)).toEqual({ type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [250, 50, 400] });
    key("keydown", "Space");
    const tail = sent(socket).slice(-2);
    expect(tail[0]).toEqual({ type: "send-command", linkId: LINK_ID, verb: "STOP" });
    expect(tail[1]).toEqual({ type: "send-command", linkId: LINK_ID, verb: "STOP", fields: ["now"] });
  });

  it("ignores keys typed into a text field and sends nothing with no link open", () => {
    const { el, socket } = mountTab();
    const input = document.createElement("input");
    el.appendChild(input);
    key("keydown", "ArrowUp", input);
    expect(sent(socket)).toEqual([]);
    input.remove();

    act(() => {
      root!.unmount();
    });
    root = null;
    container?.remove();
    container = null;
    const closed = mountTab(closedLink());
    key("keydown", "ArrowUp");
    expect(sent(closed.socket)).toEqual([]);
  });

  it("shows which keys are held", () => {
    const { el } = mountTab();
    key("keydown", "ArrowUp");
    expect(el.querySelector('[data-testid="drive-tab-keyboard"]')?.textContent).toContain("Holding Up");
  });
});

describe("DriveTab gamepad", () => {
  function stubGamepad(axes: number[] | null): void {
    const pads =
      axes === null
        ? []
        : [{ id: "Test Pad (Vendor: 0000 Product: 0000)", index: 0, connected: true, axes, buttons: [], mapping: "standard", timestamp: 0 }];
    (navigator as unknown as { getGamepads: () => Gamepad[] }).getGamepads = () => pads as unknown as Gamepad[];
  }

  it("reports the pad, drives proportionally from the left stick, and STOPs when the stick centres", () => {
    stubGamepad([0, 0]);
    const { el, socket } = mountTab();
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(el.querySelector('[data-testid="drive-tab-gamepad"]')?.textContent).toContain("Test Pad");
    expect(sent(socket)).toEqual([]);

    stubGamepad([0.4, -1]);
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(sent(socket)[0]).toEqual({ type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [190, 110, 400] });
    expect(el.querySelector('[data-testid="drive-tab-gamepad"]')?.textContent).toContain("Wheels 190 / 110 mm/s");

    stubGamepad([0, 0]);
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(sent(socket).at(-1)).toEqual({ type: "send-command", linkId: LINK_ID, verb: "STOP" });
  });

  it("never sends more often than the resend cadence while the stick keeps moving; the latest position rides the next tick", () => {
    stubGamepad([0, 0]);
    const { socket } = mountTab();
    stubGamepad([0, -0.5]);
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(sent(socket)).toEqual([{ type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [75, 75, 400] }]);
    stubGamepad([0, -0.7]);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    stubGamepad([0, -1]);
    act(() => {
      vi.advanceTimersByTime(30);
    });
    // 140 ms in (90 ms after the first send): still only the first send.
    expect(sent(socket)).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(sent(socket)).toHaveLength(2);
    expect(sent(socket)[1]).toEqual({ type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [150, 150, 400] });
  });

  it("says none detected without a pad", () => {
    stubGamepad(null);
    const { el } = mountTab();
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(el.querySelector('[data-testid="drive-tab-gamepad"]')?.textContent).toContain("none detected");
  });
});

describe("DriveTab has no console of its own (sprint 022 ticket 007)", () => {
  it("renders no console or CommandStrip anywhere -- the log lives in ConsoleDock now, not this tab", () => {
    const { el } = mountTab();
    expect(el.querySelector('[aria-label="Console"]')).toBeNull();
    expect(el.querySelector('[aria-label="Command strip"]')).toBeNull();
    expect(el.querySelector('[data-testid="console-log"]')).toBeNull();
  });
});

describe("DriveTab waypoints (2026-10-17)", () => {
  const POSE_HEADER = ["seq", "now", "x", "y", "h"];

  function emitHeader(socket: FakeSocket, header: string[]): void {
    act(() => {
      socket.emitMessage({ type: "telemetry", linkId: LINK_ID, header });
    });
  }

  function emitPose(socket: FakeSocket, x: number, y: number, h: number): void {
    act(() => {
      socket.emitMessage({ type: "telemetry", linkId: LINK_ID, frame: { seq: "1", now: "1000", x: String(x), y: String(y), h: String(h) } });
    });
  }

  function click(el: Element): void {
    act(() => {
      (el as HTMLElement).click();
    });
  }

  function itemTexts(el: HTMLDivElement): string[] {
    return Array.from(el.querySelectorAll('[data-testid="waypoint-list"] code')).map((code) => code.textContent ?? "");
  }

  afterEach(() => {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  });

  it("Record is disabled until the header carries a pose, then records the latest pose as a numbered, selected waypoint on both the list and the trace", () => {
    const { el, socket } = mountTab();
    const record = el.querySelector<HTMLButtonElement>('[data-testid="waypoint-record"]')!;
    expect(record.disabled).toBe(true);
    expect(el.querySelector('[data-testid="waypoint-empty"]')).not.toBeNull();

    emitHeader(socket, POSE_HEADER);
    expect(record.disabled).toBe(false);
    click(record);
    expect(el.querySelector('[data-testid="waypoint-list"]')).toBeNull();

    emitPose(socket, 300, 400, 9000);
    click(record);
    expect(itemTexts(el)).toEqual(["[30.0, 40.0, 90],  // 1"]);
    expect(el.querySelector('[data-testid="waypoint-item-1"]')!.getAttribute("aria-selected")).toBe("true");
    const marker = el.querySelector('[data-testid="path-trace-waypoint-1"]')!;
    expect(marker.querySelector("circle")!.getAttribute("cx")).toBe("300");
    expect(marker.querySelector("circle")!.getAttribute("cy")).toBe("400");
    expect(marker.querySelector("text")!.textContent).toBe("1 (30.0, 40.0)");
    expect(marker.getAttribute("data-selected")).toBe("true");
    expect(socket.sent).toEqual([]);
  });

  it("the format toggle rewrites the list as go-to calls or drive legs, and Copy puts the whole block on the clipboard", () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { el, socket } = mountTab();
    emitHeader(socket, POSE_HEADER);
    const record = el.querySelector<HTMLButtonElement>('[data-testid="waypoint-record"]')!;
    emitPose(socket, 300, 400, 9000);
    click(record);
    emitPose(socket, 0, 400, 18000);
    click(record);

    click(el.querySelector('[data-testid="waypoint-format-goto"]')!);
    expect(itemTexts(el)).toEqual(["diffDrive.goToWorld(30.0, 40.0)  // 1", "diffDrive.goToWorld(0.0, 40.0)  // 2"]);

    click(el.querySelector('[data-testid="waypoint-format-drive"]')!);
    expect(itemTexts(el)).toEqual([
      "diffDrive.move(0, 53)  // 1: turn to face\ndiffDrive.move(50.0, 0)  // 1",
      "diffDrive.move(0, 127)  // 2: turn to face\ndiffDrive.move(30.0, 0)  // 2",
    ]);

    const copy = el.querySelector<HTMLButtonElement>('[data-testid="waypoint-copy"]')!;
    click(copy);
    expect(writeText).toHaveBeenCalledWith(
      [
        "diffDrive.move(0, 53)  // 1: turn to face",
        "diffDrive.move(50.0, 0)  // 1",
        "diffDrive.move(0, 127)  // 2: turn to face",
        "diffDrive.move(30.0, 0)  // 2",
      ].join("\n"),
    );
    expect(copy.textContent).toBe("Copied");

    click(el.querySelector('[data-testid="waypoint-format-positions"]')!);
    click(copy);
    expect(writeText).toHaveBeenLastCalledWith(
      ["// [x cm, y cm, heading deg]", "let waypoints = [", "    [30.0, 40.0, 90],  // 1", "    [0.0, 40.0, 180],  // 2", "]"].join("\n"),
    );
  });

  it("selecting on the trace highlights the list row; Delete removes the selection, the × button removes a row, and numbers are never reused", () => {
    const { el, socket } = mountTab();
    emitHeader(socket, POSE_HEADER);
    const record = el.querySelector<HTMLButtonElement>('[data-testid="waypoint-record"]')!;
    emitPose(socket, 100, 0, 0);
    click(record);
    emitPose(socket, 200, 0, 0);
    click(record);
    emitPose(socket, 300, 0, 0);
    click(record);
    expect(el.querySelector('[data-testid="waypoint-item-3"]')!.getAttribute("aria-selected")).toBe("true");

    act(() => {
      el.querySelector('[data-testid="path-trace-waypoint-1"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(el.querySelector('[data-testid="waypoint-item-1"]')!.getAttribute("aria-selected")).toBe("true");
    expect(el.querySelector('[data-testid="waypoint-item-3"]')!.getAttribute("aria-selected")).toBe("false");

    const input = document.createElement("input");
    el.appendChild(input);
    key("keydown", "Delete", input);
    expect(el.querySelector('[data-testid="waypoint-item-1"]')).not.toBeNull();
    input.remove();

    key("keydown", "Delete");
    expect(el.querySelector('[data-testid="waypoint-item-1"]')).toBeNull();
    expect(el.querySelector('[data-testid="path-trace-waypoint-1"]')).toBeNull();
    expect(itemTexts(el)).toEqual(["[20.0, 0.0, 0],  // 2", "[30.0, 0.0, 0],  // 3"]);

    click(el.querySelector('[data-testid="waypoint-delete-2"]')!);
    expect(itemTexts(el)).toEqual(["[30.0, 0.0, 0],  // 3"]);

    click(record);
    expect(itemTexts(el)).toEqual(["[30.0, 0.0, 0],  // 3", "[30.0, 0.0, 0],  // 4"]);
    expect(socket.sent).toEqual([]);
  });
});

describe("drive speed", () => {
  it("keyboard and gamepad drive at the speed given, not the default", () => {
    expect(keyboardTarget(new Set(["ArrowUp"]), 400)).toEqual([400, 400]);
    expect(keyboardTarget(new Set(["ArrowLeft"]), 400)).toEqual([-400, 400]);
    expect(gamepadTarget(0, -1, 300)).toEqual([300, 300]);
  });
});
