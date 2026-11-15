---
id: '001'
title: Channel-map operations on the mbregistry client
status: done
use-cases:
- SUC-001
- SUC-002
depends-on: []
github-issue: ''
issue: radio-survey-page.md
completes_issue: false
---

# Channel-map operations on the mbregistry client

## Description

`packages/host/src/mbregistry/client.ts` has no channel-map operations. Add a
generic `call(op)` to `MbregistryClient` (returns the unwrapped `ok` response,
throws `MbregistryError` with the wire `code` on refusal) and extend `watch()`
so a `map_row` event is typed. Put the typed wrappers in a new
`mbregistry/channelMap.ts` that takes `Pick<MbregistryClient, "call">`. Reference:
`/Volumes/Proj/proj/robot-projects/mbtools/docs/design/channel-map.md` sections
9.1 and 10 (examples are verified against a live registry; use them as test
fixtures).

Wrappers: `channelsScores(networkMac?)`, `channelsReport(report)`, `mapList()`,
`mapFree()`, `mapSeen(name, channel)`, `mapReserve(name, channel?)`,
`mapCommit(claimId)`, `mapRelease(claimId)`. Typed row shapes for scores,
reports and map rows. A helper `isMapUnavailable(err)` is true for
`no_channel_map` and for `invalid_request` on a map operation (older registry).

## Acceptance Criteria

- [x] `MbregistryClient.call` exists; every test fake of `MbregistryClient` is updated
      and `npm run typecheck` passes.
- [x] Each wrapper sends the documented request and returns the typed answer.
- [x] `watch()` yields `map_row` events with `conflict` and `mismatch`.
- [x] `isMapUnavailable` is true for `no_channel_map` and `invalid_request`, false
      for `held`, `claimed`, `not_owner`, `unknown_claim`.
- [x] No comments beyond what a non-obvious line needs.

## Testing

- **Existing tests to run**: `packages/host/src/mbregistry/client.test.ts`, everything that builds an `MbregistryClient` fake.
- **New tests to write**: `mbregistry/channelMap.test.ts` against a fake `call` returning the documented example answers; a `watch` test for `map_row`.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
