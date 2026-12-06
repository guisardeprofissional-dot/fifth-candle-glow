// @ts-nocheck -- source application ported with Lovable runtime adaptations
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { Download, Eye, Search, Trash2, X } from "lucide-react";
import type { CurrencyCode, TradeResult, TradeSignal } from "../types/trading";

interface HistoryLedgerProps {
  history: TradeSignal[];
  currency: CurrencyCode;
  onMarkResult: (id: number, res: TradeResult) => void;
  onClearHistory: () => void;
}

type ResultFilter = "TODOS" | "WIN" | "LOSS" | "EMPATE" | "PENDENTE";

function formatMoney(value: number, currency: CurrencyCode): string {
  const prefix = currency === "BRL" ? "R$" : "$";
  return `${prefix} ${value.toFixed(2)}`;
}

function getChance(item: TradeSignal): number {
  if (typeof item.chancePositivo === "number" && item.chancePositivo > 0) {
    return item.chancePositivo;
  }
  const parsed = parseInt((item.confianca || "").replace(/[^\d]/g, ""), 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function HistoryLedger({
  history,
  currency,
  onMarkResult,
  onClearHistory,
}: HistoryLedgerProps) {
  const [filter, setFilter] = useState<ResultFilter>("TODOS");
  const [searchQuery, setSearchQuery] = useState("");
  const [inspectedEntry, setInspectedEntry] = useState<TradeSignal | null>(null);

  const wins = history.filter((h) => h.resultado === "WIN");
  const losses = history.filter((h) => h.resultado === "LOSS");
  const ties = history.filter((h) => h.resultado === "EMPATE");
  const pendingCount = history.filter((h) => h.resultado === "PENDENTE").length;

  const totalDecided = wins.length + losses.length;
  const winRate =
    totalDecided > 0 ? Math.round((wins.length / totalDecided) * 100) : 0;

  // Ties (EMPATE) return stake without net profit or loss
  const grossProfit = wins.reduce((acc, w) => acc + (w.retornoEstimado || 0), 0);
  const grossLoss = losses.reduce((acc, l) => acc + (l.valorEntrada || 0), 0);
  const sessionNet = grossProfit - grossLoss;

  const callWins = wins.filter((h) => h.sinal === "COMPRA").length;
  const callLosses = losses.filter((h) => h.sinal === "COMPRA").length;
  const putWins = wins.filter((h) => h.sinal === "VENDA").length;
  const putLosses = losses.filter((h) => h.sinal === "VENDA").length;
  const m1Wins = wins.filter((h) => h.timeframe === "M1").length;
  const m1Losses = losses.filter((h) => h.timeframe === "M1").length;
  const m5Wins = wins.filter((h) => h.timeframe === "M5").length;
  const m5Losses = losses.filter((h) => h.timeframe === "M5").length;
  const m15Wins = wins.filter((h) => h.timeframe === "M15").length;
  const m15Losses = losses.filter((h) => h.timeframe === "M15").length;
  const otherTfWins = wins.filter(
    (h) => h.timeframe !== "M1" && h.timeframe !== "M5" && h.timeframe !== "M15"
  ).length;
  const otherTfLosses = losses.filter(
    (h) => h.timeframe !== "M1" && h.timeframe !== "M5" && h.timeframe !== "M15"
  ).length;

  const assetStats = Array.from(
    history.reduce((map, item) => {
      if (item.resultado !== "WIN" && item.resultado !== "LOSS") return map;
      const key = item.ativo || "Não identificado";
      const cur = map.get(key) || { wins: 0, losses: 0 };
      if (item.resultado === "WIN") cur.wins += 1;
      else cur.losses += 1;
      map.set(key, cur);
      return map;
    }, new Map<string, { wins: number; losses: number }>())
  );

  const filteredHistory = history.filter((item) => {
    if (filter !== "TODOS" && item.resultado !== filter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        item.motivo.toLowerCase().includes(q) ||
        item.zona.toLowerCase().includes(q) ||
        item.ativo.toLowerCase().includes(q) ||
        item.sinal.toLowerCase().includes(q) ||
        (item.broker || "").toLowerCase().includes(q) ||
        (item.relatorio?.retRevNivel || "").toLowerCase().includes(q) ||
        (item.relatorio?.feGatilho || "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const exportCsvReport = () => {
    if (history.length === 0) return;

    const escapeCsv = (val: string | number) =>
      `"${String(val).replace(/"/g, '""')}"`;

    const headers = [
      "Entrada #",
      "Corretora",
      "Modo",
      "Horario Referencia",
      "Horario Vencimento",
      "Emitido",
      "Timeframe",
      "Ativo",
      "Direcao",
      "Probabilidade (%)",
      "Payout",
      "Preco Referencia",
      "Preco Efetivo Entrada",
      "Preco Final",
      "Diferenca Preco",
      "Direcao Movimento",
      "Valor Entrada",
      "Retorno Liquido Estimado",
      "Resultado",
      "Atraso Proc. (ms)",
      "Atraso Exec. (ms)",
      "Ocorrencia Sincronizacao",
      "RET e REV Status",
      "RET e REV Nivel",
      "FE Status",
      "FE Gatilho",
      "Confluencia",
    ];

    const rows = history.map((item) => {
      const r = item.relatorio;
      const netEst =
        item.resultado === "WIN"
          ? item.retornoEstimado || 0
          : item.resultado === "LOSS"
          ? -(item.valorEntrada || 0)
          : 0;
      return [
        item.candleNumero || "",
        item.broker === "AVALON" ? "Avalon Broker" : "Pocket Option",
        item.operationalMode || "SELETIVO",
        item.horarioEntrada || item.hora,
        item.horarioVencimento || "",
        item.hora,
        item.timeframe,
        item.ativo,
        item.sinal,
        getChance(item),
        item.payout || "",
        item.precoReferencia || item.precoAtual || "",
        item.precoEfetivoEntrada || "",
        item.precoFinal || "",
        item.diferencaPreco || "",
        item.direcaoMovimento || "",
        (item.valorEntrada || 0).toFixed(2),
        netEst.toFixed(2),
        item.resultado,
        item.atrasoProcessamentoMs ?? "",
        item.atrasoExecucaoMs ?? "",
        item.ocorrenciaSincronizacao || "",
        r?.retRevStatus || "",
        r?.retRevNivel || "",
        r?.feStatus || "",
        r?.feGatilho || "",
        r?.confluencia || item.motivo,
      ];
    });

    const csvContent =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map(escapeCsv).join(";")).join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const today = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `validacao-orbit-${today}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <section
      id="historico"
      aria-label="Relatório de validação estatística por corretora"
      className="bg-orbit-surface border border-orbit-border/90 rounded-xl p-6 flex flex-col gap-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-orbit-border/80">
        <div>
          <h3 className="font-display text-base font-bold text-orbit-on-color">
            Histórico e Validação Estatística
          </h3>
          <p className="text-xs text-orbit-muted mt-0.5">
            Registra corretora, preço de referência, vencimento real (1m/5m/15m), empates, atrasos e resultado com payout
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
          <div>
            <span className="block text-[11px] text-orbit-muted font-sans">
              Acertos
            </span>
            <span className="text-sm font-bold text-orbit-positive-hover">
              {wins.length}
            </span>
          </div>

          <div className="h-7 w-px bg-orbit-border" aria-hidden="true" />

          <div>
            <span className="block text-[11px] text-orbit-muted font-sans">
              Perdas
            </span>
            <span className="text-sm font-bold text-orbit-negative-hover">
              {losses.length}
            </span>
          </div>

          <div className="h-7 w-px bg-orbit-border" aria-hidden="true" />

          <div>
            <span className="block text-[11px] text-orbit-muted font-sans">
              Empates
            </span>
            <span className="text-sm font-bold text-orbit-warning-text">
              {ties.length}
            </span>
          </div>

          <div className="h-7 w-px bg-orbit-border" aria-hidden="true" />

          <div>
            <span className="block text-[11px] text-orbit-muted font-sans">
              Assertividade
            </span>
            <span className="text-sm font-bold text-orbit-on-color">{winRate}%</span>
          </div>

          <div className="h-7 w-px bg-orbit-border" aria-hidden="true" />

          <div>
            <span className="block text-[11px] text-orbit-muted font-sans">
              Saldo Líq. (c/ payout)
            </span>
            <span
              className={`text-sm font-bold ${
                sessionNet > 0
                  ? "text-orbit-positive-hover"
                  : sessionNet < 0
                  ? "text-orbit-negative-hover"
                  : "text-orbit-text-strong"
              }`}
            >
              {sessionNet >= 0 ? "+" : "-"}
              {formatMoney(Math.abs(sessionNet), currency)}
            </span>
          </div>
        </div>
      </div>

      {/* Win vs Loss Visual Breakdown */}
      <div className="space-y-2.5">
        <div className="h-2 w-full rounded-full bg-orbit-inset overflow-hidden flex">
          {totalDecided > 0 ? (
            <>
              <div
                className="h-full bg-orbit-positive transition-all duration-300"
                style={{ width: `${(wins.length / totalDecided) * 100}%` }}
                title={`Acertos: ${wins.length}`}
              />
              <div
                className="h-full bg-orbit-negative transition-all duration-300"
                style={{ width: `${(losses.length / totalDecided) * 100}%` }}
                title={`Perdas: ${losses.length}`}
              />
            </>
          ) : (
            <div className="h-full w-full bg-orbit-border" />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-orbit-muted font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              COMPRA:{" "}
              <strong className="text-orbit-text-strong">
                {callWins}W / {callLosses}L
              </strong>
            </span>
            <span aria-hidden="true" className="text-orbit-border-strong">·</span>
            <span>
              VENDA:{" "}
              <strong className="text-orbit-text-strong">
                {putWins}W / {putLosses}L
              </strong>
            </span>
            <span aria-hidden="true" className="text-orbit-border-strong">·</span>
            <span>
              M1:{" "}
              <strong className="text-orbit-text-strong">
                {m1Wins}W / {m1Losses}L
              </strong>
            </span>
            <span aria-hidden="true" className="text-orbit-border-strong">·</span>
            <span>
              M5:{" "}
              <strong className="text-orbit-text-strong">
                {m5Wins}W / {m5Losses}L
              </strong>
            </span>
            <span aria-hidden="true" className="text-orbit-border-strong">·</span>
            <span>
              M15:{" "}
              <strong className="text-orbit-text-strong">
                {m15Wins}W / {m15Losses}L
              </strong>
            </span>
            {(otherTfWins > 0 || otherTfLosses > 0) && (
              <>
                <span aria-hidden="true" className="text-orbit-border-strong">·</span>
                <span>
                  Outros:{" "}
                  <strong className="text-orbit-text-strong">
                    {otherTfWins}W / {otherTfLosses}L
                  </strong>
                </span>
              </>
            )}
          </div>
          <span>Pendentes: {pendingCount}</span>
        </div>

        {assetStats.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-orbit-muted font-mono tabular-nums">
            <span className="font-sans text-orbit-muted">Por ativo:</span>
            {assetStats.map(([asset, st], idx) => {
              const rate = Math.round((st.wins / (st.wins + st.losses)) * 100);
              return (
                <span key={asset} className="inline-flex items-center gap-1.5">
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-orbit-border-strong">·</span>
                  )}
                  <strong className="text-orbit-text-strong">{asset}</strong>
                  <span>
                    {st.wins}W/{st.losses}L ({rate}%)
                  </span>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Filter, Search & Export Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-orbit-background border border-orbit-border/80">
          {(
            [
              { id: "TODOS", label: "Todos" },
              { id: "WIN", label: "Acertos" },
              { id: "LOSS", label: "Perdas" },
              { id: "EMPATE", label: "Empates" },
              { id: "PENDENTE", label: "Pendentes" },
            ] as const
          ).map((tab) => (
            <Button variant="ghost"
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filter === tab.id
                  ? "bg-orbit-border text-orbit-on-color"
                  : "text-orbit-muted hover:text-orbit-text-strong"
              }`}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
          <div className="relative flex-1 sm:w-44">
            <Search className="w-3.5 h-3.5 text-orbit-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtrar ativo ou sinal..."
              className="w-full bg-orbit-background border border-orbit-border rounded-lg pl-8 pr-3 py-1.5 text-xs text-orbit-text-strong placeholder:text-orbit-subtle focus:outline-none focus:border-orbit-positive/70"
            />
          </div>

          {history.length > 0 && (
            <>
              <Button variant="ghost"
                type="button"
                onClick={exportCsvReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-orbit-border hover:bg-orbit-border-strong text-orbit-text-strong transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Baixar relatório completo em CSV"
              >
                <Download className="w-3.5 h-3.5" />
                Exportar CSV
              </Button>

              <Button variant="ghost"
                type="button"
                onClick={() => {
                  setInspectedEntry(null);
                  onClearHistory();
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-orbit-muted hover:text-orbit-negative-text hover:bg-orbit-negative/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Limpar histórico da sessão"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Limpar
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Inspector Drawer */}
      {inspectedEntry && (
        <div className="rounded-xl border border-orbit-border-strong bg-orbit-background p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-orbit-border">
            <div className="font-semibold text-orbit-on-color">
              Registro #{inspectedEntry.candleNumero} ·{" "}
              {inspectedEntry.broker === "AVALON" ? "Avalon Broker" : "Pocket Option"} ·{" "}
              {inspectedEntry.ativo} ({inspectedEntry.horarioEntrada} → {inspectedEntry.horarioVencimento || inspectedEntry.timeframe})
            </div>
            <Button variant="ghost"
              type="button"
              onClick={() => setInspectedEntry(null)}
              className="text-orbit-muted hover:text-orbit-on-color cursor-pointer"
              aria-label="Fechar detalhes da entrada"
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-orbit-text-secondary">
            <div>
              <span className="text-orbit-subtle">Preço Ref. / Efetivo: </span>
              {inspectedEntry.precoReferencia || inspectedEntry.precoAtual}
              {inspectedEntry.precoEfetivoEntrada
                ? ` / Efetivo: ${inspectedEntry.precoEfetivoEntrada}`
                : ""}
            </div>
            <div>
              <span className="text-orbit-subtle">Preço Final / Dif.: </span>
              {inspectedEntry.precoFinal || "—"}
              {inspectedEntry.diferencaPreco ? ` (${inspectedEntry.diferencaPreco})` : ""}
              {inspectedEntry.direcaoMovimento ? ` · ${inspectedEntry.direcaoMovimento}` : ""}
            </div>
            <div>
              <span className="text-orbit-subtle">Sincronização / Atrasos: </span>
              Proc. {inspectedEntry.atrasoProcessamentoMs ?? 0}ms
              {typeof inspectedEntry.atrasoExecucaoMs === "number"
                ? ` · Exec. ${inspectedEntry.atrasoExecucaoMs}ms`
                : ""}
              {inspectedEntry.ocorrenciaSincronizacao
                ? ` · ${inspectedEntry.ocorrenciaSincronizacao}`
                : ""}
            </div>
            <div>
              <span className="text-orbit-subtle">Payout / Stake: </span>
              {inspectedEntry.payout} · {formatMoney(inspectedEntry.valorEntrada, inspectedEntry.moeda || currency)}
            </div>
            {inspectedEntry.relatorio && (
              <>
                <div>
                  <span className="text-orbit-subtle">RET e REV: </span>
                  {inspectedEntry.relatorio.retRevNivel} — {inspectedEntry.relatorio.retRevLeitura}
                </div>
                <div>
                  <span className="text-orbit-subtle">Indicador FE: </span>
                  {inspectedEntry.relatorio.feGatilho} — {inspectedEntry.relatorio.feLeitura}
                </div>
                <div className="sm:col-span-2">
                  <span className="text-orbit-subtle">Confluência: </span>
                  {inspectedEntry.relatorio.confluencia}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Table or Empty State */}
      {history.length === 0 ? (
        <div className="py-10 text-center border border-orbit-border/70 rounded-lg bg-orbit-background/50">
          <p className="text-sm text-orbit-text-secondary font-medium">
            Nenhuma hipótese registrada ainda
          </p>
          <p className="text-xs text-orbit-subtle mt-1">
            As entradas de cada corretora serão registradas aqui com o tempo e vencimento selecionados.
          </p>
        </div>
      ) : filteredHistory.length === 0 ? (
        <div className="py-8 text-center border border-orbit-border/70 rounded-lg bg-orbit-background/50">
          <p className="text-xs text-orbit-muted">
            Nenhum registro corresponde ao filtro selecionado.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="text-orbit-muted border-b border-orbit-border sticky top-0 bg-orbit-surface">
              <tr>
                <th className="py-2.5 pr-2 font-medium">#</th>
                <th className="py-2.5 px-2 font-medium">Entrada → Venc.</th>
                <th className="py-2.5 px-2 font-medium">Ativo</th>
                <th className="py-2.5 px-2 font-medium">Direção</th>
                <th className="py-2.5 px-2 font-medium">Ref. → Final (Dif.)</th>
                <th className="py-2.5 px-2 font-medium text-right">Valor</th>
                <th className="py-2.5 pl-2 font-medium text-right">Resultado</th>
                <th className="py-2.5 pl-2 font-medium text-right">Ver</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-orbit-border/60">
              {filteredHistory.map((item) => {
                const refPrice =
                  item.precoEfetivoEntrada ||
                  item.precoReferencia ||
                  item.precoAtual;
                return (
                  <tr
                    key={item.id}
                    className="hover:bg-orbit-border/30 transition-colors h-10"
                  >
                    <td className="py-2 pr-2 font-mono text-orbit-muted whitespace-nowrap">
                      {item.candleNumero || "—"}
                    </td>
                    <td className="py-2 px-2 font-mono text-orbit-text-secondary whitespace-nowrap">
                      {item.horarioEntrada || item.hora}
                      {item.horarioVencimento ? ` → ${item.horarioVencimento}` : ""}
                    </td>
                    <td className="py-2 px-2 text-orbit-text-secondary whitespace-nowrap max-w-[100px] truncate">
                      {item.ativo}
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          item.sinal === "COMPRA"
                            ? "text-orbit-positive-hover"
                            : "text-orbit-negative-hover"
                        }`}
                      >
                        {item.sinal}
                      </span>
                    </td>
                    <td className="py-2 px-2 font-mono text-orbit-text-secondary whitespace-nowrap">
                      {refPrice && refPrice !== "Não visível" ? refPrice : "—"}
                      {item.precoFinal && item.precoFinal !== "Não visível"
                        ? ` → ${item.precoFinal}`
                        : ""}
                      {item.diferencaPreco ? ` (${item.diferencaPreco})` : ""}
                    </td>
                    <td className="py-2 px-2 font-mono text-orbit-text-strong text-right whitespace-nowrap">
                      {formatMoney(item.valorEntrada || 0, item.moeda || currency)}
                    </td>
                    <td className="py-2 pl-2 text-right whitespace-nowrap">
                      {item.resultado === "PENDENTE" ? (
                        <div className="inline-flex items-center gap-1">
                          <Button variant="ghost"
                            type="button"
                            onClick={() => onMarkResult(item.id, "WIN")}
                            className="px-2 py-1 bg-orbit-positive/15 text-orbit-positive-text rounded hover:bg-orbit-positive/30 font-semibold transition-colors cursor-pointer"
                          >
                            Win
                          </Button>
                          <Button variant="ghost"
                            type="button"
                            onClick={() => onMarkResult(item.id, "LOSS")}
                            className="px-2 py-1 bg-orbit-negative/15 text-orbit-negative-text rounded hover:bg-orbit-negative/30 font-semibold transition-colors cursor-pointer"
                          >
                            Loss
                          </Button>
                          <Button variant="ghost"
                            type="button"
                            onClick={() => onMarkResult(item.id, "EMPATE")}
                            className="px-2 py-1 bg-orbit-warning/15 text-orbit-warning-text rounded hover:bg-orbit-warning/30 font-semibold transition-colors cursor-pointer"
                          >
                            Emp.
                          </Button>
                        </div>
                      ) : (
                        <span
                          className={`font-mono font-semibold ${
                            item.resultado === "WIN"
                              ? "text-orbit-positive-hover"
                              : item.resultado === "LOSS"
                              ? "text-orbit-negative-hover"
                              : item.resultado === "EMPATE"
                              ? "text-orbit-warning-text"
                              : "text-orbit-muted"
                          }`}
                        >
                          {item.resultado === "WIN"
                            ? "ACERTO"
                            : item.resultado === "LOSS"
                            ? "PERDA"
                            : item.resultado === "EMPATE"
                            ? "EMPATE"
                            : "PULADO"}
                          {item.closedCandleColor
                            ? ` (${item.closedCandleColor})`
                            : ""}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pl-2 text-right whitespace-nowrap">
                      <Button variant="ghost"
                        type="button"
                        onClick={() =>
                          setInspectedEntry((cur) =>
                            cur?.id === item.id ? null : item
                          )
                        }
                        className="p-1 text-orbit-muted hover:text-orbit-on-color transition-colors cursor-pointer"
                        title="Inspecionar critérios e métricas de validação"
                        aria-label={`Ver detalhes da entrada ${item.candleNumero}`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
