import { describe, expect, it } from 'vitest';
import { evaluateRegimeSuggestion } from '../ratingAndRegime';
import { computeV32bAlphaScorePct, rankBatchWithZScore } from '../scoringBatchZ';
import { parseTwCsvUniverse } from '../../services/staticDataService';
import { parseTwBackupJson } from '../../services/storage';
import { MOCK_TW_STOCKS } from './fixtures/testTwStocks';

describe('TW-QVM v3.3 精修進攻引擎、體制同步與輸入資安驗證', () => {
  it('computeV32bAlphaScorePct 精確執行 v3.3 NORMAL (35/25/20/20) 與 DEFENSIVE 權重切換，且完全無視負 IC earningsMomentumProxy', () => {
    const scoreNormal = computeV32bAlphaScorePct(
      {
        revNear12mHigh: 100,
        revAccelPct: 80,
        rs6mVs0050Pct: 60,
        fillRateProxy: 40,
        lowVolProxy: 90,
        earningsMomentumProxy: 0,
      },
      'NORMAL'
    );
    // 100*0.35 + 80*0.25 + 60*0.20 + 40*0.20 = 35 + 20 + 12 + 8 = 75
    expect(scoreNormal).toBe(75);

    const scoreDef = computeV32bAlphaScorePct(
      {
        revNear12mHigh: 100,
        revAccelPct: 80,
        rs6mVs0050Pct: 60,
        fillRateProxy: 40,
        lowVolProxy: 90,
        earningsMomentumProxy: 100,
      },
      'DEFENSIVE'
    );
    // 40*0.30 + 90*0.20 + 100*0.25 + 80*0.15 + 60*0.10 = 12 + 18 + 25 + 12 + 6 = 73
    expect(scoreDef).toBe(73);
  });

  it('GROWTH 模式同步為 v3.3：不受 mom12m1mSharpe 與高頻投信籌碼影響', () => {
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

  it('evaluateRegimeSuggestion 與後端同步支援美股 S&P500/VIX 及三段式風險燈號', () => {
    const caution = evaluateRegimeSuggestion(
      {
        indexClose: 22000,
        ma200: 21000,
        drawdown20dPct: 3,
        annualizedVol20dPct: 16,
        usMacro: { sp500Close: 5900, sp500Ma200: 5500, vixClose: 26.5 },
      },
      'NORMAL'
    );
    expect(caution.suggestedRegime).toBe('NORMAL');
    expect(caution.riskLevel).toBe('CAUTION');
    expect(caution.targetExposurePct).toBe(70);

    const defensive = evaluateRegimeSuggestion(
      {
        indexClose: 22000,
        ma200: 21000,
        drawdown20dPct: 3,
        annualizedVol20dPct: 16,
        usMacro: { sp500Close: 5100, sp500Ma200: 5500, vixClose: 27.0 },
      },
      'NORMAL'
    );
    expect(defensive.suggestedRegime).toBe('DEFENSIVE');
    expect(defensive.riskLevel).toBe('DEFENSIVE');
    expect(defensive.targetExposurePct).toBe(40);
  });

  it('parseTwBackupJson 透過 Zod 白名單自動剝除未定義或惡意覆寫欄位', () => {
    const raw = JSON.stringify({
      regime: 'DEFENSIVE',
      riskProfile: 'GROWTH',
      loadSnapshot: 'hacked',
      evilProp: { nested: true },
    });
    const parsed = parseTwBackupJson(raw) as Record<string, unknown>;
    expect(parsed.regime).toBe('DEFENSIVE');
    expect(parsed.riskProfile).toBe('GROWTH');
    expect('loadSnapshot' in parsed).toBe(false);
    expect('evilProp' in parsed).toBe(false);
  });

  it('parseTwCsvUniverse 支援 RFC 4180 引號含逗號欄位並正確解析', () => {
    const csv = [
      'symbol,name,sector,price,ma120,ma200,annualizedVolPct,roicPct,gpaPct,ocfToNiPct,piotroskiRaw,evToEbitda,fcfYieldPct,trailingPe,dividendYieldPct,rev3mCumYoYPct,rev12mCumYoYPct,mom12m1mSharpe,trendSlopeScore',
      '2330,"台積電, Inc.","半導體, 製造",950,900,850,24,25,38,110,8,12,4,20,2,30,22,1.2,10',
    ].join('\n');
    const res = parseTwCsvUniverse(csv);
    expect(res.errors).toHaveLength(0);
    expect(res.stocks).toHaveLength(1);
    expect(res.stocks[0].name).toBe('台積電, Inc.');
    expect(res.stocks[0].sector).toBe('半導體, 製造');
    expect(res.stocks[0].price).toBe(950);
  });
});

