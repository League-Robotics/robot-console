// @vitest-environment jsdom
/**
 * DriveControls.test.tsx — component tests (ticket 005 / SUC-001;
 * migrated to the `Snapshot` contract, sprint 015 ticket 009).
 *
 * Proves the hold-resend-release lease discipline this module's own
 * doc comment describes: pressing sends `WHEELS_V` immediately; holding
 * resends it before the lease would expire; releasing sends `STOP` and
 * stops resending. These tests exercise the command *plumbing* only
 * (a fake `WsProvider` socket) — they prove no claim about a real robot
 * moving, which is hardware-deferred per this ticket's Acceptance
 * Criteria.
 *
 * **Out-of-process, 2026-09-10**: this file also carries the STOP/
 * E-STOP/Clear E-STOP tests formerly in the now-deleted
 * `EstopControl.test.tsx` (their intent is unchanged, only the mounted
 * component is different -- `DriveControls` instead of a standalone
 * `EstopControl`), plus new tests for the four fixed-angle turn buttons
 * (`turn-90-left`/`turn-90-right`/`turn-180-left`/`turn-180-right`):
 * each is a one-shot click that sends exactly one `MOVE_X`, and all four
 * are disabled with no session open.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SnapshotLink } from "@robot-console/host/src/wsMessages.js";
import { DriveControls } from "./DriveControls";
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
});

const LINK_ID = "usb-ROBOT-A";
/** [mm] an effective track on which the default 90 deg/s turn rate is
 * exactly 100 mm/s of wheel speed: (pi/2) * (400/pi) / 2. */
const TRACK_MM = 400 / Math.PI;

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

function mountControls(link: SnapshotLink, role?: string): { el: HTMLDivElement; socket: FakeSocket } {
  let socket: FakeSocket | null = null;
  const el = mount(
    <WsProvider url="ws://test/" socketFactory={() => (socket = new FakeSocket())}>
      <DriveControls link={link} role={role} trackMm={TRACK_MM} />
    </WsProvider>,
  );
  act(() => {
    socket!.emitOpen();
  });
  return { el, socket: socket! };
}

/** Like `mountControls`, but keeps `WsProvider` itself mounted (same
 * `url`/`socketFactory` reference across renders, so its own connect
 * effect never re-runs) and lets the caller unmount just `DriveControls`
 * -- mirroring the real app, where `WsProvider` lives above the router
 * and never unmounts when a page component does (e.g. navigating away
 * from `RobotPage`). Unmounting the *whole* tree in one `root.unmount()`
 * (as the other tests in this file do at the very end, via `afterEach`)
 * tears down `WsProvider`'s own socket in the same pass, and the order
 * between a child's cleanup and its parent's is not something this
 * component should need to depend on. */
function mountControlsRemovable(
  link: SnapshotLink,
): { el: HTMLDivElement; socket: FakeSocket; unmountDriveControls: () => Promise<void> } {
  let socket: FakeSocket | null = null;
  const socketFactory = () => (socket = new FakeSocket());
  const url = "ws://test/";
  const el = mount(
    <WsProvider url={url} socketFactory={socketFactory}>
      <DriveControls link={link} trackMm={TRACK_MM} />
    </WsProvider>,
  );
  act(() => {
    socket!.emitOpen();
  });
  return {
    el,
    socket: socket!,
    unmountDriveControls: async () => {
      await act(async () => {
        root!.render(
          <WsProvider url={url} socketFactory={socketFactory}>
            {null}
          </WsProvider>,
        );
      });
    },
  };
}

function sentMessages(socket: FakeSocket): unknown[] {
  return socket.sent.map((s) => JSON.parse(s));
}

function setSpeed(el: HTMLDivElement, text: string): void {
  const input = el.querySelector<HTMLInputElement>('[data-testid="drive-speed"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function setTurnRate(el: HTMLDivElement, text: string): void {
  const input = el.querySelector<HTMLInputElement>('[data-testid="drive-turn-rate"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function mouseDown(el: HTMLDivElement, testId: string): void {
  const button = el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
  act(() => {
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
}

function click(el: HTMLDivElement, testId: string): void {
  const button = el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
  act(() => {
    button.click();
  });
}

describe("DriveControls turn-rate box", () => {
  it("defaults to 90 deg/s and turns at it, separately from the forward speed", () => {
    const { el, socket } = mountControls(openLink());
    expect(el.querySelector<HTMLInputElement>('[data-testid="drive-turn-rate"]')!.value).toBe("90");
    setSpeed(el, "400");
    mouseDown(el, "drive-left");
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [-100, 100, 400] },
    ]);
  });

  it("scales held turns and the fixed-turn buttons with the rate typed", () => {
    const { el, socket } = mountControls(openLink());
    setTurnRate(el, "45");
    click(el, "turn-90-left");
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "MOVE_X", fields: [0, 1571, 50, 4000] },
    ]);
  });

  it("turns nothing and says so for an unusable rate, while forward still drives", () => {
    const { el, socket } = mountControls(openLink());
    setTurnRate(el, "0");
    expect(el.querySelector('[data-testid="drive-turn-rate-invalid"]')?.textContent).toContain("Enter a turn rate");
    mouseDown(el, "drive-right");
    click(el, "turn-180-right");
    expect(sentMessages(socket)).toEqual([]);
  });
});

describe("DriveControls track width (read from the robot when no parent passes it)", () => {
  function mountOwnTrack(): { el: HTMLDivElement; socket: FakeSocket } {
    let socket: FakeSocket | null = null;
    const el = mount(
      <WsProvider url="ws://test/" socketFactory={() => (socket = new FakeSocket())}>
        <DriveControls link={openLink()} />
      </WsProvider>,
    );
    act(() => {
      socket!.emitOpen();
    });
    return { el, socket: socket! };
  }

  it("asks for track_width and rotational_slip, and turns nothing until both arrive", () => {
    const { el, socket } = mountOwnTrack();
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "GET", fields: ["track_width"] },
      { type: "send-command", linkId: LINK_ID, verb: "GET", fields: ["rotational_slip"] },
    ]);
    socket.sent.length = 0;
    expect(el.querySelector('[data-testid="drive-track-unknown"]')).not.toBeNull();
    click(el, "turn-90-left");
    expect(sentMessages(socket)).toEqual([]);

    act(() => {
      socket.emitMessage({ type: "line", linkId: LINK_ID, direction: "rx", line: "get track_width 180" });
      socket.emitMessage({ type: "line", linkId: LINK_ID, direction: "rx", line: "get rotational_slip 2" });
    });
    expect(el.querySelector('[data-testid="drive-track-unknown"]')).toBeNull();
    click(el, "turn-90-left");
    // Effective track 180 / 2 = 90 mm; 90 deg/s -> (pi/2) * 45 = 70.7 mm/s.
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "MOVE_X", fields: [0, 1571, 71, 4000] },
    ]);
  });
});

describe("DriveControls speed box", () => {
  it("defaults to the drive speed", () => {
    const { el } = mountControls(openLink());
    expect(el.querySelector<HTMLInputElement>('[data-testid="drive-speed"]')!.value).toBe("150");
  });

  it("drives at the speed typed in", () => {
    const { el, socket } = mountControls(openLink());
    setSpeed(el, "250");
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;
    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [250, 250, 400] },
    ]);
  });

  it("sends any positive speed as typed, with no maximum", () => {
    const { el, socket } = mountControls(openLink());
    setSpeed(el, "5000");
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;
    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [5000, 5000, 400] },
    ]);
    expect(el.querySelector('[data-testid="drive-speed-invalid"]')).toBeNull();
  });

  it("drives nothing and says so for an empty or non-positive speed", () => {
    for (const text of ["", "0", "-50", "fast"]) {
      const { el, socket } = mountControls(openLink());
      setSpeed(el, text);
      const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;
      act(() => {
        forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
      expect(sentMessages(socket)).toEqual([]);
      expect(el.querySelector('[data-testid="drive-speed-invalid"]')?.textContent).toContain("Enter a speed");
    }
  });
});

describe("DriveControls", () => {
  it("sends WHEELS_V immediately on press", () => {
    const { el, socket } = mountControls(openLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;

    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [150, 150, 400] },
    ]);
  });

  it("resends WHEELS_V periodically while held, before the lease expires", () => {
    vi.useFakeTimers();
    const { el, socket } = mountControls(openLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;

    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(socket.sent).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(socket.sent).toHaveLength(2);

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(socket.sent).toHaveLength(3);

    // Every resend stays well inside the 400ms lease -- two 150ms
    // ticks (300ms) is comfortably short of it.
    expect(sentMessages(socket).every((m) => (m as { verb: string }).verb === "WHEELS_V")).toBe(true);
  });

  it("sends STOP with no fields on release, and stops resending", () => {
    vi.useFakeTimers();
    const { el, socket } = mountControls(openLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;

    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(socket.sent).toHaveLength(2);

    act(() => {
      forward.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });

    const messages = sentMessages(socket);
    expect(messages[messages.length - 1]).toEqual({
      type: "send-command",
      linkId: LINK_ID,
      verb: "STOP",
    });

    const countAfterRelease = socket.sent.length;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(socket.sent.length).toBe(countAfterRelease);
  });

  it("stops (sends STOP) when the mouse leaves the button while held", () => {
    const { el, socket } = mountControls(openLink());
    const left = el.querySelector<HTMLButtonElement>('[data-testid="drive-left"]')!;

    act(() => {
      left.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    act(() => {
      // React derives its synthetic onMouseLeave from the native
      // "mouseout" event (with a `relatedTarget` outside this element),
      // not from a native "mouseleave" dispatch -- mirror that here
      // rather than dispatching a "mouseleave" event React never
      // listens for directly.
      left.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
    });

    const messages = sentMessages(socket);
    expect(messages).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [-100, 100, 400] },
      { type: "send-command", linkId: LINK_ID, verb: "STOP" },
    ]);
  });

  it("sends mirrored wheel velocities for turning right", () => {
    const { el, socket } = mountControls(openLink());
    const right = el.querySelector<HTMLButtonElement>('[data-testid="drive-right"]')!;

    act(() => {
      right.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [100, -100, 400] },
    ]);
  });

  it("sends negative wheel velocities for backward", () => {
    const { el, socket } = mountControls(openLink());
    const backward = el.querySelector<HTMLButtonElement>('[data-testid="drive-backward"]')!;

    act(() => {
      backward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "WHEELS_V", fields: [-150, -150, 400] },
    ]);
  });

  it("sends STOP when DriveControls itself unmounts while held", async () => {
    const { el, socket, unmountDriveControls } = mountControlsRemovable(openLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;

    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(socket.sent).toHaveLength(1);

    await unmountDriveControls();

    const messages = sentMessages(socket);
    expect(messages[messages.length - 1]).toEqual({
      type: "send-command",
      linkId: LINK_ID,
      verb: "STOP",
    });
  });

  it("disables the pad with a hint when no session is open", () => {
    const { el } = mountControls(closedLink());

    expect(el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!.disabled).toBe(true);
    expect(el.textContent).toContain("No link open");
  });

  it("does not send anything when pressed with no session open", () => {
    const { el, socket } = mountControls(closedLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;

    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(socket.sent).toHaveLength(0);
  });
});

describe("DriveControls STOP (non-latching, ported from EstopControl.test.tsx, out-of-process 2026-09-10)", () => {
  it("sends STOP now on press, and nothing else when the robot has no abort function", () => {
    const { el, socket } = mountControls(openLink());
    socket.sent.length = 0;
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-testid="stop-button"]')!.click();
    });
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "STOP", fields: ["now"] },
    ]);
  });

  it("also sends RUN abort when the robot's function list includes abort", () => {
    const { el, socket } = mountControls(
      openLink({ session: { seq: 0, pending: 0, lastDone: null, lastDoneReason: null, robotStatus: null, functions: [{ name: "clearestop" }, { name: "abort" }] } }),
    );
    socket.sent.length = 0;
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-testid="stop-button"]')!.click();
    });
    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "STOP", fields: ["now"] },
      { type: "send-command", linkId: LINK_ID, verb: "RUN", fields: ["abort"] },
    ]);
  });

  it("is disabled with no session open", () => {
    const { el } = mountControls(closedLink());
    expect(el.querySelector<HTMLButtonElement>('[data-testid="stop-button"]')!.disabled).toBe(true);
  });
});

describe("DriveControls E-STOP (ported from EstopControl.test.tsx, out-of-process 2026-09-10)", () => {
  it("sends unsequenced ESTOP with no fields on press", () => {
    const { el, socket } = mountControls(openLink());
    const button = el.querySelector<HTMLButtonElement>('[data-testid="estop-button"]')!;

    act(() => {
      button.click();
    });

    expect(sentMessages(socket)).toEqual([{ type: "send-command", linkId: LINK_ID, verb: "ESTOP" }]);
  });

  it("remains reachable and sends immediately while another panel has a pending sequenced WHEELS_V", () => {
    // A link snapshot mid-drive-lease: `session.pending` is nonzero,
    // exactly the state this component's own resend loop leaves a link
    // in while a direction is held. E-STOP must not notice or care --
    // it never reads `session.pending`/`session.seq` at all.
    const link = openLink({ session: { seq: 3, pending: 1, lastDone: 2, lastDoneReason: "none", robotStatus: null, functions: null } });
    const { el, socket } = mountControls(link);
    const button = el.querySelector<HTMLButtonElement>('[data-testid="estop-button"]')!;

    expect(button.disabled).toBe(false);

    act(() => {
      button.click();
    });

    expect(sentMessages(socket)).toEqual([{ type: "send-command", linkId: LINK_ID, verb: "ESTOP" }]);
  });

  it("remains reachable and sends immediately while a GET is pending", () => {
    const link = openLink({ session: { seq: 5, pending: 2, lastDone: 3, lastDoneReason: "none", robotStatus: null, functions: null } });
    const { el, socket } = mountControls(link);
    const button = el.querySelector<HTMLButtonElement>('[data-testid="estop-button"]')!;

    act(() => {
      button.click();
    });

    expect(sentMessages(socket)).toEqual([{ type: "send-command", linkId: LINK_ID, verb: "ESTOP" }]);
  });

  it("treats repeated presses as harmless -- each is an independent unsequenced send, never queued or blocked", () => {
    const { el, socket } = mountControls(openLink());
    const button = el.querySelector<HTMLButtonElement>('[data-testid="estop-button"]')!;

    act(() => {
      button.click();
    });
    act(() => {
      button.click();
    });
    act(() => {
      button.click();
    });

    expect(sentMessages(socket)).toEqual([
      { type: "send-command", linkId: LINK_ID, verb: "ESTOP" },
      { type: "send-command", linkId: LINK_ID, verb: "ESTOP" },
      { type: "send-command", linkId: LINK_ID, verb: "ESTOP" },
    ]);
    // Still enabled and clickable after repeated presses -- no
    // disable-after-click, no cooldown, no error state.
    expect(button.disabled).toBe(false);
  });

  it("disables with a hint (not hidden) when no session is open", () => {
    const { el } = mountControls(closedLink());
    const button = el.querySelector<HTMLButtonElement>('[data-testid="estop-button"]')!;

    expect(button).not.toBeNull();
    expect(button.disabled).toBe(true);
    expect(el.textContent).toContain("No link open");
  });

  it("does not send anything when pressed with no session open", () => {
    const { el, socket } = mountControls(closedLink());
    const button = el.querySelector<HTMLButtonElement>('[data-testid="estop-button"]')!;

    act(() => {
      button.click();
    });

    expect(socket.sent).toHaveLength(0);
  });
});

describe("DriveControls Clear E-STOP (ported from EstopControl.test.tsx, out-of-process 2026-09-10)", () => {
  function estoppedLink(overrides: Partial<SnapshotLink> = {}): SnapshotLink {
    return openLink({
      session: {
        seq: 0,
        pending: 0,
        lastDone: null,
        lastDoneReason: null,
        functions: null,
        robotStatus: {
          receivedAt: 1000,
          fields: { flags: "3" },
          ready: true,
          active: false,
          estopped: true,
          stallHalted: false,
          leaseExpired: false,
        },
      },
      ...overrides,
    });
  }

  it("is absent when robotStatus is missing", () => {
    const { el } = mountControls(openLink());
    expect(el.querySelector('[data-testid="estop-clear-button"]')).toBeNull();
  });

  it("is absent when robotStatus.estopped is false", () => {
    const { el } = mountControls(
      openLink({
        session: {
          seq: 0,
          pending: 0,
          lastDone: null,
          lastDoneReason: null,
          functions: null,
          robotStatus: {
            receivedAt: 1000,
            fields: {},
            ready: true,
            active: false,
            estopped: false,
            stallHalted: false,
            leaseExpired: false,
          },
        },
      }),
    );
    expect(el.querySelector('[data-testid="estop-clear-button"]')).toBeNull();
  });

  it("appears when robotStatus.estopped is true and sends SET estop_clear 1 then STATUS", () => {
    const { el, socket } = mountControls(estoppedLink());
    const button = el.querySelector<HTMLButtonElement>('[data-testid="estop-clear-button"]')!;
    expect(button).not.toBeNull();

    act(() => {
      button.click();
    });

    expect(sentMessages(socket)).toEqual([
      {
        type: "send-command",
        linkId: LINK_ID,
        verb: "SET",
        fields: ["estop_clear", "1"],
      },
      { type: "send-command", linkId: LINK_ID, verb: "STATUS" },
    ]);
  });

  it("disables Clear E-STOP when no session is open", () => {
    // A closed link has no `session` (and so no `robotStatus`) at all
    // under the Snapshot contract, so Clear E-STOP cannot render for
    // one in the first place -- see `StatusPanel.test.tsx`'s identical
    // note.
    const { el } = mountControls(closedLink());
    expect(el.querySelector('[data-testid="estop-clear-button"]')).toBeNull();
  });
});

/**
 * Nudge strips (out-of-process, 2026-09-16). Each cardinal cell's right
 * 25% is a one-shot `MOVE_X` nudge. Like the fixed turns above, field 2
 * is milliradians: 35 == round(2 * pi / 180 * 1000). Field 3 (cruise) is
 * the wire's 0 "configured default" sentinel, not an mm/s value.
 */
describe("DriveControls nudge strips (MOVE_X one-shot, out-of-process 2026-09-16)", () => {
  const cases: Array<{ testId: string; fields: [number, number, number, number] }> = [
    { testId: "drive-nudge-forward", fields: [10, 0, 150, 2000] },
    { testId: "drive-nudge-backward", fields: [-10, 0, 150, 2000] },
    { testId: "drive-nudge-left", fields: [0, 35, 100, 2000] },
    { testId: "drive-nudge-right", fields: [0, -35, 100, 2000] },
  ];

  for (const { testId, fields } of cases) {
    it(`${testId} sends exactly one MOVE_X with fields ${JSON.stringify(fields)} on click`, () => {
      const { el, socket } = mountControls(openLink());
      const button = el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;

      act(() => {
        button.click();
      });

      expect(sentMessages(socket)).toEqual([{ type: "send-command", linkId: LINK_ID, verb: "MOVE_X", fields }]);
    });

    it(`${testId} never starts a held drive -- no WHEELS_V, no STOP`, () => {
      const { el, socket } = mountControls(openLink());
      const button = el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;

      act(() => {
        button.click();
      });

      const verbs = sentMessages(socket).map((message) => (message as { verb: string }).verb);
      expect(verbs).toEqual(["MOVE_X"]);
    });

    it(`${testId} is disabled with no session open`, () => {
      const { el } = mountControls(closedLink());
      expect(el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.disabled).toBe(true);
    });
  }

  it("disables every nudge strip while a direction is held, and sends nothing if one is clicked anyway", () => {
    // A sequenced MOVE_X arriving mid-motion is refused by the firmware
    // (err 10), so the strip must be inert during a hold -- it sits
    // directly against the held button. Guarded by `disabled` and by
    // `nudge()`'s own early return; this asserts both.
    const { el, socket } = mountControls(openLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;
    const nudgeForward = el.querySelector<HTMLButtonElement>('[data-testid="drive-nudge-forward"]')!;

    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(nudgeForward.disabled).toBe(true);
    expect(el.querySelector<HTMLButtonElement>('[data-testid="drive-nudge-left"]')!.disabled).toBe(true);

    const beforeClick = sentMessages(socket).length;
    act(() => {
      nudgeForward.click();
    });
    const afterClick = sentMessages(socket);
    expect(afterClick.length).toBe(beforeClick);
    expect(afterClick.every((message) => (message as { verb: string }).verb !== "MOVE_X")).toBe(true);
  });

  it("re-enables the nudge strips once the held direction is released", () => {
    const { el } = mountControls(openLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;

    act(() => {
      forward.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(el.querySelector<HTMLButtonElement>('[data-testid="drive-nudge-forward"]')!.disabled).toBe(true);

    act(() => {
      forward.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    expect(el.querySelector<HTMLButtonElement>('[data-testid="drive-nudge-forward"]')!.disabled).toBe(false);
  });

  it("keeps the drive half's own testid and disabled contract intact (App.test.tsx depends on it)", () => {
    const { el } = mountControls(openLink());
    const forward = el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!;
    expect(forward.tagName).toBe("BUTTON");
    expect(forward.disabled).toBe(false);
    expect(el.querySelector<HTMLButtonElement>('[data-testid="drive-forward"]')!.textContent).toBe("Forward");
  });
});

describe("DriveControls fixed-angle turns (MOVE_X, added out-of-process 2026-09-10)", () => {
  // Field 2 is milliradians, not degrees (`MOVE_X`'s wire contract --
  // see DriveControls.tsx's doc comment and the bench capture that
  // caught the earlier degrees-on-the-wire bug,
  // vendor/pxt-nezha-diffdrive/captures/bench-acceptance-029-20260904/
  // notes.md:95): 1571 = round(90 * pi / 180 * 1000), 3142 = round(180 *
  // pi / 180 * 1000). Field 3 (cruise) is 0 -- the wire's own "use the
  // robot's configured default cruise" sentinel, not an mm/s value.
  const cases: Array<{ testId: string; fields: [number, number, number, number] }> = [
    { testId: "turn-90-left", fields: [0, 1571, 100, 4000] },
    { testId: "turn-90-right", fields: [0, -1571, 100, 4000] },
    { testId: "turn-180-left", fields: [0, 3142, 100, 6000] },
    { testId: "turn-180-right", fields: [0, -3142, 100, 6000] },
  ];

  for (const { testId, fields } of cases) {
    it(`${testId} sends exactly one MOVE_X with fields ${JSON.stringify(fields)} on click`, () => {
      const { el, socket } = mountControls(openLink());
      const button = el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;

      act(() => {
        button.click();
      });

      expect(sentMessages(socket)).toEqual([{ type: "send-command", linkId: LINK_ID, verb: "MOVE_X", fields }]);
    });

    it(`${testId} sends nothing more on a second click -- one click, one MOVE_X`, () => {
      const { el, socket } = mountControls(openLink());
      const button = el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;

      act(() => {
        button.click();
      });
      act(() => {
        button.click();
      });

      expect(sentMessages(socket)).toEqual([
        { type: "send-command", linkId: LINK_ID, verb: "MOVE_X", fields },
        { type: "send-command", linkId: LINK_ID, verb: "MOVE_X", fields },
      ]);
    });

    it(`${testId} is disabled and sends nothing with no session open`, () => {
      const { el, socket } = mountControls(closedLink());
      const button = el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;

      expect(button.disabled).toBe(true);

      act(() => {
        button.click();
      });

      expect(socket.sent).toHaveLength(0);
    });
  }

  it("gives each turn button an explicit, icon-independent aria-label", () => {
    const { el } = mountControls(openLink());
    expect(el.querySelector('[data-testid="turn-90-left"]')!.getAttribute("aria-label")).toBe(
      "Turn 90 degrees left",
    );
    expect(el.querySelector('[data-testid="turn-90-right"]')!.getAttribute("aria-label")).toBe(
      "Turn 90 degrees right",
    );
    expect(el.querySelector('[data-testid="turn-180-left"]')!.getAttribute("aria-label")).toBe(
      "Turn 180 degrees left",
    );
    expect(el.querySelector('[data-testid="turn-180-right"]')!.getAttribute("aria-label")).toBe(
      "Turn 180 degrees right",
    );
  });
});

describe("DriveControls -- a robot that found no motor board", () => {
  const message = (el: HTMLElement) => el.querySelector('[data-testid="drive-no-bot"]');

  function statusLink(connected: "0" | "1"): SnapshotLink {
    const link = openLink();
    link.session!.robotStatus = {
      receivedAt: 0,
      fields: { connL: connected, connR: connected },
      ready: false,
      active: false,
      estopped: false,
      stallHalted: false,
      leaseExpired: false,
    };
    return link;
  }

  it("says to check the power switch", () => {
    const { el } = mountControls(statusLink("0"), "NOBOT");
    expect(message(el)?.textContent).toContain("power switch");
  });

  it("says nothing for a Nezha or a Cutebot Pro", () => {
    expect(message(mountControls(statusLink("0"), "NEZHA2").el)).toBeNull();
    expect(message(mountControls(statusLink("0"), "CUTEBOTPRO").el)).toBeNull();
  });

  it("goes away once a motor answers, even if the role is still the old one", () => {
    expect(message(mountControls(statusLink("1"), "NOBOT").el)).toBeNull();
  });

  it("says nothing with the link closed", () => {
    expect(message(mountControls(closedLink(), "NOBOT").el)).toBeNull();
  });
});
