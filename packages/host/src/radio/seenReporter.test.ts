import { describe, expect, it } from "vitest";
import { MbregistryError } from "../mbregistry/client.js";
import { createSeenReporter } from "./seenReporter.js";

type Op = Record<string, unknown>;

function setup(fail?: () => never) {
  const calls: Op[] = [];
  const errors: unknown[] = [];
  let clock = 1_000_000;
  const reporter = createSeenReporter({
    client: {
      async call(op: Op) {
        calls.push(op);
        if (fail) fail();
        return { row: { name: op.name } } as never;
      },
    },
    now: () => clock,
    onError: (err) => errors.push(err),
  });
  return { reporter, calls, errors, advance: (ms: number) => (clock += ms) };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("createSeenReporter", () => {
  it("sends map_seen on the first sighting", async () => {
    const { reporter, calls } = setup();
    reporter.seen("tigez", 40, 179);
    await flush();
    expect(calls).toEqual([{ op: "map_seen", name: "tigez", channel: 40, group: 179 }]);
  });

  it("sends nothing for repeats inside 60 s, then again after", async () => {
    const { reporter, calls, advance } = setup();
    reporter.seen("tigez", 40, 179);
    for (let i = 0; i < 20; i += 1) {
      advance(2000);
      reporter.seen("tigez", 40, 179);
    }
    expect(calls).toHaveLength(1);
    advance(30_000);
    reporter.seen("tigez", 40, 179);
    await flush();
    expect(calls).toHaveLength(2);
  });

  it("reports a new channel for the same robot, and another robot, immediately", async () => {
    const { reporter, calls } = setup();
    reporter.seen("tigez", 40, 179);
    reporter.seen("tigez", 41, 179);
    reporter.seen("zetuv", 40, 179);
    await flush();
    expect(calls.map((c) => `${String(c.name)}:${String(c.channel)}`)).toEqual(["tigez:40", "tigez:41", "zetuv:40"]);
  });

  it("stays quiet when the registry has no channel map, and does not retry within the window", async () => {
    const { reporter, calls, errors, advance } = setup(() => {
      throw new MbregistryError("no_channel_map", "no_channel_map", {});
    });
    reporter.seen("tigez", 40, 179);
    await flush();
    advance(2000);
    reporter.seen("tigez", 40, 179);
    await flush();
    expect(calls).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("hands other failures to onError without throwing", async () => {
    const { reporter, errors } = setup(() => {
      throw new Error("boom");
    });
    reporter.seen("tigez", 40, 179);
    await flush();
    expect(errors).toHaveLength(1);
  });
});
