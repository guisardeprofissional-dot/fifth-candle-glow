import { afterEach, expect, it, vi } from "vitest";
const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("@/lib/ai-vision.server", () => ({ createGatewayGenAI: () => ({ models: { generateContent: generate } }) }));
import { app } from "@/lib/orbit-api.server";
afterEach(() => vi.clearAllMocks());

async function read(location: string, signal = "COMPRA") {
  generate.mockResolvedValue({ text: JSON.stringify({ sinal: signal, arrowLocation: location, setupIdeal: true, retRevStatus: signal, feStatus: signal, chancePositivo: 85 }) });
  const response = await app.handle("POST", "/api/quick-signal", new Request("http://localhost/api/quick-signal", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      broker: "POCKET_OPTION", timeframe: "M15", operationalMode: "OPERACIONAL_V4_V5", naturalCycleM15: true,
      referenceCloseAtMs: Date.UTC(2026, 11, 6, 15, 0), imageDataUrl: "data:image/png;base64,YQ==",
    }),
  }));
  return { status: response.status, data: await response.json() };
}
it("preserves an ideal M15 event on the previous candle", async () => {
  const result = await read("VELA_ANTERIOR");
  expect(result.status).toBe(200);
  expect(result.data).toMatchObject({ sinal: "COMPRA", arrowLocation: "VELA_ANTERIOR", setupIdeal: true });
  expect(generate).toHaveBeenCalledTimes(1);
});
it("rejects an otherwise ideal M15 event on the current candle", async () => {
  expect((await read("VELA_ATUAL")).data).toMatchObject({ sinal: "AGUARDAR", arrowLocation: "NENHUMA", setupIdeal: false });
});
it("does not force a fifth-candle entry without a previous-candle event", async () => {
  expect((await read("NENHUMA", "AGUARDAR")).data).toMatchObject({ sinal: "AGUARDAR", setupIdeal: false });
});