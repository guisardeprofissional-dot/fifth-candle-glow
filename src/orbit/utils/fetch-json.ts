export class ReadRequestError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs: number = 0) {
    super(message);
    this.name = "ReadRequestError";
  }
}

/** Bound both the request and body read so a stalled analysis cannot lock scans. */
export async function fetchJsonWithTimeout<T>(
  url: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutMessage = "A leitura Gemini demorou demais. Esta leitura não gerou sinal; o monitor tentará ler a próxima imagem.";
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const data = (await response.json().catch(() => {
          throw new Error(response.status === 524 || response.status === 504
            ? timeoutMessage : `Falha na leitura da IA (${response.status}).`);
        })) as T & { error?: string };
        if (!response.ok) {
          const retryAfter = Number(response.headers?.get("Retry-After"));
          throw new ReadRequestError(data.error || "Falha na comunicação com o servidor de análise.", response.status,
            response.status === 429 ? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 30000) : 0);
        }
        return data;
      })(),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}