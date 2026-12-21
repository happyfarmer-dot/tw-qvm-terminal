import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Download,
  Menu,
  Moon,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { evaluateRegimeSuggestion } from '../engine/ratingAndRegime';
import { getRiskProfilePolicy, getStockWeightsForRiskAndRegime } from '../engine/riskProfile';
import type { RiskProfile } from '../engine/types';
import {
  exportTwBackupJson,
  MAX_BACKUP_FILE_BYTES,
  parseTwBackupJson,
} from '../services/storage';
import { useTwQuantStore } from '../store/useTwQuantStore';

const MethodologyManualModal = lazy(() =>
  import('./MethodologyManualModal').then((m) => ({ default: m.MethodologyManualModal }))
);

const SEARCH_LISTBOX_ID = 'global-stock-search-listbox';

export const TopControlBar: React.FC<{ onToggleSidebar: () => void }> = ({ onToggleSidebar }) => {
  const {
    theme,
    toggleTheme,
    manifest,
    dataLoading,
    regime,
    riskProfile,
    benchmark,
    universe,
    loadStaticData,
    setRegime,
    setRiskProfile,
    loadCandidateIntoScorecard,
    getPersistedSnapshot,
    loadSnapshot,
    resetPersonalData,
  } = useTwQuantStore(
    useShallow((s) => ({
      theme: s.theme,
      toggleTheme: s.toggleTheme,
      manifest: s.manifest,
      dataLoading: s.dataLoading,
      regime: s.regime,
      riskProfile: s.riskProfile,
      benchmark: s.benchmark,
      universe: s.universe,
      loadStaticData: s.loadStaticData,
      setRegime: s.setRegime,
      setRiskProfile: s.setRiskProfile,
      loadCandidateIntoScorecard: s.loadCandidateIntoScorecard,
      getPersistedSnapshot: s.getPersistedSnapshot,
      loadSnapshot: s.loadSnapshot,
      resetPersonalData: s.resetPersonalData,
    }))
  );

  const [showRegimePanel, setShowRegimePanel] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [activeOptionIdx, setActiveOptionIdx] = useState<number>(-1);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [riskNotice, setRiskNotice] = useState<RiskProfile | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const manualTriggerRef = useRef<HTMLButtonElement>(null);
  const riskTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const regimeEval = evaluateRegimeSuggestion(benchmark, regime);
  const policy = getRiskProfilePolicy(riskProfile);
  const stockW4 = getStockWeightsForRiskAndRegime(riskProfile, regime);

  const showTransientFeedback = (msg: string) => {
    setFeedback(msg);
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback(null);
    }, 3000);
  };

  const handleSelectRiskProfile = (next: RiskProfile) => {
    setRiskProfile(next);
    setRiskNotice(next);
    if (riskTimerRef.current) clearTimeout(riskTimerRef.current);
    riskTimerRef.current = setTimeout(() => {
      riskTimerRef.current = null;
      setRiskNotice(null);
    }, 6500);
  };

  useEffect(() => {
    return () => {
      if (riskTimerRef.current) clearTimeout(riskTimerRef.current);
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    };
  }, []);

  // 按 "/" 快捷鍵聚焦全域搜尋框
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        setSearchFocused(false);
        setActiveOptionIdx(-1);
        setShowToolsMenu(false);
        setShowRegimePanel(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const searchResults = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return [];
    return universe
      .filter(
        (s) =>
          s.symbol.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.sector.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [universe, searchTerm]);

  const isDropdownOpen = searchFocused && searchResults.length > 0;

  useEffect(() => {
    setActiveOptionIdx(-1);
  }, [searchTerm]);

  const selectSearchCandidate = (idx: number) => {
    const item = searchResults[idx];
    if (!item) return;
    loadCandidateIntoScorecard(item, item.recommendedProfile);
    setSearchTerm('');
    setSearchFocused(false);
    setActiveOptionIdx(-1);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isDropdownOpen) {
      if (e.key === 'Escape') {
        setSearchFocused(false);
        searchInputRef.current?.blur();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveOptionIdx((prev) => (prev + 1) % searchResults.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveOptionIdx((prev) => (prev <= 0 ? searchResults.length - 1 : prev - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      selectSearchCandidate(activeOptionIdx >= 0 ? activeOptionIdx : 0);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSearchFocused(false);
      setActiveOptionIdx(-1);
    }
  };

  const handleExportBackup = () => {
    const json = exportTwBackupJson(getPersistedSnapshot());
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tw-qvm-personal-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setShowToolsMenu(false);
    showTransientFeedback('已匯出個人帳本與監理覆寫 JSON');
  };

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setShowToolsMenu(false);
    if (!file) return;
    if (file.size > MAX_BACKUP_FILE_BYTES) {
      showTransientFeedback('匯入失敗：JSON 檔案超過 5 MB 上限');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => {
      showTransientFeedback('讀取備份檔案時發生錯誤，請確認檔案權限或格式');
    };
    reader.onload = () => {
      const parsed = parseTwBackupJson(String(reader.result ?? ''));
      if (parsed) {
        loadSnapshot(parsed);
        showTransientFeedback('個人帳本與監理覆寫還原成功');
      } else {
        showTransientFeedback('JSON 格式或欄位驗證失敗，已拒絕匯入');
      }
    };
    reader.readAsText(file);
  };

  const taiexCloseText =
    manifest?.regime.indexClose != null
      ? manifest.regime.indexClose.toLocaleString('en-US', { maximumFractionDigits: 0 })
      : '—';

  const riskOptions: { id: RiskProfile; label: string }[] = [
    { id: 'CONSERVATIVE', label: '保守收息' },
    { id: 'BALANCED', label: '穩健複利' },
    { id: 'GROWTH', label: '積極成長' },
  ];

  return (
    <header className="sticky top-0 z-30 bg-surface/95 backdrop-blur border-b border-subtle no-print">
      <div className="min-h-[56px] px-3 sm:px-5 py-1.5 flex items-center justify-between gap-2 sm:gap-3">
        {/* Left: Sidebar toggle + Global Instant Search */}
        <div className="flex items-center gap-2 flex-1 min-w-0 max-w-md">
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label="收合或展開側邊欄"
            className="hidden md:inline-flex min-h-[38px] min-w-[38px] items-center justify-center p-1.5 rounded-lg bg-elevated hover:opacity-85 text-secondary border border-subtle transition shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] focus-visible:ring-offset-1"
            title="收合／展開側邊欄"
          >
            <Menu className="w-4 h-4" aria-hidden="true" />
          </button>

          <div className="relative flex-1 min-w-0 sm:min-w-[180px]">
            <Search
              aria-hidden="true"
              className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            />
            <input
              ref={searchInputRef}
              type="text"
              role="combobox"
              aria-label="搜尋台股代號、名稱或產業"
              aria-autocomplete="list"
              aria-expanded={isDropdownOpen}
              aria-controls={SEARCH_LISTBOX_ID}
              aria-activedescendant={
                activeOptionIdx >= 0 && searchResults[activeOptionIdx]
                  ? `search-opt-${searchResults[activeOptionIdx].id}`
                  : undefined
              }
              value={searchTerm}
              onFocus={() => {
                if (blurTimerRef.current) {
                  clearTimeout(blurTimerRef.current);
                  blurTimerRef.current = null;
                }
                setSearchFocused(true);
              }}
              onBlur={() => {
                if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
                blurTimerRef.current = setTimeout(() => {
                  blurTimerRef.current = null;
                  setSearchFocused(false);
                }, 180);
              }}
              onKeyDown={handleSearchKeyDown}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="搜尋代號或名稱..."
              className="w-full min-h-[44px] sm:min-h-[38px] h-9 pl-8 pr-3 xl:pr-8 text-xs rounded-lg bg-elevated border border-subtle text-primary placeholder:text-muted focus:outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] transition"
            />
            <span
              aria-hidden="true"
              className="hidden xl:inline-flex items-center justify-center absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-xs font-mono text-muted border border-subtle rounded pointer-events-none"
            >
              /
            </span>

            {isDropdownOpen && (
              <div
                id={SEARCH_LISTBOX_ID}
                role="listbox"
                aria-label="搜尋建議清單"
                className="absolute left-0 right-0 top-11 z-40 rounded-xl bg-surface border border-subtle shadow-xl overflow-hidden divide-y divide-slate-800/40"
              >
                {searchResults.map((s, idx) => {
                  const isActive = idx === activeOptionIdx;
                  return (
                    <button
                      key={s.id}
                      id={`search-opt-${s.id}`}
                      role="option"
                      aria-selected={isActive}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectSearchCandidate(idx);
                      }}
                      onMouseEnter={() => setActiveOptionIdx(idx)}
                      className={`w-full min-h-[44px] px-3 py-2 flex items-center justify-between gap-2 text-left text-xs transition ${
                        isActive ? 'bg-elevated' : 'hover:bg-elevated'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-bold text-primary">{s.symbol}</span>
                        <span className="text-primary truncate">{s.name}</span>
                        <span className="text-muted truncate hidden sm:inline">{s.sector}</span>
                      </div>
                      <span className="font-mono tabular-nums text-secondary shrink-0">
                        NT$ {s.price.toFixed(s.price < 50 ? 2 : 1)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Center: Risk Profile 3-Way Segmented Control */}
        <div
          className="hidden lg:inline-flex items-center rounded-lg bg-elevated p-0.5 border border-subtle shrink-0"
          role="group"
          aria-label="風險屬性切換"
          title={`${policy.label}｜權重 Q${stockW4.wQ}/V${stockW4.wV}/C${stockW4.wC}/M${stockW4.wM}`}
        >
          {riskOptions.map((opt) => {
            const active = riskProfile === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectRiskProfile(opt.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] ${
                  active ? 'shadow-sm' : 'text-secondary hover:text-primary'
                }`}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--accent-brand-soft)',
                        color: 'var(--accent-brand)',
                      }
                    : undefined
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Right: Regime Lamp + Theme Toggle + Tools Popover */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            aria-expanded={showRegimePanel}
            onClick={() => {
              setShowRegimePanel((v) => !v);
              setShowToolsMenu(false);
            }}
            className="min-h-[44px] sm:min-h-[38px] h-9 px-2.5 rounded-lg border border-subtle bg-elevated hover:opacity-90 text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
            title="展開大盤體制與四因子權重面板"
          >
            {regime === 'DEFENSIVE' ? (
              <ShieldAlert aria-hidden="true" className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--semantic-warn)' }} />
            ) : (
              <ShieldCheck aria-hidden="true" className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--semantic-safe)' }} />
            )}
            <span
              className="font-semibold"
              style={{ color: regime === 'DEFENSIVE' ? 'var(--semantic-warn)' : 'var(--semantic-safe)' }}
            >
              {regime === 'DEFENSIVE' ? '避險' : '正常'}
            </span>
            {regimeEval.shouldPromptSwitch && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-bold"
                style={{
                  backgroundColor: 'rgba(245, 158, 11, 0.2)',
                  color: 'var(--semantic-warn)',
                }}
                title={`系統建議體制為「${regimeEval.suggestedRegime === 'DEFENSIVE' ? '避險' : '正常'}」，目前為手動覆寫狀態`}
              >
                手動覆寫
              </span>
            )}
            <span className="hidden xl:inline text-muted">｜</span>
            <span className="hidden xl:inline font-mono tabular-nums text-secondary">
              TAIEX {taiexCloseText}
            </span>
          </button>

          {/* Standalone Manual Button */}
          <button
            ref={manualTriggerRef}
            type="button"
            onClick={() => {
              setShowManual(true);
              setShowToolsMenu(false);
              setShowRegimePanel(false);
            }}
            className="min-h-[44px] sm:min-h-[38px] h-9 px-2.5 rounded-lg border border-subtle bg-elevated hover:opacity-90 flex items-center gap-1.5 text-xs font-medium text-primary transition whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
            title="開啟 TW-QVM v3.4 評分方法論說明書"
            aria-label="開啟評分方法論說明書"
          >
            <BookOpen aria-hidden="true" className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-brand)' }} />
            <span className="hidden lg:inline">說明書</span>
          </button>

          {/* Dark / Light Theme Toggle */}
          <button
            type="button"
            onClick={toggleTheme}
            className="min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] h-9 w-9 rounded-lg border border-subtle bg-elevated hover:opacity-90 flex items-center justify-center text-secondary hover:text-primary transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
            title={theme === 'dark' ? '切換日間白底報表' : '切換深色終端'}
            aria-label={theme === 'dark' ? '切換日間白底報表' : '切換深色終端'}
          >
            {theme === 'dark' ? (
              <Sun aria-hidden="true" className="w-4 h-4" style={{ color: 'var(--accent-brand)' }} />
            ) : (
              <Moon aria-hidden="true" className="w-4 h-4" style={{ color: 'var(--accent-brand)' }} />
            )}
          </button>

          {/* Tools Menu Popover */}
          <div className="relative">
            <button
              type="button"
              aria-expanded={showToolsMenu}
              aria-label="開啟工具選單"
              onClick={() => {
                setShowToolsMenu((v) => !v);
                setShowRegimePanel(false);
              }}
              className="min-h-[44px] sm:min-h-[38px] h-9 px-2.5 rounded-lg border border-subtle bg-elevated hover:opacity-90 text-secondary hover:text-primary flex items-center gap-1 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
              title="工具選單（重載數據、備份還原）"
            >
              <MoreHorizontal aria-hidden="true" className="w-4 h-4" />
              <span className="hidden lg:inline">工具</span>
            </button>

            {showToolsMenu && (
              <div className="absolute right-0 top-12 z-40 w-56 rounded-xl bg-surface border border-subtle shadow-xl p-1.5 space-y-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setShowManual(true);
                    setShowToolsMenu(false);
                  }}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg hover:bg-elevated text-primary flex items-center gap-2 text-left font-semibold"
                >
                  <BookOpen aria-hidden="true" className="w-3.5 h-3.5" style={{ color: 'var(--accent-brand)' }} />
                  評分系統說明書
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void loadStaticData();
                    setShowToolsMenu(false);
                  }}
                  disabled={dataLoading}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg hover:bg-elevated text-secondary hover:text-primary flex items-center gap-2 text-left"
                >
                  <RefreshCw aria-hidden="true" className={`w-3.5 h-3.5 ${dataLoading ? 'animate-spin' : ''}`} />
                  重新載入最新數據 ({universe.length} 檔)
                </button>
                <div className="my-1 border-t border-subtle" />
                <button
                  type="button"
                  onClick={handleExportBackup}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg hover:bg-elevated text-secondary hover:text-primary flex items-center gap-2 text-left"
                >
                  <Download aria-hidden="true" className="w-3.5 h-3.5" />
                  匯出個人備份 JSON
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg hover:bg-elevated text-secondary hover:text-primary flex items-center gap-2 text-left"
                >
                  <Upload aria-hidden="true" className="w-3.5 h-3.5" />
                  匯入還原 JSON
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (
                      window.confirm('確定要清空本機所有個人持倉、監理覆寫與設定並還原為出廠預設？此操作無法復原。')
                    ) {
                      resetPersonalData();
                    }
                    setShowToolsMenu(false);
                  }}
                  className="w-full min-h-[40px] px-3 py-2 rounded-lg hover:bg-elevated flex items-center gap-2 text-left"
                  style={{ color: 'var(--semantic-danger)' }}
                >
                  <RotateCcw aria-hidden="true" className="w-3.5 h-3.5" />
                  重設本機個人資料
                </button>
              </div>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            aria-label="匯入個人備份 JSON 檔案"
            accept="application/json"
            onChange={handleImportBackup}
            className="hidden"
          />
        </div>
      </div>

      {/* Mobile / Tablet Risk Profile Bar */}
      <div className="lg:hidden px-3 pb-2 flex items-center justify-center">
        <div
          role="group"
          aria-label="行動版風險屬性切換"
          className="inline-flex items-center rounded-lg bg-elevated p-0.5 border border-subtle w-full max-w-sm"
        >
          {riskOptions.map((opt) => {
            const active = riskProfile === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectRiskProfile(opt.id)}
                className="flex-1 min-h-[40px] py-1 text-xs font-semibold rounded-md transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--accent-brand-soft)',
                        color: 'var(--accent-brand)',
                      }
                    : { color: 'var(--text-secondary)' }
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Regime & Weights Drawer */}
      {showRegimePanel && (
        <div className="px-4 sm:px-5 py-3 border-t border-subtle bg-elevated text-xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
              <span className="font-semibold text-primary">
                四因子即時權重：Q{stockW4.wQ} / V{stockW4.wV} / C{stockW4.wC} / M{stockW4.wM}
              </span>
              {manifest?.regime.ma200 && (
                <span className="text-secondary">
                  200MA：{manifest.regime.ma200.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                </span>
              )}
              {manifest?.regime.annualizedVol20dPct != null && (
                <span className="text-secondary">
                  20D 波動：{manifest.regime.annualizedVol20dPct.toFixed(1)}%
                </span>
              )}
            </div>
            <div className="inline-flex rounded-lg bg-surface p-0.5 border border-subtle">
              <button
                type="button"
                onClick={() => setRegime('NORMAL')}
                className="min-h-[36px] px-2.5 py-1 rounded-md font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
                style={
                  regime === 'NORMAL'
                    ? { backgroundColor: 'var(--accent-brand-soft)', color: 'var(--accent-brand)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                正常行情（一般）
              </button>
              <button
                type="button"
                onClick={() => setRegime('DEFENSIVE')}
                className="min-h-[36px] px-2.5 py-1 rounded-md font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
                style={
                  regime === 'DEFENSIVE'
                    ? { backgroundColor: 'var(--accent-brand-soft)', color: 'var(--accent-brand)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                大盤轉弱（避險）
              </button>
            </div>
          </div>
          {regimeEval.reasons.length > 0 && (
            <div className="text-secondary">
              判定依據：{regimeEval.reasons.join('・')}
            </div>
          )}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className="px-4 py-1.5 text-xs font-medium border-t border-subtle"
          style={{ backgroundColor: 'var(--accent-brand-soft)', color: 'var(--accent-brand)' }}
        >
          {feedback}
        </div>
      )}

      {showManual && (
        <Suspense fallback={null}>
          <MethodologyManualModal
            open={showManual}
            onClose={() => {
              setShowManual(false);
              manualTriggerRef.current?.focus();
            }}
          />
        </Suspense>
      )}

      {riskNotice &&
        (() => {
          const p = getRiskProfilePolicy(riskNotice);
          const w = getStockWeightsForRiskAndRegime(riskNotice, regime);
          const alloc = p.targetAllocation;
          return createPortal(
            <div className="fixed bottom-16 md:bottom-5 right-3 left-3 sm:left-auto sm:w-96 z-[95] pointer-events-auto">
              <div
                className="rounded-xl bg-surface border shadow-2xl p-3.5 space-y-2 text-xs text-primary"
                style={{ borderColor: 'var(--accent-brand)' }}
                role="status"
                aria-live="polite"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span
                      className="inline-block font-semibold px-1.5 py-0.5 rounded mr-1.5"
                      style={{
                        backgroundColor: 'var(--accent-brand-soft)',
                        color: 'var(--accent-brand)',
                      }}
                    >
                      已切換屬性
                    </span>
                    <span className="font-bold text-primary">{p.shortLabel}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRiskNotice(null)}
                    aria-label="關閉提示"
                    className="p-0.5 rounded text-muted hover:text-primary transition"
                  >
                    <X aria-hidden="true" className="w-4 h-4" />
                  </button>
                </div>
                <div className="space-y-1 text-secondary leading-relaxed">
                  <div className="font-mono tabular-nums">
                    • 四因子權重：<strong className="text-primary">Q{w.wQ} / V{w.wV} / C{w.wC} / M{w.wM}</strong>
                  </div>
                  <div className="font-mono tabular-nums">
                    • 四大桶預算：<strong className="text-primary">債{alloc.bondEtfPct}%｜市{alloc.marketFactorEtfPct}%｜息{alloc.highDivEtfPct}%｜股{alloc.individualStockPct}%</strong>
                  </div>
                  <div>
                    • 出場紀律：<strong className="text-primary">ETF 免技術停損</strong>；個股{' '}
                    {p.stockTechnicalStopEnabled
                      ? `P0–P4 雙重防線（P2 < ${p.p2EliminationScore}）`
                      : `僅基本面 P0/P1（P2 < ${p.p2EliminationScore}）`}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          );
        })()}
    </header>
  );
};
