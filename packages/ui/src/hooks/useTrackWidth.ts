/**
 * useTrackWidth.ts — the robot's effective track width, read once per
 * open link with `GET track_width` and `GET rotational_slip`.
 *
 * The drive pad's turn rate is in deg/s, but the wire speaks wheel speed
 * (`WHEELS_V` mm/s, `MOVE_X` cruise mm/s). A pivot at `omega` rad/s runs
 * each wheel at `omega * b / 2`, where `b` is the robot's effective track
 * (`track_width / rotational_slip`, the same quotient the firmware's
 * `MotionEngine::effectiveTrackWidth()` uses). Reading it from the robot
 * keeps the rate right on every chassis -- a Cutebot's ~90 mm track and
 * a Nezha's wider one turn at the same deg/s for the same box value.
 *
 * `null` until both replies arrive (or when the link is closed). Nothing
 * is assumed in the meantime: callers drive no turn they cannot convert.
 */
import { useEffect, useMemo, useState } from "react";
import { useLinkLog, useWsActions, type LogEntry } from "../ws/WsProvider";

const TRACK_REPLY = /^get\s+track_width\s+(\S+)/i;
const SLIP_REPLY = /^get\s+rotational_slip\s+(\S+)/i;

/** [mm] effective track from the `get` replies in `entries`, or `null`
 * when either is missing or not a positive number. The latest reply of
 * each wins. */
export function trackFromLog(entries: readonly LogEntry[]): number | null {
  let track: number | null = null;
  let slip: number | null = null;
  for (const entry of entries) {
    if (entry.direction !== "rx" || entry.origin === "host") {
      continue;
    }
    const line = entry.line.trimStart();
    const t = TRACK_REPLY.exec(line);
    if (t?.[1] !== undefined) {
      track = Number(t[1]);
    }
    const s = SLIP_REPLY.exec(line);
    if (s?.[1] !== undefined) {
      slip = Number(s[1]);
    }
  }
  if (track === null || slip === null || !(track > 0) || !(slip > 0)) {
    return null;
  }
  return track / slip;
}

/** [mm/s] wheel speed for a pivot at `rateDegS` on an effective track of
 * `trackMm`. */
export function turnWheelSpeed(rateDegS: number, trackMm: number): number {
  return ((rateDegS * Math.PI) / 180) * trackMm * 0.5;
}

export function useTrackWidth(linkId: string, linkOpen: boolean): number | null {
  const { sendCommand } = useWsActions();
  const log = useLinkLog(linkId);
  const [afterId, setAfterId] = useState<number | null>(null);

  useEffect(() => {
    if (!linkOpen) {
      setAfterId(null);
      return;
    }
    setAfterId(log.length > 0 ? (log[log.length - 1]?.id ?? -1) : -1);
    sendCommand(linkId, "GET", ["track_width"]);
    sendCommand(linkId, "GET", ["rotational_slip"]);
    // Only a link (re)opening asks again; the log growing must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkId, linkOpen]);

  return useMemo(
    () => (afterId === null ? null : trackFromLog(log.filter((entry) => entry.id > afterId))),
    [log, afterId],
  );
}
