import { afterEach, expect, it, vi } from "vitest";
import { fetchJsonWithTimeout } from "@/orbit/utils/fetch-json";
import { isAvalonTargetUnexpired } from "@/orbit/utils/avalon-read";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("aborts a stalled quick read after 15 seconds rather than waiting 70 seconds", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  vi.stubGlobal("fetch", vi.fn((_url: string, options: RequestInit) => {
    signal = options.signal ?? undefined;
    return new Promise(() => {});
  }));
  const request = fetchJsonWithTimeout("/api/quick-signal", {}, 15000);
  const rejection = expect(request).rejects.toThrow("demorou demais");
  await vi.advanceTimersByTimeAsync(14999);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await rejection;
  expect(signal?.aborted).toBe(true);
});

it("bounds a stalled response body and allows the next fresh read", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ sinal: "COMPRA" }) });
  vi.stubGlobal("fetch", fetchMock);
  const first = fetchJsonWithTimeout("/api/quick-signal", {}, 15000);
  const rejection = expect(first).rejects.toThrow("demorou demais");
  await vi.advanceTimersByTimeAsync(15000);
  await rejection;
  await expect(fetchJsonWithTimeout("/api/quick-signal", {}, 15000)).resolves.toEqual({ sinal: "COMPRA" });
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects a M1 target once its 60-second candle has closed", () => {
  expect(isAvalonTargetUnexpired(2, 60000, 179999)).toBe(true);
  expect(isAvalonTargetUnexpired(2, 60000, 180000)).toBe(false);
});

it("preserves the provider retry delay instead of repeatedly hitting exhausted quota", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Limite de uso atingido" }), { status: 429, headers: { "Retry-After": "30" } })));
  await expect(fetchJsonWithTimeout("/api/quick-signal", {}, 15000)).rejects.toMatchObject({ status: 429, retryAfterMs: 30000 });
});