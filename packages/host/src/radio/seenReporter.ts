import { isMapUnavailable, mapSeen, type MapCaller } from "../mbregistry/channelMap.js";

export const SEEN_REPORT_INTERVAL_MS = 60_000;

export interface SeenReporterDeps {
  client: MapCaller;
  now?: () => number;
  intervalMs?: number;
  onError?: (err: unknown) => void;
}

export interface SeenReporter {
  seen(name: string, channel: number, group: number): void;
}

export function createSeenReporter(deps: SeenReporterDeps): SeenReporter {
  const now = deps.now ?? Date.now;
  const intervalMs = deps.intervalMs ?? SEEN_REPORT_INTERVAL_MS;
  const lastReport = new Map<string, { channel: number; group: number; at: number }>();

  return {
    seen(name, channel, group) {
      const at = now();
      const previous = lastReport.get(name);
      if (previous?.channel === channel && previous.group === group && at - previous.at < intervalMs) {
        return;
      }
      lastReport.set(name, { channel, group, at });
      mapSeen(deps.client, name, channel, group).catch((err: unknown) => {
        if (!isMapUnavailable(err)) deps.onError?.(err);
      });
    },
  };
}
