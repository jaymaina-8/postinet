export const TIKTOK_DELIVERY_BUDGET_MS = 190_000;
export const TIKTOK_INIT_RESERVE_MS = 45_000;
export const TIKTOK_CLEANUP_RESERVE_MS = 12_000;

export function tiktokSignal(ms: number, parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

export function tiktokDeadline(budgetMs = TIKTOK_DELIVERY_BUDGET_MS, parent?: AbortSignal) {
  const end = performance.now() + budgetMs;
  const signal = (maximum: number, reserve = 0, cancelWithCaller = true) =>
    tiktokSignal(Math.max(0, Math.min(maximum, Math.floor(end - performance.now() - reserve))),
      cancelWithCaller ? parent : undefined);
  return {
    work: signal(budgetMs, TIKTOK_CLEANUP_RESERVE_MS),
    signal,
    assertCanSubmit() {
      parent?.throwIfAborted();
      if (end - performance.now() < TIKTOK_INIT_RESERVE_MS) {
        throw new Error("TikTok delivery ran out of preparation time. Try again shortly.");
      }
    },
  };
}
