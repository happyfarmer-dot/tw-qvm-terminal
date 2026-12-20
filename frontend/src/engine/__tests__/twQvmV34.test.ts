import { describe, expect, it } from 'vitest';
import {
  computeAsymmetricTrustFlowAdj,
  computeHybridValuationPct,
  rankBatchWithZScore,
} from '../scoringBatchZ';
import { resolveSuperSector } from '../superSector';
import type { TwStockCandidate } from '../types';
import { MOCK_TW_STOCKS } from './fixtures/testTwStocks';

describe('Stage 3 (v3.4)：超級產業三層常模、混合估值與非對稱投信反擁擠測試', () => {
  it('resolveSuperSector 將小型傳產／內需產業正確歸類至對應超級產業', () => {
    expect(resolveSuperSector('食品工業')).toBe('CONSUMER_HEALTH');
    expect(resolveSuperSector('觀光餐旅')).toBe('CONSUMER_HEALTH');
    expect(resolveSuperSector('生技醫療業')).toBe('CONSUMER_HEALTH');
    expect(resolveSuperSector('水泥工業')).toBe('MATERIALS');
    expect(resolveSuperSector('半導體業')).toBe('SEMI');
    expect(resolveSuperSector('未知新興類別')).toBe('OTHER');
  });

  it('單一產業不足 8 檔但超級產業 >= 8 檔時，自動退回超級產業常模（不誤與半導體混比）', () => {
    const baseTemplate = MOCK_TW_STOCKS.find((s) => s.recommendedProfile === 'standard')!;

    // 建構 9 檔民生消費醫療股（3 食品 + 3 觀光餐旅 + 3 生技醫療，各自 < 8 檔，但 CONSUMER_HEALTH 合計 9 檔 >= 8）
    // 民生股常態 ROIC 介於 8% ~ 16%
    const consumerSectors = [
      '食品工業',
      '食品工業',
      '食品工業',
      '觀光餐旅',
      '觀光餐旅',
      '觀光餐旅',
      '生技醫療業',
      '生技醫療業',
      '生技醫療業',
    ];
    const consumerPool: TwStockCandidate[] = consumerSectors.map((sec, i) => ({
      ...baseTemplate,
      id: `cons-${i}`,
      symbol: `120${i}`,
      name: `民生樣本${i}`,
      sector: sec,
      roicPct: 8 + i, // 最後一檔 (cons-8) ROIC = 16%，在民生池高居第 1 名
      gpaPct: 22 + i,
    }));

    // 另加入 12 檔極高 ROIC 半導體股（ROIC 35% ~ 46%）
    const semiPool: TwStockCandidate[] = Array.from({ length: 12 }, (_, i) => ({
      ...baseTemplate,
      id: `semi-${i}`,
      symbol: `230${i}`,
      name: `半導體樣本${i}`,
      sector: '半導體業',
      roicPct: 35 + i,
      gpaPct: 48 + i,
    }));

    const ranked = rankBatchWithZScore([...consumerPool, ...semiPool], 'NORMAL', 'BALANCED');
    const topConsumer = ranked.find((r) => r.stock.id === 'cons-8')!;
    const semiSample = ranked.find((r) => r.stock.id === 'semi-0')!;

    expect(topConsumer.peerPoolTier).toBe('super_sector');
    expect(topConsumer.superSector).toBe('CONSUMER_HEALTH');
    expect(topConsumer.fallbackToMarketPool).toBe(false);
    expect(topConsumer.sectorSampleCount).toBe(9);
    // 在民生消費超級產業內 ROIC=16% 為最高，其 ROIC 分位得分應顯著大於 75（若退回全市場與半導體混比會被壓到 < 40）
    expect(topConsumer.subScoresPct.roic).toBeGreaterThan(75);

    expect(semiSample.peerPoolTier).toBe('sector');
    expect(semiSample.fallbackToMarketPool).toBe(false);
  });

  it('computeHybridValuationPct 結合 75% 橫截面估值與 25% 自身 5Y P/B 河流便宜度', () => {
    // 同業橫截面 60 分，且處於自身 5 年 P/B 10% 極低檔（自身便宜度 90）=> 60*0.75 + 90*0.25 = 67.5
    expect(computeHybridValuationPct(60, 10)).toBe(67.5);
    // 同業橫截面 60 分，但處於自身 5 年 P/B 96% 歷史極高檔（自身便宜度 4）=> 60*0.75 + 4*0.25 = 46
    expect(computeHybridValuationPct(60, 96)).toBe(46);
    // 缺自身歷史分位時 100% 採用橫截面分數
    expect(computeHybridValuationPct(60, null)).toBe(60);
  });

  it('computeAsymmetricTrustFlowAdj 獎勵溫和法人買超確認，並對高乖離過度擁擠標的施以反擁擠扣分', () => {
    const base = MOCK_TW_STOCKS.find((s) => s.recommendedProfile === 'standard')!;

    const healthyConfirm: TwStockCandidate = {
      ...base,
      price: 108,
      ma200: 100, // bias200 = +8% (<= 25%)
      institutionalFlow: {
        asOfDate: '2026-12-19',
        foreignNet60dLots: 1200,
        trustNet60dLots: 800,
        dealerNet60dLots: 50,
        totalInstNet60dLots: 2050,
        trustConsecutiveBuyDays: 6,
        trustFlowToTurnover20d: 3.2, // +0.5% ~ +6.0% 黃金確認區間
        instFlowTrend: 'ACCUMULATING',
        marginChange20dPct: -2,
        marginWarningFlag: false,
        summaryNote: 'healthy',
      },
    };

    const crowdedChase: TwStockCandidate = {
      ...healthyConfirm,
      price: 138,
      ma200: 100, // bias200 = +38% (> 25%)
      institutionalFlow: {
        ...healthyConfirm.institutionalFlow!,
        trustFlowToTurnover20d: 14.5, // > 10% 投信極度擁擠
        instFlowTrend: 'ACCUMULATING',
      },
    };

    expect(computeAsymmetricTrustFlowAdj(healthyConfirm)).toBe(2.5);
    expect(computeAsymmetricTrustFlowAdj(crowdedChase)).toBe(-2.5);
  });
});
