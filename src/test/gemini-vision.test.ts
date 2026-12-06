import { afterEach, expect, it, vi } from "vitest";

const { generate, construct } = vi.hoisted(() => ({ generate: vi.fn(), construct: vi.fn() }));
vi.mock("@google/genai", () => ({ ThinkingLevel: { LOW: "LOW" }, GoogleGenAI: class {
  models = { generateContentStream: generate };
  constructor(options: object) { construct(options); }
} }));
import { analyzeImageJson } from "@/lib/ai-vision.server";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("sends every chart to Gemini with the server key and returns streamed JSON", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  generate.mockImplementation(async function* () { yield { text: '{"sinal":' }; yield { text: '"VENDA"}' }; });
  const text = await analyzeImageJson({ prompt: "Leia as setas", imageDataUrl: "data:image/png;base64,YQ==", additionalImageDataUrls: ["data:image/jpeg;base64,Yg=="], schema: { type: "object", properties: { sinal: { type: "string" } } } });
  expect(construct).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({
    model: "gemini-3.8-flash",
    contents: [{ role: "user", parts: [{ text: "Leia as setas" }, { inlineData: { mimeType: "image/png", data: "YQ==" } }, { inlineData: { mimeType: "image/jpeg", data: "Yg==" } }] }],
  }));
  expect(text).toBe('{"sinal":"VENDA"}');
});

it("fails without a Gemini key instead of billing another provider", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "");
  await expect(analyzeImageJson({ prompt: "Leia", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" } })).rejects.toThrow("Salve sua chave Gemini");
  expect(generate).not.toHaveBeenCalled();
});

it("does not replay a failed Gemini request", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  generate.mockRejectedValue(new Error("Quota indisponível"));
  await expect(analyzeImageJson({ prompt: "Leia", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" } })).rejects.toThrow("Quota indisponível");
  expect(generate).toHaveBeenCalledTimes(1);
});

it("uses low thinking for live Avalon arrows while preserving the Gemini model", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  generate.mockImplementation(async function* () { yield { text: '{"sinal":"COMPRA"}' }; });
  await analyzeImageJson({ prompt: "Leia a seta branca", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" }, fastArrowRead: true });
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-3.8-flash", config: expect.objectContaining({ thinkingConfig: { thinkingLevel: "LOW", includeThoughts: false } }) }));
});

it("does not change thinking configuration for other chart analyses", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  generate.mockImplementation(async function* () { yield { text: '{}' }; });
  await analyzeImageJson({ prompt: "Leia o gráfico", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" } });
  const request = generate.mock.calls[0]?.[0];
  expect(request).toBeDefined();
  expect(request.config).not.toHaveProperty("thinkingConfig");
});