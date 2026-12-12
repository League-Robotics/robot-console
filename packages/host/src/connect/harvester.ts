/**
 * harvester.ts — the real implementation behind `connect/connector.ts`'s
 * {@link HarvesterAttach} seam (sprint 015 ticket 003; issue
 * `rearch-05-connector-reconciler-harvester-retire-deviceregistry.md`;
 * `docs/design/architecture.md` §8). Ticket 001 stubbed the seam with a
 * no-op default so the connector did not have to wait for this module to
 * exist; this is that real implementation, wired in by whichever caller
 * constructs the connector (ticket 005's composition root).
 *
 * Per open {@link ConnectedSession}, salvaged near-verbatim from
 * `deviceRegistry.ts`'s own per-endpoint bookkeeping (line numbers as of
 * this sprint's own review pass, `docs/reviews/2026-09-11/01-host-device-
 * model.md`):
 *
 * - `handleInboundLine` (`:3349-3408`) — dispatch on `decoded.verb`.
 * - `handleTelemetryLine` (`:3502-3520`) — `thdr`/`t` zipping via
 *   `@robot-console/protocol`'s `TelemetryDecoder`.
 * - `adoptStatusNext` (`:3531-3543`) — silently resync the session's own
 *   next-id counter when a `status` reply's `next=` field disagrees and
 *   nothing is pending.
 * - `reportDesyncIfNeeded` (`:3705-3729`) — a resync notice, once per
 *   episode, never once per send.
 * - `startRobotProbes`/`pollStatus` (`:3579-3645`) — the unsequenced `ID`
 *   probe sent once per identify, and the `STATUS` poll plus its
 *   watchdog.
 *
 * ## What changed from the original
 *
 * Two deliberate differences, both per this ticket's own Description:
 *
 * - The missed-poll watchdog applies to **every** transport, not only
 *   WiFi (the original's `WIFI_POLL_MISS_LIMIT` gate was itself a
 *   stand-in for "this link can go silent without the OS telling us",
 *   which is just as true of a radio/mbrelay hop as it is of WiFi).
 * - Exactly one error path: {@link ConnectedSession.link}'s own
 *   `onClose`, and the missed-poll watchdog, both funnel through one
 *   internal `fail()` that writes `links.state = 'unresponsive'` at most
 *   once and stops polling — never an emit per poll, per this ticket's
 *   own acceptance criteria. The old module's `sessionError`/`emitDevices`/
 *   `emitError` fan-out has no equivalent here: this module owns no
 *   broadcast of its own (ticket 004's wire contract reads `links`/
 *   `sessions` rows through the store's own change feed instead).
 *
 * Telemetry (`thdr`/`t`) is deliberately never written to `sessions` —
 * matches the original's own "no `emitDevices` on the 20 Hz path"
 * discipline — and is instead forwarded to {@link HarvesterDeps.onTelemetry},
 * an injectable sink ticket 004's snapshot projection wires up for real.
 * A resync notice ({@link reportDesyncIfNeeded}'s old text) is forwarded
 * the same way, via {@link HarvesterDeps.onNotice}; both default to a
 * no-op so this module has no hard dependency on either not existing yet.
 *
 * ## `STATUS` poll defers to a foreign query in flight (018-009)
 *
 * `pollStatus()` checks `link.hasPendingUnsequencedQuery` before every
 * tick and skips sending `STATUS` entirely while it is `true` — see
 * `link/LineLink.ts`'s own module doc comment, "Unsequenced query resend
 * and poll/query serialization", for the full rationale and the bench
 * evidence (a student's own `send-command ID` racing this poll's
 * `STATUS` on the same lossy radio hop) that motivated it. A skipped
 * tick is not counted as a missed poll. This module's own two
 * `sendUnsequenced` calls (the initial `ID` probe just below, and the
 * poll's own `STATUS` a few lines down) deliberately stay on that plain
 * method rather than `sendUnsequencedQuery` — gating the poll on its own
 * prior send would let a link that never answers at all starve every
 * later tick indefinitely, defeating the missed-poll watchdog below.
 */
import {
  TelemetryDecoder,
  deviceIdToName,
  isHardwareRadioPair,
  parseIdReply,
  type AckNackEvent,
  type DecodedLine,
} from "@robot-console/protocol";
import type { RobotFunction, RobotStatus } from "../wsMessages.js";
import type { Store } from "../store/index.js";
import type { ConnectedSession, HarvesterAttach } from "./connector.js";
import { createStatusPollControl, type StatusPollControl } from "./statusPollControl.js";

/** `STATUS` poll cadence — matches `deviceRegistry.ts`'s own
 * `DeviceRegistryOptions.statusPollIntervalMs` default. */
export const DEFAULT_STATUS_POLL_INTERVAL_MS = 2000;
/** Missed-`STATUS`-poll ceiling before a link is declared dead —
 * `deviceRegistry.ts`'s own `WIFI_POLL_MISS_LIMIT`, generalized to every
 * transport per this module's own doc comment. */
export const DEFAULT_MISSED_POLL_LIMIT = 3;

/** Missed-poll ceiling for a `wifi` link (never lower than the configured
 * one). Stakeholder bench (2026-09-14): a Wi-Fi robot's module can hold
 * a queued reply for several seconds while the robot is still alive, and
 * 3 x 2 s declared tovez dead mid-reply. */
export const WIFI_MISSED_POLL_LIMIT = 5;

/** Missed-poll ceiling for a radio link (never lower than the configured
 * one). Measured 2026-11-14 (mbtools `captures/radio/`): a robot whose
 * channel sits under the garage Wi-Fi loses 18% of STATUS round trips at
 * rest and over 60% while the Wi-Fi is busy, in bursts. Three misses
 * dropped such a link every few minutes although it was alive. */
export const RADIO_MISSED_POLL_LIMIT = 10;

/** After an unanswered `STATUS` on a radio link, ask again this soon
 * instead of waiting a whole poll interval, so the larger ceiling above
 * still finds a dead link in about 2 + 9 x 0.5 = 6.5 s. */
export const RADIO_POLL_RETRY_MS = 500;

/** At most this often a telemetry frame refreshes `sessions.answered_at`
 * -- often enough that a link only streaming telemetry still reads as
 * Linked, rarely enough to stay off the 20 Hz write path. */
export const TELEMETRY_ALIVE_SYNC_MS = 2000;

/** One decoded `thdr`/`t` event, forwarded to {@link HarvesterDeps.onTelemetry} —
 * mirrors `wsMessages.ts`'s own `TelemetryMessage` shape minus the
 * envelope (`type`/`endpointId`), which is ticket 004's concern, not
 * this module's. */
export interface HarvesterTelemetryEvent {
  header?: readonly string[];
  frame?: Record<string, string>;
}

export interface HarvesterDeps {
  /** Wall-clock reader for every store timestamp. Defaults to
   * `Date.now`. */
  now?: () => number;
  /** `STATUS` poll cadence. Defaults to {@link DEFAULT_STATUS_POLL_INTERVAL_MS}.
   * `0` disables polling entirely (tests only — production never sets
   * this). */
  statusPollIntervalMs?: number;
  /** Missed-poll ceiling. Defaults to {@link DEFAULT_MISSED_POLL_LIMIT}. */
  missedPollLimit?: number;
  /** Radio re-ask delay. Defaults to {@link RADIO_POLL_RETRY_MS}. */
  radioPollRetryMs?: number;
  /** Per-link poll on/off switch — see `statusPollControl.ts`. Defaults
   * to one with nothing paused. */
  statusPolling?: StatusPollControl;
  /** `thdr`/`t` sink — see the module doc comment. Defaults to a no-op. */
  onTelemetry?: (linkId: string, event: HarvesterTelemetryEvent) => void;
  /** Called with the radio address a robot reports in a STATUS reply over a
   * direct (non-radio) link while its radio is on. */
  onRobotRadio?: (session: ConnectedSession, channel: number, group: number) => void;
  /** Resync-notice sink — see the module doc comment. Defaults to a
   * no-op. */
  onNotice?: (linkId: string, message: string) => void;
}

/** Parse a `status k=v ...` reply's fields (robot firmware
 * `wire_handler.cpp` `execStatus`) into a {@link RobotStatus}. Salvaged
 * verbatim from `deviceRegistry.ts:1031-1053` (deleted by this same
 * ticket) — see that function's own original doc comment: the named
 * booleans come from the `flags=<hex>` bitfield (`wire_adapter.h`: bit0
 * ready, bit1 estopped, bit2 stall-halted, bit3 lease-expired); a field
 * with no `=` is kept under its own text with an empty value rather than
 * dropped. */
function parseStatusReply(fields: readonly string[], now: number): RobotStatus {
  const map: Record<string, string> = {};
  for (const field of fields) {
    const eq = field.indexOf("=");
    if (eq === -1) {
      map[field] = "";
    } else {
      map[field.slice(0, eq)] = field.slice(eq + 1);
    }
  }
  const flagsText = map["flags"];
  const flags = flagsText !== undefined ? Number.parseInt(flagsText, 16) : Number.NaN;
  const bit = (n: number): boolean => Number.isFinite(flags) && (flags & (1 << n)) !== 0;
  return {
    receivedAt: now,
    fields: map,
    ready: Number.isFinite(flags) ? bit(0) : map["ready"] === "1",
    active: map["active"] === "1",
    estopped: bit(1),
    stallHalted: bit(2),
    leaseExpired: bit(3),
  };
}

/**
 * Build the real {@link HarvesterAttach} implementation bound to `store`.
 * See the module doc comment for the full contract.
 */
export function createHarvester(store: Store, deps: HarvesterDeps = {}): HarvesterAttach {
  const now = deps.now ?? (() => Date.now());
  const statusPollIntervalMs = deps.statusPollIntervalMs ?? DEFAULT_STATUS_POLL_INTERVAL_MS;
  const missedPollLimit = deps.missedPollLimit ?? DEFAULT_MISSED_POLL_LIMIT;
  const radioPollRetryMs = deps.radioPollRetryMs ?? RADIO_POLL_RETRY_MS;
  const statusPolling = deps.statusPolling ?? createStatusPollControl();
  const onTelemetry = deps.onTelemetry ?? (() => {});
  const onNotice = deps.onNotice ?? (() => {});

  // ---------------------------------------------------------------------
  // Sprint 019 ticket 003 (SUC-003; issue
  // `harvester-has-no-teardown-seam.md`): `HarvesterAttach.stop()`'s own
  // implementation. One entry per still-live attached session -- `fail()`
  // (below) removes its own session's entry the moment it runs, so this
  // set only ever holds sessions `stop()` still needs to reach (a session
  // that already died naturally needs nothing further done to it). A
  // session attached after `stop()` has already run (a race `runtime.ts`'s
  // own ordering makes vanishingly unlikely today, but not impossible --
  // `stop()` runs before `store.close()`, not before every other
  // collaborator) starts pre-failed instead of being added here at all,
  // per `attach()`'s own `harvesterStopped` check below.
  // ---------------------------------------------------------------------
  interface AttachedSessionControl {
    stopPolling: () => void;
    markFailed: () => void;
  }
  const attachedSessions = new Set<AttachedSessionControl>();
  let harvesterStopped = false;

  return {
    attach(session: ConnectedSession): void {
      const { linkId, link, classification } = session;
      const overRadio = session.transport === "radio" || session.transport === "mbrelay";
      const pollLimit = overRadio
        ? Math.max(missedPollLimit, RADIO_MISSED_POLL_LIMIT)
        : session.transport === "wifi"
          ? Math.max(missedPollLimit, WIFI_MISSED_POLL_LIMIT)
          : missedPollLimit;
      const pollRetryMs = overRadio ? radioPollRetryMs : 0;
      let lastAliveSync = 0;

      let functions: RobotFunction[] = [];
      // The robot answers `FUNCS` with one `funcs` line per registered
      // verb and **no end-of-list sentinel**, so replies alone cannot
      // distinguish "a second batch" from "more of the first". Before
      // this, every `funcs` line was appended unconditionally, so a
      // second `FUNCS` (Refresh, a remount, a reconnect, the calibration
      // page's own probe) doubled the list -- reported live 2026-09-18
      // with every verb listed twice in the Functions dropdown, after the
      // firmware side proved the robot emits each exactly once.
      //
      // The doubling was the visible half. The dangerous half is that an
      // append-only list can hold entries from a *previous* firmware or a
      // previous robot, and `packages/ui`'s calibration wizards gate their
      // Go button on a function being present in it -- so a stale entry
      // could light up a button the robot cannot honor. That gate is the
      // only thing standing between a one-click calibration and a robot
      // running different firmware entirely.
      //
      // Reset on *send*, not on first reply: the send is the one
      // unambiguous moment, and it also survives a dropped first batch,
      // where resetting on first-reply would keep the stale list.
      const unsubscribeQuerySent = link.onQuerySent((verb) => {
        if (verb.toUpperCase() === "FUNCS") {
          functions = [];
          syncSession({ functions });
        }
      });
      let pollAwaitingStatus = false;
      let pollMisses = 0;
      let desyncNotified = false;
      // Pre-failed if this harvester's own `stop()` already ran -- see
      // this function's own `attachedSessions`/`harvesterStopped` doc
      // comment just above.
      let failed = harvesterStopped;
      let pollTimer: ReturnType<typeof setInterval> | undefined;
      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      const telemetryDecoder = new TelemetryDecoder();

      function clearRetry(): void {
        if (retryTimer !== undefined) {
          clearTimeout(retryTimer);
          retryTimer = undefined;
        }
      }

      function markAlive(): void {
        pollAwaitingStatus = false;
        pollMisses = 0;
        clearRetry();
      }

      function stopPolling(): void {
        clearRetry();
        if (pollTimer !== undefined) {
          clearInterval(pollTimer);
          pollTimer = undefined;
        }
        // Drop the query-sent subscription on the same path that stops
        // the poll timer: every teardown route (natural failure,
        // `onClose`, and the harvester's own `stop()`) already funnels
        // through here, so this cannot outlive the session. Sprint 019
        // ticket 003 and sprint 021 ticket 003 were both about teardown
        // paths that did not actually tear everything down; not adding a
        // third.
        unsubscribeQuerySent();
      }

      const sessionControl: AttachedSessionControl = {
        stopPolling,
        markFailed: () => {
          failed = true;
        },
      };
      attachedSessions.add(sessionControl);

      /** The one error path (module doc comment): writes `unresponsive`
       * at most once and stops polling for good -- neither `onClose` nor
       * a later missed-poll tick can re-enter once this has run.
       *
       * Bench defect 010 addendum (2026-09-13, "dead transport leaves
       * session, blocks reconnect"): also closes `link` itself. A
       * missed-poll-detected death (the watchdog branch below) is, on
       * its own, only ever a `links.state` write -- the transport is
       * still nominally open, so nothing raises `LineLink.onClose`, and
       * `connect/reconciler.ts`'s own teardown (the single owner of a
       * `sessions` row -- see that module's doc comment) never runs. A
       * real `onClose`-triggered `fail()` call already has an idempotent
       * `link.close()` to make (the stream is already closed at that
       * point), so this is a no-op there; it is exactly what closes the
       * transport for the watchdog branch, converging both causes of
       * death on the one `onClose` event the reconciler reacts to. */
      function fail(reason: string): void {
        if (failed) {
          return;
        }
        failed = true;
        stopPolling();
        // This session died on its own -- `stop()` no longer needs to
        // reach it (see `attachedSessions`'s own doc comment above).
        attachedSessions.delete(sessionControl);
        // Stakeholder bench (2026-09-14): turning a link off closes its
        // transport, and this `onClose` can land after the reconciler has
        // already recorded `closed_by_user` -- which must stand, not read
        // "unresponsive · link closed". Keyed on `state` alone: the
        // `userClosed` flag outlives a later reopen.
        const current = store.reconcilerRows().links.find((row) => row.id === linkId);
        if (current?.state !== "closed_by_user") {
          store.setLinkState({ id: linkId, state: "unresponsive", at: now(), reason });
        }
        void link.close(new Error(reason));
      }

      function pollStatus(): void {
        if (failed || !link.isOpen) {
          return;
        }
        // Turned off from the Diagnostics tab. Nothing is sent, so the
        // missed-poll watchdog has nothing to count either: a poll left
        // unanswered before the switch must not be held against the link
        // when polling resumes.
        if (statusPolling.isPaused(linkId)) {
          markAlive();
          return;
        }
        // 018-009: never send our own STATUS poll while a foreign
        // (student-originated, `server.ts`'s `send-command`) unsequenced
        // query is still awaiting its own reply/resend on this same
        // link -- bench evidence against the real `torture` radio pool
        // showed two near-simultaneous unprefixed sends (a student's own
        // `ID` racing this poll's own `STATUS`) can be merged or dropped
        // by a lossy relay hop. Skipping here is not a miss: nothing was
        // sent, so nothing could have gone unanswered -- the next tick,
        // `statusPollIntervalMs` later, tries again once the foreign
        // query has settled. See `LineLink.hasPendingUnsequencedQuery`'s
        // own doc comment.
        if (link.hasPendingUnsequencedQuery) {
          return;
        }
        if (pollAwaitingStatus) {
          // The retry timer is already re-asking and counting.
          if (retryTimer !== undefined) {
            return;
          }
          pollMisses += 1;
          if (pollMisses >= pollLimit) {
            fail(`no reply to ${pollLimit} STATUS polls -- link presumed dead`);
            return;
          }
        }
        try {
          link.sendUnsequenced("STATUS");
          pollAwaitingStatus = true;
        } catch {
          // A failed write is not, on its own, evidence the link is
          // dead -- the missed-poll ceiling (or `onClose`) is what
          // decides that; see this function's own "exactly one error
          // path" doc comment.
        }
        if (pollRetryMs > 0 && pollAwaitingStatus) {
          clearRetry();
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            pollStatus();
          }, pollRetryMs);
          retryTimer.unref?.();
        }
      }

      function handleTelemetryLine(decoded: DecodedLine): void {
        if (decoded.verb === "thdr") {
          telemetryDecoder.handleHeader(decoded.fields);
          onTelemetry(linkId, { header: telemetryDecoder.currentHeader ?? decoded.fields });
          return;
        }
        const result = telemetryDecoder.decodeFrame(decoded.fields);
        if (result.kind === "noHeaderHeld" || result.kind === "fieldCountMismatch") {
          // Drop silently -- see `handleTelemetryLine`'s original doc
          // comment ("Passive header recovery"): there is nothing useful
          // to send to speed recovery up, and the decoder's held header
          // (if any) is untouched by a mismatch.
          return;
        }
        onTelemetry(linkId, { frame: result.fields });
      }

      /** `status next=<expectedNext_>` (protocol.md §8.7): with nothing
       * pending, adopt the robot's own next-expected id silently if it
       * disagrees with this session's local counter -- never touched
       * while a command is in flight (the ack/nack path owns that
       * case). Salvaged from `deviceRegistry.ts:3531-3543`. */
      function adoptStatusNext(status: RobotStatus): void {
        const nextText = status.fields["next"];
        if (nextText === undefined || link.session.pendingCount > 0) {
          return;
        }
        const next = Number(nextText);
        if (!Number.isInteger(next) || next < 1 || next === link.session.nextSequenceId) {
          return;
        }
        link.session.resyncTo(next);
        desyncNotified = false;
      }

      function reportRadio(status: RobotStatus): void {
        const { radio, channel, group } = status.fields;
        if (overRadio || radio !== "1" || !channel || !group) {
          return;
        }
        if (isHardwareRadioPair(Number(channel), Number(group))) {
          deps.onRobotRadio?.(session, Number(channel), Number(group));
        }
      }

      /** Persist the session's own sequencing counters -- part of "Writes
       * `sessions.robot_status`/`functions`/`seq`/`pending`" (this
       * ticket's own Description) -- alongside whatever verb-specific
       * patch a caller also supplies. */
      function syncSession(patch: { robotStatus?: RobotStatus; functions?: RobotFunction[] } = {}): void {
        lastAliveSync = now();
        store.updateSession(linkId, {
          seq: link.session.seq,
          pending: link.session.pendingCount,
          lastDone: link.session.lastDone,
          lastDoneReason: link.session.lastDoneReason,
          // Sprint 018 ticket 010 (SUC-007): every call to this function
          // is from inside `onLine` below (never a bare poll timeout --
          // see `pollStatus`'s own miss-counting, which never reaches
          // here), so a call happening at all *is* the robot having just
          // answered something. This is the one write the UI's "Linked"
          // criterion (`deviceDisplay.ts`'s `isLinkAnswering`) reads.
          answeredAt: now(),
          // `Store.updateSession`'s own `robotStatus`/`functions` fields
          // are pre-serialized JSON text (it JSON-encodes `functions`
          // itself but not `robotStatus` -- see `UpdateSessionInput`'s
          // own doc comment in store/index.ts), so this module -- the
          // one place that ever writes either -- serializes here.
          ...(patch.robotStatus !== undefined ? { robotStatus: JSON.stringify(patch.robotStatus) } : {}),
          ...(patch.functions !== undefined ? { functions: patch.functions } : {}),
        });
      }

      // No detach counterpart exists on `HarvesterAttach` (ticket 001's
      // own interface), so nothing in this module ever needs to
      // unsubscribe early -- these three subscriptions live as long as
      // `link` itself, torn down implicitly once the connector/
      // reconciler discards the `LineLink` instance.
      link.onClose((reason) => {
        fail(reason ? reason.message : "link closed");
      });

      // A line the decoder cannot route (garbled, over-length) still
      // proves the far end is transmitting.
      link.onInboundLine(() => {
        if (!failed) {
          markAlive();
        }
      });

      link.onLine((decoded: DecodedLine) => {
        if (failed) {
          return;
        }
        // Any line at all proves the robot is alive, not only a STATUS
        // reply. Stakeholder bench (2026-09-14): tovez, part-way through a
        // FUNCS reply over Wi-Fi, was declared dead because its STATUS
        // replies were queued behind the other lines.
        markAlive();
        if (decoded.verb === "thdr" || decoded.verb === "t") {
          // Never `syncSession` per frame (the module doc comment's "no
          // `emitDevices` on the 20 Hz path"), but refresh `answeredAt` at
          // most every TELEMETRY_ALIVE_SYNC_MS so a link that only streams
          // telemetry still reads as Linked.
          handleTelemetryLine(decoded);
          if (now() - lastAliveSync >= TELEMETRY_ALIVE_SYNC_MS) {
            syncSession();
          }
          return;
        }
        if (decoded.verb === "status") {
          const status = parseStatusReply(decoded.fields, now());
          syncSession({ robotStatus: status });
          reportRadio(status);
          adoptStatusNext(status);
          return;
        }
        if (decoded.verb === "estop") {
          // The `ESTOP` verb's own reply -- flip `estopped` immediately,
          // ahead of the next `STATUS` poll confirming it (mirrors
          // `handleInboundLine`'s own `estop` branch).
          syncSession({
            robotStatus: {
              receivedAt: now(),
              fields: {},
              ready: false,
              active: false,
              estopped: true,
              stallHalted: false,
              leaseExpired: false,
            },
          });
          return;
        }
        if (decoded.verb === "funcs") {
          const name = decoded.fields[0];
          if (name !== undefined && name.length > 0) {
            const fn: RobotFunction = { name };
            const signature = decoded.fields.slice(1).join(" ");
            if (signature.length > 0) {
              fn.signature = signature;
            }
            // Several `FUNCS` can be in flight at once (each tab asks on
            // open); the robot acks each at once and lists later, so a
            // listing may land after the last reset. One entry per function.
            if (!functions.some((known) => known.name === fn.name && known.signature === fn.signature)) {
              functions = [...functions, fn];
            }
          }
          syncSession({ functions });
          return;
        }
        // 018-016 (bench defect: `roleDisplay` never showed a version --
        // `store.upsertDevice` was never called with one): the `ID`
        // probe this module sends once per identify (below) gets its
        // reply here, same as any other verb, but this is the one place
        // that ever harvests it. `parseIdReply` returns `null` for a
        // malformed reply (wrong field count) -- left alone, same as any
        // other verb-specific parse failure elsewhere in this file. A
        // reply that parses but names a *different* device than this
        // session's own `deviceId` is also left alone -- debug note: this
        // would mean the robot's own `ID` reply disagrees with the name
        // `deviceIdToName(session.deviceId)` derives, which should never
        // happen for a session already matched to this device, but this
        // module must never write identity onto the wrong `devices` row
        // on the strength of a single reply. Either way, execution still
        // falls through to `syncSession()` below -- the sequencing
        // counters still need to reflect that a reply arrived at all.
        if (decoded.verb === "id") {
          const idReply = parseIdReply(decoded.fields);
          // nezsim sprint 015: a simulated free-form session compares
          // against its own banner name; every real session keeps the
          // derived-name check.
          const expectedName = session.simulatedName ?? deviceIdToName(session.deviceId);
          if (idReply !== null && idReply.name === expectedName) {
            store.upsertDevice({
              id: session.deviceId,
              name: idReply.name,
              ...(session.simulatedName !== undefined ? { simulated: true } : {}),
              program: idReply.program,
              version: idReply.version,
              at: now(),
            });
          }
        }
        // Every other reply verb (`ack`/`nack`'s own decoded line, `ver`,
        // `help`, `debug`, ...) still refreshes the session's own
        // sequencing counters even though this module harvests nothing
        // verb-specific from it -- matches this ticket's own acceptance
        // criteria ("id ... update the session row").
        syncSession();
      });

      /** Resync notice, once per episode -- salvaged from
       * `deviceRegistry.ts:3705-3729`. */
      link.onAckNack((event: AckNackEvent) => {
        if (failed) {
          return;
        }
        if (event.kind === "ack") {
          // Progress: a later reset is a new episode worth reporting again.
          desyncNotified = false;
          return;
        }
        if (event.gaveUp !== undefined) {
          const line = event.gaveUp.replace(/\n$/, "");
          onNotice(
            linkId,
            event.badArgument === true
              ? `The robot did not accept the arguments of "${line}" -- dropped it and continued at #${event.n}.`
              : `The robot kept rejecting "${line}" as malformed -- dropped it and continued at #${event.n}.`,
          );
          return;
        }
        if (!event.desynced || desyncNotified) {
          return;
        }
        desyncNotified = true;
        onNotice(linkId, `The robot restarted its command counter -- resynced automatically, continuing at #${event.n}.`);
      });

      if (classification.type === "robot") {
        try {
          link.sendUnsequenced("ID");
        } catch {
          // Best-effort, exactly like `pollStatus`'s own write failure
          // handling -- absence of a reply (or a failed send) is never
          // evidence of anything; classification simply stays as-is.
        }
        // Sprint 019 ticket 003: never start a poll timer for a session
        // attached after this harvester's own `stop()` already ran --
        // `failed` is already `true` in that case (see this function's
        // own `let failed = harvesterStopped;` above), so there would be
        // nothing for the timer to do besides tick uselessly until
        // process exit.
        if (statusPollIntervalMs > 0 && !failed) {
          pollStatus();
          pollTimer = setInterval(pollStatus, statusPollIntervalMs);
          pollTimer.unref?.();
        }
      }
    },

    // See `HarvesterAttach.stop`'s own doc comment (`connect/connector.ts`)
    // for the full contract. Idempotent: a second call finds
    // `attachedSessions` already empty and simply does nothing.
    stop(): void {
      harvesterStopped = true;
      for (const control of attachedSessions) {
        control.stopPolling();
        control.markFailed();
      }
      attachedSessions.clear();
    },
  };
}
