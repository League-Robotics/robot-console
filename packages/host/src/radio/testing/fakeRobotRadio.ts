import type { ConnectedSession } from "../../connect/connector.js";
import type { RadioSource } from "../robotRadioStore.js";

export type FakeRobotMode = "supported" | "silent" | "nack";

export interface FakeRobotRadioOptions {
  readonly mode?: FakeRobotMode;
  readonly useCh?: number;
  readonly useGrp?: number;
  readonly src?: RadioSource;
  readonly stored?: { readonly ch: number; readonly grp: number };
  readonly noise?: readonly string[];
}

export interface FakeRobotRadio {
  readonly session: ConnectedSession;
  readonly sent: string[];
  readonly stored: () => { ch: number; grp: number } | null;
  readonly inUse: () => { ch: number; grp: number; src: RadioSource };
  readonly rebooted: () => number;
}

export function createFakeRobotRadio(options: FakeRobotRadioOptions = {}): FakeRobotRadio {
  const mode = options.mode ?? "supported";
  const noise = options.noise ?? [];
  let stored: { ch: number; grp: number } | null = options.stored ? { ...options.stored } : null;
  let inUse = { ch: options.useCh ?? 12, grp: options.useGrp ?? 30, src: options.src ?? ("name" as RadioSource) };
  let reboots = 0;
  let seq = 0;
  const sent: string[] = [];
  const inbound = new Set<(line: string) => void>();
  const acks = new Set<(event: { kind: "ack" | "nack"; n: number }) => void>();

  const values = (): string =>
    JSON.stringify({
      ev: "radiostore.values",
      ...(stored ? { ch: stored.ch, grp: stored.grp } : {}),
      stored: stored ? 1 : 0,
      use_ch: inUse.ch,
      use_grp: inUse.grp,
      src: inUse.src,
    });
  const fail = (why: string): string => JSON.stringify({ ev: "radiostore.fail", why });

  function handle(fields: readonly (string | number)[]): string | undefined {
    const [name, ...args] = fields.map(String);
    if (name === "_radioshow") {
      return values();
    }
    if (name === "_radioclear") {
      stored = null;
      return values();
    }
    if (name === "_radioset") {
      const numbers = args.map((arg) => (/^-?\d+$/.test(arg) ? Number(arg) : NaN));
      if (numbers.length !== 2 || numbers.some(Number.isNaN)) {
        return fail("args");
      }
      const [ch, grp] = numbers as [number, number];
      if (ch < 0 || ch > 83 || grp < 0 || grp > 255) {
        return fail("range");
      }
      stored = { ch, grp };
      return values();
    }
    if (name === "_reboot") {
      reboots += 1;
      inUse = stored ? { ...stored, src: "stored" } : { ...inUse, src: "name" };
      return undefined;
    }
    return undefined;
  }

  function sendCommand(verb: string, fields: readonly (string | number)[]): string {
    seq += 1;
    const n = seq;
    const line = `${verb} ${fields.join(" ")} #${n}\n`;
    sent.push(line.trimEnd());
    if (mode === "silent") {
      return line;
    }
    if (mode === "nack") {
      acks.forEach((listener) => listener({ kind: "nack", n }));
      return line;
    }
    for (const text of noise) {
      inbound.forEach((listener) => listener(text));
    }
    const reply = handle(fields);
    acks.forEach((listener) => listener({ kind: "ack", n }));
    if (reply !== undefined) {
      queueMicrotask(() => inbound.forEach((listener) => listener(reply)));
    }
    return line;
  }

  const link = {
    sendCommand,
    sendUnsequencedQuery: sendCommand,
    onInboundLine: (listener: (line: string) => void) => {
      inbound.add(listener);
      return () => inbound.delete(listener);
    },
    onAckNack: (listener: (event: { kind: "ack" | "nack"; n: number }) => void) => {
      acks.add(listener);
      return () => acks.delete(listener);
    },
  };

  return {
    session: { linkId: "fake-robot", deviceId: 1, transport: "usb", link, classification: { type: "robot" } } as unknown as ConnectedSession,
    sent,
    stored: () => (stored ? { ...stored } : null),
    inUse: () => ({ ...inUse }),
    rebooted: () => reboots,
  };
}
