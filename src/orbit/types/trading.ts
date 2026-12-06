export type BrokerId = "POCKET_OPTION" | "AVALON";

export type Timeframe = string;

export type SignalDirection = "COMPRA" | "VENDA" | "AGUARDAR";

export type TradeDirection = "COMPRA" | "VENDA";

export type IndicatorBias = "COMPRA" | "VENDA" | "NEUTRO";

export type Trend20Direction = "ALTA" | "BAIXA" | "LATERAL";

export type ArrowLocation = "VELA_ANTERIOR" | "VELA_ATUAL" | "NENHUMA";

export type MarketClassification =
  | "SINAL IDEAL COMPRA"
  | "SINAL IDEAL VENDA"
  | "AGUARDAR";

export type TradeResult = "PENDENTE" | "WIN" | "LOSS" | "EMPATE" | "PULADO";

export type AutoCaptureMode = "CICLO_5M_V4_V5" | "VELA" | "30S" | "60S";

export type OperationalMode =
  | "OPERACIONAL_V4_V5"
  | "SELETIVO"
  | "SETA_BRANCA_M1";

export type CurrencyCode = "USD" | "BRL";

export interface StrategyReport {
  candleNumero: number;
  retRevStatus: IndicatorBias;
  retRevNivel: string;
  retRevLeitura: string;
  feStatus: IndicatorBias;
  feGatilho: string;
  feLeitura: string;
  confluencia: string;
  filtroQualidade: string;
  classificacaoFinal: MarketClassification;
  tendencia20Velas?: Trend20Direction;
  arrowLocation?: ArrowLocation;
}

export interface TradeSignal {
  id: number;
  candleNumero: number;
  candleKey: string;
  broker?: BrokerId;
  hora: string;
  horarioEntrada: string;
  horarioVencimento?: string;
  timeframe: Timeframe;
  operationalMode?: OperationalMode;
  entryOffsetSeconds?: number;
  sinal: SignalDirection;
  setupIdeal: boolean;
  tendencia20Velas?: Trend20Direction;
  arrowLocation?: ArrowLocation;
  executeNow?: boolean;
  chancePositivo: number;
  confianca: string;
  zona: string;
  motivo: string;
  ativo: string;
  precoAtual: string;
  precoReferencia?: string;
  precoEfetivoEntrada?: string;
  precoFinal?: string;
  diferencaPreco?: string;
  direcaoMovimento?: "ALTA" | "BAIXA" | "EMPATE";
  taxaEntrada: string;
  payout: string;
  valorEntrada: number;
  retornoEstimado: number;
  moeda: CurrencyCode;
  resultado: TradeResult;
  relatorio: StrategyReport;
  isSimulation?: boolean;
  reportPending?: boolean;
  executeAtMs?: number;
  expirationAtMs?: number;
  atrasoProcessamentoMs?: number;
  atrasoExecucaoMs?: number;
  ocorrenciaSincronizacao?: string;
  closedCandleColor?: "VERDE" | "VERMELHA" | "DOJI";
}

export interface VerifyCandleResultResponse {
  candleColor: "VERDE" | "VERMELHA" | "DOJI" | "INDEFINIDO";
  precoFinal?: string;
  diferencaPreco?: string;
  direcaoMovimento?: "ALTA" | "BAIXA" | "EMPATE";
  resultado: TradeResult;
  motivo: string;
}

export interface PreviousCandleSummary {
  candleNumero: number;
  horarioEntrada: string;
  sinal: SignalDirection;
  classificacaoFinal: MarketClassification;
  retRevNivel: string;
  feGatilho: string;
}

export interface QuickSignalResponse {
  sinal: SignalDirection;
  setupIdeal: boolean;
  tendencia20Velas?: Trend20Direction;
  arrowLocation?: ArrowLocation;
  retRevStatus: IndicatorBias;
  feStatus: IndicatorBias;
  chancePositivo: number;
  confianca: string;
  zona: string;
  motivo: string;
  ativo: string;
  precoAtual: string;
  taxaEntrada: string;
  payout: string;
}

export interface AnalyzeChartResponse {
  sinal: SignalDirection;
  setupIdeal: boolean;
  tendencia20Velas?: Trend20Direction;
  arrowLocation?: ArrowLocation;
  chancePositivo: number;
  confianca: string;
  zona: string;
  motivo: string;
  ativo: string;
  precoAtual: string;
  taxaEntrada: string;
  payout: string;
  relatorio: Omit<StrategyReport, "candleNumero">;
}
