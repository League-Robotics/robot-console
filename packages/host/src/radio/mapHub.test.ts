import { describe, expect, it, vi } from "vitest";
import { MbregistryError, type WatchEvent } from "../mbregistry/client.js";
import { createMapHub } from "./mapHub.js";

const scores = [
  { channel: 12, score: 4, reports: 2, newest: 10, occupant: null },
  { channel: 63, score: null, reports: 0, newest: null, occupant: "gopiv" },
];

function row(name: string, channel: number | null, extra: Record<string, unknown> = {}) {
  return {
    name,
    channel,
    kind: "reserved",
    owner_host: "alpha",
    set_at: 1,
    last_seen: 1,
    seen_channel: null,
    version_ts: 1,
    version_host: "alpha",
    conflict: false,
    mismatch: false,
    ...extra,
  };
}

function controllableWatch() {
  const queue: WatchEvent[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    push(event: Partial<WatchEvent> & Record<string, unknown>) {
      queue.push({ host: "alpha", ...event } as WatchEvent);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    iterable(): AsyncIterable<WatchEvent> {
      return (async function* () {
        for (;;) {
          const next = queue.shift();
          if (next) {
            yield next;
            continue;
          }
          if (ended) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      })();
    },
  };
}

function setup(rows: unknown[] = [row("gopiv", 63), row("vevov", 12)]) {
  const w = controllableWatch();
  const call = vi.fn(async (op: Record<string, unknown>) => {
    if (op.op === "map_list") return { ok: true, rows };
    if (op.op === "channels_scores") return { ok: true, network_mac: "aa:bb", scores };
    throw new Error(`unexpected ${String(op.op)}`);
  });
  const client = { call, watch: () => w.iterable() };
  return { w, call, client };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

describe("createMapHub", () => {
  it("loads rows and scores and derives lossPct from the robot's channel score", async () => {
    const { client } = setup();
    const hub = createMapHub({ client });
    await hub.refresh();
    const map = hub.get();
    expect(map.available).toBe(true);
    expect(map.networkMac).toBe("aa:bb");
    expect(map.scores).toEqual(scores);
    expect(map.robots).toEqual([
      { name: "gopiv", channel: 63, kind: "reserved", conflict: false, mismatch: false, lossPct: null },
      { name: "vevov", channel: 12, kind: "reserved", conflict: false, mismatch: false, lossPct: 4 },
    ]);
  });

  it("a map_row event updates one robot without a full reload", async () => {
    const { client, w, call } = setup();
    const hub = createMapHub({ client });
    const seen = vi.fn();
    hub.onChange(seen);
    hub.start();
    await settle();
    const before = call.mock.calls.length;
    seen.mockClear();
    w.push({ type: "map_row", name: "vevov", channel: 63, kind: "reserved", conflict: false, mismatch: true });
    await settle();
    expect(call.mock.calls.length).toBe(before);
    expect(seen).toHaveBeenCalledTimes(1);
    const vevov = hub.get().robots.find((r) => r.name === "vevov");
    expect(vevov).toMatchObject({ channel: 63, mismatch: true, lossPct: null });
    hub.stop();
  });

  it("a map_row event for a new robot adds it and a none row drops it from the list", async () => {
    const { client, w } = setup();
    const hub = createMapHub({ client });
    hub.start();
    await settle();
    w.push({ type: "map_row", name: "newbot", channel: 12, kind: "default", conflict: false, mismatch: false });
    await settle();
    expect(hub.get().robots.map((r) => r.name)).toContain("newbot");
    w.push({ type: "map_row", name: "newbot", channel: null, kind: "none", conflict: false, mismatch: false });
    await settle();
    expect(hub.get().robots.map((r) => r.name)).not.toContain("newbot");
    hub.stop();
  });

  it("a conflicting map_row reloads the rows so the other robot's flag is current", async () => {
    const { client, w, call } = setup();
    const hub = createMapHub({ client });
    hub.start();
    await settle();
    const before = call.mock.calls.filter((c) => c[0].op === "map_list").length;
    w.push({ type: "map_row", name: "vevov", channel: 63, kind: "reserved", conflict: true, mismatch: false });
    await settle();
    expect(call.mock.calls.filter((c) => c[0].op === "map_list").length).toBe(before + 1);
    hub.stop();
  });

  it("no_channel_map gives available:false and an empty map", async () => {
    const call = vi.fn(async () => {
      throw new MbregistryError("no map", "no_channel_map");
    });
    const hub = createMapHub({ client: { call, watch: () => controllableWatch().iterable() } });
    await hub.refresh();
    expect(hub.get()).toEqual({ available: false, networkMac: null, scores: [], robots: [] });
  });

  it("refreshScores updates scores and the robots' loss, and notifies", async () => {
    const { client, call } = setup();
    const hub = createMapHub({ client });
    await hub.refresh();
    const seen = vi.fn();
    hub.onChange(seen);
    call.mockImplementation(async (op: Record<string, unknown>) => {
      if (op.op === "channels_scores") {
        return { ok: true, network_mac: "aa:bb", scores: [{ channel: 63, score: 30, reports: 1, newest: 5, occupant: null }] };
      }
      throw new Error("unexpected");
    });
    await hub.refreshScores();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(hub.get().robots.find((r) => r.name === "gopiv")?.lossPct).toBe(30);
  });

  it("reconnects after the watch ends and reloads", async () => {
    const first = controllableWatch();
    const second = controllableWatch();
    const watches = [first, second];
    const { call } = setup();
    const reconnect = vi.fn(async () => ({}) as never);
    const watch = vi.fn(() => (watches.shift() ?? second).iterable());
    const hub = createMapHub({ client: { call, watch, reconnect }, sleep: async () => {} });
    hub.start();
    await settle();
    first.end();
    await settle();
    expect(watch).toHaveBeenCalledTimes(2);
    second.push({ type: "map_row", name: "vevov", channel: 20, kind: "reserved", conflict: false, mismatch: false });
    await settle();
    expect(hub.get().robots.find((r) => r.name === "vevov")?.channel).toBe(20);
    hub.stop();
  });
});
