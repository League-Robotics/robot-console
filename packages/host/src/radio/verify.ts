import type { ConnectedSession } from "../connect/connector.js";
import { radioGroupForName } from "./assign.js";
import { show } from "./robotRadioStore.js";
import type { RadioMap, RadioMismatch, RadioVerifyStatus } from "./radioWire.js";

export interface VerifyOutcome {
  status: RadioVerifyStatus;
  mismatch?: RadioMismatch;
}

export interface VerifyRequest {
  deviceId: number;
  name: string;
  session: ConnectedSession | undefined;
  map: RadioMap;
}

export function reservedChannel(map: RadioMap, name: string): number | null {
  const row = map.robots.find((robot) => robot.name === name && robot.kind === "reserved");
  return row?.channel ?? null;
}

export async function verifyRadio(request: VerifyRequest): Promise<VerifyOutcome> {
  const { deviceId, name, session, map } = request;
  const expected = reservedChannel(map, name);
  if (expected === null) {
    return { status: "no-reservation" };
  }
  if (session === undefined) {
    return { status: "not-connected" };
  }
  const base = { deviceId, name, expected, group: radioGroupForName(name) };

  let result;
  try {
    result = await show(session);
  } catch {
    return { status: "unreadable" };
  }
  if (result.kind === "rejected") {
    return { status: "unreadable" };
  }
  if (result.kind === "unsupported") {
    return {
      status: "mismatch",
      mismatch: { ...base, actual: null, reason: "old-firmware", inUse: null, programOverride: false },
    };
  }
  const actual = result.stored ? result.ch : null;
  if (actual === expected) {
    return { status: "ok" };
  }
  return {
    status: "mismatch",
    mismatch: {
      ...base,
      actual,
      reason: actual === null ? "not-stored" : "channel-differs",
      inUse: { channel: result.useCh, group: result.useGrp, source: result.src },
      programOverride: result.src === "program",
    },
  };
}
