export const NATURAL_CYCLE_MS = 15 * 60_000;
export const OBSERVATION_MS = 60_000;
export const NATURAL_CYCLE_STORAGE_KEY = "orbit_natural_m15_v1";

export type CycleResult = "OBSERVANDO" | "COMPRA" | "VENDA" | "SEM_EVENTO" | "NAO_OBSERVADO" | "ERRO";
export interface NaturalCycleRecord {
  startedAtMs: number;
  referenceOpenAtMs: number;
  observationAtMs: number | null;
  completedAtMs: number | null;
  result: CycleResult;
  successfulReads: number;
  lastError: string | null;
}

export function getNaturalCycle(nowMs: number) {
  const startedAtMs = Math.floor(nowMs / NATURAL_CYCLE_MS) * NATURAL_CYCLE_MS;
  const observationEndMs = startedAtMs + OBSERVATION_MS;
  return {
    startedAtMs,
    referenceOpenAtMs: startedAtMs - NATURAL_CYCLE_MS,
    observationEndMs,
    nextStartMs: startedAtMs + NATURAL_CYCLE_MS,
    observing: nowMs >= startedAtMs && nowMs < observationEndMs,
    observationSecondsRemaining: Math.max(0, Math.ceil((observationEndMs - nowMs) / 1000)),
    secondsUntilNext: Math.ceil((startedAtMs + NATURAL_CYCLE_MS - nowMs) / 1000),
  };
}

function newRecord(startedAtMs: number): NaturalCycleRecord {
  return { startedAtMs, referenceOpenAtMs: startedAtMs - NATURAL_CYCLE_MS,
    observationAtMs: null, completedAtMs: null, result: "OBSERVANDO",
    successfulReads: 0, lastError: null };
}

// Missing images are never interpreted as a market without an event.
export function advanceNaturalCycles(records: NaturalCycleRecord[], nowMs: number): NaturalCycleRecord[] {
  const cycle = getNaturalCycle(nowMs);
  const byStart = new Map(records.map(record => [record.startedAtMs, { ...record }]));
  const latest = records.length ? Math.max(...records.map(record => record.startedAtMs)) : cycle.startedAtMs - NATURAL_CYCLE_MS;
  const firstMissing = Math.max(latest + NATURAL_CYCLE_MS, cycle.startedAtMs - 191 * NATURAL_CYCLE_MS);
  for (let start = firstMissing; start < cycle.startedAtMs; start += NATURAL_CYCLE_MS) {
    if (!byStart.has(start)) byStart.set(start, newRecord(start));
  }
  if (!byStart.has(cycle.startedAtMs)) byStart.set(cycle.startedAtMs, newRecord(cycle.startedAtMs));
  for (const record of byStart.values()) {
    if (record.result !== "OBSERVANDO" || nowMs < record.startedAtMs + OBSERVATION_MS) continue;
    record.completedAtMs = record.startedAtMs + OBSERVATION_MS;
    record.result = record.successfulReads > 0 ? "SEM_EVENTO" : record.lastError ? "ERRO" : "NAO_OBSERVADO";
  }
  return [...byStart.values()].sort((a, b) => b.startedAtMs - a.startedAtMs).slice(0, 192);
}

export function markNaturalObservation(records: NaturalCycleRecord[], nowMs: number): NaturalCycleRecord[] {
  const cycle = getNaturalCycle(nowMs);
  return advanceNaturalCycles(records, nowMs).map(record =>
    record.startedAtMs === cycle.startedAtMs && record.result === "OBSERVANDO" && cycle.observing
      ? { ...record, observationAtMs: record.observationAtMs ?? nowMs } : record);
}

export function recordNaturalRead(records: NaturalCycleRecord[], capturedAtMs: number, nowMs: number,
  signal: string, location: string, error?: string): { records: NaturalCycleRecord[]; accepted: boolean } {
  const captured = getNaturalCycle(capturedAtMs);
  const current = getNaturalCycle(nowMs);
  let accepted = false;
  const updated = advanceNaturalCycles(records, nowMs).map(record => {
    if (record.startedAtMs !== captured.startedAtMs || current.startedAtMs !== captured.startedAtMs ||
        !current.observing || !captured.observing || record.result !== "OBSERVANDO") return record;
    if (error) return { ...record, lastError: error };
    const actionable = (signal === "COMPRA" || signal === "VENDA") && location === "VELA_ANTERIOR";
    accepted = actionable;
    return { ...record, successfulReads: record.successfulReads + 1, lastError: null,
      ...(actionable ? { result: signal as "COMPRA" | "VENDA", completedAtMs: nowMs } : {}) };
  });
  return { records: updated, accepted };
}

export function parseNaturalRecords(raw: string | null): NaturalCycleRecord[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((record): record is NaturalCycleRecord => record &&
      Number.isFinite(record.startedAtMs) && record.startedAtMs % NATURAL_CYCLE_MS === 0 &&
      record.referenceOpenAtMs === record.startedAtMs - NATURAL_CYCLE_MS &&
      (record.observationAtMs === null || Number.isFinite(record.observationAtMs)) &&
      (record.completedAtMs === null || Number.isFinite(record.completedAtMs)) &&
      Number.isInteger(record.successfulReads) && record.successfulReads >= 0 &&
      (record.lastError === null || typeof record.lastError === "string") &&
      ["OBSERVANDO", "COMPRA", "VENDA", "SEM_EVENTO", "NAO_OBSERVADO", "ERRO"].includes(record.result)
    ).slice(0, 192);
  } catch { return []; }
}