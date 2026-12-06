// @ts-nocheck -- ported verbatim from the original Express server.ts
import { deflateRawSync } from "node:zlib";
import { Buffer } from "node:buffer";
import { createShimApp } from "./express-shim.server";
import extManifest from "../../extension/manifest.json?raw";
import extBackground from "../../extension/background.js?raw";
import extBridge from "../../extension/orbit-bridge.js?raw";
import extExecutor from "../../extension/pocket-executor.js?raw";
import extPopupHtml from "../../extension/popup.html?raw";
import extPopupJs from "../../extension/popup.js?raw";
import extReadme from "../../extension/README.txt?raw";

const EXTENSION_SOURCES: Record<string, string> = {
  "manifest.json": extManifest,
  "background.js": extBackground,
  "orbit-bridge.js": extBridge,
  "pocket-executor.js": extExecutor,
  "popup.html": extPopupHtml,
  "popup.js": extPopupJs,
  "README.txt": extReadme,
};
import { ThinkingLevel, Type } from "@google/genai";
import { createGatewayGenAI } from "./ai-vision.server";


const EXTENSION_FILES = [
  "manifest.json",
  "background.js",
  "orbit-bridge.js",
  "pocket-executor.js",
  "popup.html",
  "popup.js",
  "README.txt",
] as const;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipArchive(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const checksum = crc32(file.data);
    const compressed = deflateRawSync(file.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(file.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(file.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

function extractImagePayload(dataUrl: unknown): { mimeType: string; data: string } | null {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) return null;

  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  if (!ALLOWED_MIME_TYPES.has(mimeType)) return null;

  const data = match[2].replace(/\s+/g, "");
  if (!data || data.length > 14 * 1024 * 1024) return null;

  return { mimeType, data };
}

function normalizeIndicatorBias(raw: unknown): "COMPRA" | "VENDA" | "NEUTRO" {
  const s = String(raw ?? "").toUpperCase();
  if (s.includes("COMPRA") || s.includes("CALL") || s.includes("ALT")) return "COMPRA";
  if (s.includes("VENDA") || s.includes("PUT") || s.includes("BAIX")) return "VENDA";
  return "NEUTRO";
}

function normalizeTrend20(raw: unknown): "ALTA" | "BAIXA" | "LATERAL" {
  const s = String(raw ?? "").toUpperCase();
  if (
    s.includes("LATERAL") ||
    s.includes("CONSOLID") ||
    s.includes("RANG") ||
    s.includes("NEUTR") ||
    s.includes("SEM TEND")
  ) {
    return "LATERAL";
  }
  if (
    s.includes("ALTA") ||
    s.includes("SUB") ||
    s.includes("UP") ||
    s.includes("BULL") ||
    s.includes("COMPRA")
  ) {
    return "ALTA";
  }
  if (
    s.includes("BAIX") ||
    s.includes("QUED") ||
    s.includes("DOWN") ||
    s.includes("BEAR") ||
    s.includes("VENDA")
  ) {
    return "BAIXA";
  }
  return "LATERAL";
}

function normalizeArrowLocation(
  raw: unknown
): "VELA_ANTERIOR" | "VELA_ATUAL" | "NENHUMA" {
  const s = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (
    s.includes("ANTERIOR") ||
    s.includes("PREV") ||
    s.includes("PASSADA") ||
    s.includes("FECHADA")
  ) {
    return "VELA_ANTERIOR";
  }
  if (s.includes("ATUAL") || s.includes("CORRENTE") || s.includes("CURRENT")) {
    return "VELA_ATUAL";
  }
  return "NENHUMA";
}

function resolveSignalDecision(
  rawSignal: unknown,
  rawSetupIdeal: unknown,
  retRevStatus: "COMPRA" | "VENDA" | "NEUTRO",
  feStatus: "COMPRA" | "VENDA" | "NEUTRO",
  rawChance: unknown,
  operationalMode: "OPERACIONAL_V4_V5" | "SELETIVO" | "SETA_BRANCA_M1"
): {
  sinal: "COMPRA" | "VENDA" | "AGUARDAR";
  setupIdeal: boolean;
  chancePositivo: number;
} {
  const sig = String(rawSignal ?? "").toUpperCase();
  const parsedChance = Number(rawChance);

  if (operationalMode === "SETA_BRANCA_M1") {
    let arrowDirection: "COMPRA" | "VENDA" | "AGUARDAR" = "AGUARDAR";
    if (!sig.includes("AGUARDAR") && !sig.includes("NEUTRO")) {
      if (sig.includes("COMPRA") || sig.includes("CALL")) {
        arrowDirection = "COMPRA";
      } else if (sig.includes("VENDA") || sig.includes("PUT")) {
        arrowDirection = "VENDA";
      } else if (feStatus === "COMPRA") {
        arrowDirection = "COMPRA";
      } else if (feStatus === "VENDA") {
        arrowDirection = "VENDA";
      }
    } else if (feStatus === "COMPRA" && rawSetupIdeal === true) {
      arrowDirection = "COMPRA";
    } else if (feStatus === "VENDA" && rawSetupIdeal === true) {
      arrowDirection = "VENDA";
    }

    if (arrowDirection === "AGUARDAR") {
      return {
        sinal: "AGUARDAR",
        setupIdeal: false,
        chancePositivo: 42,
      };
    }

    return {
      sinal: arrowDirection,
      setupIdeal: true,
      chancePositivo: Number.isFinite(parsedChance)
        ? Math.min(94, Math.max(78, Math.round(parsedChance)))
        : 86,
    };
  }

  const bothAgreeBuy = retRevStatus === "COMPRA" && feStatus === "COMPRA";
  const bothAgreeSell = retRevStatus === "VENDA" && feStatus === "VENDA";
  const isIdealFlag = rawSetupIdeal === true;

  if (isIdealFlag && bothAgreeBuy && !sig.includes("AGUARDAR")) {
    return {
      sinal: "COMPRA",
      setupIdeal: true,
      chancePositivo: Number.isFinite(parsedChance)
        ? Math.min(95, Math.max(72, Math.round(parsedChance)))
        : 80,
    };
  }

  if (isIdealFlag && bothAgreeSell && !sig.includes("AGUARDAR")) {
    return {
      sinal: "VENDA",
      setupIdeal: true,
      chancePositivo: Number.isFinite(parsedChance)
        ? Math.min(95, Math.max(72, Math.round(parsedChance)))
        : 80,
    };
  }

  if (operationalMode === "OPERACIONAL_V4_V5") {
    let decided: "COMPRA" | "VENDA" = "COMPRA";
    if (bothAgreeBuy) {
      decided = "COMPRA";
    } else if (bothAgreeSell) {
      decided = "VENDA";
    } else if (sig.includes("VENDA") || sig.includes("PUT") || sig.includes("BAIX")) {
      decided = "VENDA";
    } else if (sig.includes("COMPRA") || sig.includes("CALL") || sig.includes("ALT")) {
      decided = "COMPRA";
    } else if (feStatus === "VENDA" || retRevStatus === "VENDA") {
      decided = "VENDA";
    } else {
      decided = "COMPRA";
    }

    const calibratedChance = Number.isFinite(parsedChance)
      ? Math.min(76, Math.max(54, Math.round(parsedChance)))
      : 63;

    return {
      sinal: decided,
      setupIdeal: bothAgreeBuy || bothAgreeSell,
      chancePositivo: calibratedChance,
    };
  }

  return {
    sinal: "AGUARDAR",
    setupIdeal: false,
    chancePositivo: Number.isFinite(parsedChance)
      ? Math.min(64, Math.max(30, Math.round(parsedChance)))
      : 45,
  };
}

function formatPreviousContext(previousCandles: unknown): string {
  if (!Array.isArray(previousCandles) || previousCandles.length === 0) {
    return "Nenhum sinal anterior registrado nesta sessão.";
  }

  const recent = previousCandles.slice(0, 6);
  return recent
    .map((c: Record<string, unknown>) => {
      const num = Number(c?.candleNumero) || 0;
      const hora = String(c?.horarioEntrada || "");
      const sinal = String(c?.sinal || "");
      const retRev = String(c?.retRevNivel || "");
      const fe = String(c?.feGatilho || "");
      return `Entrada #${num} (${hora}): ${sinal} | RET e REV=${retRev} | FE=${fe}`;
    })
    .join("\n");
}

function parseValidTimeframe(raw: unknown): { label: string; minutes: number } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toUpperCase();
  const match = trimmed.match(/^M(\d{1,2})$/);
  if (!match) return null;
  const minutes = parseInt(match[1], 10);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60) return null;
  return { label: `M${minutes}`, minutes };
}

async function generateWithAvalonFallback(ai, isAvalonMode, params) {
  return ai.models.generateContent({
    ...params,
    config: { ...params.config, ...(isAvalonMode ? { fastArrowRead: true } : {}) },
  });
}

const AVALON_ARROW_RULES = `ESTRATÉGIA AVALON BROKER (ENTRADA EM TODA SETA BRANCA — SEM FILTRO DE TENDÊNCIA):
- NÃO use o operacional da Pocket Option e NÃO aplique filtro de tendência de 20 velas nem bloqueie mercado lateralizado.
- ENTRE TODA VEZ QUE APARECER UMA SETA BRANCA ("FE COMPRA" ⬆ ou "FE VENDA" ⬇) na zona de gatilho à direita do gráfico:
  1) Seta branca apontando para CIMA ("FE COMPRA" ⬆ abaixo da vela, inclusive texto quebrado em 2 linhas "FE" / "COMPRA") => sinal="COMPRA", feStatus="COMPRA", setupIdeal=true.
  2) Seta branca apontando para BAIXO ("FE VENDA" ⬇ acima da vela, inclusive texto quebrado em 2 linhas "FE" / "VENDA") => sinal="VENDA", feStatus="VENDA", setupIdeal=true.
  3) Ignore pequenos triângulos amarelos isolados quando não houver seta branca grossa preenchida.
- ONDE PROCURAR A SETA E CLASSIFICAR arrowLocation (CRÍTICO PARA ENTRAR NA 2ª VELA E NÃO NA 3ª):
  - Olhe apenas as DUAS velas mais à direita junto à linha vertical pontilhada ("HORA DE COMPRA"):
    * arrowLocation="VELA_ATUAL": a seta branca está diretamente na **vela mais à direita em formação**, colada/tocando a linha vertical pontilhada ("HORA DE COMPRA"). Mesmo que ela tenha acabado de abrir (pequena/fina/1px junto à linha vertical), essa vela da ponta direita é a VELA_ATUAL! Se a seta está NELA, a entrada será na abertura da próxima vela.
    * arrowLocation="VELA_ANTERIOR": a seta branca está na **vela fechada imediatamente anterior** (1 posição à esquerda da vela mais à direita que toca a linha vertical). Quando uma vela nova acabou de abrir junto à linha vertical e a seta está na vela fechada à esquerda dela, classifique OBRIGATORIAMENTE como "VELA_ANTERIOR" para entrar imediatamente na vela atual (2ª vela após a seta), nunca na 3ª!
    * arrowLocation="NENHUMA": não há seta branca nem na vela atual nem na vela imediatamente anterior (setas antigas 2+ velas para trás NÃO geram entrada -> retorne sinal="AGUARDAR", feStatus="NEUTRO").
- Se houver seta nas duas, priorize a mais à direita (VELA_ATUAL, ou VELA_ANTERIOR se a vela atual ainda não tiver seta).`;

const AVALON_QUICK_RULES = `Leia apenas a seta branca FE nas 2 velas mais à direita junto à linha vertical HORA DE COMPRA.
FE COMPRA: seta branca grossa para cima abaixo da vela => COMPRA. FE VENDA: seta branca grossa para baixo acima da vela => VENDA. O texto pode estar em duas linhas.
Vela em formação junto à linha vertical => VELA_ATUAL, mesmo pequena/fina. Vela imediatamente à esquerda => VELA_ANTERIOR. Priorize a seta mais à direita.
Sem seta branca nessas duas velas => AGUARDAR e NENHUMA. Ignore setas antigas e triângulos amarelos. Não filtre tendência nem lateralização.
Retorne apenas o JSON pedido; sem relatório. Ativo e payout somente se legíveis, sem inventar.`;

const STRATEGY_RULES = `ESTRATÉGIA DUAL: INDICADOR "RET e REV" + INDICADOR "FE" + LEITURA DE CANDLES (M1 / M5 / M15).
REGRAS DE DADOS:
- Avalie as 4 velas do timeframe selecionado e utilize outros timeframes APENAS se estiverem visíveis na imagem. Nunca invente dados ausentes.

1. INDICADOR "RET e REV" (Belkhayate Timing / Desvio do Centro de Gravidade MBA=5, Níveis Significativos ±9 e Extremos ±10):
   - Se o subgráfico "RET e REV" estiver visível na imagem: leia se os candles normalizados tocaram/ultrapassaram as linhas inferiores (-9 azul / -10 verde => COMPRA por exaustão/retração) ou superiores (+9 amarelo / +10 vermelho => VENDA por exaustão/retração), ou se estão na zona neutra (-8 a +8 => NEUTRO).
   - Se o subgráfico "RET e REV" NÃO estiver desenhado na tela: avalie o desvio do preço sobre a média central curta (5 velas), rejeições de pavio e exaustão em suporte (COMPRA) ou resistência (VENDA).

2. INDICADOR "FE" (Cruzamento Momentum SMA(1)-SMA(34) vs EMA(6) + Alinhamento Médias 3/6/100-133 + Engolfo/Sniper Outside Bar):
   - Se as setas/médias "FE COMPRA" / "FE VENDA" estiverem visíveis: leia o sinal ativo.
   - Se não estiverem desenhadas: avalie direção das médias rápidas, sequência das últimas 4 velas do timeframe selecionado, força compradora/vendedora e padrões (engolfo, martelo, estrela cadente, rejeição).

3. MODO SELETIVO vs MODO OPERACIONAL (4ª VELA -> ENTRADA NA 5ª VELA COM VENCIMENTO NO TEMPO SELECIONADO):
   - No modo SELETIVO: só libere COMPRA ou VENDA se RET e REV e FE concordarem no ponto ideal; caso contrário responda AGUARDAR.
   - No modo OPERACIONAL (Ciclo do timeframe selecionado · 4ª para 5ª vela): você está avaliando na 4ª vela do timeframe selecionado para registrar uma hipótese técnica de entrada na abertura da 5ª vela com vencimento no mesmo timeframe. Escolha OBRIGATORIAMENTE "COMPRA" ou "VENDA" indicando a direção de maior probabilidade técnica (nunca responda AGUARDAR neste modo) e informe uma probabilidade honesta (55-74% se moderada, 75-92% se confluência ideal RET+FE).`;

export const app = createShimApp();
{
  app.post("/api/quick-signal", async (req, res) => {
    try {

      const {
        imageDataUrl,
        detailImageDataUrl,
        timeframe,
        operationalMode,
        broker,
        candleElapsedSec,
        candleTotalSec,
        currentSlotAlreadyEntered,
        naturalCycleM15,
        referenceCloseAtMs,
      } = req.body ?? {};
      const parsedTf = parseValidTimeframe(timeframe);
      const validTimeframe = parsedTf?.label || null;
      const tfMinutes = parsedTf?.minutes || 1;
      const isAvalon =
        broker === "AVALON" || operationalMode === "SETA_BRANCA_M1";
      const isNaturalM15 = !isAvalon && validTimeframe === "M15" && naturalCycleM15 === true;
      const validOpMode: "OPERACIONAL_V4_V5" | "SELETIVO" | "SETA_BRANCA_M1" =
        isAvalon
          ? "SETA_BRANCA_M1"
          : !isNaturalM15 && operationalMode === "OPERACIONAL_V4_V5"
          ? "OPERACIONAL_V4_V5"
          : "SELETIVO";
      if (!validTimeframe) {
        return res.status(400).json({
          error: "Timeframe inválido. Selecione um tempo entre M1 e M60.",
        });
      }

      const imagePayload = extractImagePayload(imageDataUrl);
      if (!imagePayload) {
        return res.status(400).json({
          error: "Imagem inválida ou formato não suportado.",
        });
      }
      const detailPayload = extractImagePayload(detailImageDataUrl);

      const ai = createGatewayGenAI();

      const elapsedInfo =
        typeof candleElapsedSec === "number" && typeof candleTotalSec === "number"
          ? `\nContexto do relógio sincronizado: a vela atual (${validTimeframe}) iniciou há ${candleElapsedSec}s (duração total ${candleTotalSec}s).${
              candleElapsedSec <= 12
                ? " ATENÇÃO: como a vela atual acabou de abrir e ainda está pequena/fina junto à linha vertical, se a seta branca estiver na vela cheia imediatamente à esquerda dessa pequena vela recém-aberta, ela pertence à VELA_ANTERIOR (e NÃO à VELA_ATUAL)!"
                : ""
            }${
              currentSlotAlreadyEntered
                ? " Já existe uma operação em andamento nesta vela atual: priorize detectar se apareceu uma NOVA seta branca na própria vela atual (VELA_ATUAL) para agendar a próxima vela."
                : ""
            }`
          : "";

      const quickPrompt =
        isNaturalM15
          ? `Ciclo natural M15: observe SOMENTE a vela imediatamente anterior, fechada no marco ${Number.isFinite(referenceCloseAtMs) ? new Date(referenceCloseAtMs).toISOString() : "natural de 15 minutos"}. A vela atual recém-aberta NÃO é referência. Preserve a estratégia seletiva RET e REV + FE. Só retorne COMPRA ou VENDA se o evento ideal estiver na vela anterior, com arrowLocation=VELA_ANTERIOR. Se estiver na vela atual, em velas mais antigas ou não puder identificar a referência, retorne AGUARDAR, setupIdeal=false e arrowLocation=NENHUMA. Não force operação na quinta vela.`
          : validOpMode === "SETA_BRANCA_M1"
          ? `Avalon ${validTimeframe}. ${detailPayload ? "Zoom da borda direita do gráfico." : "Gráfico enviado."}${elapsedInfo}`
          : validOpMode === "OPERACIONAL_V4_V5"
          ? `MODO OPERACIONAL (4ª VELA ${validTimeframe} -> ENTRADA NA 5ª VELA COM VENCIMENTO NO TEMPO SELECIONADO).
Avalie as 4 velas de ${validTimeframe} e o contexto visível (RET e REV + FE + médias) para construir a hipótese técnica de entrada na abertura da 5ª vela com vencimento de ${validTimeframe}.
Escolha obrigatoriamente sinal="COMPRA" ou sinal="VENDA" (NUNCA retorne AGUARDAR neste modo). Marque setupIdeal=true somente se RET e REV e FE concordarem plenamente.`
          : `Avalie este gráfico (${validTimeframe}) pela estratégia seletiva RET e REV + FE.
Não force entrada: se não for um ponto ideal com os dois critérios concordando, retorne sinal="AGUARDAR" e setupIdeal=false.`;

      // For Avalon, the right-edge crop contains the two decision candles.
      // Sending only that smaller image avoids a second full-screen vision read.
      const quickImagePayload =
        validOpMode === "SETA_BRANCA_M1" && detailPayload
          ? detailPayload
          : imagePayload;
      const quickParts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [
        {
          inlineData: {
            mimeType: quickImagePayload.mimeType,
            data: quickImagePayload.data,
          },
        },
      ];
      if (validOpMode !== "SETA_BRANCA_M1" && detailPayload) {
        quickParts.push({
          inlineData: {
            mimeType: detailPayload.mimeType,
            data: detailPayload.data,
          },
        });
      }
      quickParts.push({ text: quickPrompt });

      const response = await generateWithAvalonFallback(
        ai,
        validOpMode === "SETA_BRANCA_M1",
        {
          contents: {
            parts: quickParts,
          },
          config: {
            systemInstruction:
              validOpMode === "SETA_BRANCA_M1" ? AVALON_QUICK_RULES : STRATEGY_RULES,
          ...(validOpMode === "SETA_BRANCA_M1" ? { compactArrowRead: true } : {}),
          responseMimeType: "application/json",
          responseSchema: validOpMode === "SETA_BRANCA_M1" ? {
            type: Type.OBJECT,
            properties: {
              sinal: { type: Type.STRING, enum: ["COMPRA", "VENDA", "AGUARDAR"] },
              arrowLocation: { type: Type.STRING, enum: ["VELA_ATUAL", "VELA_ANTERIOR", "NENHUMA"] },
              chancePositivo: { type: Type.INTEGER, description: "Confiança na identificação da seta, não probabilidade de lucro." },
              ativo: { type: Type.STRING, description: "Ativo visível ou Não identificado." },
              payout: { type: Type.STRING, description: "Payout visível ou Não visível." },
            },
          } : {
            type: Type.OBJECT,
            properties: {
              sinal: {
                type: Type.STRING,
                description: "COMPRA, VENDA ou AGUARDAR (se não houver confluência ideal).",
              },
              setupIdeal: {
                type: Type.BOOLEAN,
                description: "true quando houver seta branca na Avalon (VELA_ANTERIOR ou VELA_ATUAL) ou confluência RET+FE.",
              },
              arrowLocation: {
                type: Type.STRING,
                description: "Localização do evento: VELA_ANTERIOR, VELA_ATUAL ou NENHUMA.",
              },
              tendencia20Velas: {
                type: Type.STRING,
                description: "Informativo opcional (ALTA, BAIXA ou LATERAL).",
              },
              retRevStatus: {
                type: Type.STRING,
                description: "COMPRA, VENDA ou NEUTRO.",
              },
              feStatus: {
                type: Type.STRING,
                description: "COMPRA, VENDA ou NEUTRO conforme seta branca FE mais à direita.",
              },
              chancePositivo: {
                type: Type.INTEGER,
                description: "78 a 94 quando setupIdeal=true; 30 a 55 quando AGUARDAR.",
              },
              ativo: {
                type: Type.STRING,
                description: "Nome do ativo na tela ou Não identificado.",
              },
              precoAtual: {
                type: Type.STRING,
                description: "Cotação atual visível ou Não visível.",
              },
              taxaEntrada: {
                type: Type.STRING,
                description: "Cotação de referência ou Abertura da próxima vela.",
              },
              payout: {
                type: Type.STRING,
                description: "Payout percentual visível ou Não visível.",
              },
              zona: {
                type: Type.STRING,
                description: "Resumo curto da localização da seta branca / nível RET e REV + gatilho FE.",
              },
              motivo: {
                type: Type.STRING,
                description: "Explicação objetiva em 1 frase do porquê entrar ou aguardar.",
              },
            },
            required: [
              "sinal",
              "setupIdeal",
              "arrowLocation",
              "retRevStatus",
              "feStatus",
              "chancePositivo",
              "ativo",
              "precoAtual",
              "taxaEntrada",
              "payout",
              "zona",
              "motivo",
            ],
          },
        },
      });

      const rawText = (response.text ?? "{}").trim();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return res.status(502).json({
          error: "A resposta rápida não retornou um JSON válido.",
        });
      }

      if (validOpMode === "SETA_BRANCA_M1") {
        // No descriptive report on the time-critical path; derive only the
        // redundant indicator fields from the observed arrow, without guessing.
        if (!["COMPRA", "VENDA", "AGUARDAR"].includes(String(parsed.sinal)) ||
            !["VELA_ATUAL", "VELA_ANTERIOR", "NENHUMA"].includes(String(parsed.arrowLocation))) {
          return res.status(502).json({ error: "A leitura da seta não retornou uma direção e posição válidas." });
        }
        if (parsed.arrowLocation === "NENHUMA") parsed.sinal = "AGUARDAR";
        parsed.setupIdeal = parsed.sinal !== "AGUARDAR";
        parsed.feStatus = parsed.sinal === "AGUARDAR" ? "NEUTRO" : parsed.sinal;
      }

      const retRevStatus = normalizeIndicatorBias(parsed.retRevStatus);
      const feStatus = normalizeIndicatorBias(parsed.feStatus);
      const arrowLocation = normalizeArrowLocation(parsed.arrowLocation);
      const resolved = resolveSignalDecision(
        parsed.sinal,
        parsed.setupIdeal,
        retRevStatus,
        feStatus,
        parsed.chancePositivo,
        validOpMode
      );
      if (isNaturalM15 && arrowLocation !== "VELA_ANTERIOR") {
        resolved.sinal = "AGUARDAR";
        resolved.setupIdeal = false;
      }

      const finalArrowLocation =
        isNaturalM15 ? resolved.sinal === "AGUARDAR" ? "NENHUMA" : arrowLocation : validOpMode === "SETA_BRANCA_M1"
          ? resolved.sinal === "AGUARDAR"
            ? "NENHUMA"
            : arrowLocation === "NENHUMA"
            ? "VELA_ANTERIOR"
            : arrowLocation
          : undefined;

      return res.json({
        sinal: resolved.sinal,
        setupIdeal: resolved.setupIdeal,
        arrowLocation: finalArrowLocation,
        retRevStatus: validOpMode === "SETA_BRANCA_M1" ? resolved.sinal === "AGUARDAR" ? "NEUTRO" : resolved.sinal : retRevStatus,
        feStatus,
        chancePositivo: resolved.chancePositivo,
        confianca: `${resolved.chancePositivo}%`,
        ativo: String(parsed.ativo ?? "Não identificado"),
        precoAtual: String(parsed.precoAtual ?? "Não visível"),
        taxaEntrada: String(parsed.taxaEntrada ?? (finalArrowLocation === "VELA_ANTERIOR" ? "Imediata na vela atual" : "Abertura da próxima vela")),
        payout: String(parsed.payout ?? "Não visível"),
        zona: String(parsed.zona ?? (validOpMode === "SETA_BRANCA_M1" ? (resolved.sinal === "AGUARDAR" ? "Sem seta branca recente" : `Seta Branca (${finalArrowLocation === "VELA_ANTERIOR" ? "Vela anterior" : "Vela atual"})`) : "Monitoramento RET e REV + FE")),
        motivo: String(
          parsed.motivo ??
            (validOpMode === "SETA_BRANCA_M1"
              ? resolved.sinal === "AGUARDAR"
                ? "Nenhuma seta branca visível na vela atual ou na vela anterior."
                : finalArrowLocation === "VELA_ANTERIOR"
                ? `Seta branca (${resolved.sinal}) confirmada na vela anterior — entrada imediata na vela atual.`
                : `Seta branca (${resolved.sinal}) confirmada — entrada na próxima vela.`
              : resolved.setupIdeal
              ? "Confluência ideal entre RET e REV e FE."
              : "Sem alinhamento simultâneo entre RET e REV e FE.")
        ),
      });
    } catch (err: unknown) {
      const errorObj = err as { status?: number; message?: string };
      const status = typeof errorObj?.status === "number" ? errorObj.status : 500;
      if (status === 429) res.setHeader("Retry-After", "30");
      const message =
        errorObj?.message || "Falha ao processar leitura rápida com Gemini.";
      return res.status(status >= 400 && status < 600 ? status : 500).json({
        error: message,
      });
    }
  });

  app.post("/api/analyze-chart", async (req, res) => {
    try {

      const {
        imageDataUrl,
        detailImageDataUrl,
        timeframe,
        candleNumero,
        previousCandles,
        lockedSignal,
        operationalMode,
        broker,
        candleElapsedSec,
        candleTotalSec,
        currentSlotAlreadyEntered,
      } = req.body ?? {};
      const parsedTf = parseValidTimeframe(timeframe);
      const validTimeframe = parsedTf?.label || null;
      const tfMinutes = parsedTf?.minutes || 1;
      const isAvalon =
        broker === "AVALON" || operationalMode === "SETA_BRANCA_M1";
      const validOpMode: "OPERACIONAL_V4_V5" | "SELETIVO" | "SETA_BRANCA_M1" =
        isAvalon
          ? "SETA_BRANCA_M1"
          : operationalMode === "OPERACIONAL_V4_V5"
          ? "OPERACIONAL_V4_V5"
          : "SELETIVO";
      if (!validTimeframe) {
        return res.status(400).json({
          error: "Timeframe inválido. Selecione um tempo entre M1 e M60.",
        });
      }

      const imagePayload = extractImagePayload(imageDataUrl);
      if (!imagePayload) {
        return res.status(400).json({
          error: "Imagem inválida ou formato não suportado. Envie um print PNG, JPG ou WEBP.",
        });
      }
      const detailPayload = extractImagePayload(detailImageDataUrl);

      const candleNum =
        typeof candleNumero === "number" && candleNumero > 0
          ? Math.round(candleNumero)
          : 1;
      const historySummary = formatPreviousContext(previousCandles);

      const ai = createGatewayGenAI();

      const lockInstruction =
        lockedSignal === "COMPRA" || lockedSignal === "VENDA" || lockedSignal === "AGUARDAR"
          ? `\nIMPORTANTE: A decisão exibida para esta leitura já foi travada em "${lockedSignal}". Mantenha coerência com "${lockedSignal}" ao detalhar sem inventar dados ausentes.`
          : "";

      const elapsedAnalyzeNote =
        validOpMode === "SETA_BRANCA_M1" &&
        typeof candleElapsedSec === "number" &&
        typeof candleTotalSec === "number"
          ? ` Vela atual (${validTimeframe}) iniciou há ${candleElapsedSec}s de ${candleTotalSec}s.${
              currentSlotAlreadyEntered
                ? " Operação atual já ativa: verifique se há seta nova na vela atual (VELA_ATUAL) para a próxima vela."
                : ""
            }`
          : "";

      const modeInstruction =
        validOpMode === "SETA_BRANCA_M1"
          ? `\nMODO AVALON (${validTimeframe} · ${tfMinutes}m · ENTRADA EM TODA SETA BRANCA): NÃO aplique filtro de 20 velas; toda seta branca ("FE COMPRA" ⬆ ou "FE VENDA" ⬇) na vela imediatamente anterior (VELA_ANTERIOR -> entra na vela atual) ou na vela atual (VELA_ATUAL -> entra na próxima vela) gera entrada em ${tfMinutes} ${tfMinutes === 1 ? "minuto" : "minutos"}.${elapsedAnalyzeNote}`
          : validOpMode === "OPERACIONAL_V4_V5"
          ? `\nMODO OPERACIONAL ATIVO (4ª vela -> 5ª vela · Vencimento ${validTimeframe}): construa a hipótese usando as 4 velas de ${validTimeframe} + RET e REV + FE (+ M5/M15 se visível). Retorne obrigatoriamente COMPRA ou VENDA.`
          : "";

      const baseRules =
        validOpMode === "SETA_BRANCA_M1" ? AVALON_ARROW_RULES : STRATEGY_RULES;

      const systemInstruction = `${baseRules}

Seja direto e conciso: no máximo 1 frase curta (até 20 palavras) por campo.${modeInstruction}${lockInstruction}`;

      const analyzeParts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [
        {
          inlineData: {
            mimeType: imagePayload.mimeType,
            data: imagePayload.data,
          },
        },
      ];
      if (detailPayload) {
        analyzeParts.push({
          inlineData: {
            mimeType: detailPayload.mimeType,
            data: detailPayload.data,
          },
        });
      }
      analyzeParts.push({
        text:
          validOpMode === "SETA_BRANCA_M1"
            ? `Detalhe a leitura #${candleNum} (Avalon ${validTimeframe} · ${tfMinutes}m · Setas Brancas sem filtro de tendência).${elapsedAnalyzeNote}\nLeituras recentes:\n${historySummary}\n\nRetorne JSON estruturado informando arrowLocation (VELA_ANTERIOR / VELA_ATUAL / NENHUMA) e a direção da seta branca.`
            : `Detalhe a leitura #${candleNum} (${validOpMode === "OPERACIONAL_V4_V5" ? `Ciclo ${validTimeframe} 4ª→5ª vela · Vencimento ${validTimeframe}` : validTimeframe}) pelos dois indicadores (RET e REV + FE).\nLeituras recentes:\n${historySummary}\n\nRetorne JSON estruturado sem inventar dados ausentes.`,
      });

      const response = await generateWithAvalonFallback(
        ai,
        validOpMode === "SETA_BRANCA_M1",
        {
          contents: {
            parts: analyzeParts,
          },
          config: {
            systemInstruction,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              sinal: {
                type: Type.STRING,
                description: "COMPRA, VENDA ou AGUARDAR.",
              },
              setupIdeal: {
                type: Type.BOOLEAN,
                description: "true se seta branca presente na Avalon ou RET+FE alinhados.",
              },
              arrowLocation: {
                type: Type.STRING,
                description: "Na Avalon: VELA_ANTERIOR, VELA_ATUAL ou NENHUMA.",
              },
              chancePositivo: {
                type: Type.INTEGER,
                description: "78 a 94 se ideal; 30 a 55 se AGUARDAR.",
              },
              zona: {
                type: Type.STRING,
                description: "Resumo da seta branca (vela anterior/atual) ou nível RET e REV.",
              },
              motivo: {
                type: Type.STRING,
                description: "Resumo objetivo em 1 frase.",
              },
              ativo: {
                type: Type.STRING,
                description: "Ativo visível no gráfico ou Não identificado.",
              },
              precoAtual: {
                type: Type.STRING,
                description: "Cotação atual visível ou Não visível.",
              },
              taxaEntrada: {
                type: Type.STRING,
                description: "Taxa de entrada ou Imediata na vela atual / Abertura próxima vela.",
              },
              payout: {
                type: Type.STRING,
                description: "Payout percentual visível na tela ou Não visível.",
              },
              retRevStatus: {
                type: Type.STRING,
                description: "COMPRA, VENDA ou NEUTRO.",
              },
              retRevNivel: {
                type: Type.STRING,
                description: "Ex: Seta na vela anterior (1 vela atrás) ou Extremo ±9/±10.",
              },
              retRevLeitura: {
                type: Type.STRING,
                description: "Posição da seta na vela (Avalon) ou desvio MBA 5.",
              },
              feStatus: {
                type: Type.STRING,
                description: "COMPRA, VENDA ou NEUTRO.",
              },
              feGatilho: {
                type: Type.STRING,
                description: "Ex: Seta branca FE COMPRA / FE VENDA, ou Sem gatilho.",
              },
              feLeitura: {
                type: Type.STRING,
                description: "Leitura da seta branca na vela anterior/atual ou momentum FE.",
              },
              confluencia: {
                type: Type.STRING,
                description: "Explicação objetiva da entrada pela seta branca ou RET+FE.",
              },
              filtroQualidade: {
                type: Type.STRING,
                description: "Modo Direto Setas Brancas (Avalon) ou Setup limpo.",
              },
              classificacaoFinal: {
                type: Type.STRING,
                description: "Exatamente uma: SINAL IDEAL COMPRA, SINAL IDEAL VENDA ou AGUARDAR.",
              },
            },
            required: [
              "sinal",
              "setupIdeal",
              "arrowLocation",
              "chancePositivo",
              "zona",
              "motivo",
              "ativo",
              "precoAtual",
              "taxaEntrada",
              "payout",
              "retRevStatus",
              "retRevNivel",
              "retRevLeitura",
              "feStatus",
              "feGatilho",
              "feLeitura",
              "confluencia",
              "filtroQualidade",
              "classificacaoFinal",
            ],
          },
        },
      });

      const rawText = (response.text ?? "{}").trim();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return res.status(502).json({
          error: "A resposta do modelo não retornou um JSON válido.",
        });
      }

      const retRevStatus = normalizeIndicatorBias(parsed.retRevStatus);
      const feStatus = normalizeIndicatorBias(parsed.feStatus);
      const arrowLocation = normalizeArrowLocation(parsed.arrowLocation);
      const resolved = resolveSignalDecision(
        parsed.sinal,
        parsed.setupIdeal,
        retRevStatus,
        feStatus,
        parsed.chancePositivo,
        validOpMode
      );

      const finalArrowLocation =
        validOpMode === "SETA_BRANCA_M1"
          ? resolved.sinal === "AGUARDAR"
            ? "NENHUMA"
            : arrowLocation === "NENHUMA"
            ? "VELA_ANTERIOR"
            : arrowLocation
          : undefined;

      const classificacaoFinal =
        resolved.sinal === "COMPRA"
          ? "SINAL IDEAL COMPRA"
          : resolved.sinal === "VENDA"
          ? "SINAL IDEAL VENDA"
          : "AGUARDAR";

      return res.json({
        sinal: resolved.sinal,
        setupIdeal: resolved.setupIdeal,
        arrowLocation: finalArrowLocation,
        chancePositivo: resolved.chancePositivo,
        confianca: `${resolved.chancePositivo}%`,
        zona: String(parsed.zona ?? "Monitoramento gráfico"),
        motivo: String(parsed.motivo ?? parsed.confluencia ?? "Monitorando gatilho."),
        ativo: String(parsed.ativo ?? "Não identificado"),
        precoAtual: String(parsed.precoAtual ?? "Não visível"),
        taxaEntrada: String(parsed.taxaEntrada ?? (finalArrowLocation === "VELA_ANTERIOR" ? "Imediata na vela atual" : "Abertura da próxima vela")),
        payout: String(parsed.payout ?? "Não visível"),
        relatorio: {
          retRevStatus:
            validOpMode === "SETA_BRANCA_M1"
              ? resolved.sinal === "AGUARDAR"
                ? "NEUTRO"
                : resolved.sinal
              : retRevStatus,
          retRevNivel:
            validOpMode === "SETA_BRANCA_M1"
              ? finalArrowLocation === "VELA_ANTERIOR"
                ? "Seta na vela anterior (entrada na vela atual)"
                : finalArrowLocation === "VELA_ATUAL"
                ? "Seta na vela atual (entrada na próxima vela)"
                : "Nenhuma seta branca recente"
              : String(parsed.retRevNivel ?? "Zona Neutra"),
          retRevLeitura: String(parsed.retRevLeitura ?? "Sem extremo ±9/±10 confirmado."),
          feStatus,
          feGatilho: String(parsed.feGatilho ?? "Sem gatilho FE ativo"),
          feLeitura: String(parsed.feLeitura ?? "Aguardando seta branca ou gatilho FE."),
          confluencia: String(parsed.confluencia ?? "Aguardando seta branca."),
          filtroQualidade: String(parsed.filtroQualidade ?? (validOpMode === "SETA_BRANCA_M1" ? "Entrada direta em toda seta branca (sem filtro de tendência)." : "Monitoramento padrão.")),
          classificacaoFinal,
          arrowLocation: finalArrowLocation,
        },
      });
    } catch (err: unknown) {
      const errorObj = err as { status?: number; message?: string };
      const status = typeof errorObj?.status === "number" ? errorObj.status : 500;
      const message =
        errorObj?.message || "Falha ao processar a análise gráfica com a API Gemini.";

      if (status === 403 || status === 401 || message.includes("API_KEY_INVALID")) {
        return res.status(status).json({
          error: "Chave de API inválida ou sem permissão. Verifique Settings > Secrets.",
        });
      }
      if (status === 429 || message.includes("RESOURCE_EXHAUSTED")) {
        return res.status(429).json({
          error: "Limite de requisições atingido no momento. Aguarde alguns segundos e tente novamente.",
        });
      }

      return res.status(status >= 400 && status < 600 ? status : 500).json({
        error: message,
      });
    }
  });

  app.get("/api/server-time", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    return res.json({ serverNowMs: Date.now() });
  });

  app.post("/api/verify-candle-result", async (req, res) => {
    try {

      const {
        imageDataUrl,
        timeframe,
        horarioEntrada,
        horarioVencimento,
        precoReferencia,
        sinal,
        operationalMode,
        broker,
      } = req.body ?? {};
      const parsedTf = parseValidTimeframe(timeframe);
      const validTimeframe = parsedTf?.label || null;
      const tfMinutes = parsedTf?.minutes || 1;
      const validSignal = sinal === "COMPRA" || sinal === "VENDA" ? sinal : null;
      const isCycle5m = operationalMode === "OPERACIONAL_V4_V5";
      const isAvalonTrade = broker === "AVALON" || operationalMode === "SETA_BRANCA_M1";
      if (!validTimeframe || !validSignal) {
        return res.status(400).json({ error: "Parâmetros inválidos." });
      }

      const imagePayload = extractImagePayload(imageDataUrl);
      if (!imagePayload) {
        return res.status(400).json({ error: "Imagem inválida." });
      }

      const ai = createGatewayGenAI();

      const refPriceNum = parseFloat(String(precoReferencia ?? "").replace(/[^\d.-]/g, ""));
      const hasRefPrice = Number.isFinite(refPriceNum) && refPriceNum > 0;

      const promptText = isAvalonTrade
        ? `Olhe o gráfico ${validTimeframe} (${tfMinutes} ${tfMinutes === 1 ? "minuto" : "minutos"}) da Avalon Broker na imagem agora após o fechamento da vela que iniciou às ${String(horarioEntrada || "")} e venceu às ${String(horarioVencimento || "")}.
1) Identifique a COR da última vela fechada imediatamente antes da vela atual na direita do gráfico (VERDE, VERMELHA, DOJI ou INDEFINIDO).
2) Leia a cotação atual visível (precoFinal, somente número se visível, senão "Não visível") e compare com a referência ${String(precoReferencia || "de abertura")}.
3) Informe se a vela fechou em ALTA (verde), BAIXA (vermelha) ou EMPATE (doji).`
        : isCycle5m
        ? `Olhe o gráfico da corretora na imagem agora no vencimento de ${validTimeframe} (${String(horarioVencimento || "")}).
A operação teve entrada às ${String(horarioEntrada || "")} com preço de referência ${String(precoReferencia || "atual no gráfico")}.
1) Leia o PREÇO ATUAL visível na etiqueta do gráfico na direita (precoFinal, somente número se visível, senão "Não visível").
2) Avalie a cor da última vela fechada imediatamente à esquerda (VERDE, VERMELHA, DOJI ou INDEFINIDO).
3) Informe se no horizonte de ${validTimeframe} entre ${String(horarioEntrada || "")} e ${String(horarioVencimento || "")} o preço subiu (ALTA), caiu (BAIXA), empatou (EMPATE) ou está INDEFINIDO.`
        : `Olhe o gráfico de candles ${validTimeframe} da corretora na imagem.
Acabou de encerrar a vela que iniciou em ${String(horarioEntrada || "")} (ou seja, a última vela fechada imediatamente antes da vela atual que acabou de abrir na direita do gráfico).
Identifique a COR dessa última vela fechada (VERDE, VERMELHA, DOJI ou INDEFINIDO) e a cotação atual visível (precoFinal).`;

      const response = await ai.models.generateContent({
        model: "gemini-3.1-flash-lite",
        contents: [
          {
            role: "user",
            parts: [
              { text: promptText },
              {
                inlineData: {
                  mimeType: imagePayload.mimeType,
                  data: imagePayload.data,
                },
              },
            ],
          },
        ],
        config: {
          temperature: 0.1,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              candleColor: {
                type: Type.STRING,
                description: "VERDE, VERMELHA, DOJI ou INDEFINIDO",
              },
              precoFinal: {
                type: Type.STRING,
                description: "Cotação final visível no gráfico ou Não visível.",
              },
              direcaoMovimento: {
                type: Type.STRING,
                description: "ALTA, BAIXA, EMPATE ou INDEFINIDO.",
              },
              motivo: {
                type: Type.STRING,
                description: "Breve explicação objetiva do fechamento no vencimento.",
              },
            },
            required: ["candleColor", "precoFinal", "direcaoMovimento", "motivo"],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? "{}").trim()) as {
        candleColor?: string;
        precoFinal?: string;
        direcaoMovimento?: string;
        motivo?: string;
      };
      const rawColor = String(parsed.candleColor ?? "").toUpperCase();
      const candleColor: "VERDE" | "VERMELHA" | "DOJI" | "INDEFINIDO" =
        rawColor.includes("VERDE") || rawColor.includes("GREEN")
          ? "VERDE"
          : rawColor.includes("VERMELH") || rawColor.includes("RED")
          ? "VERMELHA"
          : rawColor.includes("DOJI")
          ? "DOJI"
          : "INDEFINIDO";

      const precoFinalStr = String(parsed.precoFinal ?? "Não visível");
      const finalPriceNum = parseFloat(precoFinalStr.replace(/[^\d.-]/g, ""));
      const hasFinalPrice = Number.isFinite(finalPriceNum) && finalPriceNum > 0;

      let direcaoMovimento: "ALTA" | "BAIXA" | "EMPATE" | undefined;
      let diferencaPreco: string | undefined;

      if (hasRefPrice && hasFinalPrice) {
        const diff = finalPriceNum - refPriceNum;
        diferencaPreco = `${diff >= 0 ? "+" : ""}${diff.toFixed(6).replace(/\.?0+$/, (m) => (m.startsWith(".") ? "" : m))}`;
        if (Math.abs(diff) < 1e-8) {
          direcaoMovimento = "EMPATE";
        } else if (diff > 0) {
          direcaoMovimento = "ALTA";
        } else {
          direcaoMovimento = "BAIXA";
        }
      } else {
        const rawDir = String(parsed.direcaoMovimento ?? "").toUpperCase();
        if (rawDir.includes("ALTA")) direcaoMovimento = "ALTA";
        else if (rawDir.includes("BAIXA")) direcaoMovimento = "BAIXA";
        else if (rawDir.includes("EMPATE")) direcaoMovimento = "EMPATE";
      }

      let resultado: "WIN" | "LOSS" | "EMPATE" | "PENDENTE" = "PENDENTE";
      if (isCycle5m && direcaoMovimento) {
        if (direcaoMovimento === "EMPATE") {
          resultado = "EMPATE";
        } else if (direcaoMovimento === "ALTA") {
          resultado = validSignal === "COMPRA" ? "WIN" : "LOSS";
        } else if (direcaoMovimento === "BAIXA") {
          resultado = validSignal === "VENDA" ? "WIN" : "LOSS";
        }
      } else {
        if (candleColor === "VERDE") {
          resultado = validSignal === "COMPRA" ? "WIN" : "LOSS";
        } else if (candleColor === "VERMELHA") {
          resultado = validSignal === "VENDA" ? "WIN" : "LOSS";
        } else if (candleColor === "DOJI") {
          resultado = "EMPATE";
        }
      }

      return res.json({
        candleColor,
        precoFinal: precoFinalStr,
        diferencaPreco,
        direcaoMovimento,
        resultado,
        motivo: String(parsed.motivo ?? ""),
      });
    } catch {
      return res.status(500).json({
        candleColor: "INDEFINIDO",
        resultado: "PENDENTE",
        motivo: "Não foi possível verificar o fechamento da vela automaticamente.",
      });
    }
  });

  app.get("/api/extension.zip", (_req, res) => {
    try {
      const archiveEntries: Array<{ name: string; data: Buffer }> = [];

      for (const fileName of EXTENSION_FILES) {
        const content = Buffer.from(EXTENSION_SOURCES[fileName], "utf8");
        archiveEntries.push({
          name: `orbit-trader-extensao/${fileName}`,
          data: content,
        });
      }

      const zipBuffer = buildZipArchive(archiveEntries);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="orbit-trader-extensao.zip"'
      );
      res.setHeader("Cache-Control", "no-store");
      return res.send(zipBuffer);
    } catch {
      return res.status(500).json({
        error: "Não foi possível gerar o pacote ZIP da extensão.",
      });
    }
  });

}
