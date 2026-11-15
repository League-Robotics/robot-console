---
id: '002'
title: One retry for lock requests refused by the console's own release
status: open
use-cases:
- SUC-005
depends-on: []
github-issue: ''
issue:
- relay-switch-fails-with-in-use-on-an-mbregistry-relay.md
- mbregistry-flash-races-the-consoles-own-session-close.md
completes_issue: true
---

# One retry for lock requests refused by the console's own release

## Description

Both issues share one cause: a `lock` request reaches the registry while it
still shows this console's own just-closed lock, and the console is refused as
"in use by <this console>". Commit d085534 already made `mbregistryStream.close()`
wait for the server to close (2 s bound) and gave `remoteFlash.runFlashLock` a
private 3 s self-held retry. The relay Switch path (`reconciler.runSwitch`, which
closes the old bridge then `relayBridger` opens a new `mbregistryStream` on the
same relay) has no retry, and the MCP close-then-reopen takes the same route.

Create `mbregistry/selfHeldRetry.ts`: `selfHeldRetry(attempt, {label, budgetMs,
pollMs, signal})` re-runs `attempt` while it fails with `locked` and
`holder.label === label`, then rethrows the last refusal. A refusal by any other
holder, or any other error, is not retried. Apply it in
`link/adapters/mbregistryStream.ts` `open()` (around `client.stream`) and
replace `runFlashLock`'s private loop in `mbregistry/remoteFlash.ts` with the
same helper (keep `SELF_HELD_RETRY_MS` as the shared default budget). Reproduce
both failures first as failing tests.

## Acceptance Criteria

- [ ] A test with a fake registry that releases the old lock 300 ms after the new
      `lock` arrives: `mbregistryStream.open()` succeeds on a relay uid.
- [ ] Same scenario through `reconciler` relay Switch (fake bridger/stream): the new link
      reaches connected, not failed.
- [ ] Same scenario for a close-then-reopen through the MCP connect tools.
- [ ] Flash lock behaves as before (existing `remoteFlash` tests pass unchanged except
      the retry now comes from the shared helper).
- [ ] A lock held by a different label is refused at once with no retry.
- [ ] An aborted `signal` stops the retry promptly.

## Testing

- **Existing tests to run**: `mbregistryStream.test.ts`, `remoteFlash.test.ts`, `reconciler.test.ts`, `relayBridger.test.ts`, `mcp/tools/connect.test.ts`.
- **New tests to write**: `mbregistry/selfHeldRetry.test.ts` (own label retried, other label not, budget exhaustion, abort), plus the three scenarios above.
- **Verification command**: `npm test && npm run typecheck` from the repo root.
