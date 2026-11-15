import { PassThrough } from "node:stream";
import type * as net from "node:net";
import { MbregistryError, type MbregistryClient } from "../client.js";

export interface DelayedReleaseRegistry {
  client: MbregistryClient;
  /** Marks `uid` as held by `label`; it frees `releaseMs` after the first request that finds it held. */
  hold(uid: string, label: string, releaseMs: number): void;
  streamCalls: number;
  isHeld(uid: string): boolean;
}

/** A fake registry whose `stream` refuses with `locked` (holder carried in
 * `details`, as the real client does) until a held lock's release lands. */
export function delayedReleaseRegistry(): DelayedReleaseRegistry {
  const held = new Map<string, { label: string; releaseMs: number; timer?: NodeJS.Timeout }>();
  const registry: DelayedReleaseRegistry = {
    streamCalls: 0,
    isHeld: (uid) => held.has(uid),
    hold: (uid, label, releaseMs) => {
      held.set(uid, { label, releaseMs });
    },
    client: {
      async stream(uid: string, kind: string, _endpoint?: unknown, label?: string) {
        registry.streamCalls++;
        const current = held.get(uid);
        if (current !== undefined) {
          current.timer ??= setTimeout(() => held.delete(uid), current.releaseMs);
          throw new MbregistryError(`in use by ${current.label}`, "locked", {
            ok: false,
            code: "locked",
            holder: { kind, label: current.label, since: Date.now() / 1000 },
          });
        }
        held.set(uid, { label: label ?? "", releaseMs: 0 });
        const socket = new PassThrough() as unknown as net.Socket;
        return { socket, leftover: Buffer.alloc(0), unlockAndClose: () => held.delete(uid) };
      },
    } as unknown as MbregistryClient,
  };
  return registry;
}
