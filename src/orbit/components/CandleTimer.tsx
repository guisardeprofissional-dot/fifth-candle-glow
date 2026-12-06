// @ts-nocheck -- imported verbatim from the original project
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Pause,
  Play,
} from "lucide-react";
import type { AutoCaptureMode, Timeframe, TradeSignal } from "../types/trading";
import { getNaturalCycle, type NaturalCycleRecord } from "../utils/natural-cycle";

interface CandleTimerProps {
  naturalRecord?: NaturalCycleRecord;
  broker: "POCKET_OPTION" | "AVALON";
  avalonMinutes: number;
  entryLeadSeconds: number;
  timeframe: Timeframe;
  timeLeftStr: string;
  secondsRemaining: number;
  triggerSeconds: number;
  autoCapture: boolean;
  autoMode: AutoCaptureMode;
  cycleCandleIndex: number;
  m1SecondsRemaining: number;
  targetHorarioEntrada: string;
  targetHorarioVencimento: string;
  isStreamConnected: boolean;
  isRobotRunning: boolean;
  isExtensionConnected: boolean;
  isAnalyzing: boolean;
  nextContinuousIn: number;
  activeCandleSignal: TradeSignal | null;
  isWaitingSignal: boolean;
  onToggleRobot: () => void;
}

export function CandleTimer({
  naturalRecord,
  broker,
  avalonMinutes,
  entryLeadSeconds,
  timeframe,
  timeLeftStr,
  secondsRemaining,
  triggerSeconds,
  autoCapture,
  autoMode,
  cycleCandleIndex,
  m1SecondsRemaining,
  targetHorarioEntrada,
  targetHorarioVencimento,
  isStreamConnected,
  isRobotRunning,
  isExtensionConnected,
  isAnalyzing,
  nextContinuousIn,
  activeCandleSignal,
  isWaitingSignal,
  onToggleRobot,
}: CandleTimerProps) {
  const isAvalon = broker === "AVALON";
  const isNatural = !isAvalon && timeframe === "M15";
  const natural = isNatural ? getNaturalCycle(Date.now()) : null;
  const isCycle = !isAvalon && !isNatural && autoMode === "CICLO_5M_V4_V5";
  const timeframeMinutes = isAvalon ? avalonMinutes : Number(timeframe.slice(1));
  const timeframeLabel = `${timeframeMinutes}m`;
  const totalCandleSeconds = timeframeMinutes * 60;
  const effectiveWindowSeconds = isCycle ? m1SecondsRemaining : secondsRemaining;
  const isInTriggerWindow =
    isRobotRunning &&
    (isNatural ? natural?.observing && naturalRecord?.result === "OBSERVANDO" : isCycle
      ? cycleCandleIndex === 4 && m1SecondsRemaining <= triggerSeconds
      : secondsRemaining <= triggerSeconds);

  const elapsedPercent = Math.min(
    100,
    Math.max(0, ((totalCandleSeconds - secondsRemaining) / totalCandleSeconds) * 100),
  );

  const hasIdealEntry =
    isRobotRunning &&
    activeCandleSignal &&
    (activeCandleSignal.sinal === "COMPRA" || activeCandleSignal.sinal === "VENDA");
  const signalSecondsRemaining = activeCandleSignal?.executeAtMs
    ? Math.max(0, Math.ceil((activeCandleSignal.executeAtMs - Date.now()) / 1000))
    : secondsRemaining;

  let statusLabel = "Robô parado · clique em Iniciar";
  if (isRobotRunning) {
    if (!autoCapture) {
      statusLabel = "Automação pausada";
    } else if (isNatural) {
      statusLabel = naturalRecord?.result === "COMPRA" || naturalRecord?.result === "VENDA"
        ? "Evento registrado · próximo ciclo em breve"
        : naturalRecord?.result === "SEM_EVENTO"
        ? "Ciclo encerrado · nenhum evento identificado"
        : natural?.observing ? "Observando vela anterior" : "Aguardando próximo marco M15";
    } else if (isAvalon) {
      statusLabel = `Avalon M${avalonMinutes} · Setas brancas`;
    } else if (isCycle) {
      if (cycleCandleIndex === 4) {
        statusLabel = `Avalia na 4ª vela em ${Math.max(0, m1SecondsRemaining - triggerSeconds)}s`;
      } else if (cycleCandleIndex === 5) {
        statusLabel = "5ª vela ativa · confira o evento da extensão";
      } else {
        statusLabel = `Ciclo ${timeframe} · vela ${cycleCandleIndex}/5 (avalia na 4ª)`;
      }
    } else if (!isStreamConnected) {
      statusLabel = "Aguardando espelhamento da aba";
    } else if (autoMode === "VELA") {
      statusLabel = `Checagem RET+FE aos ${triggerSeconds}s`;
    } else {
      statusLabel = `Varredura auto em ${nextContinuousIn}s`;
    }
  }

  return (
    <section
      aria-label="Relógio sincronizado da vela"
      className={`rounded-xl border p-5 transition-colors duration-200 ${
        hasIdealEntry
          ? activeCandleSignal.sinal === "COMPRA"
            ? "bg-orbit-positive-surface/35 border-orbit-positive/50"
            : "bg-orbit-negative-surface/35 border-orbit-negative/50"
          : isInTriggerWindow
            ? "bg-orbit-warning/10 border-orbit-warning/50"
            : "bg-orbit-surface border-orbit-border/90"
      }`}
    >
      <div className="flex items-center justify-between gap-3 mb-2">
        <div className="flex items-center gap-2 text-xs font-medium text-orbit-muted">
          <Clock className="w-3.5 h-3.5 text-orbit-muted shrink-0" />
          <span>
            {isNatural ? "M15 · Relógio natural (:00 / :15 / :30 / :45)" : isAvalon ? `Avalon Broker · Vela M${avalonMinutes}` : isCycle
              ? `Ciclo ${timeframeLabel} (4ª → 5ª vela) · ${isRobotRunning ? `${timeframe} ${cycleCandleIndex}/5` : "parado"}`
              : `Fechamento da vela ${timeframe}`}
          </span>
        </div>

        {isInTriggerWindow ? (
          <div className="flex items-center gap-1.5 text-xs font-semibold text-orbit-warning-text">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isNatural ? `Observação (${natural?.observationSecondsRemaining}s)` : isCycle
                ? `Avaliando 4ª vela (${effectiveWindowSeconds}s)`
                : `Janela de checagem (${secondsRemaining}s)`}
            </span>
          </div>
        ) : (
          <span
            className={`text-right text-xs font-mono tabular-nums ${
              isRobotRunning && autoCapture ? "text-orbit-positive-hover" : "text-orbit-muted"
            }`}
          >
            {statusLabel}
          </span>
        )}
      </div>

      <div className="flex items-baseline justify-between gap-4">
        <span
          className={`text-4xl font-mono font-bold tracking-normal tabular-nums ${
            isInTriggerWindow ? "text-orbit-warning-text" : "text-orbit-on-color"
          }`}
        >
          {isRobotRunning ? timeLeftStr : "00:00"}
        </span>

        <div className="text-right text-xs text-orbit-muted">
          {isNatural && natural ? (
            <div className="space-y-0.5">
              <div>Próximo ciclo: <strong className="text-orbit-text-strong font-mono">{new Date(natural.nextStartMs).toLocaleTimeString("pt-BR")}</strong></div>
              <div>Referência: <strong className="text-orbit-text-strong font-mono">{new Date(natural.referenceOpenAtMs).toLocaleTimeString("pt-BR")} → {new Date(natural.startedAtMs).toLocaleTimeString("pt-BR")}</strong></div>
            </div>
          ) : isCycle || isAvalon ? (
            <div className="space-y-0.5">
              <div>
                {isAvalon ? "Entrada próxima vela" : "Entrada 5ª vela"}:{" "}
                <strong className="text-orbit-text-strong font-mono">
                  {isRobotRunning ? targetHorarioEntrada : "--:--:--"}
                </strong>
              </div>
              <div>
                Vencimento {timeframeLabel}:{" "}
                <strong className="text-orbit-positive-hover font-mono">
                  {isRobotRunning ? targetHorarioVencimento : "--:--:--"}
                </strong>
              </div>
            </div>
          ) : (
            <>
              <span>Expiração: </span>
              <strong className="text-orbit-text-strong font-semibold">
                {timeframeMinutes === 1 ? "1 minuto" : `${timeframeMinutes} minutos`}
              </strong>
            </>
          )}
        </div>
      </div>

      <Button variant="ghost"
        type="button"
        onClick={onToggleRobot}
        className={`mt-4 w-full py-3 px-4 rounded-lg font-display font-bold text-sm transition-colors inline-flex items-center justify-center gap-2 cursor-pointer ${
          isRobotRunning
            ? "bg-orbit-negative hover:bg-orbit-negative-hover text-orbit-on-color"
            : "bg-orbit-positive hover:bg-orbit-positive-hover text-orbit-on-positive"
        }`}
      >
        {isRobotRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
        {isRobotRunning ? "Pausar robô" : "Iniciar robô"}
      </Button>

      {isRobotRunning && (
        <p className={`mt-2 text-center text-[11px] ${isExtensionConnected ? "text-orbit-positive-hover" : "text-orbit-warning-text"}`}>
          {isExtensionConnected
            ? isNatural ? "Extensão conectada · evento na vela anterior" : `Entrada automática pela extensão · 4 velas ${timeframe} → entrada na 5ª`
            : "Extensão não detectada: ative-a para o robô clicar na corretora"}
        </p>
      )}

      {isCycle ? (
        <div className="mt-4 grid grid-cols-5 gap-1.5" aria-label={`Progresso das 5 velas de ${timeframe}`}>
          {[1, 2, 3, 4, 5].map((step) => {
            const isCurrent = isRobotRunning && step === cycleCandleIndex;
            const isPast = isRobotRunning && step < cycleCandleIndex;
            const label = step === 4 ? "V4 · Avaliar" : step === 5 ? "V5 · Entrar" : `V${step}`;
            return (
              <div
                key={step}
                className={`rounded-md px-1.5 py-1 text-center text-[10px] font-mono font-semibold border transition-colors ${
                  isCurrent
                    ? step === 5
                      ? "bg-orbit-positive border-orbit-positive-text text-orbit-on-color animate-pulse"
                      : "bg-orbit-current/80 border-orbit-current-border text-orbit-on-color"
                    : isPast
                      ? "bg-orbit-positive-strong/80 border-orbit-positive-hover text-orbit-on-color"
                      : "bg-orbit-background border-orbit-border text-orbit-subtle"
                }`}
              >
                {label}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-4 h-1.5 w-full rounded-full bg-orbit-inset overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${isInTriggerWindow ? "bg-orbit-warning-hover" : "bg-orbit-positive"}`}
            style={{ width: `${isRobotRunning ? elapsedPercent : 0}%` }}
          />
        </div>
      )}

      {isRobotRunning && isAnalyzing && !hasIdealEntry && (
        <div className="mt-4 pt-3 border-t border-orbit-on-color/10 text-xs font-medium text-orbit-warning-light flex items-center gap-2">
          <span className="w-3.5 h-3.5 border-2 border-orbit-warning-text border-t-transparent rounded-full animate-spin shrink-0" />
          <span>
            {isNatural ? "Verificando a vela M15 anterior..." : isCycle
              ? `Avaliando 4 velas ${timeframe} + contexto visível (RET+FE)...`
              : "Verificando confluência RET e REV + FE..."}
          </span>
        </div>
      )}

      {isRobotRunning && !isAnalyzing && !hasIdealEntry && isWaitingSignal && (
        <div className="mt-4 pt-3 border-t border-orbit-on-color/10 text-xs text-orbit-muted">
          Sem ponto ideal agora (RET e REV + FE não alinhados) · Aguardando próximo setup
        </div>
      )}

      {hasIdealEntry && (
        <div
          role="status"
          className={`mt-4 pt-4 border-t border-orbit-on-color/10 rounded-xl font-display font-extrabold text-sm tracking-normal flex flex-wrap items-center justify-between gap-3 ${
            activeCandleSignal.sinal === "COMPRA" ? "text-orbit-positive-text" : "text-orbit-negative-text"
          }`}
        >
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            {activeCandleSignal.sinal === "COMPRA" ? (
              <ArrowUpRight className="w-5 h-5 shrink-0" />
            ) : (
              <ArrowDownRight className="w-5 h-5 shrink-0" />
            )}
            <span>ENTRADA AUTOMÁTICA: {activeCandleSignal.sinal}</span>
          </span>
          <span className="font-mono text-xs font-bold tabular-nums whitespace-nowrap">
            {signalSecondsRemaining <= 0 ? "HORÁRIO DE ENTRADA ATINGIDO" : `Execução em ${signalSecondsRemaining}s`}
          </span>
        </div>
      )}
    </section>
  );
}
