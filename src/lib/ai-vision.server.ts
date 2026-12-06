import { GoogleGenAI, ThinkingLevel } from "@google/genai";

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

/** Vision call using the owner's Gemini key, with no Lovable inference fallback. */
export async function analyzeImageJson(opts: {
  system?: string;
  prompt: string;
  imageDataUrl: string;
  additionalImageDataUrls?: string[];
  schema: GeminiSchema;
  fastArrowRead?: boolean;
  compactArrowRead?: boolean;
}): Promise<string> {
  const apiKey = process.env['GOOGLE_API_KEY'];
  if (!apiKey) throw new Error("Salve sua chave Gemini antes de iniciar a análise.");
  const images = [opts.imageDataUrl, ...(opts.additionalImageDataUrls ?? [])].map((url) => {
    const match = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(url);
    const mimeType = match?.[1];
    const data = match?.[2];
    if (!mimeType || !data) throw new Error("Imagem inválida para análise.");
    return { inlineData: { mimeType, data } };
  });
  const ai = new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 1 } } });
  const timeoutMs = opts.compactArrowRead ? 12000 : 25000;
  try {
  const stream = await ai.models.generateContentStream({
    model: "gemini-3.8-flash",
    contents: [{ role: "user", parts: [{ text: opts.prompt }, ...images] }],
    config: {
      ...(opts.system ? { systemInstruction: opts.system } : {}),
      responseMimeType: "application/json",
      responseJsonSchema: toJsonSchema(opts.schema),
      ...(opts.fastArrowRead ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW, includeThoughts: false } } : {}),
      httpOptions: { timeout: timeoutMs },
      abortSignal: AbortSignal.timeout(timeoutMs),
      ...(opts.compactArrowRead ? { maxOutputTokens: 256 } : {}),
    },
  });
  let text = "";
  for await (const chunk of stream) {
    text += chunk.text ?? "";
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
  if (!text) throw new Error("Gemini não retornou uma análise. Confira a disponibilidade da sua conta Google.");
  return text;
  } catch (error) {
    const details = error as { name?: string; status?: number; message?: string };
    if (details.status === 429) {
      throw Object.assign(new Error("O Google atingiu o limite de uso da sua chave Gemini. Aguarde a liberação da cota; o monitor fará uma nova tentativa."), { status: 429 });
    }
    if (details.name === "AbortError" || details.name === "TimeoutError" || /aborted|timed? ?out|timeout/i.test(details.message ?? "")) {
      throw Object.assign(new Error("A leitura Gemini demorou demais. Esta leitura não gerou sinal; o monitor tentará ler a próxima imagem."), { status: 504 });
    }
    throw error;
  }
}

type GenPart = { text?: string; inlineData?: { mimeType: string; data: string } };
type GenRequest = {
  contents: { parts: GenPart[] } | Array<{ parts: GenPart[] }>;
  config?: { systemInstruction?: string; responseSchema?: GeminiSchema; fastArrowRead?: boolean; compactArrowRead?: boolean };
};

/** Preserves the ported call sites while using the owner's Gemini account. */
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
