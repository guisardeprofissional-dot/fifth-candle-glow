/** Reject a captured arrow once its intended entry candle has already closed. */
export function isAvalonTargetUnexpired(targetSlot: number, intervalMs: number, syncedNowMs: number): boolean {
  return syncedNowMs < (targetSlot + 1) * intervalMs;
}