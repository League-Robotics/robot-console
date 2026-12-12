import { isFriendlyName, nameToRadioAddress } from "@robot-console/protocol";
import type { ConnectedSession } from "../connect/connector.js";
import { MbregistryError } from "../mbregistry/client.js";
import {
  channelsScores,
  isMapUnavailable,
  mapCommit,
  mapFree,
  mapRelease,
  mapReserve,
  type MapCaller,
  type Reservation,
} from "../mbregistry/channelMap.js";
import { reboot, set, show } from "./robotRadioStore.js";
import type {
  AssignResult,
  AssignStep,
  FailedStage,
  FreeChannel,
  RefusedCode,
} from "./radioWire.js";

export type { AssignResult, AssignStep, FreeChannel };

export const COMMIT_DEADLINE_MS = 26_000;

export interface AssignRequest {
  deviceId: number;
  channel: number;
  group: number;
  confirmDisplace?: boolean;
}

export interface AssignDeps {
  client: MapCaller | undefined;
  findSession(deviceId: number): ConnectedSession | undefined;
  deviceName(deviceId: number): string | undefined;
  /** Records the address now on the robot. */
  recordRadio(deviceId: number, channel: number, group: number): void;
  onProgress?(step: AssignStep): void;
  now?(): number;
  reopen(deviceId: number, previous: ConnectedSession): Promise<ConnectedSession | undefined>;
}

const REFUSALS = new Set<string>(["held", "claimed", "recent", "no_channel", "channel_out_of_range"]);

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function radioGroupForName(name: string | undefined): number | null {
  return name !== undefined && isFriendlyName(name) ? nameToRadioAddress(name).group : null;
}

export async function freeChannels(client: MapCaller): Promise<FreeChannel[]> {
  const [free, { scores }] = await Promise.all([mapFree(client), channelsScores(client)]);
  const byChannel = new Map(scores.map((s) => [s.channel, s]));
  return free.map((channel) => {
    const s = byChannel.get(channel);
    return {
      channel,
      score: s?.score ?? null,
      reports: s?.reports ?? 0,
      newest: s?.newest ?? null,
      occupant: s?.occupant ?? null,
    };
  });
}

export async function assignRadio(request: AssignRequest, deps: AssignDeps): Promise<AssignResult> {
  const { deviceId, channel, group } = request;
  const now = deps.now ?? Date.now;
  const progress = (step: AssignStep): void => deps.onProgress?.(step);

  const failed = (stage: FailedStage, message: string, code: string | null = null): AssignResult => ({
    outcome: "failed",
    stage,
    code,
    message,
  });

  progress("checking");
  const session = deps.findSession(deviceId);
  if (session === undefined || (session.transport !== "usb" && session.transport !== "mbregistry")) {
    return failed("check", "Plug the robot in by USB and connect to it, then save. The channel is kept on the robot.");
  }
  const name = session.simulatedName ?? deps.deviceName(deviceId);
  if (name === undefined) {
    return failed("check", `device ${deviceId} is unknown`);
  }

  let current;
  try {
    current = await show(session);
  } catch (err) {
    return failed("check", `could not read the robot's radio settings: ${errorText(err)}`);
  }
  if (current.kind === "unsupported") {
    return failed("check", "The robot's program is too old to keep a radio channel. Flash the latest firmware, then save.");
  }
  if (current.kind === "rejected") {
    return failed("check", `the robot refused the radio query: ${current.why}`);
  }
  if (current.src === "program") {
    return failed("check", "The robot's program sets its own radio channel. Change it in the program's code and flash it again.");
  }
  const client = deps.client;

  progress("reserving");
  const startedAt = now();
  let reservation: Reservation | undefined;
  try {
    reservation = client && (await mapReserve(client, name, channel, group));
  } catch (err) {
    if (client !== undefined && err instanceof MbregistryError) {
      if (REFUSALS.has(err.code)) {
        const holder = typeof err.details?.holder === "string" ? err.details.holder : null;
        const nextFree = (await mapFree(client).catch(() => [] as number[])).find((c) => c !== channel) ?? null;
        return {
          outcome: "refused",
          code: err.code as RefusedCode,
          channel,
          holder,
          nextFree,
          message: err.message,
        };
      }
      // With no map to reserve in, the robot still takes the channel.
      if (err.code !== "not_owner" && !isMapUnavailable(err)) {
        return failed("reserve", err.message, err.code);
      }
    } else {
      return failed("reserve", errorText(err));
    }
  }

  const displaces = reservation?.displaces ?? null;
  const release = async (): Promise<void> => {
    if (client && reservation) {
      await mapRelease(client, reservation.claimId).catch(() => false);
    }
  };
  if (reservation && displaces !== null && request.confirmDisplace !== true) {
    await release();
    return { outcome: "needs-confirm", channel: reservation.channel, displaces };
  }

  progress("writing");
  let written;
  try {
    written = await set(session, channel, group);
  } catch (err) {
    await release();
    return failed("write", `could not write the robot: ${errorText(err)}`);
  }
  if (written.kind !== "values") {
    await release();
    return failed("write", written.kind === "rejected" ? `the robot refused the address: ${written.why}` : "the robot did not answer the write");
  }
  if (written.ch !== channel || written.grp !== group) {
    await release();
    return failed("read-back", `the robot reports channel ${written.ch}, group ${written.grp} instead of ${channel}, ${group}`);
  }

  progress("committing");
  if (reservation && now() - startedAt > COMMIT_DEADLINE_MS) {
    await release();
    return failed("expired", "the reservation ran out before the write finished; try again");
  }
  try {
    if (client && reservation) {
      await mapCommit(client, reservation.claimId);
    }
  } catch (err) {
    await release();
    return failed("commit", errorText(err), err instanceof MbregistryError ? err.code : null);
  }
  deps.recordRadio(deviceId, channel, group);

  progress("rebooting");
  let warning: string | null = null;
  try {
    await reboot(session);
  } catch (err) {
    warning = `could not restart the robot: ${errorText(err)}`;
  }
  if (warning === null) {
    const reopened = await deps.reopen(deviceId, session);
    if (reopened === undefined) {
      warning = "the robot did not reconnect, so the new address was not verified";
    } else {
      progress("verifying");
      try {
        const after = await show(reopened);
        if (after.kind !== "values") {
          warning = "the robot did not answer after restarting";
        } else if (after.src === "program" || after.useCh !== channel || after.useGrp !== group) {
          warning =
            after.src === "program"
              ? "the robot's program sets its own radio address, which overrides the stored one"
              : `after restarting the robot uses channel ${after.useCh}, group ${after.useGrp}`;
        }
      } catch (err) {
        warning = `could not verify after restarting: ${errorText(err)}`;
      }
    }
  }
  if (warning === null && reservation === undefined) {
    warning = "The channel could not be reserved in the shared map, so another robot may be given it too.";
  }
  return { outcome: "done", channel, group, displaces, warning };
}
