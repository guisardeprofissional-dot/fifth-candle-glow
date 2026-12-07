import { afterEach, expect, it, vi } from "vitest";

const { stream } = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock("@lovable.dev/ai-gateway", () => {
  class GatewayError extends Error { httpStatus: number; code = "x"; ids = {}; constructor(s: number) { super("gw"); this.httpStatus = s; } }
  return { streamChatCompletion: stream, GatewayError };
});
import { GatewayError } from "@lovable.dev/ai-gateway";
import { analyzeImageJson } from "@/lib/ai-vision.server";

afterEach(() => vi.clearAllMocks());
const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
const base = { prompt: "Leia", imageDataUrl: "data:image/png;base64,YQ==", schema: { type: "object" } };

it("sends every chart to the built-in Gemini and returns streamed JSON", async () => {
  stream.mockImplementation(async function* () { yield chunk('{"sinal":'); yield chunk('"VENDA"}'); });
  const text = await analyzeImageJson({ ...base, additionalImageDataUrls: ["data:image/jpeg;base64,Yg=="] });
  const req = stream.mock.calls[0]?.[0];
  expect(req.model).toBe("google/gemini-3.8-flash");
  expect(req.messages.at(-1).content).toHaveLength(3);
  expect(text).toBe('{"sinal":"VENDA"}');
});

it("uses low reasoning and a small output for live arrow reads", async () => {
  stream.mockImplementation(async function* () { yield chunk('{"sinal":"COMPRA"}'); yield chunk("ignored"); });
  const text = await analyzeImageJson({ ...base, fastArrowRead: true, compactArrowRead: true });
  expect(stream.mock.calls[0]?.[0]).toMatchObject({ reasoning_effort: "low", max_tokens: 256 });
  expect(text).toBe('{"sinal":"COMPRA"}');
});

it("reports rate limits with status 429 and does not replay", async () => {
  stream.mockRejectedValue(new (GatewayError as unknown as new (s: number) => Error)(429));
  await expect(analyzeImageJson(base)).rejects.toMatchObject({ status: 429 });
  expect(stream).toHaveBeenCalledTimes(1);
});
