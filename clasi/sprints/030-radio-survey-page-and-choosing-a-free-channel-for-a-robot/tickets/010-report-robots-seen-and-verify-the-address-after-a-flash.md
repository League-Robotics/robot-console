---
id: '010'
title: Report robots seen and verify the address after a flash
status: open
use-cases:
- SUC-004
depends-on:
- '001'
- '005'
- '008'
github-issue: ''
issue: select-a-free-channel-and-set-it-on-the-robot.md
completes_issue: false
---

# Report robots seen and verify the address after a flash

## Description

1. New `radio/seenReporter.ts`: takes a narrow "robot answered on channel" event and sends
   `mapSeen(name, channel)`, throttled to once per (name, channel) per 60 s, swallowing
   `isMapUnavailable` errors. Emit the event where a robot answers over radio: a successful
   `relaySweeper` probe and a connected radio session in `relayBridger`/`connector`
   (add one small callback in each; do not restructure them).
2. Post-flash verification: when `server.ts` finishes a successful flash of a robot, wait
   for its session to reopen (the existing reopen path), then `robotRadioStore.show` and compare
   the stored channel with the map's `reserved` row for that robot (`mapHub`). A mismatch, or a
   robot with a reserved row whose firmware now answers `unsupported`, broadcasts
   `radio-mismatch {deviceId, expected, actual|null, reason}`. A match, or a robot with no reserved
   row, is silent. `radio-verify {deviceId}` runs the same check on request (used after a Save and
   by the dialog).

## Acceptance Criteria

- [ ] A sweeper success and a connected radio session each cause one `map_seen`, repeated sightings
      inside 60 s cause none, an unavailable map causes no error.
- [ ] After a flash with matching stored channel: no `radio-mismatch`. With a different stored
      channel: one, with expected and actual. With no reserved row: none.
- [ ] A flash that leaves `unsupported` firmware on a reserved robot reports reason `old-firmware`.
- [ ] `radio-verify` returns the same result on demand.

## Testing

- **Existing tests to run**: `watchers/relaySweeper.test.ts`, `connect/relayBridger.test.ts`, `server.test.ts`, `flash.test.ts`.
- **New tests to write**: `radio/seenReporter.test.ts`; flash-verification cases in `server.test.ts` using the fake robot.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
