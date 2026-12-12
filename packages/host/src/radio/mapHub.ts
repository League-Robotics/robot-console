import { isMapRowEvent, type MapRowEvent, type MbregistryClient } from "../mbregistry/client.js";
import {
  channelsScores,
  isMapUnavailable,
  mapList,
  type MapListRow,
} from "../mbregistry/channelMap.js";
import type { RadioHint } from "./dialAddresses.js";
import type { ChannelScore, RadioMap, RadioMapRobot } from "./radioWire.js";

export type { RadioMap, RadioMapRobot };

export interface MapHub {
  start(): void;
  stop(): void;
  get(): RadioMap;
  /** Last-heard and reserved addresses of every robot the map knows. */
  hints(): ReadonlyMap<string, RadioHint>;
  refresh(): Promise<void>;
  refreshScores(): Promise<void>;
  onChange(listener: (map: RadioMap) => void): () => void;
}

export interface MapHubDeps {
  client: Pick<MbregistryClient, "call" | "watch"> & Partial<Pick<MbregistryClient, "reconnect">>;
  sleep?: (ms: number) => Promise<void>;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
}

const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export function createMapHub(deps: MapHubDeps): MapHub {
  const client = deps.client;
  const sleep = deps.sleep ?? defaultSleep;
  const minMs = deps.reconnectMinMs ?? RECONNECT_MIN_MS;
  const maxMs = deps.reconnectMaxMs ?? RECONNECT_MAX_MS;
  const listeners = new Set<(map: RadioMap) => void>();

  let available = true;
  let networkMac: string | null = null;
  let scores: ChannelScore[] = [];
  const rows = new Map<string, MapListRow>();
  let started = false;
  let stopped = false;
  let rowReload: Promise<void> | undefined;
  let scoreReload: Promise<void> | undefined;

  function get(): RadioMap {
    const lossByChannel = new Map<number, number | null>();
    for (const s of scores) lossByChannel.set(s.channel, s.score);
    const robots: RadioMapRobot[] = [];
    for (const row of rows.values()) {
      if (row.kind === "none") continue;
      robots.push({
        name: row.name,
        channel: row.channel,
        kind: row.kind,
        conflict: row.conflict,
        mismatch: row.mismatch,
        lossPct: row.channel === null ? null : (lossByChannel.get(row.channel) ?? null),
      });
    }
    robots.sort((a, b) => a.name.localeCompare(b.name));
    return { available, networkMac, scores: scores.map((s) => ({ ...s })), robots };
  }

  function hints(): ReadonlyMap<string, RadioHint> {
    const found = new Map<string, RadioHint>();
    for (const row of rows.values()) {
      found.set(row.name, {
        seen: row.seen_channel === null ? null : { channel: row.seen_channel, group: row.seen_group ?? null },
        reserved: row.kind === "reserved" && row.channel !== null ? { channel: row.channel, group: row.radio_group ?? null } : null,
      });
    }
    return found;
  }

  function notify(): void {
    const map = get();
    for (const listener of [...listeners]) listener(map);
  }

  function markUnavailable(): void {
    available = false;
    networkMac = null;
    scores = [];
    rows.clear();
  }

  async function loadRows(): Promise<void> {
    const list = await mapList(client);
    rows.clear();
    for (const row of list) rows.set(row.name, row);
    available = true;
  }

  async function loadScores(): Promise<void> {
    const result = await channelsScores(client);
    networkMac = result.networkMac;
    scores = result.scores;
    available = true;
  }

  async function reload(parts: Array<() => Promise<void>>): Promise<void> {
    try {
      await Promise.all(parts.map((part) => part()));
    } catch (err) {
      if (!isMapUnavailable(err)) throw err;
      markUnavailable();
    }
    notify();
  }

  function refresh(): Promise<void> {
    rowReload ??= reload([loadRows, loadScores]).finally(() => {
      rowReload = undefined;
    });
    return rowReload;
  }

  function refreshScores(): Promise<void> {
    scoreReload ??= reload([loadScores]).finally(() => {
      scoreReload = undefined;
    });
    return scoreReload;
  }

  function applyRowEvent(event: MapRowEvent): void {
    if (!available) return;
    const previous = rows.get(event.name);
    const next: MapListRow = {
      name: event.name,
      channel: event.channel,
      kind: event.kind,
      owner_host: (event.owner_host as string | null | undefined) ?? previous?.owner_host ?? null,
      set_at: (event.set_at as number | undefined) ?? previous?.set_at ?? 0,
      last_seen: (event.last_seen as number | undefined) ?? previous?.last_seen ?? 0,
      seen_channel: (event.seen_channel as number | null | undefined) ?? previous?.seen_channel ?? null,
      version_ts: (event.version_ts as number | undefined) ?? previous?.version_ts ?? 0,
      version_host: (event.version_host as string | undefined) ?? previous?.version_host ?? event.host,
      radio_group: (event.radio_group as number | null | undefined) ?? null,
      seen_group: (event.seen_group as number | null | undefined) ?? null,
      conflict: event.conflict === true,
      mismatch: event.mismatch === true,
    };
    rows.set(event.name, next);
    notify();
    const partnersMayChange = next.conflict || [...rows.values()].some((r) => r.name !== next.name && r.conflict);
    if (partnersMayChange) void refresh().catch(() => {});
  }

  async function run(): Promise<void> {
    let delayMs = minMs;
    try {
      await refresh();
    } catch {
      // retried after the next reconnect
    }
    for (;;) {
      try {
        for await (const event of client.watch()) {
          if (stopped) return;
          if (isMapRowEvent(event)) applyRowEvent(event);
        }
      } catch {
        // the connection ended; reconnect below
      }
      if (stopped || client.reconnect === undefined) return;
      await sleep(delayMs);
      if (stopped) return;
      try {
        await refresh();
        delayMs = minMs;
      } catch {
        try {
          await client.reconnect();
          await refresh();
          delayMs = minMs;
        } catch {
          delayMs = Math.min(delayMs * 2, maxMs);
        }
      }
    }
  }

  return {
    start() {
      if (started) return;
      started = true;
      void run();
    },
    stop() {
      stopped = true;
    },
    get,
    hints,
    refresh,
    refreshScores,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
