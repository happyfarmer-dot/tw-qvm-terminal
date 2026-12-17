import { describe, expect, it } from 'vitest';
import { computeV32bAlphaScorePct, rankBatchWithZScore } from '../scoringBatchZ';
import { MOCK_TW_STOCKS } from './fixtures/testTwStocks';

describe('TW-QVM v3.2b 精修進攻引擎與評級優先排序驗證', () => {
  it('computeV32bAlphaScorePct 精確執行 32/25/18/15/10 權重加總', () => {
    const score = computeV32bAlphaScorePct({
      revNear12mHigh: 100,
      revAccelPct: 80,
      rs6mVs0050Pct: 60,
      fillRateProxy: 40,
      earningsMomentumProxy: 20,
    });
    // 100*0.32 + 80*0.25 + 60*0.18 + 40*0.15 + 20*0.10 = 32 + 20 + 10.8 + 6 + 2 = 70.8
    expect(score).toBe(70.8);
  });

  it('GROWTH 模式同步為 v3.2b：不受 mom12m1mSharpe 與高頻投信籌碼影響', () => {
    const basePool = MOCK_TW_STOCKS.filter((s) => s.recommendedProfile === 'standard').map((s) => ({
      ...s,
      revNear12mHigh: 0.92,
      revAccelPct: 12.0,
      rs6mVs0050Pct: 8.5,
      earningsMomentumProxy: 4.0,
    }));

    const modifiedPool = basePool.map((s, idx) =>
      idx === 0
        ? {
            ...s,
            mom12m1mSharpe: s.mom12m1mSharpe + 10,
            institutionalFlow: {
              asOfDate: '2026-12-17',
              foreignNet60dLots: 50000,
              trustNet60dLots: 30000,
              dealerNet60dLots: 5000,
              totalInstNet60dLots: 85000,
              trustConsecutiveBuyDays: 20,
              trustFlowToTurnover20d: 18.5,
              instFlowTrend: 'ACCUMULATING' as const,
              marginChange20dPct: -5,
              marginWarningFlag: false,
              summaryNote: 'test',
            },
          }
        : s
    );

    const r1 = rankBatchWithZScore(basePool, 'NORMAL', 'GROWTH');
    const r2 = rankBatchWithZScore(modifiedPool, 'NORMAL', 'GROWTH');
    const targetId = basePool[0].id;
    const score1 = r1.find((x) => x.stock.id === targetId)?.rating.finalScore;
    const score2 = r2.find((x) => x.stock.id === targetId)?.rating.finalScore;
    expect(score1).toBe(score2);
  });

  it('rankBatchWithZScore 嚴格依 A → B → C → D → F 評級優先排序', () => {
    const ranked = rankBatchWithZScore(MOCK_TW_STOCKS, 'NORMAL', 'GROWTH');
    const order: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, F: 4 };
    for (let i = 1; i < ranked.length; i++) {
      const prev = ranked[i - 1];
      const curr = ranked[i];
      const prevOrd = order[prev.rating.finalGrade];
      const currOrd = order[curr.rating.finalGrade];
      expect(prevOrd).toBeLessThanOrEqual(currOrd);
      if (prevOrd === currOrd) {
        expect(prev.rating.finalScore).toBeGreaterThanOrEqual(curr.rating.finalScore);
      }
    }
  });
});
