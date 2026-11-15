import { buildEchoOffLine, buildRadioSendLine } from "@robot-console/protocol";
import type { RelayLeaseRevocation } from "../connect/relayLeaseRevocation.js";
import { LineReassembler } from "../link/lineStream.js";
import type { MbregistryResettableStream } from "../link/adapters/mbregistryStream.js";
import { RelayHandshakeError, setChannelGroupTransient, type RelayLinkIO } from "../link/RelayCommandPlane.js";
import { realScheduler, type Scheduler } from "../link/pacing.js";
import { MbregistryError } from "../mbregistry/client.js";
import {
  channelsReport,
  channelsScores,
  isMapUnavailable,
  type ChannelReport,
  type MapCaller,
} from "../mbregistry/channelMap.js";
import type { Store } from "../store/index.js";
import { surveyOrder } from "./surveyOrder.js";

export const SURVEY_GROUP = 77;
export const SURVEY_MIN_CHANNEL = 11;
export const SURVEY_MAX_CHANNEL = 83;

const SWEEP_LEASE_OWNER = "sweep";

export interface SurveyLeases {
  acquire(relay: string): Promise<boolean>;
  release(relay: string): void;
}

export type SurveyStatus = "idle" | "running" | "stopping";

export interface SurveyChannelResult {
  channel: number;
  outcome: "measured" | "skipped";
  lossPct: number | null;
  pollsSent: number;
  pollsLost: number;
}

export interface SurveyState {
  status: SurveyStatus;
  relayA: string | null;
  relayB: string | null;
  runId: string | null;
  channel: number | null;
  total: number;
  results: SurveyChannelResult[];
  held: number;
  error: string | null;
  notice: string | null;
}

export interface SurveyDeps {
  client: MapCaller;
  openStream(relay: string): MbregistryResettableStream;
  leases: SurveyLeases;
  scheduler?: Scheduler;
  newRunId?: () => string;
  pings?: number;
  pingPaceMs?: number;
  tailMs?: number;
  tuneTimeoutMs?: number;
}

export interface Survey {
  start(request: { relayA: string; relayB: string }): Promise<SurveyState>;
  stop(): Promise<void>;
  state(): SurveyState;
  onChange(listener: (state: SurveyState) => void): () => void;
}

const IDLE: SurveyState = {
  status: "idle",
  relayA: null,
  relayB: null,
  runId: null,
  channel: null,
  total: 0,
  results: [],
  held: 0,
  error: null,
  notice: null,
};

interface Bridge {
  relay: string;
  stream: MbregistryResettableStream;
  io: RelayLinkIO;
  opened: boolean;
  closed: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function writeAsync(stream: MbregistryResettableStream, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(line, (err) => (err ? reject(err) : resolve()));
  });
}

export function createSurvey(deps: SurveyDeps): Survey {
  const scheduler = deps.scheduler ?? realScheduler;
  const newRunId = deps.newRunId ?? (() => Date.now().toString(36));
  const pings = deps.pings ?? 25;
  const pingPaceMs = deps.pingPaceMs ?? 25;
  const tailMs = deps.tailMs ?? 400;
  const tuneTimeoutMs = deps.tuneTimeoutMs ?? 1000;
  const listeners = new Set<(state: SurveyState) => void>();

  let current: SurveyState = IDLE;
  let running: Promise<SurveyState> | undefined;
  let stopRequested = false;

  function update(patch: Partial<SurveyState>): void {
    current = { ...current, ...patch };
    const snapshot = state();
    for (const listener of [...listeners]) listener(snapshot);
  }

  function state(): SurveyState {
    return { ...current, results: [...current.results] };
  }

  function makeBridge(relay: string, onFatal: (err: Error) => void): Bridge {
    const stream = deps.openStream(relay);
    const reassembler = new LineReassembler();
    const subscribers = new Set<(line: string) => void>();
    const bridge: Bridge = {
      relay,
      stream,
      opened: false,
      closed: false,
      io: {
        write: (line) => {
          stream.write(line, (err) => {
            if (err) onFatal(err);
          });
        },
        subscribe: (listener) => {
          subscribers.add(listener);
          return () => subscribers.delete(listener);
        },
      },
    };
    stream.on("data", (chunk) => {
      for (const line of reassembler.push(chunk)) {
        for (const subscriber of [...subscribers]) subscriber(line);
      }
    });
    stream.on("error", (err) => {
      if (!bridge.closed) onFatal(err);
    });
    stream.on("close", () => {
      if (!bridge.closed) onFatal(new Error(`bridge ${relay} dropped`));
    });
    return bridge;
  }

  async function run(relayA: string, relayB: string): Promise<SurveyState> {
    const control = new AbortController();
    const fail = (err: Error): void => {
      if (!control.signal.aborted) control.abort(err);
    };
    const check = (): void => {
      if (control.signal.aborted) throw control.signal.reason as Error;
    };
    const leased: string[] = [];
    const bridges: Bridge[] = [];
    let bridgeB: Bridge | undefined;
    const held = new Map<number, ChannelReport>();

    try {
      const scores = await channelsScores(deps.client);
      const channels = surveyOrder(
        scores.scores.filter((s) => s.channel >= SURVEY_MIN_CHANNEL && s.channel <= SURVEY_MAX_CHANNEL),
      );
      update({ total: channels.length });

      for (const relay of [relayA, relayB]) {
        if (!(await deps.leases.acquire(relay))) throw new Error(`relay ${relay} is in use`);
        leased.push(relay);
      }
      const a = makeBridge(relayA, fail);
      const b = makeBridge(relayB, fail);
      bridges.push(a, b);
      bridgeB = b;
      for (const bridge of bridges) {
        await bridge.stream.open(control.signal);
        bridge.opened = true;
      }

      const runId = newRunId();
      update({ runId });
      const retryHeld = async (): Promise<void> => {
        for (const [channel, report] of [...held]) {
          if (await sendReport(report)) held.delete(channel);
        }
        update({ held: held.size });
      };
      const sendReport = async (report: ChannelReport): Promise<boolean> => {
        try {
          await channelsReport(deps.client, report);
          return true;
        } catch (err) {
          if (err instanceof MbregistryError && err.code === "invalid_request") return false;
          if (isMapUnavailable(err)) throw new Error("this registry has no channel map");
          throw err;
        }
      };

      for (const channel of channels) {
        if (stopRequested) break;
        check();
        update({ channel });
        const result = await measureChannel(a, b, runId, channel, control.signal, () => stopRequested, check);
        if (result === "stopped") break;
        if (result === "skipped") {
          update({
            results: [
              ...current.results,
              { channel, outcome: "skipped", lossPct: null, pollsSent: 0, pollsLost: 0 },
            ],
          });
          await retryHeld();
          continue;
        }
        const report: ChannelReport = {
          channel,
          lossPct: result.lossPct,
          pollsSent: pings,
          pollsLost: result.lost,
          windowS: (pings * pingPaceMs + tailMs) / 1000,
          relay: relayA,
          ...(scores.networkMac !== null ? { networkMac: scores.networkMac } : {}),
          reportId: `${runId}-${channel}`,
        };
        update({
          results: [
            ...current.results,
            { channel, outcome: "measured", lossPct: result.lossPct, pollsSent: pings, pollsLost: result.lost },
          ],
        });
        await retryHeld();
        if (!(await sendReport(report))) held.set(channel, report);
        update({ held: held.size });
      }
      if (!stopRequested) {
        await retryHeld();
        if (held.size > 0) {
          update({ notice: `${held.size} measurement(s) were not stored: the registry does not know this network` });
        }
      }
    } catch (err) {
      update({ error: errorMessage(err) });
    } finally {
      await cleanup(bridges, bridgeB, leased);
      update({ status: "idle", channel: null });
    }
    return state();
  }

  async function measureChannel(
    a: Bridge,
    b: Bridge,
    runId: string,
    channel: number,
    signal: AbortSignal,
    stopped: () => boolean,
    check: () => void,
  ): Promise<{ lossPct: number; lost: number } | "skipped" | "stopped"> {
    for (const bridge of [a, b]) {
      try {
        await setChannelGroupTransient(channel, SURVEY_GROUP, {
          ...bridge.io,
          timeoutMs: tuneTimeoutMs,
          scheduler,
          signal,
        });
      } catch (err) {
        if (err instanceof RelayHandshakeError && !signal.aborted) return "skipped";
        throw err;
      }
    }
    check();
    if (stopped()) return "stopped";
    await writeAsync(b.stream, "!ECHO ON\n");

    const prefix = `sv${runId}.${channel}.`;
    const seen = new Set<string>();
    const unsubscribe = a.io.subscribe((line) => {
      const m = /^<\s?(\S+)/.exec(line.trim());
      if (m && m[1]!.startsWith(prefix)) seen.add(m[1]!);
    });
    try {
      for (let n = 0; n < pings; n++) {
        if (stopped()) return "stopped";
        check();
        await writeAsync(a.stream, buildRadioSendLine(`${prefix}${n}`));
        await scheduler.delay(pingPaceMs);
      }
      await scheduler.delay(tailMs);
      check();
    } finally {
      unsubscribe();
    }
    if (stopped()) return "stopped";
    const lost = pings - seen.size;
    return { lossPct: Math.round((lost / pings) * 1000) / 10, lost };
  }

  async function cleanup(bridges: Bridge[], bridgeB: Bridge | undefined, leased: string[]): Promise<void> {
    if (bridgeB?.opened) {
      try {
        await writeAsync(bridgeB.stream, buildEchoOffLine());
      } catch {
        // best effort
      }
    }
    for (const bridge of bridges) {
      if (!bridge.opened) continue;
      try {
        await bridge.stream.sendBreak();
      } catch {
        // best effort
      }
    }
    for (const bridge of bridges) {
      bridge.closed = true;
      try {
        await bridge.stream.close();
      } catch {
        // best effort
      }
    }
    for (const relay of leased) {
      try {
        deps.leases.release(relay);
      } catch {
        // best effort
      }
    }
  }

  return {
    start({ relayA, relayB }) {
      if (running !== undefined) return Promise.reject(new Error("a survey is already running"));
      stopRequested = false;
      current = { ...IDLE, relayA, relayB };
      update({ status: "running" });
      const done = run(relayA, relayB).finally(() => {
        running = undefined;
      });
      running = done;
      return done;
    },
    async stop() {
      if (running === undefined) return;
      stopRequested = true;
      update({ status: "stopping" });
      await running;
    },
    state,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export interface StoreLeaseOptions {
  scheduler?: Scheduler;
  now?: () => number;
  maxWaitMs?: number;
  pollMs?: number;
}

export function storeSurveyLeases(
  store: Pick<Store, "acquireRelayLease" | "releaseRelayLease" | "reconcilerRows">,
  revocation: RelayLeaseRevocation | undefined,
  owner: string,
  options: StoreLeaseOptions = {},
): SurveyLeases {
  const scheduler = options.scheduler ?? realScheduler;
  const now = options.now ?? Date.now;
  const maxWaitMs = options.maxWaitMs ?? 1500;
  const pollMs = options.pollMs ?? 25;
  return {
    async acquire(relay) {
      if (store.acquireRelayLease(relay, owner, now())) return true;
      const holder = store.reconcilerRows().relayLeases.find((lease) => lease.relayLinkId === relay)?.owner;
      if (holder !== SWEEP_LEASE_OWNER || revocation === undefined) return false;
      revocation.get(relay)?.abort(new Error(`survey takeover of relay "${relay}"`));
      const deadline = now() + maxWaitMs;
      for (;;) {
        if (store.acquireRelayLease(relay, owner, now())) return true;
        if (now() >= deadline) return false;
        await scheduler.delay(pollMs);
      }
    },
    release(relay) {
      store.releaseRelayLease(relay, owner);
    },
  };
}
