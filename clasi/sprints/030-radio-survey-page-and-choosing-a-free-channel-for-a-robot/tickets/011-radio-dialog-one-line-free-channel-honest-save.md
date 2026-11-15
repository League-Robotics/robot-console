---
id: '011'
title: 'Radio dialog: one line, free channel, honest Save'
status: open
use-cases:
- SUC-002
- SUC-003
- SUC-004
depends-on:
- '005'
- '009'
- '010'
github-issue: ''
issue: select-a-free-channel-and-set-it-on-the-robot.md
completes_issue: true
---

# Radio dialog: one line, free channel, honest Save

## Description

Rework `packages/ui/src/components/RadioAddressDialog.tsx`:

1. Channel and Group on one line (the existing test ids `radio-channel`, `radio-group`,
   `radio-save`, `radio-revert` stay).
2. A "Select a free channel" button right below (`radio-free`): sends `radio-free-channels`,
   fills Channel with the first free channel and Group with the name-derived group; nothing is
   saved. Hidden or disabled with the plain "this registry has no channel map" text when the map
   is unavailable.
3. Save sends `radio-save` and shows the `radio-save-state` stages (reserving, writing,
   verifying, committing, rebooting). Outcomes: `done` (a warning shown if the post-reboot check
   found a mismatch or a program-set address); `refused` names the holding robot and offers the
   next free channel in one click; `needs-confirm` names the displaced robot and asks before
   repeating with `confirmDisplace`; `failed` says the write did not take and the claim was released.
4. `console-only` outcomes say why (not on USB here, robot owned by another host, firmware has no
   stored radio setting) and the dialog then performs the existing console override, labelled
   "console only: the robot itself is unchanged" in the saved note.
5. A `radio-mismatch` for this device shows an offer to write the reserved address again (sends
   `radio-save` with the reserved channel). If the device's channel scores 10% loss or worse,
   a warning is shown.
6. Update the doc comment minimally and `docs/design/architecture.md` (new radio subsystem, WS
   messages) and the README section on the radio dialog if one exists.

## Acceptance Criteria

- [ ] Channel and Group sit in one row (test asserts a shared container).
- [ ] Select a free channel fills both fields and sends no save.
- [ ] Each outcome above renders its message; the next-free and confirm-displacement buttons send the
      right follow-up `radio-save`.
- [ ] `console-only` sends `set-radio-override` and shows the console-only label; `done` shows no such label.
- [ ] A `radio-mismatch` renders the offer; a 10%+ loss channel renders the warning.
- [ ] With the map unavailable the dialog behaves as before plus the plain message.
- [ ] `docs/design/architecture.md` describes the new modules and messages.

## Testing

- **Existing tests to run**: `RadioAddressDialog.test.tsx`, `AppHeader.test.tsx`, `NetworkSettingsPanel.test.tsx`.
- **New tests to write**: extend `RadioAddressDialog.test.tsx` using the `FakeSocket` seam, one case per outcome.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
