import { describe, expect, it } from "vitest";
import { MbregistryError } from "../mbregistry/client.js";
import type { ConnectedSession } from "../connect/connector.js";
import { assignRadio, COMMIT_DEADLINE_MS, freeChannels, radioGroupForName, type AssignDeps, type AssignStep } from "./assign.js";
import { createFakeRobotRadio, type FakeRobotRadioOptions } from "./testing/fakeRobotRadio.js";

type Op = Record<string, unknown>;

function fakeRegistry(handlers: Partial<Record<string, (op: Op) => Op>> = {}) {
  const calls: Op[] = [];
  const defaults: Record<string, (op: Op) => Op> = {
    map_reserve: (op) => ({ claim_id: "c1", channel: op.channel ?? 40, displaces: null }),
    map_commit: () => ({ row: { name: "tigez" } }),
    map_release: () => ({ released: true }),
    map_free: () => ({ channels: [40, 41, 42] }),
    channels_scores: () => ({
      network_mac: null,
      scores: [
        { channel: 41, score: 3, reports: 2, newest: 9, occupant: null },
        { channel: 40, score: null, reports: 0, newest: null, occupant: null },
      ],
    }),
  };
  return {
    calls,
    ops: () => calls.map((c) => c.op),
    client: {
      async call(op: Op) {
        calls.push(op);
        const handler = handlers[op.op as string] ?? defaults[op.op as string];
        if (!handler) throw new Error(`unexpected ${String(op.op)}`);
        return handler(op) as never;
      },
    },
  };
}

function refuse(code: string, details: Op = {}) {
  return () => {
    throw new MbregistryError(code, code, details);
  };
}

function setup(robot: FakeRobotRadioOptions = {}, overrides: Partial<AssignDeps> = {}, handlers = {}) {
  const fake = createFakeRobotRadio(robot);
  const registry = fakeRegistry(handlers);
  const events: string[] = [];
  const steps: AssignStep[] = [];
  const deps: AssignDeps = {
    client: registry.client,
    findSession: () => fake.session,
    deviceName: () => "tigez",
    recordRadio: (id, ch, grp) => events.push(`radio ${id} ${ch} ${grp}`),
    onProgress: (step) => steps.push(step),
    reopen: async () => fake.session,
    ...overrides,
  };
  return { fake, registry, events, steps, deps };
}

const request = { deviceId: 7, channel: 40, group: 179 };

describe("assignRadio", () => {
  it("reserves, writes, commits, records the address, reboots and verifies in order", async () => {
    const t = setup();
    const result = await assignRadio(request, t.deps);
    expect(result).toEqual({ outcome: "done", channel: 40, group: 179, displaces: null, warning: null });
    expect(t.registry.ops()).toEqual(["map_reserve", "map_commit"]);
    expect(t.registry.calls[0]).toMatchObject({ name: "tigez", channel: 40, group: 179 });
    expect(t.fake.stored()).toEqual({ ch: 40, grp: 179 });
    expect(t.fake.rebooted()).toBe(1);
    expect(t.fake.sent.map((l) => l.split(" ")[1])).toEqual(["_radioshow", "_radioset", "_reboot", "_radioshow"]);
    expect(t.events).toEqual(["radio 7 40 179"]);
    expect(t.steps).toEqual(["checking", "reserving", "writing", "committing", "rebooting", "verifying"]);
  });

  it("saves nothing and says to plug in when there is no USB session", async () => {
    const none = setup({}, { findSession: () => undefined });
    expect(await assignRadio(request, none.deps)).toMatchObject({ outcome: "failed", stage: "check", message: expect.stringMatching(/USB/) });
    const wifi = setup();
    const remote = { ...wifi.fake.session, transport: "wifi" } as ConnectedSession;
    expect(await assignRadio(request, { ...wifi.deps, findSession: () => remote })).toMatchObject({ outcome: "failed", stage: "check" });
    for (const t of [none, wifi]) {
      expect(t.registry.calls).toEqual([]);
      expect(t.events).toEqual([]);
    }
  });

  it("saves nothing on firmware that cannot store a channel", async () => {
    const t = setup({ mode: "silent" });
    expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "failed", stage: "check", message: expect.stringMatching(/firmware/) });
    expect(t.registry.calls).toEqual([]);
    expect(t.events).toEqual([]);
  });

  it("writes nothing when the robot's program already sets its own channel", async () => {
    const t = setup({ src: "program" });
    expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "failed", stage: "check", message: expect.stringMatching(/program/) });
    expect(t.registry.calls).toEqual([]);
    expect(t.fake.stored()).toBeNull();
  });

  it("still writes the robot, with a warning, when the channel cannot be reserved", async () => {
    const cases = [
      setup({}, {}, { map_reserve: refuse("not_owner") }),
      setup({}, {}, { map_reserve: refuse("no_channel_map") }),
      setup({}, { client: undefined }),
    ];
    for (const t of cases) {
      expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "done", warning: expect.stringMatching(/reserved/) });
      expect(t.fake.stored()).toEqual({ ch: 40, grp: 179 });
      expect(t.registry.ops()).not.toContain("map_commit");
    }
  });

  it("refuses a held channel with the holder and the next free channel, writing nothing", async () => {
    const t = setup({}, {}, { map_reserve: refuse("held", { holder: "gopiv" }), map_free: () => ({ channels: [40, 44] }) });
    expect(await assignRadio(request, t.deps)).toMatchObject({
      outcome: "refused",
      code: "held",
      holder: "gopiv",
      nextFree: 44,
    });
    expect(t.fake.stored()).toBeNull();
    expect(t.events).toEqual([]);
  });

  it("refuses claimed, no_channel and channel_out_of_range", async () => {
    for (const code of ["claimed", "no_channel", "channel_out_of_range"]) {
      const t = setup({}, {}, { map_reserve: refuse(code, { holder: "x" }), map_free: () => ({ channels: [] }) });
      expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "refused", code, nextFree: null });
    }
  });

  it("fails on an unexpected registry error without a release", async () => {
    const t = setup({}, {}, { map_reserve: refuse("internal") });
    expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "failed", stage: "reserve", code: "internal" });
    expect(t.registry.ops()).toEqual(["map_reserve"]);
  });

  it("releases and asks for confirmation when the reservation displaces a robot, and proceeds once confirmed", async () => {
    const displacing = { map_reserve: () => ({ claim_id: "c9", channel: 40, displaces: "old" }) };
    const t = setup({}, {}, displacing);
    expect(await assignRadio(request, t.deps)).toEqual({ outcome: "needs-confirm", channel: 40, displaces: "old" });
    expect(t.registry.ops()).toEqual(["map_reserve", "map_release"]);
    expect(t.registry.calls[1]).toMatchObject({ claim_id: "c9" });
    expect(t.fake.stored()).toBeNull();

    const confirmed = setup({}, {}, displacing);
    expect(await assignRadio({ ...request, confirmDisplace: true }, confirmed.deps)).toMatchObject({
      outcome: "done",
      displaces: "old",
    });
    expect(confirmed.registry.ops()).toEqual(["map_reserve", "map_commit"]);
  });

  it("releases the claim when the robot refuses the write", async () => {
    const t = setup({ mode: "supported" });
    const result = await assignRadio({ ...request, channel: 90 }, t.deps);
    expect(result).toMatchObject({ outcome: "failed", stage: "write" });
    expect(t.registry.ops()).toEqual(["map_reserve", "map_release"]);
    expect(t.events).toEqual([]);
  });

  it("releases the claim when the read-back differs", async () => {
    const t = setup();
    const original = t.fake.session.link.sendCommand;
    (t.fake.session.link as { sendCommand: typeof original }).sendCommand = (verb, fields) =>
      original(verb, fields[0] === "_radioset" ? ["_radioset", 41, 179] : fields);
    const result = await assignRadio(request, t.deps);
    expect(result).toMatchObject({ outcome: "failed", stage: "read-back" });
    expect(t.registry.ops()).toEqual(["map_reserve", "map_release"]);
  });

  it("releases the claim and records nothing when the commit is refused", async () => {
    const t = setup({}, {}, { map_commit: refuse("claim_expired") });
    expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "failed", stage: "commit", code: "claim_expired" });
    expect(t.registry.ops()).toEqual(["map_reserve", "map_commit", "map_release"]);
    expect(t.events).toEqual([]);
    expect(t.fake.rebooted()).toBe(0);
  });

  it("does not send the commit after 26 seconds and releases instead", async () => {
    let clock = 0;
    const t = setup({}, { now: () => clock });
    const original = t.fake.session.link.sendCommand;
    (t.fake.session.link as { sendCommand: typeof original }).sendCommand = (verb, fields) => {
      if (fields[0] === "_radioset") clock = COMMIT_DEADLINE_MS + 1;
      return original(verb, fields);
    };
    expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "failed", stage: "expired" });
    expect(t.registry.ops()).toEqual(["map_reserve", "map_release"]);
  });

  it("commits at exactly 26 seconds", async () => {
    let clock = 0;
    const t = setup({}, { now: () => clock });
    const original = t.fake.session.link.sendCommand;
    (t.fake.session.link as { sendCommand: typeof original }).sendCommand = (verb, fields) => {
      if (fields[0] === "_radioset") clock = COMMIT_DEADLINE_MS;
      return original(verb, fields);
    };
    expect(await assignRadio(request, t.deps)).toMatchObject({ outcome: "done" });
  });

  it("is done with a warning when the robot's program overrides the stored address", async () => {
    const programmed = createFakeRobotRadio({ src: "program", useCh: 12, useGrp: 30 });
    const t = setup({}, { reopen: async () => programmed.session });
    const result = await assignRadio(request, t.deps);
    expect(result).toMatchObject({ outcome: "done", warning: expect.stringMatching(/program/) });
  });

  it("is done with a warning when the robot comes back on another address", async () => {
    const other = createFakeRobotRadio({ useCh: 12, useGrp: 30, src: "stored" });
    const t = setup({}, { reopen: async () => other.session });
    const result = await assignRadio(request, t.deps);
    expect(result).toMatchObject({ outcome: "done", warning: expect.stringMatching(/channel 12/) });
  });

  it("is done with a warning when the link never reopens", async () => {
    const t = setup({}, { reopen: async () => undefined });
    const result = await assignRadio(request, t.deps);
    expect(result).toMatchObject({ outcome: "done" });
    expect((result as { warning: string | null }).warning).toMatch(/did not reconnect/);
    expect(t.registry.ops()).toEqual(["map_reserve", "map_commit"]);
  });
});

describe("freeChannels", () => {
  it("returns channels in registry order joined with scores", async () => {
    const registry = fakeRegistry();
    expect(await freeChannels(registry.client)).toEqual([
      { channel: 40, score: null, reports: 0, newest: null, occupant: null },
      { channel: 41, score: 3, reports: 2, newest: 9, occupant: null },
      { channel: 42, score: null, reports: 0, newest: null, occupant: null },
    ]);
  });
});

describe("radioGroupForName", () => {
  it("derives the group from a friendly name and gives null otherwise", () => {
    expect(radioGroupForName("tigez")).toBeGreaterThanOrEqual(15);
    expect(radioGroupForName("not a name")).toBeNull();
    expect(radioGroupForName(undefined)).toBeNull();
  });
});
