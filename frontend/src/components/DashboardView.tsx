import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  TrendingUp,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { getRiskProfilePolicy } from '../engine/riskProfile';
import { adviseHoldingExit, getNextTwPitReviewDate } from '../engine/tradeAdvisor';
import type { RankingTrack } from '../engine/types';
import { useTwQuantStore } from '../store/useTwQuantStore';
import { formatTwd, GradeBadge } from './GradeBadge';

type TrackSortKey =
  | 'score_desc'
  | 'score_asc'
  | 'price_asc'
  | 'price_desc'
  | 'yield_desc'
  | 'q_desc'
  | 'v_desc'
  | 'c_desc'
  | 'm_desc'
  | 'e1_desc'
  | 'e2_desc'
  | 'e3_desc';

const STOCK_SORT_OPTIONS: { value: TrackSortKey; label: string }[] = [
  { value: 'score_desc', label: '綜合排名（評級優先）' },
  { value: 'score_asc', label: '總分：低 → 高' },
  { value: 'price_asc', label: '股價：低 → 高' },
  { value: 'price_desc', label: '股價：高 → 低' },
  { value: 'q_desc', label: 'Q 品質：高 → 低' },
  { value: 'v_desc', label: 'V 估值：高 → 低' },
  { value: 'c_desc', label: 'C 複利：高 → 低' },
  { value: 'm_desc', label: 'M 動能：高 → 低' },
  { value: 'yield_desc', label: '殖利率：高 → 低' },
];

const ETF_SORT_OPTIONS: { value: TrackSortKey; label: string }[] = [
  { value: 'score_desc', label: '綜合排名（評級優先）' },
  { value: 'score_asc', label: '總分：低 → 高' },
  { value: 'price_asc', label: '市價：低 → 高' },
  { value: 'price_desc', label: '市價：高 → 低' },
  { value: 'e1_desc', label: 'E1 結構成本：高 → 低' },
  { value: 'e2_desc', label: 'E2 含息複利：高 → 低' },
  { value: 'e3_desc', label: 'E3 現金流／位階：高 → 低' },
  { value: 'yield_desc', label: '殖利率：高 → 低' },
];

const isEtfTrack = (track: RankingTrack): boolean =>
  track === 'etf_market_factor' || track === 'etf_high_dividend' || track === 'etf_bond';

const TRACK_TABS: { id: RankingTrack; label: string }[] = [
  { id: 'standard', label: '標準品質股' },
  { id: 'etf_market_factor', label: '市值／因子 ETF' },
  { id: 'etf_high_dividend', label: '高股息 ETF' },
  { id: 'etf_bond', label: '債券 ETF' },
  { id: 'cyclical', label: '景氣循環股' },
  { id: 'financial', label: '金融與金控' },
];

export const DashboardView: React.FC = () => {
  const {
    regime,
    riskProfile,
    backtestSummary,
    universeLength,
    ranked,
    holdings,
    frictionConfig,
    setActiveTab,
    loadCandidateIntoScorecard,
  } = useTwQuantStore(
    useShallow((s) => ({
      regime: s.regime,
      riskProfile: s.riskProfile,
      backtestSummary: s.backtestSummary,
      universeLength: s.universe.length,
      ranked: s.rankedUniverse,
      holdings: s.holdings,
      frictionConfig: s.frictionConfig,
      setActiveTab: s.setActiveTab,
      loadCandidateIntoScorecard: s.loadCandidateIntoScorecard,
    }))
  );

  const riskPolicy = getRiskProfilePolicy(riskProfile);
  const [activeTrack, setActiveTrack] = useState<RankingTrack>('standard');
  const [sortBy, setSortBy] = useState<TrackSortKey>('score_desc');
  const [displayLimit, setDisplayLimit] = useState<number>(12);
  const [hideFGrade, setHideFGrade] = useState<boolean>(false);
  const [backtestExpanded, setBacktestExpanded] = useState(false);
  const [expandedStrategyKey, setExpandedStrategyKey] = useState<string | null>(null);

  const STRATEGY_DETAILS: Record<
    string,
    { summary: string; factors: string; riskControl: string; bestFor: string }
  > = {
    BENCHMARK_0050: {
      summary: '台灣 50 市值加權含息還原報酬基準，代表買進並長期持有台股前 50 大權值股之被動績效。',
      factors: '依自由流通市值加權（台積電權重最高），100% 還原現金股利再投入，零主動選股。',
      riskControl: '無主動擇時或停損機制，完整承受大盤多空循環與半導體單一權值波動。',
      bestFor: '作為所有主動選股策略的終極檢驗門檻；亦適合直接當作核心衛星組合的 50% 壓艙石。',
    },
    BENCHMARK_EW: {
      summary: '台股流動性池等權重基準，每月將所有符合流動性門檻的普通股平均分配資金。',
      factors: '全池等權重配置（中小型股權重遠高於 0050），反映台股整體廣度而非單一權值股。',
      riskControl: '每月自然再平衡（賣漲買跌），無個股防雷或大盤風控減碼。',
      bestFor: '用來檢驗主動選股模型在「同一個中大型流動性池」中是否真的具備選股 Alpha。',
    },
    LEGACY_V1_MOM_STOP: {
      summary: '舊版 v1 動能停損對照組，用來驗證「高換手追強勢股＋嚴格跌破 200MA 停損」在台股的真實摩擦損耗。',
      factors: '偏重高股價動能與短期強勢股，較少考慮估值安全邊際與填息能力。',
      riskControl: '收盤跌破 200MA 年線即機械式停損，容易在盤整震盪市被反覆洗盤。',
      bestFor: '作為反面教材對照組，實證說明為何 v2/v3 改採低換手與緩衝區（Buffer Rule）設計。',
    },
    V2_CONSERVATIVE: {
      summary: 'v2.2 保守收息策略，以長期領息、低波動與避免高檔追高為核心設計。',
      factors: '高權重配置於有效填息殖利率（近 12 月殖利率 × 5Y 填息率）、低波動率與基本面品質。',
      riskControl: '嚴格限制追高（防高乖離）並採用寬鬆緩衝區長抱，顯著降低年換手率與空頭最大回撤。',
      bestFor: '重視現金流穩定、希望在空頭年（如 2022 升息年）大幅抗跌的穩健／保守型投資人。',
    },
    V2_BALANCED: {
      summary: 'v2.2 穩健複利策略，均衡結合邊際獲利品質改善、真實估值倍數與低換手紀律。',
      factors: '邊際品質（ROIC／毛利率變化）、EBITDA/EV 企業價值倍數、FCF 現金流與月營收趨勢。',
      riskControl: '季頻再平衡搭配 Buffer Rule（買入前 20 名、跌出前 45 名才賣出），兼顧報酬與手續費效率。',
      bestFor: '追求中長期複利成長、希望 Sharpe 與波動率取得平衡的一般投資人。',
    },
    V2_GROWTH: {
      summary: 'v2.2 積極成長策略，放寬主升段乖離限制以捕捉台股業績爆發期。',
      factors: '提高邊際品質改善與月營收加速成長權重，搭配相對大盤強度（RS）。',
      riskControl: '承受較高波動以換取多頭段彈性，透過反波動加權避免單一飆股過度集中。',
      bestFor: '風險承受度較高、願意承擔 20%+ 波動以換取成長股爆發力的積極型投資人。',
    },
    V3_DEFENSIVE: {
      summary: 'v3.1 防禦引擎 A，專注於高品質、合理估值、低波動與真填息的防禦型普通股。',
      factors: '品質（ROIC/GPA/OCF）＋估值（EBITDA/EV、FCF/MCap）＋低波動與有效填息殖利率。',
      riskControl: '單一產業上限 35%、反波動加權（Inverse Vol）、大盤轉空自動啟動平滑連續風險預算（70%–100%）。',
      bestFor: '作為核心衛星組合中的 30% 防禦衛星，在市場回檔時提供下檔保護與高 Sharpe。',
    },
    V3_ALPHA_GROWTH: {
      summary: 'v3.1 進攻引擎 B，聚焦於營收加速、相對強勢與法人籌碼的純進攻選股。',
      factors: '月營收加速、6 個月相對 0050 強度（RS6M）、12-1M 價格動能與投信籌碼買超。',
      riskControl: '單一產業上限 35%、反波動加權，但因納入 12-1M 動能與高頻籌碼，換手率與空頭回撤偏高。',
      bestFor: '作為 v3.2b／v3.4 精修前的基準對照，驗證剔除負 IC 因子後的改善幅度。',
    },
    V3_CORE_SATELLITE: {
      summary: 'v3.1 核心衛星組合（50% 0050 ＋ 30% 防禦引擎 A ＋ 20% v3.1 進攻引擎 B）。',
      factors: '結合市值核心（不落後權值多頭）＋防禦品質（降波動）＋進攻成長（抓中大型股 Alpha）。',
      riskControl: '整包部位套用平滑連續風險預算，在多頭段緊跟大盤、空頭段明顯縮減回撤。',
      bestFor: '偏好「一半跟大盤、一半主動選股」的實務資產配置架構。',
    },
    V3_2B_ALPHA_REFINED: {
      summary: 'v3.2b 精修進攻引擎，永久剔除 10 年負 IC 的 12-1M 動能，並加入填息估值煞車。',
      factors: '3M 平滑月營收創高率 32% ＋ 營收加速 25% ＋ RS6M 18% ＋ 有效填息殖利率 15% ＋ 盈餘動能 10%。',
      riskControl: '每 4 個月再平衡、買入前 20 名／跌出前 45 名才賣出（Buffer Rule）、反波動加權、單一產業上限 35%。',
      bestFor: '想以低換手方式操作主動進攻股、同時在空頭年保有估值煞車保護的投資人。',
    },
    V3_2B_CORE_SATELLITE: {
      summary: 'v3.2b 核心衛星（50% 0050 ＋ 30% 防禦引擎 A ＋ 20% v3.2b 精修進攻）。',
      factors: '以 0050 鎖住台股大盤 Beta，搭配防禦引擎 A 與精修後的 v3.2b 進攻引擎。',
      riskControl: '整包套用 70%–100% 連續風險預算（含 12% 死區降換手），大幅降低 2022 等空頭年 MaxDD。',
      bestFor: '追求高 Sharpe、低心臟負擔且不願錯過台股權值股長期行情的穩健投資人。',
    },
    V3_4_ALPHA_LOWTURN: {
      summary: 'v3.4 低換手精修進攻（現行最新旗艦主動引擎），結合 EWMA 平滑與不交易帶大幅壓低摩擦成本。',
      factors: 'v3.3 主分＋超產業三層同業標準化＋5Y P/B 混合估值＋反擁擠投信籌碼（樣本內驗證新因子）。',
      riskControl: 'EWMA 分數平滑、±2.5% 不交易帶（No-Trade Band）、單一產業上限 35%、下行半波動＋市場寬度連續風控。',
      bestFor: '實盤資金操作首選主動引擎，有效壓低年換手率與證交稅／滑價損耗。',
    },
    V3_4_CORE_SATELLITE: {
      summary: 'v3.4 核心衛星（現行首推配置：50% 0050 ＋ 30% 防禦引擎 A ＋ 20% v3.4 低換手精修）。',
      factors: '50% 0050 市值核心確保不落後大盤結構，50% 主動雙引擎提供品質防禦與低換手超額報酬。',
      riskControl: '結合下行半波動率與市場寬度（Breadth）連續風險預算，自動壓低空頭年回撤與換手摩擦成本。',
      bestFor: '絕大多數台股長期複利投資人的預設核心架構，兼顧報酬、抗跌與極低交易成本。',
    },
  };

  const activeSortOptions = isEtfTrack(activeTrack) ? ETF_SORT_OPTIONS : STOCK_SORT_OPTIONS;
  const effectiveSortBy: TrackSortKey = activeSortOptions.some((o) => o.value === sortBy)
    ? sortBy
    : 'score_desc';

  const handleSelectTrack = (nextTrack: RankingTrack) => {
    setActiveTrack(nextTrack);
    setDisplayLimit(12);
    const nextOptions = isEtfTrack(nextTrack) ? ETF_SORT_OPTIONS : STOCK_SORT_OPTIONS;
    if (!nextOptions.some((o) => o.value === sortBy)) {
      setSortBy('score_desc');
    }
  };

  const trackCounts = useMemo(() => {
    const counts: Record<RankingTrack, number> = {
      standard: 0,
      cyclical: 0,
      financial: 0,
      etf_market_factor: 0,
      etf_high_dividend: 0,
      etf_bond: 0,
    };
    ranked.forEach((r) => {
      counts[r.track] = (counts[r.track] ?? 0) + 1;
    });
    return counts;
  }, [ranked]);

  const etfCount =
    trackCounts.etf_market_factor + trackCounts.etf_high_dividend + trackCounts.etf_bond;
  const stockCount = universeLength - etfCount;

  const sortedTrackItems = useMemo(() => {
    const items = ranked.filter(
      (r) => r.track === activeTrack && (!hideFGrade || r.rating.finalGrade !== 'F')
    );
    const getYield = (r: (typeof items)[number]) =>
      r.stock.etfMetrics?.trailingYieldPct ??
      r.stock.financialMetrics?.cashDividendYieldPct ??
      r.stock.dividendYieldPct ??
      -1;

    return [...items].sort((a, b) => {
      switch (effectiveSortBy) {
        case 'score_asc':
          return a.rating.finalScore - b.rating.finalScore;
        case 'price_asc':
          return a.stock.price - b.stock.price;
        case 'price_desc':
          return b.stock.price - a.stock.price;
        case 'yield_desc':
          return getYield(b) - getYield(a);
        case 'q_desc':
          return b.rating.qRatioPct - a.rating.qRatioPct;
        case 'v_desc':
          return b.rating.vRatioPct - a.rating.vRatioPct;
        case 'c_desc':
          return (b.compoundingScorePct ?? 0) - (a.compoundingScorePct ?? 0);
        case 'm_desc':
          return b.rating.mRatioPct - a.rating.mRatioPct;
        case 'e1_desc':
          return (
            (b.etfRating?.breakdown.structureScorePct ?? 0) -
            (a.etfRating?.breakdown.structureScorePct ?? 0)
          );
        case 'e2_desc':
          return (
            (b.etfRating?.breakdown.compoundingScorePct ?? 0) -
            (a.etfRating?.breakdown.compoundingScorePct ?? 0)
          );
        case 'e3_desc':
          return (
            (b.etfRating?.breakdown.cashflowValScorePct ?? 0) -
            (a.etfRating?.breakdown.cashflowValScorePct ?? 0)
          );
        case 'score_desc':
        default:
          // 嚴格尊重分軌排名（A → B → C → D → F 優先，同評級再依總分由高到低）
          return a.trackRank - b.trackRank;
      }
    });
  }, [ranked, activeTrack, effectiveSortBy, hideFGrade]);

  const trackCards = useMemo(
    () => (displayLimit === 0 ? sortedTrackItems : sortedTrackItems.slice(0, displayLimit)),
    [sortedTrackItems, displayLimit]
  );

  const aCandidates = useMemo(
    () => ranked.filter((r) => r.rating.finalGrade === 'A'),
    [ranked]
  );

  const totalHoldingVal = useMemo(
    () => holdings.reduce((acc, h) => acc + h.currentPrice * h.shares, 0),
    [holdings]
  );

  const alertHoldingCount = useMemo(() => {
    if (holdings.length === 0) return 0;
    const lowest = holdings.reduce((m, h) => Math.min(m, h.currentRating.finalScore), 100);
    const bestA = aCandidates.find((a) => !holdings.some((h) => h.symbol === a.stock.symbol));
    return holdings
      .map((h) =>
        adviseHoldingExit({
          holding: h,
          totalActivePortfolioValue: totalHoldingVal,
          isFullInvested: true,
          isLowestScoringHolding: h.currentRating.finalScore === lowest,
          bestNewACandidate: bestA
            ? { symbol: bestA.stock.symbol, name: bestA.stock.name, finalScore: bestA.rating.finalScore }
            : null,
          frictionConfig,
          riskProfile,
        })
      )
      .filter((d) => d.primaryPriority !== 'HOLD').length;
  }, [holdings, totalHoldingVal, aCandidates, frictionConfig, riskProfile]);

  const pit = getNextTwPitReviewDate();

  const tenYear = backtestSummary?.tenYearBacktest;
  const summaryPool = tenYear?.strategies?.length ? tenYear.strategies : (backtestSummary?.strategies ?? []);
  const activeStratRow =
    summaryPool.find(
      (row) =>
        (riskProfile === 'CONSERVATIVE' && row.strategy === 'V3_DEFENSIVE') ||
        (riskProfile === 'BALANCED' && row.strategy === 'V3_4_CORE_SATELLITE') ||
        (riskProfile === 'GROWTH' && row.strategy === 'V3_4_ALPHA_LOWTURN')
    ) ??
    summaryPool.find(
      (row) =>
        (riskProfile === 'CONSERVATIVE' && row.strategy === 'V3_DEFENSIVE') ||
        (riskProfile === 'BALANCED' && row.strategy === 'V3_2B_CORE_SATELLITE') ||
        (riskProfile === 'GROWTH' && row.strategy === 'V3_2B_ALPHA_REFINED')
    ) ??
    summaryPool.find(
      (row) =>
        (riskProfile === 'CONSERVATIVE' && row.strategy === 'V2_CONSERVATIVE') ||
        (riskProfile === 'BALANCED' && row.strategy === 'V2_BALANCED') ||
        (riskProfile === 'GROWTH' && row.strategy === 'V2_GROWTH')
    );
  const bm0050Row = summaryPool.find((row) => row.strategy === 'BENCHMARK_0050');
  const compositeIc = backtestSummary?.factorDiagnostics?.icTable.find(
    (x) => x.factor === 'v2_balanced'
  );
  const tenYearHighlighted = useMemo(() => {
    if (!tenYear?.strategies) return [];
    const order = [
      'BENCHMARK_0050',
      'BENCHMARK_EW',
      'V3_DEFENSIVE',
      'V3_ALPHA_GROWTH',
      'V3_CORE_SATELLITE',
      'V3_2B_ALPHA_REFINED',
      'V3_2B_CORE_SATELLITE',
      'V3_4_ALPHA_LOWTURN',
      'V3_4_CORE_SATELLITE',
    ];
    const filtered = tenYear.strategies.filter((s) => order.includes(s.strategy));
    return filtered.length > 0 ? filtered : tenYear.strategies;
  }, [tenYear]);

  return (
    <div className="space-y-5">
      {/* 1. 頂部精簡狀態條 */}
      <div className="px-4 py-2.5 rounded-xl bg-surface border border-subtle flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-secondary">
          <span className="font-semibold text-primary">
            {riskPolicy.shortLabel}
          </span>
          <span className="font-mono tabular-nums">
            普通股 <strong className="text-primary">{stockCount}</strong> 檔 ＋ ETF{' '}
            <strong className="text-primary">{etfCount}</strong> 檔
          </span>
          <span>
            體制：
            <strong
              style={{
                color: regime === 'DEFENSIVE' ? 'var(--semantic-warn)' : 'var(--semantic-safe)',
              }}
            >
              {regime === 'DEFENSIVE' ? '大盤轉弱避險（首倉 30%）' : '大盤正常（首倉 50%）'}
            </strong>
          </span>
          <span className="hidden sm:inline">{pit.label}</span>
        </div>

        <div className="flex items-center gap-3">
          {alertHoldingCount > 0 && (
            <button
              onClick={() => setActiveTab('portfolio')}
              className="px-2.5 py-1 rounded-md border text-xs font-semibold flex items-center gap-1.5 transition"
              style={{
                borderColor: 'var(--semantic-warn)',
                color: 'var(--semantic-warn)',
              }}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              持倉預警 {alertHoldingCount} 檔
            </button>
          )}
          <button
            onClick={() => setActiveTab('screener')}
            className="text-xs font-semibold flex items-center gap-1 transition hover:opacity-80"
            style={{ color: 'var(--accent-brand)' }}
          >
            全清單篩選
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 2. 第一屏主體：分軌精選決策區 */}
      <section className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold text-primary tracking-tight">
              分軌精選決策清單
            </h1>
            <p className="text-xs text-secondary mt-0.5">
              各軌道採專屬模型獨立計分與排名，點擊任一卡片開啟《深度健檢報告書》
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
              <ArrowUpDown className="w-3.5 h-3.5 text-muted shrink-0" aria-hidden="true" />
              <span>排序</span>
              <select
                value={effectiveSortBy}
                onChange={(e) => setSortBy(e.target.value as TrackSortKey)}
                aria-label="選擇此類別排序方式"
                className="min-h-[40px] sm:min-h-[34px] h-9 sm:h-8 px-2.5 rounded-lg bg-surface border border-subtle text-primary text-xs font-medium focus:outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] transition"
              >
                {activeSortOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
              <span>顯示</span>
              <select
                value={displayLimit}
                onChange={(e) => setDisplayLimit(Number(e.target.value))}
                aria-label="選擇顯示筆數"
                className="min-h-[40px] sm:min-h-[34px] h-9 sm:h-8 px-2 rounded-lg bg-surface border border-subtle text-primary text-xs font-mono focus:outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] transition"
              >
                <option value={12}>12 檔</option>
                <option value={24}>24 檔</option>
                <option value={48}>48 檔</option>
                <option value={0}>全部 ({sortedTrackItems.length})</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => setHideFGrade((v) => !v)}
              className="min-h-[40px] sm:min-h-[34px] h-9 sm:h-8 px-2.5 rounded-lg border text-xs font-medium transition whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
              style={
                hideFGrade
                  ? {
                      backgroundColor: 'var(--accent-brand-soft)',
                      borderColor: 'var(--accent-brand)',
                      color: 'var(--accent-brand)',
                    }
                  : {
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }
              }
            >
              {hideFGrade ? '已隱藏 F 級' : '隱藏 F 級'}
            </button>
          </div>
        </div>

        {/* 資產分軌頁籤：手機單列橫滑不擠壓首屏卡片，桌機自動排列 */}
        <div
          role="tablist"
          aria-label="資產分軌類別"
          className="flex flex-nowrap overflow-x-auto sm:flex-wrap items-center gap-1.5 border-b border-subtle pb-2.5 -mx-1 px-1"
        >
          {TRACK_TABS.map((tab) => {
            const active = activeTrack === tab.id;
            const cnt = trackCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectTrack(tab.id)}
                className="shrink-0 min-h-[44px] sm:min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold transition border flex items-center gap-1.5 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--accent-brand-soft)',
                        borderColor: 'var(--accent-brand)',
                        color: 'var(--accent-brand)',
                      }
                    : {
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }
                }
              >
                <span>{tab.label}</span>
                <span className="font-mono tabular-nums opacity-80">{cnt}</span>
              </button>
            );
          })}
        </div>

        {/* 3x2 瘦身精選卡片 */}
        {trackCards.length === 0 ? (
          <div className="p-8 rounded-xl bg-surface border border-subtle text-center text-xs text-secondary">
            此軌道目前尚無符合條件之標的，請切換其他軌道或等待排程更新。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {trackCards.map((item) => {
              const { stock, rating, etfRating } = item;
              const isEtf = Boolean(etfRating);
              const bars = isEtf
                ? [
                    { label: 'E1', val: etfRating!.breakdown.structureScorePct },
                    { label: 'E2', val: etfRating!.breakdown.compoundingScorePct },
                    { label: 'E3', val: etfRating!.breakdown.cashflowValScorePct },
                  ]
                : [
                    { label: 'Q', val: rating.qRatioPct },
                    { label: 'V', val: rating.vRatioPct },
                    { label: 'C', val: item.compoundingScorePct ?? 50 },
                    { label: 'M', val: rating.mRatioPct },
                  ];

              const rawDiag =
                stock.oneLineDiagnosis ?? stock.healthReport?.executiveSummary.oneLineDiagnosis;
              const diagStaleVeto =
                rating.finalGrade !== 'F' &&
                typeof rawDiag === 'string' &&
                (rawDiag.includes('一票否決') || rawDiag.includes('防雷閘門'));
              const summaryText = isEtf
                ? `${stock.sector}｜${
                    stock.etfMetrics?.totalReturnCagr3yPct != null
                      ? `3Y含息年化 ${stock.etfMetrics.totalReturnCagr3yPct.toFixed(1)}%`
                      : '含息報酬追蹤中'
                  }${
                    stock.etfMetrics?.trailingYieldPct != null
                      ? `・殖利率 ${stock.etfMetrics.trailingYieldPct.toFixed(2)}%`
                      : ''
                  }${
                    stock.etfMetrics?.taxRatePct === 0 ? '・免證交稅 0%' : '・證交稅 0.1%'
                  }`
                : (!diagStaleVeto && rawDiag) ||
                  `${stock.sector}｜ROIC ${stock.roicPct.toFixed(1)}%・殖利率 ${stock.dividendYieldPct.toFixed(2)}%`;

              return (
                <div
                  key={stock.id}
                  onClick={() => loadCandidateIntoScorecard(stock, stock.recommendedProfile)}
                  className="group p-4 rounded-xl bg-surface hover:bg-elevated border border-subtle cursor-pointer transition flex flex-col justify-between gap-3.5"
                >
                  {/* Layer A: 代號、名稱、軌內排名、評級 */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-base text-primary tabular-nums">
                          {stock.symbol}
                        </span>
                        <span className="font-semibold text-sm text-primary truncate">
                          {stock.name}
                        </span>
                      </div>
                      <div className="text-xs text-muted font-mono tabular-nums mt-0.5">
                        #{item.trackRank} / {item.trackTotal}・{stock.sector}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <GradeBadge grade={rating.finalGrade} />
                      {rating.antiBiasDowngraded && rating.antiBiasReasons.length > 0 && (
                        <span
                          title={rating.antiBiasReasons.join('；')}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/30 font-medium"
                        >
                          評級封頂
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Layer B: 大字等寬收盤價與總分 */}
                  <div className="flex items-baseline justify-between border-y border-subtle py-2.5">
                    <div>
                      <div className="text-xs text-muted">收盤價</div>
                      <div className="text-lg font-bold font-mono tabular-nums text-primary">
                        {formatTwd(stock.price)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-muted">即時總分</div>
                      <div
                        className="text-lg font-bold font-mono tabular-nums"
                        style={{ color: 'var(--accent-brand)' }}
                      >
                        {rating.finalScore.toFixed(1)}
                      </div>
                    </div>
                  </div>

                  {/* Layer C: 精簡維度水平進度條 */}
                  <div className="space-y-1.5">
                    {bars.map((b) => (
                      <div key={b.label} className="flex items-center gap-2 text-xs font-mono tabular-nums">
                        <span className="w-6 text-muted shrink-0">{b.label}</span>
                        <div className="flex-1 h-1.5 rounded-full bg-elevated overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(4, Math.min(100, b.val))}%`,
                              backgroundColor:
                                b.val >= 70
                                  ? 'var(--semantic-safe)'
                                  : b.val >= 45
                                    ? 'var(--accent-brand)'
                                    : 'var(--semantic-warn)',
                            }}
                          />
                        </div>
                        <span className="w-8 text-right text-secondary">{b.val.toFixed(0)}</span>
                      </div>
                    ))}
                  </div>

                  {/* Layer D: 最多兩行關鍵數據／白話診斷 */}
                  <p className="text-xs text-secondary line-clamp-2 leading-relaxed">
                    {summaryText}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        {displayLimit > 0 && sortedTrackItems.length > trackCards.length && (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setDisplayLimit((prev) => prev + 12)}
              className="px-4 py-2 rounded-lg bg-surface hover:bg-elevated border border-subtle text-xs font-semibold text-primary transition"
            >
              顯示更多（目前 {trackCards.length} / {sortedTrackItems.length} 檔）
            </button>
            <button
              type="button"
              onClick={() => setDisplayLimit(0)}
              className="px-3 py-2 rounded-lg bg-elevated hover:opacity-90 border border-subtle text-xs text-secondary hover:text-primary transition"
            >
              展開全部
            </button>
          </div>
        )}
      </section>

      {/* 3. 底部可收合區塊：73 個月回測實證面板 */}
      {backtestSummary && backtestSummary.strategies.length > 0 && (
        <section className="rounded-xl bg-surface border border-subtle overflow-hidden">
          <button
            type="button"
            onClick={() => setBacktestExpanded((v) => !v)}
            className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-elevated transition"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span className="font-bold text-primary flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4" style={{ color: 'var(--accent-brand)' }} />
                {tenYear?.months
                  ? `${tenYear.months} 個月（10 年）PIT 實證回測（${backtestSummary.universeSize} 檔）`
                  : `73 個月 PIT 實證回測（${backtestSummary.universeSize} 檔）`}
              </span>
              {activeStratRow && (
                <span className="font-mono tabular-nums text-secondary">
                  {riskPolicy.shortLabel}：CAGR{' '}
                  <strong className="text-primary">{activeStratRow.cagrPct?.toFixed(2)}%</strong>・波動{' '}
                  <strong className="text-primary">{activeStratRow.annualizedVolPct?.toFixed(1)}%</strong>・MaxDD{' '}
                  <strong style={{ color: 'var(--semantic-danger)' }}>
                    -{activeStratRow.maxDrawdownPct?.toFixed(1)}%
                  </strong>
                </span>
              )}
              {bm0050Row && (
                <span className="font-mono tabular-nums text-muted">
                  vs 0050 基準：CAGR {bm0050Row.cagrPct?.toFixed(2)}%・波動{' '}
                  {bm0050Row.annualizedVolPct?.toFixed(1)}%・MaxDD -{bm0050Row.maxDrawdownPct?.toFixed(1)}%
                </span>
              )}
            </div>
            <span className="text-xs font-semibold text-secondary flex items-center gap-1 shrink-0">
              {backtestExpanded ? '收合完整報表' : '展開 10 年 v3.4 / v3.2b 對照與空頭壓測'}
              {backtestExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </span>
          </button>

          {backtestExpanded && (
            <div className="px-4 pb-4 pt-2 border-t border-subtle space-y-4">
              {/* 存活者偏差警語 */}
              {backtestSummary.assumptions?.survivorshipBiasNote && (
                <div
                  className="px-3 py-2 rounded-lg border text-xs leading-relaxed flex items-start gap-2"
                  style={{
                    borderColor: 'var(--semantic-warn)',
                    backgroundColor: 'rgba(245, 158, 11, 0.08)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <AlertTriangle
                    className="w-4 h-4 shrink-0 mt-0.5"
                    style={{ color: 'var(--semantic-warn)' }}
                  />
                  <span>{backtestSummary.assumptions.survivorshipBiasNote}</span>
                </div>
              )}

              {/* 回測成本、無風險利率與母體口徑揭露 */}
              {backtestSummary.assumptions && (
                <div className="px-3 py-2 rounded-lg border border-subtle bg-elevated/60 text-[11px] text-secondary flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums">
                  <span>
                    手續費折數：
                    {backtestSummary.assumptions.brokerFeeDiscount != null
                      ? `${(backtestSummary.assumptions.brokerFeeDiscount * 10).toFixed(0)}折`
                      : '6折'}
                  </span>
                  <span>
                    證交稅：{backtestSummary.assumptions.securitiesTaxPct ?? 0.3}%
                  </span>
                  <span>
                    來回滑價：{backtestSummary.assumptions.roundTripSlippagePct ?? 0.1}%
                  </span>
                  <span>
                    無風險利率：{backtestSummary.assumptions.riskFreeRatePct ?? 1.5}%
                  </span>
                  <span>
                    回測有效池：{backtestSummary.universeSize} 檔（10 年歷史完整普通股／現行全池 {ranked.length} 檔含 ETF 與近年上市股）
                  </span>
                </div>
              )}

              {/* 10 年全期間對照表（v3.4 / v3.2b 精修進攻 / 核心衛星 vs v3.1 / 0050） */}
              {tenYear && tenYearHighlighted.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-primary">
                      10 年全期間 PIT 對照表（{tenYear.startMonth ?? '2016-12'} ～{' '}
                      {tenYear.endMonth ?? '2026-12'}，共 {tenYear.months} 個月）
                    </h3>
                    <span className="text-[11px] text-muted font-mono">
                      單一產業上限 35%・超額報酬 Newey-West HAC (lag=11)
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-subtle text-muted">
                          <th className="py-2 pr-4 min-w-[210px] sm:min-w-[270px]">
                            v3.4 / v3.2b / v3.1 策略模式（點擊展開詳情）
                          </th>
                          <th className="py-2 px-2 text-right whitespace-nowrap">年化報酬</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap">波動率</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap">最大回撤</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap">Sharpe</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap" title="相對於 0050 基準之 12M 滾動超額報酬 Newey-West t 統計量">超額 NW t</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap" title="任意滾動持有 36 個月之正報酬機率（含存活者偏差）">3Y 正報酬率</th>
                          <th className="py-2 pl-2 text-right whitespace-nowrap">年換手率</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/40">
                        {tenYearHighlighted.map((row) => {
                          const isHighlighted =
                            row.strategy === 'V3_2B_ALPHA_REFINED' ||
                            row.strategy === 'V3_2B_CORE_SATELLITE' ||
                            row.strategy === 'V3_4_ALPHA_LOWTURN' ||
                            row.strategy === 'V3_4_CORE_SATELLITE';
                          const rowKey = `10y-${row.strategy}`;
                          const isRowExpanded = expandedStrategyKey === rowKey;
                          const detail = STRATEGY_DETAILS[row.strategy];
                          return (
                            <React.Fragment key={rowKey}>
                              <tr
                                onClick={() =>
                                  setExpandedStrategyKey((prev) => (prev === rowKey ? null : rowKey))
                                }
                                className="cursor-pointer hover:bg-elevated/70 transition"
                                style={
                                  isHighlighted
                                    ? { backgroundColor: 'var(--accent-brand-soft)' }
                                    : undefined
                                }
                              >
                                <td className="py-2.5 pr-4 font-medium text-primary min-w-[210px] sm:min-w-[270px] leading-snug">
                                  <button
                                    type="button"
                                    aria-expanded={isRowExpanded}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedStrategyKey((prev) => (prev === rowKey ? null : rowKey));
                                    }}
                                    className="flex items-start gap-1.5 text-left w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded"
                                  >
                                    {isRowExpanded ? (
                                      <ChevronUp className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" aria-hidden="true" />
                                    ) : (
                                      <ChevronDown className="w-3.5 h-3.5 text-muted shrink-0 mt-0.5" aria-hidden="true" />
                                    )}
                                    <span>{row.label}</span>
                                  </button>
                                </td>
                                <td className="py-2.5 px-2 text-right font-mono text-primary whitespace-nowrap">
                                  {row.cagrPct != null ? `${row.cagrPct.toFixed(2)}%` : '—'}
                                </td>
                                <td className="py-2.5 px-2 text-right font-mono text-secondary whitespace-nowrap">
                                  {row.annualizedVolPct != null
                                    ? `${row.annualizedVolPct.toFixed(1)}%`
                                    : '—'}
                                </td>
                                <td
                                  className="py-2.5 px-2 text-right font-mono whitespace-nowrap"
                                  style={{ color: 'var(--semantic-danger)' }}
                                >
                                  {row.maxDrawdownPct != null
                                    ? `-${row.maxDrawdownPct.toFixed(1)}%`
                                    : '—'}
                                </td>
                                <td className="py-2.5 px-2 text-right font-mono text-primary whitespace-nowrap">
                                  {row.sharpe != null ? row.sharpe.toFixed(2) : '—'}
                                </td>
                                <td className="py-2.5 px-2 text-right font-mono text-secondary whitespace-nowrap">
                                  {row.strategy === 'BENCHMARK_0050'
                                    ? '—'
                                    : row.tStat12mNw != null
                                      ? row.tStat12mNw.toFixed(2)
                                      : '—'}
                                </td>
                                <td
                                  className="py-2.5 px-2 text-right font-mono whitespace-nowrap"
                                  style={{ color: 'var(--semantic-safe)' }}
                                >
                                  {row.rolling3yWinRatePct != null
                                    ? `${row.rolling3yWinRatePct.toFixed(1)}%`
                                    : '—'}
                                </td>
                                <td className="py-2.5 pl-2 text-right font-mono text-secondary whitespace-nowrap">
                                  {row.annualTurnoverPct != null
                                    ? `${row.annualTurnoverPct.toFixed(0)}%`
                                    : '—'}
                                </td>
                              </tr>
                              {isRowExpanded && detail && (
                                <tr className="bg-elevated/60">
                                  <td colSpan={8} className="p-0">
                                    <div className="sticky left-0 w-[calc(100vw-3.75rem)] sm:w-auto max-w-full p-3.5 text-xs text-secondary space-y-1.5 leading-relaxed whitespace-normal break-words">
                                      <div>
                                        <strong className="text-primary">核心定位：</strong>
                                        {detail.summary}
                                      </div>
                                      <div>
                                        <strong className="text-primary">選股因子與配置：</strong>
                                        {detail.factors}
                                      </div>
                                      <div>
                                        <strong className="text-primary">再平衡與風控機制：</strong>
                                        {detail.riskControl}
                                      </div>
                                      <div>
                                        <strong className="text-primary">適合情境：</strong>
                                        {detail.bestFor}
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 三大獨立空頭壓力測試摘要 */}
              {tenYear?.bearStressTests && Object.keys(tenYear.bearStressTests).length > 0 && (
                <div className="space-y-2 pt-2 border-t border-subtle">
                  <h3 className="text-xs font-bold text-primary">
                    三大獨立空頭壓力測試摘要（累積報酬 / 最大回撤 MaxDD）
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {Object.entries(tenYear.bearStressTests).map(([periodKey, pData]) => {
                      const focusKeys: { key: string; name: string }[] = [
                        { key: 'BENCHMARK_0050', name: '0050 基準' },
                        { key: 'V3_ALPHA_GROWTH', name: 'v3.1 進攻' },
                        { key: 'V3_2B_ALPHA_REFINED', name: 'v3.2b 精修進攻' },
                        { key: 'V3_4_ALPHA_LOWTURN', name: 'v3.4 低換手精修' },
                        { key: 'V3_2B_CORE_SATELLITE', name: 'v3.2b 核心衛星' },
                        { key: 'V3_4_CORE_SATELLITE', name: 'v3.4 核心衛星' },
                      ];
                      return (
                        <div
                          key={periodKey}
                          className="p-3 rounded-lg bg-elevated border border-subtle space-y-2"
                        >
                          <div>
                            <div className="text-xs font-bold text-primary">{pData.label}</div>
                            <div className="text-[11px] font-mono text-muted">
                              {pData.startMonth} ～ {pData.endMonth}
                            </div>
                          </div>
                          <div className="space-y-1 text-xs font-mono tabular-nums">
                            {focusKeys.map(({ key, name }) => {
                              const m = pData.strategies[key];
                              if (!m || m.cumReturnPct == null) return null;
                              return (
                                <div key={key} className="flex items-center justify-between gap-2">
                                  <span className="text-secondary font-sans">{name}</span>
                                  <span>
                                    <span
                                      style={{
                                        color:
                                          m.cumReturnPct >= 0
                                            ? 'var(--semantic-safe)'
                                            : 'var(--semantic-danger)',
                                      }}
                                    >
                                      {m.cumReturnPct >= 0 ? '+' : ''}
                                      {m.cumReturnPct.toFixed(1)}%
                                    </span>
                                    <span className="text-muted"> / </span>
                                    <span style={{ color: 'var(--semantic-danger)' }}>
                                      -{m.maxDrawdownPct?.toFixed(1)}%
                                    </span>
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 近 6 年全策略對照表（向後相容） */}
              <div className="space-y-1.5 pt-2 border-t border-subtle">
                <h3 className="text-xs font-bold text-secondary">
                  近 6 年期全策略對照表（點擊任一策略展開詳細說明）
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-subtle text-muted">
                        <th className="py-2 pr-4 min-w-[210px] sm:min-w-[270px]">策略模式</th>
                        <th className="py-2 px-2 text-right whitespace-nowrap">年化報酬</th>
                        <th className="py-2 px-2 text-right whitespace-nowrap">波動率</th>
                        <th className="py-2 px-2 text-right whitespace-nowrap">最大回撤</th>
                        <th className="py-2 px-2 text-right whitespace-nowrap">Sharpe</th>
                        <th className="py-2 px-2 text-right whitespace-nowrap" title="相對於 0050 基準之 12M 滾動超額報酬 Newey-West t 統計量">超額 NW t</th>
                        <th className="py-2 px-2 text-right whitespace-nowrap" title="任意滾動持有 36 個月之正報酬機率（含存活者偏差）">3Y 正報酬率</th>
                        <th className="py-2 pl-2 text-right whitespace-nowrap">年換手率</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/40">
                      {backtestSummary.strategies.map((row) => {
                        const isActive = row.strategy === activeStratRow?.strategy;
                        const rowKey = `6y-${row.strategy}`;
                        const isRowExpanded = expandedStrategyKey === rowKey;
                        const detail = STRATEGY_DETAILS[row.strategy];
                        return (
                          <React.Fragment key={rowKey}>
                            <tr
                              onClick={() =>
                                setExpandedStrategyKey((prev) => (prev === rowKey ? null : rowKey))
                              }
                              className="cursor-pointer hover:bg-elevated/70 transition"
                              style={
                                isActive
                                  ? { backgroundColor: 'var(--accent-brand-soft)' }
                                  : undefined
                              }
                            >
                              <td className="py-2.5 pr-4 font-medium text-primary min-w-[210px] sm:min-w-[270px] leading-snug">
                                <button
                                  type="button"
                                  aria-expanded={isRowExpanded}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedStrategyKey((prev) => (prev === rowKey ? null : rowKey));
                                  }}
                                  className="flex items-start gap-1.5 text-left w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded"
                                >
                                  {isRowExpanded ? (
                                    <ChevronUp className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" aria-hidden="true" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5 text-muted shrink-0 mt-0.5" aria-hidden="true" />
                                  )}
                                  <span>{row.label}</span>
                                </button>
                              </td>
                              <td className="py-2.5 px-2 text-right font-mono text-primary whitespace-nowrap">
                                {row.cagrPct?.toFixed(2)}%
                              </td>
                              <td className="py-2.5 px-2 text-right font-mono text-secondary whitespace-nowrap">
                                {row.annualizedVolPct?.toFixed(1)}%
                              </td>
                              <td
                                className="py-2.5 px-2 text-right font-mono whitespace-nowrap"
                                style={{ color: 'var(--semantic-danger)' }}
                              >
                                -{row.maxDrawdownPct?.toFixed(1)}%
                              </td>
                              <td className="py-2.5 px-2 text-right font-mono text-primary whitespace-nowrap">
                                {row.sharpe?.toFixed(2)}
                              </td>
                              <td className="py-2.5 px-2 text-right font-mono text-secondary whitespace-nowrap">
                                {row.strategy === 'BENCHMARK_0050'
                                  ? '—'
                                  : row.tStat12mNw != null
                                    ? row.tStat12mNw.toFixed(2)
                                    : '—'}
                              </td>
                              <td
                                className="py-2.5 px-2 text-right font-mono whitespace-nowrap"
                                style={{ color: 'var(--semantic-safe)' }}
                              >
                                {row.rolling3yWinRatePct?.toFixed(1)}%
                              </td>
                              <td className="py-2.5 pl-2 text-right font-mono text-secondary whitespace-nowrap">
                                {row.annualTurnoverPct?.toFixed(0)}%
                              </td>
                            </tr>
                            {isRowExpanded && detail && (
                              <tr className="bg-elevated/60">
                                <td colSpan={8} className="p-0">
                                  <div className="sticky left-0 w-[calc(100vw-3.75rem)] sm:w-auto max-w-full p-3.5 text-xs text-secondary space-y-1.5 leading-relaxed whitespace-normal break-words">
                                    <div>
                                      <strong className="text-primary">核心定位：</strong>
                                      {detail.summary}
                                    </div>
                                    <div>
                                      <strong className="text-primary">選股因子與配置：</strong>
                                      {detail.factors}
                                    </div>
                                    <div>
                                      <strong className="text-primary">再平衡與風控機制：</strong>
                                      {detail.riskControl}
                                    </div>
                                    <div>
                                      <strong className="text-primary">適合情境：</strong>
                                      {detail.bestFor}
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {backtestSummary.factorDiagnostics && (
                <div className="pt-2 border-t border-subtle flex flex-wrap items-center justify-between gap-2 text-xs text-secondary">
                  <span>
                    五分位 Sharpe 代理：
                    <strong className="ml-1 font-mono text-primary">
                      {backtestSummary.factorDiagnostics.quintileMonotonicity
                        .map((q) => `${q.quintile} ${q.sharpeProxy.toFixed(2)}`)
                        .join(' → ')}
                    </strong>
                  </span>
                  {compositeIc && (
                    <span className="font-mono text-primary">
                      綜合 12M IC：{compositeIc.meanIc12m.toFixed(4)}（Newey-West t=
                      {(compositeIc.tStat12mNw ?? compositeIc.tStat12m).toFixed(2)}）
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
