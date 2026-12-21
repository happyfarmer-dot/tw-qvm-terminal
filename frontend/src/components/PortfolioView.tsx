import React, { useMemo, useState } from 'react';
import { Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { evaluateCyclicalRating } from '../engine/cyclicalScoring';
import { evaluateFinancialRating } from '../engine/financialScoring';
import { evaluateRating } from '../engine/ratingAndRegime';
import { getRiskProfilePolicy } from '../engine/riskProfile';
import { evaluateStageZero } from '../engine/stageZero';
import { adviseHoldingExit } from '../engine/tradeAdvisor';
import type { ValuationProfile } from '../engine/types';
import {
  createEmptyCyclicalMetrics,
  createEmptyFinancialMetrics,
  createEmptyStageZeroInput,
} from '../services/staticDataService';
import { useTwQuantStore } from '../store/useTwQuantStore';
import {
  formatTwd,
  formatTwLots,
  getProfileLabel,
  GradeBadge,
  PriorityBadge,
} from './GradeBadge';

export const PortfolioView: React.FC = () => {
  const {
    regime,
    riskProfile,
    holdings,
    universe,
    rankedUniverse,
    rankedBySymbolMap,
    frictionConfig,
    updateFrictionConfig,
    updateHolding,
    removeHolding,
    addHolding,
  } = useTwQuantStore(
    useShallow((s) => ({
      regime: s.regime,
      riskProfile: s.riskProfile,
      holdings: s.holdings,
      universe: s.universe,
      rankedUniverse: s.rankedUniverse,
      rankedBySymbolMap: s.rankedBySymbolMap,
      frictionConfig: s.frictionConfig,
      updateFrictionConfig: s.updateFrictionConfig,
      updateHolding: s.updateHolding,
      removeHolding: s.removeHolding,
      addHolding: s.addHolding,
    }))
  );

  const riskPolicy = getRiskProfilePolicy(riskProfile);
  const [showAddForm, setShowAddForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [newSym, setNewSym] = useState('');
  const [newName, setNewName] = useState('');
  const [newSector, setNewSector] = useState('');
  const [newProfile, setNewProfile] = useState<ValuationProfile>('standard');
  const [newCost, setNewCost] = useState(0);
  const [costTouched, setCostTouched] = useState(false);
  const [newPrice, setNewPrice] = useState(0);
  const [newShares, setNewShares] = useState(1000);
  const [newQ, setNewQ] = useState(25);
  const [newV, setNewV] = useState(20);
  const [newM, setNewM] = useState(15);

  const resetAddForm = () => {
    setFormError(null);
    setNewSym('');
    setNewName('');
    setNewSector('');
    setNewProfile('standard');
    setNewCost(0);
    setCostTouched(false);
    setNewPrice(0);
    setNewShares(1000);
    setNewQ(25);
    setNewV(20);
    setNewM(15);
  };

  const handleSymbolChange = (rawSym: string) => {
    setNewSym(rawSym);
    const clean = rawSym.trim().toUpperCase();
    const rankedMatch = rankedBySymbolMap[clean];
    if (rankedMatch) {
      const st = rankedMatch.stock;
      setNewName(st.name);
      setNewSector(st.sector);
      setNewProfile(st.recommendedProfile);
      if (st.price > 0) {
        setNewPrice(st.price);
        if (!costTouched || newCost <= 0) {
          setNewCost(st.price);
        }
      }
      setNewQ(Number(Math.min(40, Math.max(0, rankedMatch.breakdown.sQ)).toFixed(1)));
      setNewV(Number(Math.min(35, Math.max(0, rankedMatch.breakdown.sV)).toFixed(1)));
      setNewM(Number(Math.min(25, Math.max(0, rankedMatch.breakdown.sM)).toFixed(1)));
    }
  };

  const totalValue = useMemo(
    () => holdings.reduce((acc, h) => acc + h.currentPrice * h.shares, 0),
    [holdings]
  );

  const bestNewA = useMemo(() => {
    return rankedUniverse.find(
      (r) =>
        r.rating.finalGrade === 'A' &&
        !holdings.some((h) => h.symbol === r.stock.symbol)
    );
  }, [rankedUniverse, holdings]);

  const lowestScore = useMemo(
    () => holdings.reduce((m, h) => Math.min(m, h.currentRating.finalScore), 100),
    [holdings]
  );

  const decisions = useMemo(
    () =>
      holdings.map((h) => ({
        holding: h,
        decision: adviseHoldingExit({
          holding: h,
          totalActivePortfolioValue: totalValue,
          isFullInvested: holdings.length >= 3,
          isLowestScoringHolding: h.currentRating.finalScore === lowestScore,
          bestNewACandidate: bestNewA
            ? {
                symbol: bestNewA.stock.symbol,
                name: bestNewA.stock.name,
                finalScore: bestNewA.rating.finalScore,
              }
            : null,
          frictionConfig,
          riskProfile,
        }),
      })),
    [holdings, totalValue, lowestScore, bestNewA, frictionConfig, riskProfile]
  );

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSym = newSym.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(cleanSym)) {
      setFormError('代號須為 4–8 碼英數字（例如 2330、0050）。');
      return;
    }
    if (!newName.trim()) {
      setFormError('請輸入股票或 ETF 名稱。');
      return;
    }
    if (!Number.isFinite(newShares) || newShares <= 0 || newShares > 1e9) {
      setFormError('持有股數須為大於 0 之有限數字。');
      return;
    }
    if (!Number.isFinite(newCost) || newCost <= 0 || newCost > 1e7) {
      setFormError('成本價須為大於 0 之有限數字。');
      return;
    }
    if (!Number.isFinite(newPrice) || newPrice <= 0 || newPrice > 1e7) {
      setFormError('現價須為大於 0 之有限數字。');
      return;
    }
    if (!Number.isFinite(newQ) || newQ < 0 || newQ > 40) {
      setFormError('Q 分數須介於 0 至 40 之間。');
      return;
    }
    if (!Number.isFinite(newV) || newV < 0 || newV > 35) {
      setFormError('V 分數須介於 0 至 35 之間。');
      return;
    }
    if (!Number.isFinite(newM) || newM < 0 || newM > 25) {
      setFormError('M 分數須介於 0 至 25 之間。');
      return;
    }
    setFormError(null);

    const match = universe.find((u) => u.symbol === cleanSym);
    const rankedMatch = rankedBySymbolMap[cleanSym];
    const szInput = match
      ? { ...match.stageZeroInput, price: newPrice }
      : { ...createEmptyStageZeroInput(), price: newPrice };
    const cycMetrics = match ? match.cyclicalMetrics : createEmptyCyclicalMetrics();
    const finMetrics = match?.financialMetrics ?? createEmptyFinancialMetrics();

    const sz = evaluateStageZero(szInput, newProfile);
    const useRanked =
      rankedMatch !== undefined && newProfile === rankedMatch.stock.recommendedProfile;
    const bd = useRanked ? rankedMatch.breakdown : { sQ: newQ, sV: newV, sM: newM };
    const rating = useRanked
      ? rankedMatch.rating
      : evaluateRating({ breakdown: bd, regime, stageZero: sz });
    const isCyc =
      newProfile === 'cyclical_heavy_asset' || newProfile === 'cyclical_inventory_order';
    const isFin = newProfile === 'financial_bank' || newProfile === 'financial_life_fhc';
    const cycRating = isCyc
      ? evaluateCyclicalRating({
          profile: newProfile,
          regime,
          stageZero: sz,
          metrics: cycMetrics,
          price: newPrice,
          ma120: match?.ma120 ?? newPrice * 0.94,
          ma200: match?.ma200 ?? newPrice * 0.9,
          rev3mCumYoYPct: match?.rev3mCumYoYPct ?? 0,
          rev12mCumYoYPct: match?.rev12mCumYoYPct ?? 0,
        })
      : undefined;
    const finRating = isFin
      ? evaluateFinancialRating({
          profile: newProfile,
          regime,
          commonStageZeroInput: szInput,
          metrics: finMetrics,
          price: newPrice,
          ma200: match?.ma200 ?? newPrice * 0.9,
        })
      : undefined;

    addHolding({
      id: `HOLD-TW-${cleanSym}-${Date.now()}`,
      symbol: cleanSym,
      name: newName.trim(),
      sector: newSector.trim() || '未分類',
      valuationProfile: newProfile,
      shares: newShares,
      costPrice: newCost,
      currentPrice: newPrice,
      highestPriceSinceEntry: Math.max(newCost, newPrice),
      atr20: match && match.atr20 > 0 ? match.atr20 : Math.max(1, Number((newPrice * 0.025).toFixed(2))),
      ma60: match && match.ma50 > 0 ? match.ma50 : Number((newPrice * 0.96).toFixed(2)),
      ma120: match && match.ma120 > 0 ? match.ma120 : Number((newPrice * 0.93).toFixed(2)),
      ma200: match && match.ma200 > 0 ? match.ma200 : Number((newPrice * 0.9).toFixed(2)),
      daysBelow200Ma: match ? match.daysBelow200Ma : 0,
      moatPermanentlyBroken: false,
      stopDrawdownThresholdPct: 15,
      currentRating: rating,
      currentBreakdown: bd,
      cyclicalMetrics: cycMetrics,
      cyclicalRating: cycRating,
      financialMetrics: isFin ? finMetrics : undefined,
      financialRating: finRating,
    });
    setShowAddForm(false);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-primary">
            台股＋ETF 持倉監控與出場決策台（{riskPolicy.shortLabel}）
          </h1>
          <p className="text-xs text-secondary mt-0.5">
            {riskPolicy.exitPhilosophyNote}｜證交稅自動分軌（普通股 0.3%・股票ETF 0.1%・債券ETF 0%）
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            resetAddForm();
            setShowAddForm((v) => !v);
            setFormError(null);
          }}
          className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 text-xs rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-400 font-semibold flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          新增台股持倉
        </button>
      </div>

      {/* Taiwan Fee & Tax Controls */}
      <div className="p-3.5 rounded-xl bg-surface border border-subtle flex flex-wrap items-center gap-4 text-xs">
        <span className="font-semibold text-primary">台股交易成本參數：</span>
        <label className="flex items-center gap-1.5 text-secondary">
          券商手續費折數 (0.1425%×)
          <select
            value={frictionConfig.feeDiscount}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= 0.05 && v <= 1.5) {
                updateFrictionConfig({ feeDiscount: v });
              }
            }}
            className="min-h-[38px] px-2 py-1 rounded bg-elevated border border-subtle font-mono text-primary"
          >
            <option value={1}>10 折 (無折)</option>
            <option value={0.6}>6 折</option>
            <option value={0.5}>5 折</option>
            <option value={0.28}>2.8 折</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-secondary cursor-pointer min-h-[38px]">
          <input
            type="checkbox"
            checked={frictionConfig.applyMinFee20}
            onChange={(e) => updateFrictionConfig({ applyMinFee20: e.target.checked })}
            className="accent-cyan-400"
          />
          單筆最低手續費 NT$ 20
        </label>
        <label className="flex items-center gap-1.5 text-secondary">
          預估雙邊滑價 (%)
          <input
            type="number"
            step="0.05"
            min={0}
            max={10}
            value={Number(frictionConfig.slippageRoundTripPct.toFixed(2))}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= 0 && v <= 10) {
                updateFrictionConfig({ slippageRoundTripPct: Number(v.toFixed(2)) });
              }
            }}
            className="w-20 min-h-[38px] px-2 py-1 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
          />
        </label>
        <span className="text-muted ml-auto">證交稅自動分軌：個股 0.3%・股票ETF 0.1%・債券ETF 0%</span>
      </div>

      {showAddForm && (
        <form
          onSubmit={handleAdd}
          noValidate
          className="p-4 rounded-xl bg-surface border border-cyan-500/40 space-y-3 text-xs"
        >
          {formError && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg border text-xs font-medium"
              style={{
                borderColor: 'var(--semantic-danger)',
                backgroundColor: 'rgba(244, 63, 94, 0.1)',
                color: 'var(--semantic-danger)',
              }}
            >
              {formError}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <label className="space-y-1">
              <span className="text-secondary">代號（輸入後自動帶入）</span>
              <input value={newSym} placeholder="如 2330 或 0050" onChange={(e) => handleSymbolChange(e.target.value)} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono" />
            </label>
            <label className="space-y-1">
              <span className="text-secondary">名稱</span>
              <input value={newName} placeholder="標的名稱" onChange={(e) => setNewName(e.target.value)} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary" />
            </label>
            <label className="space-y-1">
              <span className="text-secondary">產業</span>
              <input value={newSector} placeholder="產業別" onChange={(e) => setNewSector(e.target.value)} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary" />
            </label>
            <label className="space-y-1">
              <span className="text-secondary">評估模型</span>
              <select
                value={newProfile}
                onChange={(e) => setNewProfile(e.target.value as ValuationProfile)}
                className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary"
              >
                <option value="standard">標準品質型</option>
                <option value="cyclical_heavy_asset">循環－重資產型</option>
                <option value="cyclical_inventory_order">循環－存貨訂單型</option>
                <option value="financial_bank">金融－銀行／官股型</option>
                <option value="financial_life_fhc">金融－壽險雙引擎型</option>
                <option value="etf_market_factor">ETF－市值／因子型</option>
                <option value="etf_high_dividend">ETF－高股息填息型</option>
                <option value="etf_bond">ETF－債券防禦鎖息型</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-secondary">持有股數 (1000=1張)</span>
              <input type="number" min={1} value={newShares} onChange={(e) => setNewShares(Number(e.target.value))} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums" />
            </label>
            <label className="space-y-1">
              <span className="text-secondary">成本價</span>
              <input type="number" step="0.5" min={0.01} value={newCost} onChange={(e) => { setCostTouched(true); setNewCost(Number(e.target.value)); }} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums" />
            </label>
            <label className="space-y-1">
              <span className="text-secondary">現價</span>
              <input type="number" step="0.5" min={0.01} value={newPrice} onChange={(e) => setNewPrice(Number(e.target.value))} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums" />
            </label>
            <label className="space-y-1">
              <span className="text-secondary">Q (0-40)</span>
              <input type="number" min={0} max={40} value={newQ} onChange={(e) => setNewQ(Number(e.target.value))} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums" />
            </label>
            <label className="space-y-1">
              <span className="text-secondary">V (0-35)</span>
              <input type="number" min={0} max={35} value={newV} onChange={(e) => setNewV(Number(e.target.value))} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums" />
            </label>
            <div className="flex items-end gap-2">
              <label className="space-y-1 flex-1">
                <span className="text-secondary">M (0-25)</span>
                <input type="number" min={0} max={25} value={newM} onChange={(e) => setNewM(Number(e.target.value))} className="w-full min-h-[40px] px-2 py-1.5 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums" />
              </label>
              <button
                type="button"
                onClick={() => {
                  setShowAddForm(false);
                  setFormError(null);
                }}
                className="min-h-[40px] px-3 py-1.5 rounded bg-elevated border border-subtle text-secondary hover:text-primary font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
              >
                取消
              </button>
              <button type="submit" className="min-h-[40px] px-3 py-1.5 rounded bg-emerald-500 text-slate-950 font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]">
                新增
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <div className="p-3.5 rounded-xl bg-surface border border-subtle">
          <div className="text-secondary">台股主動持倉總市值</div>
          <div className="text-xl font-bold font-mono tabular-nums text-primary mt-1">
            {formatTwd(totalValue)}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-surface border border-subtle">
          <div className="text-secondary">建議賣出／減碼總金額</div>
          <div className="text-xl font-bold font-mono tabular-nums text-amber-400 mt-1">
            {formatTwd(decisions.reduce((acc, d) => acc + d.decision.estimatedProceeds, 0))}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-surface border border-subtle">
          <div className="text-secondary">預估台股總摩擦稅費</div>
          <div className="text-xl font-bold font-mono tabular-nums text-rose-400 mt-1">
            {formatTwd(decisions.reduce((acc, d) => acc + d.decision.estimatedFrictionCost, 0))}
          </div>
        </div>
      </div>

      {/* Empty State Guidance */}
      {decisions.length === 0 && (
        <div className="p-6 rounded-xl bg-surface border border-dashed border-subtle text-center space-y-2">
          <div className="text-sm font-semibold text-primary">尚未建立個人台股／ETF 持倉</div>
          <p className="text-xs text-secondary max-w-md mx-auto leading-relaxed">
            點擊上方「＋ 新增台股持倉」並輸入代號（如 <span className="font-mono text-primary">2330</span>、<span className="font-mono text-primary">0050</span>），系統將自動帶入即時報價、量化評級與防線監控，並依資產類別自動套用台股分軌證交稅。
          </p>
        </div>
      )}

      {/* Holding Diagnostic Cards */}
      <div className="space-y-4">
        {decisions.map(({ holding, decision }) => {
          const pnlPct =
            holding.costPrice > 0
              ? ((holding.currentPrice - holding.costPrice) / holding.costPrice) * 100
              : 0;
          return (
            <div key={holding.id} className="p-4 rounded-xl bg-surface border border-subtle space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-subtle">
                <div className="flex flex-wrap items-center gap-2">
                  <PriorityBadge priority={decision.primaryPriority} />
                  <span className="font-mono text-base font-bold text-primary">{holding.symbol}</span>
                  <span className="text-sm text-secondary">{holding.name}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-elevated text-secondary">
                    {getProfileLabel(holding.valuationProfile)}
                  </span>
                  <GradeBadge
                    grade={
                      holding.financialRating?.finalGrade ??
                      holding.cyclicalRating?.finalGrade ??
                      holding.currentRating.finalGrade
                    }
                  />
                </div>
                <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
                  <span className="text-secondary">{formatTwLots(holding.shares)}</span>
                  <span className="text-muted">權重 {decision.positionWeightPct.toFixed(1)}%</span>
                  <span className={pnlPct >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                    {pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(1)}%
                  </span>
                  <button
                    type="button"
                    aria-label={`移除持倉 ${holding.symbol}`}
                    onClick={() => removeHolding(holding.id)}
                    className="p-1.5 rounded hover:bg-rose-500/20 text-secondary hover:text-rose-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
                <label className="space-y-1">
                  <span className="text-secondary">成本價</span>
                  <input
                    type="number"
                    step="0.5"
                    min={0.01}
                    value={holding.costPrice}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v > 0 && v <= 1e7) {
                        updateHolding(holding.id, { costPrice: v });
                      }
                    }}
                    className="w-full min-h-[38px] px-2 py-1 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-secondary">現價</span>
                  <input
                    type="number"
                    step="0.5"
                    min={0.01}
                    value={holding.currentPrice}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v > 0 && v <= 1e7) {
                        updateHolding(holding.id, { currentPrice: v });
                      }
                    }}
                    className="w-full min-h-[38px] px-2 py-1 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-secondary">股數</span>
                  <input
                    type="number"
                    step={100}
                    min={1}
                    value={holding.shares}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v > 0 && v <= 1e9) {
                        updateHolding(holding.id, { shares: v });
                      }
                    }}
                    className="w-full min-h-[38px] px-2 py-1 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-secondary">20日 ATR</span>
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    value={holding.atr20}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v >= 0 && v <= 1e6) {
                        updateHolding(holding.id, { atr20: v });
                      }
                    }}
                    className="w-full min-h-[38px] px-2 py-1 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-secondary">破 200MA 天數</span>
                  <input
                    type="number"
                    min={0}
                    value={holding.daysBelow200Ma}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v >= 0 && v <= 10000) {
                        updateHolding(holding.id, { daysBelow200Ma: Math.floor(v) });
                      }
                    }}
                    className="w-full min-h-[38px] px-2 py-1 rounded bg-elevated border border-subtle text-primary font-mono tabular-nums"
                  />
                </label>
                <label className="flex items-end pb-1.5 gap-1.5 text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={holding.moatPermanentlyBroken}
                    onChange={(e) => updateHolding(holding.id, { moatPermanentlyBroken: e.target.checked })}
                    className="accent-rose-500"
                  />
                  護城河永久證偽
                </label>
              </div>

              <div className="p-3 rounded-lg bg-elevated border border-subtle space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-primary">{decision.actionLabel}</span>
                  <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-secondary">
                    <span>建議賣出：{formatTwLots(decision.recommendedSellShares)} ({decision.recommendedSellPct}%)</span>
                    <span>摩擦稅費：{formatTwd(decision.estimatedFrictionCost)}</span>
                    {decision.trailingStopPrice !== undefined && (
                      <span className="text-fuchsia-400">移動停利價：{decision.trailingStopPrice} 元</span>
                    )}
                    {decision.portfolioLossImpactPct > 0 && (
                      <span className="text-rose-400">虧損衝擊：-{decision.portfolioLossImpactPct.toFixed(2)}%</span>
                    )}
                  </div>
                </div>
                <p className="text-secondary leading-relaxed">{decision.actionDetail}</p>

                {decision.triggeredSignals.length > 1 && (
                  <div className="pt-2 border-t border-subtle space-y-1">
                    <div className="text-[11px] font-semibold text-amber-400 flex items-center gap-1">
                      <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                      次要觸發訊號：
                    </div>
                    {decision.triggeredSignals.slice(1).map((sig, i) => (
                      <div key={i} className="text-[11px] text-secondary">
                        • [{sig.priority}] {sig.title} — {sig.detail}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
