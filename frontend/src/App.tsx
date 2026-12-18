import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  Activity,
  Briefcase,
  ClipboardCheck,
  Filter,
  LayoutDashboard,
  PieChart,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { TopControlBar } from './components/TopControlBar';
import { useTwQuantStore, type NavTab } from './store/useTwQuantStore';

const DashboardView = lazy(() =>
  import('./components/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const StockHealthReportView = lazy(() =>
  import('./components/StockHealthReportView').then((m) => ({ default: m.StockHealthReportView }))
);
const ScreenerView = lazy(() =>
  import('./components/ScreenerView').then((m) => ({ default: m.ScreenerView }))
);
const PortfolioView = lazy(() =>
  import('./components/PortfolioView').then((m) => ({ default: m.PortfolioView }))
);
const SizerView = lazy(() =>
  import('./components/SizerView').then((m) => ({ default: m.SizerView }))
);

const NAV_ITEMS: { id: NavTab; label: string; shortLabel: string; icon: React.ReactNode }[] = [
  { id: 'dashboard', label: '選股總覽首頁', shortLabel: '總覽', icon: <LayoutDashboard className="w-4 h-4" aria-hidden="true" /> },
  { id: 'scorecard', label: '個股深度健檢書', shortLabel: '健檢', icon: <ClipboardCheck className="w-4 h-4" aria-hidden="true" /> },
  { id: 'screener', label: '台股分類搜尋池', shortLabel: '篩選', icon: <Filter className="w-4 h-4" aria-hidden="true" /> },
  { id: 'portfolio', label: '持倉監控與出場', shortLabel: '持倉', icon: <Briefcase className="w-4 h-4" aria-hidden="true" /> },
  { id: 'sizer', label: '資金與張數試算', shortLabel: '試算', icon: <PieChart className="w-4 h-4" aria-hidden="true" /> },
];

const ViewSkeleton: React.FC = () => (
  <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="載入頁面中">
    <div className="h-11 rounded-xl bg-surface border border-subtle" />
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="h-44 rounded-xl bg-surface border border-subtle" />
      ))}
    </div>
  </div>
);

export function App() {
  const { activeTab, setActiveTab, loadStaticData, updatedAtTaipei } = useTwQuantStore(
    useShallow((s) => ({
      activeTab: s.activeTab,
      setActiveTab: s.setActiveTab,
      loadStaticData: s.loadStaticData,
      updatedAtTaipei: s.manifest?.updatedAtTaipei,
    }))
  );
  // 平板寬度 (768–1023px) 預設收合側邊欄以保留充裕主內容空間；桌機 (>= 1024px) 預設展開
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    void loadStaticData();
  }, [loadStaticData]);

  return (
    <div className="min-h-screen bg-canvas text-primary flex overflow-x-hidden">
      <aside
        aria-label="主功能側邊導覽"
        className={`hidden md:flex ${
          sidebarOpen ? 'w-56' : 'w-16'
        } shrink-0 bg-surface border-r border-subtle flex-col transition-all duration-200 no-print`}
      >
        <div className="h-14 px-4 border-b border-subtle flex items-center gap-2.5 overflow-hidden">
          <div
            className="w-7 h-7 rounded-md flex items-center justify-center shrink-0 font-mono text-xs font-bold tracking-tighter border"
            style={{
              backgroundColor: 'var(--accent-brand-soft)',
              borderColor: 'var(--accent-brand)',
              color: 'var(--accent-brand)',
            }}
          >
            QV
          </div>
          {sidebarOpen && (
            <div className="min-w-0">
              <div className="text-sm font-bold tracking-tight text-primary truncate">
                TW-QVM Desk
              </div>
              <div className="text-xs font-mono text-muted truncate">v3.2b Quant</div>
            </div>
          )}
        </div>

        <nav className="flex-1 p-2 space-y-1" aria-label="主要頁籤">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`relative w-full min-h-[44px] px-3 py-2.5 rounded-lg flex items-center gap-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)] focus-visible:ring-offset-1 ${
                  active
                    ? 'text-primary font-semibold'
                    : 'text-secondary hover:bg-elevated hover:text-primary'
                }`}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--accent-brand-soft)',
                        color: 'var(--accent-brand)',
                      }
                    : undefined
                }
                title={item.label}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r"
                    style={{ backgroundColor: 'var(--accent-brand)' }}
                  />
                )}
                <span className="shrink-0">{item.icon}</span>
                {sidebarOpen && <span className="text-xs truncate">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-subtle text-xs text-muted flex items-center gap-2">
          <Activity
            aria-hidden="true"
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: 'var(--semantic-safe)' }}
          />
          {sidebarOpen && (
            <span className="truncate font-mono tabular-nums">
              {updatedAtTaipei ?? '數據同步中'}
            </span>
          )}
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col pb-16 md:pb-0">
        <TopControlBar onToggleSidebar={() => setSidebarOpen((v) => !v)} />

        <main className="flex-1 p-3 sm:p-5 md:p-6 max-w-[1440px] w-full mx-auto">
          <Suspense fallback={<ViewSkeleton />}>
            {activeTab === 'dashboard' && <DashboardView />}
            {activeTab === 'scorecard' && (
              <StockHealthReportView onBackToSearch={() => setActiveTab('dashboard')} />
            )}
            {activeTab === 'screener' && <ScreenerView />}
            {activeTab === 'portfolio' && <PortfolioView />}
            {activeTab === 'sizer' && <SizerView />}
          </Suspense>
        </main>

        {/* 手機版底部導覽列：固定短標籤＋44px 最小觸控高度 */}
        <nav
          aria-label="行動版主導覽"
          className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-surface/95 backdrop-blur border-t border-subtle grid grid-cols-5 py-1 px-1 no-print"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className="min-h-[44px] flex flex-col items-center justify-center py-1 rounded-lg text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
                style={{
                  color: active ? 'var(--accent-brand)' : 'var(--text-secondary)',
                }}
              >
                {item.icon}
                <span className="mt-0.5">{item.shortLabel}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

export default App;
