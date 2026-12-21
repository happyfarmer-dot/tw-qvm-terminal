import { z } from 'zod';
import type {
  CyclicalMetrics,
  DataQuality,
  FinancialSectorMetrics,
  HoldingPosition,
  ManualScorecardInput,
  MarketRegime,
  RiskProfile,
  SizingConfig,
  StageZeroInput,
  TwFrictionConfig,
  ValuationProfile,
} from '../engine/types';
import type { RegulatoryOverridePayload } from './staticDataService';

export const STORAGE_KEY = 'tw_qvm_quant_terminal_v2';
export const MAX_BACKUP_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export interface PersistedTwState {
  version: number;
  regime: MarketRegime;
  riskProfile?: RiskProfile;
  holdings: HoldingPosition[];
  regulatoryOverrides: Record<string, RegulatoryOverridePayload>;
  selectedSizingIds: string[];
  sizingConfig: SizingConfig;
  frictionConfig: TwFrictionConfig;
  manualSymbol: string;
  manualName: string;
  manualSector: string;
  manualPrice: number;
  manualMa120: number;
  manualMa200: number;
  manualRev3mYoY: number;
  manualRev12mYoY: number;
  manualTrailingPe: number | null;
  manualForwardEps: number | null;
  manualProfile: ValuationProfile;
  recommendedProfile: ValuationProfile;
  manualScorecard: ManualScorecardInput;
  manualStageZero: StageZeroInput;
  manualCyclicalMetrics: CyclicalMetrics;
  manualFinancialMetrics: FinancialSectorMetrics;
  customKePct: number;
  customPayoutPct: number | null;
  manualDataQuality?: DataQuality;
}

const ValuationProfileSchema = z.enum([
  'standard',
  'cyclical_heavy_asset',
  'cyclical_inventory_order',
  'financial_bank',
  'financial_life_fhc',
  'etf_market_factor',
  'etf_high_dividend',
  'etf_bond',
]);

const FiniteNumber = z.number().finite();
const NullableFiniteNumber = FiniteNumber.nullable();

const RegulatoryOverrideSchema = z.object({
  asOfQuarter: z.string().max(32).nullable().optional(),
  isDsib: z.boolean().nullable().optional(),
  fhcCarPct: NullableFiniteNumber.optional(),
  bankBisPct: NullableFiniteNumber.optional(),
  bankCet1Pct: NullableFiniteNumber.optional(),
  doubleLeverageRatioPct: NullableFiniteNumber.optional(),
  nplRatioPct: NullableFiniteNumber.optional(),
  nplConsecutiveRiseQuarters: NullableFiniteNumber.optional(),
  nplCoverageRatioPct: NullableFiniteNumber.optional(),
  lifeSolvencyRatioPct: NullableFiniteNumber.optional(),
  lifeSolvencyRegime: z.enum(['RBC', 'TW-ICS']).nullable().optional(),
  ociRestrictsDividend: z.boolean().nullable().optional(),
  recentDilutiveOfferingPct: NullableFiniteNumber.optional(),
});

const SizingConfigSchema = z.object({
  totalActiveCapital: FiniteNumber.nonnegative().max(1e12),
  portfolioMode: z.enum(['SATELLITE', 'FULL']),
  sizingMode: z.enum(['BUCKETED', 'UNIFIED']).optional(),
  redistributeSectorExcess: z.boolean().optional(),
  minWeightPct: FiniteNumber.min(0).max(100),
  maxWeightPct: FiniteNumber.min(0).max(100),
  sectorCapPct: FiniteNumber.min(0).max(100),
  applySectorScaling: z.boolean(),
});

const FrictionConfigSchema = z.object({
  feeDiscount: FiniteNumber.min(0.05).max(1.5),
  applyMinFee20: z.boolean(),
  slippageRoundTripPct: FiniteNumber.min(0).max(10),
});

const HoldingPositionSchema = z
  .object({
    id: z.string().min(1).max(80),
    symbol: z.string().min(1).max(16),
    name: z.string().max(80),
    sector: z.string().max(60),
    valuationProfile: ValuationProfileSchema,
    shares: FiniteNumber.positive().max(1e9),
    costPrice: FiniteNumber.positive().max(1e7),
    currentPrice: FiniteNumber.positive().max(1e7),
    highestPriceSinceEntry: FiniteNumber.nonnegative().max(1e7),
    atr20: FiniteNumber.nonnegative().max(1e6),
    ma60: FiniteNumber.nonnegative().max(1e7),
    ma120: FiniteNumber.nonnegative().max(1e7),
    ma200: FiniteNumber.nonnegative().max(1e7),
    daysBelow200Ma: FiniteNumber.min(0).max(10000),
    moatPermanentlyBroken: z.boolean(),
    stopDrawdownThresholdPct: FiniteNumber.min(1).max(90),
    currentRating: z.any(),
    currentBreakdown: z.object({
      sQ: FiniteNumber.min(0).max(100),
      sV: FiniteNumber.min(0).max(100),
      sM: FiniteNumber.min(0).max(100),
      piotroskiRaw: FiniteNumber.min(0).max(9).optional(),
    }),
    cyclicalMetrics: z.any().optional(),
    cyclicalRating: z.any().optional(),
    financialMetrics: z.any().optional(),
    financialRating: z.any().optional(),
  });

/**
 * 嚴格白名單 Schema：僅允許明確列出的個人資料欄位通過，自動剝除任何額外鍵值（防止覆寫 Zustand actions 或原型鏈）。
 */
export const PersistedTwStatePartialSchema = z
  .object({
    version: z.number().int().min(1).max(10).optional(),
    regime: z.enum(['NORMAL', 'DEFENSIVE']).optional(),
    riskProfile: z.enum(['CONSERVATIVE', 'BALANCED', 'GROWTH']).optional(),
    holdings: z.array(HoldingPositionSchema).max(200).optional(),
    regulatoryOverrides: z
      .record(z.string().regex(/^[A-Z0-9]{4,8}$/), RegulatoryOverrideSchema)
      .refine((rec) => Object.keys(rec).length <= 200, '監理覆寫不可超過 200 檔')
      .optional(),
    selectedSizingIds: z.array(z.string().min(1).max(64)).max(200).optional(),
    sizingConfig: SizingConfigSchema.optional(),
    frictionConfig: FrictionConfigSchema.optional(),
    manualSymbol: z.string().max(16).optional(),
    manualName: z.string().max(80).optional(),
    manualSector: z.string().max(60).optional(),
    manualPrice: FiniteNumber.min(0).max(1e7).optional(),
    manualMa120: FiniteNumber.min(0).max(1e7).optional(),
    manualMa200: FiniteNumber.min(0).max(1e7).optional(),
    manualRev3mYoY: FiniteNumber.min(-1000).max(100000).optional(),
    manualRev12mYoY: FiniteNumber.min(-1000).max(100000).optional(),
    manualTrailingPe: NullableFiniteNumber.optional(),
    manualForwardEps: NullableFiniteNumber.optional(),
    manualProfile: ValuationProfileSchema.optional(),
    recommendedProfile: ValuationProfileSchema.optional(),
    manualScorecard: z.record(z.string(), z.unknown()).optional(),
    manualStageZero: z.record(z.string(), z.unknown()).optional(),
    manualCyclicalMetrics: z.record(z.string(), z.unknown()).optional(),
    manualFinancialMetrics: z.record(z.string(), z.unknown()).optional(),
    customKePct: FiniteNumber.min(1).max(30).optional(),
    customPayoutPct: NullableFiniteNumber.optional(),
    manualDataQuality: z.record(z.string(), z.unknown()).optional(),
  })
  .strip();

export const ALLOWED_PERSISTED_KEYS: readonly (keyof PersistedTwState)[] = [
  'version',
  'regime',
  'riskProfile',
  'holdings',
  'regulatoryOverrides',
  'selectedSizingIds',
  'sizingConfig',
  'frictionConfig',
  'manualSymbol',
  'manualName',
  'manualSector',
  'manualPrice',
  'manualMa120',
  'manualMa200',
  'manualRev3mYoY',
  'manualRev12mYoY',
  'manualTrailingPe',
  'manualForwardEps',
  'manualProfile',
  'recommendedProfile',
  'manualScorecard',
  'manualStageZero',
  'manualCyclicalMetrics',
  'manualFinancialMetrics',
  'customKePct',
  'customPayoutPct',
  'manualDataQuality',
] as const;

export function sanitizePersistedSnapshot(raw: unknown): Partial<PersistedTwState> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const parsed = PersistedTwStatePartialSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data as Partial<PersistedTwState>;
}

export function loadPersistedTwState(): Partial<PersistedTwState> | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw || raw.length > MAX_BACKUP_FILE_BYTES) return null;
    const parsed = JSON.parse(raw);
    return sanitizePersistedSnapshot(parsed);
  } catch {
    return null;
  }
}

export function savePersistedTwState(state: PersistedTwState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function exportTwBackupJson(state: PersistedTwState): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      app: 'TW-QVM Quant Terminal (Serverless)',
      ...state,
    },
    null,
    2
  );
}

export function parseTwBackupJson(jsonText: string): Partial<PersistedTwState> | null {
  try {
    if (!jsonText || jsonText.length > MAX_BACKUP_FILE_BYTES) return null;
    const parsed = JSON.parse(jsonText);
    return sanitizePersistedSnapshot(parsed);
  } catch {
    return null;
  }
}
