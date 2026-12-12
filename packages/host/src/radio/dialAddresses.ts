/**
 * The radio addresses to try when connecting to a named robot, best first.
 * The robot decides its own channel, so what it last reported outranks
 * every console-side record; the rest are fallbacks, tried in turn.
 */
import { isFriendlyName, nameToRadioAddress } from "@robot-console/protocol";
import type { RadioSource } from "../store/index.js";

/** Where an address came from; `relayBridger` words its failure with it. */
export type DialSource = "robot" | "heard" | "default" | "saved" | "reserved" | "registry" | "last" | "name";

/** `setupRadio(channel)` in a robot program uses this group unless given one. */
const PROGRAM_DEFAULT_GROUP = 10;

export interface DialAddress {
  readonly channel: number;
  readonly group: number;
  readonly from: DialSource;
}

/** What the fleet's channel map knows about a robot. */
export interface RadioHint {
  /** Where it was last heard; cleared when a reservation is saved. */
  readonly seen: MapAddress | null;
  readonly reserved: MapAddress | null;
}

/** An address in the map; its group is null when the writer did not say. */
export interface MapAddress {
  readonly channel: number;
  readonly group: number | null;
}

export interface DialInputs {
  readonly name: string;
  readonly device?: {
    readonly radioChannel: number | null;
    readonly radioGroup: number | null;
    readonly radioSource: RadioSource;
  };
  readonly hint?: RadioHint;
  readonly registry?: { readonly channel: number; readonly group: number };
  readonly lastUsed?: { readonly channel: number; readonly group: number };
}

export function dialAddresses({ name, device, hint, registry, lastUsed }: DialInputs): DialAddress[] {
  const derived = isFriendlyName(name) ? nameToRadioAddress(name) : undefined;
  const local =
    device && device.radioSource !== null && device.radioChannel !== null && device.radioGroup !== null
      ? { channel: device.radioChannel, group: device.radioGroup, source: device.radioSource }
      : undefined;

  // The map may not know the group, so take it from a record of the same channel.
  const groupFor = (channel: number): number | undefined =>
    [local, registry, lastUsed].find((known) => known?.channel === channel)?.group ?? derived?.group;

  const found: DialAddress[] = [];
  const add = (from: DialSource, address: { channel: number; group: number | undefined } | undefined): void => {
    if (address === undefined || address.group === undefined) {
      return;
    }
    const { channel, group } = address;
    if (!found.some((known) => known.channel === channel && known.group === group)) {
      found.push({ channel, group, from });
    }
  };
  const addMapped = (from: DialSource, address: MapAddress | null | undefined): void => {
    if (address) {
      add(from, { channel: address.channel, group: address.group ?? groupFor(address.channel) });
    }
  };

  const reported = local?.source === "robot" ? local : undefined;
  const seen = hint?.seen;
  const seenGroupKnown = seen != null && (seen.group !== null || reported?.channel === seen.channel);
  addMapped(seenGroupKnown ? "robot" : "heard", seen);
  add("robot", reported);
  if (local?.source === "override") add("saved", local);
  addMapped("reserved", hint?.reserved);
  add("registry", registry);
  if (local?.source === "registry") add("registry", local);
  add("last", lastUsed);
  add("name", derived);
  if (seen && !seenGroupKnown) {
    add("default", { channel: seen.channel, group: PROGRAM_DEFAULT_GROUP });
  }
  return found;
}
