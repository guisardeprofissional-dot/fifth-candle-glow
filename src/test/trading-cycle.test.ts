import { describe, expect, it } from "vitest";

import {
  createCycleAnchor,
  getCycleSnapshot,
} from "@/orbit/utils/trading-cycle";

const at = (hour: number, minute: number, second = 0) =>
  Date.UTC(2026, 11, 5, hour, minute, second);

describe("trading cycle", () => {
  it("in M5 started at 17:42, ends V1 at 17:45 and V2 at 17:50", () => {
    const anchor = createCycleAnchor("M5", at(17, 42));
    expect(anchor.firstBoundaryMs).toBe(at(17, 45));

    const v1 = getCycleSnapshot(anchor, at(17, 42));
    expect(v1.cycleCandleIndex).toBe(1);
    expect(v1.targetEntrySyncedMs).toBe(at(18, 0));

    expect(getCycleSnapshot(anchor, at(17, 45)).cycleCandleIndex).toBe(2);
    expect(getCycleSnapshot(anchor, at(17, 50)).cycleCandleIndex).toBe(3);
    expect(getCycleSnapshot(anchor, at(17, 55)).cycleCandleIndex).toBe(4);
    expect(getCycleSnapshot(anchor, at(18, 0)).cycleCandleIndex).toBe(5);
  });

  it("in M1 counts one-minute candles and enters on the fifth", () => {
    const anchor = createCycleAnchor("M1", at(17, 42, 20));
    expect(anchor.firstBoundaryMs).toBe(at(17, 43));
    expect(getCycleSnapshot(anchor, at(17, 42, 20)).targetEntrySyncedMs).toBe(
      at(17, 46),
    );
    expect(getCycleSnapshot(anchor, at(17, 45)).cycleCandleIndex).toBe(4);
  });

  it("in M15 aligns V1 to the next quarter hour and enters after four candles", () => {
    const anchor = createCycleAnchor("M15", at(17, 21));
    expect(anchor.firstBoundaryMs).toBe(at(17, 30));
    expect(getCycleSnapshot(anchor, at(17, 21)).targetEntrySyncedMs).toBe(
      at(18, 15),
    );
  });

  it("starts a full V1 when started exactly on a candle boundary", () => {
    const anchor = createCycleAnchor("M5", at(17, 45));
    expect(anchor.firstBoundaryMs).toBe(at(17, 50));
    expect(getCycleSnapshot(anchor, at(17, 45)).cycleCandleIndex).toBe(1);
    expect(getCycleSnapshot(anchor, at(17, 45)).targetEntrySyncedMs).toBe(at(18, 5));
  });

  it("repeats a new five-candle cycle after V5", () => {
    const anchor = createCycleAnchor("M5", at(17, 42));
    const nextCycle = getCycleSnapshot(anchor, at(18, 5));
    expect(nextCycle.cycleCandleIndex).toBe(1);
    expect(nextCycle.targetEntrySyncedMs).toBe(at(18, 25));
    expect(nextCycle.expirationSyncedMs).toBe(at(18, 30));
  });
});
