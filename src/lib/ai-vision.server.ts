import { GatewayError, streamChatCompletion } from "@lovable.dev/ai-gateway";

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

/** Vision call through the Lovable AI Gateway (built-in Gemini, billed to workspace credits). */
export async function analyzeImageJson(opts: {
  system?: string;
  prompt: string;
  imageDataUrl: string;
  additionalImageDataUrls?: string[];
  schema: GeminiSchema;
  fastArrowRead?: boolean;
  compactArrowRead?: boolean;
}): Promise<string> {
  const images = [opts.imageDataUrl, ...(opts.additionalImageDataUrls ?? [])].map((url) => {
    if (!/^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=\s]+$/.test(url)) throw new Error("Imagem inválida para análise.");
    return { type: "image_url" as const, image_url: { url } };
  });
  try {
    const stream = await streamChatCompletion({
      model: "google/gemini-3.8-flash",
      messages: [
        ...(opts.system ? [{ role: "system" as const, content: opts.system }] : []),
        { role: "user" as const, content: [{ type: "text" as const, text: opts.prompt }, ...images] },
      ],
      response_format: { type: "json_schema", json_schema: { name: "orbit_result", schema: toJsonSchema(opts.schema), strict: true } },
      ...(opts.fastArrowRead ? { reasoning_effort: "low" as const } : {}),
      ...(opts.compactArrowRead ? { max_tokens: 256 } : {}),
    });
    let text = "";
    for await (const chunk of stream) {
      text += chunk.choices?.[0]?.delta?.content ?? "";
      if (opts.compactArrowRead && text.trim().endsWith("}")) {
        try {
          JSON.parse(text);
          // The decision is complete; do not wait for trailing stream metadata.
          return text;
        } catch {
          // A partial JSON fragment is not a signal.
        }
      }
    }
    if (!text) throw new Error("A IA não retornou uma análise. Tente novamente.");
    return text;
  } catch (error) {
    if (error instanceof GatewayError) {
      if (error.httpStatus === 429) {
        throw Object.assign(new Error("A IA atingiu o limite de uso momentâneo. O monitor fará uma nova tentativa."), { status: 429 });
      }
      if (error.httpStatus === 402) {
        throw Object.assign(new Error("Os créditos de IA da Lovable acabaram. Adicione créditos para continuar as análises."), { status: 402 });
      }
      console.error("AI gateway error", error.code, error.httpStatus, error.ids);
      throw Object.assign(new Error("A análise da IA falhou. Esta leitura não gerou sinal; o monitor tentará a próxima imagem."), { status: 502 });
    }
    throw error;
  }
}

type GenPart = { text?: string; inlineData?: { mimeType: string; data: string } };
type GenRequest = {
  contents: { parts: GenPart[] } | Array<{ parts: GenPart[] }>;
  config?: { systemInstruction?: string; responseSchema?: GeminiSchema; fastArrowRead?: boolean; compactArrowRead?: boolean };
};

/** Preserves the ported call sites while using the Lovable AI Gateway. */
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
          ...(req.config?.fastArrowRead ? { fastArrowRead: true } : {}),
          ...(req.config?.compactArrowRead ? { compactArrowRead: true } : {}),
        });
        return { text };
      },
    },
  };
}
