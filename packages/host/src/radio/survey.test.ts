import { describe, expect, it } from "vitest";
import { MbregistryError, type MbregistryClient } from "../mbregistry/client.js";
import type { MbregistryResettableStream } from "../link/adapters/mbregistryStream.js";
import { createSurvey, storeSurveyLeases, type SurveyDeps, type SurveyLeases, type SurveyState } from "./survey.js";

class Air {
  bridges = new Map<string, FakeBridge>();
  lossByChannel = new Map<number, number>();
  failTune = new Map<string, Set<number>>();
}

class FakeBridge implements MbregistryResettableStream {
  received: string[] = [];
  channel = 0;
  echo = false;
  closed = false;
  broke = false;
  writeError: Error | undefined;
  onWrite: ((line: string, count: number) => void) | undefined;
  private data: Array<(chunk: Buffer | string) => void> = [];
  private closers: Array<() => void> = [];
  private errors: Array<(err: Error) => void> = [];
  private sent = 0;

  constructor(readonly name: string, readonly air: Air) {
    air.bridges.set(name, this);
  }

  async open(): Promise<void> {}
  emit(text: string): void {
    queueMicrotask(() => {
      for (const l of this.data) l(text);
    });
  }
  drop(): void {
    for (const l of this.closers) l();
  }
  write(line: string, cb: (err?: Error | null) => void): void {
    if (this.writeError !== undefined && line.startsWith("> ")) {
      cb(this.writeError);
      return;
    }
    this.received.push(line);
    this.sent++;
    this.onWrite?.(line, this.sent);
    const cgt = /^!CGT (\d+) (\d+)/.exec(line);
    if (cgt) {
      const ch = Number(cgt[1]);
      if (!this.air.failTune.get(this.name)?.has(ch)) {
        this.channel = ch;
        this.emit(`# channel: ${cgt[1]} group: ${cgt[2]} mode: RAW250 power: 7\n`);
      }
    } else if (line === "!ECHO ON\n") this.echo = true;
    else if (line === "!ECHO OFF\n") this.echo = false;
    else if (line.startsWith("> ")) this.deliver(line.slice(2).trim());
    cb(null);
  }
  private deliver(tag: string): void {
    const peer = [...this.air.bridges.values()].find((b) => b !== this);
    if (!peer || !peer.echo || peer.channel !== this.channel) return;
    const loss = this.air.lossByChannel.get(this.channel) ?? 0;
    const n = Number(tag.split(".").pop());
    if (n < loss) return;
    this.emit(`< ${tag}\n`);
  }
  on(event: string, listener: never): void {
    if (event === "data") this.data.push(listener);
    else if (event === "close") this.closers.push(listener);
    else this.errors.push(listener);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  async sendBreak(): Promise<void> {
    this.broke = true;
  }
  async setDtr(): Promise<void> {}
  async setRts(): Promise<void> {}
}

interface Rig {
  survey: ReturnType<typeof createSurvey>;
  air: Air;
  a: FakeBridge;
  b: FakeBridge;
  reports: Array<Record<string, unknown>>;
  leased: Set<string>;
  states: SurveyState[];
  callLog: Array<Record<string, unknown>>;
}

function rig(opts: {
  channels?: number[];
  reportError?: (op: Record<string, unknown>, attempt: number) => Error | undefined;
  leaseRefuse?: string;
} = {}): Rig {
  const air = new Air();
  const a = new FakeBridge("A", air);
  const b = new FakeBridge("B", air);
  const reports: Array<Record<string, unknown>> = [];
  const callLog: Array<Record<string, unknown>> = [];
  const leased = new Set<string>();
  let attempt = 0;
  const client = {
    async call(op: Record<string, unknown>) {
      callLog.push(op);
      if (op.op === "channels_scores") {
        return {
          network_mac: "aa:bb",
          scores: [5, ...(opts.channels ?? [11, 12, 13, 14, 15])].map((channel) => ({
            channel,
            score: null,
            reports: 0,
            newest: null,
            occupant: null,
          })),
        };
      }
      attempt++;
      const err = opts.reportError?.(op, attempt);
      if (err) throw err;
      reports.push(op);
      return { stored: true, report: {} };
    },
  } as unknown as MbregistryClient;
  const leases: SurveyLeases = {
    async acquire(relay) {
      if (relay === opts.leaseRefuse) return false;
      leased.add(relay);
      return true;
    },
    release(relay) {
      leased.delete(relay);
    },
  };
  const deps: SurveyDeps = {
    client,
    openStream: (relay) => (relay === "A" ? a : b),
    leases,
    scheduler: { delay: () => new Promise((resolve) => setTimeout(resolve, 0)) },
    newRunId: () => "r1",
    pings: 5,
    tuneTimeoutMs: 20,
  };
  const survey = createSurvey(deps);
  const states: SurveyState[] = [];
  survey.onChange((s) => states.push(s));
  return { survey, air, a, b, reports, leased, states, callLog };
}

function expectCleanExit(r: Rig): void {
  expect(r.a.closed).toBe(true);
  expect(r.b.closed).toBe(true);
  expect(r.b.received.at(-1)).toBe("!ECHO OFF\n");
  expect(r.b.echo).toBe(false);
  expect(r.leased.size).toBe(0);
  expect(r.survey.state().status).toBe("idle");
}

describe("survey", () => {
  it("measures every channel in bisection order with the expected loss", async () => {
    const r = rig();
    r.air.lossByChannel.set(13, 2);
    r.air.lossByChannel.set(15, 5);
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.results.map((x) => x.channel)).toEqual([11, 15, 13, 12, 14]);
    expect(final.results.map((x) => x.pollsLost)).toEqual([0, 5, 2, 0, 0]);
    expect(final.results.map((x) => x.lossPct)).toEqual([0, 100, 40, 0, 0]);
    expect(r.reports.map((x) => [x.channel, x.polls_lost, x.polls_sent, x.report_id, x.relay, x.network_mac])).toEqual([
      [11, 0, 5, "r1-11", "A", "aa:bb"],
      [15, 5, 5, "r1-15", "A", "aa:bb"],
      [13, 2, 5, "r1-13", "A", "aa:bb"],
      [12, 0, 5, "r1-12", "A", "aa:bb"],
      [14, 0, 5, "r1-14", "A", "aa:bb"],
    ]);
    expect(final.error).toBeNull();
    expectCleanExit(r);
  });

  it("never sends !CG and tunes both bridges to the survey group", async () => {
    const r = rig({ channels: [11, 12] });
    await r.survey.start({ relayA: "A", relayB: "B" });
    for (const bridge of [r.a, r.b]) {
      expect(bridge.received.some((l) => l.startsWith("!CG "))).toBe(false);
      expect(bridge.received.filter((l) => l.startsWith("!CGT "))).toEqual(["!CGT 11 77\n", "!CGT 12 77\n"]);
    }
  });

  it("skips a channel where B does not confirm the tune, without reporting it", async () => {
    const r = rig({ channels: [11, 12, 13] });
    r.air.failTune.set("B", new Set([13]));
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.results.find((x) => x.channel === 13)?.outcome).toBe("skipped");
    expect(r.reports.map((x) => x.channel)).toEqual([11, 12]);
    expectCleanExit(r);
  });

  it("refuses a second start and notifies listeners", async () => {
    const r = rig({ channels: [11] });
    const first = r.survey.start({ relayA: "A", relayB: "B" });
    await expect(r.survey.start({ relayA: "A", relayB: "B" })).rejects.toThrow(/already running/);
    await first;
    expect(r.states[0]?.status).toBe("running");
    expect(r.states.some((s) => s.channel === 11)).toBe(true);
    expect(r.states.at(-1)?.status).toBe("idle");
    await expect(r.survey.start({ relayA: "A", relayB: "B" })).resolves.toBeDefined();
  });

  it("stop() mid-channel ends the run, leaves the channel unreported, and releases everything", async () => {
    const r = rig({ channels: [11, 12, 13] });
    r.a.onWrite = (line, count) => {
      if (line.startsWith("> ") && count > 3) void r.survey.stop();
    };
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.results.length).toBeLessThan(3);
    expect(final.error).toBeNull();
    expectCleanExit(r);
  });

  it("a write error on A ends the run with an error and releases everything", async () => {
    const r = rig({ channels: [11, 12] });
    r.a.onWrite = (line) => {
      if (line.startsWith("> ")) r.a.writeError = new Error("pipe broke");
    };
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.error).toMatch(/pipe broke/);
    expectCleanExit(r);
  });

  it("a refused channels_report ends the run and releases everything", async () => {
    const r = rig({
      channels: [11, 12],
      reportError: (op) =>
        op.op === "channels_report" ? new MbregistryError("refused", "bad_report", { ok: false, code: "bad_report" }) : undefined,
    });
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.error).toMatch(/refused/);
    expectCleanExit(r);
  });

  it("a missing channel map ends the run with a plain error", async () => {
    const r = rig({
      channels: [11],
      reportError: (op) =>
        op.op === "channels_report" ? new MbregistryError("x", "no_channel_map", { ok: false, code: "no_channel_map" }) : undefined,
    });
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.error).toBe("this registry has no channel map");
    expectCleanExit(r);
  });

  it("a bridge dropping mid-run ends the run and releases everything", async () => {
    const r = rig({ channels: [11, 12] });
    r.a.onWrite = (line, count) => {
      if (line.startsWith("> ") && count > 3) r.b.drop();
    };
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.error).toMatch(/dropped/);
    expectCleanExit(r);
  });

  it("a lease that cannot be taken ends the run and releases the other lease", async () => {
    const r = rig({ leaseRefuse: "B" });
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.error).toMatch(/in use/);
    expect(r.leased.size).toBe(0);
    expect(r.a.received).toEqual([]);
  });

  it("holds a report refused as an unknown network, retries it with the same report_id, and gives a notice", async () => {
    let refused = 0;
    const r = rig({
      channels: [11, 12],
      reportError: (op) => {
        if (op.op === "channels_report" && op.channel === 11 && refused < 2) {
          refused++;
          return new MbregistryError("unknown network", "invalid_request", { ok: false, code: "invalid_request" });
        }
        return undefined;
      },
    });
    const final = await r.survey.start({ relayA: "A", relayB: "B" });
    expect(final.held).toBe(0);
    const stored11 = r.reports.filter((x) => x.channel === 11);
    expect(stored11.map((x) => x.report_id)).toEqual(["r1-11"]);
    expect(final.notice).toBeNull();

    const r2 = rig({
      channels: [11],
      reportError: (op) =>
        op.op === "channels_report"
          ? new MbregistryError("unknown network", "invalid_request", { ok: false, code: "invalid_request" })
          : undefined,
    });
    const final2 = await r2.survey.start({ relayA: "A", relayB: "B" });
    expect(final2.held).toBe(1);
    expect(final2.notice).toMatch(/not stored/);
    expect(final2.error).toBeNull();
    const attempts = r2.callLog.filter((x) => x.op === "channels_report");
    expect(new Set(attempts.map((x) => x.report_id))).toEqual(new Set(["r1-11"]));
    expectCleanExit(r2);
  });
});

describe("storeSurveyLeases", () => {
  function fakeStore(initial: Record<string, string>) {
    const owners = new Map(Object.entries(initial));
    return {
      owners,
      acquireRelayLease: (relay: string, owner: string) => {
        if (owners.has(relay) && owners.get(relay) !== owner) return false;
        owners.set(relay, owner);
        return true;
      },
      releaseRelayLease: (relay: string, owner: string) => owners.get(relay) === owner && owners.delete(relay),
      reconcilerRows: () => ({
        relayLeases: [...owners].map(([relayLinkId, owner]) => ({ relayLinkId, owner })),
      }),
    };
  }

  it("takes a lease held by the sweeper after revoking its pass, and refuses any other holder", async () => {
    const store = fakeStore({ r1: "sweep", r2: "session:x" });
    const controller = new AbortController();
    const revocation = {
      register() {},
      clear() {},
      get: (id: string) => {
        if (id === "r1") {
          controller.signal.addEventListener("abort", () => store.owners.delete("r1"));
          return controller;
        }
        return undefined;
      },
    };
    const leases = storeSurveyLeases(store as never, revocation, "console", {
      scheduler: { delay: () => Promise.resolve() },
      maxWaitMs: 50,
    });
    expect(await leases.acquire("r1")).toBe(true);
    expect(store.owners.get("r1")).toBe("console");
    expect(await leases.acquire("r2")).toBe(false);
    leases.release("r1");
    expect(store.owners.has("r1")).toBe(false);
  });
});
