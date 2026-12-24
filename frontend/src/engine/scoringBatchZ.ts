import { evaluateCyclicalRating } from './cyclicalScoring';
import { evaluateEtfRating } from './etfScoring';
import { evaluateFinancialRating } from './financialScoring';
import { evaluateRating, getBaseGradeFromScore } from './ratingAndRegime';
import { getRiskProfilePolicy, getStockWeightsForRiskAndRegime } from './riskProfile';
import { evaluateStageZero } from './stageZero';
import { resolveSuperSector } from './superSector';
import type {
  BatchRankedStock,
  DimensionBreakdown,
  Grade,
  MarketRegime,
  PeerPoolTier,
  RankingTrack,
  RatingResult,
  RiskProfile,
  StageZeroResult,
  TwStockCandidate,
  ValuationProfile,
} from './types';

export function resolveRankingTrack(profile: ValuationProfile): RankingTrack {
  if (profile === 'etf_market_factor') return 'etf_market_factor';
  if (profile === 'etf_high_dividend') return 'etf_high_dividend';
  if (profile === 'etf_bond') return 'etf_bond';
  if (profile === 'financial_bank' || profile === 'financial_life_fhc') return 'financial';
  if (profile === 'cyclical_heavy_asset' || profile === 'cyclical_inventory_order') return 'cyclical';
  return 'standard';
}

function isEtfProfile(profile: ValuationProfile): boolean {
  return (
    profile === 'etf_market_factor' ||
    profile === 'etf_high_dividend' ||
    profile === 'etf_bond'
  );
}

function isFinancialProfile(
  profile: ValuationProfile
): profile is 'financial_bank' | 'financial_life_fhc' {
  return profile === 'financial_bank' || profile === 'financial_life_fhc';
}

function isCyclicalProfile(
  profile: ValuationProfile
): profile is 'cyclical_heavy_asset' | 'cyclical_inventory_order' {
  return profile === 'cyclical_heavy_asset' || profile === 'cyclical_inventory_order';
}

export function normCdf(z: number): number {
  if (!Number.isFinite(z)) return 0.5;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

function medianOf(values: number[]): number {
  const valid = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

function meanAndStd(values: number[]): { mean: number; std: number } {
  const valid = values.filter(Number.isFinite);
  if (valid.length === 0) return { mean: 0, std: 0 };
  const mean = valid.reduce((acc, v) => acc + v, 0) / valid.length;
  if (valid.length < 2) return { mean, std: 0 };
  const variance =
    valid.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / valid.length;
  return { mean, std: Math.sqrt(variance) };
}

/**
 * v2.2 Robust Z-Score（中位數 Median + 中位數絕對偏差 MAD）：
 * 徹底消除單一極端異常值拉歪同產業分佈的問題；若 MAD = 0 則安全退回 Std。
 */
export function computeWinsorizedZScores(
  values: number[],
  higherIsBetter: boolean
): number[] {
  if (values.length === 0) return [];
  const oriented = values.map((v) => {
    const safe = Number.isFinite(v) ? v : 0;
    return higherIsBetter ? safe : -safe;
  });

  const med = medianOf(oriented);
  const absDevs = oriented.map((v) => Math.abs(v - med));
  const mad = medianOf(absDevs);
  const robustScale = 1.4826 * mad;

  let center = med;
  let scale = robustScale;
  if (scale < 1e-9) {
    const { mean, std } = meanAndStd(oriented);
    if (std < 1e-9) return oriented.map(() => 50);
    center = mean;
    scale = std;
  }

  return oriented.map((v) => {
    const rawZ = (v - center) / scale;
    const clippedZ = Math.max(-3, Math.min(3, rawZ));
    return Number((normCdf(clippedZ) * 100).toFixed(2));
  });
}

type BatchSubKeys =
  | 'roicPct'
  | 'gpaPct'
  | 'ocfToNiPct'
  | 'piotroskiRaw'
  | 'evToEbitda'
  | 'fcfYieldPct'
  | 'effectivePe'
  | 'dividendYieldPct'
  | 'mom12m1mSharpe'
  | 'revMomSpread'
  | 'revNear12mHigh'
  | 'revAccelPct'
  | 'rs6mVs0050Pct'
  | 'earningsMomentumProxy'
  | 'trendSlopeScore'
  | 'fillRateProxy'
  | 'lowVolProxy';

/**
 * v2.1 統計校準（修正原始填息率與低波/高息負相關偏差）：
 * 有效填息殖利率 = clamp(殖利率, 0, 12%) × (5年填息率 / 100) × (配老本懲罰 0.65)
 * 避免 0.5% 極低配息高波動股靠單日雜訊拿到 100% 填息假高分。
 */
export function computeEffectiveFilledYield(stock: TwStockCandidate): number {
  const rawYield = Math.max(0, Math.min(12, Number.isFinite(stock.dividendYieldPct) ? stock.dividendYieldPct : 0));
  const fr = stock.compoundingMetrics?.fillRate5yPct;
  const fillRatio =
    typeof fr === 'number' && Number.isFinite(fr)
      ? Math.max(0, Math.min(1, fr / 100))
      : stock.consecutive5yDividend
        ? 0.72
        : 0.45;
  const capResMultiplier = stock.compoundingMetrics?.capitalReserveDivFlag === true ? 0.65 : 1.0;
  return Number((rawYield * fillRatio * capResMultiplier).toFixed(3));
}

/**
 * v2.1 統計校準（修正 OCF 線性排序懲罰擴張期護城河龍頭）：
 * OCF/NI 採「飽和門檻效用」——達 90% 即證明盈餘含金量滿分 (100)，不因資本支出擴張而扣分。
 */
export function computeOcfThresholdScorePct(ocfToNiPct: number): number {
  if (!Number.isFinite(ocfToNiPct)) return 50;
  if (ocfToNiPct >= 90) return 100;
  if (ocfToNiPct >= 60) return Number((50 + ((ocfToNiPct - 60) / 30) * 50).toFixed(1));
  if (ocfToNiPct >= 0) return Number((15 + (ocfToNiPct / 60) * 35).toFixed(1));
  return 0;
}

/**
 * v2.2 統計校準：
 * - CONSERVATIVE / BALANCED：維持嚴格防追高紀律（月營收動能 65% + 200MA 防追高 35%）。
 * - GROWTH：放寬健康多頭乖離門檻（+38% 以上才重罰，避免錯殺強勢成長龍頭），並搭配基本面營收動能。
 */
export function computeLongHorizonMomentumPct(params: {
  revMomSubPct: number;
  priceMomSubPct: number;
  trendSlopeScore: number;
  mom12m1mSharpe: number;
  riskProfile: RiskProfile;
}): number {
  const { revMomSubPct, priceMomSubPct, trendSlopeScore, mom12m1mSharpe, riskProfile } = params;
  const bias = Number.isFinite(trendSlopeScore) ? trendSlopeScore : 0;

  if (riskProfile === 'GROWTH') {
    let growthTrendScore = 78;
    if (bias >= 0 && bias <= 22) {
      growthTrendScore = 92; // 健康多頭主升段
    } else if (bias > 22 && bias <= 38) {
      growthTrendScore = 84 - (bias - 22) * 1.1; // 溫和放寬，不過早重罰
    } else if (bias > 38) {
      growthTrendScore = Math.max(25, 66 - (bias - 38) * 1.5);
    } else if (bias >= -12) {
      growthTrendScore = 74;
    } else {
      growthTrendScore = Math.max(40, 74 + (bias + 12) * 1.1);
    }
    return Number(
      Math.max(0, Math.min(100, revMomSubPct * 0.5 + priceMomSubPct * 0.3 + growthTrendScore * 0.2)).toFixed(1)
    );
  }

  // 保守／穩健：-12% ~ +12% 左側／溫和多頭區拿高分，> +25% 過度正乖離扣分
  let antiChaseScore = 75;
  if (bias >= -12 && bias <= 12) {
    antiChaseScore = 92;
  } else if (bias < -12) {
    antiChaseScore = Math.max(55, 85 + (bias + 12) * 1.2);
  } else if (bias <= 25) {
    antiChaseScore = 78 - (bias - 12) * 1.5;
  } else {
    antiChaseScore = Math.max(20, 58 - (bias - 25) * 1.8);
  }
  if (Number.isFinite(mom12m1mSharpe) && mom12m1mSharpe > 2.2) {
    antiChaseScore = Math.max(15, antiChaseScore - 15);
  }

  return Number(
    Math.max(0, Math.min(100, revMomSubPct * 0.65 + antiChaseScore * 0.35)).toFixed(1)
  );
}

/**
 * v2.2 估值倒數轉換：
 * - evToEbitda -> ebitdaToEv = 1 / evToEbitda (higherIsBetter = true)，無效或虧損股截斷於 -0.05，徹底移除 999 寫死！
 * - effectivePe -> earningsYield = 1 / effectivePe (higherIsBetter = true)，無效或虧損股截斷於 -0.05。
 */
function extractMetric(stock: TwStockCandidate, key: BatchSubKeys): number {
  switch (key) {
    case 'effectivePe': {
      const pe = stock.forwardPe ?? stock.trailingPe;
      if (!Number.isFinite(pe) || pe <= 0) return -0.05;
      return Math.min(0.5, 1 / pe);
    }
    case 'evToEbitda': {
      if (!Number.isFinite(stock.evToEbitda) || stock.evToEbitda <= 0) return -0.05;
      return Math.min(0.5, 1 / stock.evToEbitda);
    }
    case 'revMomSpread':
      // 近 3 月累計營收 YoY + (3M YoY - 12M YoY) 動能差
      return stock.rev3mCumYoYPct + (stock.rev3mCumYoYPct - stock.rev12mCumYoYPct) * 0.5;
    case 'revNear12mHigh': {
      if (typeof stock.revNear12mHigh === 'number' && Number.isFinite(stock.revNear12mHigh)) {
        return stock.revNear12mHigh;
      }
      // 舊資料或離線範例無 12M 月營收創高率時以 3M 營收 YoY 代理推估
      const y3 = Number.isFinite(stock.rev3mCumYoYPct) ? stock.rev3mCumYoYPct : 0;
      return Math.max(0.4, Math.min(1.0, 0.8 + y3 / 150));
    }
    case 'revAccelPct': {
      if (typeof stock.revAccelPct === 'number' && Number.isFinite(stock.revAccelPct)) {
        return stock.revAccelPct;
      }
      return (stock.rev3mCumYoYPct || 0) - (stock.rev12mCumYoYPct || 0);
    }
    case 'rs6mVs0050Pct': {
      if (typeof stock.rs6mVs0050Pct === 'number' && Number.isFinite(stock.rs6mVs0050Pct)) {
        return stock.rs6mVs0050Pct;
      }
      return Number.isFinite(stock.trendSlopeScore) ? stock.trendSlopeScore : 0;
    }
    case 'earningsMomentumProxy': {
      if (
        typeof stock.earningsMomentumProxy === 'number' &&
        Number.isFinite(stock.earningsMomentumProxy)
      ) {
        return stock.earningsMomentumProxy;
      }
      const gmQoq = stock.cyclicalMetrics?.grossMarginQoQ;
      if (typeof gmQoq === 'number' && Number.isFinite(gmQoq)) return gmQoq;
      return (stock.piotroskiRaw - 5) * 2;
    }
    case 'fillRateProxy':
      return computeEffectiveFilledYield(stock);
    case 'lowVolProxy': {
      const dvol = stock.compoundingMetrics?.downsideVol120dPct ?? stock.annualizedVolPct;
      return Number.isFinite(dvol) && dvol > 0 ? dvol : 30;
    }
    default:
      return stock[key];
  }
}

const DIRECTIONS: Record<BatchSubKeys, boolean> = {
  roicPct: true,
  gpaPct: true,
  ocfToNiPct: true,
  piotroskiRaw: true,
  evToEbitda: true, // 已轉為倒數 EBITDA/EV，越大越便宜
  fcfYieldPct: true,
  effectivePe: true, // 已轉為盈餘殖利率 E/P，越大越便宜
  dividendYieldPct: true,
  mom12m1mSharpe: true,
  revMomSpread: true,
  revNear12mHigh: true,
  revAccelPct: true,
  rs6mVs0050Pct: true,
  earningsMomentumProxy: true,
  trendSlopeScore: true,
  fillRateProxy: true,
  lowVolProxy: false,
};

/**
 * v3.3 精修進攻引擎 B（Alpha Refined）主分計算：
 * - 永久剔除 10 年負 IC 之 mom12m1mSharpe 與 earningsMomentumProxy（消除全樣本檢查爭議）
 * - 常態多頭 (NORMAL)：3M 月營收創高率 35% ＋ 月營收加速度 25% ＋ RS6M 20% ＋ 有效填息殖利率 20%
 * - 防禦體制 (DEFENSIVE)：自動提高有效填息殖利率 30% ＋ 低波動率 20% 防禦權重，縮減動能曝險至 50%
 */
export function computeV32bAlphaScorePct(
  sub: {
    revNear12mHigh: number;
    revAccelPct: number;
    rs6mVs0050Pct: number;
    fillRateProxy: number;
    lowVolProxy?: number;
    earningsMomentumProxy?: number;
  },
  regime: MarketRegime = 'NORMAL'
): number {
  const lowVol = typeof sub.lowVolProxy === 'number' && Number.isFinite(sub.lowVolProxy) ? sub.lowVolProxy : 50;
  const raw =
    regime === 'DEFENSIVE'
      ? sub.fillRateProxy * 0.3 +
        lowVol * 0.2 +
        sub.revNear12mHigh * 0.25 +
        sub.revAccelPct * 0.15 +
        sub.rs6mVs0050Pct * 0.1
      : sub.revNear12mHigh * 0.35 +
        sub.revAccelPct * 0.25 +
        sub.rs6mVs0050Pct * 0.2 +
        sub.fillRateProxy * 0.2;
  return Number(Math.max(0, Math.min(100, raw)).toFixed(2));
}

/**
 * v3.4 混合估值評分（0 - 100）：
 * 75% 同業／超級產業橫截面估值（EBITDA/EV + FCF/MCap + E/P + 殖利率）＋
 * 25% 自身 5–7 年 P/B 歷史河流便宜度（100 - pbPercentile5to7Y），
 * 避免輕資產高 ROIC 龍頭被純橫截面低估，同時捕捉個股處於自身 5 年估值極高檔之均值回歸風險。
 */
export function computeHybridValuationPct(
  crossSectionalValPct: number,
  pbPercentile5to7Y?: number | null
): number {
  const cross = Math.max(0, Math.min(100, crossSectionalValPct));
  if (typeof pbPercentile5to7Y === 'number' && Number.isFinite(pbPercentile5to7Y)) {
    const clampedPbPct = Math.max(0, Math.min(100, pbPercentile5to7Y));
    const ownHistoryCheapness = 100 - clampedPbPct;
    return Number((cross * 0.75 + ownHistoryCheapness * 0.25).toFixed(1));
  }
  return Number(cross.toFixed(1));
}

/**
 * v3.4 非對稱投信籌碼確認／反擁擠微調（-4.5 ~ +3.0 分，僅用於 CONSERVATIVE / BALANCED）：
 * - 溫和連續買超（20D 投信淨買超佔成交額 +0.5% ~ +6.0%）且年線乖離 <= 25% → +2.5 法人確認加分
 * - 過度擁擠（> +10.0%）且年線正乖離 > 25% → -2.5 反擁擠扣分（防範季底投信結帳踩踏）
 * - 明顯調節（< -3.0% 或 DISTRIBUTING）→ -2.0 扣分
 * - 融資暴增警示（marginWarningFlag）→ 額外 -2.0 扣分
 */
export function computeAsymmetricTrustFlowAdj(stock: TwStockCandidate): number {
  const inst = stock.institutionalFlow;
  if (!inst) return 0;
  const bias200 =
    Number.isFinite(stock.ma200) && stock.ma200 > 0 && Number.isFinite(stock.price)
      ? (stock.price / stock.ma200 - 1) * 100
      : 0;
  const flow = inst.trustFlowToTurnover20d;
  let adj = 0;

  if (typeof flow === 'number' && Number.isFinite(flow)) {
    if (flow > 10 && bias200 > 25) {
      adj = -2.5;
    } else if (flow >= 0.5 && flow <= 6.0 && bias200 <= 25) {
      adj = 2.5;
    } else if (flow > 6.0 && flow <= 10.0 && bias200 <= 25) {
      adj = 1.0;
    } else if (flow < -3.0 || inst.instFlowTrend === 'DISTRIBUTING') {
      adj = -2.0;
    } else if (inst.instFlowTrend === 'ACCUMULATING' && bias200 <= 25) {
      adj = 1.5;
    }
  } else {
    if (inst.instFlowTrend === 'ACCUMULATING') {
      adj = bias200 > 25 ? -1.0 : 2.0;
    } else if (inst.instFlowTrend === 'DISTRIBUTING') {
      adj = -2.0;
    }
  }

  if (inst.marginWarningFlag === true) {
    adj -= 2.0;
  }
  return Number(Math.max(-4.5, Math.min(3.0, adj)).toFixed(2));
}

function computePeerSubScores(
  target: TwStockCandidate,
  peerGroup: TwStockCandidate[]
): Record<BatchSubKeys, number> {
  let idx = peerGroup.findIndex((s) => s.id === target.id);
  const evalPool = idx >= 0 ? peerGroup : [...peerGroup, target];
  if (idx < 0) idx = evalPool.length - 1;
  const res = {} as Record<BatchSubKeys, number>;
  (Object.keys(DIRECTIONS) as BatchSubKeys[]).forEach((key) => {
    const arr = evalPool.map((s) => extractMetric(s, key));
    const scores = computeWinsorizedZScores(arr, DIRECTIONS[key]);
    res[key] = idx >= 0 ? scores[idx] : 50;
  });
  return res;
}

/**
 * 階段一（模式 B）：台股跨產業分軌＋三大類 ETF 統一批次排名引擎
 * - 若未指定 riskProfile，維持經典 QVM (40/35/25 vs 50/40/10) 計算以確保完全相容既有測試。
 * - 若指定 riskProfile (CONSERVATIVE / BALANCED / GROWTH)，嚴格執行「不同行業套用不同專屬評估模型」：
 *   1) 三大類 ETF -> evaluateEtfRating()（費用率/規模/折溢價 + 3Y含息Sortino + 填息與TNX利差）
 *   2) 銀行與壽險金控 -> evaluateFinancialRating()（5Y ROE穩定度 + Gordon Justified P/B + 監理防雷，絕不誤用 EV/EBITDA）
 *   3) 重資產循環股／半導體設備／營建業 -> evaluateCyclicalRating()（5-7Y P/B河流 + 常態化EV/EBIT + 過熱熔斷 + 合約負債/DIO）
 *   4) 標準品質／科技／電信／民生消費／生技 -> 三層同儕常模（單一產業 >=8 → 超級產業 >=8 → 全市場）Winsorized Z-Score 評分
 */
export function rankBatchWithZScore(
  candidates: TwStockCandidate[],
  regime: MarketRegime,
  riskProfile?: RiskProfile
): BatchRankedStock[] {
  const stockCandidates = candidates.filter((c) => {
    if (isEtfProfile(c.recommendedProfile)) return false;
    if (riskProfile && isFinancialProfile(c.recommendedProfile) && c.financialMetrics) return false;
    if (riskProfile && isCyclicalProfile(c.recommendedProfile)) return false;
    return true;
  });
  const stageZeroMap = new Map<string, StageZeroResult>();
  const passedStocks: TwStockCandidate[] = [];

  for (const c of stockCandidates) {
    const sz = evaluateStageZero(c.stageZeroInput, c.recommendedProfile);
    stageZeroMap.set(c.id, sz);
    if (sz.passed) passedStocks.push(c);
  }

  const sectorGroups = new Map<string, TwStockCandidate[]>();
  const superSectorGroups = new Map<string, TwStockCandidate[]>();
  for (const s of passedStocks) {
    const list = sectorGroups.get(s.sector) ?? [];
    list.push(s);
    sectorGroups.set(s.sector, list);

    const sup = resolveSuperSector(s.sector);
    if (sup !== 'OTHER') {
      const supList = superSectorGroups.get(sup) ?? [];
      supList.push(s);
      superSectorGroups.set(sup, supList);
    }
  }

  const ranked: BatchRankedStock[] = candidates.map((stock) => {
    // 1. ETF 專屬三軌評分分流
    if (isEtfProfile(stock.recommendedProfile) && stock.etfMetrics) {
      const etfRating = evaluateEtfRating({
        metrics: stock.etfMetrics,
        avgDailyTurnover20dTWD: stock.stageZeroInput.avgDailyTurnover20dTWD,
        regime,
        riskProfile: riskProfile ?? 'BALANCED',
      });
      const b = etfRating.breakdown;
      const mappedBreakdown: DimensionBreakdown = {
        sQ: Number(((b.structureScorePct * b.weights.wStructure) / 100).toFixed(2)),
        sV: Number(((b.compoundingScorePct * b.weights.wCompounding) / 100).toFixed(2)),
        sM: Number(((b.cashflowValScorePct * b.weights.wCashflowVal) / 100).toFixed(2)),
      };
      const compatRating: RatingResult = {
        finalScore: etfRating.finalScore,
        baseGrade: etfRating.baseGrade,
        finalGrade: etfRating.finalGrade,
        antiBiasDowngraded: etfRating.antiBiasDowngraded,
        antiBiasReasons: etfRating.antiBiasReasons,
        qRatioPct: b.structureScorePct,
        vRatioPct: b.compoundingScorePct,
        mRatioPct: b.cashflowValScorePct,
        regime,
        weights: {
          wQ: b.weights.wStructure,
          wV: b.weights.wCompounding,
          wM: b.weights.wCashflowVal,
        },
        firstTranchePct: etfRating.firstTranchePct,
        stageZero: etfRating.stageZero,
      };
      return {
        stock,
        stageZero: etfRating.stageZero,
        rating: compatRating,
        etfRating,
        breakdown: mappedBreakdown,
        compoundingScorePct: b.compoundingScorePct,
        riskProfile: riskProfile ?? 'BALANCED',
        sectorSampleCount: 1,
        fallbackToMarketPool: false,
        subScoresPct: {
          roic: b.structureScorePct,
          gpa: b.structureScorePct,
          ocfNi: b.compoundingScorePct,
          piotroski: b.compoundingScorePct,
          evMultiple: b.cashflowValScorePct,
          fcfYield: b.cashflowValScorePct,
          pe: b.cashflowValScorePct,
          divYield: b.cashflowValScorePct,
          priceMom: b.compoundingScorePct,
          fundMom: b.compoundingScorePct,
          trend: b.cashflowValScorePct,
          fillRate: stock.etfMetrics.fillRate5yPct ?? b.cashflowValScorePct,
          lowVol: b.compoundingScorePct,
        },
        track: resolveRankingTrack(stock.recommendedProfile),
        trackRank: 0,
        trackTotal: 0,
        marketRank: 0,
      };
    }

    // 2. 金融／金控專屬分軌（Fin-QVM：Justified P/B + 5Y ROE 穩定度 + 監理防雷，絕不套用 EV/EBITDA）
    if (riskProfile && isFinancialProfile(stock.recommendedProfile) && stock.financialMetrics) {
      const finRating = evaluateFinancialRating({
        profile: stock.recommendedProfile,
        regime,
        commonStageZeroInput: stock.stageZeroInput,
        metrics: stock.financialMetrics,
        price: stock.price,
        ma200: stock.ma200,
      });
      const fillPct = stock.compoundingMetrics?.fillRate5yPct ?? 65;
      const policy = getRiskProfilePolicy(riskProfile);
      // 長期收息模式下微調納入真實 5Y 填息力（嚴格箝位 ±4 分內，不破壞金融監理熔斷）
      const rawFillAdj =
        riskProfile === 'CONSERVATIVE' ? ((fillPct - 65) / 35) * 4 : ((fillPct - 65) / 35) * 2;
      const fillAdj = Math.max(-4, Math.min(4, rawFillAdj));
      const adjustedScore = finRating.stageZero.passed
        ? Number(Math.max(0, Math.min(100, finRating.finalScore + fillAdj)).toFixed(2))
        : finRating.finalScore;
      const nextBaseGrade: Grade = !finRating.stageZero.passed
        ? 'F'
        : adjustedScore >= 80
          ? 'A'
          : adjustedScore >= 65
            ? 'B'
            : adjustedScore >= 50
              ? 'C'
              : 'D';
      let nextFinalGrade: Grade = nextBaseGrade;
      const gradeOrder: Record<Grade, number> = { A: 0, B: 1, C: 2, D: 3, F: 4 };
      const extraAntiBiasReasons: string[] = [];
      if (finRating.stageZero.passed) {
        if (nextFinalGrade === 'A') {
          const failedDims: string[] = [];
          if (finRating.fqRatioPct < 40) failedDims.push(`體質品質 FQ (${finRating.fqRatioPct}%)`);
          if (finRating.fvRatioPct < 40) failedDims.push(`金融估值 FV (${finRating.fvRatioPct}%)`);
          if (finRating.fmRatioPct < 40) failedDims.push(`獲利動能 FM (${finRating.fmRatioPct}%)`);
          if (failedDims.length > 0) {
            nextFinalGrade = 'B';
            if (finRating.antiBiasReasons.length === 0) {
              extraAntiBiasReasons.push(`金融防偏科降級：${failedDims.join('、')} 未達 40% 門檻，由 A 降為 B 級`);
            }
          } else if ((finRating.dataCompletenessPct ?? 100) < 50 || finRating.lowCompletenessCapped) {
            nextFinalGrade = 'B';
            if (!finRating.lowCompletenessCapped) {
              extraAntiBiasReasons.push(
                `金融監理體質完整度僅 ${(finRating.dataCompletenessPct ?? 0).toFixed(0)}% (< 50%)，待補件暫評，最高鎖定 B 級`
              );
            }
          }
        }
        if (nextFinalGrade === 'B' && finRating.fqRatioPct < 40) {
          nextFinalGrade = 'C';
          if (!finRating.antiBiasReasons.some((r) => r.includes('金融體質底線降級'))) {
            extraAntiBiasReasons.push(`金融體質底線降級：FQ (${finRating.fqRatioPct}%) < 40%，由 B 降為 C 級`);
          }
        }
        if (finRating.isFinancialTrapCircuitBreakerTriggered && gradeOrder[nextFinalGrade] < gradeOrder.C) {
          nextFinalGrade = 'C';
        }
      }
      const mappedBreakdown: DimensionBreakdown = {
        sQ: Number(((finRating.fqRatioPct * finRating.weights.wFQ) / 100).toFixed(2)),
        sV: Number(((finRating.fvRatioPct * finRating.weights.wFV) / 100).toFixed(2)),
        sM: Number(((finRating.fmRatioPct * finRating.weights.wFM) / 100).toFixed(2)),
      };
      const compatRating: RatingResult = {
        finalScore: adjustedScore,
        baseGrade: nextBaseGrade,
        finalGrade: nextFinalGrade,
        antiBiasDowngraded: nextFinalGrade !== nextBaseGrade || finRating.antiBiasDowngraded,
        antiBiasReasons: [
          ...finRating.antiBiasReasons,
          ...extraAntiBiasReasons,
          ...finRating.financialTrapReasons,
        ],
        qRatioPct: finRating.fqRatioPct,
        vRatioPct: finRating.fvRatioPct,
        mRatioPct: finRating.fmRatioPct,
        regime,
        weights: {
          wQ: finRating.weights.wFQ,
          wV: finRating.weights.wFV,
          wM: finRating.weights.wFM,
        },
        firstTranchePct:
          regime === 'DEFENSIVE' ? policy.firstTrancheDefensivePct : policy.firstTrancheNormalPct,
        stageZero: finRating.stageZero,
      };
      return {
        stock,
        stageZero: finRating.stageZero,
        rating: compatRating,
        breakdown: mappedBreakdown,
        compoundingScorePct: Number(Math.max(0, Math.min(100, fillPct)).toFixed(1)),
        riskProfile,
        sectorSampleCount: 1,
        fallbackToMarketPool: false,
        subScoresPct: {
          roic: finRating.fqRatioPct,
          gpa: finRating.fqRatioPct,
          ocfNi: finRating.fqRatioPct,
          piotroski: finRating.fqRatioPct,
          evMultiple: finRating.fvRatioPct,
          fcfYield: finRating.fvRatioPct,
          pe: finRating.fvRatioPct,
          divYield: finRating.fvRatioPct,
          priceMom: finRating.fmRatioPct,
          fundMom: finRating.fmRatioPct,
          trend: finRating.fmRatioPct,
          fillRate: fillPct,
          lowVol: finRating.fqRatioPct,
        },
        track: 'financial',
        trackRank: 0,
        trackTotal: 0,
        marketRank: 0,
      };
    }

    // 3. 強景氣循環／半導體設備／營建業專屬分軌（Cyclical-QVM：P/B 河流 + 常態化 EV/EBIT + 過熱熔斷 + 合約負債/DIO）
    if (riskProfile && isCyclicalProfile(stock.recommendedProfile)) {
      const cycSz = evaluateStageZero(stock.stageZeroInput, stock.recommendedProfile);
      const cycRating = evaluateCyclicalRating({
        profile: stock.recommendedProfile,
        regime,
        stageZero: cycSz,
        metrics: stock.cyclicalMetrics,
        price: stock.price,
        ma120: stock.ma120,
        ma200: stock.ma200,
        rev3mCumYoYPct: stock.rev3mCumYoYPct,
        rev12mCumYoYPct: stock.rev12mCumYoYPct,
      });
      const fillPct = stock.compoundingMetrics?.fillRate5yPct ?? 60;
      const policy = getRiskProfilePolicy(riskProfile);
      const mappedBreakdown: DimensionBreakdown = {
        sQ: Number(((cycRating.cqRatioPct / 100) * 40).toFixed(2)),
        sV: Number(((cycRating.cvRatioPct / 100) * 35).toFixed(2)),
        sM: Number(((cycRating.cmRatioPct / 100) * 25).toFixed(2)),
      };
      const compatRating: RatingResult = {
        finalScore: cycRating.finalScore,
        baseGrade: cycRating.baseGrade,
        finalGrade: cycRating.finalGrade,
        antiBiasDowngraded: cycRating.antiBiasDowngraded || cycRating.isPeakCircuitBreakerTriggered,
        antiBiasReasons: [
          ...cycRating.peakCircuitBreakerReasons,
          ...cycRating.antiBiasReasons,
        ],
        qRatioPct: cycRating.cqRatioPct,
        vRatioPct: cycRating.cvRatioPct,
        mRatioPct: cycRating.cmRatioPct,
        regime,
        weights: {
          wQ: cycRating.weights.wCQ,
          wV: cycRating.weights.wCV,
          wM: cycRating.weights.wCM,
        },
        firstTranchePct:
          regime === 'DEFENSIVE' ? policy.firstTrancheDefensivePct : policy.firstTrancheNormalPct,
        stageZero: cycSz,
      };
      return {
        stock,
        stageZero: cycSz,
        rating: compatRating,
        breakdown: mappedBreakdown,
        compoundingScorePct: Number(Math.max(0, Math.min(100, fillPct)).toFixed(1)),
        riskProfile,
        sectorSampleCount: 1,
        fallbackToMarketPool: false,
        subScoresPct: {
          roic: cycRating.cqRatioPct,
          gpa: cycRating.cqRatioPct,
          ocfNi: cycRating.cqRatioPct,
          piotroski: cycRating.cqRatioPct,
          evMultiple: cycRating.cvRatioPct,
          fcfYield: cycRating.cvRatioPct,
          pe: cycRating.cvRatioPct,
          divYield: cycRating.cvRatioPct,
          priceMom: cycRating.cmRatioPct,
          fundMom: cycRating.cmRatioPct,
          trend: cycRating.cmRatioPct,
          fillRate: fillPct,
          lowVol: cycRating.cqRatioPct,
        },
        track: 'cyclical',
        trackRank: 0,
        trackTotal: 0,
        marketRank: 0,
      };
    }

    // 4. 標準普通股（科技／半導體製造／AI伺服器／電信／民生消費／生技／軟體）同產業 Robust Z-Score 評分流程
    // 註：即便未通過 Stage 0 防雷閘門，仍計算其真實 Q/V/C/M 與參考總分（以健康 peerPool 為基準，不污染常模），
    // 但最終評級一律強制鎖定為 F 級，與金融／循環／ETF 及健檢書保持一致。
    const stageZero =
      stageZeroMap.get(stock.id) ?? evaluateStageZero(stock.stageZeroInput, stock.recommendedProfile);

    const sectorPeers = sectorGroups.get(stock.sector) ?? [];
    const superSec = resolveSuperSector(stock.sector);
    const superPeers = superSec !== 'OTHER' ? (superSectorGroups.get(superSec) ?? []) : [];

    let peerPool: TwStockCandidate[];
    let peerPoolTier: PeerPoolTier;
    if (sectorPeers.length >= 8) {
      peerPool = sectorPeers;
      peerPoolTier = 'sector';
    } else if (superPeers.length >= 8) {
      peerPool = superPeers;
      peerPoolTier = 'super_sector';
    } else {
      peerPool = passedStocks;
      peerPoolTier = 'market';
    }
    const fallbackToMarketPool = peerPoolTier === 'market';
    const sub = computePeerSubScores(stock, peerPool);

    const sQ = Number(
      (
        (sub.roicPct / 100) * 12 +
        (sub.gpaPct / 100) * 10 +
        (sub.ocfToNiPct / 100) * 10 +
        (sub.piotroskiRaw / 100) * 8
      ).toFixed(2)
    );
    const sV = Number(
      (
        (sub.evToEbitda / 100) * 15 +
        (sub.fcfYieldPct / 100) * 12 +
        (sub.effectivePe / 100) * 4 +
        (sub.dividendYieldPct / 100) * 4
      ).toFixed(2)
    );
    const sM = Number(
      (
        (sub.revNear12mHigh / 100) * 10 +
        (sub.revMomSpread / 100) * 10 +
        (sub.trendSlopeScore / 100) * 5
      ).toFixed(2)
    );

    const breakdown: DimensionBreakdown = {
      sQ,
      sV,
      sM,
      piotroskiRaw: stock.piotroskiRaw,
    };

    // 計算第 4 維度 C：台股長期複利、真實填息與下檔防禦得分 (0 - 100)
    const sortinoBonus =
      typeof stock.compoundingMetrics?.sortino3y === 'number'
        ? Math.max(-10, Math.min(12, (stock.compoundingMetrics.sortino3y - 0.6) * 10))
        : 0;
    const compoundingScorePct = Number(
      Math.max(0, Math.min(100, sub.fillRateProxy * 0.5 + sub.lowVolProxy * 0.5 + sortinoBonus)).toFixed(1)
    );

    let rating = evaluateRating({ breakdown, regime, stageZero });

    // v3.4 風險屬性模式：
    // - CONSERVATIVE / BALANCED：整合混合估值（75% 同業橫截面＋25% 自身 5Y P/B 歷史分位）與非對稱投信反擁擠微調
    // - GROWTH（v3.3/v3.4 精修進攻引擎 B）：永久剔除 mom12m1mSharpe 與高頻投信籌碼雜訊，
    //   常態多頭採 3M 營收創高(35%)+營收加速(25%)+RS6M(20%)+有效填息(20%)；防禦體制自動轉為有效填息(30%)+低波(20%)+動能(50%)
    if (riskProfile) {
      const w4 = getStockWeightsForRiskAndRegime(riskProfile, regime);
      const policy = getRiskProfilePolicy(riskProfile);
      const chipsAdj = riskProfile !== 'GROWTH' ? computeAsymmetricTrustFlowAdj(stock) : 0;

      const coreProfitPct = sub.roicPct * 0.55 + sub.gpaPct * 0.45;
      const ocfFloorPct = computeOcfThresholdScorePct(stock.ocfToNiPct);
      const gmQoq = stock.cyclicalMetrics?.grossMarginQoQ;
      const marginalImprovePct =
        typeof gmQoq === 'number' && Number.isFinite(gmQoq)
          ? Math.max(0, Math.min(100, 50 + gmQoq * 8))
          : sub.piotroskiRaw;
      const qPct = Number(
        (
          coreProfitPct * 0.45 +
          sub.piotroskiRaw * 0.22 +
          ocfFloorPct * 0.18 +
          marginalImprovePct * 0.15
        ).toFixed(1)
      );
      const rawCrossValPct = (sV / 35) * 100;
      const vPct =
        riskProfile === 'GROWTH'
          ? Number(rawCrossValPct.toFixed(1))
          : computeHybridValuationPct(rawCrossValPct, stock.cyclicalMetrics?.pbPercentile5to7Y);
      const mPct =
        riskProfile === 'GROWTH'
          ? Number(
              Math.max(
                0,
                Math.min(
                  100,
                  sub.revNear12mHigh * 0.44 + sub.revAccelPct * 0.31 + sub.rs6mVs0050Pct * 0.25
                )
              ).toFixed(1)
            )
          : computeLongHorizonMomentumPct({
              revMomSubPct: sub.revMomSpread,
              priceMomSubPct: sub.mom12m1mSharpe,
              trendSlopeScore: stock.trendSlopeScore,
              mom12m1mSharpe: stock.mom12m1mSharpe,
              riskProfile,
            });

      const score4 =
        riskProfile === 'GROWTH'
          ? computeV32bAlphaScorePct(sub, regime)
          : Number(
              Math.max(
                0,
                Math.min(
                  100,
                  (qPct * w4.wQ + vPct * w4.wV + compoundingScorePct * w4.wC + mPct * w4.wM) / 100 +
                    chipsAdj
                )
              ).toFixed(2)
            );

      const baseGrade: Grade = stageZero.passed ? getBaseGradeFromScore(score4) : 'F';
      let finalGrade: Grade = baseGrade;
      const antiBiasReasons: string[] = [];

      if (stageZero.passed && baseGrade === 'A') {
        if (riskProfile === 'GROWTH') {
          if (qPct < 35 || vPct < 15 || mPct < 60) {
            finalGrade = 'B';
            antiBiasReasons.push(
              `觸發成長路線防偏科降級（${policy.shortLabel}）：須滿足品質 ≥ 35%、估值防泡沫 ≥ 15% 且動能 ≥ 60%，由 A 級降為 B 級。`
            );
          }
        } else if (qPct < 45 || vPct < 40) {
          finalGrade = 'B';
          antiBiasReasons.push(
            `觸發防偏科降級（${policy.shortLabel}）：核心維度未達平衡門檻（Q ≥ 45%、V ≥ 40%），由 A 級降為 B 級。`
          );
        }
      }
      if (stageZero.passed && finalGrade === 'B' && qPct < policy.p2QualityFloorPct) {
        finalGrade = 'C';
        antiBiasReasons.push(`品質得分率 ${qPct.toFixed(1)}% 低於底線 ${policy.p2QualityFloorPct}%，降為 C 級。`);
      }

      const weightedBreakdown: DimensionBreakdown = {
        sQ: Number(((qPct * w4.wQ) / 100).toFixed(2)),
        sV: Number(((vPct * w4.wV) / 100).toFixed(2)),
        sM: Number(((mPct * w4.wM) / 100).toFixed(2)),
        piotroskiRaw: stock.piotroskiRaw,
      };
      rating = {
        ...rating,
        finalScore: score4,
        baseGrade,
        finalGrade,
        qRatioPct: qPct,
        vRatioPct: vPct,
        mRatioPct: mPct,
        weights: {
          wQ: w4.wQ,
          wV: w4.wV,
          wM: w4.wM,
        },
        antiBiasDowngraded: finalGrade !== baseGrade,
        antiBiasReasons,
        firstTranchePct:
          regime === 'DEFENSIVE' ? policy.firstTrancheDefensivePct : policy.firstTrancheNormalPct,
      };
      breakdown.sQ = weightedBreakdown.sQ;
      breakdown.sV = weightedBreakdown.sV;
      breakdown.sM = weightedBreakdown.sM;
    }

    return {
      stock,
      stageZero,
      rating,
      breakdown,
      compoundingScorePct,
      riskProfile,
      sectorSampleCount: peerPoolTier === 'super_sector' ? superPeers.length : sectorPeers.length,
      fallbackToMarketPool,
      peerPoolTier,
      superSector: superSec,
      subScoresPct: {
        roic: sub.roicPct,
        gpa: sub.gpaPct,
        ocfNi: sub.ocfToNiPct,
        piotroski: sub.piotroskiRaw,
        evMultiple: sub.evToEbitda,
        fcfYield: sub.fcfYieldPct,
        pe: sub.effectivePe,
        divYield: sub.dividendYieldPct,
        priceMom: sub.mom12m1mSharpe,
        fundMom: sub.revMomSpread,
        trend: sub.trendSlopeScore,
        fillRate: sub.fillRateProxy,
        lowVol: sub.lowVolProxy,
      },
      track: resolveRankingTrack(stock.recommendedProfile),
      trackRank: 0,
      trackTotal: 0,
      marketRank: 0,
    };
  });

  const gradeOrder: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, F: 4 };
  ranked.sort((a, b) => {
    const gDiff = gradeOrder[a.rating.finalGrade] - gradeOrder[b.rating.finalGrade];
    if (gDiff !== 0) return gDiff;
    return b.rating.finalScore - a.rating.finalScore;
  });

  // v2.2 分軌獨立排名：不拿不同評分尺度的分數跨軌道混排
  const trackGroups = new Map<RankingTrack, BatchRankedStock[]>();
  for (const item of ranked) {
    const list = trackGroups.get(item.track) ?? [];
    list.push(item);
    trackGroups.set(item.track, list);
  }
  trackGroups.forEach((items) => {
    const total = items.length;
    items.forEach((item, idx) => {
      item.trackRank = idx + 1;
      item.trackTotal = total;
    });
  });

  ranked.forEach((item, i) => {
    item.marketRank = i + 1;
  });
  return ranked;
}
