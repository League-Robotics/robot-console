---
id: '030'
title: Radio survey page and choosing a free channel for a robot
status: executing
branch: sprint/030-radio-survey-page-and-choosing-a-free-channel-for-a-robot
use-cases: []
issues:
- radio-survey-page.md
- select-a-free-channel-and-set-it-on-the-robot.md
- relay-switch-fails-with-in-use-on-an-mbregistry-relay.md
- mbregistry-flash-races-the-consoles-own-session-close.md
---
<!-- CLASI: Before changing code or making plans, review the SE process in CLAUDE.md -->

# Sprint 030: Radio survey page and choosing a free channel for a robot

## Goals

1. A Radio Survey page that measures channel quality between two radio
   bridges by bisection, shows it as a channel map next to the registry's
   stored map and the robots' channels, and reports each measurement to the
   registry.
2. A Radio dialog that fits channel and group on one line, picks a free
   channel from the map, and saves it into the robot (reserve, write, read
   back, commit), falling back honestly to the console-only override when the
   robot cannot be written.
3. Make a console lock request that races the console's own release wait for
   it, so relay Switch, a close-then-reopen over MCP, and an mbregistry flash
   stop failing with "in use by <this console>".

## Problem

- The registry holds a fleet channel map (mbtools `docs/design/channel-map.md`)
  but the console has no client for it, no way to feed it measurements, and no
  way to use it when choosing a channel.
- The Radio dialog changes only the address the console dials; the robot is
  unchanged, and there is no help choosing a channel.
- A new lock request sent right after the console releases its own lock is
  refused as held by the console itself (relay Switch fails every time through
  an mbregistry relay; the flash case was measured on denning).

## Solution

Channel-map operations on the mbregistry client; a map hub in the host that
keeps one current map and broadcasts it; a survey engine that drives two bridges
through mbregistry streams; a robot-radio-store module that speaks a small run
command contract defined below; a save orchestration that runs the registry's
reserve, write, commit sequence; two UI pieces (survey page, dialog rework); and
one shared "wait while the holder is this console" retry used by every lock
request the console makes.

## Success Criteria

- `npm test` and `npm run typecheck` pass from the repo root; every new module
  has tests; no ticket needs hardware.
- Survey: bisection order, stored-map ordering, reporting, and release of both
  bridges on finish, Stop, and error are proven against fake bridges and a fake
  registry.
- Save: reserve/write/read-back/commit and every refusal path
  (`held`, `claimed`, displacement, write failure, `not_owner`, old firmware)
  are proven against a fake robot speaking the contract below.
- Switch, MCP reopen and flash each have a test where the registry releases the
  old lock after the new request arrives and the new request still succeeds.
- Stakeholder verifies on hardware on `main` after the sprint closes.

## Scope

### In Scope

- Everything in the four linked issues on the console side.
- Defining the robot wire contract (below) so the firmware session can build
  to it.

### Out of Scope

- Robot firmware (`pxt-nezha-diffdrive`, separate issue) and the
  nezha-robot-template release built on it.
- Reporting loss from STATUS polls of live radio links (`channels_report` is
  sent by the survey only).
- Reserving through a remote registry when `not_owner` names another host
  (the dialog reports it and offers the console-only override).
- Hardware verification.

## Test Strategy

vitest only. Fakes: a fake mbregistry control connection (answers channel-map
ops from an in-memory map, can delay releases), fake relay streams that echo or
drop by channel, and a fake robot that speaks the radio-store contract (and an
"old firmware" variant that stays silent). UI tests use the existing
`FakeSocket` WebSocket test seam.

## Architecture

**Sizing: Substantial** — 3+ modules touched (mbregistry client, a new radio-map
subsystem in the host, WS contract, two UI pages, lock handling in the stream
adapter and flasher), new cross-module dependencies, and a new robot wire
contract.

### What Changed

New and changed modules, with one-sentence purposes:

| Module | Purpose |
|---|---|
| `mbregistry/client.ts` (changed) | Adds a generic `call(op)` and the `map_row` watch event. |
| `mbregistry/channelMap.ts` (new) | Typed wrappers for the channel-map operations over `call`. |
| `mbregistry/selfHeldRetry.ts` (new) | Retries a lock request while the refusing holder is this console. |
| `radio/surveyOrder.ts` (new) | Orders channels for a survey (pure). |
| `radio/survey.ts` (new) | Measures one channel at a time between two bridges and always releases them. |
| `radio/mapHub.ts` (new) | Holds the current map (scores plus rows) and notifies on change. |
| `radio/robotRadioStore.ts` (new) | The only place that knows the robot's radio-store command and reply format. |
| `radio/assign.ts` (new) | Runs reserve, write, read back, commit, with every refusal path. |
| `radio/seenReporter.ts` (new) | Sends `map_seen` when a robot answers on a channel. |
| `server.ts`, `wsMessages.ts` (changed) | New messages; thin handlers that call the modules above. |
| UI `RadioSurveyPage`, `RadioMapChart` (new); `CollapsibleGroup`, `RadioAddressDialog`, `router` (changed) | The page, the chart, the header-action slot, the reworked dialog. |

```mermaid
graph LR
  UI[UI pages and dialog] -->|WS messages| Server[server.ts handlers]
  Server --> Survey[radio/survey]
  Server --> Assign[radio/assign]
  Server --> Hub[radio/mapHub]
  Survey --> Order[radio/surveyOrder]
  Survey --> Streams[mbregistryStream]
  Survey --> CM[mbregistry/channelMap]
  Assign --> CM
  Assign --> Store[radio/robotRadioStore]
  Hub --> CM
  Seen[radio/seenReporter] --> CM
  CM --> Client[mbregistry/client call + watch]
  Streams --> Retry[mbregistry/selfHeldRetry]
  Flash[remoteFlash lock] --> Retry
  Streams --> Client
```

Dependency direction is UI to server to radio modules to mbregistry; nothing in
`radio/` imports the server or the UI. `selfHeldRetry` is a leaf.

### Lock race fix (issues 3 and 4, one mechanism)

Cause (both): a `lock` request arrives while the registry still shows this
console's own just-closed lock. Commit d085534 already made `mbregistryStream.close()`
wait for the server to close its side (bounded 2 s) and made the flash lock
retry up to 3 s while the holder label is this console's own label; Switch has
no such retry, so it still fails. The one mechanism: `selfHeldRetry(attempt,
{label, budgetMs, pollMs, signal})` re-runs a lock attempt while the refusal is
`locked` with `holder.label === label`, then gives up with the original refusal.
It is applied at `mbregistryStream.open()` (so relay Switch, the MCP reopen path
and any bridge open are covered at once) and `remoteFlash.runFlashLock` is
changed to use the same helper in place of its private loop. The label is the
console's `mbregistryLabel`. Interaction with the relay-lease takeover in
`relayBridger` is unchanged.

### Robot radio-store wire contract (for the firmware session)

Transport: the existing `RUN` verb with underscore-prefixed names, exactly like
`_netshow`/`_netset`/`_netclear`. Replies are one JSON line each, parsed with the
existing calibration-style event parser (`ev` field `<verb>.<suffix>`).

| Command | Reply |
|---|---|
| `RUN _radioshow` | `{"ev":"radiostore.values","ch":63,"grp":30,"stored":1,"use_ch":12,"use_grp":30,"src":"name"}` |
| `RUN _radioset <channel> <group>` | the same `radiostore.values` line, read back after the write |
| `RUN _radioclear` | `radiostore.values` with `"stored":0` and no `ch`/`grp` fields |
| `RUN _radioset` with a bad value | `{"ev":"radiostore.fail","why":"range"}` (or `"args"` for a wrong count or non-integers); nothing is written |

Field meaning: `ch`/`grp` are the stored values (omitted when none is stored,
with `stored` 0; the firmware's report builder has no null, and the console also
accepts `null`). `use_ch`/`use_grp` are the address the radio is running
this boot. `src` is how the in-use address was chosen: `"program"` (the compiled
program called `setupRadio`), `"stored"`, or `"name"`. Ranges: channel 0-83,
group 0-255. `_radioset`/`_radioclear` change storage only; the in-use address
changes at the next boot, and the console sends `RUN _reboot`. Boot order
(program, then stored, then name) is the firmware issue's. The stored keys must
be `#`-prefixed so they survive a re-flash.

Capability detection: a robot that does not answer `_radioshow` with a
`radiostore.*` line within 1500 ms (silence, a nack, or an ack with no such line)
is treated as
"firmware without the stored radio setting". The console also sends nothing
else that depends on the commands. Only `radio/robotRadioStore.ts` parses these
lines, so a change to the format changes that file and its tests.

### Survey

- Channels surveyed are the assignable channels the registry lists in
  `channels_scores` (11-83).
- Order: bisection over a channel list is first, last, middle, then midpoints of
  the remaining gaps breadth-first (quarters, eighths, ...) until all are
  listed. With a stored map: bisection over the unmeasured channels first, then
  the measured channels, oldest `newest` report first. With none stored, bisection
  over all.
- One channel: both bridges `!CGT <channel> 77` (live, nothing saved; group 77
  as in the reference harness); A is checked for a reply to each tune; B gets
  `!ECHO ON`; A sends 25 pings (`> sv<runId>.<channel>.<n>`, under 244 bytes,
  paced at 25 ms to respect the relay's serial buffer) and counts the `<` lines
  that carry its own tags within a 400 ms tail wait; loss is the fraction not
  returned. A channel where either bridge fails to tune is skipped, not
  reported as 100% loss.
- Report: `channels_report` with `polls_sent`, `polls_lost`, `window_s`,
  `relay` = A's name, `report_id` = `<runId>-<channel>` (a retry is harmless).
  A refusal for an unknown network (`invalid_request`) holds the report and
  retries after the next channel; held reports left at the end raise one notice.
- Exit paths (finish, Stop, any error): `!ECHO OFF` to B, a break reset of both
  best-effort, close both streams (which releases the registry locks). The
  start path also takes the console's own relay lease (the sweeper's takeover
  rule), so the sweeper stays off both bridges during a run.
- One survey per console. Progress is a full `survey-state` broadcast, so any
  tab shows the same run.

### WS contract additions

Client to server: `survey-start {relayA, relayB}` (device ids), `survey-stop`,
`radio-map-get` (unicast reply of the current map),
`radio-free-channels {deviceId}` (reply: free channels with scores),
`radio-save {deviceId, channel, group, confirmDisplace?}`,
`radio-verify {deviceId}`.

Server to client: `survey-state` (idle/running/stopping, A, B, channel in
progress, results list, held-report count, last error), `radio-map`
(`available: boolean`, scores per channel with report count and newest time,
robot rows with name, channel, kind, conflict, mismatch, lossPct), `radio-free`,
`radio-save-state` (stages: reserving, writing, verifying, committing, rebooting,
done, or a refusal with code/holder/next free channel/displaced robot/console-only
fallback), `radio-mismatch`.

### Why

The registry's map and the fleet's robots exist already; the console is the
only party that can measure from relays and write the robot, and the dialog is
where a person chooses.

### Impact on Existing Components

- `MbregistryClient` gains one required method, `call`; test fakes are updated.
- `mbregistryStream.open()` and `remoteFlash.runFlashLock` change retry
  behaviour only on a self-held refusal.
- `CollapsibleGroup` gains an optional `headerAction` slot outside the toggle
  button; existing callers are unchanged.
- `RadioAddressDialog` changes layout and Save behaviour; the console-only
  override path stays and is labelled.
- `wsMessages.ts` grows; existing messages are untouched.

### Migration Concerns

None for data. A registry without a map (`no_channel_map`, or an older release
answering `invalid_request`) yields `available:false`; the page and dialog show
"this registry has no channel map" and the dialog keeps the console-only
override. Firmware without the radio store yields the same console-only path.
Sequencing: the console half ships first and degrades; the firmware session
follows the contract above.

### Design Rationale

**Decision: one retry helper at `mbregistryStream.open()`, not in `reconciler.runSwitch`.**
Alternatives: wait on the relay lease row in `runSwitch`; make `requestClose`
wait for registry acknowledgement. The lease row is the console's own record and
is already released; the race is in the registry. A wait in `runSwitch` would
not cover the MCP path or the flash path. The helper also covers the sweeper's
short locks (same label). Consequence: a genuinely held lock by this console
(a second tab's open) waits the budget before refusing.

**Decision: parse robot replies in `robotRadioStore.ts` only.** The firmware
reply format was left open; keeping it in one file makes a format change one
file plus tests.

**Decision: stored-map survey order is unmeasured bisection first, then oldest
report first.** A stored result guides where to look and is refreshed rather than
trusted for ever.

**Decision: reboot and verify after commit, not before.** The registry claim
lives 30 s; a reboot and reconnect can exceed it. The commit follows the read
back of the stored value; the post-reboot `_radioshow` is a separate verification
that raises `radio-mismatch` when the in-use address differs.

### Open Questions

None blocking. The firmware may also add the in-use address to STATUS; the
console does not depend on it.

### Architecture Review (self, substantial)

Consistency: the sections agree with the ticket split. Codebase alignment:
verified `mbregistryStream.close()` awaits server close and `runFlashLock`
already retries on self-held, so this sprint unifies and extends it to `open()`.
Design quality: `selfHeldRetry` and `robotRadioStore` are cohesive leaves; no
cycles; `server.ts` stays a thin dispatcher (fan-out 4: survey, assign, hub,
seenReporter). Anti-patterns: no god component; the `MbregistryClient` change
touches fakes (shotgun-surgery risk, contained to test files). Risk: survey
leaving a relay in echo mode, mitigated by `!ECHO OFF` on every exit path and
the existing `!ECHO OFF` at every bridge connect. Verdict: APPROVE.

## Use Cases

### SUC-001: Measure channels between two bridges
Parent: UC-RADIO

- **Actor**: Instructor
- **Preconditions**: Two free radio bridges reachable through mbregistry.
- **Main Flow**:
  1. Open Radio Survey from the Radio bridges group header.
  2. See the stored map as grey ghost bars and robots labelled at their channels.
  3. Pick two bridges and press Start; bars appear as channels finish.
  4. Press Stop or let it finish; both bridges are released.
- **Postconditions**: Each finished channel is stored in the registry.
- **Acceptance Criteria**:
  - [ ] Order is bisection, then (with a stored map) measured channels oldest first.
  - [ ] Both bridges are released on finish, Stop and error.
  - [ ] A second browser tab shows the same run.
  - [ ] A registry without a map shows a plain message.

### SUC-002: Pick a free channel and set it on the robot
Parent: UC-RADIO

- **Actor**: Instructor
- **Preconditions**: Robot open over USB on this machine; map available.
- **Main Flow**:
  1. Open the Radio dialog; channel and group are on one line.
  2. Press Select a free channel; channel and name-derived group fill in.
  3. Press Save; the console reserves, writes, reads back, commits.
- **Postconditions**: Robot stores the address; registry row is `reserved`;
  console override matches.
- **Acceptance Criteria**:
  - [ ] Refusals (`held`, `claimed`, displacement) are explained and the next free
        channel offered.
  - [ ] A failed write releases the claim.

### SUC-003: Honest fallback when the robot cannot be written
Parent: UC-RADIO

- **Actor**: Instructor
- **Main Flow**: Robot not on this machine's USB, or firmware lacks the commands;
  the dialog says so and offers the console-only override.
- **Acceptance Criteria**:
  - [ ] The label reads "console only: the robot itself is unchanged".

### SUC-004: Keep the address after a re-flash
Parent: UC-RADIO

- **Actor**: Instructor
- **Main Flow**: After a flash the console compares the robot's stored channel to
  the map's reserved channel and offers to write it again on a mismatch.
- **Acceptance Criteria**:
  - [ ] Mismatch raises an offer; a match is silent.
  - [ ] A robot heard on a channel is reported with `map_seen`; a robot on a
        channel scoring 10% loss or worse is flagged.

### SUC-005: Switch and flash do not fail against the console's own release
Parent: UC-RELAY

- **Actor**: Student or agent
- **Main Flow**: Switch a relay's target, or close and reopen over MCP, or flash a
  board whose session was just closed.
- **Acceptance Criteria**:
  - [ ] Each succeeds when the registry releases the old lock late.
  - [ ] A lock held by someone else is still refused at once.

## GitHub Issues

(none)

## Definition of Ready

Before tickets can be created, all of the following must be true:

- [x] Sprint planning document is complete (sprint.md, including its
      Architecture and Use Cases sections)
- [x] Architecture review passed (or skipped, for changes with no
      architectural impact)
- [x] Stakeholder has approved the sprint plan (auto-approve)

## Tickets

| # | Title | Depends On |
|---|-------|------------|
| 001 | Channel-map operations on the mbregistry client | none |
| 002 | One retry for lock requests refused by the console's own release | none |
| 003 | Survey channel ordering | none |
| 004 | Survey engine between two bridges | 001, 002, 003 |
| 005 | Radio map hub and survey WebSocket messages | 001, 004 |
| 006 | Radio map chart component | 005 |
| 007 | Radio Survey page, header link and route | 005, 006 |
| 008 | Robot radio store module and fake robot | none |
| 009 | Save sequence: reserve, write, read back, commit | 001, 008 |
| 010 | Report robots seen and verify the address after a flash | 001, 005, 008 |
| 011 | Radio dialog: one line, free channel, honest Save | 005, 009, 010 |

Tickets execute serially in the order listed.
