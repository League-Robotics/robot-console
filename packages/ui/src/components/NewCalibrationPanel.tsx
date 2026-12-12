/**
 * NewCalibrationPanel.tsx — the guided calibration run (stakeholder
 * direction, 2026-09-19), replacing the two standalone wizard panels.
 *
 * ## The flow: two independent runs, one prerequisite
 *
 *   Start  ->  Calibrate Wheels  and/or  Calibrate Turns  ->  Done
 *
 * Stakeholder, 2026-09-26: "remove the requirement that you always go
 * through the whole process." Either run may be done on its own. The
 * one real dependency is kept: a turn result is only meaningful against
 * a known wheel, because `calturn` measures `b` by driving the wheels,
 * so every b is denominated in the wheel the robot is running. So
 * Calibrate Turns needs *a wheel diameter* -- from a wheel run in this
 * session, typed into the table, or read back from the robot's stored
 * calibration -- not a wheel run. With no wheel run this session, the
 * panel `SET`s that diameter on the robot before the spin, so the spin
 * is made against exactly the number the table shows.
 *
 * A new wheel run still invalidates the turn records made against the
 * previous wheel. Done is available once anything new has been
 * measured; after a wheel-only session it writes the wheel diameter and
 * the robot keeps its stored track width and slip (`calsave`'s zero
 * fields mean "keep").
 *
 * Wheels may be run as many times as you like before moving on; the
 * records accumulate and the mean is what gets written. Turns likewise.
 *
 * ## What Done writes
 *
 * The averaged wheel diameter, the track width and the slip, through
 * `lib/calibrationWrite.ts` -- the `SET`s for immediate effect and
 * `RUN calsave` so they survive the power cycle. After that the
 * per-run records are dropped: they were only ever there to be
 * averaged, and the robot is now the record.
 *
 * ## Standard deviation, not percent spread
 *
 * See `lib/calibration.ts`'s `stdDev`. One run shows no spread figure
 * at all rather than 0.00, because one run has no spread -- which is
 * not the same as a spread of zero.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SnapshotLink } from "@robot-console/host/src/wsMessages.js";
import { useLinkLog, useSendable, useWheelsTapeCm, useWsActions } from "../ws/WsProvider";
import { isLinkUsable } from "../deviceDisplay";
import {
  CALIBRATION_IMAGE_BASELINE_DIAMETER_MM,
  calibToDiameterMm,
  deriveCalibration,
  mean,
  parsePositiveNumber,
  round,
  stdDev,
  type CalibrationPatch,
  type CalibrationState,
} from "../lib/calibration";
import { buildCalibrationWrites, describeCalibrationWrites, writeCalibration } from "../lib/calibrationWrite";
import { mmToCm } from "../lib/units";
import "./NewCalibrationPanel.css";
import { deriveCalStoreState } from "./CalibrationStore";
import {
  deriveTurnCalibrationRun,
  deriveWheelsCalibrationRun,
  type TurnCalibrationRun,
  type WheelsCalibrationRun,
} from "../lib/calibrationRun";

/** The firmware's own declared default for `calwheels (cm:number=90.5)`,
 * used when the host has no `ROBOT_CONSOLE_CALWHEELS_CM` configured. */
const DEFAULT_TAPE_CM = "90.5";

/** `calturn (edges:number=10)`. Fixed: the firmware rounds whatever it
 * is given to the nearest valid 8n+2 anyway, and 10 is the only value
 * anybody used -- so it is no longer a control (stakeholder, 2026-09-19). */
const TURN_EDGES = "10";

/** How long a single calibration run may go without reaching a terminal
 * event before this panel stops waiting for it.
 *
 * ## Why a deadline exists at all (stakeholder, 2026-09-20)
 *
 * "We're having the robot console lock up when we're doing calibration
 * ... it says it's running the wheel calibration. There's just
 * resolutely nothing happening."
 *
 * A run ended on exactly three things (`lib/calibrationRun.ts`): a
 * `.result`, a `.fail`, or a bare `err` reply. Nothing else. So any run
 * that could never produce one of those -- the link dropped mid-drive,
 * the robot reset, the firmware silently ignored the verb -- left
 * `pending` set forever, `running` true forever, and every button on
 * this panel disabled behind `disabled={!linkOpen || running}`. The
 * panel said "Running the wheel calibration…" and there was no way out
 * but a page reload. The robot was not hanging; this component simply
 * had no concept of giving up.
 *
 * ## Why two minutes
 *
 * It has to clear the slowest honest run by a wide margin, because
 * cutting off a calibration that was about to succeed is a worse
 * failure than waiting too long: the student loses the drive AND the
 * result. `calwheels` drives the tape-measured course (about 90 cm,
 * configured by `ROBOT_CONSOLE_CALWHEELS_CM`) at calibration speed, `calturn` does ten edges; both are
 * tens of seconds, not minutes. Two minutes is comfortably past either
 * and still short enough that nobody stares at a dead panel for long.
 *
 * This is the backstop, not the main mechanism -- a dropped link is
 * caught immediately and precisely by the effect below, which does not
 * wait for this at all. */
const RUN_DEADLINE_MS = 120_000;

/** How often the queued `_calshow` is sent again while a run waits for
 * its result, and how many times -- its reply can be dropped too, and
 * the robot's run queue holds eight. */
const STORE_PROBE_EVERY_MS = 20_000;
const STORE_PROBE_REPEATS = 3;

/** A finished wheel run worth keeping: the diameter it measured. */
interface WheelRecord {
  diameterMm: number;
  /** The wheel-calibration constant the robot was running during the
   * run, as a diameter. The NEXT turn run's `b` is denominated in the
   * last one of these, not in the mean -- see `reportedWithDiameterMm`
   * below. */
  ranWithMm: number;
}

interface TurnRecord {
  /** `calturn.result`'s own `b`, uncorrected. */
  bCm: number;
  /** The firmware's own slip (`tw / b`) -- its baked track-width record
   * divided by what it just measured. Kept for the record; the slip the
   * table shows comes from the caliper width when there is one. */
  firmwareSlip: number;
}

export interface NewCalibrationPanelProps {
  link: SnapshotLink;
  state: CalibrationState;
  onPatch: (patch: CalibrationPatch) => void;
  /** Asked to re-read the robot's stored calibration after a run. */
  onStoreChanged?: (() => void) | undefined;
}

type Pending = { kind: "wheels" | "turns"; startId: number };

export function NewCalibrationPanel({ link, state, onPatch, onStoreChanged }: NewCalibrationPanelProps) {
  const linkId = link.id;
  const sendable = useSendable();
  const linkOpen = isLinkUsable(link) && sendable;
  const { sendCommand } = useWsActions();
  const log = useLinkLog(linkId);

  const [started, setStarted] = useState(false);
  const [wheelRecords, setWheelRecords] = useState<WheelRecord[]>([]);
  const [turnRecords, setTurnRecords] = useState<TurnRecord[]>([]);
  const [pending, setPending] = useState<Pending | undefined>(undefined);
  const configuredTapeCm = useWheelsTapeCm();
  const [editedTapeText, setTapeText] = useState<string | undefined>(undefined);
  const tapeText = editedTapeText ?? (configuredTapeCm !== undefined ? String(configuredTapeCm) : DEFAULT_TAPE_CM);
  const [writtenNote, setWrittenNote] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  /** The wheel diameter the robot was running when the turn records were
   * spun -- what their `b` is denominated in. */
  const [turnRanWithMm, setTurnRanWithMm] = useState<number | undefined>(undefined);
  const tapeCm = parsePositiveNumber(tapeText);

  // The run's window is anchored on the log entry *id* minted at the
  // click, not an array index -- a bounded log ring trimmed from the
  // front would otherwise slide an index-based window out from under a
  // long-lived tab. (Same reasoning as the wizards this replaces.)
  const run = useMemo<WheelsCalibrationRun | TurnCalibrationRun | undefined>(() => {
    if (!pending) return undefined;
    const slice = log.filter((entry) => entry.id >= pending.startId);
    const before = deriveCalStoreState(log.filter((entry) => entry.id < pending.startId));
    return pending.kind === "turns" ? deriveTurnCalibrationRun(slice, before) : deriveWheelsCalibrationRun(slice, before);
  }, [log, pending]);

  const running = run?.kind === "running";

  /** Stop waiting for the current run and say why.
   *
   * Clearing `pending` is what actually unsticks the panel: `run` is
   * derived from it, so `running` goes false in the same render and
   * every control gated on `!linkOpen || running` comes back. A late
   * `.result` that arrives afterwards is ignored rather than folded in
   * -- `pending` is gone, so the settle effect never sees it -- which
   * is the right call for a run we have already told the student we
   * stopped believing in. */
  const abandonRun = useCallback((why: string) => {
    setPending(undefined);
    setFailure(why);
  }, []);

  const runLabel = pending?.kind === "wheels" ? "wheel calibration" : "turn calibration";

  // A dropped link ends the run immediately, by name. This is the case
  // the stakeholder actually hit: the relay bridge to the robot went
  // away mid-calibration, the console knew (the relay page said "Not
  // linked"), and this panel carried on claiming the run was in
  // progress. A `.result` cannot cross a link that no longer exists, so
  // there is nothing to wait for and no reason to make anyone wait the
  // full RUN_DEADLINE_MS to be told.
  //
  // Gated on `isLinkUsable(link)` alone, NOT on `linkOpen` -- `linkOpen`
  // also folds in `useSendable()`, which goes false on a brief
  // host-socket blip that the robot itself knows nothing about. A run
  // that survives such a blip should be allowed to finish; the deadline
  // below covers it if it does not.
  const linkUsable = isLinkUsable(link);
  const linkLabel = link.label;
  useEffect(() => {
    if (!pending || linkUsable) return;
    abandonRun(
      `The link to ${linkLabel} dropped during the ${pending.kind === "wheels" ? "wheel" : "turn"} calibration, ` +
        "so its result can never arrive. Reconnect the robot and run it again — nothing was stored.",
    );
  }, [pending, linkUsable, linkLabel, abandonRun]);

  // The backstop: the link looks fine but no terminal event ever came.
  // Keyed on `pending` (a new object per run), so each run gets its own
  // fresh deadline and the timer is torn down the moment the run
  // settles normally.
  useEffect(() => {
    if (!pending) return undefined;
    const kind = pending.kind;
    const timer = setTimeout(() => {
      abandonRun(
        `The ${kind === "wheels" ? "wheel" : "turn"} calibration did not report a result within two minutes. ` +
          "The robot may have stopped, reset, or never started the routine — check it, then run it again.",
      );
    }, RUN_DEADLINE_MS);
    return () => clearTimeout(timer);
  }, [pending, abandonRun]);

  useEffect(() => {
    if (!pending) return undefined;
    let sent = 0;
    const timer = setInterval(() => {
      sendCommand(linkId, "RUN", ["_calshow"]);
      if (++sent >= STORE_PROBE_REPEATS) clearInterval(timer);
    }, STORE_PROBE_EVERY_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one probe schedule per run
  }, [pending]);

  // A terminal run is folded into the records exactly once. Keyed on
  // the pending window's own startId so a re-render cannot double-count
  // a run, which would quietly bias the mean.
  const settledRef = useRef<number | undefined>(undefined);
  const patchRef = useRef(onPatch);
  patchRef.current = onPatch;
  useEffect(() => {
    if (!pending || !run || run.kind === "running") return;
    if (settledRef.current === pending.startId) return;
    settledRef.current = pending.startId;

    if (pending.kind === "wheels") {
      const wheels = run as WheelsCalibrationRun;
      if (wheels.kind === "succeeded" || wheels.kind === "recovered") {
        const diameterMm = wheels.kind === "succeeded" ? round(wheels.result.diameterMm, 2) : calibToDiameterMm(wheels.calib);
        const ranWithMm = calibToDiameterMm(wheels.kind === "succeeded" ? wheels.result.wasCalib : wheels.wasCalib);
        setWheelRecords((previous) => [...previous, { diameterMm, ranWithMm }]);
        // A new wheel invalidates every turn measured against the old
        // one -- the whole reason this panel gates the flow. Clearing
        // the derived track width and slip is part of that
        // invalidation, and belongs HERE, next to the cause: until
        // 2026-09-19 it lived in the `bMean === undefined` effect
        // below, which also fires when Done empties the records after
        // writing them -- so pressing Done wiped the effective track
        // width and slip out of the table *milliseconds after sending
        // them to the robot*, and the panel that had just said
        // "Written to the robot" sat next to a table saying "run the
        // turn calibration". Reported by the stakeholder, 2026-09-19.
        setTurnRecords([]);
        patchRef.current({ reportedTrackWidthCm: undefined, firmwareSlip: undefined });
        setFailure(undefined);
      } else {
        setFailure(describeFailure("wheel", wheels));
      }
    } else {
      const turn = run as TurnCalibrationRun;
      if (turn.kind === "succeeded" || turn.kind === "recovered") {
        setTurnRecords((previous) => [...previous, { bCm: turn.result.b, firmwareSlip: turn.result.slip }]);
        setFailure(undefined);
      } else {
        setFailure(describeFailure("turn", turn));
      }
    }
    setPending(undefined);
    onStoreChanged?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- folds once per settled window
  }, [run, pending]);

  // The averages feed the Current calibration table as they accumulate,
  // so the table always shows what Done would write.
  const wheelMean = useMemo(() => mean(wheelRecords.map((record) => record.diameterMm)), [wheelRecords]);
  const wheelSd = useMemo(() => stdDev(wheelRecords.map((record) => record.diameterMm)), [wheelRecords]);
  const bMean = useMemo(() => mean(turnRecords.map((record) => record.bCm)), [turnRecords]);
  const slipSd = useMemo(() => stdDev(turnRecords.map((record) => record.firmwareSlip)), [turnRecords]);

  useEffect(() => {
    if (wheelMean === undefined) return;
    patchRef.current({ wheelDiameterMm: round(wheelMean, 2), wheelDiameterSource: "distance-calibration" });
  }, [wheelMean]);
  useEffect(() => {
    // No records is NOT the same as no calibration: Done empties them
    // on purpose once they have been averaged and written. So this
    // effect only ever writes a fresh measurement up, never clears one
    // -- matching the wheel effect above, which has always bailed
    // rather than cleared. Invalidation is the wheels branch's job.
    if (bMean === undefined) return;
    // `b` is denominated in the wheel the robot was RUNNING for the
    // spin -- the last wheel run's own result, which `calwheels` stored
    // on the robot as it finished, or the diameter `begin("turns")` SET
    // on the robot when there was no wheel run -- not in the mean this
    // console is about to write. Getting this wrong rescales the track
    // width by the difference between the two.
    patchRef.current({
      reportedTrackWidthCm: round(bMean, 3),
      reportedWithDiameterMm: turnRanWithMm ?? state.reportedWithDiameterMm ?? CALIBRATION_IMAGE_BASELINE_DIAMETER_MM,
      firmwareSlip: mean(turnRecords.map((record) => record.firmwareSlip)),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- driven by the records, not by `state`
  }, [bMean, turnRanWithMm]);

  const hasWheels = wheelRecords.length > 0;
  const hasTurns = turnRecords.length > 0;
  /** The turn run's one prerequisite: some wheel diameter to measure
   * against -- measured, typed, or read back from the robot. */
  const diameterMm = state.wheelDiameterMm;
  const hasDiameter = diameterMm !== undefined && diameterMm > 0;

  // EXACTLY ONE BUTTON IS BLUE: the one to press next (stakeholder,
  // 2026-09-19). The flow already decides which buttons exist; this
  // decides which of them is the call to action, so the accent moves
  // down the panel as the run progresses rather than sitting on Start
  // forever. With no wheel diameter the wheels come first; with one,
  // the turn is next. Re-running wheels discards the turn records, so
  // it sends the accent back to "turns".
  const nextStep: "start" | "wheels" | "turns" | "done" = !started
    ? "start"
    : hasTurns
      ? "done"
      : hasDiameter
        ? "turns"
        : "wheels";
  const accent = (step: typeof nextStep): string => (step === nextStep ? "new-calibration-next" : "");

  function begin(kind: "wheels" | "turns"): void {
    if (!linkOpen || running) return;
    if (kind === "turns" && !hasDiameter) return;
    const last = log[log.length - 1];
    setWrittenNote(undefined);
    // Clear any abandonment message from a previous attempt -- leaving
    // "the link dropped" on screen beside a run that is now genuinely
    // under way reads as if the new run had failed too.
    setFailure(undefined);
    setPending({ kind, startId: last ? last.id + 1 : 0 });
    if (kind === "wheels") {
      if (tapeCm === undefined) return;
      // 0 is the firmware's own "unknown wheel" sentinel, and unknown is
      // the honest answer: a robot being calibrated is a robot whose
      // wheel is in question.
      sendCommand(linkId, "RUN", ["calwheels", String(tapeCm), "0"]);
      sendCommand(linkId, "RUN", ["_calshow"]);
    } else {
      if (hasWheels) {
        // `calwheels` stored its own result on the robot as it finished.
        setTurnRanWithMm(wheelRecords[wheelRecords.length - 1]!.diameterMm);
      } else {
        // No wheel run this session: put the table's diameter on the
        // robot first, so the spin is made against the number shown.
        sendCommand(linkId, "SET", ["wheel_diameter", String(diameterMm)]);
        setTurnRanWithMm(diameterMm);
      }
      sendCommand(linkId, "RUN", ["calturn", TURN_EDGES]);
      sendCommand(linkId, "RUN", ["_calshow"]);
    }
  }

  function handleStart(): void {
    // No diameter yet: ask the robot again, so a wheel it stored since
    // the page first asked unlocks Calibrate turns without a wheel run.
    if (!hasDiameter) onStoreChanged?.();
    setStarted(true);
    setWheelRecords([]);
    setTurnRecords([]);
    setTurnRanWithMm(undefined);
    setPending(undefined);
    setFailure(undefined);
    setWrittenNote(undefined);
    settledRef.current = undefined;
  }

  function handleDone(): void {
    const derived = deriveCalibration(state);
    const writes = buildCalibrationWrites(state, derived);
    if (writes.length === 0 || !linkOpen) return;
    writeCalibration(sendCommand, linkId, writes);
    setWrittenNote(`Written to the robot — ${describeCalibrationWrites(writes)}.`);
    // The per-run records existed to be averaged and have been. What
    // survives is the calibration itself, on the robot and in the table.
    setWheelRecords([]);
    setTurnRecords([]);
    setStarted(false);
    onStoreChanged?.();
  }

  return (
    <div className="robot-page-panel new-calibration" aria-label="New calibration">
      <h3>New calibration</h3>

      {!started && (
        <button
          type="button"
          className={`new-calibration-start ${accent("start")}`}
          data-testid="new-calibration-start"
          disabled={!linkOpen}
          onClick={handleStart}
        >
          Start
        </button>
      )}

      {started && (
        <>
          <div className="new-calibration-step">
            <label htmlFor="new-calibration-tape">Tape-measured line-to-line distance</label>{" "}
            <input
              id="new-calibration-tape"
              type="number"
              inputMode="decimal"
              step="0.1"
              min="1"
              value={tapeText}
              onChange={(event) => setTapeText(event.target.value)}
            />{" "}
            cm
          </div>

          <div className="new-calibration-step">
            <button
              type="button"
              className={accent("wheels")}
              data-testid="new-calibration-wheels"
              disabled={!linkOpen || running || tapeCm === undefined}
              onClick={() => begin("wheels")}
            >
              Calibrate wheels
            </button>
            {hasWheels && (
              <span className="new-calibration-stat" data-testid="new-calibration-wheel-stat">
                {wheelRecords.length} {wheelRecords.length === 1 ? "run" : "runs"} · mean{" "}
                {round(mmToCm(wheelMean!), 3)} cm{wheelSd !== undefined ? ` · sd ${mmToCm(wheelSd)} cm` : ""}
              </span>
            )}
          </div>

          <div className="new-calibration-step">
            <button
              type="button"
              className={accent("turns")}
              data-testid="new-calibration-turns"
              disabled={!linkOpen || running || !hasDiameter}
              onClick={() => begin("turns")}
            >
              Calibrate turns
            </button>
            {!hasDiameter && (
              <span className="new-calibration-stat" data-testid="new-calibration-turns-needs-diameter">
                needs a wheel diameter — calibrate the wheels, or type the diameter into the table
              </span>
            )}
            {hasTurns && (
              <span className="new-calibration-stat" data-testid="new-calibration-turn-stat">
                {turnRecords.length} {turnRecords.length === 1 ? "run" : "runs"} · mean b {round(bMean!, 2)} cm
                {slipSd !== undefined ? ` · slip sd ${round(slipSd, 4)}` : ""}
              </span>
            )}
          </div>

          {(hasWheels || hasTurns) && (
            <div className="new-calibration-step">
              <button
                type="button"
                className={`new-calibration-done ${accent("done")}`}
                data-testid="new-calibration-done"
                disabled={!linkOpen || running}
                onClick={handleDone}
              >
                Done
              </button>
              <span className="new-calibration-stat">
                {hasTurns
                  ? "writes the averages to the robot"
                  : "writes the wheel diameter; the robot keeps its current turn calibration"}
              </span>
            </div>
          )}

          {running && (
            <div className="new-calibration-step">
              <p className="new-calibration-running" role="status" data-testid="new-calibration-running">
                Running the {runLabel}…
              </p>
              {/* The third thing the stakeholder asked for: a way out
                  that does not require reloading the page. Deliberately
                  worded "Stop waiting", not "Stop" -- it ends the
                  CONSOLE's wait, it does not command the robot to halt.
                  Claiming otherwise would be worse than offering
                  nothing, since a student would press it expecting a
                  moving robot to stop and it would keep driving. The
                  robot's own A/B button stop is the control that
                  actually halts it (see `isButtonStop` in
                  lib/calibration.ts). */}
              <button
                type="button"
                className="new-calibration-stop"
                data-testid="new-calibration-stop"
                onClick={() =>
                  abandonRun(
                    `Stopped waiting for the ${runLabel}. The robot was not told to stop — if it is still moving, ` +
                      "press A or B on the robot itself.",
                  )
                }
              >
                Stop waiting
              </button>
            </div>
          )}
        </>
      )}

      {failure && (
        <p className="new-calibration-failure" role="status" data-testid="new-calibration-failure">
          {failure}
        </p>
      )}
      {writtenNote && (
        <p className="new-calibration-written" role="status" data-testid="new-calibration-written">
          {writtenNote}
        </p>
      )}
    </div>
  );
}

/** One line a student can act on, for every non-success terminal state.
 * The wizards this replaces rendered these at length; the detail is
 * still in the console on the left, which is where a run's own lines
 * land. */
function describeFailure(which: "wheel" | "turn", run: WheelsCalibrationRun | TurnCalibrationRun): string {
  const label = which === "wheel" ? "wheel calibration" : "turn calibration";
  if (run.kind === "failed") {
    const implied = "implied" in run && run.implied !== undefined ? ` (the run implies a ${mmToCm(run.implied)} cm wheel)` : "";
    return `The ${label} failed: ${run.why}${implied}. Nothing was recorded.`;
  }
  if (run.kind === "run-error") {
    return `The robot refused to run the ${label} — it may be running an older program. Nothing was recorded.`;
  }
  if (run.kind === "unreadable") {
    return `The ${label} answered, but the reply could not be read. Nothing was recorded.`;
  }
  if (run.kind === "lost") {
    return (
      `The ${label} finished, but its result never reached the console (the robot's link dropped it). ` +
      "Nothing was recorded here — run it again."
    );
  }
  return `The ${label} did not finish. Nothing was recorded.`;
}
