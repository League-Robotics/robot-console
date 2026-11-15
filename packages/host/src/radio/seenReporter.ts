import { isMapUnavailable, mapSeen, type MapCaller } from "../mbregistry/channelMap.js";

export const SEEN_REPORT_INTERVAL_MS = 60_000;

export interface SeenReporterDeps {
  client: MapCaller;
  now?: () => number;
  intervalMs?: number;
  onError?: (err: unknown) => void;
}

export interface SeenReporter {
  seen(name: string, channel: number): void;
}

export function createSeenReporter(deps: SeenReporterDeps): SeenReporter {
  const now = deps.now ?? Date.now;
  const intervalMs = deps.intervalMs ?? SEEN_REPORT_INTERVAL_MS;
  const lastReport = new Map<string, number>();

  return {
    seen(name, channel) {
      const key = `${name}\u0000${channel}`;
      const at = now();
      const previous = lastReport.get(key);
      if (previous !== undefined && at - previous < intervalMs) {
        return;
      }
      lastReport.set(key, at);
      mapSeen(deps.client, name, channel).catch((err: unknown) => {
        if (!isMapUnavailable(err)) deps.onError?.(err);
      });
    },
  };
}
