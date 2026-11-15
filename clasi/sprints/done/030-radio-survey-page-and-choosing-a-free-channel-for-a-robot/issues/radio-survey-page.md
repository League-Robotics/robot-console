---
status: in-progress
sprint: '030'
tickets:
- 030-001
- 030-003
- 030-004
- 030-005
- 030-006
- 030-007
---

# Radio Survey page: measure channels between two bridges and show the fleet channel map

## Stakeholder request (2026-11-15)

"In the radio bridges section at the very top, put a link to go to a page
called Radio Survey. ... you'll pick two radio bridges, and you run a
survey between them. The survey will use a bisection ... first channel,
the last channel, the middle channel, halfway between the middle, the
quarter, three-quarters, and you keep going like that. As you're doing
this, you're going to show a channel map with channel number horizontally
and then a bar for the signal's success. What's the percentage of pings
you got that round-tripped from your machine to the remote radio device?
... That channel map should be getting reported to MB registry."

"When you load in the page, if you've got a channel map from MB registry,
you're going to show it and kind of ghost it. It's going to be light gray
for the existing channel map, and then you can use that as a guide on
what you should probe. If you don't have one, you can do bisection."

"You're going to show the channels where the other robots on the MB
registry set for that network are located ... The labels for the robots
are angled on the horizontal axis, or you could put them vertically in
the background ... You just got to show me where the robots are."

"I don't really care whether you use echo mode or whether you use
connections to both of them."

## What to build

1. **Link.** The "Radio bridges" group header on the front page carries a
   "Radio Survey" link to a new route (`/radio-survey`).
   `CollapsibleGroup` has no header-action slot today; it needs one that
   is not inside the toggle button.

2. **Page on load.** Shows a horizontal chart, one column per channel.
   - The registry's stored map for the current network (`channels_scores`)
     drawn as light-grey "ghost" bars: success % = 100 - loss. Channels
     with no reports show nothing.
   - Every robot in the registry's channel map (`map_list`, rows of kind
     `reserved` or `default`) labelled at its channel, name rotated
     (angled or vertical, ghosted behind the bars).
   - The chart stays current through the registry's `watch` `map_row`
     events.

3. **Run a survey.** Two pickers list radio bridges that are free
   (reachable through mbregistry, not locked, not carrying a session).
   Start runs the survey; Stop ends it and releases both bridges. One
   survey at a time per console. Progress is broadcast, so a second
   browser tab sees the same run.

4. **Order of channels.**
   - No stored map: bisection over the channel range: first, last, middle,
     quarters, eighths, and on until every channel is measured or the
     user stops.
   - With a stored map: the same bisection first covers unmeasured
     channels, then revisits measured ones, oldest report first, so a
     stored result guides where to look and is refreshed rather than
     trusted for ever. (Planner: settle the exact ordering; the
     stakeholder asked only that the stored map be "a guide".)

5. **One channel's measurement.** Both bridges are tuned with `!CGT`
   (live, nothing written to relay flash) on a fixed survey group. The
   console sends N pings from bridge A and counts those that come back.
   The stakeholder wants a round trip, and (2026-11-15) echo mode is the
   way: bridge B is told `!ECHO ON` and bounces every message back.
   The current relay firmware also saves the echo flag with the rest of
   its configuration (`setEcho` calls `saveConfig`,
   `microbit-radio-relay/source/relay/RadioRelay.cpp`), so the survey
   sends `!ECHO OFF` to B on every exit path, including Stop and errors.
   (Every bridge connection already begins with `!ECHO OFF`, so a relay
   left in echo by a crash is corrected the next time it is used.)
   Reference harness: `mbtools/scripts/radio/` (radiolab.py, sweep.py).
   Known limits measured 2026-11-14: a relay passes at most ~9-10 kB/s
   to its host; unpaced writes overflow its 250-byte serial buffer;
   payloads must stay under 244 bytes.

6. **Report.** Each finished channel is sent to the local registry with
   `channels_report` (`polls_sent` at least 20, a `report_id` per
   measurement so a retry is harmless, `relay` = sending bridge). The
   live bar replaces the ghost bar for that channel.

## Host work this needs

- `mbregistry/client.ts` has no channel-map operations. Add
  `channels_scores`, `channels_report`, `map_list`, `map_free` and the
  `map_row` watch event. Interface reference:
  `mbtools/docs/design/channel-map.md` (every example there is verified
  against a live registry).
- A survey engine in the host that opens both bridges with
  `mbregistryStream` (local or peer registry), tunes, pings, counts and
  always releases the locks. `relaySweeper.ts` already uses `!CGT`.
- WS messages for start, stop, progress and result; a registry without
  the map (`no_channel_map`, or an older release answering
  `invalid_request`) shows a plain "this registry has no channel map"
  state instead of the chart.

## Not in scope

Choosing or setting a robot's channel: see
`select-a-free-channel-and-set-it-on-the-robot.md`.
