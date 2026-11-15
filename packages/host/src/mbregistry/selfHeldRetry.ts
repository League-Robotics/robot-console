import { MbregistryError } from "./client.js";

export const SELF_HELD_RETRY_MS = 3_000;
export const SELF_HELD_RETRY_POLL_MS = 200;

export interface SelfHeldRetryOptions {
  /** This console's own lock label; without one nothing counts as self-held. */
  label: string | undefined;
  budgetMs?: number;
  pollMs?: number;
  signal?: AbortSignal;
}

function abortReason(signal: AbortSignal): Error {
  const reason = (signal as { reason?: unknown }).reason;
  return reason instanceof Error ? reason : new Error(String(reason ?? "aborted"));
}

function isSelfHeldRefusal(err: unknown, label: string | undefined): boolean {
  if (label === undefined || !(err instanceof MbregistryError) || err.code !== "locked") {
    return false;
  }
  const holder = err.details?.holder as { label?: unknown } | undefined;
  return holder?.label === label;
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Re-runs `attempt` while mbregistry refuses it as locked by this console's
 * own label (its previous lock has not finished releasing), until the budget
 * runs out; then rethrows that refusal. Any other error is rethrown at once. */
export async function selfHeldRetry<T>(attempt: () => Promise<T>, options: SelfHeldRetryOptions): Promise<T> {
  const { label, signal } = options;
  const pollMs = options.pollMs ?? SELF_HELD_RETRY_POLL_MS;
  const deadline = Date.now() + (options.budgetMs ?? SELF_HELD_RETRY_MS);
  for (;;) {
    if (signal?.aborted) {
      throw abortReason(signal);
    }
    try {
      return await attempt();
    } catch (err) {
      if (!isSelfHeldRefusal(err, label) || Date.now() + pollMs > deadline) {
        throw err;
      }
    }
    await pause(pollMs, signal);
  }
}
