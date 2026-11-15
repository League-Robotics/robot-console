---
id: '004'
title: Survey engine between two bridges
status: open
use-cases:
- SUC-001
depends-on:
- '001'
- '002'
- '003'
github-issue: ''
issue: radio-survey-page.md
completes_issue: false
---

# Survey engine between two bridges

## Description

New `packages/host/src/radio/survey.ts`: `createSurvey(deps)` with `start({relayA,
relayB})`, `stop()` and an `onChange(listener)` giving a `SurveyState`
(idle / running / stopping; A and B names; channel in progress; per-channel
results; held-report count; last error). One run at a time; a second `start`
while running is refused.

Per run: read `channelsScores`, order with `surveyOrder`, open both relays with
`mbregistryStream(kind "relay", label = the console label)`, take the console's
own relay lease for both (the sweeper takeover rule in `relayBridger`) so the
sweeper stays off. Reference harness (read, do not port):
`/Volumes/Proj/proj/robot-projects/mbtools/scripts/radio/radiolab.py` and `sweep.py`.
Reuse `link/RelayCommandPlane.ts` step functions (`setChannelGroupTransient`)
for `!CGT`.

Per channel (see sprint.md "Survey"): `!CGT <ch> 77` on both; if either does not
confirm, record the channel as skipped (no report). `!ECHO ON` on B. A sends 25
pings `> sv<runId>.<ch>.<n>` paced 25 ms (payload under 244 bytes), then waits
400 ms and counts distinct returned tags. Send `channelsReport` with
`polls_sent` 25, `polls_lost`, `loss_pct`, `window_s`, `relay` = A's name,
`report_id` = `<runId>-<ch>`. On `invalid_request` hold the report and retry
after the next channel; at the end a notice for any still held.

Exit (finish, `stop()`, any exception): `!ECHO OFF` to B, best-effort break reset
of both, close both streams, release the leases. Stop takes effect between pings
and between channels. A registry that is unavailable (`isMapUnavailable`) ends
the run with a plain error.

## Acceptance Criteria

- [ ] A run over fake bridges that echo on some channels and drop on others reports
      the expected loss for each channel in the expected order.
- [ ] Both fake streams are closed, B received `!ECHO OFF`, and leases are released
      after: normal finish, `stop()` mid-channel, a write error on A, and a refused
      `channels_report`.
- [ ] A channel where B fails to confirm `!CGT` is skipped and not reported.
- [ ] `report_id` is stable across a retry of the same channel.
- [ ] Starting twice is refused; state changes notify listeners.
- [ ] Nothing in the run touches relay flash (`!CG` is never sent; assert on the
      fake's received lines).

## Testing

- **Existing tests to run**: `relayBridger.test.ts`, `RelayCommandPlane.test.ts`.
- **New tests to write**: `radio/survey.test.ts` with fake relay streams (scriptable echo and loss by channel), a fake channel-map client, and fake timers.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
