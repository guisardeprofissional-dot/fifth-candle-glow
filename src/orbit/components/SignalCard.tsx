// @ts-nocheck -- source application ported with Lovable runtime adaptations
import { Button } from "@/components/ui/button";
import { useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Equal,
  SkipForward,
  X,
} from "lucide-react";
import type {
  BrokerId,
  CurrencyCode,
  IndicatorBias,
  OperationalMode,
  TradeResult,
  TradeSignal,
} from "../types/trading";

interface SignalCardProps {
  broker: BrokerId;
  avalonMinutes: number;
  timeframe: string;
  currentSignal: TradeSignal | null;
  currentCandleKey: string;
  secondsRemaining: number;
  operationalMode: OperationalMode;
  isAnalyzing: boolean;
  confirmedCandleKeys: Record<string, boolean>;
  onConfirmEntry: (candleKey: string) => void;
  onMarkResult: (id: number, res: TradeResult) => void;
}

function formatMoney(value: number, currency: CurrencyCode): string {
  const prefix = currency === "BRL" ? "R$" : "$";
  return `${prefix} ${value.toFixed(2)}`;
}

function getBiasTextClass(bias: IndicatorBias): string {
  if (bias === "COMPRA") return "text-orbit-positive-hover";
  if (bias === "VENDA") return "text-orbit-negative-hover";
  return "text-orbit-muted";
}

function getBiasLabel(bias: IndicatorBias): string {
  if (bias === "COMPRA") return "COMPRA";
  if (bias === "VENDA") return "VENDA";
  return "NEUTRO (SEM SINAL)";
}

export function SignalCard({
  broker,
  avalonMinutes,
  timeframe,
  currentSignal,
  currentCandleKey,
  secondsRemaining,
  operationalMode,
  isAnalyzing,
  confirmedCandleKeys,
  onConfirmEntry,
  onMarkResult,
}: SignalCardProps) {
  const [showDetails, setShowDetails] = useState(true);

  const isWaiting = currentSignal?.sinal === "AGUARDAR";
  const isIdealTrade =
    currentSignal?.sinal === "COMPRA" || currentSignal?.sinal === "VENDA";
  const effectiveOpMode = currentSignal?.operationalMode || operationalMode;
  const isAvalonMode =
    (currentSignal?.broker || broker) === "AVALON" ||
    effectiveOpMode === "SETA_BRANCA_M1";
  const isOperationalCycle = effectiveOpMode === "OPERACIONAL_V4_V5";

  const chancePositivo = currentSignal ? currentSignal.chancePositivo : 0;
  const payoutNumeric = currentSignal
    ? parseFloat(currentSignal.payout.replace(/[^\d.]/g, ""))
    : NaN;
  const lowPayoutWarning =
    isIdealTrade && !Number.isNaN(payoutNumeric) && payoutNumeric < 70;

  const rep = currentSignal?.relatorio;
  const isForCurrentUpcomingCandle = Boolean(
    currentSignal &&
      (currentSignal.candleKey === currentCandleKey ||
        currentSignal.executeNow ||
        currentSignal.isSimulation)
  );
  const isConfirmed = Boolean(
    currentSignal && confirmedCandleKeys[currentSignal.candleKey]
  );

  const signalMinutesMatch = currentSignal?.timeframe?.match(/^M(\d+)$/i);
  const signalMinutes = signalMinutesMatch
    ? parseInt(signalMinutesMatch[1], 10)
    : isAvalonMode
    ? avalonMinutes
    : 5;

  return (
    <section
      id="mesa"
      aria-label="Sinal operacional"
      className="bg-orbit-surface border border-orbit-border/90 rounded-xl p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h2 className="font-display text-base font-bold text-orbit-on-color">
            {broker === "AVALON"
              ? `Mesa Avalon Broker (M${avalonMinutes} · Setas Brancas)`
              : operationalMode === "OPERACIONAL_V4_V5"
              ? `Mesa Operacional ${timeframe} (4ª → 5ª Vela) · RET e REV + FE`
              : "Mesa Seletiva · Estratégia RET e REV + FE"}
          </h2>
          <p className="text-xs text-orbit-muted mt-0.5">
            {broker === "AVALON"
              ? `Entra em toda seta branca (↑ Compra / ↓ Venda) — se a seta estiver na vela anterior, entra na vela atual; se na atual, na próxima (${avalonMinutes} ${avalonMinutes === 1 ? "minuto" : "minutos"})`
              : operationalMode === "OPERACIONAL_V4_V5"
              ? `Avalia 4 velas de ${timeframe} e entra automaticamente na quinta, com vencimento no mesmo tempo`
              : "Só indica entrada quando RET e REV (±9/±10) e FE (Cruzamento/Engolfo) coincidem no ponto ideal"}
          </p>
        </div>

        {currentSignal && !isAnalyzing && (
          <div className="flex items-center gap-2 text-xs text-orbit-muted font-mono tabular-nums">
            <span>Leitura #{currentSignal.candleNumero}</span>
            <span aria-hidden="true">·</span>
            <span>{currentSignal.hora}</span>
            {currentSignal.isSimulation && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-orbit-warning-text font-sans font-medium">
                  Simulação
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {isAnalyzing ? (
        <div className="py-12 px-6 rounded-xl border border-orbit-border/80 bg-orbit-background/70 flex flex-col items-center justify-center text-center gap-3">
          <div className="w-9 h-9 border-2 border-orbit-positive border-t-transparent rounded-full animate-spin" />
          <div>
            <p className="text-sm font-semibold text-orbit-on-color">
              {broker === "AVALON"
                ? `Lendo setas brancas na Avalon Broker (M${avalonMinutes})`
                : "Avaliando ciclo RET e REV + FE (M1 / M5 / M15)"}
            </p>
            <p className="text-xs text-orbit-muted mt-1">
              {broker === "AVALON"
                ? "Verificando seta ↑ Compra / ↓ Venda na vela anterior e na vela atual..."
                : `Lendo 4 velas de ${timeframe} antes da quinta vela...`}
            </p>
          </div>
        </div>
      ) : !currentSignal ? (
        <div className="py-12 px-6 rounded-xl border border-orbit-border/80 bg-orbit-background/60 flex flex-col items-center justify-center text-center gap-2">
          <p className="text-sm font-medium text-orbit-text-strong">
            {broker === "AVALON"
              ? `Aguardando sinal na Avalon Broker (M${avalonMinutes})`
              : "Aguardando sinal na Pocket Option"}
          </p>
          <p className="text-xs text-orbit-muted max-w-md leading-relaxed">
            {broker === "AVALON"
              ? `Use o botão Conectar Aba no topo para espelhar a Avalon em M${avalonMinutes} ou cole um print com `
              : "Use o botão Conectar Aba no topo para espelhar a Pocket Option ou cole um print com "}
            <kbd className="px-1.5 py-0.5 rounded bg-orbit-border text-orbit-text-strong font-mono text-[11px] whitespace-nowrap">
              Ctrl + V
            </kbd>
            .
          </p>
        </div>
      ) : isWaiting ? (
        /* AGUARDAR — NO TRADE RECOMMENDED */
        <div className="rounded-xl p-6 border border-orbit-border bg-orbit-background/75 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-orbit-muted">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-semibold text-orbit-on-color">
                {currentSignal.ativo}
              </span>
              <span aria-hidden="true" className="text-orbit-divider">·</span>
              <span className="font-mono">
                {currentSignal.timeframe} · Cotação: {currentSignal.precoAtual}
              </span>
            </div>
            <span className="font-display font-bold text-orbit-warning-text">
              {isAvalonMode
                ? "AGUARDAR · SEM SETA BRANCA RECENTE"
                : "AGUARDAR · SEM ENTRADA IDEAL"}
            </span>
          </div>

          <div className="rounded-lg border border-orbit-border/90 bg-orbit-surface p-4">
            <div className="text-lg font-display font-bold text-orbit-text">
              {isAvalonMode
                ? "Aguardando próxima seta branca na vela atual ou anterior"
                : "Nenhuma operação recomendada nesta leitura"}
            </div>
            <p className="text-xs text-orbit-text-secondary mt-1 leading-relaxed">
              {currentSignal.motivo}
            </p>
          </div>

          {rep && !isAvalonMode && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg border border-orbit-border bg-orbit-surface p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-orbit-text-secondary">
                    1. Indicador RET e REV (±9 / ±10)
                  </span>
                  <span className={`font-mono font-bold ${getBiasTextClass(rep.retRevStatus)}`}>
                    {getBiasLabel(rep.retRevStatus)}
                  </span>
                </div>
                <div className="text-orbit-text-strong font-medium">{rep.retRevNivel}</div>
                <div className="text-orbit-muted leading-relaxed">{rep.retRevLeitura}</div>
              </div>

              <div className="rounded-lg border border-orbit-border bg-orbit-surface p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-orbit-text-secondary">
                    2. Indicador FE (Cruzamento / Engolfo)
                  </span>
                  <span className={`font-mono font-bold ${getBiasTextClass(rep.feStatus)}`}>
                    {getBiasLabel(rep.feStatus)}
                  </span>
                </div>
                <div className="text-orbit-text-strong font-medium">{rep.feGatilho}</div>
                <div className="text-orbit-muted leading-relaxed">{rep.feLeitura}</div>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* COMPRA OR VENDA */
        <div
          className={`rounded-xl p-6 border transition-colors ${
            currentSignal.sinal === "COMPRA"
              ? "bg-orbit-positive-surface/30 border-orbit-positive/60"
              : "bg-orbit-negative-surface/30 border-orbit-negative/60"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-orbit-text-secondary mb-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-semibold text-orbit-on-color">
                {currentSignal.ativo}
              </span>
              <span aria-hidden="true" className="text-orbit-divider">·</span>
              <span className="font-mono">
                Ref.: {currentSignal.horarioEntrada} → Venc.:{" "}
                {currentSignal.horarioVencimento || `${signalMinutes}m`}
              </span>
              <span aria-hidden="true" className="text-orbit-divider">·</span>
              <span className="font-mono">
                Preço Ref.: {currentSignal.precoReferencia || currentSignal.precoAtual}
              </span>
            </div>

            <span
              className={`font-display font-bold tracking-normal ${
                currentSignal.sinal === "COMPRA"
                  ? "text-orbit-positive-text"
                  : "text-orbit-negative-text"
              }`}
            >
              {isAvalonMode
                ? currentSignal.executeNow
                  ? `SETA NA VELA ANTERIOR → ENTRADA NA VELA ATUAL · ${currentSignal.timeframe}`
                  : `SETA BRANCA AVALON → PRÓXIMA VELA · ${currentSignal.timeframe}`
                : currentSignal.setupIdeal
                ? "CONFLUÊNCIA IDEAL RET e REV + FE"
                : isOperationalCycle
                ? "HIPÓTESE OPERACIONAL 4ª→5ª VELA"
                : "CONFLUÊNCIA RET e REV + FE"}
            </span>
          </div>

          {/* PROMINENT NEXT-CANDLE ACTION BUTTON */}
          <div className="mb-5">
            <div role="status" className={`w-full py-4 px-5 rounded-lg flex flex-wrap items-center justify-between gap-4 border ${currentSignal.sinal === "COMPRA" ? "bg-orbit-positive-strong text-orbit-on-color border-orbit-positive-hover" : "bg-orbit-negative-strong text-orbit-on-color border-orbit-negative-hover"}`}>
              <div className="min-w-0 flex-1">
                <div className="text-xl font-bold break-words">{currentSignal.sinal} AUTOMÁTICA {isAvalonMode ? currentSignal.executeNow ? "NA VELA ATUAL" : "NA PRÓXIMA VELA" : "NA 5ª VELA"} ({signalMinutes}m)</div>
                <div className="mt-1 text-xs">Entrada programada sem confirmação · {formatMoney(currentSignal.valorEntrada, currentSignal.moeda)} às {currentSignal.horarioEntrada}</div>
              </div>
              <div className="text-xs font-mono">{chancePositivo}% prob. técnica</div>
            </div>
          </div>

          {/* Entry & Validation Horizon Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-4 border-y border-orbit-on-color/10">
            <div>
              <span className="block text-[11px] text-orbit-muted mb-1">
                Valor de Entrada
              </span>
              <span className="font-mono text-base font-bold text-orbit-on-color tabular-nums">
                {formatMoney(currentSignal.valorEntrada, currentSignal.moeda)}
              </span>
            </div>

            <div>
              <span className="block text-[11px] text-orbit-muted mb-1">
                Preço Ref. / Efetivo
              </span>
              <span
                className="font-mono text-sm font-semibold text-orbit-text tabular-nums block truncate"
                title={currentSignal.precoEfetivoEntrada || currentSignal.taxaEntrada}
              >
                {currentSignal.precoEfetivoEntrada ||
                  currentSignal.precoReferencia ||
                  currentSignal.taxaEntrada}
              </span>
            </div>

            <div>
              <span className="block text-[11px] text-orbit-muted mb-1">
                Entrada → Vencimento ({`${signalMinutes}m`})
              </span>
              <span className="font-mono text-sm font-semibold text-orbit-text tabular-nums">
                {currentSignal.horarioEntrada} →{" "}
                {currentSignal.horarioVencimento ||
                  (`${signalMinutes}m`)}
              </span>
            </div>

            <div>
              <span className="block text-[11px] text-orbit-muted mb-1">
                Payout / Retorno Líq.
              </span>
              <span className="font-mono text-sm font-semibold text-orbit-positive-hover tabular-nums">
                {currentSignal.payout} · +
                {formatMoney(currentSignal.retornoEstimado, currentSignal.moeda)}
              </span>
            </div>
          </div>

          {(currentSignal.ocorrenciaSincronizacao ||
            typeof currentSignal.atrasoProcessamentoMs === "number" ||
            typeof currentSignal.atrasoExecucaoMs === "number") && (
            <div className="mt-3 text-[11px] font-mono text-orbit-text-secondary flex flex-wrap items-center gap-3">
              {typeof currentSignal.atrasoProcessamentoMs === "number" && (
                <span>Proc.: {currentSignal.atrasoProcessamentoMs}ms</span>
              )}
              {typeof currentSignal.atrasoExecucaoMs === "number" && (
                <span>Exec.: {currentSignal.atrasoExecucaoMs}ms</span>
              )}
              {currentSignal.ocorrenciaSincronizacao && (
                <span className="text-orbit-warning-text">
                  Sinc.: {currentSignal.ocorrenciaSincronizacao}
                </span>
              )}
            </div>
          )}

          {lowPayoutWarning && (
            <p className="mt-3 text-xs text-orbit-warning-text">
              Aviso: payout atual abaixo de 70% ({currentSignal.payout}) reduz o
              retorno líquido desta operação.
            </p>
          )}

          {/* Details */}
          {rep && (
            <div className="mt-4 pt-4 border-t border-orbit-on-color/10">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-orbit-on-color">
                    {isAvalonMode
                      ? "Leitura Visual Avalon (Seta Branca M1)"
                      : `Leitura Técnica (${timeframe} · 4 velas · RET e REV + FE)`}
                  </span>
                  {currentSignal.reportPending && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-orbit-warning-text">
                      <span className="w-2.5 h-2.5 border border-orbit-warning-text border-t-transparent rounded-full animate-spin" />
                      Detalhando...
                    </span>
                  )}
                </div>
                <Button variant="ghost"
                  type="button"
                  onClick={() => setShowDetails((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs text-orbit-text-secondary hover:text-orbit-on-color transition-colors cursor-pointer"
                >
                  <span>{showDetails ? "Recolher" : "Ver detalhes"}</span>
                  {showDetails ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </Button>
              </div>

              {showDetails && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-orbit-background/55 rounded-lg p-4 border border-orbit-on-color/5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-orbit-muted">
                        {isAvalonMode ? "Seta Branca na Vela" : "Indicador RET e REV"}
                      </span>
                      <span className={`font-mono font-bold ${getBiasTextClass(rep.retRevStatus)}`}>
                        {rep.retRevStatus}
                      </span>
                    </div>
                    <div className="text-orbit-on-color font-medium">{rep.retRevNivel}</div>
                    <div className="text-orbit-text-secondary leading-relaxed">{rep.retRevLeitura}</div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-orbit-muted">
                        {isAvalonMode ? "Confirmação Próxima Vela (M1)" : "Indicador FE"}
                      </span>
                      <span className={`font-mono font-bold ${getBiasTextClass(rep.feStatus)}`}>
                        {rep.feStatus}
                      </span>
                    </div>
                    <div className="text-orbit-on-color font-medium">{rep.feGatilho}</div>
                    <div className="text-orbit-text-secondary leading-relaxed">{rep.feLeitura}</div>
                  </div>

                  <div className="sm:col-span-2 pt-2 border-t border-orbit-on-color/10 space-y-1">
                    <div className="text-orbit-text-strong">
                      <strong className="text-orbit-on-color">Leitura: </strong>
                      {rep.confluencia}
                    </div>
                    <div className="text-orbit-muted">
                      <strong className="text-orbit-text-secondary">Filtro: </strong>
                      {rep.filtroQualidade}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="mt-5 pt-4 border-t border-orbit-on-color/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-orbit-text-secondary font-medium">
                Validar resultado no vencimento ({`${signalMinutes}m`}):
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="ghost"
                  type="button"
                  onClick={() => onMarkResult(currentSignal.id, "WIN")}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    currentSignal.resultado === "WIN"
                      ? "bg-orbit-positive text-orbit-on-positive"
                      : "bg-orbit-positive/15 text-orbit-positive-text hover:bg-orbit-positive/25 border border-orbit-positive/30"
                  }`}
                >
                  <Check className="w-3.5 h-3.5" />
                  WIN
                </Button>
                <Button variant="ghost"
                  type="button"
                  onClick={() => onMarkResult(currentSignal.id, "LOSS")}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    currentSignal.resultado === "LOSS"
                      ? "bg-orbit-negative text-orbit-on-color"
                      : "bg-orbit-negative/15 text-orbit-negative-text hover:bg-orbit-negative/25 border border-orbit-negative/30"
                  }`}
                >
                  <X className="w-3.5 h-3.5" />
                  LOSS
                </Button>
                <Button variant="ghost"
                  type="button"
                  onClick={() => onMarkResult(currentSignal.id, "EMPATE")}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    currentSignal.resultado === "EMPATE"
                      ? "bg-orbit-warning text-orbit-on-positive"
                      : "bg-orbit-warning/15 text-orbit-warning-text hover:bg-orbit-warning/25 border border-orbit-warning/30"
                  }`}
                >
                  <Equal className="w-3.5 h-3.5" />
                  Empate
                </Button>
                <Button variant="ghost"
                  type="button"
                  onClick={() => onMarkResult(currentSignal.id, "PULADO")}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    currentSignal.resultado === "PULADO"
                      ? "bg-orbit-border-strong text-orbit-on-color"
                      : "bg-orbit-border text-orbit-text-secondary hover:bg-orbit-border-strong"
                  }`}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  Pular
                </Button>
              </div>
            </div>
            <p className="text-[11px] text-orbit-muted">
              Validação considera payout, empates, preço efetivo e vencimento real; uma hipótese correta não representa lucro garantido.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
