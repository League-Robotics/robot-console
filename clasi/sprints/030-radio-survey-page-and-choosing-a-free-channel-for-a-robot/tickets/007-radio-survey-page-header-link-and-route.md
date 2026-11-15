---
id: '007'
title: Radio Survey page, header link and route
status: in-progress
use-cases:
- SUC-001
depends-on:
- '005'
- '006'
github-issue: ''
issue: radio-survey-page.md
completes_issue: true
---

# Radio Survey page, header link and route

## Description

1. `CollapsibleGroup` gains an optional `headerAction` prop rendered in the
   heading but outside the toggle button (so clicking it does not toggle).
2. `FrontPage`'s "Radio bridges" group passes a "Radio Survey" link
   (`data-testid="radio-survey-link"`) to `/radio-survey`.
3. `router.tsx` adds `/radio-survey` rendering a new `pages/RadioSurveyPage.tsx`.
4. The page reads `radio-map` and `survey-state` from `WsProvider` (add the two
   message types and selectors, `useRadioMap()` and `useSurveyState()`), requests
   the map on mount, and shows `RadioMapChart`. Two pickers list radio bridges that
   are free (mbregistry relay link connectable, no session, no lease); Start sends
   `survey-start`, Stop sends `survey-stop`; both disabled in the wrong states and
   while another run is going. Progress text shows channel in progress and count
   done. When `available` is false the page shows "this registry has no channel map"
   instead of the chart. A survey started in another tab shows as running here.

## Acceptance Criteria

- [ ] `headerAction` renders outside the toggle button; clicking it does not toggle the
      group; existing `CollapsibleGroup` tests pass.
- [ ] The link is on the front page group header and navigates to `/radio-survey`.
- [ ] On load the page requests the map and draws ghost bars and robot labels from a
      `radio-map` message.
- [ ] Pickers list only free bridges; Start is disabled until two different bridges are
      chosen; Start/Stop send the right messages.
- [ ] A `survey-state` of running from the host disables Start and shows progress.
- [ ] `available:false` shows the plain no-map message.

## Testing

- **Existing tests to run**: `CollapsibleGroup.test.tsx`, `FrontPage.test.tsx`, `WsProvider.test.tsx`, `App.test.tsx`.
- **New tests to write**: `RadioSurveyPage.test.tsx` using the `FakeSocket` seam; additions to the three existing tests above.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
