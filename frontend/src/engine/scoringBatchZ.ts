import { evaluateEtfRating } from './etfScoring';
import { evaluateRating, getBaseGradeFromScore } from './ratingAndRegime';
import { getRiskProfilePolicy, getStockWeightsForRiskAndRegime } from './riskProfile';
import { evaluateStageZero } from './stageZero';
import type {
  BatchRankedStock,
  DimensionBreakdown,
  Grade,
  MarketRegime,
  RatingResult,
  RiskProfile,
  StageZeroResult,
  TwStockCandidate,
  ValuationProfile,
} from './types';

function isEtfProfile(profile: ValuationProfile): boolean {
  return (
    profile === 'etf_market_factor' ||
    profile === 'etf_high_dividend' ||
    profile === 'etf_bond'
  );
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

function meanAndStd(values: number[]): { mean: number; std: number } {
  const valid = values.filter(Number.isFinite);
  if (valid.length === 0) return { mean: 0, std: 0 };
  const mean = valid.reduce((acc, v) => acc + v, 0) / valid.length;
  if (valid.length < 2) return { mean, std: 0 };
  const variance =
    valid.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / valid.length;
  return { mean, std: Math.sqrt(variance) };
}

export function computeWinsorizedZScores(
  values: number[],
  higherIsBetter: boolean
): number[] {
  if (values.length === 0) return [];
  const oriented = values.map((v) => {
    const safe = Number.isFinite(v) ? v : 0;
    return higherIsBetter ? safe : -safe;
  });

  const { mean: rawMean, std: rawStd } = meanAndStd(oriented);
  if (rawStd === 0) return oriented.map(() => 50);

  const lowerBound = rawMean - 3 * rawStd;
  const upperBound = rawMean + 3 * rawStd;
  const winsorized = oriented.map((v) => Math.max(lowerBound, Math.min(upperBound, v)));

  const { mean: wMean, std: wStd } = meanAndStd(winsorized);
  if (wStd === 0) return winsorized.map(() => 50);

  return winsorized.map((v) => {
    const z = (v - wMean) / wStd;
    return Number((normCdf(z) * 100).toFixed(2));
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
  | 'trendSlopeScore'
  | 'fillRateProxy'
  | 'lowVolProxy';

function extractMetric(stock: TwStockCandidate, key: BatchSubKeys): number {
  switch (key) {
    case 'effectivePe': {
      const pe = stock.forwardPe ?? stock.trailingPe;
      return !Number.isFinite(pe) || pe <= 0 ? 999 : pe;
    }
    case 'evToEbitda':
      return !Number.isFinite(stock.evToEbitda) || stock.evToEbitda <= 0 ? 999 : stock.evToEbitda;
    case 'revMomSpread':
      // 近 3 月累計營收 YoY + (3M YoY - 12M YoY) 動能差
      return stock.rev3mCumYoYPct + (stock.rev3mCumYoYPct - stock.rev12mCumYoYPct) * 0.5;
    case 'fillRateProxy': {
      const fr = stock.compoundingMetrics?.fillRate5yPct;
      if (typeof fr === 'number' && Number.isFinite(fr)) {
        const capResPenalty = stock.compoundingMetrics?.capitalReserveDivFlag === true ? 15 : 0;
        return Math.max(0, fr - capResPenalty);
      }
      return stock.consecutive5yDividend ? 72 : 45;
    }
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
  evToEbitda: false,
  fcfYieldPct: true,
  effectivePe: false,
  dividendYieldPct: true,
  mom12m1mSharpe: true,
  revMomSpread: true,
  trendSlopeScore: true,
  fillRateProxy: true,
  lowVolProxy: false,
};

function computePeerSubScores(
  targetId: string,
  peerGroup: TwStockCandidate[]
): Record<BatchSubKeys, number> {
  const idx = peerGroup.findIndex((s) => s.id === targetId);
  const res = {} as Record<BatchSubKeys, number>;
  (Object.keys(DIRECTIONS) as BatchSubKeys[]).forEach((key) => {
    const arr = peerGroup.map((s) => extractMetric(s, key));
    const scores = computeWinsorizedZScores(arr, DIRECTIONS[key]);
    res[key] = idx >= 0 ? scores[idx] : 50;
  });
  return res;
}

/**
 * 階段一（模式 B）：台股普通股＋三大類 ETF 統一批次排名引擎
 * - 若未指定 riskProfile，維持經典 QVM (40/35/25 vs 50/40/10) 計算以確保完全相容既有測試。
 * - 若指定 riskProfile (CONSERVATIVE / BALANCED / GROWTH)，啟用 v2 四因子長期複利評分（品質 Q + 估值 V + 填息低波複利 C + 動能 M）與法人籌碼微調。
 * - ETF 標的自動導流至專屬三軌評分引擎 evaluateEtfRating()。
 */
export function rankBatchWithZScore(
  candidates: TwStockCandidate[],
  regime: MarketRegime,
  riskProfile?: RiskProfile
): BatchRankedStock[] {
  const stockCandidates = candidates.filter((c) => !isEtfProfile(c.recommendedProfile));
  const stageZeroMap = new Map<string, StageZeroResult>();
  const passedStocks: TwStockCandidate[] = [];

  for (const c of stockCandidates) {
    const sz = evaluateStageZero(c.stageZeroInput, c.recommendedProfile);
    stageZeroMap.set(c.id, sz);
    if (sz.passed) passedStocks.push(c);
  }

  const sectorGroups = new Map<string, TwStockCandidate[]>();
  for (const s of passedStocks) {
    const list = sectorGroups.get(s.sector) ?? [];
    list.push(s);
    sectorGroups.set(s.sector, list);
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
        sQ: Number(((b.structureScorePct / 100) * 40).toFixed(2)),
        sV: Number(((b.cashflowValScorePct / 100) * 35).toFixed(2)),
        sM: Number(((b.compoundingScorePct / 100) * 25).toFixed(2)),
      };
      const compatRating: RatingResult = {
        finalScore: etfRating.finalScore,
        baseGrade: etfRating.baseGrade,
        finalGrade: etfRating.finalGrade,
        antiBiasDowngraded: etfRating.antiBiasDowngraded,
        antiBiasReasons: etfRating.antiBiasReasons,
        qRatioPct: b.structureScorePct,
        vRatioPct: b.cashflowValScorePct,
        mRatioPct: b.compoundingScorePct,
        regime,
        weights: {
          wQ: b.weights.wStructure,
          wV: b.weights.wCashflowVal,
          wM: b.weights.wCompounding,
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
        marketRank: 0,
      };
    }

    // 2. 普通股評分流程
    const stageZero =
      stageZeroMap.get(stock.id) ?? evaluateStageZero(stock.stageZeroInput, stock.recommendedProfile);

    if (!stageZero.passed) {
      const zeroBreakdown: DimensionBreakdown = {
        sQ: 0,
        sV: 0,
        sM: 0,
        piotroskiRaw: stock.piotroskiRaw,
      };
      return {
        stock,
        stageZero,
        rating: evaluateRating({ breakdown: zeroBreakdown, regime, stageZero }),
        breakdown: zeroBreakdown,
        compoundingScorePct: 0,
        riskProfile,
        sectorSampleCount: 0,
        fallbackToMarketPool: false,
        subScoresPct: {
          roic: 0,
          gpa: 0,
          ocfNi: 0,
          piotroski: 0,
          evMultiple: 0,
          fcfYield: 0,
          pe: 0,
          divYield: 0,
          priceMom: 0,
          fundMom: 0,
          trend: 0,
          fillRate: 0,
          lowVol: 0,
        },
        marketRank: 0,
      };
    }

    const sectorPeers = sectorGroups.get(stock.sector) ?? [];
    const fallbackToMarketPool = sectorPeers.length < 3;
    const peerPool = fallbackToMarketPool ? passedStocks : sectorPeers;
    const sub = computePeerSubScores(stock.id, peerPool);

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
        (sub.mom12m1mSharpe / 100) * 10 +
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

    // 若啟用 v2 風險屬性模式，依 (wQ, wV, wC, wM) 重新計算總分與籌碼微調（最多 ±3 分不蓋過基本面）
    if (riskProfile) {
      const w4 = getStockWeightsForRiskAndRegime(riskProfile, regime);
      const policy = getRiskProfilePolicy(riskProfile);
      let chipsAdj = 0;
      if (stock.institutionalFlow?.instFlowTrend === 'ACCUMULATING') chipsAdj = 2.0;
      else if (stock.institutionalFlow?.instFlowTrend === 'DISTRIBUTING') chipsAdj = -2.0;
      if (stock.institutionalFlow?.marginWarningFlag === true) chipsAdj -= 2.0;

      const qPct = (sQ / 40) * 100;
      const vPct = (sV / 35) * 100;
      const mPct = (sM / 25) * 100;

      const score4 = Number(
        Math.max(
          0,
          Math.min(
            100,
            (qPct * w4.wQ + vPct * w4.wV + compoundingScorePct * w4.wC + mPct * w4.wM) / 100 + chipsAdj
          )
        ).toFixed(2)
      );

      const baseGrade = getBaseGradeFromScore(score4);
      let finalGrade: Grade = baseGrade;
      const antiBiasReasons: string[] = [];

      // 保守/穩健長期複利模式下，不因短線動能偏弱就否定深度價值的護城河好股；但品質與估值必須達底線！
      if (baseGrade === 'A') {
        if (qPct < 45 || vPct < 40 || (riskProfile === 'GROWTH' && mPct < 40)) {
          finalGrade = 'B';
          antiBiasReasons.push(
            `觸發防偏科降級（${policy.shortLabel}）：核心維度未達平衡門檻，由 A 級降為 B 級。`
          );
        }
      }
      if (finalGrade === 'B' && qPct < policy.p2QualityFloorPct) {
        finalGrade = 'C';
        antiBiasReasons.push(`品質得分率 ${qPct.toFixed(1)}% 低於底線 ${policy.p2QualityFloorPct}%，降為 C 級。`);
      }

      rating = {
        ...rating,
        finalScore: score4,
        baseGrade,
        finalGrade,
        antiBiasDowngraded: finalGrade !== baseGrade,
        antiBiasReasons,
        firstTranchePct:
          regime === 'DEFENSIVE' ? policy.firstTrancheDefensivePct : policy.firstTrancheNormalPct,
      };
    }

    return {
      stock,
      stageZero,
      rating,
      breakdown,
      compoundingScorePct,
      riskProfile,
      sectorSampleCount: sectorPeers.length,
      fallbackToMarketPool,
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
      marketRank: 0,
    };
  });

  const gradeOrder: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, F: 4 };
  ranked.sort((a, b) => {
    const gDiff = gradeOrder[a.rating.finalGrade] - gradeOrder[b.rating.finalGrade];
    if (gDiff !== 0) return gDiff;
    return b.rating.finalScore - a.rating.finalScore;
  });
  ranked.forEach((item, i) => {
    item.marketRank = i + 1;
  });
  return ranked;
}
