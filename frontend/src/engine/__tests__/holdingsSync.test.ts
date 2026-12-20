import { beforeEach, describe, expect, it } from 'vitest';
import { useTwQuantStore } from '../../store/useTwQuantStore';
import type { HoldingPosition } from '../types';
import { MOCK_TW_STOCKS } from './fixtures/testTwStocks';

function buildStaleHolding(symbol: string): HoldingPosition {
  const st = useTwQuantStore.getState();
  const ranked = st.rankedBySymbolMap[symbol];
  if (!ranked) throw new Error(`fixture ${symbol} missing from rankedBySymbolMap`);
  const stock = ranked.stock;
  return {
    id: `h-${symbol}`,
    symbol,
    name: stock.name,
    sector: stock.sector,
    valuationProfile: stock.recommendedProfile,
    shares: 1000,
    costPrice: stock.price,
    currentPrice: stock.price,
    highestPriceSinceEntry: stock.price,
    atr20: stock.atr20,
    ma60: stock.ma50,
    ma120: stock.ma120,
    ma200: stock.ma200,
    daysBelow200Ma: stock.daysBelow200Ma,
    moatPermanentlyBroken: false,
    stopDrawdownThresholdPct: 15,
    // 刻意注入過期評分（-1 分、F 級），驗證 store action 會以即時排名覆寫
    currentRating: { ...ranked.rating, finalScore: -1, finalGrade: 'F' },
    currentBreakdown: ranked.breakdown,
  };
}

describe('Stage 2：個人持倉評分與全市場即時排名同步', () => {
  beforeEach(() => {
    useTwQuantStore.getState().resetPersonalData();
    useTwQuantStore.getState().setRegime('NORMAL');
    useTwQuantStore.getState().upsertUniverseStocks(MOCK_TW_STOCKS);
  });

  it('setRegime / setRiskProfile 會同步刷新既有持倉 currentRating（標準股與金融股）', () => {
    const store = useTwQuantStore.getState();
    store.addHolding(buildStaleHolding('2330'));
    store.addHolding(buildStaleHolding('2886'));
    expect(useTwQuantStore.getState().holdings.every((h) => h.currentRating.finalScore === -1)).toBe(
      true
    );

    useTwQuantStore.getState().setRegime('DEFENSIVE');
    let s = useTwQuantStore.getState();
    for (const h of s.holdings) {
      expect(h.currentRating).toEqual(s.rankedBySymbolMap[h.symbol].rating);
      expect(h.currentRating.finalScore).not.toBe(-1);
    }

    useTwQuantStore.getState().setRiskProfile('CONSERVATIVE');
    s = useTwQuantStore.getState();
    for (const h of s.holdings) {
      expect(h.currentRating).toEqual(s.rankedBySymbolMap[h.symbol].rating);
    }
  });

  it('loadSnapshot 匯入之舊備份持倉會以即時排名重新評分', () => {
    const stale = buildStaleHolding('2330');
    useTwQuantStore.getState().loadSnapshot({ regime: 'NORMAL', holdings: [stale] });
    const s = useTwQuantStore.getState();
    expect(s.holdings).toHaveLength(1);
    expect(s.holdings[0].currentRating.finalScore).not.toBe(-1);
    expect(s.holdings[0].currentRating).toEqual(s.rankedBySymbolMap['2330'].rating);
  });
});
