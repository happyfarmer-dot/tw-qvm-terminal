import { getBaseGradeFromScore } from './ratingAndRegime';
import { getRiskProfilePolicy } from './riskProfile';
import type {
  EtfBreakdown,
  EtfMetrics,
  EtfRatingResult,
  Grade,
  MarketRegime,
  RiskProfile,
  StageZeroRedFlag,
  StageZeroResult,
} from './types';

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * ETF 專屬階段零防雷閘門：
 * 1. 清算／下市風險：基金規模 (AUM) < 5 億元
 * 2. 流動性風險：20 日均成交金額 < 500 萬元
 * 3. 溢價追高熔斷：市價溢價 > 3.0%（禁止追價）
 * 4. 高息陷阱警訊：高股息 ETF 3Y 含息年化報酬為負且低於 -5%（嚴重賺股息賠價差）
 */
export function evaluateEtfStageZero(
  metrics: EtfMetrics,
  avgDailyTurnover20dTWD: number | null
): StageZeroResult {
  const redFlags: StageZeroRedFlag[] = [];
  const pendingManualChecks: string[] = [];

  if (metrics.aumBillionTwd === null) {
    pendingManualChecks.push('基金規模 (AUM) 待更新');
  } else if (metrics.aumBillionTwd < 5) {
    redFlags.push({
      code: 'ETF_LOW_AUM',
      title: 'ETF 規模過小（清算下市風險）',
      detail: `目前規模僅 ${metrics.aumBillionTwd.toFixed(1)} 億元（低於 5 億元安全紅線）。`,
    });
  }

  if (avgDailyTurnover20dTWD === null) {
    pendingManualChecks.push('近 20 日均成交金額待同步');
  } else if (avgDailyTurnover20dTWD < 5_000_000) {
    redFlags.push({
      code: 'ETF_LOW_LIQUIDITY',
      title: 'ETF 流動性不足 (< NT$ 500 萬)',
      detail: `近 20 日均成交金額僅 NT$ ${(avgDailyTurnover20dTWD / 1e6).toFixed(2)} 百萬，買賣滑價過大。`,
    });
  }

  if (isFiniteNum(metrics.premiumDiscountPct) && metrics.premiumDiscountPct > 3.0) {
    redFlags.push({
      code: 'ETF_HIGH_PREMIUM',
      title: '市價嚴重溢價 (> +3.0%)',
      detail: `目前溢價達 +${metrics.premiumDiscountPct.toFixed(2)}%，禁止追高以免溢價收斂虧損。`,
    });
  }

  if (
    metrics.etfProfile === 'etf_high_dividend' &&
    isFiniteNum(metrics.totalReturnCagr3yPct) &&
    metrics.totalReturnCagr3yPct < -5.0
  ) {
    redFlags.push({
      code: 'ETF_DIVIDEND_TRAP',
      title: '高股息陷阱（含息總報酬嚴重為負）',
      detail: `近 3 年含息年化總報酬僅 ${metrics.totalReturnCagr3yPct.toFixed(1)}%，嚴重賺股息賠價差。`,
    });
  }

  const passed = redFlags.length === 0;
  return {
    passed,
    gradeOverride: passed ? null : 'F',
    redFlags,
    pendingManualChecks,
  };
}

/**
 * 台股三軌 ETF 專屬量化評分引擎：
 * - etf_market_factor（市值／低波因子型）
 * - etf_high_dividend（高股息型）
 * - etf_bond（長短天期美債／投資級公司債型）
 *
 * 依系統風險屬性 (CONSERVATIVE / BALANCED / GROWTH) 動態加權：
 * E1 結構與成本效率 (0-100) + E2 含息複利與風險調整報酬 (0-100) + E3 現金流、填息與買點位階 (0-100)
 */
export function evaluateEtfRating(params: {
  metrics: EtfMetrics;
  avgDailyTurnover20dTWD: number | null;
  regime: MarketRegime;
  riskProfile?: RiskProfile;
}): EtfRatingResult {
  const { metrics, avgDailyTurnover20dTWD, regime, riskProfile = 'BALANCED' } = params;
  const policy = getRiskProfilePolicy(riskProfile);
  const weights = policy.etfWeights[metrics.etfProfile];
  const stageZero = evaluateEtfStageZero(metrics, avgDailyTurnover20dTWD);

  const firstTranchePct =
    regime === 'DEFENSIVE' ? policy.firstTrancheDefensivePct : policy.firstTrancheNormalPct;

  // --- E1: 結構與成本效率 (0 - 100) ---
  // 1) 內扣總費用率 TER (45%)
  let terScore = 60;
  if (isFiniteNum(metrics.expenseRatioPct)) {
    const ter = metrics.expenseRatioPct;
    if (metrics.etfProfile === 'etf_bond') {
      terScore = ter <= 0.18 ? 98 : ter <= 0.25 ? 88 : ter <= 0.32 ? 75 : ter <= 0.45 ? 55 : 30;
    } else if (metrics.etfProfile === 'etf_market_factor') {
      terScore = ter <= 0.25 ? 98 : ter <= 0.35 ? 88 : ter <= 0.45 ? 76 : ter <= 0.60 ? 58 : 35;
    } else {
      terScore = ter <= 0.40 ? 92 : ter <= 0.48 ? 80 : ter <= 0.65 ? 64 : 40;
    }
  }
  // 2) 規模與流動性 (35%)
  let aumScore = 60;
  if (isFiniteNum(metrics.aumBillionTwd)) {
    const aum = metrics.aumBillionTwd;
    aumScore = aum >= 100 ? 98 : aum >= 30 ? 88 : aum >= 15 ? 76 : aum >= 8 ? 62 : 35;
  }
  // 3) 折溢價與免稅優勢 (20%)
  let premScore = 80;
  if (isFiniteNum(metrics.premiumDiscountPct)) {
    const p = metrics.premiumDiscountPct;
    premScore = p <= 0 ? 96 : p <= 0.5 ? 86 : p <= 1.2 ? 70 : p <= 2.0 ? 50 : 20;
  } else if (metrics.etfProfile === 'etf_bond' && metrics.taxRatePct === 0) {
    premScore = 90; // 債券 ETF 免證交稅結構優勢
  }
  const structureScorePct = Number(clamp(terScore * 0.45 + aumScore * 0.35 + premScore * 0.2, 0, 100).toFixed(1));

  // --- E2: 含息複利與風險調整報酬 (0 - 100) ---
  const refCagr = metrics.totalReturnCagr3yPct ?? metrics.totalReturnCagr1yPct;
  let cagrScore = 55;
  if (isFiniteNum(refCagr)) {
    if (metrics.etfProfile === 'etf_bond') {
      cagrScore = refCagr >= 6 ? 92 : refCagr >= 3.5 ? 80 : refCagr >= 1 ? 66 : refCagr >= -2 ? 52 : 34;
    } else {
      cagrScore = refCagr >= 16 ? 98 : refCagr >= 11 ? 88 : refCagr >= 7 ? 74 : refCagr >= 3 ? 58 : 30;
    }
  }

  let riskAdjScore = 58;
  if (isFiniteNum(metrics.sortino3y)) {
    const s = metrics.sortino3y;
    riskAdjScore = s >= 1.6 ? 98 : s >= 1.1 ? 86 : s >= 0.7 ? 72 : s >= 0.3 ? 55 : 32;
  } else if (isFiniteNum(metrics.sharpe3y)) {
    const sh = metrics.sharpe3y;
    riskAdjScore = sh >= 1.1 ? 94 : sh >= 0.7 ? 80 : sh >= 0.3 ? 64 : 38;
  }

  let mddScore = 60;
  if (isFiniteNum(metrics.maxDrawdown3yPct)) {
    const dd = metrics.maxDrawdown3yPct;
    if (metrics.etfProfile === 'etf_bond') {
      mddScore = dd <= 8 ? 96 : dd <= 15 ? 82 : dd <= 22 ? 66 : 45;
    } else {
      mddScore = dd <= 12 ? 98 : dd <= 18 ? 86 : dd <= 25 ? 72 : dd <= 32 ? 56 : 34;
    }
  }
  // 高息 ETF 防左手換右手檢核懲罰
  let yieldTrapPenalty = 0;
  if (metrics.etfProfile === 'etf_high_dividend' && metrics.totalReturnExceedsYield === false) {
    yieldTrapPenalty = 15;
  }
  const compoundingScorePct = Number(
    clamp(cagrScore * 0.4 + riskAdjScore * 0.35 + mddScore * 0.25 - yieldTrapPenalty, 0, 100).toFixed(1)
  );

  // --- E3: 現金流、填息力與買點位階 (0 - 100) ---
  let fillScore = 65;
  if (isFiniteNum(metrics.fillRate5yPct)) {
    const fr = metrics.fillRate5yPct;
    const daysBonus =
      isFiniteNum(metrics.avgFillDays5y) && metrics.avgFillDays5y <= 25
        ? 8
        : isFiniteNum(metrics.avgFillDays5y) && metrics.avgFillDays5y <= 60
          ? 3
          : -4;
    fillScore = clamp(fr * 0.92 + daysBonus, 15, 100);
  }

  let yieldOrRateScore = 65;
  if (metrics.etfProfile === 'etf_bond') {
    // 債券 ETF：重點在殖利率與美債 10Y 利差 + 信用評等
    const y = metrics.trailingYieldPct ?? 4.2;
    const spread = metrics.yieldSpreadVsTnxPct ?? 0.3;
    const baseY = y >= 5.5 ? 95 : y >= 4.5 ? 86 : y >= 3.8 ? 76 : 58;
    const spreadBonus = spread >= 0.8 ? 10 : spread >= 0 ? 4 : -4;
    const creditBonus =
      metrics.creditRating && (metrics.creditRating.startsWith('AA') || metrics.creditRating.startsWith('A'))
        ? 6
        : 0;
    yieldOrRateScore = clamp(baseY + spreadBonus + creditBonus, 20, 100);
  } else if (metrics.etfProfile === 'etf_high_dividend') {
    const y = metrics.trailingYieldPct ?? 5.5;
    // 合理永續殖利率 5%–9% 最佳；過高 (>11%) 警示不可持續或吃本金
    yieldOrRateScore = y >= 5.5 && y <= 9.5 ? 92 : y >= 4.0 && y < 5.5 ? 76 : y > 9.5 ? 72 : 48;
  } else {
    const y = metrics.trailingYieldPct ?? 3.0;
    yieldOrRateScore = y >= 3.5 ? 84 : y >= 2.2 ? 76 : 65;
  }

  // 長期左側買點位階：200MA 乖離（對長期存股/ETF，回檔接近或低於 200MA 反而加分！）
  let valuationTimingScore = 70;
  if (isFiniteNum(metrics.biasFromMa200Pct)) {
    const b = metrics.biasFromMa200Pct;
    if (b >= -12 && b <= 3) {
      valuationTimingScore = 95; // 左側黃金定投／加碼區
    } else if (b < -12) {
      valuationTimingScore = 90; // 深度折價左側區
    } else if (b <= 12) {
      valuationTimingScore = 76; // 正常多頭區
    } else if (b <= 22) {
      valuationTimingScore = 58; // 略偏熱，改定期定額
    } else {
      valuationTimingScore = 40; // 短線過熱乖離過大
    }
  }

  let cashflowValScorePct: number;
  if (metrics.etfProfile === 'etf_bond') {
    cashflowValScorePct = Number(
      clamp(yieldOrRateScore * 0.55 + valuationTimingScore * 0.3 + fillScore * 0.15, 0, 100).toFixed(1)
    );
  } else if (metrics.etfProfile === 'etf_high_dividend') {
    cashflowValScorePct = Number(
      clamp(fillScore * 0.45 + yieldOrRateScore * 0.35 + valuationTimingScore * 0.2, 0, 100).toFixed(1)
    );
  } else {
    cashflowValScorePct = Number(
      clamp(valuationTimingScore * 0.45 + fillScore * 0.35 + yieldOrRateScore * 0.2, 0, 100).toFixed(1)
    );
  }

  const breakdown: EtfBreakdown = {
    structureScorePct,
    compoundingScorePct,
    cashflowValScorePct,
    weights,
  };

  const rawScore =
    (structureScorePct * weights.wStructure +
      compoundingScorePct * weights.wCompounding +
      cashflowValScorePct * weights.wCashflowVal) /
    100;
  const finalScore = Number(clamp(rawScore, 0, 100).toFixed(2));

  if (!stageZero.passed) {
    return {
      profile: metrics.etfProfile,
      riskProfile,
      regime,
      breakdown,
      finalScore,
      baseGrade: 'F',
      finalGrade: 'F',
      antiBiasDowngraded: false,
      antiBiasReasons: [],
      leftSideAccumulateSignal: false,
      accumulationHint: '觸發 ETF 階段零防雷紅線，暫停建倉。',
      firstTranchePct: 0,
      stageZero,
    };
  }

  const baseGrade = getBaseGradeFromScore(finalScore);
  let finalGrade: Grade = baseGrade;
  const antiBiasReasons: string[] = [];

  if (baseGrade === 'A') {
    if (structureScorePct < 50 || compoundingScorePct < 45 || cashflowValScorePct < 45) {
      finalGrade = 'B';
      antiBiasReasons.push('觸發 ETF 防偏科降級：單一維度低於安全門檻，由 A 級調降為 B 級。');
    }
  }
  if (
    metrics.etfProfile === 'etf_high_dividend' &&
    metrics.totalReturnExceedsYield === false &&
    (finalGrade === 'A' || finalGrade === 'B')
  ) {
    finalGrade = 'C';
    antiBiasReasons.push('高股息防左手換右手熔斷：含息總報酬低於配息率，強制鎖定 C 級以防賺息賠價差。');
  }

  const leftSideAccumulateSignal =
    (isFiniteNum(metrics.biasFromMa200Pct) && metrics.biasFromMa200Pct <= 2) ||
    (metrics.etfProfile === 'etf_bond' && (metrics.trailingYieldPct ?? 0) >= 4.5);

  const accumulationHint = leftSideAccumulateSignal
    ? `左側黃金加碼區：目前位階具安全邊際，建議依「${policy.shortLabel}」目標配置分批進場（首筆 ${Math.round(
        firstTranchePct * 100
      )}%），免設短線停損。`
    : `常態複利配置：建議以定期定額或逢回檔靠近季線／年線分批承接，長期複利滾存息收。`;

  return {
    profile: metrics.etfProfile,
    riskProfile,
    regime,
    breakdown,
    finalScore,
    baseGrade,
    finalGrade,
    antiBiasDowngraded: finalGrade !== baseGrade,
    antiBiasReasons,
    leftSideAccumulateSignal,
    accumulationHint,
    firstTranchePct,
    stageZero,
  };
}
