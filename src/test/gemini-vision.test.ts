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

it("bounds compact Avalon reads to 12 seconds with supported low thinking on the same Gemini", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  generate.mockImplementation(async function* () { yield { text: '{"sinal":"COMPRA"}' }; });
  await analyzeImageJson({ prompt: "Leia a seta", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" }, fastArrowRead: true, compactArrowRead: true });
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-3.8-flash", config: expect.objectContaining({ maxOutputTokens: 256, httpOptions: { timeout: 12000 }, abortSignal: expect.any(AbortSignal), thinkingConfig: { thinkingLevel: "LOW", includeThoughts: false } }) }));
});

it("returns a safe timeout rather than provider internals after abort", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  generate.mockRejectedValue(Object.assign(new Error("The signal has been aborted"), { name: "AbortError" }));
  await expect(analyzeImageJson({ prompt: "Leia", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" }, compactArrowRead: true })).rejects.toMatchObject({ status: 504, message: expect.stringContaining("demorou demais") });
});

it("identifies exhausted Google quota without switching providers", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  generate.mockRejectedValue(Object.assign(new Error("Quota exceeded"), { status: 429 }));
  await expect(analyzeImageJson({ prompt: "Leia", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" } })).rejects.toMatchObject({ status: 429, message: expect.stringContaining("limite de uso") });
  expect(generate).toHaveBeenCalledTimes(1);
});

it("returns the complete arrow JSON without waiting for trailing stream metadata", async () => {
  vi.stubEnv("GOOGLE_API_KEY", "test-only-not-a-credential");
  const tail = vi.fn();
  generate.mockImplementation(async function* () {
    yield { text: '{"sinal":"COMPRA",' };
    yield { text: '"arrowLocation":"VELA_ATUAL"}' };
    tail();
    await new Promise(() => {});
  });
  await expect(analyzeImageJson({ prompt: "Leia", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" }, fastArrowRead: true, compactArrowRead: true })).resolves.toBe('{"sinal":"COMPRA","arrowLocation":"VELA_ATUAL"}');
  expect(tail).not.toHaveBeenCalled();
});