---
id: '006'
title: Radio map chart component
status: open
use-cases:
- SUC-001
depends-on:
- '005'
github-issue: ''
issue: radio-survey-page.md
completes_issue: false
---

# Radio map chart component

## Description

New `packages/ui/src/components/RadioMapChart.tsx` (+ css), a presentational SVG
chart with no WebSocket access. Props: the registry `scores` (ghost bars), the
live survey `results` (solid bars), the `robots` list, and the channel in
progress. One column per assignable channel 11-83, channel numbers along the
horizontal axis, bar height = success percent (100 - loss). Ghost bars are light
grey and sit behind a live bar for the same channel (the live bar replaces the
ghost). Channels with no data show nothing. Each robot is labelled at its
channel with a rotated name behind the bars; a robot on a channel scoring 10%
loss or worse is drawn with a warning style; a conflict or mismatch row is marked.
Colours and sizes follow existing UI css variables; the chart must be readable in
both themes. Fixed `data-testid`s: `radio-chart`, `radio-bar-<channel>`,
`radio-ghost-<channel>`, `radio-robot-<name>`.

## Acceptance Criteria

- [ ] Ghost bar heights equal 100 - loss; a live result for the same channel replaces
      the ghost (only `radio-bar-<ch>` is present for it).
- [ ] A channel with no data renders neither bar.
- [ ] Robot labels appear at their channels; two robots on one channel both render.
- [ ] A robot on a 10%+ loss channel carries the warning marker.
- [ ] The channel in progress is marked.

## Testing

- **Existing tests to run**: `App.test.tsx` smoke.
- **New tests to write**: `RadioMapChart.test.tsx` covering each criterion by test id and attributes.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
