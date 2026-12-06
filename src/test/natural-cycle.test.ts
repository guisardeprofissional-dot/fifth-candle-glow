import { describe, expect, it } from "vitest";
import { advanceNaturalCycles, getNaturalCycle, markNaturalObservation, recordNaturalRead, parseNaturalRecords } from "@/orbit/utils/natural-cycle";

const at = (hour: number, minute: number, second = 0) => Date.UTC(2026, 11, 6, hour, minute, second);

describe("M15 wall-clock observation", () => {
  it.each([0, 15, 30, 45])("starts at the natural minute %i, independent of application start", minute => {
    expect(getNaturalCycle(at(15, minute, 30)).startedAtMs).toBe(at(15, minute));
  });
  it("waits for 15:15 when opened at 15:07, not 15:22", () => {
    const cycle = getNaturalCycle(at(15, 7));
    expect(cycle.nextStartMs).toBe(at(15, 15));
    expect(cycle.observing).toBe(false);
  });
  it("observes from 15:00 until strictly before 15:01", () => {
    expect(getNaturalCycle(at(15, 0)).observing).toBe(true);
    expect(getNaturalCycle(at(15, 0, 59)).observing).toBe(true);
    expect(getNaturalCycle(at(15, 1)).observing).toBe(false);
  });
  it("uses the 14:45-15:00 candle, never the currently forming 15:00-15:15 candle", () => {
    expect(getNaturalCycle(at(15, 0)).referenceOpenAtMs).toBe(at(14, 45));
  });
  it("registers an event immediately at 15:00 without waiting until 15:01", () => {
    const result = recordNaturalRead(markNaturalObservation([], at(15, 0)), at(15, 0), at(15, 0), "COMPRA", "VELA_ANTERIOR");
    expect(result.accepted).toBe(true);
    expect(result.records[0]).toMatchObject({ startedAtMs: at(15, 0), observationAtMs: at(15, 0), completedAtMs: at(15, 0), result: "COMPRA" });
  });
  it("keeps observing after no event and records an event appearing at 15:00:40", () => {
    const first = recordNaturalRead(markNaturalObservation([], at(15, 0)), at(15, 0), at(15, 0, 2), "AGUARDAR", "NENHUMA");
    expect(first.records[0]?.result).toBe("OBSERVANDO");
    const second = recordNaturalRead(first.records, at(15, 0, 40), at(15, 0, 42), "VENDA", "VELA_ANTERIOR");
    expect(second.accepted).toBe(true);
    expect(second.records[0]?.result).toBe("VENDA");
  });
  it("closes without an event at 15:01, and records the exact deadline", () => {
    const read = recordNaturalRead(markNaturalObservation([], at(15, 0)), at(15, 0), at(15, 0, 2), "AGUARDAR", "NENHUMA");
    expect(advanceNaturalCycles(read.records, at(15, 1))[0]).toMatchObject({ result: "SEM_EVENTO", completedAtMs: at(15, 1) });
  });
  it("does not register an event twice in the same cycle after reload", () => {
    const first = recordNaturalRead(markNaturalObservation([], at(15, 0)), at(15, 0), at(15, 0, 2), "COMPRA", "VELA_ANTERIOR");
    const restored = parseNaturalRecords(JSON.stringify(first.records));
    const second = recordNaturalRead(restored, at(15, 0, 20), at(15, 0, 22), "VENDA", "VELA_ANTERIOR");
    expect(second.accepted).toBe(false);
    expect(second.records[0]?.result).toBe("COMPRA");
    expect(second.records).toHaveLength(1);
  });
  it("does not confuse a current-candle event with the reference", () => {
    const result = recordNaturalRead([], at(15, 0), at(15, 0, 2), "COMPRA", "VELA_ATUAL");
    expect(result.accepted).toBe(false);
    expect(result.records[0]?.result).toBe("OBSERVANDO");
  });
  it("rejects a response received at or after 15:01", () => {
    const result = recordNaturalRead(markNaturalObservation([], at(15, 0)), at(15, 0, 55), at(15, 1), "COMPRA", "VELA_ANTERIOR");
    expect(result.accepted).toBe(false);
    expect(result.records[0]?.result).not.toBe("COMPRA");
  });
  it("rejects a previous cycle response after the 15:15 reset", () => {
    const result = recordNaturalRead([], at(15, 0), at(15, 15), "COMPRA", "VELA_ANTERIOR");
    expect(result.accepted).toBe(false);
    expect(result.records[0]).toMatchObject({ startedAtMs: at(15, 15), result: "OBSERVANDO" });
  });
  it("rolls over the hour and midnight naturally", () => {
    expect(getNaturalCycle(at(15, 59, 59)).nextStartMs).toBe(at(16, 0));
    expect(getNaturalCycle(at(23, 59, 59)).nextStartMs).toBe(at(24, 0));
    expect(getNaturalCycle(at(24, 0)).referenceOpenAtMs).toBe(at(23, 45));
  });
  it("accounts for missed cycles without inventing events after a page was asleep", () => {
    const records = advanceNaturalCycles(advanceNaturalCycles([], at(15, 0)), at(16, 0));
    expect(records.map(record => record.startedAtMs)).toEqual([at(16, 0), at(15, 45), at(15, 30), at(15, 15), at(15, 0)]);
    expect(records.filter(record => record.result === "NAO_OBSERVADO")).toHaveLength(4);
  });
  it("distinguishes missing images and provider errors from observed absence of events", () => {
    expect(advanceNaturalCycles([], at(15, 1))[0]?.result).toBe("NAO_OBSERVADO");
    const failed = recordNaturalRead(markNaturalObservation([], at(15, 0)), at(15, 0), at(15, 0, 5), "AGUARDAR", "NENHUMA", "timeout");
    expect(advanceNaturalCycles(failed.records, at(15, 1))[0]?.result).toBe("ERRO");
  });
  it("resumes a pending observation after refresh without changing its start", () => {
    const records = parseNaturalRecords(JSON.stringify(markNaturalObservation([], at(15, 0, 5))));
    expect(advanceNaturalCycles(records, at(15, 0, 30))[0]).toMatchObject({ startedAtMs: at(15, 0), observationAtMs: at(15, 0, 5), result: "OBSERVANDO" });
  });
  it("does not duplicate recorded events when the clock moves backwards", () => {
    const first = recordNaturalRead([], at(15, 0), at(15, 0, 1), "COMPRA", "VELA_ANTERIOR");
    const later = advanceNaturalCycles(first.records, at(15, 15));
    expect(recordNaturalRead(later, at(15, 0, 5), at(15, 0, 6), "VENDA", "VELA_ANTERIOR").accepted).toBe(false);
  });
});