---
id: '005'
title: Radio map hub and survey WebSocket messages
status: open
use-cases:
- SUC-001
- SUC-004
depends-on:
- '001'
- '004'
github-issue: ''
issue: radio-survey-page.md
completes_issue: false
---

# Radio map hub and survey WebSocket messages

## Description

New `radio/mapHub.ts`: loads `channelsScores` and `mapList` from the registry,
subscribes to `watch` `map_row` events to keep rows current, and refreshes scores
after a survey report. Exposes `get()` returning `{available, scores, robots}`
where each robot has `name, channel, kind, conflict, mismatch, lossPct` (the
score of its channel, null when unmeasured). `available: false` when
`isMapUnavailable`. Reconnects its watch the way `mbregistryWatcher` does.

Extend `wsMessages.ts` with the client messages `survey-start {relayA, relayB}`,
`survey-stop`, `radio-map-get` and the server messages `survey-state` and
`radio-map` (shapes in sprint.md "WS contract additions"), each with a parser
guard in `parseClientMessage`. In `server.ts` register thin handlers that call
the survey and hub; broadcast `survey-state` on every survey change and
`radio-map` on every hub change; send both to a newly connected client. Relays
named in `survey-start` must be mbregistry relays that are connectable and
carry no session and no lease; otherwise a `notice` and no run.

## Acceptance Criteria

- [ ] Hub: a `map_row` event updates one robot without a full reload; `lossPct` is
      derived from the scores; `no_channel_map` gives `available:false`.
- [ ] `survey-start` / `survey-stop` drive a fake survey; two connected sockets both
      receive identical `survey-state` broadcasts.
- [ ] A late-connecting socket receives the current `survey-state` and `radio-map`.
- [ ] Invalid or busy-relay `survey-start` yields a `notice` and no survey.
- [ ] `parseClientMessage` rejects malformed new messages.

## Testing

- **Existing tests to run**: `server.test.ts`, `wsMessages.test.ts`.
- **New tests to write**: `radio/mapHub.test.ts`; additions to `server.test.ts` and `wsMessages.test.ts`.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
