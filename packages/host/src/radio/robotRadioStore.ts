import { sendCommandWithReply, type SendCommandWithReplyResult } from "../connect/sessionOps.js";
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

function run(session: ConnectedSession, fields: readonly (string | number)[]): Promise<SendCommandWithReplyResult> {
  return sendCommandWithReply(session, "RUN", fields, RADIO_STORE_REPLY_WINDOW_MS);
}

export async function show(session: ConnectedSession): Promise<RadioStoreResult> {
  return parseRadioStoreReply((await run(session, ["_radioshow"])).reply);
}

export async function set(session: ConnectedSession, channel: number, group: number): Promise<RadioStoreResult> {
  return parseRadioStoreReply((await run(session, ["_radioset", channel, group])).reply);
}

export async function clear(session: ConnectedSession): Promise<RadioStoreResult> {
  return parseRadioStoreReply((await run(session, ["_radioclear"])).reply);
}

export async function reboot(session: ConnectedSession): Promise<void> {
  await run(session, ["_reboot"]);
}
