import type { Timeframe } from "../types/trading";

export interface CycleAnchor {
  timeframe: Timeframe;
  intervalMs: number;
  firstBoundaryMs: number;
}

export interface CycleSnapshot {
  targetEntrySyncedMs: number;
  expirationSyncedMs: number;
  cycleCandleIndex: number;
  candleSecondsRemaining: number;
  secondsUntilEntry: number;
}

export function getTimeframeMinutes(timeframe: Timeframe): number {
  return timeframe === "M1" ? 1 : timeframe === "M5" ? 5 : 15;
}

export function createCycleAnchor(
  timeframe: Timeframe,
  startedAtSyncedMs: number,
): CycleAnchor {
  const intervalMs = getTimeframeMinutes(timeframe) * 60_000;
  const startsAtBoundary = startedAtSyncedMs % intervalMs === 0;
  return {
    timeframe,
    intervalMs,
    firstBoundaryMs: startsAtBoundary
      ? startedAtSyncedMs + intervalMs
      : Math.ceil(startedAtSyncedMs / intervalMs) * intervalMs,
  };
}

export function getCycleSnapshot(
  anchor: CycleAnchor,
  syncedNowMs: number,
): CycleSnapshot {
  const { firstBoundaryMs, intervalMs } = anchor;
  let cycleCandleIndex = 1;
  let blockIndex = 0;
  let currentCandleEndMs = firstBoundaryMs;

  if (syncedNowMs >= firstBoundaryMs) {
    const completedCandles =
      Math.floor((syncedNowMs - firstBoundaryMs) / intervalMs) + 1;
    cycleCandleIndex = (completedCandles % 5) + 1;
    blockIndex = Math.floor(completedCandles / 5);
    currentCandleEndMs = firstBoundaryMs + completedCandles * intervalMs;
  }

  const blockEntryMs = firstBoundaryMs + (3 + blockIndex * 5) * intervalMs;
  const targetEntrySyncedMs =
    syncedNowMs < blockEntryMs ? blockEntryMs : blockEntryMs + 5 * intervalMs;

  return {
    targetEntrySyncedMs,
    expirationSyncedMs: targetEntrySyncedMs + intervalMs,
    cycleCandleIndex,
    candleSecondsRemaining: Math.max(
      0,
      Math.ceil((currentCandleEndMs - syncedNowMs) / 1000),
    ),
    secondsUntilEntry: Math.max(
      0,
      Math.ceil((targetEntrySyncedMs - syncedNowMs) / 1000),
    ),
  };
}
