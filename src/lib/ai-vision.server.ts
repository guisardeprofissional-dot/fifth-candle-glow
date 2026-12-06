import { streamResponse } from "@lovable.dev/ai-gateway";

type GeminiSchema = {
  type?: string;
  description?: string;
  properties?: Record<string, GeminiSchema>;
  items?: GeminiSchema;
  enum?: string[];
  required?: string[];
};

// Converts the original Gemini responseSchema into a strict JSON schema.
function toJsonSchema(s: GeminiSchema): Record<string, unknown> {
  const t = String(s.type ?? "string").toLowerCase();
  const out: Record<string, unknown> = { type: t };
  if (s.description) out["description"] = s.description;
  if (s.enum) out["enum"] = s.enum;
  if (t === "object") {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s.properties ?? {})) props[k] = toJsonSchema(v);
    out["properties"] = props;
    out["required"] = Object.keys(props);
    out["additionalProperties"] = false;
  }
  if (t === "array" && s.items) out["items"] = toJsonSchema(s.items);
  return out;
}

/** Vision call returning the model's JSON text (Lovable AI Gateway). */
export async function analyzeImageJson(opts: {
  system?: string;
  prompt: string;
  imageDataUrl: string;
  additionalImageDataUrls?: string[];
  schema: GeminiSchema;
}): Promise<string> {
  const stream = await streamResponse({
    model: "openai/gpt-6-astra",
    reasoning: { effort: "low" },
    ...(opts.system ? { instructions: opts.system } : {}),
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: opts.prompt },
          { type: "input_image", image_url: opts.imageDataUrl, detail: "auto" },
          ...(opts.additionalImageDataUrls ?? []).map((image_url) => ({
            type: "input_image" as const, image_url, detail: "auto" as const,
          })),
        ],
      },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "orbit_result",
        schema: toJsonSchema(opts.schema),
        strict: true,
      },
    },
  });
  let text = "";
  for await (const ev of stream) {
    if (ev.type === "response.output_text.delta") text += ev.delta;
  }
  return text;
}

type GenPart = { text?: string; inlineData?: { mimeType: string; data: string } };
type GenRequest = {
  contents: { parts: GenPart[] } | Array<{ parts: GenPart[] }>;
  config?: { systemInstruction?: string; responseSchema?: GeminiSchema };
};

/** Drop-in for the original `ai.models.generateContent` calls, routed to the Lovable AI Gateway. */
export function createGatewayGenAI() {
  return {
    models: {
      async generateContent(req: GenRequest): Promise<{ text: string }> {
        const parts = Array.isArray(req.contents)
          ? req.contents.flatMap((c) => c.parts)
          : req.contents.parts;
        const prompt = parts.map((p) => p.text).filter(Boolean).join("\n\n");
        const images = parts.flatMap((p) => p.inlineData ? [p.inlineData] : []);
        const img = images[0];
        if (!img) throw new Error("Imagem ausente.");
        const text = await analyzeImageJson({
          ...(req.config?.systemInstruction ? { system: req.config.systemInstruction } : {}),
          prompt,
          imageDataUrl: `data:${img.mimeType};base64,${img.data}`,
          additionalImageDataUrls: images.slice(1).map((image) => `data:${image.mimeType};base64,${image.data}`),
          schema: req.config?.responseSchema ?? { type: "object", properties: {} },
        });
        return { text };
      },
    },
  };
}
