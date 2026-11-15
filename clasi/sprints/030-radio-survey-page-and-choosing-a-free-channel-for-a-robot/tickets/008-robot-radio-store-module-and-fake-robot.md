---
id: '008'
title: Robot radio store module and fake robot
status: open
use-cases:
- SUC-002
- SUC-003
depends-on: []
github-issue: ''
issue: select-a-free-channel-and-set-it-on-the-robot.md
completes_issue: false
---

# Robot radio store module and fake robot

## Description

New `packages/host/src/radio/robotRadioStore.ts`, the only file that knows the
robot's radio-store commands and reply format. Implement the contract in
sprint.md "Robot radio-store wire contract": `show(session)`, `set(session, ch,
grp)`, `clear(session)`, `reboot(session)`, each built on
`connect/sessionOps.ts` `sendCommandWithReply` with `RUN _radioshow`,
`RUN _radioset <ch> <grp>`, `RUN _radioclear`, `RUN _reboot`. Parse
`radiostore.values` and `radiostore.fail` with the existing calibration-style
event parser. Results are a discriminated union: `values {ch|null, grp|null,
stored, useCh, useGrp, src}`, `rejected {why}`, `unsupported` (no `radiostore.*`
line within 1500 ms, or a nack), so callers never see raw lines.

Also add a fake robot test double (`radio/testing/fakeRobotRadio.ts`) that
implements the contract (stores values, keeps in-use values until `reboot()`,
configurable `src`, an "old firmware" mode that is silent) and write the contract
into `docs/design/radio-store-contract.md` (copy of the sprint.md table plus the
detection rule) so the firmware session can implement to it.

## Acceptance Criteria

- [ ] `show`/`set`/`clear` send exactly the documented lines and return the parsed values.
- [ ] A `radiostore.fail` reply yields `rejected` with its `why`; nothing else is sent.
- [ ] Silence and a nack both yield `unsupported`.
- [ ] Parsing tolerates unrelated lines (`DBG:`, status) in the same reply window.
- [ ] The fake robot passes the same suite as the parser's expected lines; its old-firmware
      mode yields `unsupported`.
- [ ] The contract doc exists and matches sprint.md.

## Testing

- **Existing tests to run**: `connect/sessionOps.test.ts`.
- **New tests to write**: `radio/robotRadioStore.test.ts` against the fake robot and against literal reply lines.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
