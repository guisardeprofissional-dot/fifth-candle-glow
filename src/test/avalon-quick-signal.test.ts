import { afterEach, expect, it, vi } from "vitest";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("@/lib/ai-vision.server", () => ({ createGatewayGenAI: () => ({ models: { generateContent: generate } }) }));
import { app } from "@/lib/orbit-api.server";

afterEach(() => vi.clearAllMocks());

async function readArrow(sinal: string, arrowLocation: string) {
  generate.mockResolvedValue({ text: JSON.stringify({ sinal, arrowLocation, chancePositivo: 85 }) });
  const response = await app.handle("POST", "/api/quick-signal", new Request("http://localhost/api/quick-signal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ broker: "AVALON", timeframe: "M1", imageDataUrl: "data:image/png;base64,YQ==" }) }));
  return { response, data: await response.json() };
}

it("preserves current-candle COMPRA without waiting for a descriptive report", async () => {
  const { response, data } = await readArrow("COMPRA", "VELA_ATUAL");
  expect(response.status).toBe(200);
  expect(data).toMatchObject({ sinal: "COMPRA", arrowLocation: "VELA_ATUAL", feStatus: "COMPRA", setupIdeal: true });
  const request = generate.mock.calls[0]?.[0];
  expect(request.config.compactArrowRead).toBe(true);
  expect(Object.keys(request.config.responseSchema.properties)).toEqual(["sinal", "arrowLocation", "chancePositivo", "ativo", "payout"]);
  expect(generate).toHaveBeenCalledTimes(1);
});

it("preserves previous-candle VENDA for immediate entry", async () => {
  const { data } = await readArrow("VENDA", "VELA_ANTERIOR");
  expect(data).toMatchObject({ sinal: "VENDA", arrowLocation: "VELA_ANTERIOR", feStatus: "VENDA" });
});

it("does not invent an entry when no recent arrow exists", async () => {
  const { data } = await readArrow("COMPRA", "NENHUMA");
  expect(data).toMatchObject({ sinal: "AGUARDAR", arrowLocation: "NENHUMA", setupIdeal: false });
});

it("returns a retry delay on exhausted quota without a descriptive fallback", async () => {
  generate.mockRejectedValue(Object.assign(new Error("Limite de uso atingido"), { status: 429 }));
  const response = await app.handle("POST", "/api/quick-signal", new Request("http://localhost/api/quick-signal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ broker: "AVALON", timeframe: "M1", imageDataUrl: "data:image/png;base64,YQ==" }) }));
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("30");
  expect(generate).toHaveBeenCalledTimes(1);
});