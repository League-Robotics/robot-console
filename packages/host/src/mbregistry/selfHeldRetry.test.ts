import { describe, expect, it } from "vitest";
import { MbregistryError } from "./client.js";
import { selfHeldRetry } from "./selfHeldRetry.js";

function locked(label: string | null): MbregistryError {
  return new MbregistryError("locked", "locked", { ok: false, code: "locked", holder: { label } });
}

describe("selfHeldRetry", () => {
  it("retries while the refusal names this console's own label, then succeeds", async () => {
    let calls = 0;
    const result = await selfHeldRetry(
      async () => {
        calls++;
        if (calls < 3) throw locked("me");
        return "ok";
      },
      { label: "me", budgetMs: 1_000, pollMs: 5 },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
  });

  it("does not retry a lock held by a different label", async () => {
    let calls = 0;
    await expect(
      selfHeldRetry(
        async () => {
          calls++;
          throw locked("someone-else");
        },
        { label: "me", budgetMs: 1_000, pollMs: 5 },
      ),
    ).rejects.toMatchObject({ code: "locked" });
    expect(calls).toBe(1);
  });

  it("does not retry when this console has no label, or the holder has none", async () => {
    let calls = 0;
    const attempt = async () => {
      calls++;
      throw locked(null);
    };
    await expect(selfHeldRetry(attempt, { label: undefined, pollMs: 5 })).rejects.toThrow();
    await expect(selfHeldRetry(attempt, { label: "me", pollMs: 5 })).rejects.toThrow();
    expect(calls).toBe(2);
  });

  it("does not retry other errors", async () => {
    let calls = 0;
    await expect(
      selfHeldRetry(
        async () => {
          calls++;
          throw new MbregistryError("gone", "not_found");
        },
        { label: "me", pollMs: 5 },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(calls).toBe(1);
  });

  it("rethrows the last refusal once the budget is spent", async () => {
    let calls = 0;
    await expect(
      selfHeldRetry(
        async () => {
          calls++;
          throw locked("me");
        },
        { label: "me", budgetMs: 60, pollMs: 10 },
      ),
    ).rejects.toMatchObject({ code: "locked" });
    expect(calls).toBeGreaterThan(1);
  });

  it("stops promptly when the signal aborts", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = selfHeldRetry(
      async () => {
        throw locked("me");
      },
      { label: "me", budgetMs: 10_000, pollMs: 5_000, signal: controller.signal },
    );
    setTimeout(() => controller.abort(new Error("cancelled")), 20);
    await expect(pending).rejects.toThrow("cancelled");
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
