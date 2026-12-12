// @vitest-environment jsdom
/**
 * DiagnosticsPanel.test.tsx — component tests for the Diagnostics tab's
 * fact list (ticket 018-017): pins the "Library version" fact
 * (`device.version`, the pxt-nezha-diffdrive library version bundled
 * into whatever program is running) now that the front-page card's
 * identity line (`roleDisplay`) no longer shows it as "the" version --
 * this is where it moved to instead.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { SnapshotDevice, SnapshotLink } from "@robot-console/host/src/wsMessages.js";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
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
});

function link(overrides: Partial<SnapshotLink> = {}): SnapshotLink {
  return {
    id: "usb-A",
    transport: "usb",
    label: "USB · /dev/cu.usbmodemA",
    state: "connected",
    reason: null,
    since: 0,
    lastSeen: 0,
    nextRetryAt: null,
    capabilities: { open: false, close: true, flash: true, provisionWifi: true },
    ...overrides,
  };
}

function device(theLink: SnapshotLink, overrides: Partial<Omit<SnapshotDevice, "links">> = {}): SnapshotDevice {
  return {
    id: 1,
    name: "gopiv",
    kind: "robot",
    role: "NEZHA2",
    commonName: "robot",
    program: "calibration-0.20260913.1",
    version: "1.20260912.8",
    owned: true,
    radio: { channel: 1, group: 1, source: "derived" },
    lastSeen: 0,
    lastChecked: null,
    links: [theLink],
    ...overrides,
  };
}

function fact(el: HTMLDivElement, label: string): string | undefined {
  const th = Array.from(el.querySelectorAll('[data-testid="status-panel-robot"] th')).find((node) => node.textContent === label);
  return (th?.nextElementSibling as HTMLElement | null)?.textContent ?? undefined;
}

describe("DiagnosticsPanel facts", () => {
  it("shows the library version (device.version) under a 'Library version' label", () => {
    const theLink = link();
    const el = mount(<DiagnosticsPanel device={device(theLink, { version: "1.20260912.8" })} current={theLink} />);
    expect(fact(el, "Library version")).toBe("1.20260912.8");
  });

  it("shows an em-dash when the library version isn't known yet", () => {
    const theLink = link();
    const el = mount(<DiagnosticsPanel device={device(theLink, { version: null })} current={theLink} />);
    expect(fact(el, "Library version")).toBe("—");
  });

  it("no longer labels this fact plain 'Version' (018-017: renamed so it reads distinctly from the release version on the card)", () => {
    const theLink = link();
    const el = mount(<DiagnosticsPanel device={device(theLink)} current={theLink} />);
    const labels = Array.from(el.querySelectorAll('[data-testid="status-panel-robot"] th')).map((node) => node.textContent);
    expect(labels).not.toContain("Version");
    expect(labels).toContain("Library version");
  });
});

// ---------------------------------------------------------------------
// "Recent agent activity" -- sprint 019 ticket 006 (SUC-006/SUC-007)
// ---------------------------------------------------------------------

describe("DiagnosticsPanel: Recent agent activity", () => {
  it("renders the stable data-testid unconditionally, and the empty state (no stray list, no spinner) for a device no agent has ever touched", () => {
    const theLink = link();
    const el = mount(<DiagnosticsPanel device={device(theLink, { recentAgentActions: [] })} current={theLink} />);
    const section = el.querySelector('[data-testid="recent-agent-activity"]');
    expect(section).not.toBeNull();
    expect(el.querySelector('[data-testid="recent-agent-activity-empty"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="recent-agent-activity-list"]')).toBeNull();
    expect(el.querySelector('[role="status"], .spinner')).toBeNull();
  });

  it("renders the same empty state when recentAgentActions is absent entirely (a pre-ticket-006 snapshot literal)", () => {
    const theLink = link();
    const el = mount(<DiagnosticsPanel device={device(theLink)} current={theLink} />);
    expect(el.querySelector('[data-testid="recent-agent-activity"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="recent-agent-activity-empty"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="recent-agent-activity-list"]')).toBeNull();
  });

  it("renders kind/caller/summary/timestamp for each row, newest first as given, with no interactive element", () => {
    const theLink = link();
    const el = mount(
      <DiagnosticsPanel
        device={device(theLink, {
          recentAgentActions: [
            { kind: "flash", caller: "agent-smith", summary: "flash robot — failed: no USB device is currently enumerated", at: 2000 },
            { kind: "drive", caller: "agent-smith", summary: "WHEELS_V 40 40 — sent", at: 1000 },
          ],
        })}
        current={theLink}
      />,
    );
    const list = el.querySelector('[data-testid="recent-agent-activity-list"]');
    expect(list).not.toBeNull();
    expect(el.querySelector('[data-testid="recent-agent-activity-empty"]')).toBeNull();

    const rows = Array.from(el.querySelectorAll('[data-testid^="recent-agent-activity-row-"]'));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("flash");
    expect(rows[0]?.textContent).toContain("agent-smith");
    expect(rows[0]?.textContent).toContain("flash robot — failed: no USB device is currently enumerated");
    expect(rows[1]?.textContent).toContain("WHEELS_V 40 40 — sent");

    // Purely informational -- this ticket's own acceptance criterion: no
    // Approve/Deny, no acknowledge, nothing clickable anywhere in here.
    expect(list?.querySelectorAll("button, input, a[href]")).toHaveLength(0);
  });
});

describe("DiagnosticsPanel: status polling checkbox", () => {
  const OPEN_SESSION = { seq: 0, pending: 0, lastDone: null, lastDoneReason: null, robotStatus: null, functions: null };

  function mountOpen(theLink: SnapshotLink): { el: HTMLDivElement; socket: FakeSocket } {
    let socket: FakeSocket | null = null;
    const el = mount(
      <WsProvider url="ws://test/" socketFactory={() => (socket = new FakeSocket())}>
        <DiagnosticsPanel device={device(theLink)} current={theLink} />
      </WsProvider>,
    );
    act(() => {
      socket!.emitOpen();
    });
    return { el, socket: socket! };
  }

  function checkbox(el: HTMLDivElement): HTMLInputElement | null {
    return el.querySelector('[data-testid="diagnostics-status-polling"]');
  }

  it("is not shown for a link with no open session", () => {
    const theLink = link();
    const el = mount(<DiagnosticsPanel device={device(theLink)} current={theLink} />);
    expect(checkbox(el)).toBeNull();
  });

  it("is checked while the host is polling, and unchecking it asks the host to stop for this link", () => {
    const { el, socket } = mountOpen(link({ session: OPEN_SESSION }));
    expect(checkbox(el)?.checked).toBe(true);

    act(() => {
      checkbox(el)!.click();
    });

    expect(socket.sent.map((text) => JSON.parse(text))).toContainEqual({ type: "set-status-polling", linkId: "usb-A", enabled: false });
  });

  it("is unchecked when the snapshot says polling is off, and checking it asks the host to resume", () => {
    const { el, socket } = mountOpen(link({ session: { ...OPEN_SESSION, statusPolling: false } }));
    expect(checkbox(el)?.checked).toBe(false);

    act(() => {
      checkbox(el)!.click();
    });

    expect(socket.sent.map((text) => JSON.parse(text))).toContainEqual({ type: "set-status-polling", linkId: "usb-A", enabled: true });
  });
});

describe("DiagnosticsPanel: read stored data", () => {
  const OPEN_SESSION = { seq: 0, pending: 0, lastDone: null, lastDoneReason: null, robotStatus: null, functions: null };

  function mountOpen(theLink: SnapshotLink): { el: HTMLDivElement; socket: FakeSocket } {
    let socket: FakeSocket | null = null;
    const el = mount(
      <WsProvider url="ws://test/" socketFactory={() => (socket = new FakeSocket())}>
        <DiagnosticsPanel device={device(theLink)} current={theLink} />
      </WsProvider>,
    );
    act(() => {
      socket!.emitOpen();
    });
    return { el, socket: socket! };
  }

  function lines(socket: FakeSocket, entries: [direction: "tx" | "rx", line: string][]): void {
    act(() => {
      for (const [direction, line] of entries) {
        socket.emitMessage({ type: "line", linkId: "usb-A", direction, line });
      }
    });
  }

  it("is not shown for a link with no open session", () => {
    const theLink = link();
    const el = mount(<DiagnosticsPanel device={device(theLink)} current={theLink} />);
    expect(el.querySelector('[data-testid="diagnostics-read-stored"]')).toBeNull();
  });

  it("asks the robot for its calibration store and its Wi-Fi networks, and shows only what was answered after the press", () => {
    const { el, socket } = mountOpen(link({ session: OPEN_SESSION }));
    lines(socket, [["rx", "wificred 7 1 StaleNetwork"]]);

    act(() => {
      (el.querySelector('[data-testid="diagnostics-read-stored"]') as HTMLButtonElement).click();
    });
    const sent = socket.sent.map((text) => JSON.parse(text));
    expect(sent).toContainEqual({ type: "send-command", linkId: "usb-A", verb: "RUN", fields: ["_calshow"] });
    expect(sent).toContainEqual({ type: "send-command", linkId: "usb-A", verb: "WIFICRED" });
    expect(el.querySelector('[data-testid="diagnostics-stored-wifi-note"]')?.textContent).toContain("Waiting");

    lines(socket, [
      ["tx", "RUN _calshow #1"],
      ["tx", "WIFICRED #2"],
      ["rx", "ack 1 0 none"],
      [
        "rx",
        '{"ev":"calstore.values","wheel":0.7853,"tw":11.3,"slip":1.177,"has_wheel":1,"has_turn":0,"live_tw":11.3,"live_slip":1.177}',
      ],
      ["rx", '{"ev":"calstore.runs","wheel_runs":2,"wheel_mean":0.7853,"wheel_lo":0.7851,"wheel_hi":0.7855,"turn_runs":0}'],
      ["rx", "wificred 0 1 Robot_Garage"],
      ["rx", "ack 2 0 none"],
    ]);

    const calibration = el.querySelector('[data-testid="diagnostics-stored-calibration"]')?.textContent ?? "";
    expect(calibration).toContain("Wheel diameter (cm)8.999");
    expect(calibration).toContain("2 (mean 8.999, 8.997 to 9.001 cm)");
    expect(calibration).toContain("not stored");
    const wifi = el.querySelector('[data-testid="diagnostics-stored-wifi"]')?.textContent ?? "";
    expect(wifi).toContain("Robot_Garage");
    expect(wifi).not.toContain("StaleNetwork");
    expect(el.querySelector('[data-testid="diagnostics-stored-wifi-note"]')).toBeNull();
  });

  it("says so when the robot stores no Wi-Fi network", () => {
    const { el, socket } = mountOpen(link({ session: OPEN_SESSION }));
    act(() => {
      (el.querySelector('[data-testid="diagnostics-read-stored"]') as HTMLButtonElement).click();
    });
    lines(socket, [
      ["tx", "WIFICRED #2"],
      ["rx", "ack 2 0 none"],
    ]);
    expect(el.querySelector('[data-testid="diagnostics-stored-wifi-empty"]')).not.toBeNull();
  });
});
