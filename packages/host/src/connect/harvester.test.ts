import { afterEach, describe, expect, it, vi } from "vitest";
import { openStoreDb } from "../store/db.js";
import { Store } from "../store/index.js";
import { LineLink } from "../link/LineLink.js";
import { FakeByteStream } from "../link/__fixtures__/FakeByteStream.js";
import { createStatusPollControl } from "./statusPollControl.js";
import type { ConnectedSession } from "./connector.js";
import { createHarvester, type HarvesterTelemetryEvent } from "./harvester.js";

// Sprint 015 ticket 003's own suite: one test per acceptance criterion
// (status/funcs/thdr+t update the store or the telemetry sink; stream
// close and the missed-poll watchdog each mark `unresponsive` exactly
// once), plus the resync-notice coverage salvaged from the old
// registry's own `reportDesyncIfNeeded` tests. No real serial/TCP I/O --
// every raw line is pushed straight through a `FakeByteStream`.

// Sprint 018 close-gate fix (2026-09-17, ticket 018-011, no separate
// harvester ticket): `createHarvester`'s own `pollStatus` interval is a
// live `setInterval`, and nothing in `HarvesterAttach` (ticket 001's own
// narrow seam -- `attach()` only, no teardown) can stop it from outside
// the module. A test whose link never dies naturally (no missed-poll
// ceiling reached, no transport close) leaves that interval running
// with real timers past its own `store.close()` -- confirmed live via
// `npx vitest run` on this file: "any line from the robot ... keeps the
// link alive" (below) left exactly this kind of interval running, which
// fired minutes later against an already-closed database and threw
// "database is not open" out of a bare timer callback (`ERR_INVALID_
// STATE`), an uncaught exception vitest reported separately from the
// (all-passing) test results.
//
// `LineLink.close()` is the only public, non-internals-reaching way this
// suite has to stop a session's poll timer: closing the link fires the
// harvester's own `onClose` handler, which routes through `fail()` (the
// module's own "exactly one error path") and clears the interval --
// exactly what a real caller closing a link already does. `seededStore()`
// and `connectedLink()` below register whatever they create in these two
// sets; the single `afterEach` closes every registered link (letting its
// harvester's own `fail()` stop polling while the store is still open),
// then closes every registered store. This is automatic -- a future test
// in this file that simply calls the existing fixtures cannot reintroduce
// the leak by forgetting a teardown call, the way 22 individual
// `store.close()` call sites just did.
const activeStores = new Set<Store>();
const activeLinks = new Set<LineLink>();

afterEach(async () => {
  for (const link of activeLinks) {
    await link.close();
  }
  activeLinks.clear();
  for (const store of activeStores) {
    store.close();
  }
  activeStores.clear();
});

/** A fresh in-memory, fully-migrated store, with `link-1`/`device-1`
 * already wired up as a connected USB session -- the shape
 * `connect/connector.ts` itself would have already written by the time
 * `HarvesterAttach.attach()` is ever called. Registered for automatic
 * teardown -- see the module doc comment above. */
function seededStore(): Store {
  const store = new Store(openStoreDb({ filePath: ":memory:" }));
  store.upsertDevice({ id: 1198504156, name: "vevov", kind: "robot", at: 0 });
  store.upsertLink({ id: "link-1", transport: "usb", address: { path: "/dev/x" }, deviceId: 1198504156, at: 0 });
  store.openSession("link-1", 0);
  activeStores.add(store);
  return store;
}

/** A connected `LineLink` over a fresh `FakeByteStream`, resolved past
 * `connect()` -- mirrors `connector.test.ts`'s own `flush()`-then-
 * `resolveOpen()` two-step, needed because `LineLink.connect()` awaits
 * `stream.open()` before attaching its own data listeners. Registered
 * for automatic teardown -- see the module doc comment above. */
async function connectedLink(): Promise<{ link: LineLink; stream: FakeByteStream }> {
  const stream = new FakeByteStream();
  const link = new LineLink(stream, { connectTimeoutMs: 5000 });
  const promise = link.connect({});
  await new Promise((resolve) => setTimeout(resolve, 0));
  stream.resolveOpen();
  await promise;
  activeLinks.add(link);
  return { link, stream };
}

function session(link: LineLink, overrides: Partial<ConnectedSession> = {}): ConnectedSession {
  return {
    linkId: "link-1",
    deviceId: 1198504156,
    transport: "usb",
    link,
    classification: { type: "robot", role: "NEZHA2", commonName: null, dialect: "space", evidence: "common-name", program: null, version: null },
    ...overrides,
  } as ConnectedSession;
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// Sprint 018 ticket 010 (SUC-007): `sessions.answered_at` -- the UI's
// "Linked" criterion (`deviceDisplay.ts`'s `isLinkAnswering`) reads this
// via `projection.ts`'s `SnapshotLink.session.answeredAt`. Every branch
// inside `onLine` that calls `syncSession` (status/estop/funcs/the
// default fall-through) is "the robot just answered something" by
// construction -- see `harvester.ts`'s own updated `syncSession` doc
// comment -- so each is covered here directly, plus the negative case
// (a bare poll timeout, no reply at all, must never set it).
describe("createHarvester -- sessions.answered_at (ticket 018-010)", () => {
  it("is null until the first reply, then set to now() on a status reply", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0, now: () => 5000 });
    harvester.attach(session(link));

    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).toBeNull();

    stream.emitData("status flags=01 active=1\n");
    await flush();

    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).toBe(5000);
  });

  it("is set on any other reply verb too (estop, funcs, and the default fall-through)", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0, now: () => 7000 });
    harvester.attach(session(link));

    stream.emitData("estop\n");
    await flush();
    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).toBe(7000);

    stream.emitData("funcs drive x y\n");
    await flush();
    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).toBe(7000);

    stream.emitData("ver 1.2.3\n");
    await flush();
    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).toBe(7000);
  });

  // A missed `STATUS` poll (no reply at all) must never set answered_at --
  // it is the harvester declaring the link dead, not the robot
  // answering. `fail()` only writes `links.state`; it never deletes the
  // `sessions` row (that is `connect/reconciler.ts`'s own job, once its
  // `LineLink.onClose` subscription reacts to `fail()`'s own
  // `link.close()`), so the row is still present here, just never
  // answered.
  it("stays null across a missed-poll watchdog death with no reply", async () => {
    const store = seededStore();
    const { link } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 5, missedPollLimit: 1, now: () => 9000 });
    harvester.attach(session(link));

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).toBe("unresponsive");
    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).toBeNull();
  });
});

describe("createHarvester -- status/funcs/thdr+t", () => {
  it("status updates sessions.robot_status and resets the poll-miss counter", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    stream.emitData("status flags=01 active=1\n");
    await flush();

    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    expect(row?.robot_status).toBeTruthy();
    const parsed = JSON.parse(row?.robot_status as string) as { ready: boolean; active: boolean };
    expect(parsed.ready).toBe(true);
    expect(parsed.active).toBe(true);
  });

  it("hands on the radio address in a status reply, only while the radio is on and the link is direct", async () => {
    const store = seededStore();
    const heard: number[][] = [];
    const harvester = createHarvester(store, { statusPollIntervalMs: 0, onRobotRadio: (_session, channel, group) => heard.push([channel, group]) });
    const direct = await connectedLink();
    harvester.attach(session(direct.link));
    direct.stream.emitData("status flags=01 radio=1 channel=72 group=180\n");
    direct.stream.emitData("status flags=01 radio=0 channel=40 group=180\n");
    direct.stream.emitData("status flags=01 radio=1 channel=99 group=180\n");
    direct.stream.emitData("status flags=01\n");
    const bridged = await connectedLink();
    harvester.attach({ ...session(bridged.link), transport: "radio" });
    bridged.stream.emitData("status flags=01 radio=1 channel=41 group=180\n");
    await flush();
    expect(heard).toEqual([[72, 180]]);
  });

  it("estop flips robotStatus.estopped immediately, ahead of the next status poll", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    stream.emitData("estop\n");
    await flush();

    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    const parsed = JSON.parse(row?.robot_status as string) as { estopped: boolean };
    expect(parsed.estopped).toBe(true);
  });

  it("funcs accumulates RobotFunction entries onto sessions.functions", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    stream.emitData("funcs drive x y\n");
    stream.emitData("funcs stop\n");
    await flush();

    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    const functions = JSON.parse(row?.functions as string) as Array<{ name: string; signature?: string }>;
    expect(functions).toEqual([{ name: "drive", signature: "x y" }, { name: "stop" }]);
  });

  it("a second FUNCS request replaces the list instead of doubling it", async () => {
    // Reported live 2026-09-18: the Functions dropdown listed every verb
    // twice. The firmware side proved the robot emits each exactly once
    // (one `onRun` registration per verb; a single FUNCS request returns
    // 4 lines, not 8), so the duplication was this module appending
    // batch after batch. There is no end-of-list sentinel in the
    // protocol, so the reset has to hang off the request going out.
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    link.sendCommand("FUNCS");
    stream.emitData("funcs square\n");
    stream.emitData("funcs circle\n");
    await flush();

    link.sendCommand("FUNCS");
    stream.emitData("funcs square\n");
    stream.emitData("funcs circle\n");
    await flush();

    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    const functions = JSON.parse(row?.functions as string) as Array<{ name: string }>;
    expect(functions).toEqual([{ name: "square" }, { name: "circle" }]);
  });

  it("two FUNCS requests in flight at once still list each function once", async () => {
    // Seen live 2026-10-02: several tabs ask FUNCS on open, the robot acks
    // each at once and sends the listings afterwards, so every listing
    // after the last request was being appended whole.
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    link.sendCommand("FUNCS");
    link.sendCommand("FUNCS");
    stream.emitData("funcs square\n");
    stream.emitData("funcs calsave (wheel:number=0)\n");
    stream.emitData("funcs square\n");
    stream.emitData("funcs calsave (wheel:number=0)\n");
    await flush();

    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    const functions = JSON.parse(row?.functions as string) as Array<{ name: string; signature?: string }>;
    expect(functions).toEqual([{ name: "square" }, { name: "calsave", signature: "(wheel:number=0)" }]);
  });

  it("a FUNCS request drops verbs the robot no longer has", async () => {
    // The dangerous half of the same bug, and the reason it is worth
    // fixing rather than living with: `packages/ui`'s calibration
    // wizards gate their Go button on a function being present in this
    // list. An append-only list keeps entries from a previous firmware,
    // so a stale `calj` could light up a one-click calibration button on
    // a robot that cannot honor it -- the fleet is not uniform (one
    // robot runs 25 unrelated verbs with no calj/calc at all).
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    link.sendCommand("FUNCS");
    stream.emitData("funcs calj cm:number=90.5\n");
    stream.emitData("funcs calc edges:number=10\n");
    await flush();

    // Same link, robot now running different firmware with neither verb.
    link.sendCommand("FUNCS");
    stream.emitData("funcs tour\n");
    await flush();

    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    const functions = JSON.parse(row?.functions as string) as Array<{ name: string }>;
    expect(functions).toEqual([{ name: "tour" }]);
    expect(functions.some((fn) => fn.name === "calj")).toBe(false);
  });

  it("resets on the request, not on the first reply, so a dropped first batch cannot leave stale entries", async () => {
    // Lines emitted during a run are best-effort and get dropped (the
    // firmware skips backpressure while a motion obligation is live, and
    // the 8-slot ring drops the newest line). If the reset hung off the
    // first reply instead of the request, a batch whose lines were all
    // dropped would leave the previous list standing and looking current.
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    link.sendCommand("FUNCS");
    stream.emitData("funcs calj cm:number=90.5\n");
    await flush();

    // Second request; every reply line is dropped on the wire.
    link.sendCommand("FUNCS");
    await flush();

    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    const functions = JSON.parse(row?.functions as string) as Array<{ name: string }>;
    expect(functions).toEqual([]);
  });

  it("thdr/t forward to the telemetry sink and never touch the sessions row", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const events: Array<[string, HarvesterTelemetryEvent]> = [];
    const harvester = createHarvester(store, {
      statusPollIntervalMs: 0,
      onTelemetry: (linkId, event) => events.push([linkId, event]),
    });
    harvester.attach(session(link));

    stream.emitData("thdr ox oy oh\n");
    stream.emitData("t 1 2 3\n");
    await flush();

    expect(events).toEqual([
      ["link-1", { header: ["ox", "oy", "oh"] }],
      ["link-1", { frame: { ox: "1", oy: "2", oh: "3" } }],
    ]);
    const row = store.snapshotRows().sessions.find((s) => s.link_id === "link-1");
    expect(row?.robot_status).toBeNull();
    expect(row?.functions).toBeNull();
  });

  it("a t line with no header held yet is dropped silently -- no telemetry event, no crash", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const onTelemetry = vi.fn();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0, onTelemetry });
    harvester.attach(session(link));

    stream.emitData("t 1 2 3\n");
    await flush();

    expect(onTelemetry).not.toHaveBeenCalled();
  });
});

describe("createHarvester -- unresponsive, exactly once", () => {
  it("the underlying link closing marks the link unresponsive exactly once and stops polling", async () => {
    const store = seededStore();
    const setLinkState = vi.spyOn(store, "setLinkState");
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 5 });
    harvester.attach(session(link));

    stream.emitClose();
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const unresponsiveCalls = setLinkState.mock.calls.filter(([input]) => input.state === "unresponsive");
    expect(unresponsiveCalls).toHaveLength(1);
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).toBe("unresponsive");
  });

  // Stakeholder bench (2026-09-14): a radio link turned off read
  // "unresponsive · link closed" -- the transport's own close landed after
  // the reconciler had already recorded `closed_by_user`.
  it("a transport close after the user turned the link off leaves closed_by_user standing", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    store.setLinkState({ id: "link-1", state: "closed_by_user", at: 1, reason: "user-requested", userClosed: true });
    stream.emitClose();
    await flush();

    const row = store.snapshotRows().links.find((l) => l.id === "link-1");
    expect(row?.state).toBe("closed_by_user");
    expect(row?.state_reason).toBe("user-requested");
  });

  // Stakeholder bench (2026-09-14): tovez was declared dead over Wi-Fi
  // while it was still sending lines -- its STATUS replies were queued
  // behind a FUNCS reply.
  it("any line from the robot, not only a STATUS reply, keeps the link alive", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink(); // never answers STATUS itself
    const harvester = createHarvester(store, { statusPollIntervalMs: 10, missedPollLimit: 3 });
    harvester.attach(session(link));

    for (let i = 0; i < 60; i++) {
      stream.emitData(`ack ${i + 1} 0 none\n`);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }

    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");
  });

  it("a Wi-Fi link gets a 5-poll window before it is declared dead, and says so in the reason", async () => {
    const store = seededStore();
    const { link } = await connectedLink(); // never answers anything
    const harvester = createHarvester(store, { statusPollIntervalMs: 20, missedPollLimit: 3 });
    harvester.attach(session(link, { transport: "wifi" }));

    // By 100 ms at most 5 polls have gone out -- 4 misses: a usb link
    // (limit 3) would already be dead, a Wi-Fi link is not.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");

    await new Promise((resolve) => setTimeout(resolve, 150));
    const row = store.snapshotRows().links.find((l) => l.id === "link-1");
    expect(row?.state).toBe("unresponsive");
    expect(row?.state_reason).toBe("no reply to 5 STATUS polls -- link presumed dead");
  });

  it("a radio link survives nine unanswered polls and re-asks quickly after a miss", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 200, missedPollLimit: 3, radioPollRetryMs: 10 });
    harvester.attach(session(link, { transport: "radio" }));

    // 1 poll + 8 re-asks by ~80 ms: a usb link (limit 3) would be dead.
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");
    expect(stream.writes.filter((w) => w.bytes.includes("STATUS")).length).toBeGreaterThan(4);

    stream.emitData("status ready=1\n");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");
  });

  it("a silent radio link is declared dead after ten unanswered polls", async () => {
    const store = seededStore();
    const { link } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 200, missedPollLimit: 3, radioPollRetryMs: 5 });
    harvester.attach(session(link, { transport: "radio" }));

    await new Promise((resolve) => setTimeout(resolve, 160));
    const row = store.snapshotRows().links.find((l) => l.id === "link-1");
    expect(row?.state).toBe("unresponsive");
    expect(row?.state_reason).toBe("no reply to 10 STATUS polls -- link presumed dead");
  });

  it("a garbled line still counts as a sign of life", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 10, missedPollLimit: 3 });
    harvester.attach(session(link));

    for (let i = 0; i < 40; i++) {
      stream.emitData("tatus ready=1 \u0000\u0000\n");
      await new Promise((resolve) => setTimeout(resolve, 3));
    }

    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");
  });

  it("a telemetry frame refreshes answered_at, so a link that only streams telemetry still reads as Linked", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0, now: () => 5000 });
    harvester.attach(session(link));

    stream.emitData("thdr ox oy oh\n");
    await flush();

    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).toBe(5000);
  });

  it("three missed STATUS polls (a usb link, not just wifi) marks unresponsive exactly once and stops polling", async () => {
    const store = seededStore();
    const setLinkState = vi.spyOn(store, "setLinkState");
    const { link } = await connectedLink(); // never answers STATUS
    const harvester = createHarvester(store, { statusPollIntervalMs: 5, missedPollLimit: 3 });
    harvester.attach(session(link));

    await new Promise((resolve) => setTimeout(resolve, 120));

    const unresponsiveCalls = setLinkState.mock.calls.filter(([input]) => input.state === "unresponsive");
    expect(unresponsiveCalls).toHaveLength(1);
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).toBe("unresponsive");
  });

  it(
    "bench defect 010 addendum (2026-09-13): a missed-poll-detected death also closes the LineLink itself, " +
      "not just the store row -- so connect/reconciler.ts's own onClose-based session teardown still runs " +
      "even though the transport never closed on its own",
    async () => {
      const store = seededStore();
      const { link, stream } = await connectedLink(); // never answers STATUS
      let closed: Error | undefined;
      let closeFired = false;
      link.onClose((reason) => {
        closeFired = true;
        closed = reason;
      });
      const harvester = createHarvester(store, { statusPollIntervalMs: 5, missedPollLimit: 3 });
      harvester.attach(session(link));

      await new Promise((resolve) => setTimeout(resolve, 120));

      // The watchdog branch alone never touches the transport (module
      // doc comment, pre-fix) -- confirming this ticket's own fix: `fail()`
      // now also closes it, so `stream.close()` was actually called and
      // the link's own `onClose` (the seam `connect/reconciler.ts` reacts
      // to) fired, with no separate transport-level close/error needed.
      expect(stream.closeCallCount).toBeGreaterThanOrEqual(1);
      expect(link.isOpen).toBe(false);
      expect(closeFired).toBe(true);
      // No ByteStream "error" was ever emitted, so the reason onClose
      // reports is the harvester's own (stakeholder bench, 2026-09-14:
      // this used to be undefined and reached the store as "transport
      // closed").
      expect(closed?.message).toBe("no reply to 3 STATUS polls -- link presumed dead");
    },
  );
});

// 018-016 (bench defect: robot cards never showed a version -- the
// harvester's own `onLine` dropped the `id` verb entirely). `seededStore()`
// wires device 1198504156 up as "vevov" -- the `ID` reply's own `name`
// field must match that for the write to land.
describe("createHarvester -- id reply stores program/version (018-016)", () => {
  it("an id reply naming this session's own device stores program and version", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0, now: () => 12345 });
    harvester.attach(session(link));

    stream.emitData("id diffdrive calibration-0.20260913.1 1.20260912.8 vevov\n");
    await flush();

    const device = store.snapshotRows().devices.find((d) => d.id === 1198504156);
    expect(device?.program).toBe("calibration-0.20260913.1");
    expect(device?.version).toBe("1.20260912.8");
  });

  it("an id reply naming a different device is never written -- devices row stays untouched", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    // "tovez" decodes to a different device id than 1198504156 -- this
    // reply must never be trusted to write identity onto the wrong row.
    stream.emitData("id diffdrive tovez 1.20260912.8 tovez\n");
    await flush();

    const device = store.snapshotRows().devices.find((d) => d.id === 1198504156);
    expect(device?.program).toBeNull();
    expect(device?.version).toBeNull();
  });

  it("a malformed id reply (too few fields) is ignored, no throw", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    stream.emitData("id diffdrive vevov\n");
    await flush();

    const device = store.snapshotRows().devices.find((d) => d.id === 1198504156);
    expect(device?.program).toBeNull();
    expect(device?.version).toBeNull();
    // The reply still refreshed the session's own sequencing counters
    // (this module's own "id ... update the session row" contract) --
    // confirmed via answeredAt rather than throwing.
    expect(store.snapshotRows().sessions.find((s) => s.link_id === "link-1")?.answered_at).not.toBeNull();
  });
});

describe("createHarvester -- resync notice (reportDesyncIfNeeded)", () => {
  it("a desynced nack reports once per episode, not once per send", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const notices: string[] = [];
    const harvester = createHarvester(store, { statusPollIntervalMs: 0, onNotice: (_id, message) => notices.push(message) });
    harvester.attach(session(link));

    link.sendCommand("WHEELS_V", [100, 100, 1000]); // #1
    stream.emitData("ack 1 0 none\n");
    link.sendCommand("WHEELS_V", [100, 100, 1000]); // #2
    link.sendCommand("WHEELS_V", [100, 100, 1000]); // #3
    await flush();

    // The robot's own sequence reset below everything pending -- a
    // desync, not a lost frame (protocol's own `AckNackEvent.desynced`).
    stream.emitData("nack 1 0 none\n");
    await flush();
    // A second identical nack in the same episode must not re-notify.
    stream.emitData("nack 1 0 none\n");
    await flush();

    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("resynced automatically");
  });

  it("classification other than robot never sends ID or polls STATUS", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 5 });
    harvester.attach(
      session(link, {
        classification: { type: "relay", role: "RADIOBRIDGE", commonName: "relay", dialect: "colon", evidence: "common-name", program: null, version: null },
      } as Partial<ConnectedSession>),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(stream.writes.some((w) => w.bytes.startsWith("ID"))).toBe(false);
    expect(stream.writes.some((w) => w.bytes.startsWith("STATUS"))).toBe(false);
  });
});

// ---------------------------------------------------------------------
// 018-009: the STATUS poll defers to a foreign unsequenced query (e.g. a
// student's own `send-command ID`) still in flight on the same link --
// bench evidence against the real `torture` mbrelay pool found a
// student's `ID` racing this poll's own `STATUS` merged/dropped by a
// lossy relay hop. See LineLink.ts's own module doc comment,
// "Unsequenced query resend and poll/query serialization", for the full
// rationale.
// ---------------------------------------------------------------------

/** `statusPollIntervalMs`/waits below use 50ms ticks, well clear of
 * `LineLink`'s own write-pacing gap (`DEFAULT_WRITE_PACE_MS`, 10ms) on
 * the *real* scheduler this suite's `connectedLink()` uses -- a shorter
 * interval risked a write already scheduled by a just-fired tick landing
 * a few ms *after* a test captured its "before" baseline, an event-loop
 * race rather than anything the gate itself gets wrong (caught live
 * while writing this suite). */
const POLL_INTERVAL_MS = 50;

function statusWriteCount(stream: FakeByteStream): number {
  return stream.writes.filter((w) => w.bytes.trim().toUpperCase() === "STATUS").length;
}

describe("createHarvester -- STATUS poll defers to a pending foreign query (018-009)", () => {
  it("skips every poll tick (and never counts one as a miss) while link.hasPendingUnsequencedQuery is true", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const setLinkState = vi.spyOn(store, "setLinkState");
    const harvester = createHarvester(store, { statusPollIntervalMs: POLL_INTERVAL_MS, missedPollLimit: 1000 });
    harvester.attach(session(link));
    // Let attach()'s own initial ID probe and first STATUS tick land,
    // then settle both before this test's own scenario begins.
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS + 20));
    stream.emitData("id diffdrive calibration-0.20260913.1 1.20260912.8 vevov\n");
    expect(link.hasPendingUnsequencedQuery).toBe(false);
    const statusCountBeforeForeignQuery = statusWriteCount(stream);

    // Simulate a foreign (student-originated) unsequenced query still in
    // flight on this same link -- e.g. server.ts's send-command dispatch
    // for a non-sequenced verb.
    link.sendUnsequencedQuery("ID");
    expect(link.hasPendingUnsequencedQuery).toBe(true);

    // Several poll intervals elapse while the foreign query is pending --
    // none of them may add a new STATUS write.
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 3));

    expect(statusWriteCount(stream)).toBe(statusCountBeforeForeignQuery);
    // A skipped tick is not a miss -- confirm the watchdog never fired.
    expect(setLinkState.mock.calls.some(([input]) => input.state === "unresponsive")).toBe(false);
  });

  it("resumes polling once the foreign query settles", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: POLL_INTERVAL_MS, missedPollLimit: 1000 });
    harvester.attach(session(link));
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS + 20));
    stream.emitData("id diffdrive calibration-0.20260913.1 1.20260912.8 vevov\n");
    expect(link.hasPendingUnsequencedQuery).toBe(false);
    const statusCountBeforeForeignQuery = statusWriteCount(stream);

    link.sendUnsequencedQuery("ID");
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 2));
    expect(statusWriteCount(stream)).toBe(statusCountBeforeForeignQuery); // still gated

    // The foreign query's own reply arrives -- the gate clears.
    stream.emitData("id diffdrive calibration-0.20260913.1 1.20260912.8 vevov\n");
    expect(link.hasPendingUnsequencedQuery).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 2));
    expect(statusWriteCount(stream)).toBeGreaterThan(statusCountBeforeForeignQuery);
  });
});

// ---------------------------------------------------------------------
// Sprint 019 ticket 003 (SUC-003; issue
// `harvester-has-no-teardown-seam.md`): `HarvesterAttach` previously
// exposed no `stop()` at all, so nothing could clear a session's
// `pollStatus` interval (or make its own `fail()` inert) from outside
// this module. This is the production half of the gap sprint 018's own
// close-gate incident surfaced -- the *test*-teardown half (018-011,
// `afterEach` above) already fixed the symptom in this suite; these
// tests cover the seam itself. Deliberately written so that reverting
// `stop()`'s own body to a no-op (while leaving the method in place)
// makes the first two tests fail -- confirmed locally by temporarily
// changing `createHarvester`'s returned `stop()` to an empty function
// and re-running this file: both "never fires again" assertions failed
// (`stream.writes.length` grew past `writesBeforeStop`, and
// `setLinkStateSpy` recorded an `unresponsive` call), exactly the
// regression this ticket asks for. Restored before committing.
// ---------------------------------------------------------------------
describe("createHarvester -- stop() (sprint 019 ticket 003)", () => {
  it("clears the poll timer and makes fail() inert -- a tick that would otherwise mark the link unresponsive after stop() never touches the store again", async () => {
    const store = seededStore();
    const setLinkStateSpy = vi.spyOn(store, "setLinkState");
    const { link, stream } = await connectedLink(); // never answers STATUS
    // statusPollIntervalMs: 50, missedPollLimit: 2 -- attach()'s own
    // synchronous first pollStatus() call sends the first STATUS
    // (pollMisses stays 0, nothing missed yet); without this ticket's
    // fix, the tick at t ~= 50ms would count one miss and the tick at
    // t ~= 100ms would reach the limit and call fail(). stop() below
    // runs at t ~= 20ms, comfortably before either.
    const harvester = createHarvester(store, { statusPollIntervalMs: 50, missedPollLimit: 2 });
    harvester.attach(session(link));
    // Let attach()'s own initial "ID" then "STATUS" writes actually
    // clear the write pacer's own 10ms-apart chain (LineLink's default
    // pace) before capturing the baseline stop() must hold steady
    // against -- comfortably before the first poll tick at t ~= 50ms.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const writesBeforeStop = stream.writes.length;
    expect(writesBeforeStop).toBeGreaterThan(0);

    harvester.stop();

    // Advance real time past several poll intervals that would otherwise
    // have fired (t ~= 50ms, 100ms, 150ms -- well past when the watchdog
    // would have declared the link dead and written `unresponsive` at
    // the second one). Without stop()'s own clearInterval, this is
    // exactly the window sprint 018's own incident crashed in: a
    // `pollStatus` tick landing after the owner considered this
    // harvester done.
    await new Promise((resolve) => setTimeout(resolve, 170));

    // No further STATUS writes went out -- the interval is actually
    // cleared, not merely made a no-op that still fires forever.
    expect(stream.writes.length).toBe(writesBeforeStop);
    // fail() never ran: the store was never told this link is
    // unresponsive.
    expect(setLinkStateSpy.mock.calls.some(([input]) => input.state === "unresponsive")).toBe(false);
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");
  });

  it("a late link close after stop() never writes to the store either", async () => {
    const store = seededStore();
    const setLinkStateSpy = vi.spyOn(store, "setLinkState");
    const { link, stream } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 0 });
    harvester.attach(session(link));

    harvester.stop();
    stream.emitClose();
    await flush();

    expect(setLinkStateSpy.mock.calls.some(([input]) => input.state === "unresponsive")).toBe(false);
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");
  });

  it("is safe to call even after the store it was built against has already closed -- runtime.ts's own ordering (harvester.stop() before store.close())", async () => {
    const store = seededStore();
    const { link } = await connectedLink(); // never answers STATUS
    const harvester = createHarvester(store, { statusPollIntervalMs: 10, missedPollLimit: 2 });
    harvester.attach(session(link));

    harvester.stop();
    store.close();
    activeStores.delete(store); // already closed -- afterEach must not double-close it

    // The pending pollTimer (had it survived stop()) would have fired
    // inside this window and thrown "database is not open" out of a
    // bare timer callback -- exactly sprint 018's own close-gate
    // incident. Nothing should throw here; vitest fails the run on an
    // uncaught exception from a timer callback exactly the way the
    // original incident did.
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  it("is idempotent -- calling it twice is harmless", async () => {
    const store = seededStore();
    const { link } = await connectedLink();
    const harvester = createHarvester(store, { statusPollIntervalMs: 5 });
    harvester.attach(session(link));

    expect(() => {
      harvester.stop();
      harvester.stop();
    }).not.toThrow();
  });

  it("is harmless to call on a harvester with no session ever attached", () => {
    const store = seededStore();
    const harvester = createHarvester(store);

    expect(() => harvester.stop()).not.toThrow();
  });
});

describe("createHarvester -- STATUS poll switched off per link (statusPollControl)", () => {
  it("sends no STATUS and never trips the watchdog while paused, then polls again once resumed", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const statusPolling = createStatusPollControl();
    statusPolling.setPaused("link-1", true);
    const harvester = createHarvester(store, { statusPollIntervalMs: POLL_INTERVAL_MS, missedPollLimit: 1, statusPolling });
    harvester.attach(session(link));

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 3));

    expect(statusWriteCount(stream)).toBe(0);
    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");

    statusPolling.setPaused("link-1", false);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS + 20));

    expect(statusWriteCount(stream)).toBeGreaterThan(0);
  });

  it("forgets a poll left unanswered before the pause, so resuming does not count it as a miss", async () => {
    const store = seededStore();
    const { link } = await connectedLink();
    const statusPolling = createStatusPollControl();
    const harvester = createHarvester(store, { statusPollIntervalMs: POLL_INTERVAL_MS, missedPollLimit: 2, statusPolling });
    harvester.attach(session(link));
    // attach() has sent one STATUS that nothing answers; one more
    // unanswered tick would reach the limit.
    statusPolling.setPaused("link-1", true);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 2));

    statusPolling.setPaused("link-1", false);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS + 20));

    expect(store.snapshotRows().links.find((l) => l.id === "link-1")?.state).not.toBe("unresponsive");
  });

  it("leaves other links polling", async () => {
    const store = seededStore();
    const { link, stream } = await connectedLink();
    const statusPolling = createStatusPollControl();
    statusPolling.setPaused("some-other-link", true);
    const harvester = createHarvester(store, { statusPollIntervalMs: POLL_INTERVAL_MS, missedPollLimit: 1000, statusPolling });
    harvester.attach(session(link));

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(statusWriteCount(stream)).toBeGreaterThan(0);
  });
});
