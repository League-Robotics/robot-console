import { sendCommand, sendCommandWithReply } from "../connect/sessionOps.js";
import type { ConnectedSession } from "../connect/connector.js";

export const RADIO_STORE_REPLY_WINDOW_MS = 1500;

export type RadioSource = "program" | "stored" | "name";

export interface RadioStoreValues {
  readonly kind: "values";
  readonly ch: number | null;
  readonly grp: number | null;
  readonly stored: boolean;
  readonly useCh: number;
  readonly useGrp: number;
  readonly src: RadioSource;
}

export interface RadioStoreRejected {
  readonly kind: "rejected";
  readonly why: string;
}

export interface RadioStoreUnsupported {
  readonly kind: "unsupported";
}

export type RadioStoreResult = RadioStoreValues | RadioStoreRejected | RadioStoreUnsupported;

function isSource(value: unknown): value is RadioSource {
  return value === "program" || value === "stored" || value === "name";
}

function storedField(record: Record<string, unknown>, key: string): number | null | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function parseValues(record: Record<string, unknown>): RadioStoreValues | undefined {
  const ch = storedField(record, "ch");
  const grp = storedField(record, "grp");
  const { stored, use_ch: useCh, use_grp: useGrp, src } = record;
  if (ch === undefined || grp === undefined) {
    return undefined;
  }
  if ((stored !== 0 && stored !== 1) || !Number.isInteger(useCh) || !Number.isInteger(useGrp) || !isSource(src)) {
    return undefined;
  }
  return { kind: "values", ch, grp, stored: stored === 1, useCh: useCh as number, useGrp: useGrp as number, src };
}

function parseLine(line: string): RadioStoreResult | undefined {
  const text = line.trim();
  if (!text.startsWith("{")) {
    return undefined;
  }
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return undefined;
  }
  const fields = record as Record<string, unknown>;
  if (fields.ev === "radiostore.values") {
    return parseValues(fields);
  }
  if (fields.ev === "radiostore.fail") {
    return { kind: "rejected", why: typeof fields.why === "string" ? fields.why : "unknown" };
  }
  return undefined;
}

export function parseRadioStoreReply(reply: readonly string[]): RadioStoreResult {
  for (const packed of reply) {
    for (const line of packed.split("\n")) {
      const result = parseLine(line);
      if (result) {
        return result;
      }
    }
  }
  return { kind: "unsupported" };
}

// The robot acks a RUN when it accepts it and sends the handler's report
// afterwards, so the reply is awaited past the ack: until a radiostore line,
// a nack, or the window.
function run(session: ConnectedSession, fields: readonly (string | number)[]): Promise<RadioStoreResult> {
  return new Promise<RadioStoreResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: RadioStoreResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      unsubscribeInbound();
      unsubscribeAckNack();
      resolve(result);
    };
    const unsubscribeInbound = session.link.onInboundLine((line: string) => {
      const result = parseRadioStoreReply([line]);
      if (result.kind !== "unsupported") {
        finish(result);
      }
    });
    const unsubscribeAckNack = session.link.onAckNack((event) => {
      if (event.kind === "nack") {
        finish({ kind: "unsupported" });
      }
    });
    try {
      sendCommand(session, "RUN", fields);
    } catch (error) {
      settled = true;
      unsubscribeInbound();
      unsubscribeAckNack();
      reject(error);
      return;
    }
    timer = setTimeout(() => finish({ kind: "unsupported" }), RADIO_STORE_REPLY_WINDOW_MS);
  });
}

export async function show(session: ConnectedSession): Promise<RadioStoreResult> {
  return run(session, ["_radioshow"]);
}

export async function set(session: ConnectedSession, channel: number, group: number): Promise<RadioStoreResult> {
  return run(session, ["_radioset", channel, group]);
}

export async function clear(session: ConnectedSession): Promise<RadioStoreResult> {
  return run(session, ["_radioclear"]);
}

export async function reboot(session: ConnectedSession): Promise<void> {
  await sendCommandWithReply(session, "RUN", ["_reboot"], RADIO_STORE_REPLY_WINDOW_MS);
}
