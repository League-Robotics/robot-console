---
status: in-progress
sprint: '030'
tickets:
- 030-008
- 030-009
- 030-010
- 030-011
---

# Radio dialog: one-line channel and group, "Select a free channel", and a Save that sets the robot

## Stakeholder request (2026-11-15)

"When I go into a robot up in the upper left, I've got the radio and
Wi-Fi links. When I click on the radio link, the first thing you're
going to do is take the channel and group and put them on the same line.
They don't need to be two lines. They're just short numbers."

"Right below, they're going to have a button that says 'Select a free
channel.' You're going to go to the channel map, find the best channel
that we've got that's available and doesn't have a robot on it, and put
that channel and group into the fields. Then I can click Save, and
that'll set that as my channel and group for my robot."

"Then we need to make sure that when we flash the robot again, we're
going to use that channel and group."

## What exists

- `RadioAddressDialog.tsx` (opened from the Radio button in `AppHeader`)
  shows Channel and Group stacked, and Save sends `set-radio-override`.
- An override changes only the address the console's bridges dial. It is
  not written to the robot. The robot takes its address from its name at
  boot unless the compiled program calls `setupRadio(ch, grp)`.
- The firmware has no stored radio setting and no wire command to set
  one. That is the companion issue in pxt-nezha-diffdrive:
  `clasi/issues/stored-radio-address-set-over-the-wire.md`.

## What to build

1. **Layout.** Channel and Group on one line.

2. **"Select a free channel".** Asks the local registry for `map_free`
   (best free channel first: measured under 5% loss, then unmeasured,
   then the rest) and fills Channel with the first entry and Group with
   the robot's name-derived group. (Decision 2026-11-14: the group is
   always name-derived; only the channel is negotiated. The Group field
   stays editable as today.) Nothing is saved until Save.

3. **Save sets the robot.** With the robot reachable over USB on this
   machine and firmware that has the stored setting:
   `map_reserve(name, channel)` -> write channel and group into the
   robot, read them back -> `map_commit(claim_id)` within 26 s ->
   record the console's own address for the robot. On a failed write,
   `map_release`. On `held` or `claimed`, say which robot holds the
   channel and offer the next free one. If the reservation displaces
   another robot, say so before committing.
   Sequence and error codes: `mbtools/docs/design/channel-map.md`
   sections 7, 9.1 and 15.

4. **When the robot cannot be written.** Not on USB here (`not_owner`),
   or firmware without the stored setting: the dialog says so plainly
   and offers what works today, the console-side override, labelled as
   "console only: the robot itself is unchanged".

5. **After a re-flash.** The stored setting is a `#`-prefixed settings
   key, the kind that already survives flashing a different program
   (calibration uses the same mechanism), so a re-flash keeps the
   address. The console must verify rather than assume: after a flash,
   compare the channel in the robot's STATUS with the map's reserved
   channel and, on a mismatch, offer to write it again.

6. **Reports the map needs.** Whenever a robot answers on a channel,
   send `map_seen`. Warn on a robot whose channel scores 10% loss or
   worse.

## Depends on

- Channel-map operations in `mbregistry/client.ts` (added by
  `radio-survey-page.md`; this issue adds `map_reserve`, `map_commit`,
  `map_release`, `map_seen`).
- The firmware issue above, and a nezha-robot-template release built on
  it, for items 3 and 5. Items 1, 2, 4 and 6 do not need new firmware.
