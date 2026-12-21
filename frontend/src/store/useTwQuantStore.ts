import { create } from 'zustand';
import { evaluateCyclicalRating } from '../engine/cyclicalScoring';
import { evaluateFinancialRating } from '../engine/financialScoring';
import { evaluateRating } from '../engine/ratingAndRegime';
import { getRiskProfilePolicy } from '../engine/riskProfile';
import { rankBatchWithZScore } from '../engine/scoringBatchZ';
import { evaluateStageZero } from '../engine/stageZero';
import type {
  BacktestSummaryData,
  BatchRankedStock,
  BenchmarkRegimeInput,
  CyclicalMetrics,
  DataQuality,
  FinancialSectorMetrics,
  HoldingPosition,
  ManualScorecardInput,
  MarketRegime,
  RiskProfile,
  SizingConfig,
  StageZeroInput,
  TwFrictionConfig,
  TwStockCandidate,
  ValuationProfile,
} from '../engine/types';
import {
  createDefaultBenchmark,
  createEmptyCyclicalMetrics,
  createEmptyFinancialMetrics,
  createEmptyManualScorecard,
  createEmptyStageZeroInput,
  fetchBacktestSummary,
  fetchStaticManifest,
  fetchStaticStocksBundle,
  fetchStockDetail,
  mapSnapshotToCandidate,
  mergeRegulatoryIntoSnapshot,
  type ManifestData,
  type RegulatoryOverridePayload,
  type StaticStockSnapshot,
} from '../services/staticDataService';
import {
  ALLOWED_PERSISTED_KEYS,
  loadPersistedTwState,
  sanitizePersistedSnapshot,
  savePersistedTwState,
  type PersistedTwState,
} from '../services/storage';

export type NavTab = 'dashboard' | 'scorecard' | 'screener' | 'portfolio' | 'sizer';
export type ThemeMode = 'dark' | 'light';

interface TwQuantState {
  activeTab: NavTab;
  theme: ThemeMode;
  manifest: ManifestData | null;
  backtestSummary: BacktestSummaryData | null;
  /** 僅保留金融／金控原始快照供監理覆寫合併（避免長期雙份保存全市場 710+ 檔大型快照） */
  rawFinancialSnapsBySymbol: Record<string, StaticStockSnapshot>;
  dataLoading: boolean;
  dataError: string | null;
  detailLoadingSymbol: string | null;

  regime: MarketRegime;
  riskProfile: RiskProfile;
  benchmark: BenchmarkRegimeInput;
  universe: TwStockCandidate[];
  /** 集中快取全市場排名結果，僅於 universe / regime / riskProfile 變動時重算一次 */
  rankedUniverse: BatchRankedStock[];
  rankedBySymbolMap: Record<string, BatchRankedStock>;
  holdings: HoldingPosition[];
  regulatoryOverrides: Record<string, RegulatoryOverridePayload>;
  selectedSizingIds: string[];
  sizingConfig: SizingConfig;
  frictionConfig: TwFrictionConfig;

  // Scorecard draft
  manualSymbol: string;
  manualName: string;
  manualSector: string;
  manualPrice: number;
  manualMa120: number;
  manualMa200: number;
  manualRev3mYoY: number;
  manualRev12mYoY: number;
  manualTrailingPe: number | null;
  manualForwardEps: number | null;
  manualProfile: ValuationProfile;
  recommendedProfile: ValuationProfile;
  manualScorecard: ManualScorecardInput;
  manualStageZero: StageZeroInput;
  manualCyclicalMetrics: CyclicalMetrics;
  manualFinancialMetrics: FinancialSectorMetrics;
  customKePct: number;
  customPayoutPct: number | null;
  manualDataQuality?: DataQuality;

  // Actions
  setActiveTab: (tab: NavTab) => void;
  toggleTheme: () => void;
  loadStaticData: () => Promise<void>;
  loadStockDetail: (symbol: string) => Promise<void>;
  setRegime: (regime: MarketRegime) => void;
  setRiskProfile: (riskProfile: RiskProfile) => void;
  updateBenchmark: (patch: Partial<BenchmarkRegimeInput>) => void;
  upsertUniverseStocks: (stocks: TwStockCandidate[]) => void;
  addHolding: (holding: HoldingPosition) => void;
  updateHolding: (id: string, patch: Partial<HoldingPosition>) => void;
  removeHolding: (id: string) => void;
  saveLocalRegulatoryOverride: (symbol: string, payload: RegulatoryOverridePayload) => void;
  toggleSizingSelection: (id: string) => void;
  setSelectedSizingIds: (ids: string[]) => void;
  updateSizingConfig: (patch: Partial<SizingConfig>) => void;
  updateFrictionConfig: (patch: Partial<TwFrictionConfig>) => void;
  setManualProfile: (profile: ValuationProfile) => void;
  updateManualMeta: (patch: {
    symbol?: string;
    name?: string;
    sector?: string;
    price?: number;
    ma120?: number;
    ma200?: number;
    rev3mYoY?: number;
    rev12mYoY?: number;
    forwardEps?: number | null;
  }) => void;
  updateManualScorecard: (patch: Partial<ManualScorecardInput>) => void;
  updateManualStageZero: (patch: Partial<StageZeroInput>) => void;
  updateManualCyclicalMetrics: (patch: Partial<CyclicalMetrics>) => void;
  updateManualFinancialMetrics: (patch: Partial<FinancialSectorMetrics>) => void;
  setJustifiedPbSensitivity: (patch: { kePct?: number; payoutPct?: number | null }) => void;
  loadCandidateIntoScorecard: (stock: TwStockCandidate, profileOverride?: ValuationProfile) => void;
  loadSnapshot: (snapshot: Partial<PersistedTwState>) => void;
  resetPersonalData: () => void;
  getPersistedSnapshot: () => PersistedTwState;
}

const persisted = loadPersistedTwState();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function extractPersistedPayload(s: TwQuantState): PersistedTwState {
  return {
    version: 2,
    regime: s.regime,
    riskProfile: s.riskProfile,
    holdings: s.holdings,
    regulatoryOverrides: s.regulatoryOverrides,
    selectedSizingIds: s.selectedSizingIds,
    sizingConfig: s.sizingConfig,
    frictionConfig: s.frictionConfig,
    manualSymbol: s.manualSymbol,
    manualName: s.manualName,
    manualSector: s.manualSector,
    manualPrice: s.manualPrice,
    manualMa120: s.manualMa120,
    manualMa200: s.manualMa200,
    manualRev3mYoY: s.manualRev3mYoY,
    manualRev12mYoY: s.manualRev12mYoY,
    manualTrailingPe: s.manualTrailingPe,
    manualForwardEps: s.manualForwardEps,
    manualProfile: s.manualProfile,
    recommendedProfile: s.recommendedProfile,
    manualScorecard: s.manualScorecard,
    manualStageZero: s.manualStageZero,
    manualCyclicalMetrics: s.manualCyclicalMetrics,
    manualFinancialMetrics: s.manualFinancialMetrics,
    customKePct: s.customKePct,
    customPayoutPct: s.customPayoutPct,
    manualDataQuality: s.manualDataQuality,
  };
}

let pendingPersistedPayload: PersistedTwState | null = null;
let flushListenersAttached = false;

function flushPendingPersist(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (pendingPersistedPayload !== null) {
    const payload = pendingPersistedPayload;
    pendingPersistedPayload = null;
    savePersistedTwState(payload);
  }
}

/** 300ms debounce 寫入 localStorage，並於 pagehide / beforeunload 立即 flush 防止重整遺失 */
function persist(s: TwQuantState, immediate = false): void {
  const payload = extractPersistedPayload(s);
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (immediate || typeof window === 'undefined') {
    pendingPersistedPayload = null;
    savePersistedTwState(payload);
    return;
  }
  if (!flushListenersAttached) {
    flushListenersAttached = true;
    window.addEventListener('pagehide', flushPendingPersist);
    window.addEventListener('beforeunload', flushPendingPersist);
  }
  pendingPersistedPayload = payload;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    pendingPersistedPayload = null;
    savePersistedTwState(payload);
  }, 300);
}

function computeRankingCache(
  universe: TwStockCandidate[],
  regime: MarketRegime,
  riskProfile: RiskProfile
): {
  rankedUniverse: BatchRankedStock[];
  rankedBySymbolMap: Record<string, BatchRankedStock>;
} {
  if (universe.length === 0) {
    return { rankedUniverse: [], rankedBySymbolMap: {} };
  }
  const rankedUniverse = rankBatchWithZScore(universe, regime, riskProfile);
  const rankedBySymbolMap: Record<string, BatchRankedStock> = {};
  for (const item of rankedUniverse) {
    rankedBySymbolMap[item.stock.symbol] = item;
  }
  return { rankedUniverse, rankedBySymbolMap };
}

function syncHoldingsWithUniverse(
  holdings: HoldingPosition[],
  universe: TwStockCandidate[],
  rankedBySymbolMap: Record<string, BatchRankedStock>,
  regime: MarketRegime,
  syncMarketPrices: boolean
): HoldingPosition[] {
  if (holdings.length === 0) return holdings;
  const universeMap = new Map(universe.map((u) => [u.symbol, u]));

  return holdings.map((h) => {
    const match = universeMap.get(h.symbol);
    const rankedMatch = rankedBySymbolMap[h.symbol];
    const nextPrice =
      syncMarketPrices && match && match.price > 0 ? match.price : h.currentPrice;
    const nextHighest = Math.max(h.highestPriceSinceEntry, nextPrice);
    const nextAtr20 = syncMarketPrices && match ? match.atr20 : h.atr20;
    const nextMa60 =
      syncMarketPrices && match && match.ma50 > 0 ? match.ma50 : h.ma60;
    const nextMa120 = syncMarketPrices && match ? match.ma120 : h.ma120;
    const nextMa200 = syncMarketPrices && match ? match.ma200 : h.ma200;
    const nextDaysBelow200 =
      syncMarketPrices && match ? match.daysBelow200Ma : h.daysBelow200Ma;
    const nextCycMetrics = match ? match.cyclicalMetrics : h.cyclicalMetrics;
    const nextFinMetrics = match?.financialMetrics ?? h.financialMetrics;
    const szInput = match
      ? { ...match.stageZeroInput, price: nextPrice }
      : { ...createEmptyStageZeroInput(), price: nextPrice };
    const sz = evaluateStageZero(szInput, h.valuationProfile);

    const isCyc =
      h.valuationProfile === 'cyclical_heavy_asset' ||
      h.valuationProfile === 'cyclical_inventory_order';
    const isFin =
      h.valuationProfile === 'financial_bank' ||
      h.valuationProfile === 'financial_life_fhc';

    const cycRating =
      isCyc && nextCycMetrics
        ? evaluateCyclicalRating({
            profile: h.valuationProfile as 'cyclical_heavy_asset' | 'cyclical_inventory_order',
            regime,
            stageZero: sz,
            metrics: nextCycMetrics,
            price: nextPrice,
            ma120: nextMa120,
            ma200: nextMa200,
            rev3mCumYoYPct: match?.rev3mCumYoYPct ?? 0,
            rev12mCumYoYPct: match?.rev12mCumYoYPct ?? 0,
          })
        : undefined;

    const finRating =
      isFin && nextFinMetrics
        ? evaluateFinancialRating({
            profile: h.valuationProfile as 'financial_bank' | 'financial_life_fhc',
            regime,
            commonStageZeroInput: szInput,
            metrics: nextFinMetrics,
            price: nextPrice,
            ma200: nextMa200,
          })
        : undefined;

    // 若該標的位於全市場排名池且評估軌道一致（涵蓋三大類 ETF、金融、循環、v3.3 標準股），直接同源採用即時評分
    const useRankedRating =
      rankedMatch !== undefined && h.valuationProfile === rankedMatch.stock.recommendedProfile;

    const nextBreakdown = useRankedRating ? rankedMatch.breakdown : h.currentBreakdown;
    const nextRating = useRankedRating
      ? rankedMatch.rating
      : evaluateRating({ breakdown: nextBreakdown, regime, stageZero: sz });

    return {
      ...h,
      currentPrice: nextPrice,
      highestPriceSinceEntry: nextHighest,
      atr20: nextAtr20,
      ma60: nextMa60,
      ma120: nextMa120,
      ma200: nextMa200,
      daysBelow200Ma: nextDaysBelow200,
      cyclicalMetrics: nextCycMetrics,
      financialMetrics: nextFinMetrics,
      currentBreakdown: nextBreakdown,
      currentRating: nextRating,
      cyclicalRating: cycRating,
      financialRating: finRating,
    };
  });
}

function applyFinancialOverridesToUniverse(
  universe: TwStockCandidate[],
  rawFinancialSnapsBySymbol: Record<string, StaticStockSnapshot>,
  overrides: Record<string, RegulatoryOverridePayload>
): TwStockCandidate[] {
  return universe.map((cand) => {
    const rawFin = rawFinancialSnapsBySymbol[cand.symbol];
    const ov = overrides[cand.symbol];
    if (rawFin) {
      const merged = mergeRegulatoryIntoSnapshot(rawFin, ov);
      const remapped = mapSnapshotToCandidate(merged);
      // 保留已按需載入的 priceHistory 與 healthReport
      return {
        ...remapped,
        priceHistory: cand.priceHistory?.length ? cand.priceHistory : remapped.priceHistory,
        healthReport: cand.healthReport ?? remapped.healthReport,
      };
    }
    if (!ov || !cand.financialMetrics) return cand;
    const fm = cand.financialMetrics;
    return {
      ...cand,
      financialMetrics: {
        ...fm,
        asOfQuarter: ov.asOfQuarter ?? fm.asOfQuarter,
        isDsib: ov.isDsib ?? fm.isDsib,
        fhcCarPct: ov.fhcCarPct ?? fm.fhcCarPct,
        bankBisPct: ov.bankBisPct ?? fm.bankBisPct,
        bankCet1Pct: ov.bankCet1Pct ?? fm.bankCet1Pct,
        doubleLeverageRatioPct: ov.doubleLeverageRatioPct ?? fm.doubleLeverageRatioPct,
        nplRatioPct: ov.nplRatioPct ?? fm.nplRatioPct,
        nplConsecutiveRiseQuarters:
          ov.nplConsecutiveRiseQuarters ?? fm.nplConsecutiveRiseQuarters,
        nplCoverageRatioPct: ov.nplCoverageRatioPct ?? fm.nplCoverageRatioPct,
        lifeSolvencyRatioPct: ov.lifeSolvencyRatioPct ?? fm.lifeSolvencyRatioPct,
        lifeSolvencyRegime: ov.lifeSolvencyRegime ?? fm.lifeSolvencyRegime,
        ociRestrictsDividend: ov.ociRestrictsDividend ?? fm.ociRestrictsDividend,
        recentDilutiveOfferingPct:
          ov.recentDilutiveOfferingPct ?? fm.recentDilutiveOfferingPct,
      },
    };
  });
}

function buildManualFromCandidate(stock: TwStockCandidate): Partial<TwQuantState> {
  const revImproving = stock.rev3mCumYoYPct > 0 && stock.rev3mCumYoYPct > stock.rev12mCumYoYPct;
  const finMetrics = stock.financialMetrics
    ? { ...stock.financialMetrics }
    : {
        ...createEmptyFinancialMetrics(),
        currentPB: stock.cyclicalMetrics.currentPB,
        pbPercentile5to7Y: stock.cyclicalMetrics.pbPercentile5to7Y,
        pbBand: { ...stock.cyclicalMetrics.pbBand },
        cashDividendYieldPct: stock.dividendYieldPct,
        netRevenue3mYoY: stock.rev3mCumYoYPct,
        netRevenue12mYoY: stock.rev12mCumYoYPct,
        biasFromMa200Pct: stock.cyclicalMetrics.biasFromMa200Pct,
      };
  const keDefault = stock.recommendedProfile === 'financial_life_fhc' ? 9.5 : 8.0;

  return {
    manualSymbol: stock.symbol,
    manualName: stock.name,
    manualSector: stock.sector,
    manualPrice: stock.price,
    manualMa120: stock.ma120,
    manualMa200: stock.ma200,
    manualRev3mYoY: stock.rev3mCumYoYPct,
    manualRev12mYoY: stock.rev12mCumYoYPct,
    manualTrailingPe: stock.trailingPe > 0 ? stock.trailingPe : null,
    manualForwardEps: null,
    manualProfile: stock.recommendedProfile,
    recommendedProfile: stock.recommendedProfile,
    manualStageZero: { ...stock.stageZeroInput },
    manualCyclicalMetrics: { ...stock.cyclicalMetrics },
    manualFinancialMetrics: finMetrics,
    customKePct: stock.financialMetrics ? stock.financialMetrics.defaultKe * 100 : keDefault,
    customPayoutPct: finMetrics.avgPayoutRatio5Y,
    manualDataQuality: stock.dataQuality,
    manualScorecard: {
      q1RoicScore: stock.roicPct >= 15 ? 12 : stock.roicPct >= 12 ? 10 : stock.roicPct >= 8 ? 7 : 2,
      q2GpaScore: stock.gpaPct >= 30 ? 9 : stock.gpaPct >= 20 ? 6 : 2,
      q3OcfNiScore: stock.ocfToNiPct >= 100 ? 10 : stock.ocfToNiPct >= 80 ? 7 : 2,
      piotroskiChecks: {
        positiveRoa: stock.piotroskiRaw >= 1,
        roaImproving: stock.piotroskiRaw >= 2,
        positiveOcf: stock.piotroskiRaw >= 3,
        ocfGreaterThanNetIncome: stock.piotroskiRaw >= 4,
        lowerLongTermDebtRatio: stock.piotroskiRaw >= 5,
        higherCurrentRatio: stock.piotroskiRaw >= 6,
        noShareDilution: stock.piotroskiRaw >= 7,
        higherGrossMargin: stock.piotroskiRaw >= 8,
        higherAssetTurnover: stock.piotroskiRaw >= 9,
      },
      v1EvMultipleScore: stock.evToEbitda > 0 && stock.evToEbitda <= 12 ? 14 : stock.evToEbitda <= 18 ? 10 : 3,
      v2FcfEvScore: stock.fcfYieldPct >= 6 ? 12 : stock.fcfYieldPct >= 3.5 ? 8 : 2,
      v3DivAndPeScore:
        stock.consecutive5yDividend && (stock.forwardPe ?? stock.trailingPe) > 0 && (stock.forwardPe ?? stock.trailingPe) <= 20
          ? 8
          : stock.consecutive5yDividend
            ? 5
            : 1,
      m1PriceMomScore: stock.mom12m1mSharpe >= 1.2 ? 9 : stock.mom12m1mSharpe >= 0.4 ? 5 : 1,
      m2FundMomScore: revImproving ? 9 : stock.rev3mCumYoYPct > 0 ? 5 : 1,
      m3TrendFilterScore:
        stock.trendSlopeScore >= 5 ? 5 : stock.trendSlopeScore >= -3 ? 2.5 : 0,
    },
  };
}

function readInitialTheme(): ThemeMode {
  try {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem('tw-qvm-theme') : null;
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function applyThemeToDom(theme: ThemeMode): void {
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme;
      if (theme === 'light') {
        document.documentElement.classList.remove('dark');
      } else {
        document.documentElement.classList.add('dark');
      }
    }
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('tw-qvm-theme', theme);
    }
  } catch {
    // ignore storage errors in restricted environments
  }
}

export const useTwQuantStore = create<TwQuantState>((set, get) => ({
  activeTab: 'dashboard',
  theme: readInitialTheme(),
  manifest: null,
  backtestSummary: null,
  rawFinancialSnapsBySymbol: {},
  dataLoading: false,
  dataError: null,
  detailLoadingSymbol: null,

  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    applyThemeToDom(next);
    set({ theme: next });
  },

  regime: persisted?.regime ?? 'NORMAL',
  riskProfile: persisted?.riskProfile ?? 'BALANCED',
  benchmark: createDefaultBenchmark(),
  universe: [],
  rankedUniverse: [],
  rankedBySymbolMap: {},
  holdings: persisted?.holdings ?? [],
  regulatoryOverrides: persisted?.regulatoryOverrides ?? {},
  selectedSizingIds: persisted?.selectedSizingIds ?? [],
  sizingConfig: persisted?.sizingConfig ?? {
    totalActiveCapital: 3_000_000,
    portfolioMode: 'SATELLITE',
    minWeightPct: 4,
    maxWeightPct: 22,
    sectorCapPct: 28,
    applySectorScaling: true,
  },
  frictionConfig: persisted?.frictionConfig ?? {
    feeDiscount: 0.6,
    applyMinFee20: true,
    slippageRoundTripPct: 0.15,
  },

  manualSymbol: persisted?.manualSymbol ?? '',
  manualName: persisted?.manualName ?? '',
  manualSector: persisted?.manualSector ?? '',
  manualPrice: persisted?.manualPrice ?? 0,
  manualMa120: persisted?.manualMa120 ?? 0,
  manualMa200: persisted?.manualMa200 ?? 0,
  manualRev3mYoY: persisted?.manualRev3mYoY ?? 0,
  manualRev12mYoY: persisted?.manualRev12mYoY ?? 0,
  manualTrailingPe: persisted?.manualTrailingPe ?? null,
  manualForwardEps: persisted?.manualForwardEps ?? null,
  manualProfile: persisted?.manualProfile ?? 'standard',
  recommendedProfile: persisted?.recommendedProfile ?? 'standard',
  manualScorecard: persisted?.manualScorecard ?? createEmptyManualScorecard(),
  manualStageZero: persisted?.manualStageZero ?? createEmptyStageZeroInput(),
  manualCyclicalMetrics: persisted?.manualCyclicalMetrics ?? createEmptyCyclicalMetrics(),
  manualFinancialMetrics: persisted?.manualFinancialMetrics ?? createEmptyFinancialMetrics(),
  customKePct: persisted?.customKePct ?? 8.0,
  customPayoutPct: persisted?.customPayoutPct ?? null,
  manualDataQuality: persisted?.manualDataQuality,

  setActiveTab: (activeTab) => set({ activeTab }),

  loadStaticData: async () => {
    set({ dataLoading: true, dataError: null });
    try {
      // 先取輕量 manifest.json，再以資料版本號作為快取鍵讀取 stocks_bundle 與 backtest_summary
      const manifest = await fetchStaticManifest();
      const versionTag = manifest.updatedAtUtc || manifest.updatedAtTaipei;
      const [bundle, backtestSummary] = await Promise.all([
        fetchStaticStocksBundle(versionTag),
        fetchBacktestSummary(versionTag),
      ]);

      const state = get();
      const rawFinancialSnapsBySymbol: Record<string, StaticStockSnapshot> = {};
      const universe: TwStockCandidate[] = bundle.stocks.map((snap) => {
        if (snap.financialMetrics) {
          rawFinancialSnapsBySymbol[snap.symbol] = snap;
        }
        const merged = mergeRegulatoryIntoSnapshot(snap, state.regulatoryOverrides[snap.symbol]);
        return mapSnapshotToCandidate(merged);
      });

      const usRaw = manifest.regime.usMacro;
      const nextBenchmark: BenchmarkRegimeInput = {
        indexClose: manifest.regime.indexClose ?? 0,
        ma200: manifest.regime.ma200 ?? 0,
        drawdown20dPct: manifest.regime.drawdown20dPct ?? 0,
        annualizedVol20dPct: manifest.regime.annualizedVol20dPct ?? 0,
        usMacro: usRaw
          ? {
              sp500Close: usRaw.sp500?.close ?? null,
              sp500Ma200: usRaw.sp500?.ma200 ?? null,
              vixClose: usRaw.vixClose ?? null,
            }
          : null,
      };

      const nextRegime: MarketRegime =
        manifest.status !== 'awaiting_first_run' ? manifest.regime.regime : state.regime;

      const { rankedUniverse, rankedBySymbolMap } = computeRankingCache(
        universe,
        nextRegime,
        state.riskProfile
      );

      let scorecardPatch: Partial<TwQuantState> = {};
      let selectedSymbolToPrefetch: string | null = null;
      if (universe.length > 0) {
        const currentMatch = universe.find((u) => u.symbol === state.manualSymbol);
        if (currentMatch) {
          scorecardPatch = buildManualFromCandidate(currentMatch);
          selectedSymbolToPrefetch = currentMatch.symbol;
        } else {
          const topA = rankedUniverse.find((r) => r.rating.finalGrade === 'A' && r.stageZero.passed);
          const tsmc = universe.find((u) => u.symbol === '2330');
          const defaultStock = topA?.stock ?? tsmc ?? universe[0];
          scorecardPatch = buildManualFromCandidate(defaultStock);
          selectedSymbolToPrefetch = defaultStock.symbol;
        }
      }

      // 同步持倉之最新收盤價、技術防線與即時分軌評分（含 ETF / 金融 / 循環 / 標準股）
      const updatedHoldings = syncHoldingsWithUniverse(
        state.holdings,
        universe,
        rankedBySymbolMap,
        nextRegime,
        true
      );

      set({
        manifest,
        backtestSummary,
        rawFinancialSnapsBySymbol,
        universe,
        rankedUniverse,
        rankedBySymbolMap,
        benchmark: nextBenchmark,
        regime: nextRegime,
        holdings: updatedHoldings,
        dataLoading: false,
        dataError: null,
        ...scorecardPatch,
      });
      persist(get());

      // 僅於使用者當前正處於「個股深度健檢書」頁籤時才預先載入詳情 JSON，保持首頁載入零多餘請求
      if (selectedSymbolToPrefetch && get().activeTab === 'scorecard') {
        void get().loadStockDetail(selectedSymbolToPrefetch);
      }
    } catch (err) {
      set({
        dataLoading: false,
        dataError: err instanceof Error ? err.message : '載入靜態真實數據失敗',
      });
    }
  },

  loadStockDetail: async (symbol) => {
    const clean = symbol.trim().toUpperCase();
    if (!clean) return;
    const state = get();
    const existing = state.universe.find((u) => u.symbol === clean);
    if (!existing) return;
    // 若已載入完整詳情（歷史走勢＋健檢書），直接略過網路請求
    if ((existing.priceHistory?.length ?? 0) > 0 && (existing.healthReport != null || existing.assetClass === 'etf')) {
      return;
    }

    const versionTag = state.manifest?.updatedAtUtc || state.manifest?.updatedAtTaipei;
    set({ detailLoadingSymbol: clean });
    try {
      const detail = await fetchStockDetail(clean, versionTag);
      if (!detail) return;
      set((s) => {
        const nextUniverse = s.universe.map((u) =>
          u.symbol === clean
            ? {
                ...u,
                priceHistory: detail.priceHistory?.length ? detail.priceHistory : u.priceHistory,
                healthReport: detail.healthReport ?? u.healthReport,
                oneLineDiagnosis:
                  detail.healthReport?.executiveSummary?.oneLineDiagnosis ?? u.oneLineDiagnosis,
              }
            : u
        );
        const updatedCand = nextUniverse.find((u) => u.symbol === clean);
        if (!updatedCand) return { universe: nextUniverse };
        const nextRankedUniverse = s.rankedUniverse.map((r) =>
          r.stock.symbol === clean ? { ...r, stock: updatedCand } : r
        );
        const existingRanked = s.rankedBySymbolMap[clean];
        const nextRankedMap = existingRanked
          ? { ...s.rankedBySymbolMap, [clean]: { ...existingRanked, stock: updatedCand } }
          : s.rankedBySymbolMap;
        return {
          universe: nextUniverse,
          rankedUniverse: nextRankedUniverse,
          rankedBySymbolMap: nextRankedMap,
        };
      });
    } finally {
      if (get().detailLoadingSymbol === clean) {
        set({ detailLoadingSymbol: null });
      }
    }
  },

  setRiskProfile: (riskProfile) => {
    const policy = getRiskProfilePolicy(riskProfile);
    set((s) => {
      const { rankedUniverse, rankedBySymbolMap } = computeRankingCache(
        s.universe,
        s.regime,
        riskProfile
      );
      const nextHoldings = syncHoldingsWithUniverse(
        s.holdings,
        s.universe,
        rankedBySymbolMap,
        s.regime,
        false
      );
      return {
        riskProfile,
        rankedUniverse,
        rankedBySymbolMap,
        holdings: nextHoldings,
        sizingConfig: {
          ...s.sizingConfig,
          sectorCapPct: policy.targetAllocation.sectorCapPct,
        },
      };
    });
    persist(get());
  },

  setRegime: (regime) => {
    set((s) => {
      const { rankedUniverse, rankedBySymbolMap } = computeRankingCache(
        s.universe,
        regime,
        s.riskProfile
      );
      const nextHoldings = syncHoldingsWithUniverse(
        s.holdings,
        s.universe,
        rankedBySymbolMap,
        regime,
        false
      );
      return {
        regime,
        rankedUniverse,
        rankedBySymbolMap,
        holdings: nextHoldings,
      };
    });
    persist(get());
  },

  updateBenchmark: (patch) => {
    set((s) => ({ benchmark: { ...s.benchmark, ...patch } }));
    persist(get());
  },

  upsertUniverseStocks: (incoming) => {
    set((s) => {
      const map = new Map(s.universe.map((u) => [u.symbol, u]));
      incoming.forEach((st) => map.set(st.symbol, st));
      const nextUniverse = Array.from(map.values());
      const { rankedUniverse, rankedBySymbolMap } = computeRankingCache(
        nextUniverse,
        s.regime,
        s.riskProfile
      );
      const nextHoldings = syncHoldingsWithUniverse(
        s.holdings,
        nextUniverse,
        rankedBySymbolMap,
        s.regime,
        true
      );
      return {
        universe: nextUniverse,
        rankedUniverse,
        rankedBySymbolMap,
        holdings: nextHoldings,
      };
    });
  },

  addHolding: (holding) => {
    set((s) => ({ holdings: [holding, ...s.holdings.filter((h) => h.id !== holding.id)] }));
    persist(get());
  },

  updateHolding: (id, patch) => {
    set((s) => ({
      holdings: s.holdings.map((h) => {
        if (h.id !== id) return h;
        const merged = { ...h, ...patch };
        const match = s.universe.find((u) => u.symbol === merged.symbol);
        const rankedMatch = s.rankedBySymbolMap[merged.symbol];
        const hasManualBreakdownPatch = patch.currentBreakdown !== undefined;

        if (rankedMatch && !hasManualBreakdownPatch && merged.valuationProfile === rankedMatch.stock.recommendedProfile) {
          const isCyc =
            merged.valuationProfile === 'cyclical_heavy_asset' ||
            merged.valuationProfile === 'cyclical_inventory_order';
          const isFin =
            merged.valuationProfile === 'financial_bank' ||
            merged.valuationProfile === 'financial_life_fhc';
          const szInput = match ? { ...match.stageZeroInput, price: merged.currentPrice } : createEmptyStageZeroInput();
          const sz = evaluateStageZero(szInput, merged.valuationProfile);
          const cycRating =
            isCyc && merged.cyclicalMetrics
              ? evaluateCyclicalRating({
                  profile: merged.valuationProfile as 'cyclical_heavy_asset' | 'cyclical_inventory_order',
                  regime: s.regime,
                  stageZero: sz,
                  metrics: merged.cyclicalMetrics,
                  price: merged.currentPrice,
                  ma120: merged.ma120,
                  ma200: merged.ma200,
                  rev3mCumYoYPct: match?.rev3mCumYoYPct ?? 0,
                  rev12mCumYoYPct: match?.rev12mCumYoYPct ?? 0,
                })
              : undefined;
          const finRating =
            isFin && merged.financialMetrics
              ? evaluateFinancialRating({
                  profile: merged.valuationProfile as 'financial_bank' | 'financial_life_fhc',
                  regime: s.regime,
                  commonStageZeroInput: szInput,
                  metrics: merged.financialMetrics,
                  price: merged.currentPrice,
                  ma200: merged.ma200,
                })
              : undefined;
          return {
            ...merged,
            currentBreakdown: rankedMatch.breakdown,
            currentRating: rankedMatch.rating,
            cyclicalRating: cycRating,
            financialRating: finRating,
          };
        }

        const sz = patch.currentRating?.stageZero ?? merged.currentRating.stageZero;
        const bd = patch.currentBreakdown ?? merged.currentBreakdown;
        const isCyc =
          merged.valuationProfile === 'cyclical_heavy_asset' ||
          merged.valuationProfile === 'cyclical_inventory_order';
        const isFin =
          merged.valuationProfile === 'financial_bank' ||
          merged.valuationProfile === 'financial_life_fhc';
        const cycRating =
          isCyc && merged.cyclicalMetrics
            ? evaluateCyclicalRating({
                profile: merged.valuationProfile as 'cyclical_heavy_asset' | 'cyclical_inventory_order',
                regime: s.regime,
                stageZero: sz,
                metrics: merged.cyclicalMetrics,
                price: merged.currentPrice,
                ma120: merged.ma120,
                ma200: merged.ma200,
                rev3mCumYoYPct: match?.rev3mCumYoYPct ?? 0,
                rev12mCumYoYPct: match?.rev12mCumYoYPct ?? 0,
              })
            : undefined;
        const finRating =
          isFin && merged.financialMetrics
            ? evaluateFinancialRating({
                profile: merged.valuationProfile as 'financial_bank' | 'financial_life_fhc',
                regime: s.regime,
                commonStageZeroInput: match?.stageZeroInput ?? createEmptyStageZeroInput(),
                metrics: merged.financialMetrics,
                price: merged.currentPrice,
                ma200: merged.ma200,
              })
            : undefined;
        return {
          ...merged,
          currentBreakdown: bd,
          currentRating: evaluateRating({ breakdown: bd, regime: s.regime, stageZero: sz }),
          cyclicalRating: cycRating,
          financialRating: finRating,
        };
      }),
    }));
    persist(get());
  },

  removeHolding: (id) => {
    set((s) => ({ holdings: s.holdings.filter((h) => h.id !== id) }));
    persist(get());
  },

  saveLocalRegulatoryOverride: (symbol, payload) => {
    const clean = symbol.trim().toUpperCase();
    set((s) => {
      const nextOverrides = { ...s.regulatoryOverrides, [clean]: payload };
      const nextUniverse = applyFinancialOverridesToUniverse(
        s.universe,
        s.rawFinancialSnapsBySymbol,
        nextOverrides
      );
      const { rankedUniverse, rankedBySymbolMap } = computeRankingCache(
        nextUniverse,
        s.regime,
        s.riskProfile
      );
      const nextHoldings = syncHoldingsWithUniverse(
        s.holdings,
        nextUniverse,
        rankedBySymbolMap,
        s.regime,
        false
      );
      const updatedMatch = nextUniverse.find((u) => u.symbol === clean);
      const scorecardPatch =
        updatedMatch && s.manualSymbol === clean
          ? {
              manualFinancialMetrics: updatedMatch.financialMetrics ?? s.manualFinancialMetrics,
              manualDataQuality: updatedMatch.dataQuality,
            }
          : {};
      return {
        regulatoryOverrides: nextOverrides,
        universe: nextUniverse,
        rankedUniverse,
        rankedBySymbolMap,
        holdings: nextHoldings,
        ...scorecardPatch,
      };
    });
    persist(get());
  },

  toggleSizingSelection: (id) => {
    set((s) => ({
      selectedSizingIds: s.selectedSizingIds.includes(id)
        ? s.selectedSizingIds.filter((x) => x !== id)
        : [...s.selectedSizingIds, id],
    }));
    persist(get());
  },

  setSelectedSizingIds: (selectedSizingIds) => {
    set({ selectedSizingIds });
    persist(get());
  },

  updateSizingConfig: (patch) => {
    set((s) => ({ sizingConfig: { ...s.sizingConfig, ...patch } }));
    persist(get());
  },

  updateFrictionConfig: (patch) => {
    set((s) => ({ frictionConfig: { ...s.frictionConfig, ...patch } }));
    persist(get());
  },

  setManualProfile: (manualProfile) => {
    set((s) => ({
      manualProfile,
      customKePct:
        manualProfile === 'financial_life_fhc'
          ? 9.5
          : manualProfile === 'financial_bank'
            ? 8.0
            : s.customKePct,
    }));
    persist(get());
  },

  updateManualMeta: (patch) => {
    set((s) => ({
      manualSymbol: patch.symbol ?? s.manualSymbol,
      manualName: patch.name ?? s.manualName,
      manualSector: patch.sector ?? s.manualSector,
      manualPrice: patch.price ?? s.manualPrice,
      manualMa120: patch.ma120 ?? s.manualMa120,
      manualMa200: patch.ma200 ?? s.manualMa200,
      manualRev3mYoY: patch.rev3mYoY ?? s.manualRev3mYoY,
      manualRev12mYoY: patch.rev12mYoY ?? s.manualRev12mYoY,
      manualForwardEps:
        patch.forwardEps !== undefined ? patch.forwardEps : s.manualForwardEps,
      manualStageZero:
        patch.price !== undefined
          ? { ...s.manualStageZero, price: patch.price }
          : s.manualStageZero,
    }));
    persist(get());
  },

  updateManualScorecard: (patch) => {
    set((s) => ({ manualScorecard: { ...s.manualScorecard, ...patch } }));
    persist(get());
  },

  updateManualStageZero: (patch) => {
    set((s) => ({ manualStageZero: { ...s.manualStageZero, ...patch } }));
    persist(get());
  },

  updateManualCyclicalMetrics: (patch) => {
    set((s) => ({ manualCyclicalMetrics: { ...s.manualCyclicalMetrics, ...patch } }));
    persist(get());
  },

  updateManualFinancialMetrics: (patch) => {
    set((s) => ({ manualFinancialMetrics: { ...s.manualFinancialMetrics, ...patch } }));
    persist(get());
  },

  setJustifiedPbSensitivity: (patch) => {
    set((s) => ({
      customKePct: patch.kePct !== undefined ? patch.kePct : s.customKePct,
      customPayoutPct:
        patch.payoutPct !== undefined ? patch.payoutPct : s.customPayoutPct,
    }));
    persist(get());
  },

  loadCandidateIntoScorecard: (stock, profileOverride) => {
    const built = buildManualFromCandidate(stock);
    set({
      activeTab: 'scorecard',
      ...built,
      manualProfile: profileOverride ?? stock.recommendedProfile,
    });
    persist(get());
    void get().loadStockDetail(stock.symbol);
  },

  loadSnapshot: (snapshot) => {
    const safe = sanitizePersistedSnapshot(snapshot);
    if (!safe) return;
    set((s) => {
      // 嚴格白名單寫入，禁止直接 ...snapshot 整包展開覆寫 Zustand actions 或內部狀態
      const patch: Partial<TwQuantState> = {};
      for (const key of ALLOWED_PERSISTED_KEYS) {
        if (key === 'version') continue;
        const val = safe[key];
        if (val !== undefined) {
          (patch as Record<string, unknown>)[key] = val;
        }
      }
      const nextOverrides = safe.regulatoryOverrides ?? s.regulatoryOverrides;
      const nextRegime = safe.regime ?? s.regime;
      const nextRiskProfile = safe.riskProfile ?? s.riskProfile;
      const nextUniverse = applyFinancialOverridesToUniverse(
        s.universe,
        s.rawFinancialSnapsBySymbol,
        nextOverrides
      );
      const { rankedUniverse, rankedBySymbolMap } = computeRankingCache(
        nextUniverse,
        nextRegime,
        nextRiskProfile
      );
      const baseHoldings = safe.holdings ?? s.holdings;
      const syncedHoldings = syncHoldingsWithUniverse(
        baseHoldings,
        nextUniverse,
        rankedBySymbolMap,
        nextRegime,
        false
      );
      const mergedManualPatch: Record<string, unknown> = {};
      if (safe.manualScorecard && typeof safe.manualScorecard === 'object') {
        mergedManualPatch.manualScorecard = { ...s.manualScorecard, ...safe.manualScorecard };
      }
      if (safe.manualStageZero && typeof safe.manualStageZero === 'object') {
        mergedManualPatch.manualStageZero = { ...s.manualStageZero, ...safe.manualStageZero };
      }
      if (safe.manualCyclicalMetrics && typeof safe.manualCyclicalMetrics === 'object') {
        mergedManualPatch.manualCyclicalMetrics = {
          ...s.manualCyclicalMetrics,
          ...safe.manualCyclicalMetrics,
        };
      }
      if (safe.manualFinancialMetrics && typeof safe.manualFinancialMetrics === 'object') {
        mergedManualPatch.manualFinancialMetrics = {
          ...s.manualFinancialMetrics,
          ...safe.manualFinancialMetrics,
        };
      }
      return {
        ...patch,
        ...mergedManualPatch,
        holdings: syncedHoldings,
        universe: nextUniverse,
        rankedUniverse,
        rankedBySymbolMap,
      };
    });
    persist(get(), true);
  },

  resetPersonalData: () => {
    set((s) => {
      const nextUniverse = applyFinancialOverridesToUniverse(
        s.universe,
        s.rawFinancialSnapsBySymbol,
        {}
      );
      const { rankedUniverse, rankedBySymbolMap } = computeRankingCache(
        nextUniverse,
        s.regime,
        s.riskProfile
      );
      return {
        holdings: [],
        regulatoryOverrides: {},
        selectedSizingIds: [],
        sizingConfig: {
          totalActiveCapital: 3_000_000,
          portfolioMode: 'SATELLITE',
          minWeightPct: 4,
          maxWeightPct: 22,
          sectorCapPct: 28,
          applySectorScaling: true,
        },
        frictionConfig: {
          feeDiscount: 0.6,
          applyMinFee20: true,
          slippageRoundTripPct: 0.15,
        },
        universe: nextUniverse,
        rankedUniverse,
        rankedBySymbolMap,
      };
    });
    persist(get(), true);
  },

  getPersistedSnapshot: () => extractPersistedPayload(get()),
}));
