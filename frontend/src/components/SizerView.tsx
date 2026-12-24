import React, { useMemo, useState } from 'react';
import { AlertTriangle, Search, Sparkles, Wand2 } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useShallow } from 'zustand/react/shallow';
import {
  calculatePortfolioSizing,
  evaluateAssetClassMix,
  suggestWeightBoundsForCount,
} from '../engine/portfolioSizing';
import { getRiskProfilePolicy } from '../engine/riskProfile';
import type { Grade, RankingTrack } from '../engine/types';
import { useTwQuantStore } from '../store/useTwQuantStore';
import { formatTwd, formatTwLots, GradeBadge } from './GradeBadge';

function ClampedNumberInput({
  value,
  min,
  max,
  step = '1',
  onCommit,
  className,
}: {
  value: number;
  min: number;
  max: number;
  step?: string;
  onCommit: (next: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = React.useState(String(value));

  React.useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (raw: string) => {
    const parsed = Number(raw);
    const clamped = Number.isFinite(parsed)
      ? Math.max(min, Math.min(max, parsed))
      : value;
    setDraft(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <input
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw === '') return;
        const v = Number(raw);
        if (Number.isFinite(v) && v >= min && v <= max) {
          onCommit(v);
        }
      }}
      onBlur={() => commit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit(draft);
      }}
      className={className}
    />
  );
}

export const SizerView: React.FC = () => {
  const {
    theme,
    riskProfile,
    universe,
    ranked,
    selectedSizingIds,
    sizingConfig,
    setSelectedSizingIds,
    toggleSizingSelection,
    updateSizingConfig,
  } = useTwQuantStore(
    useShallow((s) => ({
      theme: s.theme,
      riskProfile: s.riskProfile,
      universe: s.universe,
      ranked: s.rankedUniverse,
      selectedSizingIds: s.selectedSizingIds,
      sizingConfig: s.sizingConfig,
      setSelectedSizingIds: s.setSelectedSizingIds,
      toggleSizingSelection: s.toggleSizingSelection,
      updateSizingConfig: s.updateSizingConfig,
    }))
  );

  const isLight = theme === 'light';
  const gridStroke = isLight ? '#e2e6ee' : '#1e293b';
  const axisTickColor = isLight ? '#4b5563' : '#94a3b8';
  const tooltipStyle = isLight
    ? { backgroundColor: '#ffffff', borderColor: '#cbd5e1', color: '#0f172a', borderRadius: 8, fontSize: 12 }
    : { backgroundColor: '#0f172a', borderColor: '#334155', color: '#f1f5f9', borderRadius: 8, fontSize: 12 };

  const riskPolicy = getRiskProfilePolicy(riskProfile);
  const passedRanked = useMemo(() => ranked.filter((r) => r.stageZero.passed), [ranked]);

  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerTrack, setPickerTrack] = useState<RankingTrack | 'ALL'>('ALL');
  const [pickerGrade, setPickerGrade] = useState<Grade | 'ALL'>('ALL');
  const [pickerLimit, setPickerLimit] = useState(24);

  const filteredPickerItems = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    return passedRanked.filter((item) => {
      if (pickerTrack !== 'ALL' && item.track !== pickerTrack) return false;
      if (pickerGrade !== 'ALL' && item.rating.finalGrade !== pickerGrade) return false;
      if (
        q &&
        !item.stock.symbol.toLowerCase().includes(q) &&
        !item.stock.name.toLowerCase().includes(q) &&
        !item.stock.sector.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [passedRanked, pickerSearch, pickerTrack, pickerGrade]);

  const visiblePickerItems = useMemo(
    () => filteredPickerItems.slice(0, pickerLimit),
    [filteredPickerItems, pickerLimit]
  );

  const selectedCandidates = useMemo(
    () =>
      passedRanked
        .filter((r) => selectedSizingIds.includes(r.stock.id))
        .map((r) => ({
          id: r.stock.id,
          symbol: r.stock.symbol,
          name: r.stock.name,
          sector: r.stock.sector,
          valuationProfile: r.stock.recommendedProfile,
          price: r.stock.price,
          annualizedVolPct: r.stock.annualizedVolPct,
          finalScore: r.rating.finalScore,
          grade: r.rating.finalGrade,
        })),
    [passedRanked, selectedSizingIds]
  );

  const sizingResult = useMemo(
    () => calculatePortfolioSizing(selectedCandidates, { ...sizingConfig, riskProfile }),
    [selectedCandidates, sizingConfig, riskProfile]
  );

  const assetClassMix = useMemo(() => {
    const profileMap = new Map(universe.map((u) => [u.id, u.recommendedProfile]));
    return evaluateAssetClassMix(
      sizingResult.allocations.map((a) => ({
        valuationProfile: profileMap.get(a.candidate.id) ?? 'standard',
        weightPct: a.finalWeightPct,
      })),
      riskPolicy.targetAllocation
    );
  }, [sizingResult.allocations, universe, riskPolicy]);

  const handleSelectAGrade = () => {
    const aPool = passedRanked.filter((r) => r.rating.finalGrade === 'A');
    const picked: string[] = [];
    const secCount = new Map<string, number>();
    for (const r of aPool) {
      if (picked.length >= 12) break;
      const cnt = secCount.get(r.stock.sector) ?? 0;
      if (cnt >= 3) continue;
      picked.push(r.stock.id);
      secCount.set(r.stock.sector, cnt + 1);
    }
    setSelectedSizingIds(picked);
  };

  const handleSelectCoreSatellite = () => {
    const t = riskPolicy.targetAllocation;
    const ids: string[] = [];
    const byLiquidityDesc = (a: typeof passedRanked[number], b: typeof passedRanked[number]) =>
      (b.stock.stageZeroInput.avgDailyTurnover20dTWD ?? 0) -
      (a.stock.stageZeroInput.avgDailyTurnover20dTWD ?? 0);

    if (t.bondEtfPct > 0) {
      const bondPool = passedRanked
        .filter((r) => r.track === 'etf_bond' && (r.rating.finalGrade === 'A' || r.rating.finalGrade === 'B'))
        .sort(byLiquidityDesc);
      const bondEtfs = bondPool.slice(0, t.bondEtfPct >= 30 ? 2 : 1);
      ids.push(...bondEtfs.map((r) => r.stock.id));
    }

    if (t.marketFactorEtfPct > 0) {
      // 僅選 0050 作為市值核心（避免同時納入高度重疊之 006208 並降低單一產業上限衝突）
      const core0050 = passedRanked.find((r) => r.stock.symbol === '0050');
      const fallbackMarket = passedRanked
        .filter(
          (r) =>
            r.track === 'etf_market_factor' &&
            !r.stock.name.includes('主動') &&
            (r.rating.finalGrade === 'A' || r.rating.finalGrade === 'B')
        )
        .sort(byLiquidityDesc)[0];
      if (core0050) ids.push(core0050.stock.id);
      else if (fallbackMarket) ids.push(fallbackMarket.stock.id);
    }

    if (t.highDivEtfPct > 0) {
      // 優先挑選高流動性高股息 ETF（如 00878 / 00919 / 0056），避免 300 萬本金觸發 2% 流動性警示
      const highDivEtfs = passedRanked
        .filter(
          (r) =>
            r.track === 'etf_high_dividend' &&
            !r.stock.name.includes('主動') &&
            (r.rating.finalGrade === 'A' || r.rating.finalGrade === 'B')
        )
        .sort(byLiquidityDesc)
        .slice(0, 1);
      ids.push(...highDivEtfs.map((r) => r.stock.id));
    }

    if (t.individualStockPct > 0) {
      const stockLimit = t.individualStockPct >= 45 ? 6 : t.individualStockPct >= 30 ? 4 : 3;
      const stockSecCnt = new Map<string, number>();
      let added = 0;
      for (const r of passedRanked) {
        if (added >= stockLimit) break;
        if (r.stock.assetClass === 'etf') continue;
        if (r.rating.finalGrade !== 'A' && r.rating.finalGrade !== 'B') continue;
        const c = stockSecCnt.get(r.stock.sector) ?? 0;
        if (c >= 2) continue;
        ids.push(r.stock.id);
        stockSecCnt.set(r.stock.sector, c + 1);
        added += 1;
      }
    }

    updateSizingConfig({ sizingMode: 'BUCKETED' });
    setSelectedSizingIds(Array.from(new Set(ids)));
  };

  const turnoverById = useMemo(
    () => new Map(universe.map((u) => [u.id, u.stageZeroInput.avgDailyTurnover20dTWD ?? 0])),
    [universe]
  );

  const liquidityWarnings = useMemo(() => {
    return sizingResult.allocations
      .map((a) => {
        const turnover20d = turnoverById.get(a.candidate.id) ?? 0;
        const cap2Pct = turnover20d * 0.02;
        const pctOfTurnover = turnover20d > 0 ? (a.allocatedAmount / turnover20d) * 100 : 0;
        return {
          id: a.candidate.id,
          symbol: a.candidate.symbol,
          name: a.candidate.name,
          allocatedAmount: a.allocatedAmount,
          cap2Pct,
          pctOfTurnover,
          exceeds: turnover20d > 0 && a.allocatedAmount > cap2Pct,
        };
      })
      .filter((item) => item.exceeds);
  }, [sizingResult.allocations, turnoverById]);

  const liquidityWarnIdSet = useMemo(
    () => new Set(liquidityWarnings.map((w) => w.id)),
    [liquidityWarnings]
  );

  const handleAutoTuneBounds = () => {
    updateSizingConfig(
      suggestWeightBoundsForCount(selectedCandidates.length, sizingConfig.portfolioMode)
    );
  };

  const stockChartData = sizingResult.allocations.map((a) => ({
    symbol: a.candidate.symbol,
    weight: Number(a.finalWeightPct.toFixed(2)),
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-primary">
            台股＋ETF 反波動率與股債配置試算機（{riskPolicy.shortLabel}）
          </h1>
          <p className="text-xs text-secondary mt-0.5">
            目標股債比：債券 ETF {riskPolicy.targetAllocation.bondEtfPct}%・市值/因子 ETF{' '}
            {riskPolicy.targetAllocation.marketFactorEtfPct}%・高股息 ETF{' '}
            {riskPolicy.targetAllocation.highDivEtfPct}%・精選個股{' '}
            {riskPolicy.targetAllocation.individualStockPct}%
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSelectCoreSatellite}
            className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 text-xs rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-400 font-semibold flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
          >
            <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
            核心衛星預設 (0050＋精選股)
          </button>
          <button
            type="button"
            onClick={handleSelectAGrade}
            className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 text-xs rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-400 font-semibold flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            自動選取 A 級候選標的
          </button>
        </div>
      </div>

      {/* Core-Satellite Asset Class Mix vs Risk Profile Target */}
      <section className="p-4 rounded-xl bg-surface border border-subtle space-y-2.5 text-xs">
        <div className="font-semibold text-primary">
          核心－衛星股債配置檢核（對照「{riskPolicy.label}」目標帶 ±6%）
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {assetClassMix.map((row) => (
            <div
              key={row.bucket}
              className="p-3 rounded-lg bg-elevated border border-subtle space-y-1 tabular-nums"
            >
              <div className="text-secondary text-[11px]">{row.label}</div>
              <div className="flex items-baseline justify-between">
                <span className="text-base font-bold text-primary">{row.actualPct.toFixed(1)}%</span>
                <span className="text-[11px] text-muted">目標 {row.targetPct}%</span>
              </div>
              <div
                className={`text-[11px] font-medium ${
                  row.status === 'OK'
                    ? 'text-emerald-400'
                    : row.status === 'UNDERWEIGHT'
                      ? 'text-amber-400'
                      : 'text-rose-400'
                }`}
              >
                {row.status === 'OK'
                  ? '✓ 符合目標區間'
                  : row.status === 'UNDERWEIGHT'
                    ? `低配 ${row.diffPct.toFixed(1)}%（建議補倉）`
                    : `超配 +${row.diffPct.toFixed(1)}%（建議再平衡）`}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Config */}
      <section className="p-4 rounded-xl bg-surface border border-subtle space-y-3 text-xs">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <label className="space-y-1">
            <span className="text-secondary">總主動資金 (TWD)</span>
            <input
              type="number"
              step={100000}
              min={0}
              value={sizingConfig.totalActiveCapital}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 0) updateSizingConfig({ totalActiveCapital: v });
              }}
              className="w-full min-h-[40px] px-2.5 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
            />
          </label>
          <label className="space-y-1">
            <span className="text-secondary">組合模式</span>
            <select
              value={sizingConfig.portfolioMode}
              onChange={(e) =>
                updateSizingConfig({ portfolioMode: e.target.value as 'SATELLITE' | 'FULL' })
              }
              className="w-full min-h-[40px] px-2.5 py-1.5 rounded bg-elevated border border-subtle text-primary"
            >
              <option value="SATELLITE">衛星精簡 (8–12 檔)</option>
              <option value="FULL">獨立全倉 (15–25 檔)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-secondary">單股下限 (%)</span>
            <ClampedNumberInput
              step="0.5"
              min={0}
              max={100}
              value={sizingConfig.minWeightPct}
              onCommit={(v) => updateSizingConfig({ minWeightPct: v })}
              className="w-full min-h-[40px] px-2.5 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
            />
          </label>
          <label className="space-y-1">
            <span className="text-secondary">單股上限 (%)</span>
            <ClampedNumberInput
              step="0.5"
              min={1}
              max={100}
              value={sizingConfig.maxWeightPct}
              onCommit={(v) => updateSizingConfig({ maxWeightPct: v })}
              className="w-full min-h-[40px] px-2.5 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
            />
          </label>
          <label className="space-y-1">
            <span className="text-secondary">產業集中上限 (25–30%)</span>
            <ClampedNumberInput
              step="1"
              min={5}
              max={100}
              value={sizingConfig.sectorCapPct}
              onCommit={(v) => updateSizingConfig({ sectorCapPct: v })}
              className="w-full min-h-[40px] px-2.5 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
            />
          </label>
          <div className="flex items-end">
            <button
              type="button"
              onClick={handleAutoTuneBounds}
              className="w-full min-h-[40px] px-2.5 py-1.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-400 font-medium flex items-center justify-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
            >
              <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
              依檔數微調上限
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-subtle">
          <div className="space-y-1.5">
            <div className="text-secondary font-semibold">跨資產配置模式</div>
            <div className="inline-flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => updateSizingConfig({ sizingMode: 'BUCKETED' })}
                className={`min-h-[40px] px-2.5 py-1.5 rounded-lg border font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] ${
                  (sizingConfig.sizingMode ?? 'BUCKETED') === 'BUCKETED'
                    ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-400'
                    : 'bg-elevated border-subtle text-secondary hover:text-primary'
                }`}
              >
                先依風險屬性四大桶分預算，桶內反波動率（預設）
              </button>
              <button
                type="button"
                onClick={() => updateSizingConfig({ sizingMode: 'UNIFIED' })}
                className={`min-h-[40px] px-2.5 py-1.5 rounded-lg border font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] ${
                  sizingConfig.sizingMode === 'UNIFIED'
                    ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-400'
                    : 'bg-elevated border-subtle text-secondary hover:text-primary'
                }`}
              >
                跨資產統一反波動率
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-secondary font-semibold">產業超標權重處理</div>
            <div className="inline-flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => updateSizingConfig({ redistributeSectorExcess: true })}
                className={`min-h-[40px] px-2.5 py-1.5 rounded-lg border font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] ${
                  (sizingConfig.redistributeSectorExcess ?? true) === true
                    ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-400'
                    : 'bg-elevated border-subtle text-secondary hover:text-primary'
                }`}
              >
                自動再分配至未超標標的（預設）
              </button>
              <button
                type="button"
                onClick={() => updateSizingConfig({ redistributeSectorExcess: false })}
                className={`min-h-[40px] px-2.5 py-1.5 rounded-lg border font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] ${
                  sizingConfig.redistributeSectorExcess === false
                    ? 'bg-amber-500/20 border-amber-500/50 text-amber-400'
                    : 'bg-elevated border-subtle text-secondary hover:text-primary'
                }`}
              >
                保留為新台幣現金
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-subtle">
          <label className="flex items-center gap-2 text-secondary cursor-pointer min-h-[36px]">
            <input
              type="checkbox"
              checked={sizingConfig.applySectorScaling}
              onChange={(e) => updateSizingConfig({ applySectorScaling: e.target.checked })}
              className="accent-cyan-400"
            />
            超過產業上限 {sizingConfig.sectorCapPct}% 自動等比例縮減
          </label>
          <div className="flex items-center gap-4 font-mono tabular-nums text-secondary">
            <span>已配置：<strong className="text-emerald-400">{sizingResult.totalWeightPct.toFixed(2)}%</strong></span>
            <span>現金保留：<strong className="text-amber-400">{sizingResult.cashReservePct.toFixed(2)}%</strong></span>
          </div>
        </div>
      </section>

      {sizingResult.warnings.length > 0 && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs text-primary space-y-1">
          <div className="font-bold flex items-center gap-1.5 text-amber-400">
            <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            倉位與產業集中度風控提示
          </div>
          {sizingResult.warnings.map((w, i) => (
            <div key={i} className="text-secondary">• {w}</div>
          ))}
        </div>
      )}

      {/* Searchable & Paginated Candidate Picker (預設僅渲染前 24 筆，避免 450+ DOM 節點膨脹) */}
      <section className="p-4 rounded-xl bg-surface border border-subtle space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-primary">
            候選標的勾選池（已選 {selectedSizingIds.length} 檔｜符合篩選 {filteredPickerItems.length} / {passedRanked.length} 檔；已自動排除未過防雷之 F 級標的）
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                type="text"
                aria-label="搜尋候選標的代號、名稱或產業"
                value={pickerSearch}
                onChange={(e) => {
                  setPickerSearch(e.target.value);
                  setPickerLimit(24);
                }}
                placeholder="搜尋代號／名稱..."
                className="min-h-[40px] sm:min-h-[34px] w-44 pl-8 pr-2.5 rounded-lg bg-elevated border border-subtle text-primary placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
              />
            </div>
            <select
              aria-label="依軌道篩選候選標的"
              value={pickerTrack}
              onChange={(e) => {
                setPickerTrack(e.target.value as RankingTrack | 'ALL');
                setPickerLimit(24);
              }}
              className="min-h-[40px] sm:min-h-[34px] px-2 rounded-lg bg-elevated border border-subtle text-primary"
            >
              <option value="ALL">全部軌道</option>
              <option value="standard">標準品質股</option>
              <option value="etf_market_factor">市值／因子 ETF</option>
              <option value="etf_high_dividend">高股息 ETF</option>
              <option value="etf_bond">債券 ETF</option>
              <option value="cyclical">景氣循環股</option>
              <option value="financial">金融與金控</option>
            </select>
            <select
              aria-label="依評級篩選候選標的"
              value={pickerGrade}
              onChange={(e) => {
                setPickerGrade(e.target.value as Grade | 'ALL');
                setPickerLimit(24);
              }}
              className="min-h-[40px] sm:min-h-[34px] px-2 rounded-lg bg-elevated border border-subtle text-primary"
            >
              <option value="ALL">全部評級</option>
              <option value="A">A 級</option>
              <option value="B">B 級</option>
              <option value="C">C 級</option>
              <option value="D">D 級</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {visiblePickerItems.map((item) => {
            const active = selectedSizingIds.includes(item.stock.id);
            return (
              <button
                key={item.stock.id}
                type="button"
                aria-pressed={active}
                onClick={() => toggleSizingSelection(item.stock.id)}
                className={`min-h-[44px] sm:min-h-[36px] px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1.5 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-400 font-semibold'
                    : 'bg-elevated border-subtle text-secondary hover:text-primary'
                }`}
              >
                <span className="font-mono font-bold text-primary">{item.stock.symbol}</span>
                <span>{item.stock.name}</span>
                <GradeBadge grade={item.rating.finalGrade} />
              </button>
            );
          })}
          {filteredPickerItems.length === 0 && (
            <div className="text-xs text-muted py-2">查無符合篩選條件的候選標的。</div>
          )}
        </div>

        {filteredPickerItems.length > visiblePickerItems.length && (
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setPickerLimit((n) => n + 24)}
              className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-elevated hover:opacity-90 border border-subtle text-xs font-semibold text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
            >
              顯示更多（目前 {visiblePickerItems.length} / {filteredPickerItems.length} 檔）
            </button>
          </div>
        )}
      </section>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="p-4 rounded-xl bg-surface border border-subtle">
          <h2 className="text-sm font-semibold text-primary mb-3">個股配置權重 (%)</h2>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stockChartData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                <XAxis dataKey="symbol" tick={{ fill: axisTickColor, fontSize: 11 }} />
                <YAxis tick={{ fill: axisTickColor, fontSize: 11 }} unit="%" />
                <Tooltip contentStyle={tooltipStyle} />
                <ReferenceLine y={sizingConfig.maxWeightPct} stroke="#f59e0b" strokeDasharray="4 4" />
                <Bar dataKey="weight" name="最終權重 %" fill="#10b981" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-surface border border-subtle">
          <h2 className="text-sm font-semibold text-primary mb-3">
            單一產業曝險 vs {sizingConfig.sectorCapPct}% 紅線
          </h2>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={sizingResult.sectorExposures} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                <XAxis
                  dataKey="sector"
                  interval={0}
                  tick={{ fill: axisTickColor, fontSize: 10 }}
                  tickFormatter={(v: string) =>
                    v
                      .replace('市值型ETF', '市值ETF')
                      .replace('長天期美債ETF', '長債ETF')
                      .replace('高股息ETF', '高息ETF')
                  }
                />
                <YAxis tick={{ fill: axisTickColor, fontSize: 11 }} unit="%" />
                <Tooltip contentStyle={tooltipStyle} />
                <ReferenceLine y={sizingConfig.sectorCapPct} stroke="#f43f5e" strokeWidth={2} strokeDasharray="4 4" />
                <Bar dataKey="unscaledWeightPct" name="縮減前 %" fill={isLight ? '#94a3b8' : '#475569'} radius={[4, 4, 0, 0]} />
                <Bar dataKey="finalWeightPct" name="最終權重 %" radius={[4, 4, 0, 0]}>
                  {sizingResult.sectorExposures.map((s, idx) => (
                    <Cell
                      key={idx}
                      fill={s.exceedsCap && !sizingConfig.applySectorScaling ? '#f43f5e' : '#06b6d4'}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* 2% 流動性衝擊護欄警示 */}
      {liquidityWarnings.length > 0 && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs text-amber-300 space-y-1.5"
        >
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            流動性護欄提醒：以下 {liquidityWarnings.length} 檔標的之單筆配置金額超過近 20 日均成交額 2%（建議分多日拆單或下調權重）
          </div>
          <div className="flex flex-wrap gap-2 text-[11px]">
            {liquidityWarnings.map((w) => (
              <span
                key={w.id}
                className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 font-mono tabular-nums"
              >
                {w.symbol} {w.name}（佔日均量 {w.pctOfTurnover.toFixed(1)}%，2% 上限 {formatTwd(w.cap2Pct)}）
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Table */}
      <div className="rounded-xl bg-surface border border-subtle overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-subtle bg-elevated text-secondary">
              <th className="py-2.5 px-3">代號 / 名稱</th>
              <th className="py-2.5 px-3">產業</th>
              <th className="py-2.5 px-3 text-center">評級</th>
              <th className="py-2.5 px-3 text-right">波動 σ</th>
              <th className="py-2.5 px-3 text-right">原始反波動</th>
              <th className="py-2.5 px-3 text-right">最終權重</th>
              <th className="py-2.5 px-3 text-right">配置金額 (TWD)</th>
              <th className="py-2.5 px-3 text-right">建議買進（張／零股）</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/40">
            {sizingResult.allocations.map((a) => (
              <tr key={a.candidate.id} className="hover:bg-elevated/60">
                <td className="py-2.5 px-3">
                  <span className="font-mono font-bold text-primary mr-1.5">{a.candidate.symbol}</span>
                  <span className="text-secondary">{a.candidate.name}</span>
                  {liquidityWarnIdSet.has(a.candidate.id) && (
                    <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400">
                      逾日均量2%
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-secondary">
                  {a.candidate.sector}
                  {a.sectorScaledDown && (
                    <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400">
                      產業縮減
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-center">
                  <GradeBadge grade={a.candidate.grade} />
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-secondary">
                  {a.candidate.annualizedVolPct.toFixed(1)}%
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-muted">
                  {a.rawInverseVolWeightPct.toFixed(2)}%
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-emerald-400">
                  {a.finalWeightPct.toFixed(2)}%
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-primary">
                  {formatTwd(a.allocatedAmount)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-cyan-400">
                  {formatTwLots(a.suggestedShares)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
