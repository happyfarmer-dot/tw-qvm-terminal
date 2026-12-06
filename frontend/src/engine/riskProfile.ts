import type { MarketRegime, RiskProfile } from './types';

export interface StockFourFactorWeights {
  wQ: number; // 護城河品質 Quality
  wV: number; // 估值安全邊際 Value
  wC: number; // 長期複利與填息低波 Compounding & Cashflow
  wM: number; // 基本面與趨勢動能 Momentum
}

export interface EtfThreePillarWeights {
  wStructure: number; // E1 結構與成本效率 (費用率/規模/流動性/折溢價)
  wCompounding: number; // E2 含息複利與風險調整報酬 (CAGR/Sortino/Calmar/MaxDD)
  wCashflowVal: number; // E3 現金流、填息力與買點位階 (填息率/殖利率利差/200MA左傾)
}

export interface TargetAssetAllocation {
  bondEtfPct: number;
  marketFactorEtfPct: number;
  highDivEtfPct: number;
  individualStockPct: number;
  singleStockMaxPct: number;
  sectorCapPct: number;
}

export interface RiskProfilePolicy {
  profile: RiskProfile;
  label: string;
  shortLabel: string;
  subtitle: string;
  stockWeightsNormal: StockFourFactorWeights;
  stockWeightsDefensive: StockFourFactorWeights;
  etfWeights: Record<'etf_market_factor' | 'etf_high_dividend' | 'etf_bond', EtfThreePillarWeights>;
  targetAllocation: TargetAssetAllocation;
  etfTechnicalStopEnabled: boolean;
  stockTechnicalStopEnabled: boolean;
  p2EliminationScore: number;
  p2QualityFloorPct: number;
  p4SwapSpreadThreshold: number;
  firstTrancheNormalPct: number;
  firstTrancheDefensivePct: number;
  exitPhilosophyNote: string;
}

export const RISK_PROFILE_POLICIES: Record<RiskProfile, RiskProfilePolicy> = {
  CONSERVATIVE: {
    profile: 'CONSERVATIVE',
    label: '保守收息（極低換手・股債防禦）',
    shortLabel: '保守收息',
    subtitle: '以債券與高填息低波核心為盾，個股僅在財報地雷或護城河破壞時出場，大跌優先啟動左側分批撿便宜與股債再平衡。',
    stockWeightsNormal: { wQ: 40, wV: 30, wC: 25, wM: 5 },
    stockWeightsDefensive: { wQ: 44, wV: 30, wC: 24, wM: 2 },
    etfWeights: {
      etf_market_factor: { wStructure: 30, wCompounding: 40, wCashflowVal: 30 },
      etf_high_dividend: { wStructure: 25, wCompounding: 30, wCashflowVal: 45 },
      etf_bond: { wStructure: 30, wCompounding: 25, wCashflowVal: 45 },
    },
    targetAllocation: {
      bondEtfPct: 40,
      marketFactorEtfPct: 20,
      highDivEtfPct: 20,
      individualStockPct: 20,
      singleStockMaxPct: 8,
      sectorCapPct: 22,
    },
    etfTechnicalStopEnabled: false,
    stockTechnicalStopEnabled: false,
    p2EliminationScore: 55,
    p2QualityFloorPct: 35,
    p4SwapSpreadThreshold: 25,
    firstTrancheNormalPct: 0.35,
    firstTrancheDefensivePct: 0.25,
    exitPhilosophyNote:
      '保守收息模式：ETF 絕不設短線技術停損，僅依股債再平衡調整；個股僅於觸發 P0 地雷、P1-F/P1-C 結構危機或評分低於 55 分時淘汰。',
  },
  BALANCED: {
    profile: 'BALANCED',
    label: '穩健複利（核心推薦・1–3 年長抱）',
    shortLabel: '穩健複利',
    subtitle: '結合品質護城河、安全邊際與真實填息力；ETF 採純長期定投與估值加碼不停損，個股採基本面為主、長線雙重確認防禦。',
    stockWeightsNormal: { wQ: 38, wV: 30, wC: 22, wM: 10 },
    stockWeightsDefensive: { wQ: 42, wV: 32, wC: 21, wM: 5 },
    etfWeights: {
      etf_market_factor: { wStructure: 25, wCompounding: 48, wCashflowVal: 27 },
      etf_high_dividend: { wStructure: 22, wCompounding: 36, wCashflowVal: 42 },
      etf_bond: { wStructure: 25, wCompounding: 30, wCashflowVal: 45 },
    },
    targetAllocation: {
      bondEtfPct: 20,
      marketFactorEtfPct: 30,
      highDivEtfPct: 15,
      individualStockPct: 35,
      singleStockMaxPct: 12,
      sectorCapPct: 28,
    },
    etfTechnicalStopEnabled: false,
    stockTechnicalStopEnabled: true,
    p2EliminationScore: 60,
    p2QualityFloorPct: 38,
    p4SwapSpreadThreshold: 22,
    firstTrancheNormalPct: 0.45,
    firstTrancheDefensivePct: 0.3,
    exitPhilosophyNote:
      '穩健複利模式（雙軌風控）：ETF 不設技術停損、重挫反而啟動左側加碼；個股保留 P0/P1 基本面＋深度破線防線，並放寬緩衝區至 60 分以極大化長期複利。',
  },
  GROWTH: {
    profile: 'GROWTH',
    label: '積極成長（複利＋動能超額報酬）',
    shortLabel: '積極成長',
    subtitle: '提高高品質成長股與市值型 ETF 比重，納入中長線動能與法人籌碼加權，並保留完整 200MA／ATR 本金回撤防線。',
    stockWeightsNormal: { wQ: 35, wV: 25, wC: 15, wM: 25 },
    stockWeightsDefensive: { wQ: 42, wV: 30, wC: 18, wM: 10 },
    etfWeights: {
      etf_market_factor: { wStructure: 20, wCompounding: 55, wCashflowVal: 25 },
      etf_high_dividend: { wStructure: 20, wCompounding: 45, wCashflowVal: 35 },
      etf_bond: { wStructure: 25, wCompounding: 30, wCashflowVal: 45 },
    },
    targetAllocation: {
      bondEtfPct: 10,
      marketFactorEtfPct: 25,
      highDivEtfPct: 10,
      individualStockPct: 55,
      singleStockMaxPct: 15,
      sectorCapPct: 30,
    },
    etfTechnicalStopEnabled: false,
    stockTechnicalStopEnabled: true,
    p2EliminationScore: 65,
    p2QualityFloorPct: 40,
    p4SwapSpreadThreshold: 20,
    firstTrancheNormalPct: 0.5,
    firstTrancheDefensivePct: 0.3,
    exitPhilosophyNote:
      '積極成長模式：保留完整 P0–P4 結構防禦與 200MA 停損紀律，積極追求超額報酬同時控管單股極端回撤。',
  },
};

export function getRiskProfilePolicy(profile: RiskProfile = 'BALANCED'): RiskProfilePolicy {
  return RISK_PROFILE_POLICIES[profile] ?? RISK_PROFILE_POLICIES.BALANCED;
}

export function getStockWeightsForRiskAndRegime(
  riskProfile: RiskProfile,
  regime: MarketRegime
): StockFourFactorWeights {
  const policy = getRiskProfilePolicy(riskProfile);
  return regime === 'DEFENSIVE' ? policy.stockWeightsDefensive : policy.stockWeightsNormal;
}
