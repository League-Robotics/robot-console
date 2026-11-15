import { afterEach, describe, expect, it, vi } from "vitest";
import { clear, parseRadioStoreReply, RADIO_STORE_REPLY_WINDOW_MS, reboot, set, show } from "./robotRadioStore.js";
import { createFakeRobotRadio } from "./testing/fakeRobotRadio.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("parseRadioStoreReply", () => {
  it("reads a values line with a stored address", () => {
    const line = '{"ev":"radiostore.values","ch":63,"grp":30,"stored":1,"use_ch":12,"use_grp":30,"src":"name"}';
    expect(parseRadioStoreReply([line])).toEqual({ kind: "values", ch: 63, grp: 30, stored: true, useCh: 12, useGrp: 30, src: "name" });
  });

  it("reads absent and null stored fields as null", () => {
    const base = { ev: "radiostore.values", stored: 0, use_ch: 12, use_grp: 30, src: "name" };
    const expected = { kind: "values", ch: null, grp: null, stored: false, useCh: 12, useGrp: 30, src: "name" };
    expect(parseRadioStoreReply([JSON.stringify(base)])).toEqual(expected);
    expect(parseRadioStoreReply([JSON.stringify({ ...base, ch: null, grp: null })])).toEqual(expected);
  });

  it("reads a fail line", () => {
    expect(parseRadioStoreReply(['{"ev":"radiostore.fail","why":"range"}'])).toEqual({ kind: "rejected", why: "range" });
  });

  it("skips unrelated lines and finds a line packed into a frame", () => {
    const values = '{"ev":"radiostore.values","stored":0,"use_ch":1,"use_grp":2,"src":"program"}';
    const result = parseRadioStoreReply(["DBG:wifi up", '{"ev":"netstore.values","ip":"10.55.1.2"}', `status 1\n${values}`, "ack 4"]);
    expect(result).toMatchObject({ kind: "values", useCh: 1, useGrp: 2, src: "program" });
  });

  it("treats a malformed values line, a nack and nothing as unsupported", () => {
    expect(parseRadioStoreReply(['{"ev":"radiostore.values","stored":1}'])).toEqual({ kind: "unsupported" });
    expect(parseRadioStoreReply(["nack 3 0 none"])).toEqual({ kind: "unsupported" });
    expect(parseRadioStoreReply([])).toEqual({ kind: "unsupported" });
  });
});

describe("against the fake robot", () => {
  it("show sends exactly RUN _radioshow", async () => {
    const robot = createFakeRobotRadio();
    expect(await show(robot.session)).toEqual({ kind: "values", ch: null, grp: null, stored: false, useCh: 12, useGrp: 30, src: "name" });
    expect(robot.sent).toEqual(["RUN _radioshow #1"]);
  });

  it("set stores, reads back, and leaves the in-use address until reboot", async () => {
    const robot = createFakeRobotRadio();
    const result = await set(robot.session, 63, 30);
    expect(result).toMatchObject({ kind: "values", ch: 63, grp: 30, stored: true, useCh: 12, src: "name" });
    expect(robot.sent).toEqual(["RUN _radioset 63 30 #1"]);
    expect(robot.inUse()).toMatchObject({ ch: 12 });

    await reboot(robot.session);
    expect(robot.sent.at(-1)).toBe("RUN _reboot #2");
    expect(robot.rebooted()).toBe(1);
    expect(await show(robot.session)).toMatchObject({ useCh: 63, useGrp: 30, src: "stored" });
  });

  it("clear removes the stored value", async () => {
    const robot = createFakeRobotRadio({ stored: { ch: 40, grp: 7 } });
    expect(await clear(robot.session)).toMatchObject({ kind: "values", ch: null, grp: null, stored: false });
    expect(robot.sent).toEqual(["RUN _radioclear #1"]);
    expect(robot.stored()).toBeNull();
  });

  it("rejects an out-of-range value without writing", async () => {
    const robot = createFakeRobotRadio({ stored: { ch: 40, grp: 7 } });
    expect(await set(robot.session, 90, 30)).toEqual({ kind: "rejected", why: "range" });
    expect(await set(robot.session, 10, 256)).toEqual({ kind: "rejected", why: "range" });
    expect(await set(robot.session, 1.5, 30)).toEqual({ kind: "rejected", why: "args" });
    expect(robot.stored()).toEqual({ ch: 40, grp: 7 });
    expect(robot.sent).toHaveLength(3);
  });

  it("tolerates unrelated lines in the reply window", async () => {
    const robot = createFakeRobotRadio({ noise: ["DBG:tick", "status 1 2 3"] });
    expect(await show(robot.session)).toMatchObject({ kind: "values" });
  });

  it("reports the configured source", async () => {
    const robot = createFakeRobotRadio({ src: "program", useCh: 5, useGrp: 9 });
    expect(await show(robot.session)).toMatchObject({ src: "program", useCh: 5, useGrp: 9 });
  });

  it("old firmware: a nack is unsupported at once", async () => {
    const robot = createFakeRobotRadio({ mode: "nack" });
    expect(await show(robot.session)).toEqual({ kind: "unsupported" });
  });

  it("old firmware: silence is unsupported after the reply window", async () => {
    vi.useFakeTimers();
    const robot = createFakeRobotRadio({ mode: "silent" });
    const pending = show(robot.session);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(RADIO_STORE_REPLY_WINDOW_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ kind: "unsupported" });
  });
});
