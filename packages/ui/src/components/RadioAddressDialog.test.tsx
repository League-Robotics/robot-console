// @vitest-environment jsdom
/**
 * RadioAddressDialog.test.tsx — sprint 015 ticket 006's own suite:
 * submitting sends `set-radio-override` over the socket (never
 * `localStorage`), prefills from the `radio` prop when present, falls
 * back to the name-derived default otherwise, and validates the same
 * `0-83`/`0-255` integer range the host itself enforces.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { nameToRadioAddress } from "@robot-console/protocol";
import { RadioAddressDialog } from "./RadioAddressDialog";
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
  try {
    window.localStorage.clear();
  } catch {
    // jsdom always has localStorage; mirrors this suite's own
    // best-effort convention elsewhere in the codebase.
  }
});

function mountDialog(props: Partial<Parameters<typeof RadioAddressDialog>[0]> = {}): { el: HTMLDivElement; socket: FakeSocket } {
  let socket: FakeSocket | null = null;
  const el = mount(
    <WsProvider url="ws://test/" socketFactory={() => (socket = new FakeSocket())}>
      <RadioAddressDialog deviceId={1198504156} name="tigez" {...props} />
    </WsProvider>,
  );
  act(() => {
    socket!.emitOpen();
  });
  return { el, socket: socket! };
}

function type(el: HTMLDivElement, selector: string, value: string): void {
  const input = el.querySelector<HTMLInputElement>(selector)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function sent(socket: FakeSocket): unknown[] {
  return socket.sent.map((raw) => JSON.parse(raw)).filter((m) => m.type !== "radio-map-get");
}

function open(el: HTMLDivElement): void {
  act(() => {
    el.querySelector<HTMLButtonElement>('[data-testid="radio-address-trigger"]')!.click();
  });
}

describe("RadioAddressDialog", () => {
  it("prefills the name-derived default when no radio prop is given", () => {
    const { el } = mountDialog();
    open(el);
    const derived = nameToRadioAddress("tigez");
    expect(el.querySelector<HTMLInputElement>('[data-testid="radio-channel"]')!.value).toBe(String(derived.channel));
    expect(el.querySelector<HTMLInputElement>('[data-testid="radio-group"]')!.value).toBe(String(derived.group));
  });

  it("prefills from the radio prop (the snapshot's resolved address) when present, ahead of the name-derived default", () => {
    const { el } = mountDialog({ radio: { channel: 41, group: 3, source: "override" } });
    open(el);
    expect(el.querySelector<HTMLInputElement>('[data-testid="radio-channel"]')!.value).toBe("41");
    expect(el.querySelector<HTMLInputElement>('[data-testid="radio-group"]')!.value).toBe("3");
  });

  it("keeps typed input when a snapshot re-broadcasts an equal radio object", () => {
    let socket: FakeSocket | null = null;
    const factory = () => (socket = new FakeSocket());
    const render = (radio: { channel: number; group: number; source: "derived" }) => (
      <WsProvider url="ws://test/" socketFactory={factory}>
        <RadioAddressDialog deviceId={1198504156} name="tigez" radio={radio} />
      </WsProvider>
    );
    const el = mount(render({ channel: 12, group: 3, source: "derived" }));
    act(() => {
      socket!.emitOpen();
    });
    open(el);
    type(el, '[data-testid="radio-channel"]', "76");
    act(() => {
      root!.render(render({ channel: 12, group: 3, source: "derived" }));
    });
    expect(el.querySelector<HTMLInputElement>('[data-testid="radio-channel"]')!.value).toBe("76");
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-testid="radio-save"]')!.click();
    });
    expect(sent(socket!)).toEqual([{ type: "radio-save", deviceId: 1198504156, channel: 76, group: 3 }]);
  });

  it("submitting sends radio-save with the numeric deviceId, not localStorage", () => {
    const { el, socket } = mountDialog();
    open(el);
    type(el, '[data-testid="radio-channel"]', "55");
    type(el, '[data-testid="radio-group"]', "114");
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-testid="radio-save"]')!.click();
    });

    expect(sent(socket)).toEqual([{ type: "radio-save", deviceId: 1198504156, channel: 55, group: 114 }]);
    expect(window.localStorage.length).toBe(0);
  });

  it("validates the channel range client-side before sending anything", () => {
    const { el, socket } = mountDialog();
    open(el);
    type(el, '[data-testid="radio-channel"]', "99");
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-testid="radio-save"]')!.click();
    });
    expect(el.querySelector('[data-testid="radio-error"]')?.textContent).toContain("0 to 83");
    expect(sent(socket)).toEqual([]);
  });

  it("validates the group range client-side before sending anything", () => {
    const { el, socket } = mountDialog();
    open(el);
    type(el, '[data-testid="radio-group"]', "999");
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-testid="radio-save"]')!.click();
    });
    expect(el.querySelector('[data-testid="radio-error"]')?.textContent).toContain("0 to 255");
    expect(sent(socket)).toEqual([]);
  });

  it("offers Revert to derived only while the address is an override, and it sends a clear", () => {
    const derived = mountDialog({ radio: { channel: 41, group: 3, source: "derived" } });
    open(derived.el);
    expect(derived.el.querySelector('[data-testid="radio-revert"]')).toBeNull();
    act(() => {
      root!.unmount();
    });
    root = null;
    container!.remove();
    container = null;

    const { el, socket } = mountDialog({ radio: { channel: 41, group: 3, source: "override" } });
    open(el);
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-testid="radio-revert"]')!.click();
    });
    expect(sent(socket)).toEqual([{ type: "set-radio-override", deviceId: 1198504156, clear: true }]);
    expect(el.querySelector('[data-testid="radio-reverted"]')).not.toBeNull();
  });

  describe("free channel and honest save", () => {
    const ID = 1198504156;
    let seq = 100;

    function emit(socket: FakeSocket, message: Record<string, unknown>): void {
      act(() => {
        socket.emitMessage({ seq: ++seq, ...message });
      });
    }

    function saveState(socket: FakeSocket, result: Record<string, unknown>): void {
      emit(socket, { type: "radio-save-state", deviceId: ID, state: "result", result });
    }

    function click(el: HTMLElement, testId: string): void {
      act(() => {
        el.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
      });
    }

    function text(el: HTMLElement, testId: string): string | undefined {
      return el.querySelector(`[data-testid="${testId}"]`)?.textContent ?? undefined;
    }

    it("puts Channel and Group in one row", () => {
      const { el } = mountDialog();
      open(el);
      const row = el.querySelector('[data-testid="radio-address-row"]')!;
      expect(row.contains(el.querySelector('[data-testid="radio-channel"]'))).toBe(true);
      expect(row.contains(el.querySelector('[data-testid="radio-group"]'))).toBe(true);
    });

    it("Select a free channel fills both fields and saves nothing", () => {
      const { el, socket } = mountDialog();
      open(el);
      click(el, "radio-free");
      expect(sent(socket)).toEqual([{ type: "radio-free-channels", deviceId: ID }]);
      emit(socket, {
        type: "radio-free",
        deviceId: ID,
        available: true,
        group: 77,
        channels: [{ channel: 61, score: 0, reports: 3, newest: 1, occupant: null }],
      });
      expect(el.querySelector<HTMLInputElement>('[data-testid="radio-channel"]')!.value).toBe("61");
      expect(el.querySelector<HTMLInputElement>('[data-testid="radio-group"]')!.value).toBe("77");
      expect(sent(socket).map((m: any) => m.type)).toEqual(["radio-free-channels"]);
    });

    it("says so when the registry has no channel map", () => {
      const { el, socket } = mountDialog();
      open(el);
      click(el, "radio-free");
      emit(socket, { type: "radio-free", deviceId: ID, available: false, group: null, channels: [] });
      expect(text(el, "radio-free-note")).toContain("no channel map");
      expect(el.querySelector<HTMLInputElement>('[data-testid="radio-channel"]')!.value).toBe(
        String(nameToRadioAddress("tigez").channel),
      );
    });

    it("disables the button when the radio map says there is no channel map", () => {
      const { el, socket } = mountDialog();
      emit(socket, { type: "radio-map", available: false, networkMac: null, scores: [], robots: [] });
      open(el);
      expect(el.querySelector<HTMLButtonElement>('[data-testid="radio-free"]')!.disabled).toBe(true);
      expect(text(el, "radio-free-unavailable")).toContain("no channel map");
    });

    it("shows save progress, then a done result with no console-only label", () => {
      const { el, socket } = mountDialog();
      open(el);
      click(el, "radio-save");
      emit(socket, { type: "radio-save-state", deviceId: ID, state: "running", step: "writing" });
      expect(text(el, "radio-progress")).toContain("Writing");
      saveState(socket, { outcome: "done", channel: 61, group: 77, displaces: "wolf", warning: "the robot kept an old group" });
      expect(el.querySelector('[data-testid="radio-progress"]')).toBeNull();
      expect(text(el, "radio-result-done")).toContain("now uses channel 61, group 77");
      expect(text(el, "radio-result-done")).toContain("wolf was moved");
      expect(text(el, "radio-result-warning")).toContain("old group");
      expect(el.querySelector('[data-testid="radio-console-only-label"]')).toBeNull();
    });

    it("labels a console-only save and does not send a second override", () => {
      const { el, socket } = mountDialog();
      open(el);
      click(el, "radio-save");
      saveState(socket, { outcome: "console-only", reason: "not-writable", channel: 12, group: 3, message: "x" });
      expect(text(el, "radio-console-only-label")).toBe("console only: the robot itself is unchanged");
      expect(text(el, "radio-result-console-only")).toContain("not connected over USB");
      expect(sent(socket).map((m: any) => m.type)).toEqual(["radio-save"]);
    });

    it("names the holder on a refusal and one click uses the next free channel", () => {
      const { el, socket } = mountDialog();
      open(el);
      click(el, "radio-save");
      saveState(socket, { outcome: "refused", code: "held", channel: 40, holder: "wolf", nextFree: 52, message: "m" });
      expect(text(el, "radio-result-refused")).toContain("held by wolf");
      click(el, "radio-use-next-free");
      expect(el.querySelector<HTMLInputElement>('[data-testid="radio-channel"]')!.value).toBe("52");
      expect(el.querySelector('[data-testid="radio-result-refused"]')).toBeNull();
      click(el, "radio-save");
      expect(sent(socket).at(-1)).toMatchObject({ type: "radio-save", channel: 52 });
    });

    it("asks before displacing a robot and resends with confirmDisplace", () => {
      const { el, socket } = mountDialog();
      open(el);
      type(el, '[data-testid="radio-channel"]', "40");
      click(el, "radio-save");
      saveState(socket, { outcome: "needs-confirm", channel: 40, displaces: "wolf" });
      expect(text(el, "radio-result-needs-confirm")).toContain("wolf");
      click(el, "radio-confirm-displace");
      expect(sent(socket).at(-1)).toMatchObject({ type: "radio-save", channel: 40, confirmDisplace: true });
    });

    it("says a failed write did not take", () => {
      const { el, socket } = mountDialog();
      open(el);
      click(el, "radio-save");
      saveState(socket, { outcome: "failed", stage: "write", code: null, message: "timed out" });
      expect(text(el, "radio-result-failed")).toContain("did not take");
      expect(text(el, "radio-result-failed")).toContain("released");
    });

    it("keeps the result when the snapshot's radio address changes after a save", () => {
      const { el, socket } = mountDialog({ radio: { channel: 12, group: 3, source: "derived" } });
      open(el);
      click(el, "radio-save");
      saveState(socket, { outcome: "done", channel: 61, group: 3, displaces: null, warning: null });
      expect(el.querySelector('[data-testid="radio-result-done"]')).not.toBeNull();
    });

    function mismatch(socket: FakeSocket, extra: Record<string, unknown> = {}): void {
      emit(socket, {
        type: "radio-mismatch",
        deviceId: ID,
        name: "tigez",
        expected: 61,
        group: 5,
        actual: 12,
        reason: "channel-differs",
        inUse: null,
        programOverride: false,
        ...extra,
      });
    }

    it("offers to write a mismatched address again, and marks the closed dialog's button", () => {
      const { el, socket } = mountDialog();
      mismatch(socket);
      expect(el.querySelector('[data-testid="radio-mismatch-badge"]')).not.toBeNull();
      open(el);
      expect(text(el, "radio-mismatch")).toContain("channel 12");
      click(el, "radio-write-again");
      expect(sent(socket).at(-1)).toEqual({ type: "radio-save", deviceId: ID, channel: 61, group: 5 });
    });

    it("does not offer a rewrite when the program sets its own channel", () => {
      const { el, socket } = mountDialog();
      mismatch(socket, { programOverride: true });
      open(el);
      expect(text(el, "radio-mismatch")).toContain("program sets its own");
      expect(el.querySelector('[data-testid="radio-write-again"]')).toBeNull();
    });

    it("says old firmware needs newer firmware", () => {
      const { el, socket } = mountDialog();
      mismatch(socket, { reason: "old-firmware", actual: null });
      open(el);
      expect(text(el, "radio-mismatch")).toContain("newer firmware");
      expect(el.querySelector('[data-testid="radio-write-again"]')).toBeNull();
    });

    it("clears the mismatch once a save is done", () => {
      const { el, socket } = mountDialog();
      mismatch(socket);
      saveState(socket, { outcome: "done", channel: 61, group: 5, displaces: null, warning: null });
      expect(el.querySelector('[data-testid="radio-mismatch-badge"]')).toBeNull();
    });

    it("warns when this robot's channel loses 10% or more", () => {
      const { el, socket } = mountDialog();
      emit(socket, {
        type: "radio-map",
        available: true,
        networkMac: null,
        scores: [],
        robots: [
          { name: "tigez", channel: 40, kind: "reserved", conflict: false, mismatch: false, lossPct: 14 },
          { name: "wolf", channel: 50, kind: "reserved", conflict: false, mismatch: false, lossPct: 40 },
        ],
      });
      open(el);
      expect(text(el, "radio-loss-warning")).toContain("Channel 40 loses 14%");
    });

    it("shows no loss warning under 10%", () => {
      const { el, socket } = mountDialog();
      emit(socket, {
        type: "radio-map",
        available: true,
        networkMac: null,
        scores: [],
        robots: [{ name: "tigez", channel: 40, kind: "reserved", conflict: false, mismatch: false, lossPct: 4 }],
      });
      open(el);
      expect(el.querySelector('[data-testid="radio-loss-warning"]')).toBeNull();
    });
  });
});
