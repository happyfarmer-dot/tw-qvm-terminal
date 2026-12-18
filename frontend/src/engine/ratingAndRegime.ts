import type {
  BenchmarkRegimeInput,
  DimensionBreakdown,
  Grade,
  MarketRegime,
  RatingResult,
  RegimeEvaluation,
  RegimeWeights,
  StageZeroResult,
} from './types';

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function getRegimeWeights(regime: MarketRegime): RegimeWeights {
  if (regime === 'DEFENSIVE') {
    return { wQ: 50, wV: 40, wM: 10 };
  }
  return { wQ: 40, wV: 35, wM: 25 };
}

export function getFirstTranchePct(regime: MarketRegime): number {
  return regime === 'DEFENSIVE' ? 0.3 : 0.5;
}

/**
 * 台美雙重市場體制與三段式風險燈號判定器（與後端 regime_detector.py 同步）：
 * - DEFENSIVE（建議倉位 40%）：
 *   1. 台股轉弱：(收盤 < 200MA) 且 (近 20 日最大回撤 > 10% 或 20 日年化波動率 > 25%)
 *   2. 美股總經警戒：(S&P 500 < 200MA) 且 (VIX ≥ 25)
 * - CAUTION（警戒緩衝，建議倉位 70%）：任一單項警訊觸發（例如跌破 200MA、單邊高波動或 VIX ≥ 25）
 * - NORMAL（常態多頭，建議倉位 100%）：無上述警訊
 */
export function evaluateRegimeSuggestion(
  input: BenchmarkRegimeInput,
  currentRegime: MarketRegime
): RegimeEvaluation {
  const belowMa200 =
    Number.isFinite(input.indexClose) &&
    Number.isFinite(input.ma200) &&
    input.ma200 > 0 &&
    input.indexClose < input.ma200;

  const deepDrawdown = Number.isFinite(input.drawdown20dPct) && input.drawdown20dPct > 10;
  const highVol =
    Number.isFinite(input.annualizedVol20dPct) && input.annualizedVol20dPct > 25;

  const spClose = input.usMacro?.sp500Close;
  const spMa200 = input.usMacro?.sp500Ma200;
  const vixClose = input.usMacro?.vixClose;
  const spBelowMa200 =
    typeof spClose === 'number' &&
    typeof spMa200 === 'number' &&
    Number.isFinite(spClose) &&
    Number.isFinite(spMa200) &&
    spMa200 > 0 &&
    spClose < spMa200;
  const vixHigh = typeof vixClose === 'number' && Number.isFinite(vixClose) && vixClose >= 25;

  const reasons: string[] = [];
  if (belowMa200) {
    reasons.push(
      `加權指數 (${input.indexClose.toLocaleString()}) 低於 200MA (${input.ma200.toLocaleString()})`
    );
  }
  if (deepDrawdown) {
    reasons.push(`近 20 日最大回撤 ${input.drawdown20dPct.toFixed(1)}% (> 10%)`);
  }
  if (highVol) {
    reasons.push(`近 20 日年化波動率 ${input.annualizedVol20dPct.toFixed(1)}% (> 25%)`);
  }
  if (spBelowMa200 && typeof spClose === 'number' && typeof spMa200 === 'number') {
    reasons.push(
      `美股 S&P 500 (${spClose.toLocaleString()}) 低於 200MA (${spMa200.toLocaleString()})`
    );
  }
  if (vixHigh && typeof vixClose === 'number') {
    reasons.push(`美股恐慌指數 VIX 達 ${vixClose.toFixed(1)}（≥ 25 警戒線）`);
  }

  const twDefensive = belowMa200 && (deepDrawdown || highVol);
  const usDefensive = spBelowMa200 && vixHigh;
  const shouldDefensive = twDefensive || usDefensive;
  const hasAnyWarning = belowMa200 || deepDrawdown || highVol || spBelowMa200 || vixHigh;

  const suggestedRegime: MarketRegime = shouldDefensive ? 'DEFENSIVE' : 'NORMAL';
  const riskLevel = shouldDefensive ? 'DEFENSIVE' : hasAnyWarning ? 'CAUTION' : 'NORMAL';
  const targetExposurePct = shouldDefensive ? 40 : hasAnyWarning ? 70 : 100;

  return {
    suggestedRegime,
    riskLevel,
    targetExposurePct,
    shouldPromptSwitch: suggestedRegime !== currentRegime,
    reasons,
    weights: getRegimeWeights(suggestedRegime),
    firstTranchePct: getFirstTranchePct(suggestedRegime),
  };
}

/**
 * 統一標準化總分公式：
 * FinalScore = (S_Q / 40) * wQ + (S_V / 35) * wV + (S_M / 25) * wM
 */
export function computeFinalScore(
  breakdown: Pick<DimensionBreakdown, 'sQ' | 'sV' | 'sM'>,
  regime: MarketRegime
): number {
  const weights = getRegimeWeights(regime);
  const sQ = clamp(breakdown.sQ, 0, 40);
  const sV = clamp(breakdown.sV, 0, 35);
  const sM = clamp(breakdown.sM, 0, 25);

  const raw = (sQ / 40) * weights.wQ + (sV / 35) * weights.wV + (sM / 25) * weights.wM;
  return Number(clamp(raw, 0, 100).toFixed(2));
}

export function getBaseGradeFromScore(finalScore: number): Grade {
  if (finalScore >= 80) return 'A';
  if (finalScore >= 65) return 'B';
  if (finalScore >= 50) return 'C';
  return 'D';
}

export function evaluateRating(params: {
  breakdown: DimensionBreakdown;
  regime: MarketRegime;
  stageZero: StageZeroResult;
}): RatingResult {
  const { breakdown, regime, stageZero } = params;
  const weights = getRegimeWeights(regime);
  const firstTranchePct = getFirstTranchePct(regime);

  const sQ = clamp(breakdown.sQ, 0, 40);
  const sV = clamp(breakdown.sV, 0, 35);
  const sM = clamp(breakdown.sM, 0, 25);

  const qRatioPct = Number(((sQ / 40) * 100).toFixed(1));
  const vRatioPct = Number(((sV / 35) * 100).toFixed(1));
  const mRatioPct = Number(((sM / 25) * 100).toFixed(1));

  const finalScore = computeFinalScore({ sQ, sV, sM }, regime);

  if (!stageZero.passed) {
    return {
      finalScore,
      baseGrade: 'F',
      finalGrade: 'F',
      antiBiasDowngraded: false,
      antiBiasReasons: [],
      qRatioPct,
      vRatioPct,
      mRatioPct,
      regime,
      weights,
      firstTranchePct,
      stageZero,
    };
  }

  const baseGrade = getBaseGradeFromScore(finalScore);
  let finalGrade: Grade = baseGrade;
  const antiBiasReasons: string[] = [];

  if (baseGrade === 'A') {
    const failedDims: string[] = [];
    if (sQ < 16) failedDims.push(`品質 Q (${sQ.toFixed(1)}/40, ${qRatioPct}%)`);
    if (sV < 14) failedDims.push(`價值 V (${sV.toFixed(1)}/35, ${vRatioPct}%)`);
    if (sM < 10) failedDims.push(`動能 M (${sM.toFixed(1)}/25, ${mRatioPct}%)`);

    if (failedDims.length > 0) {
      finalGrade = 'B';
      if (sM < 10 && sQ >= 16 && sV >= 14) {
        antiBiasReasons.push('觸發防偏科降級：動能維度不足 40%（M < 10/25），疑似價值陷阱');
      } else {
        antiBiasReasons.push(
          `觸發防偏科降級：${failedDims.join('、')} 未達 40% 門檻，由 A 級強制降為 B 級`
        );
      }
    }
  }

  if (finalGrade === 'B' && sQ < 16) {
    finalGrade = 'C';
    antiBiasReasons.push(
      `觸發品質底線降級：品質維度僅 ${sQ.toFixed(1)}/40 (${qRatioPct}% < 40%)，由 B 級強制降為 C 級`
    );
  }

  return {
    finalScore,
    baseGrade,
    finalGrade,
    antiBiasDowngraded: finalGrade !== baseGrade,
    antiBiasReasons,
    qRatioPct,
    vRatioPct,
    mRatioPct,
    regime,
    weights,
    firstTranchePct,
    stageZero,
  };
}
