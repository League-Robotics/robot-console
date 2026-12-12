/**
 * DriveControls.tsx — the robot page's single drive pad: held-direction
 * `WHEELS_V` driving, one-shot fixed-angle `MOVE_X` turns, and STOP/
 * E-STOP, all in one 3x3 grid (ticket 005 / SUC-001; STOP/E-STOP and
 * fixed turns merged in out-of-process, 2026-09-10).
 *
 * **Why `WHEELS_V` for held driving.** Per
 * `vendor/radio-robot-lib/docs/design/motion-api.md`, `DiffDriveAdapter`
 * — the only concrete `Adapter` this project's firmware ships — has no
 * planner and answers `WHEELS_X`/`MOVE_V`/`GO_TO_R`/`GO_TO_W` with an
 * unknown-command error. Only `WHEELS_V left right duration` (velocity,
 * `[mm/s]`) and `STOP`/`STOP now` were implemented at the time that
 * finding was written up. Offering any of the other verbs for *held*
 * driving would ship buttons that reliably error — not a real
 * capability.
 *
 * **`MOVE_X` for fixed turns is a deliberate, separately-verified
 * exception to that finding** (stakeholder spec, 2026-09-10): the fixed
 * 90°/180° turn buttons below are one-shot, not a held lease, and the
 * wire fields are exactly `MOVE_X <distance> <rotation> <cruise>
 * <timeout> #<id>` (`protocol.md` §6 verb table; `motion-api.md` §3.3
 * for the field list — distance `[mm]`, rotation, cruise `[mm/s]`,
 * timeout `[ms]`). `distance` is always `0` — these buttons turn in
 * place, they do not also translate.
 *
 * **`rotation` is milliradians on the wire, not degrees (fixed
 * out-of-process, 2026-09-10).** `motion-api.md` §9.1 states the rule
 * plainly -- "degrees at the API and milliradian integers on the
 * wire... the conversion lives in the binding, in one place" -- and
 * this component *is* that binding: it talks straight to the wire-level
 * `MOVE_X` verb via `sendCommand`, with no degrees-native client
 * library underneath doing the conversion for it. The first version of
 * these buttons sent a bare `90`/`180` and every fixed turn barely
 * twitched on real hardware. The bench capture that caught it commanded
 * a 90 degree pivot as `MOVE_X 0 1571 100 5000`
 * (`vendor/pxt-nezha-diffdrive/captures/bench-acceptance-029-20260904/
 * notes.md:95`) -- `1571 == round(90 * pi / 180 * 1000)`. See
 * {@link degreesToMilliradians}, which every fixed turn now goes
 * through before it ever reaches `sendCommand`.
 *
 * **Yaw is CCW-positive** (`vendor/pxt-nezha-diffdrive/src/blocks/
 * motion.ts`, "angle to turn CCW+"): a left turn is a positive rotation,
 * a right turn negative, in degrees at this component's own level --
 * {@link degreesToMilliradians} converts only at the point of sending.
 * See {@link TURN_CRUISE_MM_S}, {@link TURN_90_TIMEOUT_MS},
 * {@link TURN_180_TIMEOUT_MS} for the other three `MOVE_X` fields sent.
 *
 * **`duration` is a lease, not a one-shot** (motion-api.md §1: bounded
 * by time; the wheel kernel's `drive(velocity, twist, lease)` stops on
 * its own once the lease elapses even if nothing else ever speaks to
 * it again). A held directional control must therefore re-issue
 * `WHEELS_V` before the previous lease expires, and must send `STOP` on
 * release — otherwise either the robot stops mid-hold (lease expired,
 * nothing renewed it) or it coasts on past release (nothing ever told
 * it to stop).
 *
 * **Resend interval 150ms, lease 400ms** (ticket 017-007: the resend
 * timer and release/unmount `STOP` discipline itself now live in
 * {@link useHeldDrive}, `../hooks/useHeldDrive.ts`, shared with
 * `DriveTab.tsx`'s keyboard/gamepad engine -- see that module's own doc
 * comment for the timer mechanics). 150ms sits comfortably inside a
 * 400ms lease (2.6 resends per lease window), so a single missed
 * interval tick under normal event-loop jitter still lands well before
 * the lease would expire. 150ms is also nowhere near the host's own
 * ~10ms `WritePacer` floor (ticket 003) — this timer is a UI-side lease
 * discipline layered *on top of* that pacing, not a replacement for
 * it, and firing every 150ms rather than every 10ms avoids saturating
 * the pacer with resends a held button does not need.
 *
 * **Velocity magnitude ({@link DRIVE_VELOCITY_MM_S} = 150 mm/s)** is a
 * single moderate, classroom-safe demo speed — not tuned against a
 * real robot (that tuning is explicitly hardware-deferred, per this
 * ticket's Acceptance Criteria: this component's tests prove the
 * command *plumbing*, not real-world motion). Held-direction turning is
 * a pivot (`wheels_v(-w, +w)`/`wheels_v(+w, -w)`) rather than an arc,
 * where `w` is the wheel speed for the turn-rate box's deg/s on this
 * robot's own effective track ({@link useTrackWidth}; 2026-12-04: turns
 * used to spin at the forward speed, far faster than it reads),
 * mirroring motion-api.md §2's `wheels_x(+d, -d)` in-place-pivot special
 * case; sign convention follows motion-api.md §2.1's "CCW-positive,
 * left wheel is the slower one" rule (positive omega — a left turn —
 * comes from the left wheel going slower/negative, the right wheel
 * faster/positive).
 *
 * On release (mouse/touch up, mouse leaving the button while held, the
 * link closing, or this component unmounting while a direction is
 * held), the resend timer is cleared and an unsequenced-in-spirit but
 * still sequenced `STOP` (per protocol.md/motion-api.md §9.1, `STOP` is
 * one of the 11 sequenced verbs) is sent with no fields, matching
 * `stop()`'s wire form (`STOP #<id>`, no positional args).
 *
 * **STOP/E-STOP, merged in from the now-retired `EstopControl.tsx`
 * (out-of-process, 2026-09-10).** The center cell of the 3x3 pad carries
 * two square stop-sign-icon buttons side by side:
 *  - **STOP** (`data-testid="stop-button"`) — a plain, non-latching
 *    stop. `STOP now` zeroes the wheels this cycle and resolves the
 *    active motion with reason `stop` (firmware `WireAdapter::onStop`)
 *    — no latch, no clear step, the next drive command just works. A
 *    routine started with `RUN` (square, tour, ...) would keep issuing
 *    moves after that, so when the robot's function list includes
 *    `abort`, `RUN abort` is sent right after.
 *  - **E-STOP** (`data-testid="estop-button"`) — `ESTOP`, outside the
 *    sequence entirely (protocol.md §8.3/§9): no id, never acked or
 *    nacked, dispatched via plain `sendCommand` exactly like every
 *    other verb this component sends. Never gated on `sequencing`/
 *    pending state — a `WHEELS_V` lease resend in flight, a `GET`/`SET`
 *    awaiting `ack`, or any pending `MOVE_X` must never stand between a
 *    student and this button. Repeated presses are harmless: each is an
 *    independent `sendCommand` call, and `ESTOP` being unsequenced means
 *    the host never queues, rejects, or errors on a second one arriving
 *    while the first is still being acted on. Its icon gets a
 *    "latched" visual variant while
 *    `link.session?.robotStatus?.estopped` is `true`.
 *  - **Clear E-STOP** (`data-testid="estop-clear-button"`) — rendered
 *    directly under the pad, only while `link.session?.robotStatus?.estopped`
 *    is `true` (hidden entirely, not just disabled, the rest of the
 *    time — there is nothing to clear, and showing it regardless would
 *    invite a confusing no-op press): `SET estop_clear 1` (sequenced)
 *    to release the latch, immediately followed by a one-shot `STATUS`
 *    so the panel's own state reflects the clear without waiting for
 *    the host's next poll tick.
 *
 * None of the above three read or care about `sequencing` in any form
 * — the only thing that disables any button on this pad is
 * `link.session` being absent or the host connection not being sendable
 * (nothing to send at all).
 *
 * **Nudge strips (out-of-process, 2026-09-16, stakeholder direction).**
 * Each of the four cardinal cells is split: the left 75% is the held
 * drive button described above, unchanged, and the right 25% is a
 * one-shot "nudge" that inches the robot a fixed {@link
 * NUDGE_DISTANCE_MM}/{@link NUDGE_ROTATION_DEG} in that direction.
 *
 *  - **Two sibling buttons, not one split button.** A `<button>` may not
 *    contain another `<button>`, so a single control with a clickable
 *    sub-region is not expressible in valid HTML. The cell is a flex
 *    container holding two real buttons (`flex: 3` and `flex: 1`),
 *    which is also what keeps each independently focusable, labelled,
 *    and disableable -- the same shape the centre cell already uses for
 *    STOP/E-STOP. The drive half keeps `data-testid="drive-<direction>"`
 *    (asserted by `App.test.tsx`, which checks its `disabled` state).
 *  - **`MOVE_X`, not a `RUN` function.** The stakeholder's premise was
 *    that upstream ships a nudge function; it does not. There is no
 *    `NUDGE` verb in `protocol.md` (its `HELP` verb list is complete and
 *    closed), no nudge in the `pxt-nezha-diffdrive` extension, and the
 *    one `onRun("nudge", ...)` that exists lives in
 *    `nezha-robot-template/tools/linefollow-diagnostics.ts.txt`, which
 *    that template's own `pxt.json` `files` list excludes -- so it never
 *    reaches a robot. The shipped `test/obstacle1.ts` does register
 *    `push(mm)`/`turn(deg)`, but `DiffDriveAdapter` registers nothing
 *    and answers every unrecognized `RUN` with `ERR_UNKNOWN`, so those
 *    exist only while that one program is flashed. `MOVE_X` is
 *    adapter-level and bench-proven (`MOVE_X 300 0 150 4000` straight
 *    legs in the acceptance captures), so a nudge works whatever program
 *    the robot is running -- and this pad already speaks `MOVE_X` for
 *    its fixed turns.
 *  - **Disabled while a direction is held.** A sequenced `MOVE_X`
 *    arriving mid-motion is refused by the firmware (`err 10`, seen in
 *    the captures' "MOVE_X mid-tour refused" cases), so offering the
 *    nudge during a hold would only ever produce a rejected command.
 *    Guarded twice: the button is `disabled`, and {@link nudge} itself
 *    returns early if a direction is active -- the strip sits directly
 *    against a held button, so a finger sliding off the drive half
 *    mid-hold must not fire one.
 *
 * **Hardware-deferred claim.** This component's own tests (fake
 * `WsProvider` socket) prove only that pressing a button sends the
 * exact wire line at the right time, under the right conditions. They
 * do not and cannot prove that a real robot moves or stops moving —
 * that is a hardware-verified safety claim, checked separately against
 * real hardware.
 *
 * **Hold/release + click hints.** "Hold a direction to drive; release
 * to stop." (bolded "Hold") covers the four directional buttons; "Click
 * a turn button for a fixed turn." (added 2026-09-10) covers the four
 * corner turn buttons, which are one-shot clicks, not holds.
 */
import { useEffect, useRef, useState } from "react";
import type { SnapshotLink } from "@robot-console/host/src/wsMessages.js";
import { useSendable, useWsActions } from "../ws/WsProvider";
import { isLinkUsable } from "../deviceDisplay";
import { useHeldDrive } from "../hooks/useHeldDrive";
import { turnWheelSpeed, useTrackWidth } from "../hooks/useTrackWidth";
import { clearEstop } from "../lib/estop";
import { cmToMm, mmToCm } from "../lib/units";
import { Icon, StopOctagon, type IconName } from "./Icon";
import "./DriveControls.css";

/** [mm/s] -- see this module's doc comment for why 150. */
export const DRIVE_VELOCITY_MM_S = 150;
/** [deg/s] -- the turn-rate box's starting value. */
export const DRIVE_TURN_RATE_DEG_S = 90;

/** (Retired 2026-12-04: fixed turns and nudges now send the box speeds
 * as `cruise` instead of the `0` default sentinel described below.)
 * `cruise` field for every fixed-angle `MOVE_X` turn. `0` is not "zero
 * speed" -- it is the wire's own "use the robot's configured default
 * cruise" sentinel (`motion-api.md` §1.1: "An X-form's commanded value
 * is a displacement... so `cruise` is its own argument. Pass `0` for
 * the configured default."), confirmed against a real board by the
 * `MOVE_X 100 0 0 8000 #1` line in the tovez acceptance capture
 * (`vendor/pxt-nezha-diffdrive/captures/
 * consolidation-acceptance-tovez-20260906/notes.md:100`). Corrected
 * out-of-process, 2026-09-10, from a previously-sent `150` -- an
 * assumed mm/s value that was never actually verified against the
 * wire's own contract for this field, the same class of mistake as the
 * `rotation` units bug this same pass fixed (see this module's doc
 * comment). */
/** [ms] -- `timeout` field for a fixed 90 degree `MOVE_X` turn. */
const TURN_90_TIMEOUT_MS = 4000;
/** [ms] -- `timeout` field for a fixed 180 degree `MOVE_X` turn (longer
 * than {@link TURN_90_TIMEOUT_MS} -- twice the rotation, more time to
 * finish it before the adapter gives up). */
const TURN_180_TIMEOUT_MS = 6000;

/** [mm] -- how far one forward/backward nudge travels (stakeholder
 * choice, out-of-process 2026-09-16).
 *
 * [deg] -- how far one left/right nudge pivots.
 *
 * **These two are meant to be retuned on the bench, which is why they
 * are named constants rather than inline literals.** A caveat was
 * raised when they were chosen and is recorded here rather than lost:
 * `vendor/radio-robot-lib/docs/design/motion-api.md` §5.2 reports that
 * 333 measured trim nudges found the low-speed corrective pivot to be
 * *bimodal* with a roughly 1.8 degree quantum -- 26% of them deliver
 * under 0.25 degrees because the wheels never break static friction at
 * all. {@link NUDGE_ROTATION_DEG} of 2 sits only just above that
 * quantum, so some left/right nudges may visibly do nothing on real
 * hardware. That is a property of the drivetrain, not of this code: if
 * it shows up on the bench, raise this number (5 degrees clears the
 * measured quantum comfortably) rather than looking for a bug here. The
 * distance nudge has no equivalent published threshold. */
export const NUDGE_DISTANCE_MM = 10;
export const NUDGE_ROTATION_DEG = 2;
/** [ms] -- `timeout` for a nudge's `MOVE_X`. Far shorter than a fixed
 * turn's ({@link TURN_90_TIMEOUT_MS}) because the movement commanded is
 * a fraction of one: a nudge that has not completed in two seconds is
 * stuck, not slow. */
export const NUDGE_TIMEOUT_MS = 2000;

/** Converts a signed API-level angle in whole degrees to the signed
 * wire-level integer milliradians `MOVE_X`'s `rotation` field actually
 * wants -- see this module's doc comment for why this conversion has to
 * happen here rather than further down some binding this project
 * doesn't have. Verified against the bench capture that caught the bug
 * this fixes: `round(90 * pi / 180 * 1000) === 1571`, matching
 * `MOVE_X 0 1571 100 5000`'s commanded +90 degrees
 * (`vendor/pxt-nezha-diffdrive/captures/bench-acceptance-029-20260904/
 * notes.md:95`). */
const degreesToMilliradians = (deg: number) => Math.round((deg * Math.PI) / 180 * 1000);

export type DriveDirection = "forward" | "backward" | "left" | "right";

const DIRECTION_LABELS: Record<DriveDirection, string> = {
  forward: "Forward",
  backward: "Backward",
  left: "Turn left",
  right: "Turn right",
};

/** `[left, right]` wheel velocities, `[mm/s]`, for one held direction.
 * See this module's doc comment for the sign convention. */
function wheelVelocities(direction: DriveDirection, speed: number, turnWheel: number): [number, number] {
  switch (direction) {
    case "forward":
      return [speed, speed];
    case "backward":
      return [-speed, -speed];
    case "left":
      return [-turnWheel, turnWheel];
    case "right":
      return [turnWheel, -turnWheel];
  }
}

/** The held-drive speed the box's text (cm/s) stands for, `[mm/s]` as
 * the wire wants it, or `null` when the text is not a positive number. There is no maximum: the robot
 * is asked for exactly what was typed and runs as fast as it can when that
 * is beyond its motors. Nothing is substituted -- an unusable entry drives
 * nothing and the box says so (2026-12-04: a silent fallback to the
 * default made 800 mm/s drive at 150). */
export function driveSpeedFrom(text: string): number | null {
  const cmPerS = positiveNumberFrom(text);
  return cmPerS === null ? null : cmToMm(cmPerS);
}

function positiveNumberFrom(text: string): number | null {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) && value > 0 ? value : null;
}

/** The turn rate the turn box's text stands for, `[deg/s]`, or `null`
 * when it is not a positive number. Same rules as {@link driveSpeedFrom}:
 * no maximum, nothing substituted. */
export const turnRateFrom = positiveNumberFrom;

/** The `MOVE_X` displacement one nudge of each direction commands, plus
 * the accessible name that describes it. `rotationDeg` is CCW-positive
 * in degrees at this level, exactly like {@link FixedTurn.rotation} --
 * {@link degreesToMilliradians} converts it only at the point of
 * sending. A translation nudge carries no rotation and a pivot nudge no
 * distance; nothing here ever commands both at once. */
interface NudgeSpec {
  distanceMm: number;
  rotationDeg: number;
  ariaLabel: string;
}

const NUDGE_BY_DIRECTION: Record<DriveDirection, NudgeSpec> = {
  forward: {
    distanceMm: NUDGE_DISTANCE_MM,
    rotationDeg: 0,
    ariaLabel: `Nudge forward ${mmToCm(NUDGE_DISTANCE_MM)} cm`,
  },
  backward: {
    distanceMm: -NUDGE_DISTANCE_MM,
    rotationDeg: 0,
    ariaLabel: `Nudge backward ${mmToCm(NUDGE_DISTANCE_MM)} cm`,
  },
  left: {
    distanceMm: 0,
    rotationDeg: NUDGE_ROTATION_DEG,
    ariaLabel: `Nudge left ${NUDGE_ROTATION_DEG} degrees`,
  },
  right: {
    distanceMm: 0,
    rotationDeg: -NUDGE_ROTATION_DEG,
    ariaLabel: `Nudge right ${NUDGE_ROTATION_DEG} degrees`,
  },
};

/** One entry per fixed-turn button. `rotation` is the signed `[deg]`
 * field sent as `MOVE_X`'s second argument -- CCW-positive, so every
 * "left" entry is positive and every "right" entry negative (this
 * module's doc comment). `gridArea` names the `grid-template-areas`
 * cell (DriveControls.css) the button occupies in the 3x3 pad. */
interface FixedTurn {
  testId: string;
  ariaLabel: string;
  degreesLabel: string;
  icon: "ccw" | "cw";
  rotation: number;
  timeoutMs: number;
  gridArea: string;
}

/** Named individually (rather than indexed out of an array) so every
 * call site is a direct reference `TypeScript` can prove is defined --
 * `noUncheckedIndexedAccess` makes `array[i]` come back `T | undefined`
 * even for a literal in-range index. */
const TURN_90_LEFT: FixedTurn = {
  testId: "turn-90-left",
  ariaLabel: "Turn 90 degrees left",
  degreesLabel: "90",
  icon: "ccw",
  rotation: 90,
  timeoutMs: TURN_90_TIMEOUT_MS,
  gridArea: "turn90left",
};

const TURN_90_RIGHT: FixedTurn = {
  testId: "turn-90-right",
  ariaLabel: "Turn 90 degrees right",
  degreesLabel: "90",
  icon: "cw",
  rotation: -90,
  timeoutMs: TURN_90_TIMEOUT_MS,
  gridArea: "turn90right",
};

const TURN_180_LEFT: FixedTurn = {
  testId: "turn-180-left",
  ariaLabel: "Turn 180 degrees left",
  degreesLabel: "180",
  icon: "ccw",
  rotation: 180,
  timeoutMs: TURN_180_TIMEOUT_MS,
  gridArea: "turn180left",
};

const TURN_180_RIGHT: FixedTurn = {
  testId: "turn-180-right",
  ariaLabel: "Turn 180 degrees right",
  degreesLabel: "180",
  icon: "cw",
  rotation: -180,
  timeoutMs: TURN_180_TIMEOUT_MS,
  gridArea: "turn180right",
};

const DIRECTION_ICONS: Record<DriveDirection, IconName> = {
  forward: "up",
  backward: "down",
  left: "left",
  right: "right",
};

/** The role a robot announces when it found no motor board at boot
 * (pxt-nezha-diffdrive `platform/board_detect.h`). It refuses every drive
 * command until one is switched on, then restarts itself. */
export const NO_BOT_ROLE = "NOBOT";

export interface DriveControlsProps {
  link: SnapshotLink;
  /** The owning device's announced role, when known. */
  role?: string | null | undefined;
  /** The speed box's text `[cm/s]`, when a parent owns it (the Drive tab's own
   * keyboard and gamepad drive at it too). */
  speedText?: string;
  onSpeedText?: (text: string) => void;
  /** The turn-rate box's text `[deg/s]`, when a parent owns it. */
  turnRateText?: string;
  onTurnRateText?: (text: string) => void;
  /** [mm] the robot's effective track, when a parent already reads it
   * (`undefined`: this component reads it itself). */
  trackMm?: number | null;
}

export function DriveControls({
  link,
  role,
  speedText: ownedSpeedText,
  onSpeedText,
  turnRateText: ownedTurnRateText,
  onTurnRateText,
  trackMm: ownedTrackMm,
}: DriveControlsProps) {
  const linkId = link.id;
  const sendable = useSendable();
  const linkOpen = isLinkUsable(link) && sendable;
  const { sendCommand } = useWsActions();
  const held = useHeldDrive(sendCommand, linkId, linkOpen);
  const [activeDirection, setActiveDirection] = useState<DriveDirection | null>(null);
  const activeRef = useRef<DriveDirection | null>(null);
  const [localSpeedText, setLocalSpeedText] = useState(String(mmToCm(DRIVE_VELOCITY_MM_S)));
  const speedText = ownedSpeedText ?? localSpeedText;
  const setSpeedText = onSpeedText ?? setLocalSpeedText;
  const [localTurnRateText, setLocalTurnRateText] = useState(String(DRIVE_TURN_RATE_DEG_S));
  const turnRateText = ownedTurnRateText ?? localTurnRateText;
  const setTurnRateText = onTurnRateText ?? setLocalTurnRateText;
  const ownTrackMm = useTrackWidth(linkId, linkOpen && ownedTrackMm === undefined);
  const trackMm = ownedTrackMm === undefined ? ownTrackMm : ownedTrackMm;
  const turnRate = turnRateFrom(turnRateText);
  /** [mm/s] wheel speed for the turn box's rate, or `null` when either
   * the rate or the robot's track is not known. */
  const turnWheel = turnRate !== null && trackMm !== null ? turnWheelSpeed(turnRate, trackMm) : null;

  function release(): void {
    held.setTarget(null);
    activeRef.current = null;
    setActiveDirection(null);
  }

  function press(direction: DriveDirection): void {
    if (!linkOpen || activeRef.current !== null) {
      return;
    }
    const turning = direction === "left" || direction === "right";
    const speed = driveSpeedFrom(speedText);
    if (turning ? turnWheel === null : speed === null) {
      return;
    }
    activeRef.current = direction;
    setActiveDirection(direction);
    held.setTarget(wheelVelocities(direction, speed ?? 0, turnWheel ?? 0));
  }

  /** One-shot fixed turn -- a click, not a hold. See this module's doc
   * comment for why `MOVE_X` (not `WHEELS_V`) is used here, and why
   * `rotationDeg` is converted through {@link degreesToMilliradians}
   * before it goes on the wire. */
  function turn(rotationDeg: number, timeoutMs: number): void {
    if (!linkOpen || turnWheel === null) {
      return;
    }
    sendCommand(linkId, "MOVE_X", [
      0,
      degreesToMilliradians(rotationDeg),
      Math.round(turnWheel),
      timeoutMs,
    ]);
  }

  const canAbortRun = link.session?.functions?.some((fn) => fn.name === "abort") === true;
  function handleStop(): void {
    sendCommand(linkId, "STOP", ["now"]);
    if (canAbortRun) {
      sendCommand(linkId, "RUN", ["abort"]);
    }
  }

  const estopped = link.session?.robotStatus?.estopped === true;

  // The role is read when the robot is identified, so it can outlive the
  // robot's own restart; a motor answering in STATUS is newer news.
  const statusFields = link.session?.robotStatus?.fields;
  const motorSeen = statusFields?.connL === "1" || statusFields?.connR === "1";
  const noBot = linkOpen && role === NO_BOT_ROLE && !motorSeen;

  // A held direction must not survive the link closing out from under
  // it (disconnect/session close mid-hold) -- `useHeldDrive` itself
  // already sends the STOP and tears down its own resend timer for this
  // transition (silently dropped by `sendCommand` if the socket isn't
  // open); this component's own effect only needs to reset its local
  // "which direction is held" bookkeeping so a later re-press isn't
  // blocked by a stale `activeRef`.
  useEffect(() => {
    if (!linkOpen) {
      activeRef.current = null;
      setActiveDirection(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkOpen]);

  // Never leave this component's own bookkeeping pointing at a stale
  // direction past its own lifetime -- `useHeldDrive`'s own unmount
  // effect (inside the hook itself) is what sends the STOP and tears
  // down the resend timer.
  useEffect(() => {
    return () => {
      activeRef.current = null;
    };
  }, []);

  /** One-shot fixed nudge -- a click, not a hold, and deliberately inert
   * while any direction is held (see this module's doc comment). */
  function nudge(direction: DriveDirection): void {
    if (!linkOpen || activeRef.current !== null) {
      return;
    }
    const spec = NUDGE_BY_DIRECTION[direction];
    const cruise = spec.rotationDeg !== 0 ? turnWheel : driveSpeedFrom(speedText);
    if (cruise === null) {
      return;
    }
    sendCommand(linkId, "MOVE_X", [
      spec.distanceMm,
      degreesToMilliradians(spec.rotationDeg),
      Math.round(cruise),
      NUDGE_TIMEOUT_MS,
    ]);
  }

  function directionButton(direction: DriveDirection) {
    const spec = NUDGE_BY_DIRECTION[direction];
    return (
      <div key={direction} className={`drive-controls-dir-cell drive-controls-dir-cell-${direction}`}>
        <button
          type="button"
          className="drive-controls-button drive-controls-drive-button lg-drive__key"
          data-testid={`drive-${direction}`}
          disabled={!linkOpen}
          onMouseDown={() => press(direction)}
          onMouseUp={release}
          onMouseLeave={release}
          onTouchStart={(event) => {
            event.preventDefault();
            press(direction);
          }}
          onTouchEnd={release}
        >
          <Icon name={DIRECTION_ICONS[direction]} />
          {DIRECTION_LABELS[direction]}
        </button>
        <button
          type="button"
          className="drive-controls-button drive-controls-nudge-button lg-drive__nudge"
          data-testid={`drive-nudge-${direction}`}
          aria-label={spec.ariaLabel}
          title={spec.ariaLabel}
          disabled={!linkOpen || activeDirection !== null}
          onClick={() => nudge(direction)}
        >
          <span aria-hidden="true">N</span>
        </button>
      </div>
    );
  }

  function turnButton(fixedTurn: FixedTurn) {
    return (
      <button
        key={fixedTurn.testId}
        type="button"
        className={`drive-controls-button drive-controls-turn-button drive-controls-button-${fixedTurn.gridArea} lg-drive__key`}
        data-testid={fixedTurn.testId}
        aria-label={fixedTurn.ariaLabel}
        title={fixedTurn.ariaLabel}
        disabled={!linkOpen}
        onClick={() => turn(fixedTurn.rotation, fixedTurn.timeoutMs)}
      >
        <Icon name={fixedTurn.icon === "ccw" ? "rot-l" : "rot-r"} />
        <small className="drive-controls-turn-degrees" aria-hidden="true">
          {fixedTurn.degreesLabel}°
        </small>
      </button>
    );
  }

  return (
    <section className="drive-controls" aria-label="Drive controls">
      {!linkOpen && (
        <p className="drive-controls-hint" role="status">
          No link open — open a link before driving.
        </p>
      )}
      {noBot && (
        <p className="drive-controls-hint" role="alert" data-testid="drive-no-bot">
          No bot: this micro:bit can&apos;t find a robot. Check that the robot&apos;s power switch is on and the
          micro:bit is pushed all the way in. It restarts by itself when it finds them.
        </p>
      )}
      <div className="drive-controls-pad">
        {turnButton(TURN_90_LEFT)}
        {directionButton("forward")}
        {turnButton(TURN_90_RIGHT)}

        {directionButton("left")}
        <div className="drive-controls-stop-cell">
          <button
            type="button"
            className="drive-controls-button drive-controls-stop-button lg-drive__stop"
            data-testid="stop-button"
            aria-label="Stop"
            title="Stop the current motion (does not latch)"
            disabled={!linkOpen}
            onClick={handleStop}
          >
            <StopOctagon size={26} />
            <span aria-hidden="true">Stop</span>
          </button>
          <button
            type="button"
            className="drive-controls-button drive-controls-estop-button lg-drive__stop"
            data-latched={estopped}
            data-testid="estop-button"
            aria-label="Emergency stop"
            title={estopped ? "Emergency stop (latched)" : "Emergency stop"}
            disabled={!linkOpen}
            onClick={() => sendCommand(linkId, "ESTOP")}
          >
            <StopOctagon size={26} letter="E" />
            <span aria-hidden="true">E-stop</span>
          </button>
        </div>
        {directionButton("right")}

        {turnButton(TURN_180_LEFT)}
        {directionButton("backward")}
        {turnButton(TURN_180_RIGHT)}
      </div>
      <p className="lg-drive__legend drive-controls-legend">
        <b>Hold</b> an arrow to drive, release to stop · <b>N</b> nudges {mmToCm(NUDGE_DISTANCE_MM)} cm / {NUDGE_ROTATION_DEG}° ·{" "}
        <b>Stop</b> doesn&apos;t latch, <b>E-stop</b> does
      </p>
      <div className="drive-controls-speed">
        <label htmlFor="drive-controls-speed-input">Speed</label>{" "}
        <input
          id="drive-controls-speed-input"
          data-testid="drive-speed"
          type="number"
          inputMode="decimal"
          min={0}
          step={1}
          value={speedText}
          aria-invalid={driveSpeedFrom(speedText) === null}
          onChange={(event) => setSpeedText(event.target.value)}
        />{" "}
        cm/s
        {driveSpeedFrom(speedText) === null && (
          <span className="drive-controls-speed-invalid" role="alert" data-testid="drive-speed-invalid">
            {" "}Enter a speed in cm/s
          </span>
        )}
        <label htmlFor="drive-controls-turn-input" className="drive-controls-turn-label">
          Turn
        </label>{" "}
        <input
          id="drive-controls-turn-input"
          data-testid="drive-turn-rate"
          type="number"
          inputMode="numeric"
          min={0}
          step={10}
          value={turnRateText}
          aria-invalid={turnRate === null}
          onChange={(event) => setTurnRateText(event.target.value)}
        />{" "}
        °/s
        {turnRate === null ? (
          <span className="drive-controls-speed-invalid" role="alert" data-testid="drive-turn-rate-invalid">
            {" "}Enter a turn rate in °/s
          </span>
        ) : (
          linkOpen &&
          trackMm === null && (
            <span className="drive-controls-speed-invalid" role="status" data-testid="drive-track-unknown">
              {" "}Turns wait for the robot&apos;s track width
            </span>
          )
        )}
        {estopped && (
          <button
            type="button"
            className="lg-btn lg-btn--sm lg-btn--danger drive-controls-clear-estop-button"
            data-testid="estop-clear-button"
            disabled={!linkOpen}
            onClick={() => clearEstop(sendCommand, linkId)}
          >
            Clear E-STOP
          </button>
        )}
      </div>
    </section>
  );
}
