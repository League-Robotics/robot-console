import { describe, expect, it } from "vitest";
import { reservedChannel, verifyRadio } from "./verify.js";
import type { RadioMap } from "./radioWire.js";
import { createFakeRobotRadio, type FakeRobotRadioOptions } from "./testing/fakeRobotRadio.js";

function mapWith(robots: RadioMap["robots"]): RadioMap {
  return { available: true, networkMac: null, scores: [], robots };
}

const reserved = (channel: number) =>
  mapWith([{ name: "tigez", channel, kind: "reserved", conflict: false, mismatch: false, lossPct: null }]);

function run(robot: FakeRobotRadioOptions, map: RadioMap) {
  const fake = createFakeRobotRadio(robot);
  return verifyRadio({ deviceId: 7, name: "tigez", session: fake.session, map });
}

describe("verifyRadio", () => {
  it("is ok when the stored channel is the reserved one", async () => {
    expect((await run({ stored: { ch: 40, grp: 30 } }, reserved(40))).status).toBe("ok");
  });

  it("reports channel-differs with expected and actual", async () => {
    const out = await run({ stored: { ch: 22, grp: 30 }, useCh: 22, useGrp: 30, src: "stored" }, reserved(40));
    expect(out.status).toBe("mismatch");
    expect(out.mismatch).toMatchObject({
      deviceId: 7,
      name: "tigez",
      expected: 40,
      actual: 22,
      reason: "channel-differs",
      programOverride: false,
      inUse: { channel: 22, group: 30, source: "stored" },
    });
  });

  it("reports not-stored when nothing is stored", async () => {
    const out = await run({}, reserved(40));
    expect(out.mismatch).toMatchObject({ expected: 40, actual: null, reason: "not-stored" });
  });

  it("marks a program override so a rewrite is known not to help", async () => {
    const out = await run({ stored: { ch: 22, grp: 30 }, useCh: 5, src: "program" }, reserved(40));
    expect(out.mismatch).toMatchObject({ programOverride: true, inUse: { channel: 5, source: "program" } });
  });

  it("reports old-firmware for a reserved robot whose firmware cannot store a channel", async () => {
    const out = await run({ mode: "silent" }, reserved(40));
    expect(out.mismatch).toMatchObject({ expected: 40, actual: null, reason: "old-firmware", inUse: null });
  });

  it("is silent for a robot with no reserved row, a default row, or no map", async () => {
    const stored = { stored: { ch: 22, grp: 30 } };
    expect((await run(stored, mapWith([]))).status).toBe("no-reservation");
    const dflt = mapWith([{ name: "tigez", channel: 12, kind: "default", conflict: false, mismatch: false, lossPct: null }]);
    expect((await run(stored, dflt)).status).toBe("no-reservation");
    expect((await run(stored, { available: false, networkMac: null, scores: [], robots: [] })).status).toBe("no-reservation");
  });

  it("reports not-connected without a session and unreadable when the robot refuses", async () => {
    expect((await verifyRadio({ deviceId: 7, name: "tigez", session: undefined, map: reserved(40) })).status).toBe("not-connected");
    const broken = { ...createFakeRobotRadio().session, link: {} } as never;
    expect((await verifyRadio({ deviceId: 7, name: "tigez", session: broken, map: reserved(40) })).status).toBe("unreadable");
  });

  it("reservedChannel ignores other names", () => {
    expect(reservedChannel(reserved(40), "zetuv")).toBeNull();
    expect(reservedChannel(reserved(40), "tigez")).toBe(40);
  });
});
