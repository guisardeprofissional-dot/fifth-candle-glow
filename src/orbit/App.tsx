// @ts-nocheck -- source application ported with Lovable runtime adaptations
import { Button } from "@/components/ui/button";
import { createCycleAnchor, getCycleSnapshot, getTimeframeMinutes, type CycleAnchor } from "./utils/trading-cycle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  ClipboardPaste,
  Download,
  ExternalLink,
  MonitorOff,
  Pause,
  Play,
  Puzzle,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from "lucide-react";
import { CandleTimer } from "./components/CandleTimer";
import { HistoryLedger } from "./components/HistoryLedger";
import { SignalCard } from "./components/SignalCard";
import type {
  AnalyzeChartResponse,
  ArrowLocation,
  AutoCaptureMode,
  BrokerId,
  CurrencyCode,
  MarketClassification,
  OperationalMode,
  PreviousCandleSummary,
  QuickSignalResponse,
  SignalDirection,
  StrategyReport,
  Timeframe,
  TradeResult,
  TradeSignal,
  VerifyCandleResultResponse,
} from "./types/trading";
import { playSignalSound } from "./utils/sound";
import { fetchJsonWithTimeout, ReadRequestError } from "./utils/fetch-json";
import { isAvalonTargetUnexpired } from "./utils/avalon-read";
import { advanceNaturalCycles, getNaturalCycle, markNaturalObservation, recordNaturalRead, parseNaturalRecords, NATURAL_CYCLE_STORAGE_KEY, type NaturalCycleRecord } from "./utils/natural-cycle";
import { NaturalCycleLedger } from "./components/NaturalCycleLedger";

const HISTORY_STORAGE_KEY = "orbit_trade_history_v1";
const BANKROLL_STORAGE_KEY = "orbit_bankroll_v1";
const CLOCK_ADJUST_STORAGE_KEY = "orbit_clock_adjust_s_v1";
const BROKER_STORAGE_KEY = "orbit_broker_v1";
const ENTRY_LEAD_STORAGE_KEY = "orbit_entry_lead_s_v1";
const AVALON_MINUTES_STORAGE_KEY = "orbit_avalon_minutes_v1";

const POCKET_BROKER_URL = "https://pocketoption.com/en/";
const AVALON_BROKER_URL = "https://trade.avalonbroker.com/traderoom";

interface BankrollConfig {
  bankroll: number;
  riskPercent: number;
  currency: CurrencyCode;
}

interface TargetCandleMeta {
  horarioEntrada: string;
  horarioVencimento: string;
  candleKey: string;
  slotIndex: number;
  executeAtMs: number;
  expirationAtMs: number;
  cycleCandleIndex: number;
  m1SecondsRemaining: number;
  secondsUntilEntry: number;
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

let cycleAnchor: CycleAnchor | null = null;

export function startCycleAnchor(
  timeframe: Timeframe,
  totalClockOffsetMs = 0
) {
  cycleAnchor = createCycleAnchor(
    timeframe,
    Date.now() + totalClockOffsetMs
  );
}

export function stopCycleAnchor() {
  cycleAnchor = null;
}

function getCycleState(
  timeframe: Timeframe,
  totalClockOffsetMs = 0,
  entryLeadSeconds = 0
): TargetCandleMeta {
  if (!cycleAnchor || cycleAnchor.timeframe !== timeframe) {
    return {
      horarioEntrada: "--:--:--",
      horarioVencimento: "--:--:--",
      candleKey: `CICLO-${timeframe}-PARADO`,
      slotIndex: -1,
      executeAtMs: 0,
      expirationAtMs: 0,
      cycleCandleIndex: 0,
      m1SecondsRemaining: 0,
      secondsUntilEntry: 0,
    };
  }

  const syncedNowMs = Date.now() + totalClockOffsetMs;
  const snapshot = getCycleSnapshot(cycleAnchor, syncedNowMs);
  const intervalMs = cycleAnchor.intervalMs;
  const targetEntrySyncedMs = snapshot.targetEntrySyncedMs;
  const executeAtMs = targetEntrySyncedMs - totalClockOffsetMs - entryLeadSeconds * 1000;
  const slotIndex = Math.floor(targetEntrySyncedMs / intervalMs);

  return {
    horarioEntrada: formatClock(targetEntrySyncedMs - entryLeadSeconds * 1000),
    horarioVencimento: formatClock(snapshot.expirationSyncedMs),
    candleKey: `CICLO-${timeframe}-${slotIndex}`,
    slotIndex,
    executeAtMs,
    expirationAtMs: snapshot.expirationSyncedMs - totalClockOffsetMs,
    cycleCandleIndex: snapshot.cycleCandleIndex,
    m1SecondsRemaining: snapshot.candleSecondsRemaining,
    secondsUntilEntry: snapshot.secondsUntilEntry,
  };
}

function getAvalonState(
  minutes = 1,
  totalClockOffsetMs = 0,
  entryLeadSeconds = 0
): TargetCandleMeta {
  const safeMinutes = Math.max(1, Math.min(60, Math.round(minutes)));
  const intervalMs = safeMinutes * 60 * 1000;
  const syncedNowMs = Date.now() + totalClockOffsetMs;
  const syncedNow = new Date(syncedNowMs);
  const m1SecondsRemaining = 59 - syncedNow.getSeconds();

  const slotIndex = Math.floor(syncedNowMs / intervalMs) + 1;
  const nextOpenSyncedMs = slotIndex * intervalMs;
  const leadMs = entryLeadSeconds * 1000;
  const execSyncedMs = nextOpenSyncedMs - leadMs;
  const executeAtMs = Math.max(Date.now(), execSyncedMs - totalClockOffsetMs);
  const expirationAtMs = nextOpenSyncedMs - totalClockOffsetMs + intervalMs;
  const secondsUntilEntry = Math.max(
    0,
    Math.floor((nextOpenSyncedMs - syncedNowMs) / 1000)
  );

  return {
    horarioEntrada: formatClock(execSyncedMs),
    horarioVencimento: formatClock(nextOpenSyncedMs + intervalMs),
    candleKey: `AVALON-M${safeMinutes}-${slotIndex}`,
    slotIndex,
    executeAtMs,
    expirationAtMs,
    cycleCandleIndex: (syncedNow.getMinutes() % 5) + 1,
    m1SecondsRemaining,
    secondsUntilEntry,
  };
}

function getTargetMeta(
  broker: BrokerId,
  timeframe: Timeframe,
  autoMode: AutoCaptureMode,
  totalClockOffsetMs = 0,
  entryLeadSeconds = 0,
  avalonMinutes = 1
): TargetCandleMeta {
  if (broker === "AVALON") {
    return getAvalonState(avalonMinutes, totalClockOffsetMs, entryLeadSeconds);
  }
  if (timeframe === "M15") {
    const cycle = getNaturalCycle(Date.now());
    return {
      horarioEntrada: formatClock(cycle.startedAtMs),
      horarioVencimento: formatClock(cycle.nextStartMs),
      candleKey: `NATURAL-M15-${cycle.startedAtMs}`,
      slotIndex: cycle.startedAtMs / 900_000,
      executeAtMs: Date.now(), expirationAtMs: cycle.nextStartMs,
      cycleCandleIndex: 0, m1SecondsRemaining: cycle.observationSecondsRemaining,
      secondsUntilEntry: cycle.secondsUntilNext,
    };
  }
  if (autoMode === "CICLO_5M_V4_V5") {
    return getCycleState(timeframe, totalClockOffsetMs, entryLeadSeconds);
  }

  const tfMatch = String(timeframe).match(/(\d+)/);
  const intervalMin = tfMatch ? Math.max(1, Math.min(60, parseInt(tfMatch[1], 10))) : 5;
  const syncedNowMs = Date.now() + totalClockOffsetMs;
  const syncedNow = new Date(syncedNowMs);
  const next = new Date(syncedNow);
  const currentMin = syncedNow.getMinutes();
  const nextBoundaryMin =
    Math.floor(currentMin / intervalMin) * intervalMin + intervalMin;
  next.setMinutes(nextBoundaryMin, 0, 0);

  const targetSyncedMs = next.getTime();
  const slotIndex = Math.floor(targetSyncedMs / (intervalMin * 60 * 1000));
  const leadMs = entryLeadSeconds * 1000;
  const execSyncedMs = targetSyncedMs - leadMs;
  const executeAtMs = Math.max(Date.now(), execSyncedMs - totalClockOffsetMs);
  const expirationAtMs =
    targetSyncedMs - totalClockOffsetMs + intervalMin * 60 * 1000;
  return {
    horarioEntrada: formatClock(execSyncedMs),
    horarioVencimento: formatClock(targetSyncedMs + intervalMin * 60 * 1000),
    candleKey: `${timeframe}-${slotIndex}`,
    slotIndex,
    executeAtMs,
    expirationAtMs,
    cycleCandleIndex: (currentMin % 5) + 1,
    m1SecondsRemaining: 59 - syncedNow.getSeconds(),
    secondsUntilEntry: Math.max(
      0,
      Math.floor((targetSyncedMs - syncedNowMs) / 1000)
    ),
  };
}

function computePriceDeltaInfo(
  refStr?: string,
  finalStr?: string
): {
  diferencaPreco?: string;
  direcaoMovimento?: "ALTA" | "BAIXA" | "EMPATE";
} {
  const refNum = parseFloat(String(refStr ?? "").replace(/[^\d.-]/g, ""));
  const finalNum = parseFloat(String(finalStr ?? "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(refNum) || !Number.isFinite(finalNum) || refNum <= 0 || finalNum <= 0) {
    return {};
  }
  const diff = finalNum - refNum;
  const diferencaPreco = `${diff >= 0 ? "+" : ""}${diff
    .toFixed(6)
    .replace(/\.?0+$/, (m) => (m.startsWith(".") ? "" : m))}`;
  const direcaoMovimento =
    Math.abs(diff) < 1e-8 ? "EMPATE" : diff > 0 ? "ALTA" : "BAIXA";
  return { diferencaPreco, direcaoMovimento };
}

async function compressDataUrl(rawDataUrl: string): Promise<string> {
  if (rawDataUrl.startsWith("data:image/jpeg") && rawDataUrl.length < 480_000) {
    return rawDataUrl;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxWidth = 1600;
      const scale = img.width > maxWidth ? maxWidth / img.width : 1;
      const targetW = Math.max(1, Math.round(img.width * scale));
      const targetH = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawDataUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, targetW, targetH);
      resolve(canvas.toDataURL("image/jpeg", 0.9));
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

async function createAvalonRightChartCrop(
  rawDataUrl: string
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      // If user already pasted a tight zoomed crop (like vertical snippet), full image is already zoomed
      if (img.width < 480 || img.height < 220) {
        resolve(undefined);
        return;
      }
      const sx = Math.round(img.width * 0.32);
      const sy = Math.round(img.height * 0.08);
      const sw = Math.max(1, Math.round(img.width * 0.62));
      const sh = Math.max(1, Math.round(img.height * 0.88));
      const targetW = Math.min(1200, Math.max(sw, 920));
      const targetH = Math.max(1, Math.round((sh / sw) * targetW));

      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(undefined);
        return;
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
      resolve(canvas.toDataURL("image/jpeg", 0.92));
    };
    img.onerror = () => resolve(undefined);
    img.src = rawDataUrl;
  });
}

function computeEntryValues(
  chancePositivo: number,
  payoutStr: string,
  bankroll: number,
  riskPercent: number
): { valorEntrada: number; retornoEstimado: number } {
  if (bankroll <= 0) {
    return { valorEntrada: 0, retornoEstimado: 0 };
  }

  const confidenceMultiplier = chancePositivo < 65 ? 0.5 : 1;

  const rawStake = bankroll * (riskPercent / 100) * confidenceMultiplier;
  const minAllowed = bankroll < 1 ? bankroll : 1;
  const valorEntrada = Number(
    Math.min(bankroll, Math.max(minAllowed, rawStake)).toFixed(2)
  );

  const payoutNum = parseFloat(payoutStr.replace(/[^\d.]/g, ""));
  const payoutRate =
    !Number.isNaN(payoutNum) && payoutNum > 0 ? payoutNum / 100 : 0.85;
  const retornoEstimado = Number((valorEntrada * payoutRate).toFixed(2));

  return { valorEntrada, retornoEstimado };
}

export default function App() {
  const [broker, setBroker] = useState<BrokerId>(() => {
    try {
      const saved = localStorage.getItem(BROKER_STORAGE_KEY);
      return saved === "AVALON" ? "AVALON" : "POCKET_OPTION";
    } catch {
      return "POCKET_OPTION";
    }
  });
  const [timeframe, setTimeframe] = useState<Timeframe>("M5");
  const [avalonMinutes, setAvalonMinutes] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(AVALON_MINUTES_STORAGE_KEY));
      return Number.isFinite(saved) && saved >= 1 && saved <= 60
        ? Math.round(saved)
        : 1;
    } catch {
      return 1;
    }
  });
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [autoCapture, setAutoCapture] = useState(true);
  const [autoMode, setAutoMode] = useState<AutoCaptureMode>("CICLO_5M_V4_V5");
  const [isRobotRunning, setIsRobotRunning] = useState(false);
  const [triggerSeconds, setTriggerSeconds] = useState(() => {
    const saved = Number(localStorage.getItem("orbit_trigger_seconds"));
    return Number.isFinite(saved) && saved > 0 ? saved : 7;
  });
  useEffect(() => { localStorage.setItem("orbit_trigger_seconds", String(triggerSeconds)); }, [triggerSeconds]);
  const [entryLeadSeconds, setEntryLeadSeconds] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(ENTRY_LEAD_STORAGE_KEY);
      return saved === "1" ? 1 : 0;
    } catch {
      return 0;
    }
  });
  const [nextContinuousIn, setNextContinuousIn] = useState(30);
  const isNaturalM15 = broker === "POCKET_OPTION" && timeframe === "M15";
  const [naturalRecords, setNaturalRecords] = useState<NaturalCycleRecord[]>([]);
  const naturalRecordsRef = useRef<NaturalCycleRecord[]>([]);
  const nextNaturalReadAtRef = useRef(0);
  const saveNaturalRecords = useCallback((records: NaturalCycleRecord[]) => {
    // Fail closed: an unsaved event must not be sent to the broker.
    localStorage.setItem(NATURAL_CYCLE_STORAGE_KEY, JSON.stringify(records));
    naturalRecordsRef.current = records;
    setNaturalRecords(records);
  }, []);
  const loadNaturalRecords = useCallback(() => parseNaturalRecords(localStorage.getItem(NATURAL_CYCLE_STORAGE_KEY)), []);
  useEffect(() => {
    try {
      const records = loadNaturalRecords();
      naturalRecordsRef.current = records;
      setNaturalRecords(records);
    } catch { setErrorMsg("Não foi possível recuperar os registros M15 neste navegador."); }
  }, [loadNaturalRecords]);
  const operationalMode: OperationalMode =
    broker === "AVALON"
      ? "SETA_BRANCA_M1"
      : !isNaturalM15 && autoMode === "CICLO_5M_V4_V5"
      ? "OPERACIONAL_V4_V5"
      : "SELETIVO";

  const [bankrollCfg, setBankrollCfg] = useState<BankrollConfig>(() => {
    try {
      const saved = localStorage.getItem(BANKROLL_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<BankrollConfig>;
        return {
          bankroll:
            typeof parsed.bankroll === "number" && parsed.bankroll > 0
              ? parsed.bankroll
              : 100,
          riskPercent:
            typeof parsed.riskPercent === "number" && parsed.riskPercent > 0
              ? parsed.riskPercent
              : 2,
          currency: parsed.currency === "BRL" ? "BRL" : "USD",
        };
      }
    } catch {
      // Ignore storage read errors
    }
    return { bankroll: 100, riskPercent: 2, currency: "USD" };
  });

  const [timeLeftStr, setTimeLeftStr] = useState("00:00");
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const [cycleCandleIndex, setCycleCandleIndex] = useState(0);
  const [m1SecondsRemaining, setM1SecondsRemaining] = useState(59);
  const [targetHorarioEntrada, setTargetHorarioEntrada] = useState(
    () =>
      getTargetMeta(
        broker,
        "M5",
        "CICLO_5M_V4_V5",
        0,
        entryLeadSeconds,
        avalonMinutes
      ).horarioEntrada
  );
  const [targetHorarioVencimento, setTargetHorarioVencimento] = useState(
    () =>
      getTargetMeta(
        broker,
        "M5",
        "CICLO_5M_V4_V5",
        0,
        entryLeadSeconds,
        avalonMinutes
      ).horarioVencimento
  );
  const [currentCandleKey, setCurrentCandleKey] = useState<string>(
    () =>
      getTargetMeta(
        broker,
        "M5",
        "CICLO_5M_V4_V5",
        0,
        entryLeadSeconds,
        avalonMinutes
      ).candleKey
  );

  const [isStreamConnected, setIsStreamConnected] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [previewLoadError, setPreviewLoadError] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [showOpenTabAction, setShowOpenTabAction] = useState(false);
  const [displayCaptureBlockedRuntime, setDisplayCaptureBlockedRuntime] =
    useState(false);
  const [currentSignal, setCurrentSignal] = useState<TradeSignal | null>(null);
  const [confirmedCandleKeys, setConfirmedCandleKeys] = useState<
    Record<string, boolean>
  >({});

  const isInsideIframe =
    typeof window !== "undefined" && window.self !== window.top;

  const canDisplayCapture = useMemo(() => {
    if (typeof document === "undefined") return true;
    const docWithPolicy = document as Document & {
      permissionsPolicy?: { allowsFeature: (f: string) => boolean };
      featurePolicy?: { allowsFeature: (f: string) => boolean };
    };
    const policy =
      docWithPolicy.permissionsPolicy || docWithPolicy.featurePolicy;
    if (policy && typeof policy.allowsFeature === "function") {
      try {
        return policy.allowsFeature("display-capture");
      } catch {
        return !isInsideIframe;
      }
    }
    return !isInsideIframe;
  }, [isInsideIframe]);

  const displayCaptureBlocked =
    !canDisplayCapture || displayCaptureBlockedRuntime;

  const [history, setHistory] = useState<TradeSignal[]>(() => {
    try {
      const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved) as Array<
        TradeSignal & { sinal: string }
      >;
      return parsed.filter(
        (item) => item.sinal === "COMPRA" || item.sinal === "VENDA"
      );
    } catch {
      return [];
    }
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastAutoCandleSlotRef = useRef<number>(-1);
  const lastAnalysisSlotRef = useRef<number>(-1);
  const isRobotRunningRef = useRef(isRobotRunning);
  isRobotRunningRef.current = isRobotRunning;
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const lastForcedDirectionRef = useRef<"COMPRA" | "VENDA">("COMPRA");
  const brokerRef = useRef(broker);
  brokerRef.current = broker;
  const analysisGenerationRef = useRef(0);
  const analysisInFlightRef = useRef(false);
  const lastContinuousScanAtRef = useRef<number>(0);
  const enteredAvalonSlotsRef = useRef<Set<number>>(new Set());
  const lastAvalonMidScanAtRef = useRef<number>(0);
  const nextAvalonReadAtRef = useRef<number>(0);
  const lastAvalonOpenScanSlotRef = useRef<number>(-1);
  const historyRef = useRef<TradeSignal[]>(history);
  historyRef.current = history;
  const currentSignalRef = useRef<TradeSignal | null>(currentSignal);
  currentSignalRef.current = currentSignal;
  const verifiedResultKeysRef = useRef<Set<string>>(new Set());

  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const [clockAdjustSeconds, setClockAdjustSeconds] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(CLOCK_ADJUST_STORAGE_KEY);
      const parsed = saved ? Number(saved) : 0;
      return Number.isFinite(parsed)
        ? Math.max(-20, Math.min(20, Math.round(parsed)))
        : 0;
    } catch {
      return 0;
    }
  });
  const totalClockOffsetMs = serverClockOffsetMs + clockAdjustSeconds * 1000;
  const totalClockOffsetRef = useRef(totalClockOffsetMs);
  totalClockOffsetRef.current = totalClockOffsetMs;
  const serverClockOffsetRef = useRef(serverClockOffsetMs);
  serverClockOffsetRef.current = serverClockOffsetMs;

  const [extensionConnected, setExtensionConnected] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState("");
  const [extensionStatusText, setExtensionStatusText] = useState("");
  const pendingExtensionSignalRef = useRef<{
    signal: TradeSignal;
    executeAtMs: number;
    expirationAtMs: number;
    confirmedByUser: boolean;
    backupDispatched: boolean;
  } | null>(null);
  const executedExtensionKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // Ignore storage quota issues
    }
  }, [history]);

  useEffect(() => {
    try {
      localStorage.setItem(BANKROLL_STORAGE_KEY, JSON.stringify(bankrollCfg));
    } catch {
      // Ignore storage quota issues
    }
  }, [bankrollCfg]);

  useEffect(() => {
    try {
      localStorage.setItem(
        CLOCK_ADJUST_STORAGE_KEY,
        String(clockAdjustSeconds)
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [clockAdjustSeconds]);

  useEffect(() => {
    try {
      localStorage.setItem(BROKER_STORAGE_KEY, broker);
    } catch {
      // Ignore storage quota issues
    }
  }, [broker]);

  useEffect(() => {
    try {
      localStorage.setItem(ENTRY_LEAD_STORAGE_KEY, String(entryLeadSeconds));
    } catch {
      // Ignore storage quota issues
    }
  }, [entryLeadSeconds]);

  useEffect(() => {
    try {
      localStorage.setItem(AVALON_MINUTES_STORAGE_KEY, String(avalonMinutes));
    } catch {
      // Ignore storage quota issues
    }
  }, [avalonMinutes]);

  // Sync with Cloud Run NTP server time to neutralize Windows/local PC clock drift
  useEffect(() => {
    let cancelled = false;
    const syncClock = async () => {
      try {
        const t0 = Date.now();
        const res = await fetch("/api/server-time", { cache: "no-store" });
        const t1 = Date.now();
        if (!res.ok) return;
        const data = (await res.json()) as { serverNowMs?: number };
        if (!cancelled && typeof data.serverNowMs === "number") {
          const clientMidMs = (t0 + t1) / 2;
          setServerClockOffsetMs(Math.round(data.serverNowMs - clientMidMs));
        }
      } catch {
        // Ignore network errors
      }
    };
    syncClock();
    const id = window.setInterval(syncClock, 60000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const ensureSignalInHistory = useCallback((sig: TradeSignal) => {
    if (sig.sinal !== "COMPRA" && sig.sinal !== "VENDA") return;
    setHistory((prev) => {
      const existing = prev.find((item) => item.candleKey === sig.candleKey);
      if (existing) {
        return prev.map((item) =>
          item.candleKey === sig.candleKey
            ? {
                ...sig,
                resultado: item.resultado,
                precoEfetivoEntrada:
                  item.precoEfetivoEntrada || sig.precoEfetivoEntrada,
                atrasoExecucaoMs:
                  item.atrasoExecucaoMs ?? sig.atrasoExecucaoMs,
              }
            : item
        );
      }
      return [sig, ...prev];
    });
  }, []);

  const applyAutoTradeResult = useCallback(
    (
      candleKey: string,
      resultado: TradeResult,
      closedCandleColor?: "VERDE" | "VERMELHA" | "DOJI",
      validationExtra?: {
        precoFinal?: string;
        diferencaPreco?: string;
        direcaoMovimento?: "ALTA" | "BAIXA" | "EMPATE";
      }
    ) => {
      if (resultado !== "WIN" && resultado !== "LOSS" && resultado !== "EMPATE") {
        return;
      }
      verifiedResultKeysRef.current.add(candleKey);

      const enrichItem = (item: TradeSignal): TradeSignal => {
        const refPrice =
          item.precoEfetivoEntrada || item.precoReferencia || item.precoAtual;
        const precoFinal = validationExtra?.precoFinal || item.precoFinal;
        const computedDelta =
          precoFinal && !validationExtra?.diferencaPreco
            ? computePriceDeltaInfo(refPrice, precoFinal)
            : {};

        return {
          ...item,
          resultado,
          ...(closedCandleColor ? { closedCandleColor } : {}),
          ...(precoFinal ? { precoFinal } : {}),
          ...(validationExtra?.diferencaPreco || computedDelta.diferencaPreco
            ? {
                diferencaPreco:
                  validationExtra?.diferencaPreco || computedDelta.diferencaPreco,
              }
            : {}),
          ...(validationExtra?.direcaoMovimento || computedDelta.direcaoMovimento
            ? {
                direcaoMovimento:
                  validationExtra?.direcaoMovimento ||
                  computedDelta.direcaoMovimento,
              }
            : {}),
        };
      };

      setHistory((prev) =>
        prev.map((item) =>
          item.candleKey === candleKey && item.resultado === "PENDENTE"
            ? enrichItem(item)
            : item
        )
      );
      setCurrentSignal((prev) =>
        prev && prev.candleKey === candleKey && prev.resultado === "PENDENTE"
          ? enrichItem(prev)
          : prev
      );
    },
    []
  );

  useEffect(() => {
    const getTargetOrigin = () =>
      window.location.origin && window.location.origin !== "null"
        ? window.location.origin
        : "*";

    const pingExtension = () => {
      window.postMessage(
        { source: "ORBIT_TRADER_APP", type: "PING_EXTENSION" },
        getTargetOrigin()
      );
    };

    const handleExtensionMessage = (event: MessageEvent) => {
      if (event.source !== window) {
        return;
      }
      const myOrigin = window.location.origin;
      if (
        myOrigin &&
        myOrigin !== "null" &&
        event.origin !== "null" &&
        event.origin !== myOrigin
      ) {
        return;
      }
      const data = event.data as {
        source?: string;
        type?: string;
        version?: string;
        payload?: {
          lastStatusText?: string;
          statusText?: string;
          candleKey?: string;
          atrasoExecucaoMs?: number;
          precoEfetivoEntrada?: string;
          precoFinal?: string;
          resultado?: TradeResult;
          candleColor?: "VERDE" | "VERMELHA" | "DOJI";
        };
      };
      if (!data || data.source !== "ORBIT_TRADER_EXTENSION") return;

      if (data.version) {
        setExtensionVersion(data.version);
      }

      if (data.type === "EXTENSION_READY" || data.type === "EXTENSION_STATE") {
        setExtensionConnected(true);
        if (data.payload?.lastStatusText) {
          setExtensionStatusText(data.payload.lastStatusText);
        }
      } else if (data.type === "EXTENSION_DISCONNECTED") {
        setExtensionConnected(false);
        setExtensionStatusText(
          data.payload?.statusText ||
            "Extensão recarregada — dê F5 nesta aba do Orbit Trader para reconectar."
        );
      } else if (data.type === "EXTENSION_STATUS" && data.payload?.statusText) {
        setExtensionConnected(true);
        setExtensionStatusText(data.payload.statusText);
      } else if (
        data.type === "EXTENSION_TRADE_EXECUTED" &&
        data.payload?.candleKey
      ) {
        executedExtensionKeysRef.current.add(data.payload.candleKey);
        if (
          pendingExtensionSignalRef.current?.signal.candleKey ===
          data.payload.candleKey
        ) {
          pendingExtensionSignalRef.current = null;
        }
        const execDelay = data.payload.atrasoExecucaoMs;
        const execPrice = data.payload.precoEfetivoEntrada;
        const targetKey = data.payload.candleKey;

        const patchExecutionMeta = (item: TradeSignal): TradeSignal => {
          const notes: string[] = item.ocorrenciaSincronizacao
            ? [item.ocorrenciaSincronizacao]
            : [];
          if (typeof execDelay === "number" && execDelay > 400) {
            notes.push(`Atraso clique: ${execDelay}ms`);
          }
          if (
            execPrice &&
            item.precoReferencia &&
            item.precoReferencia !== "Não visível" &&
            execPrice !== item.precoReferencia
          ) {
            notes.push(
              `Preço dif. ref (${item.precoReferencia} → ${execPrice})`
            );
          }
          return {
            ...item,
            ...(typeof execDelay === "number" ? { atrasoExecucaoMs: execDelay } : {}),
            ...(execPrice ? { precoEfetivoEntrada: execPrice } : {}),
            ...(notes.length > 0
              ? { ocorrenciaSincronizacao: notes.join(" · ") }
              : {}),
          };
        };

        setCurrentSignal((prev) =>
          prev && prev.candleKey === targetKey ? patchExecutionMeta(prev) : prev
        );
        setHistory((prev) => {
          const exists = prev.some((i) => i.candleKey === targetKey);
          if (exists) {
            return prev.map((i) =>
              i.candleKey === targetKey ? patchExecutionMeta(i) : i
            );
          }
          const cur = currentSignalRef.current;
          if (cur && cur.candleKey === targetKey) {
            return [patchExecutionMeta(cur), ...prev];
          }
          return prev;
        });
      } else if (
        data.type === "EXTENSION_TRADE_RESULT" &&
        data.payload?.candleKey &&
        data.payload?.resultado
      ) {
        applyAutoTradeResult(
          data.payload.candleKey,
          data.payload.resultado,
          data.payload.candleColor,
          { precoFinal: data.payload.precoFinal }
        );
      }
    };

    window.addEventListener("message", handleExtensionMessage);
    window.addEventListener("focus", pingExtension);
    pingExtension();
    const retryId = window.setInterval(() => {
      if (!extensionConnected) {
        pingExtension();
      }
    }, 1000);

    return () => {
      window.removeEventListener("message", handleExtensionMessage);
      window.removeEventListener("focus", pingExtension);
      window.clearInterval(retryId);
    };
  }, [extensionConnected, applyAutoTradeResult]);

  const isExtensionOutdated =
    extensionConnected && extensionVersion !== "1.5.7";

  const getSafePostTarget = () =>
    window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : "*";

  const startAvalonCalibration = useCallback(() => {
    if (!extensionConnected) {
      setExtensionStatusText(
        "Extensão ainda não detectada. Baixe a v1.5.7, recarregue em chrome://extensions e dê F5 aqui."
      );
    } else {
      setExtensionStatusText(
        "Abrindo calibração na aba da Avalon: clique 1x no botão COMPRAR (Acima) e 1x no VENDER (Abaixo)."
      );
    }
    window.postMessage(
      { source: "ORBIT_TRADER_APP", type: "START_AVALON_CALIBRATION" },
      getSafePostTarget()
    );
  }, [extensionConnected]);

  const testExtensionClick = useCallback(
    (direction: "COMPRA" | "VENDA" = "COMPRA") => {
      const brokerLabel = broker === "AVALON" ? "Avalon Broker" : "Pocket Option";
      if (!extensionConnected) {
        setExtensionStatusText(
          isInsideIframe
            ? "Extensão v1.5.7 não detectada neste quadro embutido. Atualize para v1.5.7 em chrome://extensions, dê F5 ou abra o Orbit Trader em Nova Aba."
            : "Extensão v1.5.7 não detectada nesta aba. Baixe a v1.5.7, recarregue em chrome://extensions e dê F5 aqui."
        );
      } else {
        setExtensionStatusText(
          `Enviando teste ${direction} imediato para a ${brokerLabel}...`
        );
      }
      window.postMessage(
        {
          source: "ORBIT_TRADER_APP",
          type: "TEST_EXTENSION_CLICK",
          direction,
          broker,
        },
        getSafePostTarget()
      );
    },
    [extensionConnected, broker, isInsideIframe]
  );

  const downloadExtension = useCallback(async () => {
    try {
      const response = await fetch("/api/extension.zip");
      if (!response.ok) throw new Error("Não foi possível baixar a extensão.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "orbit-trader-extensao-v1.5.7.zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setExtensionStatusText("Falha no download da extensão. Tente novamente.");
    }
  }, []);

  const broadcastSignalToExtension = useCallback(
    (
      signal: TradeSignal,
      executeAtMs: number,
      expirationAtMs: number,
      confirmedByUser = false
    ) => {
      if (signal.sinal !== "COMPRA" && signal.sinal !== "VENDA") return;
      if (!signal.isSimulation) {
        if (!isRobotRunningRef.current || (signal.broker || broker) !== brokerRef.current) return;
        if ((signal.broker || broker) === "POCKET_OPTION" && signal.timeframe !== timeframeRef.current) return;
        if (!signal.executeNow && executeAtMs < Date.now() - 250) return;
      }
      pendingExtensionSignalRef.current = {
        signal,
        executeAtMs,
        expirationAtMs,
        confirmedByUser,
        backupDispatched: false,
      };
      if (!extensionConnected) {
        setExtensionStatusText(
          `Sinal ${signal.sinal} gerado (${signal.horarioEntrada}), mas a extensão v1.5.7 não está conectada nesta aba — recarregue em chrome://extensions e dê F5.`
        );
      } else {
        const brokerLabel =
          (signal.broker || broker) === "AVALON"
            ? "Avalon Broker"
            : "Pocket Option";
        setExtensionStatusText(
          `Enviando ${signal.sinal} (${signal.horarioEntrada}) para extensão (${brokerLabel})...`
        );
      }
      window.postMessage(
        {
          source: "ORBIT_TRADER_APP",
          type: "ORBIT_IDEAL_SIGNAL_V2",
          payload: {
            candleKey: signal.candleKey,
            broker: signal.broker || broker,
            sinal: signal.sinal,
            horarioEntrada: signal.horarioEntrada,
            timeframe: signal.timeframe,
            valorEntrada: signal.valorEntrada,
            ativo: signal.ativo,
            payout: signal.payout,
            isSimulation: Boolean(signal.isSimulation),
            confirmedByUser,
            executeAtMs,
            expirationAtMs,
            executeNow: Boolean(signal.executeNow),
          },
        },
        getSafePostTarget()
      );
    },
    [broker, extensionConnected]
  );

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const analyzeBase64Image = useCallback(
    async (base64DataUrl: string, options?: { isAutoTrigger?: boolean }) => {
      // M15 reads are allowed only inside the wall-clock observation window.
      const naturalCapture = isNaturalM15 ? getNaturalCycle(Date.now()) : null;
      if (naturalCapture) {
        if (!isRobotRunningRef.current || !naturalCapture.observing) return;
        try {
          const records = markNaturalObservation(loadNaturalRecords(), Date.now());
          if (records.find(record => record.startedAtMs === naturalCapture.startedAtMs)?.result !== "OBSERVANDO") return;
          saveNaturalRecords(records);
        } catch { setErrorMsg("Não foi possível salvar o ciclo M15. Nenhuma entrada enviada."); return; }
      }
      // Lock the target upcoming candle at capture time before async network roundtrips
      if (analysisInFlightRef.current) return;
      analysisInFlightRef.current = true;
      const generation = analysisGenerationRef.current;
      const captureStartedAtMs = Date.now();
      const targetMeta = getTargetMeta(
        broker,
        timeframe,
        autoMode,
        totalClockOffsetRef.current,
        entryLeadSeconds,
        avalonMinutes
      );
      const effectiveTimeframe: Timeframe =
        broker === "AVALON"
          ? `M${avalonMinutes}`
          : timeframe;
      const signalId = captureStartedAtMs;
      const nextCandleNumber =
        historyRef.current.reduce(
          (max, item) => Math.max(max, item.candleNumero || 0),
          0
        ) + 1;

      const previousCandles: PreviousCandleSummary[] = historyRef.current
        .slice(0, 6)
        .map((item) => ({
          candleNumero: item.candleNumero || 0,
          horarioEntrada: item.horarioEntrada || item.hora,
          sinal: item.sinal,
          classificacaoFinal:
            item.relatorio?.classificacaoFinal || "AGUARDAR",
          retRevNivel: item.relatorio?.retRevNivel || "",
          feGatilho: item.relatorio?.feGatilho || "",
        }));

      const buildSyncNotes = (procDelayMs: number): string | undefined => {
        const notes: string[] = [];
        if (procDelayMs > 2500) {
          notes.push(`Atraso proc.: ${procDelayMs}ms`);
        }
        if (Math.abs(serverClockOffsetRef.current) >= 1000) {
          const secDrift = Math.round(serverClockOffsetRef.current / 1000);
          notes.push(`Ajuste NTP relógio PC (${secDrift > 0 ? "+" : ""}${secDrift}s)`);
        }
        return notes.length > 0 ? notes.join(" · ") : undefined;
      };

      setIsAnalyzing(true);
      setErrorMsg("");
      setPreviewImage(base64DataUrl);
      setPreviewLoadError(false);

      let emittedQuickSignal: TradeSignal | null = null;

      try {
        const [optimizedImage, detailImageDataUrl] = await Promise.all([
          compressDataUrl(base64DataUrl),
          broker === "AVALON"
            ? createAvalonRightChartCrop(base64DataUrl)
            : Promise.resolve(undefined),
        ]);

        // Compute Avalon candle slot + elapsed timing before Stage 1 & Stage 2
        const safeAvalonMins = Math.max(
          1,
          Math.min(60, Math.round(avalonMinutes))
        );
        const avalonIntervalMs = safeAvalonMins * 60 * 1000;
        const syncedNowMs = Date.now() + totalClockOffsetRef.current;
        const currentAvalonSlot = targetMeta.slotIndex - 1;
        const currentAvalonOpenSyncedMs = currentAvalonSlot * avalonIntervalMs;
        const currentAvalonCloseSyncedMs =
          targetMeta.slotIndex * avalonIntervalMs;
        const currentAvalonCloseRealMs = Math.max(
          Date.now() + 2000,
          currentAvalonCloseSyncedMs - totalClockOffsetRef.current
        );
        const candleElapsedSec = Math.max(
          0,
          Math.floor((syncedNowMs - currentAvalonOpenSyncedMs) / 1000)
        );
        const candleTotalSec = safeAvalonMins * 60;
        const currentSlotAlreadyEntered =
          enteredAvalonSlotsRef.current.has(currentAvalonSlot);

        // Stage 1: Fast evaluation (~1-3s)
        try {
          const quick = await fetchJsonWithTimeout<QuickSignalResponse>(
            "/api/quick-signal",
            {
              imageDataUrl: optimizedImage,
              ...(detailImageDataUrl ? { detailImageDataUrl } : {}),
              timeframe: effectiveTimeframe,
              operationalMode,
              broker,
              ...(naturalCapture ? { naturalCycleM15: true, referenceCloseAtMs: naturalCapture.startedAtMs } : {}),
              ...(broker === "AVALON"
                ? {
                    candleElapsedSec,
                    candleTotalSec,
                    currentSlotAlreadyEntered,
                  }
                : {}),
            },
            15000
          );

          if (generation !== analysisGenerationRef.current) return;
          if (naturalCapture) {
            const outcome = recordNaturalRead(loadNaturalRecords(), captureStartedAtMs, Date.now(), quick.sinal, quick.arrowLocation ?? "NENHUMA");
            saveNaturalRecords(outcome.records);
            // Includes no event, current-candle events, duplicates, and late responses.
            if (!outcome.accepted) return;
          }
          if (quick.sinal === "COMPRA" || quick.sinal === "VENDA") lastForcedDirectionRef.current = quick.sinal;
          const atrasoProcessamentoMs = Date.now() - captureStartedAtMs;
          const rawArrowLocation: ArrowLocation =
            quick.arrowLocation === "VELA_ANTERIOR" ||
            quick.arrowLocation === "VELA_ATUAL" ||
            quick.arrowLocation === "NENHUMA"
              ? quick.arrowLocation
              : "NENHUMA";

          const rawSinal: SignalDirection =
            quick.sinal === "COMPRA" || quick.sinal === "VENDA"
              ? quick.sinal
              : "AGUARDAR";

          // Early-candle guard: if candle just opened (<= 8s) and we haven't entered it yet,
          // treat any detected turn arrow as VELA_ANTERIOR so it enters on the 2nd candle (never the 3rd).
          const effectiveArrowLocation: ArrowLocation =
            broker === "AVALON" &&
            !currentSlotAlreadyEntered &&
            options?.isAutoTrigger &&
            rawArrowLocation === "VELA_ATUAL" &&
            candleElapsedSec <= 8
              ? "VELA_ANTERIOR"
              : rawArrowLocation;

          const isImmediateAvalon =
            broker === "AVALON" &&
            (rawSinal === "COMPRA" || rawSinal === "VENDA") &&
            effectiveArrowLocation === "VELA_ANTERIOR";
          const targetAvalonSlot = isImmediateAvalon
            ? currentAvalonSlot
            : targetMeta.slotIndex;
          if (broker === "AVALON" && rawSinal !== "AGUARDAR" &&
              !isAvalonTargetUnexpired(targetAvalonSlot, avalonIntervalMs, Date.now() + totalClockOffsetRef.current)) {
            throw new Error("A leitura chegou após o fechamento da vela de entrada. Sinal descartado; aguardando uma nova imagem.");
          }
          const isDuplicateAvalonAuto = Boolean(
            broker === "AVALON" &&
              (rawSinal === "COMPRA" || rawSinal === "VENDA") &&
              options?.isAutoTrigger &&
              enteredAvalonSlotsRef.current.has(targetAvalonSlot)
          );

          const sinal: SignalDirection = isDuplicateAvalonAuto
            ? "AGUARDAR"
            : rawSinal;
          const isActionable = sinal === "COMPRA" || sinal === "VENDA";

          if (broker === "AVALON" && isActionable) {
            enteredAvalonSlotsRef.current.add(targetAvalonSlot);
            if (enteredAvalonSlotsRef.current.size > 30) {
              for (const slot of Array.from(enteredAvalonSlotsRef.current)) {
                if (slot < currentAvalonSlot - 20) {
                  enteredAvalonSlotsRef.current.delete(slot);
                }
              }
            }
          }

          const resolvedCandleKey = isImmediateAvalon
            ? `AVALON-M${safeAvalonMins}-${currentAvalonSlot}`
            : targetMeta.candleKey;
          const resolvedExecuteAtMs = isImmediateAvalon
            ? Date.now()
            : targetMeta.executeAtMs;
          const resolvedExpirationAtMs = isImmediateAvalon
            ? currentAvalonCloseRealMs
            : targetMeta.expirationAtMs;
          const resolvedHorarioEntrada = isImmediateAvalon
            ? `${formatClock(syncedNowMs)} (atual)`
            : targetMeta.horarioEntrada;
          const resolvedHorarioVencimento = isImmediateAvalon
            ? formatClock(currentAvalonCloseSyncedMs)
            : targetMeta.horarioVencimento;
          const resolvedExecuteNow = isImmediateAvalon && isActionable;

          const chancePositivo =
            typeof quick.chancePositivo === "number" &&
            quick.chancePositivo > 0
              ? quick.chancePositivo
              : isActionable
              ? 76
              : 45;
          const confianca = quick.confianca || `${chancePositivo}%`;
          const payout = quick.payout || "Não visível";
          const precoReferencia =
            quick.precoAtual && quick.precoAtual !== "Não visível"
              ? quick.precoAtual
              : undefined;
          const { valorEntrada, retornoEstimado } = computeEntryValues(
            chancePositivo,
            payout,
            bankrollCfg.bankroll,
            bankrollCfg.riskPercent
          );

          const classificacaoFinal: MarketClassification =
            sinal === "COMPRA"
              ? "SINAL IDEAL COMPRA"
              : sinal === "VENDA"
              ? "SINAL IDEAL VENDA"
              : "AGUARDAR";

          emittedQuickSignal = {
            id: signalId,
            candleNumero: nextCandleNumber,
            candleKey: resolvedCandleKey,
            broker,
            hora: new Date().toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            }),
            horarioEntrada: resolvedHorarioEntrada,
            horarioVencimento: resolvedHorarioVencimento,
            timeframe: effectiveTimeframe,
            operationalMode,
            entryOffsetSeconds: entryLeadSeconds,
            sinal,
            setupIdeal: Boolean(quick.setupIdeal && isActionable),
            arrowLocation: effectiveArrowLocation,
            executeNow: naturalCapture ? isActionable : resolvedExecuteNow,
            chancePositivo,
            confianca,
            zona:
              broker === "AVALON" && isActionable
                ? isImmediateAvalon
                  ? `Seta na vela anterior · Entrada na vela atual (${effectiveTimeframe})`
                  : `Seta na vela atual · Entrada na próxima vela (${effectiveTimeframe})`
                : quick.zona || "Monitoramento gráfico",
            motivo: isDuplicateAvalonAuto
              ? "Entrada nesta vela já registrada — aguardando próxima seta branca."
              : quick.motivo ||
                (isActionable
                  ? broker === "AVALON"
                    ? isImmediateAvalon
                      ? `Seta branca detectada na vela anterior — entrando imediatamente na vela atual (${effectiveTimeframe}).`
                      : `Seta branca detectada na vela atual — entrada agendada na próxima vela (${effectiveTimeframe}).`
                    : "Hipótese técnica registrada com RET e REV + FE."
                  : broker === "AVALON"
                  ? "Nenhuma seta branca recente (vela atual ou anterior)."
                  : "Sem alinhamento simultâneo entre RET e REV e FE."),
            ativo: quick.ativo || "Não identificado",
            precoAtual: quick.precoAtual || "Não visível",
            precoReferencia,
            taxaEntrada: isImmediateAvalon
              ? "Imediata na vela atual"
              : quick.taxaEntrada || "Abertura da próxima vela",
            payout,
            valorEntrada,
            retornoEstimado,
            moeda: bankrollCfg.currency,
            resultado: "PENDENTE",
            reportPending: broker !== "AVALON" && !naturalCapture,
            executeAtMs: resolvedExecuteAtMs,
            expirationAtMs: resolvedExpirationAtMs,
            atrasoProcessamentoMs,
            ocorrenciaSincronizacao: buildSyncNotes(atrasoProcessamentoMs),
            relatorio: {
              candleNumero: nextCandleNumber,
              retRevStatus: quick.retRevStatus || "NEUTRO",
              retRevNivel:
                broker === "AVALON"
                  ? isActionable
                    ? effectiveArrowLocation === "VELA_ANTERIOR"
                      ? `Seta Branca na Vela Anterior (${sinal})`
                      : `Seta Branca na Vela Atual (${sinal})`
                    : "Sem seta branca nas 2 últimas velas"
                  : quick.retRevStatus === "COMPRA"
                  ? "Extremo Inferior / Suporte (-9 / -10)"
                  : quick.retRevStatus === "VENDA"
                  ? "Extremo Superior / Resistência (+9 / +10)"
                  : "Zona Neutra (leitura por candles M1)",
              retRevLeitura: "Completando leitura detalhada...",
              feStatus: quick.feStatus || "NEUTRO",
              feGatilho:
                broker === "AVALON"
                  ? isActionable
                    ? isImmediateAvalon
                      ? `Entrada imediata na vela atual (${effectiveTimeframe})`
                      : `Entrada na próxima vela ${effectiveTimeframe} (${entryLeadSeconds === 1 ? "1s antes" : "na hora"})`
                    : "Aguardando seta branca (↑ Compra / ↓ Venda)"
                  : quick.feStatus === "COMPRA"
                  ? "Gatilho FE Comprador"
                  : quick.feStatus === "VENDA"
                  ? "Gatilho FE Vendedor"
                  : "Avaliando sequência das 4 velas M1...",
              feLeitura: "Completando leitura...",
              confluencia: quick.motivo || "Avaliando gráfico...",
              filtroQualidade:
                broker === "AVALON"
                  ? `Avalon ${effectiveTimeframe} · Entrada direta em toda seta branca`
                  : quick.setupIdeal
                  ? "Setup ideal confirmado"
                  : operationalMode === "OPERACIONAL_V4_V5"
                  ? `Modo Operacional ${timeframe} (4ª→5ª vela)`
                  : "Filtro seletivo ativo (aguardando ponto ideal)",
              classificacaoFinal,
              arrowLocation: effectiveArrowLocation,
            },
          };

          setCurrentSignal(emittedQuickSignal);
          setIsAnalyzing(false);

          if (isActionable) {
            broadcastSignalToExtension(
              emittedQuickSignal,
              resolvedExecuteAtMs,
              resolvedExpirationAtMs
            );
            if (soundEnabled) {
              playSignalSound(sinal);
            }
            ensureSignalInHistory(emittedQuickSignal);
          }
        } catch (err) {
          // Avalon has no Stage 2: propagate failure instead of silently returning.
          if (broker === "AVALON" || naturalCapture) throw err;
          // Pocket's Stage 2 handles the full response + errors.
        }

        // Avalon depends on immediate arrow detection. Do not hold the next scan
        // while a second, purely descriptive analysis is running.
        if (broker === "AVALON" || naturalCapture) return;

        // Stage 2: Enrich technical details (never repaints Stage 1 decision)
        const data = await fetchJsonWithTimeout<AnalyzeChartResponse>(
          "/api/analyze-chart",
          {
            imageDataUrl: optimizedImage,
            ...(detailImageDataUrl ? { detailImageDataUrl } : {}),
            timeframe: effectiveTimeframe,
            candleNumero: nextCandleNumber,
            previousCandles,
            lockedSignal: emittedQuickSignal?.sinal,
            operationalMode,
            broker,
            ...(broker === "AVALON"
              ? {
                  candleElapsedSec,
                  candleTotalSec,
                  currentSlotAlreadyEntered,
                }
              : {}),
          },
          30000
        );

        if (generation !== analysisGenerationRef.current) return;
        if (emittedQuickSignal) {
          const locked = emittedQuickSignal;
          const fullRelatorio: StrategyReport = {
            ...data.relatorio,
            candleNumero: nextCandleNumber,
            classificacaoFinal: locked.relatorio.classificacaoFinal,
          };
          const enriched: TradeSignal = {
            ...locked,
            zona: data.zona || locked.zona,
            motivo: data.motivo || fullRelatorio.confluencia || locked.motivo,
            ativo:
              locked.ativo === "Não identificado" && data.ativo
                ? data.ativo
                : locked.ativo,
            precoAtual:
              locked.precoAtual === "Não visível" && data.precoAtual
                ? data.precoAtual
                : locked.precoAtual,
            precoReferencia:
              locked.precoReferencia ||
              (data.precoAtual && data.precoAtual !== "Não visível"
                ? data.precoAtual
                : undefined),
            taxaEntrada: data.taxaEntrada || locked.taxaEntrada,
            payout:
              locked.payout === "Não visível" && data.payout
                ? data.payout
                : locked.payout,
            reportPending: false,
            relatorio: fullRelatorio,
          };

          setCurrentSignal((prev) =>
            prev && prev.id === locked.id ? enriched : prev
          );
          if (locked.sinal === "COMPRA" || locked.sinal === "VENDA") {
            setHistory((prev) =>
              prev.map((item) =>
                item.id === locked.id
                  ? {
                      ...enriched,
                      resultado: item.resultado,
                      precoEfetivoEntrada: item.precoEfetivoEntrada,
                      atrasoExecucaoMs: item.atrasoExecucaoMs,
                      ocorrenciaSincronizacao:
                        item.ocorrenciaSincronizacao ||
                        enriched.ocorrenciaSincronizacao,
                    }
                  : item
              )
            );
          }
          return;
        }

        const atrasoProcessamentoMs = Date.now() - captureStartedAtMs;
        const rawArrowLocation: ArrowLocation =
          data.arrowLocation === "VELA_ANTERIOR" ||
          data.arrowLocation === "VELA_ATUAL" ||
          data.arrowLocation === "NENHUMA"
            ? data.arrowLocation
            : "NENHUMA";

        const rawSinal: SignalDirection =
          data.sinal === "COMPRA" || data.sinal === "VENDA"
            ? data.sinal
            : "AGUARDAR";

        const effectiveArrowLocation: ArrowLocation =
          broker === "AVALON" &&
          !currentSlotAlreadyEntered &&
          options?.isAutoTrigger &&
          rawArrowLocation === "VELA_ATUAL" &&
          candleElapsedSec <= 8
            ? "VELA_ANTERIOR"
            : rawArrowLocation;

        const isImmediateAvalon =
          broker === "AVALON" &&
          (rawSinal === "COMPRA" || rawSinal === "VENDA") &&
          effectiveArrowLocation === "VELA_ANTERIOR";
        const targetAvalonSlot = isImmediateAvalon
          ? currentAvalonSlot
          : targetMeta.slotIndex;
        const isDuplicateAvalonAuto = Boolean(
          broker === "AVALON" &&
            (rawSinal === "COMPRA" || rawSinal === "VENDA") &&
            options?.isAutoTrigger &&
            enteredAvalonSlotsRef.current.has(targetAvalonSlot)
        );

        const sinal: SignalDirection = isDuplicateAvalonAuto
          ? "AGUARDAR"
          : rawSinal;
        const isActionable = sinal === "COMPRA" || sinal === "VENDA";

        if (broker === "AVALON" && isActionable) {
          enteredAvalonSlotsRef.current.add(targetAvalonSlot);
          if (enteredAvalonSlotsRef.current.size > 30) {
            for (const slot of Array.from(enteredAvalonSlotsRef.current)) {
              if (slot < currentAvalonSlot - 20) {
                enteredAvalonSlotsRef.current.delete(slot);
              }
            }
          }
        }

        const resolvedCandleKey = isImmediateAvalon
          ? `AVALON-M${safeAvalonMins}-${currentAvalonSlot}`
          : targetMeta.candleKey;
        const resolvedExecuteAtMs = isImmediateAvalon
          ? Date.now()
          : targetMeta.executeAtMs;
        const resolvedExpirationAtMs = isImmediateAvalon
          ? currentAvalonCloseRealMs
          : targetMeta.expirationAtMs;
        const resolvedHorarioEntrada = isImmediateAvalon
          ? `${formatClock(syncedNowMs)} (atual)`
          : targetMeta.horarioEntrada;
        const resolvedHorarioVencimento = isImmediateAvalon
          ? formatClock(currentAvalonCloseSyncedMs)
          : targetMeta.horarioVencimento;
        const resolvedExecuteNow = isImmediateAvalon && isActionable;

        const chancePositivo =
          typeof data.chancePositivo === "number" && data.chancePositivo > 0
            ? data.chancePositivo
            : isActionable
            ? 74
            : 45;
        const confianca = data.confianca || `${chancePositivo}%`;
        const payout = data.payout || "Não visível";
        const precoReferencia =
          data.precoAtual && data.precoAtual !== "Não visível"
            ? data.precoAtual
            : undefined;
        const { valorEntrada, retornoEstimado } = computeEntryValues(
          chancePositivo,
          payout,
          bankrollCfg.bankroll,
          bankrollCfg.riskPercent
        );

        const rawRelatorio = data.relatorio || {
          retRevStatus: "NEUTRO" as const,
          retRevNivel: "Zona Neutra",
          retRevLeitura: "Sem extremo ±9/±10 confirmado.",
          feStatus: "NEUTRO" as const,
          feGatilho: "Sem gatilho FE ativo",
          feLeitura: "Aguardando cruzamento ou engolfo confirmado.",
          confluencia: data.motivo || "Sem alinhamento simultâneo.",
          filtroQualidade: "Filtro seletivo ativo.",
          classificacaoFinal: "AGUARDAR" as MarketClassification,
        };

        const signalObj: TradeSignal = {
          id: signalId,
          candleNumero: nextCandleNumber,
          candleKey: resolvedCandleKey,
          broker,
          hora: new Date().toLocaleTimeString("pt-BR", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          }),
          horarioEntrada: resolvedHorarioEntrada,
          horarioVencimento: resolvedHorarioVencimento,
          timeframe: effectiveTimeframe,
          operationalMode,
          entryOffsetSeconds: entryLeadSeconds,
          sinal,
          setupIdeal: Boolean(data.setupIdeal && isActionable),
          arrowLocation: effectiveArrowLocation,
          executeNow: resolvedExecuteNow,
          chancePositivo,
          confianca,
          zona:
            broker === "AVALON" && isActionable
              ? isImmediateAvalon
                ? `Seta na vela anterior · Entrada na vela atual (${effectiveTimeframe})`
                : `Seta na vela atual · Entrada na próxima vela (${effectiveTimeframe})`
              : data.zona || "Monitoramento gráfico",
          motivo: isDuplicateAvalonAuto
            ? "Entrada nesta vela já registrada — aguardando próxima seta branca."
            : data.motivo ||
              rawRelatorio.confluencia ||
              "Avaliação gráfica.",
          ativo: data.ativo || "Não identificado",
          precoAtual: data.precoAtual || "Não visível",
          precoReferencia,
          taxaEntrada: isImmediateAvalon
            ? "Imediata na vela atual"
            : data.taxaEntrada || "Abertura da próxima vela",
          payout,
          valorEntrada,
          retornoEstimado,
          moeda: bankrollCfg.currency,
          resultado: "PENDENTE",
          reportPending: false,
          executeAtMs: resolvedExecuteAtMs,
          expirationAtMs: resolvedExpirationAtMs,
          atrasoProcessamentoMs,
          ocorrenciaSincronizacao: buildSyncNotes(atrasoProcessamentoMs),
          relatorio: {
            ...rawRelatorio,
            candleNumero: nextCandleNumber,
            classificacaoFinal: isActionable
              ? sinal === "COMPRA"
                ? "SINAL IDEAL COMPRA"
                : "SINAL IDEAL VENDA"
              : "AGUARDAR",
            arrowLocation: effectiveArrowLocation,
          },
        };

        setCurrentSignal(signalObj);
        if (isActionable) {
          broadcastSignalToExtension(
            signalObj,
            resolvedExecuteAtMs,
            resolvedExpirationAtMs
          );
          if (soundEnabled) {
            playSignalSound(signalObj.sinal);
          }
          ensureSignalInHistory(signalObj);
        }
      } catch (err: unknown) {
        if (generation !== analysisGenerationRef.current) return;
        if (naturalCapture) {
          const message = err instanceof Error ? err.message : "Leitura não concluída.";
          try {
            saveNaturalRecords(recordNaturalRead(loadNaturalRecords(), captureStartedAtMs, Date.now(), "AGUARDAR", "NENHUMA", message).records);
          } catch { setErrorMsg("Não foi possível salvar o ciclo M15. Nenhuma entrada enviada."); return; }
          if (err instanceof ReadRequestError && err.status === 429) nextNaturalReadAtRef.current = Date.now() + err.retryAfterMs;
        }
        if (broker === "AVALON" && err instanceof ReadRequestError && err.status === 429) {
          nextAvalonReadAtRef.current = Date.now() + err.retryAfterMs;
        }
        if (emittedQuickSignal) {
          const lockedId = emittedQuickSignal.id;
          setCurrentSignal((prev) =>
            prev && prev.id === lockedId
              ? { ...prev, reportPending: false }
              : prev
          );
          setHistory((prev) =>
            prev.map((item) =>
              item.id === lockedId ? { ...item, reportPending: false } : item
            )
          );
        } else {
          const message =
            err instanceof Error ? err.message : "Erro ao processar análise.";
          setErrorMsg(message);
        }
      } finally {
        analysisInFlightRef.current = false;
        setIsAnalyzing(false);
      }
    },
    [
      broker,
      timeframe,
      avalonMinutes,
      autoMode,
      operationalMode,
      entryLeadSeconds,
      soundEnabled,
      bankrollCfg,
      broadcastSignalToExtension,
      ensureSignalInHistory,
      isNaturalM15,
      saveNaturalRecords,
      loadNaturalRecords,
    ]
  );

  const captureFromStream = useCallback(
    (options?: { isAutoTrigger?: boolean }) => {
      if (!videoRef.current || !canvasRef.current) return;
      const video = videoRef.current;
      if (video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }

      const maxWidth = 1600;
      const scale = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
      const canvas = canvasRef.current;
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
      lastContinuousScanAtRef.current = Date.now();
      analyzeBase64Image(dataUrl, options);
    },
    [analyzeBase64Image]
  );

  const disconnectBrokerTab = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsStreamConnected(false);
  }, []);

  const connectBrokerTab = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setErrorMsg(
          "Captura de tela não disponível neste navegador. Use Ctrl + V ou envie um print manualmente."
        );
        return;
      }

      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      setIsStreamConnected(true);
      setAutoCapture(true);
      setErrorMsg("");
      setShowOpenTabAction(false);
      lastContinuousScanAtRef.current = Date.now();

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          streamRef.current = null;
          setIsStreamConnected(false);
        };
      }
    } catch (err: unknown) {
      const domErr = err as { name?: string; message?: string };
      const msg = (domErr?.message || "").toLowerCase();
      const blockedByIframePolicy =
        isInsideIframe &&
        (domErr?.name === "NotAllowedError" ||
          msg.includes("permissions policy") ||
          msg.includes("disallowed"));

      if (blockedByIframePolicy) {
        setDisplayCaptureBlockedRuntime(true);
        setShowOpenTabAction(true);
        setErrorMsg(
          "O espelhamento de tela é bloqueado dentro da janela embutida (iframe) pelo navegador. Abra o painel em uma nova aba para espelhar a Pocket Option ao vivo, ou use Ctrl + V / Enviar Print aqui mesmo."
        );
      } else {
        setShowOpenTabAction(false);
        setErrorMsg(
          "Captura cancelada ou bloqueada pelo navegador. Você pode colar prints diretamente com Ctrl + V."
        );
      }
    }
  }, [isInsideIframe]);

  const handleToggleRobot = useCallback(() => {
    window.postMessage(
      { source: "ORBIT_TRADER_APP", type: "CANCEL_SCHEDULED_SIGNAL" },
      window.location.origin
    );
    analysisGenerationRef.current += 1;
    pendingExtensionSignalRef.current = null;
    lastAnalysisSlotRef.current = -1;
    lastAutoCandleSlotRef.current = -1;
    setCurrentSignal(null);
    setErrorMsg("");

    if (isRobotRunning) {
      isRobotRunningRef.current = false;
      stopCycleAnchor();
      setIsRobotRunning(false);
      setTimeLeftStr("00:00");
      setSecondsRemaining(0);
      setCycleCandleIndex(0);
      setM1SecondsRemaining(0);
      setTargetHorarioEntrada("--:--:--");
      setTargetHorarioVencimento("--:--:--");
      setCurrentCandleKey(`CICLO-${timeframe}-PARADO`);
      return;
    }

    startCycleAnchor(timeframe, totalClockOffsetRef.current);
    setAutoCapture(true);
    isRobotRunningRef.current = true;
    setIsRobotRunning(true);
    if (!extensionConnected) {
      setExtensionStatusText(
        "Robô iniciado. Ative a extensão nesta aba para permitir a entrada automática na Pocket Option."
      );
    }
  }, [isRobotRunning, timeframe, extensionConnected]);

  const handleTimeframeChange = useCallback(
    (nextTimeframe: Timeframe) => {
      if (nextTimeframe === timeframe) return;
      window.postMessage(
        { source: "ORBIT_TRADER_APP", type: "CANCEL_SCHEDULED_SIGNAL" },
        window.location.origin
      );
      analysisGenerationRef.current += 1;
    pendingExtensionSignalRef.current = null;
    lastAnalysisSlotRef.current = -1;
    lastAutoCandleSlotRef.current = -1;
      setCurrentSignal(null);
      timeframeRef.current = nextTimeframe;
      setTimeframe(nextTimeframe);
      if (isRobotRunning) {
        startCycleAnchor(nextTimeframe, totalClockOffsetRef.current);
      }
    },
    [timeframe, isRobotRunning]
  );

  // Clipboard paste (Ctrl + V)
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/")) {
          const file = items[i].getAsFile();
          if (!file) continue;
          const reader = new FileReader();
          reader.onload = (event) => {
            const result = event.target?.result;
            if (typeof result === "string") {
              analyzeBase64Image(result);
            }
          };
          reader.readAsDataURL(file);
          break;
        }
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [analyzeBase64Image]);

  const processFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        setErrorMsg("Selecione um arquivo de imagem válido (PNG, JPG ou WEBP).");
        return;
      }
      const reader = new FileReader();
      reader.onload = (event) => {
        const result = event.target?.result;
        if (typeof result === "string") {
          analyzeBase64Image(result);
        }
      };
      reader.readAsDataURL(file);
    },
    [analyzeBase64Image]
  );

  const prepareAutomaticCycleEntry = useCallback(
    (meta: TargetCandleMeta) => {
      const analyzedSignal = currentSignalRef.current;
      if (analyzedSignal?.candleKey === meta.candleKey && !analyzedSignal.isSimulation && (analyzedSignal.sinal === "COMPRA" || analyzedSignal.sinal === "VENDA")) {
        broadcastSignalToExtension(analyzedSignal, meta.executeAtMs, meta.expirationAtMs);
        return;
      }
      const direction = lastForcedDirectionRef.current;
      const nextCandleNumber =
        historyRef.current.reduce(
          (max, item) => Math.max(max, item.candleNumero || 0),
          0
        ) + 1;
      const { valorEntrada, retornoEstimado } = computeEntryValues(
        55,
        "Não visível",
        bankrollCfg.bankroll,
        bankrollCfg.riskPercent
      );
      const automaticSignal: TradeSignal = {
        id: Date.now(),
        candleNumero: nextCandleNumber,
        candleKey: meta.candleKey,
        hora: formatClock(Date.now()),
        horarioEntrada: meta.horarioEntrada,
        horarioVencimento: meta.horarioVencimento,
        timeframe,
        broker,
        entryOffsetSeconds: entryLeadSeconds,
        operationalMode,
        sinal: direction,
        setupIdeal: false,
        chancePositivo: 55,
        confianca: "55%",
        zona: "Entrada operacional da 5ª vela",
        motivo:
          "Entrada automática garantida na 5ª vela; a análise da 4ª vela pode atualizar somente a direção.",
        ativo: "Não identificado",
        precoAtual: "Não visível",
        taxaEntrada: "Abertura da 5ª vela",
        payout: "Não visível",
        valorEntrada,
        retornoEstimado,
        moeda: bankrollCfg.currency,
        resultado: "PENDENTE",
        reportPending: false,
        executeAtMs: meta.executeAtMs,
        expirationAtMs: meta.expirationAtMs,
        relatorio: {
          candleNumero: nextCandleNumber,
          retRevStatus: "NEUTRO",
          retRevNivel: "Aguardando leitura da 4ª vela",
          retRevLeitura: "A entrada não depende da disponibilidade da análise.",
          feStatus: "NEUTRO",
          feGatilho: "Aguardando leitura da 4ª vela",
          feLeitura: "A direção será atualizada se a análise responder a tempo.",
          confluencia: "Entrada automática na abertura da 5ª vela.",
          filtroQualidade: `Modo Operacional ${timeframe} (4ª→5ª vela)`,
          classificacaoFinal:
            direction === "COMPRA" ? "SINAL IDEAL COMPRA" : "SINAL IDEAL VENDA",
        },
      };

      setCurrentSignal(automaticSignal);
      ensureSignalInHistory(automaticSignal);
      broadcastSignalToExtension(
        automaticSignal,
        meta.executeAtMs,
        meta.expirationAtMs
      );
      if (soundEnabled) playSignalSound(direction);
    },
    [
      timeframe,
      broker,
      entryLeadSeconds,
      operationalMode,
      bankrollCfg,
      soundEnabled,
      broadcastSignalToExtension,
      ensureSignalInHistory,
    ]
  );

  // Synchronized clock + Automatic capture scheduler (Avalon M1 white-arrow OR Pocket Option cycle/selective)
  useEffect(() => {
    const intervalMin = getTimeframeMinutes(timeframe);

    const updateClock = () => {
      const offsetMs = totalClockOffsetRef.current;
      const meta = getTargetMeta(
        broker,
        timeframe,
        autoMode,
        offsetMs,
        entryLeadSeconds,
        avalonMinutes
      );
      setCycleCandleIndex(meta.cycleCandleIndex);
      setM1SecondsRemaining(meta.m1SecondsRemaining);
      setTargetHorarioEntrada(meta.horarioEntrada);
      setTargetHorarioVencimento(meta.horarioVencimento);
      setCurrentCandleKey(meta.candleKey);

      if (!isRobotRunning) {
        setSecondsRemaining(0); setTimeLeftStr("00:00"); setCycleCandleIndex(0);
        setTargetHorarioEntrada("--:--:--"); setTargetHorarioVencimento("--:--:--");
        return;
      }

      if (isNaturalM15) {
        const nowMs = Date.now();
        const cycle = getNaturalCycle(nowMs);
        setSecondsRemaining(cycle.secondsUntilNext);
        setTimeLeftStr(`${String(Math.floor(cycle.secondsUntilNext / 60)).padStart(2, "0")}:${String(cycle.secondsUntilNext % 60).padStart(2, "0")}`);
        try {
          const records = advanceNaturalCycles(loadNaturalRecords(), nowMs);
          if (JSON.stringify(records) !== JSON.stringify(naturalRecordsRef.current)) saveNaturalRecords(records);
          const record = records.find(item => item.startedAtMs === cycle.startedAtMs);
          if (record?.result !== "OBSERVANDO" || !cycle.observing || !autoCapture || !isStreamConnected ||
              analysisInFlightRef.current || nowMs < nextNaturalReadAtRef.current) return;
          nextNaturalReadAtRef.current = nowMs + 2000;
          captureFromStream({ isAutoTrigger: true });
        } catch { setErrorMsg("Não foi possível salvar o ciclo M15. Nenhuma entrada enviada."); }
        return;
      }

      if (broker === "AVALON") {
        const remMin = Math.floor(meta.secondsUntilEntry / 60);
        const remSec = meta.secondsUntilEntry % 60;
        setSecondsRemaining(meta.secondsUntilEntry);
        setTimeLeftStr(
          `${String(remMin).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`
        );

        if (!autoCapture || !isStreamConnected || isAnalyzing || Date.now() < nextAvalonReadAtRef.current) {
          return;
        }

        const safeAvalonMins = Math.max(
          1,
          Math.min(60, Math.round(avalonMinutes))
        );
        const avalonIntervalMs = safeAvalonMins * 60 * 1000;
        const syncedNowMs = Date.now() + offsetMs;
        const currentAvalonSlot = meta.slotIndex - 1;
        const elapsedInCandleSec = Math.max(
          0,
          Math.floor((syncedNowMs - currentAvalonSlot * avalonIntervalMs) / 1000)
        );

        // 1. Immediate early-candle scan (1s..8s after turn): catches arrows painted right at the end of candle 1 or start of candle 2
        if (
          !enteredAvalonSlotsRef.current.has(currentAvalonSlot) &&
          lastAvalonOpenScanSlotRef.current !== currentAvalonSlot &&
          elapsedInCandleSec >= 1 &&
          elapsedInCandleSec <= 8
        ) {
          lastAvalonOpenScanSlotRef.current = currentAvalonSlot;
          lastAvalonMidScanAtRef.current = Date.now();
          captureFromStream({ isAutoTrigger: true });
          return;
        }

        // 2. End-of-candle scan: detects arrows formed on current candle to enter at next-candle opening
        if (
          meta.secondsUntilEntry <= triggerSeconds &&
          meta.secondsUntilEntry >= 0 &&
          lastAutoCandleSlotRef.current !== meta.slotIndex
        ) {
          lastAutoCandleSlotRef.current = meta.slotIndex;
          lastAvalonMidScanAtRef.current = Date.now();
          captureFromStream({ isAutoTrigger: true });
          return;
        }

        // 3. Continuous mid-candle scan (~2s) while current OR next candle doesn't have an entry yet
        if (
          (!enteredAvalonSlotsRef.current.has(currentAvalonSlot) ||
            !enteredAvalonSlotsRef.current.has(meta.slotIndex)) &&
          meta.secondsUntilEntry > triggerSeconds + 1 &&
          Date.now() - lastAvalonMidScanAtRef.current >= 2000
        ) {
          lastAvalonMidScanAtRef.current = Date.now();
          captureFromStream({ isAutoTrigger: true });
        }
        return;
      }

      if (autoMode === "CICLO_5M_V4_V5") {
        const remMin = Math.floor(meta.secondsUntilEntry / 60);
        const remSec = meta.secondsUntilEntry % 60;
        setSecondsRemaining(meta.secondsUntilEntry);
        setTimeLeftStr(
          `${String(remMin).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`
        );

        if (!autoCapture) return;
        if (meta.cycleCandleIndex === 4 && meta.m1SecondsRemaining <= 20 &&
          meta.m1SecondsRemaining > 0 && lastAnalysisSlotRef.current !== meta.slotIndex &&
          isStreamConnected && !analysisInFlightRef.current) {
          lastAnalysisSlotRef.current = meta.slotIndex;
          captureFromStream({ isAutoTrigger: true });
        }
        if (meta.cycleCandleIndex === 4 && meta.m1SecondsRemaining > 0 &&
          lastAutoCandleSlotRef.current !== meta.slotIndex) {
          lastAutoCandleSlotRef.current = meta.slotIndex;
          prepareAutomaticCycleEntry(meta);
        }
        return;
      }

      const now = new Date(Date.now() + offsetMs);
      const min = now.getMinutes();
      const sec = now.getSeconds();
      const remMin = intervalMin - 1 - (min % intervalMin);
      const remSec = 59 - sec;
      const totalRem = remMin * 60 + remSec;

      setSecondsRemaining(totalRem);
      setTimeLeftStr(
        `${String(remMin).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`
      );

      if (!autoCapture || !isStreamConnected || isAnalyzing) {
        return;
      }

      if (autoMode === "VELA") {
        const candleSlot = Math.floor(now.getTime() / (intervalMin * 60 * 1000));
        if (
          totalRem <= triggerSeconds &&
          totalRem >= 0 &&
          lastAutoCandleSlotRef.current !== candleSlot
        ) {
          lastAutoCandleSlotRef.current = candleSlot;
          captureFromStream();
        }
      } else {
        const periodMs = autoMode === "30S" ? 30000 : 60000;
        const elapsedMs = Date.now() - lastContinuousScanAtRef.current;
        const remainingSec = Math.max(
          0,
          Math.ceil((periodMs - elapsedMs) / 1000)
        );
        setNextContinuousIn(remainingSec);

        if (elapsedMs >= periodMs) {
          captureFromStream();
        }
      }
    };

    updateClock();
    const timer = setInterval(updateClock, 500);
    return () => clearInterval(timer);
  }, [
    broker,
    timeframe,
    avalonMinutes,
    isRobotRunning,
    prepareAutomaticCycleEntry,
    autoCapture,
    autoMode,
    entryLeadSeconds,
    isStreamConnected,
    triggerSeconds,
    isAnalyzing,
    captureFromStream,
    isNaturalM15,
    saveNaturalRecords,
    loadNaturalRecords,
  ]);

  // Automatic visual WIN/LOSS/EMPATE verification at real expiration when screen mirroring is active
  useEffect(() => {
    if (!isStreamConnected) return;

    const checkPendingCandles = async () => {
      if (!videoRef.current || !canvasRef.current) return;
      const video = videoRef.current;
      if (video.videoWidth === 0 || video.videoHeight === 0) return;

      const nowMs = Date.now();
      const dueItem = historyRef.current.find(
        (item) =>
          item.resultado === "PENDENTE" &&
          (item.sinal === "COMPRA" || item.sinal === "VENDA") &&
          typeof item.expirationAtMs === "number" &&
          nowMs >= item.expirationAtMs + 4000 &&
          nowMs <= item.expirationAtMs + 120000 &&
          !verifiedResultKeysRef.current.has(item.candleKey)
      );

      if (!dueItem) return;
      verifiedResultKeysRef.current.add(dueItem.candleKey);

      const maxWidth = 1280;
      const scale =
        video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
      const canvas = canvasRef.current;
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const snapshot = canvas.toDataURL("image/jpeg", 0.8);

      try {
        const result = await fetchJsonWithTimeout<VerifyCandleResultResponse>(
          "/api/verify-candle-result",
          {
            imageDataUrl: snapshot,
            timeframe: dueItem.timeframe,
            horarioEntrada: dueItem.horarioEntrada,
            horarioVencimento: dueItem.horarioVencimento,
            precoReferencia:
              dueItem.precoEfetivoEntrada ||
              dueItem.precoReferencia ||
              dueItem.precoAtual,
            sinal: dueItem.sinal,
            operationalMode: dueItem.operationalMode || operationalMode,
            broker: dueItem.broker || broker,
          },
          15000
        );
        if (
          result.resultado === "WIN" ||
          result.resultado === "LOSS" ||
          result.resultado === "EMPATE"
        ) {
          const color =
            result.candleColor === "VERDE" ||
            result.candleColor === "VERMELHA" ||
            result.candleColor === "DOJI"
              ? result.candleColor
              : undefined;
          applyAutoTradeResult(dueItem.candleKey, result.resultado, color, {
            precoFinal: result.precoFinal,
            diferencaPreco: result.diferencaPreco,
            direcaoMovimento: result.direcaoMovimento,
          });
        }
      } catch {
        // Keep pending if visual verification fails
      }
    };

    const id = window.setInterval(checkPendingCandles, 4000);
    return () => window.clearInterval(id);
  }, [broker, isStreamConnected, operationalMode, applyAutoTradeResult]);

  const markTradeResult = useCallback((id: number, res: TradeResult) => {
    setHistory((prev) =>
      prev.map((item) => (item.id === id ? { ...item, resultado: res } : item))
    );
    setCurrentSignal((prev) =>
      prev && prev.id === id ? { ...prev, resultado: res } : prev
    );
  }, []);

  const handleConfirmEntry = useCallback(
    (candleKey: string) => {
      const nextConfirmed = !confirmedCandleKeys[candleKey];
      setConfirmedCandleKeys((prev) => ({
        ...prev,
        [candleKey]: nextConfirmed,
      }));

      if (
        currentSignal &&
        currentSignal.candleKey === candleKey &&
        (currentSignal.sinal === "COMPRA" || currentSignal.sinal === "VENDA")
      ) {
        if (nextConfirmed) {
          const meta = getTargetMeta(
            currentSignal.broker || broker,
            currentSignal.timeframe,
            autoMode,
            totalClockOffsetRef.current,
            entryLeadSeconds,
            avalonMinutes
          );
          const executeAtMs = currentSignal.executeAtMs || meta.executeAtMs;
          const expirationAtMs =
            currentSignal.expirationAtMs || meta.expirationAtMs;
          const armedSignal: TradeSignal = {
            ...currentSignal,
            executeAtMs,
            expirationAtMs,
          };
          setCurrentSignal(armedSignal);
          ensureSignalInHistory(armedSignal);
          broadcastSignalToExtension(armedSignal, executeAtMs, expirationAtMs, true);
        } else {
          if (pendingExtensionSignalRef.current?.signal.candleKey === candleKey) {
            pendingExtensionSignalRef.current = null;
          }
          window.postMessage(
            { source: "ORBIT_TRADER_APP", type: "CANCEL_SCHEDULED_SIGNAL" },
            getSafePostTarget()
          );
        }
      }
    },
    [
      confirmedCandleKeys,
      currentSignal,
      broker,
      avalonMinutes,
      autoMode,
      entryLeadSeconds,
      broadcastSignalToExtension,
      ensureSignalInHistory,
    ]
  );

  const activeCandleSignal = useMemo(() => {
    if (!currentSignal) return null;
    if (currentSignal.sinal !== "COMPRA" && currentSignal.sinal !== "VENDA") {
      return null;
    }

    const nowMs = Date.now();
    const justEnteredCandle =
      typeof currentSignal.executeAtMs === "number" &&
      nowMs >= currentSignal.executeAtMs &&
      nowMs - currentSignal.executeAtMs <= 25000;
    const isRunningImmediateAvalon =
      Boolean(currentSignal.executeNow) &&
      typeof currentSignal.expirationAtMs === "number" &&
      nowMs < currentSignal.expirationAtMs;

    if (
      currentSignal.candleKey === currentCandleKey ||
      justEnteredCandle ||
      isRunningImmediateAvalon ||
      currentSignal.isSimulation
    ) {
      return currentSignal;
    }
    return null;
  }, [currentSignal, currentCandleKey]);

  const baseStake = useMemo(() => {
    const { valorEntrada } = computeEntryValues(
      85,
      "85%",
      bankrollCfg.bankroll,
      bankrollCfg.riskPercent
    );
    return valorEntrada;
  }, [bankrollCfg]);

  useEffect(() => {
    analysisGenerationRef.current += 1;
    pendingExtensionSignalRef.current = null;
    lastAutoCandleSlotRef.current = -1;
    lastAnalysisSlotRef.current = -1;
    lastAvalonOpenScanSlotRef.current = -1;
    enteredAvalonSlotsRef.current.clear();
    window.postMessage({ source: "ORBIT_TRADER_APP", type: "CANCEL_SCHEDULED_SIGNAL" }, window.location.origin);
    if (isRobotRunningRef.current && broker === "POCKET_OPTION") startCycleAnchor(timeframeRef.current, totalClockOffsetRef.current);
  }, [broker, avalonMinutes, autoMode, entryLeadSeconds]);

  const currencyPrefix = bankrollCfg.currency === "BRL" ? "R$" : "$";

  return (
    <div className="min-h-screen bg-orbit-background text-orbit-text flex flex-col">
      {/* TOP BAR CONTRACT: 3 zones separated by gap-8 */}
      <header className="border-b border-orbit-border/90 bg-orbit-header px-6 py-4">
        <div className="max-w-[1360px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <a
            href="#mesa"
            className="font-display text-lg font-bold tracking-normal text-orbit-on-color whitespace-nowrap shrink-0"
          >
            Orbit Trader
          </a>

          <nav
            aria-label="Navegação principal"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-orbit-muted"
          >
            <a
              href="#mesa"
              className="hover:text-orbit-on-color hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Mesa de Sinais
            </a>
            <a
              href="#captura"
              className="hover:text-orbit-on-color hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Captura
            </a>
            <a
              href="#historico"
              className="hover:text-orbit-on-color hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Histórico
            </a>
            <a
              href="#regras"
              className="hover:text-orbit-on-color hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Regras
            </a>
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={handleToggleRobot} variant={isRobotRunning ? "destructive" : "default"}>
              {isRobotRunning ? <Pause /> : <Play />}
              {isRobotRunning ? "Pausar robô" : "Iniciar robô"}
            </Button>
            <Button variant="outline" onClick={isStreamConnected ? () => captureFromStream() : displayCaptureBlocked ? () => fileInputRef.current?.click() : connectBrokerTab} disabled={isAnalyzing}>
              <Camera />{isAnalyzing ? "Analisando..." : isStreamConnected ? "Capturar Agora" : displayCaptureBlocked ? "Enviar Print" : "Conectar Aba"}
            </Button>
          </div>
        </div>
      </header>

      {/* WORKSPACE TOOLBAR */}
      <div className="border-b border-orbit-border/70 bg-orbit-toolbar px-6 py-3">
        <div className="max-w-[1360px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-orbit-muted">
            <span className="font-medium text-orbit-text-strong">
              {broker === "AVALON"
                ? `Avalon Broker · M${avalonMinutes} (${avalonMinutes} ${
                    avalonMinutes === 1 ? "minuto" : "minutos"
                  })`
                : isNaturalM15
                ? "Pocket Option · Relógio natural M15"
                : autoMode === "CICLO_5M_V4_V5"
                ? `Pocket Option · Ciclo ${timeframe} (4ª → 5ª vela)`
                : "Pocket Option · Estratégia RET e REV + FE"}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {broker === "AVALON"
                ? "Toda Seta Branca (↑ Compra / ↓ Venda) · Vela anterior entra na atual"
                : isNaturalM15 ? "Vela anterior · Observação de até 1 minuto" : "M1 (4 velas) + M5/M15 + RET e REV / FE"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Broker Switcher */}
            <div
              role="group"
              aria-label="Selecionar corretora"
              className="flex items-center gap-1 p-1 rounded-lg bg-orbit-surface border border-orbit-border"
            >
              {(
                [
                  { id: "POCKET_OPTION", label: "Pocket Option" },
                  { id: "AVALON", label: "Avalon (Setas)" },
                ] as const
              ).map((b) => (
                <Button variant="ghost"
                  key={b.id}
                  type="button"
                  onClick={() => {
                    if (broker !== b.id) {
                      lastAutoCandleSlotRef.current = -1;
                      lastAvalonOpenScanSlotRef.current = -1;
                      lastAvalonMidScanAtRef.current = 0;
                      enteredAvalonSlotsRef.current.clear();
                      setCurrentSignal(null);
                      setBroker(b.id);
                    }
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    broker === b.id
                      ? "bg-orbit-positive text-orbit-on-positive"
                      : "text-orbit-muted hover:text-orbit-on-color"
                  }`}
                >
                  {b.label}
                </Button>
              ))}
            </div>

            {/* Flexible Timeframe Selector (Avalon: any minutes 1-60; Pocket Option: M5 / M15) */}
            {broker === "AVALON" ? (
              <div
                role="group"
                aria-label="Selecionar tempo da vela na Avalon"
                className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-orbit-surface border border-orbit-border"
              >
                {[1, 2, 3, 5, 15].map((mins) => (
                  <Button variant="ghost"
                    key={mins}
                    type="button"
                    onClick={() => {
                      lastAutoCandleSlotRef.current = -1;
                      lastAvalonOpenScanSlotRef.current = -1;
                      lastAvalonMidScanAtRef.current = 0;
                      enteredAvalonSlotsRef.current.clear();
                      setAvalonMinutes(mins);
                    }}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      avalonMinutes === mins
                        ? "bg-orbit-positive text-orbit-on-positive"
                        : "text-orbit-muted hover:text-orbit-on-color"
                    }`}
                  >
                    {mins}m
                  </Button>
                ))}
                <div className="flex items-center gap-1 pl-1.5 pr-1 border-l border-orbit-border text-xs">
                  <label htmlFor="avalon-custom-mins" className="text-orbit-muted">
                    Tempo:
                  </label>
                  <input
                    id="avalon-custom-mins"
                    type="number"
                    min={1}
                    max={60}
                    value={avalonMinutes}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) {
                        lastAutoCandleSlotRef.current = -1;
                        lastAvalonOpenScanSlotRef.current = -1;
                        lastAvalonMidScanAtRef.current = 0;
                        enteredAvalonSlotsRef.current.clear();
                        setAvalonMinutes(Math.max(1, Math.min(60, val)));
                      }
                    }}
                    className="w-12 bg-orbit-background border border-orbit-border-strong rounded px-1.5 py-1 text-center font-mono text-xs font-semibold text-orbit-positive-hover focus:outline-none focus:border-orbit-positive"
                    title="Escolha qualquer tempo em minutos (1 a 60)"
                  />
                  <span className="text-orbit-muted font-mono">min</span>
                </div>
              </div>
            ) : (
              <div
                role="group"
                aria-label="Selecionar timeframe"
                className="flex items-center gap-1 p-1 rounded-lg bg-orbit-surface border border-orbit-border"
              >
                {(["M1", "M5", "M15"] as const).map((tf) => (
                  <Button variant="ghost"
                    key={tf}
                    type="button"
                    onClick={() => handleTimeframeChange(tf)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      timeframe === tf
                        ? "bg-orbit-positive text-orbit-on-positive"
                        : "text-orbit-muted hover:text-orbit-on-color"
                    }`}
                  >
                    {tf} ({tf === "M1" ? "1m" : tf === "M5" ? "5m" : "15m"})
                  </Button>
                ))}
              </div>
            )}

            {/* Mode + Analysis timing + Entry timing (0s vs 1s before) */}
            <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-lg bg-orbit-surface border border-orbit-border text-xs">
              <SlidersHorizontal className="w-3.5 h-3.5 text-orbit-muted shrink-0" />
              {broker === "POCKET_OPTION" && !isNaturalM15 && (
                <>
                  <label htmlFor="auto-mode" className="text-orbit-muted whitespace-nowrap">
                    Modo:
                  </label>
                  <select
                    id="auto-mode"
                    value={autoMode}
                    onChange={(e) => {
                      lastContinuousScanAtRef.current = Date.now();
                      lastAutoCandleSlotRef.current = -1;
                      setAutoMode(e.target.value as AutoCaptureMode);
                    }}
                    className="bg-transparent text-orbit-text font-semibold focus:outline-none cursor-pointer"
                  >
                    <option value="CICLO_5M_V4_V5" className="bg-orbit-surface text-orbit-on-color">
                      Ciclo {timeframe} (4ª → 5ª vela)
                    </option>
                    <option value="VELA" className="bg-orbit-surface text-orbit-on-color">
                      Todas as velas (Seletivo)
                    </option>
                    <option value="30S" className="bg-orbit-surface text-orbit-on-color">
                      A cada 30s
                    </option>
                    <option value="60S" className="bg-orbit-surface text-orbit-on-color">
                      A cada 60s
                    </option>
                  </select>
                </>
              )}

              {!isNaturalM15 && (broker === "AVALON" ||
                autoMode === "VELA" ||
                autoMode === "CICLO_5M_V4_V5") && (
                <div
                  className={`flex items-center gap-1 ${
                    broker === "POCKET_OPTION"
                      ? "pl-2 border-l border-orbit-border"
                      : ""
                  }`}
                >
                  <span className="text-orbit-muted whitespace-nowrap">Leitura:</span>
                  <select
                    aria-label="Janela de leitura antes do fechamento da vela"
                    value={triggerSeconds}
                    onChange={(e) => setTriggerSeconds(Number(e.target.value))}
                    className="bg-transparent text-orbit-positive-hover font-mono font-semibold focus:outline-none cursor-pointer"
                  >
                    <option value={1} className="bg-orbit-surface text-orbit-on-color">
                      1s antes
                    </option>
                    <option value={2} className="bg-orbit-surface text-orbit-on-color">
                      2s antes
                    </option>
                    <option value={3} className="bg-orbit-surface text-orbit-on-color">
                      3s antes
                    </option>
                    <option value={5} className="bg-orbit-surface text-orbit-on-color">
                      5s antes
                    </option>
                    <option value={6} className="bg-orbit-surface text-orbit-on-color">
                      6s antes
                    </option>
                    <option value={7} className="bg-orbit-surface text-orbit-on-color">
                      7s antes
                    </option>
                    <option value={8} className="bg-orbit-surface text-orbit-on-color">
                      8s antes
                    </option>
                    <option value={10} className="bg-orbit-surface text-orbit-on-color">
                      10s antes
                    </option>
                    <option value={12} className="bg-orbit-surface text-orbit-on-color">
                      12s antes
                    </option>
                  </select>
                </div>
              )}

              <div hidden={isNaturalM15} className="flex items-center gap-1 pl-2 border-l border-orbit-border">
                <label htmlFor="entry-lead" className="text-orbit-muted whitespace-nowrap">
                  Entrada:
                </label>
                <select
                  id="entry-lead"
                  aria-label="Momento exato do clique de entrada"
                  value={entryLeadSeconds}
                  onChange={(e) => setEntryLeadSeconds(Number(e.target.value))}
                  className="bg-transparent text-orbit-warning-text font-mono font-semibold focus:outline-none cursor-pointer"
                >
                  <option value={0} className="bg-orbit-surface text-orbit-on-color">
                    Na hora (0s · início)
                  </option>
                  <option value={1} className="bg-orbit-surface text-orbit-on-color">
                    1s antes (-1s)
                  </option>
                </select>
              </div>
            </div>

            {/* Audio toggle */}
            <Button variant="ghost"
              type="button"
              onClick={() => setSoundEnabled((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                soundEnabled
                  ? "bg-orbit-surface border-orbit-border-strong text-orbit-positive-hover hover:border-orbit-divider"
                  : "bg-orbit-surface border-orbit-border text-orbit-muted hover:text-orbit-text-strong"
              }`}
              title="Alternar alerta sonoro"
            >
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{soundEnabled ? "Som ativo" : "Mudo"}</span>
            </Button>
          </div>
        </div>
      </div>

      {/* MAIN WORKSPACE */}
      <main className="flex-1 max-w-[1360px] w-full mx-auto px-6 py-6 flex flex-col gap-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT COLUMN: TIMER + BANKROLL + CAPTURE + PREVIEW */}
          <div className="lg:col-span-5 flex flex-col gap-5">
            <CandleTimer
              broker={broker}
              naturalRecord={naturalRecords[0]}
              timeframe={timeframe}
              avalonMinutes={avalonMinutes}
              timeLeftStr={timeLeftStr}
              secondsRemaining={secondsRemaining}
              triggerSeconds={triggerSeconds}
              entryLeadSeconds={entryLeadSeconds}
              autoCapture={autoCapture}
              autoMode={autoMode}
              cycleCandleIndex={cycleCandleIndex}
              m1SecondsRemaining={m1SecondsRemaining}
              targetHorarioEntrada={targetHorarioEntrada}
              targetHorarioVencimento={targetHorarioVencimento}
              isStreamConnected={isStreamConnected}
              isRobotRunning={isRobotRunning}
              isExtensionConnected={extensionConnected}
              onToggleRobot={handleToggleRobot}
              isAnalyzing={isAnalyzing}
              nextContinuousIn={nextContinuousIn}
              activeCandleSignal={activeCandleSignal}
              isWaitingSignal={currentSignal?.sinal === "AGUARDAR"}
              onConfirmEntry={handleConfirmEntry}
              isEntryConfirmed={Boolean(
                activeCandleSignal &&
                  confirmedCandleKeys[activeCandleSignal.candleKey]
              )}
            />

            {isNaturalM15 && <NaturalCycleLedger records={naturalRecords} />}

            {/* AUTOMATIC BANKROLL / STAKE MANAGER */}
            <section
              aria-label="Gestão automática de valores de entrada"
              className="bg-orbit-surface border border-orbit-border/90 rounded-xl p-5 flex flex-col gap-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-orbit-positive-hover shrink-0" />
                  <h2 className="font-display text-sm font-bold text-orbit-on-color">
                    Gestão Automática de Entrada
                  </h2>
                </div>
                <span className="font-mono text-xs font-semibold text-orbit-positive-hover tabular-nums">
                  Entrada base: {currencyPrefix} {baseStake.toFixed(2)}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label
                    htmlFor="bankroll-currency"
                    className="block text-[11px] text-orbit-muted mb-1"
                  >
                    Moeda
                  </label>
                  <select
                    id="bankroll-currency"
                    value={bankrollCfg.currency}
                    onChange={(e) =>
                      setBankrollCfg((prev) => ({
                        ...prev,
                        currency: e.target.value as CurrencyCode,
                      }))
                    }
                    className="w-full bg-orbit-background border border-orbit-border rounded-lg px-2.5 py-2 text-xs font-semibold text-orbit-on-color focus:outline-none focus:border-orbit-positive/70"
                  >
                    <option value="USD">USD ($)</option>
                    <option value="BRL">BRL (R$)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="bankroll-amount"
                    className="block text-[11px] text-orbit-muted mb-1"
                  >
                    Sua Banca
                  </label>
                  <input
                    id="bankroll-amount"
                    type="number"
                    min="1"
                    step="any"
                    value={bankrollCfg.bankroll}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      setBankrollCfg((prev) => ({
                        ...prev,
                        bankroll: Number.isNaN(val) ? 0 : Math.max(0, val),
                      }));
                    }}
                    className="w-full bg-orbit-background border border-orbit-border rounded-lg px-2.5 py-2 text-xs font-mono font-semibold text-orbit-on-color focus:outline-none focus:border-orbit-positive/70"
                  />
                </div>

                <div>
                  <label
                    htmlFor="risk-percent"
                    className="block text-[11px] text-orbit-muted mb-1"
                  >
                    Risco / Entrada
                  </label>
                  <select
                    id="risk-percent"
                    value={bankrollCfg.riskPercent}
                    onChange={(e) =>
                      setBankrollCfg((prev) => ({
                        ...prev,
                        riskPercent: Number(e.target.value),
                      }))
                    }
                    className="w-full bg-orbit-background border border-orbit-border rounded-lg px-2.5 py-2 text-xs font-mono font-semibold text-orbit-on-color focus:outline-none focus:border-orbit-positive/70"
                  >
                    <option value={1}>1% (Conserv.)</option>
                    <option value={2}>2% (Padrão)</option>
                    <option value={3}>3% (Moderado)</option>
                    <option value={5}>5% (Agressivo)</option>
                  </select>
                </div>
              </div>
            </section>

            {/* BROKER CONNECTION & LIVE MONITOR */}
            <section
              id="captura"
              aria-label="Conexão Pocket Option e Monitor Ao Vivo"
              className="bg-orbit-surface border border-orbit-border/90 rounded-xl p-5 flex flex-col gap-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-orbit-on-color">
                  Corretora &amp; Monitor Ao Vivo
                </h2>
                <span className="text-xs text-orbit-muted">
                  {isStreamConnected ? "Espelhamento ativo" : "Ctrl + V disponível"}
                </span>
              </div>

              <video
                ref={videoRef}
                muted
                playsInline
                className={`w-full aspect-video rounded-lg border border-orbit-border bg-orbit-canvas object-contain ${
                  isStreamConnected ? "block" : "hidden"
                }`}
              />
              <canvas ref={canvasRef} className="hidden" />

              {!isStreamConnected ? (
                <div className="flex flex-col gap-3">
                  {displayCaptureBlocked ? (
                    <>
                      <div className="rounded-lg border border-orbit-warning/30 bg-orbit-warning/10 p-3 text-xs text-orbit-warning-pale leading-relaxed">
                        <strong className="font-semibold text-orbit-warning-text">
                          Espelhamento bloqueado nesta janela embutida:
                        </strong>{" "}
                        esta janela de prévia impede captura de tela dentro de iframe.
                        Use o botão <strong>Abrir em nova aba</strong> (no topo direito do
                        preview ou abaixo) para ativar o monitoramento automático RET e REV + FE, ou
                        envie um print com{" "}
                        <kbd className="px-1 py-0.5 rounded bg-orbit-canvas/30 font-mono whitespace-nowrap">
                          Ctrl + V
                        </kbd>{" "}
                        aqui mesmo.
                      </div>

                      <a
                        href={broker === "AVALON" ? AVALON_BROKER_URL : POCKET_BROKER_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full py-2.5 px-3.5 rounded-lg bg-orbit-border hover:bg-orbit-border-strong border border-orbit-border-strong text-orbit-text font-semibold text-xs transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {broker === "AVALON"
                            ? "Abrir Avalon Broker"
                            : "Abrir Pocket Option"}
                        </span>
                      </a>
                    </>
                  ) : (
                    <>
                      <p className="text-xs text-orbit-muted leading-relaxed">
                        {broker === "AVALON" ? (
                          <>
                            Abra sua aba oficial da <strong className="text-orbit-text-strong">Avalon Broker</strong>{" "}
                            em {avalonMinutes}m e clique em <strong className="text-orbit-text-strong">Conectar Aba</strong> no topo da página para ler as setas brancas automaticamente.
                          </>
                        ) : (
                          <>
                            Abra sua aba oficial da <strong className="text-orbit-text-strong">Pocket Option</strong> e clique em{" "}
                            <strong className="text-orbit-text-strong">Conectar Aba</strong> no topo da página para monitorar o gráfico.
                          </>
                        )}
                      </p>

                      <a
                        href={broker === "AVALON" ? AVALON_BROKER_URL : POCKET_BROKER_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full py-2.5 px-3.5 rounded-lg bg-orbit-border hover:bg-orbit-border-strong border border-orbit-border-strong text-orbit-text font-semibold text-xs transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {broker === "AVALON"
                            ? "Abrir Avalon Broker"
                            : "Abrir Pocket Option"}
                        </span>
                      </a>
                    </>
                  )}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className={autoCapture ? "text-orbit-positive-hover font-medium" : "text-orbit-warning-text font-medium"}>
                    {!autoCapture
                      ? "Espelhamento conectado · operações pausadas"
                      : broker === "AVALON"
                      ? `Operando · setas brancas Avalon (M${avalonMinutes})`
                      : "Operando · monitorando RET e REV + FE"}
                  </span>
                  <Button variant="ghost"
                    type="button"
                    onClick={disconnectBrokerTab}
                    className="inline-flex items-center gap-1 text-orbit-muted hover:text-orbit-negative-text transition-colors cursor-pointer"
                  >
                    <MonitorOff className="w-3.5 h-3.5" />
                    Desconectar
                  </Button>
                </div>
              )}

              {/* Paste & Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingOver(true);
                }}
                onDragLeave={() => setIsDraggingOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingOver(false);
                  processFile(e.dataTransfer.files?.[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`border border-dashed rounded-xl p-5 text-center cursor-pointer transition-colors ${
                  isDraggingOver
                    ? "border-orbit-positive-hover bg-orbit-positive/10"
                    : "border-orbit-border-strong hover:border-orbit-subtle bg-orbit-background/60"
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    processFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                  className="hidden"
                />
                <ClipboardPaste className="w-5 h-5 text-orbit-muted mx-auto mb-2" />
                <p className="text-xs font-medium text-orbit-text-strong">
                  Pressione{" "}
                  <kbd className="px-1.5 py-0.5 bg-orbit-border rounded text-orbit-positive-hover font-mono whitespace-nowrap">
                    Ctrl + V
                  </kbd>{" "}
                  para colar o print do gráfico
                </p>
                <p className="text-[11px] text-orbit-muted mt-1">
                  Ou arraste / clique aqui para selecionar uma imagem
                </p>
              </div>
            </section>

            {/* CHROME EXTENSION AUTO-CLICK DOWNLOAD */}
            <section
              aria-label="Extensão Chrome de Auto-Clique Pocket Option"
              className="bg-orbit-surface border border-orbit-border/90 rounded-xl p-5 flex flex-col gap-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Puzzle className="w-4 h-4 text-orbit-positive-hover shrink-0" />
                  <h2 className="font-display text-sm font-bold text-orbit-on-color">
                    Extensão Auto-Clique (.ZIP)
                  </h2>
                </div>
                <span
                  className={`text-xs font-medium ${
                    isExtensionOutdated
                      ? "text-orbit-warning-text"
                      : extensionConnected
                      ? "text-orbit-positive-hover"
                      : "text-orbit-muted"
                  }`}
                >
                  {isExtensionOutdated
                    ? `Versão antiga (${extensionVersion || "1.0/1.1"}) — atualize`
                    : extensionConnected
                    ? `Extensão v${extensionVersion} conectada`
                    : "Chrome / Edge"}
                </span>
              </div>

              <p className="text-xs text-orbit-muted leading-relaxed">
                Quando sair um sinal (<strong className="text-orbit-text-strong">COMPRA</strong> ou{" "}
                <strong className="text-orbit-text-strong">VENDA</strong>), a extensão clica automaticamente
                na aba da <strong className="text-orbit-text-strong">Pocket Option</strong> ou{" "}
                <strong className="text-orbit-text-strong">Avalon Broker</strong> no horário configurado (
                {entryLeadSeconds === 1 ? "1s antes da virada" : "exato na abertura"}).
              </p>

              {isExtensionOutdated && (
                <div className="rounded-lg border border-orbit-warning/40 bg-orbit-warning/10 px-3 py-2 text-xs text-orbit-warning-light leading-relaxed">
                  Seu Chrome ainda está rodando uma versão antiga da extensão. Remova a antiga em{" "}
                  <span className="font-mono">chrome://extensions</span>, carregue a pasta da{" "}
                  <strong>v1.5.7</strong> e recarregue esta página (F5).
                </div>
              )}

              {extensionStatusText && (
                <div className="rounded-lg border border-orbit-border bg-orbit-background px-3 py-2 text-xs text-orbit-positive-text">
                  {extensionStatusText}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 rounded-lg border border-orbit-border bg-orbit-background px-3 py-2 text-xs">
                <div className="text-orbit-text-secondary">
                  <span>Sinc. relógio: </span>
                  <strong className="text-orbit-positive-hover font-mono">
                    NTP{Math.abs(serverClockOffsetMs) >= 1000
                      ? ` (${serverClockOffsetMs > 0 ? "+" : ""}${Math.round(
                          serverClockOffsetMs / 1000
                        )}s PC)`
                      : ""}
                  </strong>
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor="clock-adjust" className="text-orbit-muted">
                    Ajuste fino:
                  </label>
                  <select
                    id="clock-adjust"
                    value={clockAdjustSeconds}
                    onChange={(e) => setClockAdjustSeconds(Number(e.target.value))}
                    className="bg-orbit-surface border border-orbit-border-strong rounded px-1.5 py-0.5 text-orbit-text font-mono text-xs focus:outline-none cursor-pointer"
                  >
                    {[-15, -12, -11, -10, -8, -5, -3, -2, -1, 0, 1, 2, 3, 5, 8, 10, 11, 12, 15].map(
                      (sec) => (
                        <option key={sec} value={sec}>
                          {sec > 0 ? `+${sec}s` : `${sec}s`}
                        </option>
                      )
                    )}
                  </select>
                </div>
              </div>

              <Button onClick={downloadExtension} className="w-full"><Download /><span>Baixar Extensão v1.5.7 (.ZIP)</span></Button>

              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-orbit-muted">
                  Teste direto na {broker === "AVALON" ? "Avalon Broker" : "Pocket Option"} (envia ordem agora):
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="ghost"
                    type="button"
                    onClick={() => testExtensionClick("COMPRA")}
                    className="py-2.5 px-3 rounded-lg bg-orbit-positive/15 hover:bg-orbit-positive/25 border border-orbit-positive/50 text-orbit-positive-text font-semibold text-xs transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span>Testar COMPRA</span>
                  </Button>
                  <Button variant="ghost"
                    type="button"
                    onClick={() => testExtensionClick("VENDA")}
                    className="py-2.5 px-3 rounded-lg bg-orbit-negative/15 hover:bg-orbit-negative/25 border border-orbit-negative/50 text-orbit-negative-text font-semibold text-xs transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span>Testar VENDA</span>
                  </Button>
                </div>
              </div>

              {broker === "AVALON" && (
                <Button variant="ghost"
                  type="button"
                  onClick={startAvalonCalibration}
                  className="w-full py-2 px-3.5 rounded-lg bg-orbit-border/80 hover:bg-orbit-border-strong border border-orbit-border-strong text-orbit-positive-text font-semibold text-xs transition-colors cursor-pointer"
                >
                  Calibrar Botões Avalon (Acima / Abaixo no Canvas)
                </Button>
              )}

              <ol className="text-[11px] text-orbit-muted space-y-1 pl-4 list-decimal leading-relaxed">
                <li>Extraia o arquivo ZIP baixado em uma pasta no seu computador.</li>
                <li>
                  Abra <span className="font-mono text-orbit-text-strong">chrome://extensions</span> e ative
                  o <strong>Modo do desenvolvedor</strong>.
                </li>
                <li>
                  Clique em <strong>Carregar sem compactação</strong>, selecione a pasta e recarregue esta aba.
                </li>
              </ol>
            </section>

            {previewImage && (
              <section
                aria-label="Último gráfico analisado"
                className="bg-orbit-surface border border-orbit-border/90 rounded-xl p-4"
              >
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-xs font-medium text-orbit-text-secondary">
                    Último Gráfico Analisado
                  </span>
                  <Button variant="ghost"
                    type="button"
                    onClick={() => setPreviewImage(null)}
                    className="text-xs text-orbit-subtle hover:text-orbit-text-secondary transition-colors cursor-pointer"
                  >
                    Ocultar
                  </Button>
                </div>

                {previewLoadError ? (
                  <div className="h-40 rounded-lg border border-orbit-border bg-orbit-background flex flex-col items-center justify-center text-xs text-orbit-muted gap-1">
                    <Camera className="w-5 h-5 text-orbit-subtle" />
                    <span>Pré-visualização indisponível</span>
                  </div>
                ) : (
                  <img
                    src={previewImage}
                    alt="Captura do gráfico analisado na última leitura"
                    referrerPolicy="no-referrer"
                    onError={() => setPreviewLoadError(true)}
                    className="w-full rounded-lg border border-orbit-border max-h-52 object-contain bg-orbit-canvas"
                  />
                )}
              </section>
            )}
          </div>

          {/* RIGHT COLUMN: SIGNAL CONFIRMATION + HISTORY LEDGER */}
          <div className="lg:col-span-7 flex flex-col gap-5">
            {errorMsg && (
              <div
                role="alert"
                className="bg-orbit-negative/10 border border-orbit-negative/40 text-orbit-negative-light px-4 py-3 rounded-xl text-xs flex items-start justify-between gap-3"
              >
                <div className="flex flex-col gap-2">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-orbit-negative-hover shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{errorMsg}</span>
                  </div>
                  {showOpenTabAction && (
                    <div className="pl-6">
                      <a
                        href={window.location.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orbit-positive hover:bg-orbit-positive-hover text-orbit-on-positive font-semibold text-xs transition-colors whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        <span>Abrir Painel em Nova Aba</span>
                      </a>
                    </div>
                  )}
                </div>
                <Button variant="ghost"
                  type="button"
                  onClick={() => {
                    setErrorMsg("");
                    setShowOpenTabAction(false);
                  }}
                  aria-label="Fechar aviso"
                  className="text-orbit-negative-text hover:text-orbit-on-color shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>
            )}

            <SignalCard
              broker={broker}
              avalonMinutes={avalonMinutes}
              timeframe={timeframe}
              currentSignal={currentSignal}
              currentCandleKey={currentCandleKey}
              secondsRemaining={secondsRemaining}
              operationalMode={operationalMode}
              isAnalyzing={isAnalyzing}
              confirmedCandleKeys={confirmedCandleKeys}
              onConfirmEntry={handleConfirmEntry}
              onMarkResult={markTradeResult}
            />

            <HistoryLedger
              history={history}
              currency={bankrollCfg.currency}
              onMarkResult={markTradeResult}
              onClearHistory={() => setHistory([])}
            />
          </div>
        </div>

        {/* OPERATIONAL DISCIPLINE RULES */}
        <section
          id="regras"
          aria-label="Regras operacionais"
          className="border-t border-orbit-border/80 pt-6 pb-4 grid grid-cols-1 md:grid-cols-3 gap-6"
        >
          {broker === "AVALON" ? (
            <>
              <div className="space-y-1.5">
                <h4 className="font-display text-sm font-semibold text-orbit-on-color">
                  01. Entrada Direta em Toda Seta Branca (M{avalonMinutes})
                </h4>
                <p className="text-xs text-orbit-muted leading-relaxed">
                  Toda vez que surgir seta branca na Avalon (↑ Compra ou ↓ Venda),
                  o sistema gera a entrada imediatamente, sem filtro de tendência ou bloqueio lateral.
                </p>
              </div>
              <div className="space-y-1.5">
                <h4 className="font-display text-sm font-semibold text-orbit-on-color">
                  02. Seta na Vela Anterior = Entrada na Vela Atual
                </h4>
                <p className="text-xs text-orbit-muted leading-relaxed">
                  Se a vela já estiver rodando em qualquer segundo e a seta branca estiver
                  na vela imediatamente anterior, entra na hora ali mesmo na vela atual em andamento.
                </p>
              </div>
              <div className="space-y-1.5">
                <h4 className="font-display text-sm font-semibold text-orbit-on-color">
                  03. Seta na Vela Atual & Tempo Livre ({avalonMinutes}m)
                </h4>
                <p className="text-xs text-orbit-muted leading-relaxed">
                  Se a seta estiver na vela atual no fechamento, agenda a próxima vela na hora
                  exata (0s) ou 1s antes (-1s), com validação automática WIN/LOSS/EMPATE ao final.
                </p>
              </div>
            </>
          ) : (
            <>
          <div className="space-y-1.5">
            <h4 className="font-display text-sm font-semibold text-orbit-on-color">
              01. Ciclo 4ª → 5ª Vela (M1 / M5 / M15)
            </h4>
            <p className="text-xs text-orbit-muted leading-relaxed">
              Na 4ª vela de {timeframe}, o motor lê o contexto visível e registra
              a direção antes da entrada automática na abertura da 5ª vela.
            </p>
          </div>
          <div className="space-y-1.5">
            <h4 className="font-display text-sm font-semibold text-orbit-on-color">
              02. Vencimento no Tempo Escolhido ({timeframe})
            </h4>
            <p className="text-xs text-orbit-muted leading-relaxed">
              M1 conta velas de 1 minuto, M5 de 5 minutos e M15 de 15 minutos.
              Cada entrada vence no mesmo tempo selecionado, com relógio sincronizado.
            </p>
          </div>
          <div className="space-y-1.5">
            <h4 className="font-display text-sm font-semibold text-orbit-on-color">
              03. Validação Estatística Completa
            </h4>
            <p className="text-xs text-orbit-muted leading-relaxed">
              Considera payout, empates (EMPATE), preço efetivo de entrada e
              vencimento real — tratando acertos como estatística e nunca lucro garantido.
            </p>
          </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
