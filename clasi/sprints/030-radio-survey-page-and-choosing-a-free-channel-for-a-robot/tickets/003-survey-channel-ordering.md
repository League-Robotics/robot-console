---
id: '003'
title: Survey channel ordering
status: in-progress
use-cases:
- SUC-001
depends-on: []
github-issue: ''
issue: radio-survey-page.md
completes_issue: false
---

# Survey channel ordering

## Description

New pure module `packages/host/src/radio/surveyOrder.ts`, no I/O.

`bisectionOrder(channels)` returns every channel of a sorted list exactly once:
first, last, middle, then the midpoints of the remaining gaps breadth-first
(quarters, eighths, and so on) until all are listed.

`surveyOrder(scores)` takes the `channels_scores` rows (`channel`, `score`,
`newest`): bisection over the unmeasured rows (`reports === 0` or `score === null`)
first, then the measured rows oldest `newest` first (ties by channel number).
With no measured rows it is plain `bisectionOrder` over all.

## Acceptance Criteria

- [ ] For channels 11-83, the first six are 11, 83, 47, 29, 65, 20 (verify the
      midpoint rule in the test and document the rounding choice there).
- [ ] Output is a permutation of the input for lists of length 0, 1, 2, 3, 73.
- [ ] With some channels measured, every unmeasured channel precedes every
      measured one; measured are ordered by `newest` ascending.
- [ ] Input is not mutated.

## Testing

- **Existing tests to run**: none affected.
- **New tests to write**: `radio/surveyOrder.test.ts`: permutation property over several lengths, the fixed prefix above, mixed measured and unmeasured cases.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
