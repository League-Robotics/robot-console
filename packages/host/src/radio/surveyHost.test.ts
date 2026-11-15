import { describe, expect, it } from "vitest";
import { freeBridgeIds, surveyRelayProblem } from "./surveyHost.js";

function rows(overrides: { links?: unknown[]; sessions?: unknown[]; relayLeases?: unknown[] } = {}) {
  return {
    reconcilerRows: () =>
      ({
        devices: [
          { id: 1, kind: "relay", owned: true },
          { id: 2, kind: "robot", owned: true },
        ],
        links: [
          { id: "mbregistry-r1", deviceId: 1, transport: "mbregistry", address: {}, state: "connectable", userClosed: false },
          { id: "mbregistry-r2", deviceId: 1, transport: "mbregistry", address: {}, state: "discovered", userClosed: true },
          { id: "mbregistry-rob", deviceId: 2, transport: "mbregistry", address: {}, state: "connectable", userClosed: false },
          { id: "usb-r3", deviceId: 1, transport: "usb", address: {}, state: "connectable", userClosed: false },
        ],
        sessions: [],
        relayLeases: [],
        ...overrides,
      }) as never,
  };
}

describe("freeBridgeIds", () => {
  it("lists idle mbregistry relay links, a peer-owned or user-closed one included", () => {
    expect(freeBridgeIds(rows())).toEqual(["mbregistry-r1", "mbregistry-r2"]);
  });

  it("drops a relay with a session, a lease, or a state that is not idle", () => {
    expect(freeBridgeIds(rows({ sessions: [{ linkId: "mbregistry-r1" }] }))).toEqual(["mbregistry-r2"]);
    expect(freeBridgeIds(rows({ relayLeases: [{ relayLinkId: "mbregistry-r2", owner: "sweep" }] }))).toEqual(["mbregistry-r1"]);
    const busy = rows();
    const base = busy.reconcilerRows() as unknown as { links: Array<Record<string, unknown>> };
    base.links[0]!.state = "connected";
    expect(freeBridgeIds({ reconcilerRows: () => base as never })).toEqual(["mbregistry-r2"]);
  });
});

describe("surveyRelayProblem", () => {
  it("accepts two different free bridges", () => {
    expect(surveyRelayProblem(rows(), "mbregistry-r1", "mbregistry-r2")).toBeNull();
  });

  it("refuses the same bridge twice, a robot, an unknown id and a busy bridge", () => {
    expect(surveyRelayProblem(rows(), "mbregistry-r1", "mbregistry-r1")).toMatch(/different/);
    expect(surveyRelayProblem(rows(), "mbregistry-r1", "mbregistry-rob")).toMatch(/not free/);
    expect(surveyRelayProblem(rows(), "mbregistry-r1", "nope")).toMatch(/not free/);
    expect(surveyRelayProblem(rows({ sessions: [{ linkId: "mbregistry-r2" }] }), "mbregistry-r1", "mbregistry-r2")).toMatch(/not free/);
  });
});
