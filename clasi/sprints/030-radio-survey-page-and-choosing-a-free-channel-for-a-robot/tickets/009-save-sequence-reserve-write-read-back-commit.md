---
id: '009'
title: 'Save sequence: reserve, write, read back, commit'
status: open
use-cases:
- SUC-002
- SUC-003
depends-on:
- '001'
- '008'
github-issue: ''
issue: select-a-free-channel-and-set-it-on-the-robot.md
completes_issue: false
---

# Save sequence: reserve, write, read back, commit

## Description

New `packages/host/src/radio/assign.ts`: `assignRadio({deviceId, channel, group,
confirmDisplace})` reports progress through a callback and ends in one outcome.
Sequence (channel-map.md sections 7, 9.1, 15):

1. Find the device's open session; none, or the robot's link is not local USB/mbregistry:
   outcome `console-only` with reason `not-writable`.
2. `robotRadioStore.show`; `unsupported` gives outcome `console-only` with reason
   `old-firmware`.
3. `mapReserve(name, channel)`. `not_owner` gives `console-only` (reason `not-owner`).
   `held` or `claimed` gives `refused` with the holder and the next channel from `mapFree`.
   `no_channel` and `channel_out_of_range` give `refused`. If `displaces` is not null and
   `confirmDisplace` is not set, release the claim and return `needs-confirm` naming the
   displaced robot; the UI repeats with `confirmDisplace`.
4. `robotRadioStore.set`, require the read-back to equal channel and group, else
   `mapRelease` and `failed`.
5. `mapCommit` within 26 s of the reserve (abort and release if that is exceeded). On success
   store the console's own address for the device (the same store call `set-radio-override`
   uses) and return `done`.
6. After commit, `reboot` then wait for the link to reopen and `show` again (verification);
   a mismatch or `src: "program"` yields `done` with a warning, not a failure.

Wire it to the `radio-save` and `radio-free-channels` client messages and the
`radio-save-state` / `radio-free` server messages (add to `wsMessages.ts` with guards).
`radio-free-channels` answers `mapFree` joined with scores plus the device's name-derived group.
Every outcome other than `done` leaves the registry without a dangling claim.

## Acceptance Criteria

- [ ] Happy path against the fake robot and a fake registry: reserve, set, read back, commit, override
      stored, reboot, verification, in that order.
- [ ] Each refusal path above is tested, including that a failed write calls `map_release` and a
      displacement without confirmation leaves nothing reserved.
- [ ] Old firmware and a non-local robot yield `console-only` and send no reserve (or release at once).
- [ ] A commit attempted after 26 s is not sent.
- [ ] `radio-free` returns free channels in registry order with scores and the derived group.
- [ ] The WS handlers reject malformed messages.

## Testing

- **Existing tests to run**: `server.test.ts`, `radioOverride.test.ts`.
- **New tests to write**: `radio/assign.test.ts` (fake robot, fake channel-map client, fake clock); additions to `wsMessages.test.ts` and `server.test.ts`.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
