import type { NaturalCycleRecord } from "../utils/natural-cycle";

const labels = {
  OBSERVANDO: "Observando", COMPRA: "Evento COMPRA", VENDA: "Evento VENDA",
  SEM_EVENTO: "Nenhum evento identificado", NAO_OBSERVADO: "Sem imagem disponível",
  ERRO: "Leitura não concluída",
};
const clock = (ms: number | null) => ms === null ? "—" : new Date(ms).toLocaleTimeString("pt-BR");

export function NaturalCycleLedger({ records }: { records: NaturalCycleRecord[] }) {
  return (
    <section aria-label="Registro dos ciclos M15" className="border-t border-orbit-border pt-4">
      <h2 className="font-semibold text-sm text-orbit-text-strong mb-3">Ciclos M15</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left text-orbit-muted">
          <thead><tr className="border-b border-orbit-border">
            <th className="pb-2 pr-3">Início / referência</th>
            <th className="pb-2 pr-3">Observação</th><th className="pb-2">Resultado</th>
          </tr></thead>
          <tbody>{records.slice(0, 8).map(record => (
            <tr key={record.startedAtMs} className="border-b border-orbit-border/50">
              <td className="py-2 pr-3 whitespace-nowrap font-mono">
                <div>{new Date(record.startedAtMs).toLocaleDateString("pt-BR")} {clock(record.startedAtMs)}</div>
                <div className="text-orbit-subtle">{clock(record.referenceOpenAtMs)} → {clock(record.startedAtMs)}</div>
              </td>
              <td className="py-2 pr-3 whitespace-nowrap font-mono">{clock(record.observationAtMs)}</td>
              <td className="py-2"><div className="text-orbit-text-strong">{labels[record.result]}</div>
                <div className="font-mono">{clock(record.completedAtMs)}</div>
                {record.lastError && <div className="text-orbit-warning-text break-words">{record.lastError}</div>}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}