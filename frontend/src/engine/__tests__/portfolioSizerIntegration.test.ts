import { beforeEach, describe, expect, it } from 'vitest';
import { evaluateFinancialRating } from '../financialScoring';
import { calculatePortfolioSizing } from '../portfolioSizing';
import { adviseHoldingExit } from '../tradeAdvisor';
import { useTwQuantStore } from '../../store/useTwQuantStore';
import type { HoldingPosition, SizingCandidate, TwStockCandidate } from '../types';
import { MOCK_TW_STOCKS } from './fixtures/testTwStocks';

describe('Stage 4：Store ↔ Sizer ↔ Portfolio 端到端整合測試與獨立商銀監理評分', () => {
  beforeEach(() => {
    useTwQuantStore.getState().resetPersonalData();
    useTwQuantStore.getState().setRegime('NORMAL');
    useTwQuantStore.getState().setRiskProfile('BALANCED');
    useTwQuantStore.getState().upsertUniverseStocks(MOCK_TW_STOCKS);
  });

  it('Store 選股與 calculatePortfolioSizing 分桶反波動率配置、台股整張／零股拆解及產業上限縮放正常連動', () => {
    const bondEtf: TwStockCandidate = {
      ...MOCK_TW_STOCKS[0],
      id: 'tw-00679b',
      symbol: '00679B',
      name: '元大美債20年',
      assetClass: 'etf',
      sector: '債券ETF',
      recommendedProfile: 'etf_bond',
      price: 30.5,
      annualizedVolPct: 9.5,
      etfMetrics: {
        etfProfile: 'etf_bond',
        issuer: '元大投信',
        benchmarkName: 'ICE美國政府20+年期債券指數',
        expenseRatioPct: 0.14,
        aumBillionTwd: 280,
        distributionFreq: 'quarterly',
        taxRatePct: 0,
        premiumDiscountPct: 0.05,
        trailingYieldPct: 4.6,
        trailing12mCashDiv: 1.4,
        totalReturnExceedsYield: true,
        fillRate5yPct: 85,
        avgFillDays5y: 25,
        dividendCagr5yPct: 3.0,
        consecutiveCashDivYears: 6,
        totalReturnCagr1yPct: 4.2,
        totalReturnCagr3yPct: 3.8,
        totalReturnCagr5yPct: 2.5,
        maxDrawdown3yPct: 12,
        sharpe3y: 0.7,
        sortino3y: 0.9,
        calmar3y: 0.32,
        biasFromMa200Pct: -1.2,
        durationYears: 16.5,
        creditRating: 'AA+',
        yieldSpreadVsTnxPct: 0.4,
        bondRatePositionLabel: '殖利率高檔鎖息區',
      },
    };

    const store = useTwQuantStore.getState();
    store.upsertUniverseStocks([bondEtf]);
    store.toggleSizingSelection('tw-00679b');
    store.toggleSizingSelection(MOCK_TW_STOCKS[0].id); // 2330 半導體業
    store.toggleSizingSelection(MOCK_TW_STOCKS[1].id); // 2308 電子零組件業
    store.toggleSizingSelection(MOCK_TW_STOCKS[8].id); // 2886 金融保險業
    store.updateSizingConfig({
      totalActiveCapital: 2_000_000,
      minWeightPct: 5,
      maxWeightPct: 45,
      sectorCapPct: 35,
      applySectorScaling: true,
      sizingMode: 'BUCKETED',
    });

    const s = useTwQuantStore.getState();
    expect(s.selectedSizingIds).toHaveLength(4);

    const candidates: SizingCandidate[] = s.selectedSizingIds.map((id) => {
      const r = s.rankedUniverse.find((x) => x.stock.id === id)!;
      return {
        id: r.stock.id,
        symbol: r.stock.symbol,
        name: r.stock.name,
        sector: r.stock.sector,
        valuationProfile: r.stock.recommendedProfile,
        price: r.stock.price,
        annualizedVolPct: r.stock.annualizedVolPct,
        finalScore: r.rating.finalScore,
        grade: r.rating.finalGrade,
      };
    });

    const sizing = calculatePortfolioSizing(candidates, {
      ...s.sizingConfig,
      riskProfile: s.riskProfile,
    });
    expect(sizing.allocations).toHaveLength(4);
    for (const alloc of sizing.allocations) {
      expect(alloc.twLots * 1000 + alloc.twOddShares).toBe(alloc.suggestedShares);
      expect(alloc.finalWeightPct).toBeGreaterThan(0);
    }
    // 分桶模式下債券 ETF 不得獨佔超過 60% 資金而擠壓個股桶
    const bondAlloc = sizing.allocations.find((a) => a.candidate.symbol === '00679B')!;
    expect(bondAlloc.finalWeightPct).toBeLessThan(60);
  });

  it('Store 持倉護城河破滅與金融監理覆寫惡化時，自動連動 adviseHoldingExit 觸發 P0 緊急清倉並計算台股摩擦成本', () => {
    const s0 = useTwQuantStore.getState();
    const ranked2330 = s0.rankedBySymbolMap['2330'];
    const ranked2886 = s0.rankedBySymbolMap['2886'];

    const h2330: HoldingPosition = {
      id: 'hold-2330',
      symbol: '2330',
      name: ranked2330.stock.name,
      sector: ranked2330.stock.sector,
      valuationProfile: 'standard',
      shares: 1000,
      costPrice: 900,
      currentPrice: ranked2330.stock.price,
      highestPriceSinceEntry: Math.max(900, ranked2330.stock.price),
      atr20: ranked2330.stock.atr20,
      ma60: ranked2330.stock.ma50,
      ma120: ranked2330.stock.ma120,
      ma200: ranked2330.stock.ma200,
      daysBelow200Ma: 0,
      moatPermanentlyBroken: false,
      stopDrawdownThresholdPct: 15,
      currentRating: ranked2330.rating,
      currentBreakdown: ranked2330.breakdown,
    };

    const h2886: HoldingPosition = {
      id: 'hold-2886',
      symbol: '2886',
      name: ranked2886.stock.name,
      sector: ranked2886.stock.sector,
      valuationProfile: 'financial_bank',
      shares: 10000,
      costPrice: 38,
      currentPrice: ranked2886.stock.price,
      highestPriceSinceEntry: Math.max(38, ranked2886.stock.price),
      atr20: ranked2886.stock.atr20,
      ma60: ranked2886.stock.ma50,
      ma120: ranked2886.stock.ma120,
      ma200: ranked2886.stock.ma200,
      daysBelow200Ma: 0,
      moatPermanentlyBroken: false,
      stopDrawdownThresholdPct: 15,
      currentRating: ranked2886.rating,
      currentBreakdown: ranked2886.breakdown,
      financialMetrics: ranked2886.stock.financialMetrics,
    };

    s0.addHolding(h2330);
    s0.addHolding(h2886);

    // 1. 使用者將 2330 標記護城河永久證偽 -> P0 100% 清倉
    useTwQuantStore.getState().updateHolding('hold-2330', { moatPermanentlyBroken: true });
    const updated2330 = useTwQuantStore.getState().holdings.find((h) => h.id === 'hold-2330')!;
    const exit2330 = adviseHoldingExit({
      holding: updated2330,
      totalActivePortfolioValue: 1_500_000,
      frictionConfig: useTwQuantStore.getState().frictionConfig,
      riskProfile: 'BALANCED',
    });
    expect(exit2330.primaryPriority).toBe('P0');
    expect(exit2330.recommendedSellPct).toBe(100);
    expect(exit2330.recommendedSellShares).toBe(1000);
    expect(exit2330.estimatedFrictionCost).toBeGreaterThan(0);

    // 2. 透過 saveLocalRegulatoryOverride 注入 2886 D-SIB CET1 跌破 9.5% 紅線 -> 持倉自動降為 F 級並觸發 P0 清倉
    useTwQuantStore.getState().saveLocalRegulatoryOverride('2886', {
      isDsib: true,
      bankCet1Pct: 6.2,
    });
    const updated2886 = useTwQuantStore.getState().holdings.find((h) => h.id === 'hold-2886')!;
    expect(updated2886.currentRating.finalGrade).toBe('F');
    const exit2886 = adviseHoldingExit({
      holding: updated2886,
      totalActivePortfolioValue: 1_500_000,
      frictionConfig: useTwQuantStore.getState().frictionConfig,
      riskProfile: 'BALANCED',
    });
    expect(exit2886.primaryPriority).toBe('P0');
    expect(exit2886.recommendedSellPct).toBe(100);
  });

  it('獨立商銀（fhcCarPct=null、DLR=null 但具備 bankBisPct 與 bankCet1Pct）可達 100% 監理完整度，不誤鎖 B 級', () => {
    const finTemplate = MOCK_TW_STOCKS.find((s) => s.symbol === '2886')!;
    const standaloneBankMetrics = {
      ...finTemplate.financialMetrics!,
      isDsib: false,
      fhcCarPct: null,
      doubleLeverageRatioPct: null,
      bankBisPct: 14.62,
      bankCet1Pct: 11.18,
      nplRatioPct: 0.16,
      nplCoverageRatioPct: 795.0,
      ociRestrictsDividend: false,
      consecutiveCashDivYears: 7,
      usesCapitalReserveForDividend: false,
    };

    const res = evaluateFinancialRating({
      profile: 'financial_bank',
      regime: 'NORMAL',
      commonStageZeroInput: { ...finTemplate.stageZeroInput, hasAuditOrGovernanceRedFlag: false },
      metrics: standaloneBankMetrics,
      price: finTemplate.price,
      ma200: finTemplate.ma200,
    });

    expect(res.dataCompletenessPct).toBe(100);
    expect(res.lowCompletenessCapped).toBe(false);
    expect(res.breakdown.fq1CapitalBuffer).toBe(12);
    expect(res.stageZero.pendingManualChecks).toHaveLength(0);
  });
});
