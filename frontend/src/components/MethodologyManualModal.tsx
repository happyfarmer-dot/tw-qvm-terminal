import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Compass,
  FlaskConical,
  Layers,
  ShieldCheck,
  Sliders,
  X,
} from 'lucide-react';
import { RISK_PROFILE_POLICIES } from '../engine/riskProfile';
import { useTwQuantStore } from '../store/useTwQuantStore';

type ManualSection = 'guide' | 'philosophy' | 'factors' | 'industries' | 'risk' | 'evidence' | 'limits';

const SECTIONS: { id: ManualSection; label: string; icon: React.ReactNode }[] = [
  { id: 'guide', label: '零、操作與按鍵完整指南', icon: <Compass className="w-3.5 h-3.5" /> },
  { id: 'philosophy', label: '一、核心哲學與防雷閘門', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
  { id: 'factors', label: '二、評分公式與算分實例', icon: <FlaskConical className="w-3.5 h-3.5" /> },
  { id: 'industries', label: '三、八大行業與 ETF 分軌', icon: <Layers className="w-3.5 h-3.5" /> },
  { id: 'risk', label: '四、風險屬性與出場紀律', icon: <Sliders className="w-3.5 h-3.5" /> },
  { id: 'evidence', label: '五、實證回測與統計檢定', icon: <BarChart3 className="w-3.5 h-3.5" /> },
  { id: 'limits', label: '六、誠實邊界與使用 SOP', icon: <AlertTriangle className="w-3.5 h-3.5" /> },
];

export interface MethodologyManualModalProps {
  open: boolean;
  onClose: () => void;
}

export const MethodologyManualModal: React.FC<MethodologyManualModalProps> = ({ open, onClose }) => {
  const { backtestSummary, riskProfile } = useTwQuantStore();
  const [section, setSection] = useState<ManualSection>('guide');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="TW-QVM v2.1 評分系統方法論說明書"
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] bg-[#0b111e] border border-slate-700/90 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-3 bg-[#0f172a]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 flex items-center justify-center shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-100 truncate">
                TW-QVM v2.1 評分系統說明書暨量化方法論白皮書
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                設計第一性原理・學界實證文獻依據・八大產業分軌・392 檔台股 73 個月 PIT 統計檢定
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition"
            title="關閉說明書 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Section Tabs */}
        <div className="px-4 sm:px-6 py-2.5 border-b border-slate-800 bg-[#0b111e] flex flex-wrap gap-1.5">
          {SECTIONS.map((s) => {
            const active = section === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setSection(s.id)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition border ${
                  active
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                    : 'bg-slate-900/80 text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                {s.icon}
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5 text-xs sm:text-[13px] leading-relaxed text-slate-300">
          {section === 'guide' && (
            <div className="space-y-5">
              {/* Quick 4-step workflow */}
              <div className="p-4 rounded-xl bg-cyan-500/10 border border-cyan-500/30 space-y-2.5">
                <h3 className="text-sm font-bold text-cyan-200">
                  🚀 新手 4 步驟快速上手流程
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                  <div className="p-3 rounded-lg bg-slate-900/90 border border-slate-800 space-y-1">
                    <div className="font-bold text-emerald-300">Step 1｜選風險屬性</div>
                    <p className="text-slate-300">
                      在最上方選擇「保守收息 / 穩健複利 / 積極成長」，系統立即重算所有個股與 ETF 的即時分數與排序。
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-900/90 border border-slate-800 space-y-1">
                    <div className="font-bold text-amber-300">Step 2｜確認常態／防禦</div>
                    <p className="text-slate-300">
                      系統已依加權指數自動判讀大盤體制；若見紅色提醒建議切「防禦」，代表大盤跌破 200 日線或回撤 &gt; 15%。
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-900/90 border border-slate-800 space-y-1">
                    <div className="font-bold text-cyan-300">Step 3｜篩選 A / B 級標的</div>
                    <p className="text-slate-300">
                      在首頁用「全部 / ETF / 個股」快速篩選，或進「全清單篩選比較」挑選 A、B 級並點擊看《深度健檢報告書》。
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-900/90 border border-slate-800 space-y-1">
                    <div className="font-bold text-violet-300">Step 4｜試算部位與追蹤</div>
                    <p className="text-slate-300">
                      勾選心儀標的進「部位資金試算」算張數／零股與首倉比例，買進後登錄至「我的持倉」追蹤季報與出場紀律。
                    </p>
                  </div>
                </div>
              </div>

              {/* Plain-language FAQ for the 2 most asked controls */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/35 space-y-2">
                  <h3 className="text-sm font-bold text-emerald-300">
                    Q1：切換「風險屬性」對什麼有影響？會改變推薦的股票嗎？
                  </h3>
                  <p className="text-xs text-slate-200">
                    <strong>答案：會！而且會同時連動 5 大核心環節：</strong>
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-xs text-slate-300">
                    <li>
                      <strong>直接改變推薦股票與 ETF 的分數與排序</strong>：例如「保守收息」拉高 <strong>Q 品質(40%)＋C 填息低波(25%)</strong>、壓低 M 動能(5%)，會把電信、高填息防禦股、美債／低波高息 ETF 推到最前面；「積極成長」把 <strong>M 動能拉高到 25%</strong>，會把高營收成長 AI／半導體龍頭與市值型 ETF 推到前排。
                    </li>
                    <li>
                      <strong>改變 ETF 三支柱權重</strong>：保守重低費＋高填息防禦；積極重 3 年含息複利 CAGR 與 Sortino。
                    </li>
                    <li>
                      <strong>改變目標股債配置建議</strong>：保守 40% 債券 ETF＋20% 個股；穩健 20% 債＋35% 個股；積極 10% 債＋55% 個股。
                    </li>
                    <li>
                      <strong>改變單股與單一產業上限</strong>：保守單股最高 8%（產業 22%）；積極可至 15%（產業 30%）。
                    </li>
                    <li>
                      <strong>改變個股停損與換股門檻</strong>：保守關閉個股技術停損（基本面破功才賣）；穩健／積極開啟個股 P1 停損防線；但所有屬性對 <strong>原型 ETF 皆絕不設技術停損</strong>。
                    </li>
                  </ul>
                </div>

                <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2">
                  <h3 className="text-sm font-bold text-amber-300">
                    Q2：「常態」跟「防禦」到底差別在哪？
                  </h3>
                  <p className="text-xs text-slate-200">
                    <strong>白話講：「常態」是正常多頭／盤整行情，「防禦」是大盤走空頭（加權指數連 5 日跌破 200 日線，或從高點回撤 &gt;= 15%）時的減速保護模式。</strong>
                  </p>
                  <div className="overflow-x-auto rounded-lg border border-amber-500/25">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-900/90 text-slate-300">
                        <tr>
                          <th className="py-1.5 px-2">比較項目</th>
                          <th className="py-1.5 px-2 text-emerald-300">常態模式 (NORMAL)</th>
                          <th className="py-1.5 px-2 text-amber-300">防禦模式 (DEFENSIVE)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 text-slate-300">
                        <tr>
                          <td className="py-1.5 px-2 font-semibold">代表市場狀態</td>
                          <td className="py-1.5 px-2">大盤在 200MA 上方，多頭或正常盤整</td>
                          <td className="py-1.5 px-2">大盤連 5 日破 200MA 或回撤 ≥ 15%</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 px-2 font-semibold">權重變化</td>
                          <td className="py-1.5 px-2">保留正常動能權重（如穩健 Q38/V30/C22/M10）</td>
                          <td className="py-1.5 px-2">砍半動能 M、加碼品質 Q 與安全邊際 V（Q42/V32/C21/M5）</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 px-2 font-semibold">首筆進場資金</td>
                          <td className="py-1.5 px-2 font-mono text-emerald-300">建議先打 45%–50% 首倉</td>
                          <td className="py-1.5 px-2 font-mono text-amber-300">縮減為 25%–30% 試單，保留 70% 現金分批接</td>
                        </tr>
                        <tr>
                          <td className="py-1.5 px-2 font-semibold">選股偏向</td>
                          <td className="py-1.5 px-2">兼顧獲利成長與營收動能</td>
                          <td className="py-1.5 px-2">優先推升低波高息、厚現金流、高填息抗跌股</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Top bar buttons manual */}
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-100">
                  一、頂部控制列（每顆按鍵功能與用途詳解）
                </h3>
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-900/90 text-slate-300">
                      <tr>
                        <th className="py-2 px-3 w-44">按鍵／控制項</th>
                        <th className="py-2 px-3">功能說明與使用時機</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">☰ 側邊欄收合鈕</td>
                        <td className="py-2 px-3">桌面版收合或展開左側功能選單，讓表格與健檢書有更寬廣的檢視空間。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-emerald-300">真實數據更新狀態列 ＋ ↻</td>
                        <td className="py-2 px-3">顯示目前資料庫最後更新時間（台北時間）、加權指數收盤點位與已收錄檔數（普通股＋ETF）。點擊右側 <strong>↻</strong> 可不重整瀏覽器直接拉取最新靜態 JSON 數據。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-cyan-300">風險屬性（保守收息／穩健複利／積極成長）</td>
                        <td className="py-2 px-3">全域核心開關。切換後<strong>立即重算</strong>全站每檔股票與 ETF 的即時評分、等級與排序，並同步更新目標股債比、單股上限與停損規則。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-amber-300">常態 ／ 防禦 切換鈕</td>
                        <td className="py-2 px-3">手動切換大盤體制。平常依系統自動偵測即可；若您預期景氣反轉想提前保守操作，也可手動按「防禦」觀察高抗跌標的與減碼首倉建議。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">體制與權重 (Q/V/C/M)</td>
                        <td className="py-2 px-3">展開大盤 200MA 診斷面板：可查看目前加權指數點位、200MA 乖離、高點回撤幅度，並可直接檢視目前套用的即時四因子權重。當大盤觸發空頭警報時，此按鈕會紅框閃爍提醒切換防禦。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-cyan-200">評分說明書</td>
                        <td className="py-2 px-3">開啟本份完整操作與量化方法論白皮書（按鍵教學、公式實例、八大產業分軌、392 檔台股 PIT 回測驗證）。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">PIT 季報日曆標籤</td>
                        <td className="py-2 px-3">顯示距離下一次台股法定財報公告截止日（3/31、5/15、8/14、11/14）還有幾天，提醒您按季覆核，避免每天看盤過度交易。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">匯出備份 ／ 匯入還原</td>
                        <td className="py-2 px-3">您的個人持倉、資金試算設定與人工覆核紀錄皆<strong>僅存於自己瀏覽器本機（100% 隱私免費無伺服器）</strong>。換電腦或換手機前按「匯出備份」下載 JSON，在新裝置按「匯入還原」即可無痛同步。</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-rose-300">重設個人資料</td>
                        <td className="py-2 px-3">一鍵清空本機瀏覽器中的自訂持倉與監理覆寫紀錄，恢復預設乾淨狀態（不影響公開市場真實數據）。</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Left Sidebar 5 views manual */}
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-100">
                  二、左側五大功能頁籤操作說明
                </h3>
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-900/90 text-slate-300">
                      <tr>
                        <th className="py-2 px-3 w-44">功能頁籤</th>
                        <th className="py-2 px-3">裡面有什麼？怎麼用最有效率？</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      <tr>
                        <td className="py-2 px-3 font-semibold text-emerald-300">1. 戰情總覽 (Dashboard)</td>
                        <td className="py-2 px-3">
                          一覽 392 檔台股真實 PIT 滾動勝率回測成績、快速搜尋卡片（支援「全部 / ETF / 個股」切換與關鍵字搜尋）、全市場 A–F 等級分佈圖、循環股過熱警報與持倉異常通知。點擊任一張卡片直接跳進《深度健檢報告書》。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-cyan-300">2. 全清單篩選比較 (Screener)</td>
                        <td className="py-2 px-3">
                          完整表格列出所有已收錄普通股與原型 ETF。可依「資產類型（市值ETF／高息ETF／債券ETF／金融／循環／標準股）」、「評級（A/B/C/D/F）」篩選，點擊表頭即時排序，並可勾選多檔加入「部位資金試算」。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-amber-300">3. 個股／ETF 深度健檢書 (Scorecard)</td>
                        <td className="py-2 px-3">
                          針對單一標的呈現完整 5 章節診斷：階段零防雷明細、各因子原始數據與同產業百分位、5 年真實填息率與「配老本」檢核、60 日法人籌碼與融資警示、以及對應您風險屬性的進出場紀律建議。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-violet-300">4. 部位資金試算 (Sizing)</td>
                        <td className="py-2 px-3">
                          輸入您的總投資本金（例如 100 萬），系統自動依「風險平價（低波多配、高波少配）」與您的「風險屬性上限（單股 8–15%、單一產業 22–30%）」計算每檔建議買進金額、張數／零股數，以及常態(50%)／防禦(30%) 首筆建倉金額。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-sky-300">5. 我的持倉與出場監控 (Holdings)</td>
                        <td className="py-2 px-3">
                          登錄您實際買進的成本價與股數，系統每日依最新收盤價與評分自動判斷 P0（防雷觸發必賣）、P1（個股破線停損／ETF 免停損左側提示）、P2（基本面評分淘汰）、P4（高評分換股）等優先級行動建議，且已精準納入台股 0.3% / 0.1% / 0% 證交稅成本。
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {section === 'philosophy' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-cyan-500/10 border border-cyan-500/30 space-y-2">
                <h3 className="text-sm font-bold text-cyan-200">
                  為什麼這套系統如此設計？（長期複利的數學第一性原理）
                </h3>
                <p>
                  多數選股工具的敗因不是「找不到會漲的股票」，而是犯了三個致命結構錯誤：
                  <strong className="text-slate-100"> (1) 用線性加權分數掩蓋財報地雷</strong>（踩到一次腰斬地雷需要 +100% 才能回本，乘法歸零風險）；
                  <strong className="text-slate-100"> (2) 用同一把尺衡量完全不同商業模式的產業與 ETF</strong>（例如拿 EV/EBITDA 評金融股或航運股）；
                  <strong className="text-slate-100"> (3) 把短線緊停損套用在長期複利資產上</strong>（導致在台股 0.3% 證交稅下反覆低檔洗盤、換手率飆破 200%）。
                </p>
                <p>
                  因此 TW-QVM v2.1 專為 <strong className="text-emerald-300">1–3 年以上長期複利與現金流配置</strong> 設計，採取「
                  <strong>階段零一票否決防雷 → 8 大產業／ETF 分軌定價 → 防偏科與陷阱熔斷 → 風險屬性主導低換手紀律</strong>」四層架構。
                </p>
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-100">
                  階段零（Stage 0）：一票否決防雷閘門（觸發任一條直接判 F 級禁買）
                </h3>
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-900/90 text-slate-300">
                      <tr>
                        <th className="py-2 px-3">防雷項目</th>
                        <th className="py-2 px-3">紅線門檻</th>
                        <th className="py-2 px-3">學術與台股實務依據</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">Beneish M-Score</td>
                        <td className="py-2 px-3 font-mono text-rose-300">&gt; -1.78</td>
                        <td className="py-2 px-3">
                          Beneish (1999) <em>Financial Analysts Journal</em>：以 8 項財務異動比率偵測盈餘操縱，曾提前預警 Enron 舞弊。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">Altman Z / Z&apos;&apos;-Score</td>
                        <td className="py-2 px-3 font-mono text-rose-300">製造 &lt; 1.81 / 非製造 &lt; 1.10</td>
                        <td className="py-2 px-3">
                          Altman (1968, 1995) 經典破產違約預測模型；自動區分製造業與輕資產服務／軟體／電信業，避免誤殺。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">累計營業現金流 (OCF)</td>
                        <td className="py-2 px-3 font-mono text-rose-300">標準 3Y &lt; 0 / 循環 5Y &lt; 0</td>
                        <td className="py-2 px-3">
                          Sloan (1996) <em>The Accounting Review</em> 應計項目異象：確保獲利轉化為真實現金；循環股放寬至 5 年跨週期避免錯殺谷底龍頭。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">董監事高設質比率</td>
                        <td className="py-2 px-3 font-mono text-rose-300">&gt;= 70%</td>
                        <td className="py-2 px-3">
                          台股公司治理實務統計：高質押大股東遇空頭易引發連鎖斷頭賣壓與經營權風險。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">處置股與流動性底線</td>
                        <td className="py-2 px-3 font-mono text-rose-300">處置股 或 20D均額 &lt; 3,000萬</td>
                        <td className="py-2 px-3">
                          排除分盤交易異常飆股與冷門殭屍股，控管進出滑價成本。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">應收／存貨異常膨脹</td>
                        <td className="py-2 px-3 font-mono text-rose-300">連 2 季增速高於營收 &gt;= 20%</td>
                        <td className="py-2 px-3">
                          財報查核塞貨認列假營收與呆帳風險的核心領先訊號。
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2 px-3 font-semibold text-slate-100">ETF 專屬防雷閘門</td>
                        <td className="py-2 px-3 font-mono text-rose-300">AUM &lt; 5億 / 成交 &lt; 500萬 / 溢價 &gt; 3%</td>
                        <td className="py-2 px-3">
                          防範 ETF 清算下市、造市深度不足，並嚴禁在市價溢價 &gt; 3% 追高承受溢價收斂虧損。
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] text-amber-300">
                  ※ 反靜默失真原則：系統內任何免費公開 API 缺失的欄位（值為 null）絕不預設為 0 或安全，會明確列入「待人工至 MOPS 覆核」清單，防止「沒資料被當成沒地雷」。
                </p>
              </div>
            </div>
          )}

          {section === 'factors' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2">
                <h3 className="text-sm font-bold text-slate-100">
                  標準品質普通股：同產業 Winsorized Z-Score 四因子複利公式（TW-QVM v2.1）
                </h3>
                <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 font-mono text-cyan-300 text-xs overflow-x-auto">
                  FinalScore = clamp( (Q% × wQ + V% × wV + C% × wC + M% × wM) / 100 + Δ_chips , 0, 100 )
                </div>
                <p className="text-xs text-slate-400">
                  所有比率皆先在「同產業內部」進行 ±3 標準差 Winsorize 截斷（防止單一極端值扭曲常態分佈），再透過標準常態累積分佈 Φ(z) 映射為 0–100 百分位分數。
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-1.5">
                  <div className="font-bold text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" /> Q 品質護城河（v2.1 去共線性＋OCF 飽和門檻）
                  </div>
                  <p>
                    整合 <strong>3 年平均 ROIC</strong>、<strong>Novy-Marx 資產毛利率 (GPA)</strong>、<strong>Piotroski F-Score (9 項財務改善)</strong> 與 <strong>OCF/NI 飽和門檻</strong>。
                  </p>
                  <p className="text-[11px] text-slate-400">
                    <strong>實證依據與 v2.1 校準</strong>：Novy-Marx (2013, <em>JFE</em>) 與 Asness et al. (2019, <em>QMJ</em>) 證實高品質具抗跌護城河。我們在 392 檔台股檢定發現原始 GPA 與 ROE 高度共線 (0.67)，且線性追高 OCF 比率會懲罰擴產期龍頭（12M IC = -0.0514），故 v2.1 將核心獲利合併降權並把 OCF 改為「<strong>達 90% 即滿分 100</strong>」的門檻效用。
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-1.5">
                  <div className="font-bold text-cyan-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" /> V 估值安全邊際（跨資本結構真實現金估值）
                  </div>
                  <p>
                    整合 <strong>EV/EBITDA (15/35)</strong>、<strong>自由現金流殖利率 FCF Yield (12/35)</strong>、有效本益比 (4/35) 與現金殖利率 (4/35)。
                  </p>
                  <p className="text-[11px] text-slate-400">
                    <strong>實證依據</strong>：Loughran &amp; Wellman (2011, <em>JFQA</em>) 證實 EV/EBITDA 納入淨負債後跨公司可比性遠優於單純 P/E；FCF Yield 並與美國 10 年期公債殖利率 (TNX) 動態對照，確保估值建立在真實可分配現金流上。
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-1.5">
                  <div className="font-bold text-amber-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" /> C 長期複利與填息防禦（v2.1 核心校準突破）
                  </div>
                  <p>
                    整合 <strong>有效填息殖利率 = min(殖利率, 12%) × 5Y真實填息率 × 配老本懲罰(0.65)</strong>、<strong>120 日下檔波動率</strong> 與 <strong>3Y Sortino</strong>。
                  </p>
                  <p className="text-[11px] text-slate-400">
                    <strong>實證依據與 v2.1 校準</strong>：Baker et al. (2011, <em>FAJ</em>) 低波動異象在台股高度顯著（12M IC = +0.056, t = +2.09）。原始填息率因「0.5% 低息高波動股 1 天就填息」導致負 IC (-0.0188)；改為 <strong>Yield × FillRate</strong> 後，12M IC 瞬間翻轉為 <strong className="text-emerald-300">+0.0539（ICIR +0.48, t = +3.81）</strong>，並以資本公積配息 &gt; 50% 懲罰封殺「配老本」陷阱。
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-1.5">
                  <div className="font-bold text-violet-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" /> M 長週期防追高動能 ＋ 60 日法人籌碼微調
                  </div>
                  <p>
                    長抱模式改採 <strong>月營收加速度 (65%) ＋ 200MA 防追高均值回歸位階 (35%)</strong>；法人 60 日籌碼與融資接刀警示微調鎖定在 <strong>-4 至 +2 分</strong>。
                  </p>
                  <p className="text-[11px] text-slate-400">
                    <strong>實證依據與 v2.1 校準</strong>：實測 12-1M 價格動能在 1 年期以上呈統計顯著負 IC (-0.0401, t = -2.09)，印證 De Bondt &amp; Thaler (1985) 長期均值回歸；故長期模式壓低價格追高權重、活用台灣獨有每月 10 日公告月營收動能，並對 +25% 以上極端正乖離降分保護。
                  </p>
                </div>
              </div>

              {/* 等級門檻與防偏科降級規則 */}
              <div className="p-4 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2">
                <h3 className="text-sm font-bold text-slate-100">
                  評級切分標準與「防偏科降級機制」
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center text-xs font-mono">
                  <div className="p-2 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300">
                    <div className="font-bold text-sm">A 級</div>
                    <div>≥ 80 分</div>
                    <div className="text-[10px] text-slate-300">核心複利首選</div>
                  </div>
                  <div className="p-2 rounded-lg bg-cyan-500/15 border border-cyan-500/40 text-cyan-300">
                    <div className="font-bold text-sm">B 級</div>
                    <div>68 – 79.9 分</div>
                    <div className="text-[10px] text-slate-300">穩健持有配置</div>
                  </div>
                  <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300">
                    <div className="font-bold text-sm">C 級</div>
                    <div>55 – 67.9 分</div>
                    <div className="text-[10px] text-slate-300">區間觀望／熔斷</div>
                  </div>
                  <div className="p-2 rounded-lg bg-orange-500/15 border border-orange-500/40 text-orange-300">
                    <div className="font-bold text-sm">D 級</div>
                    <div>&lt; 55 分</div>
                    <div className="text-[10px] text-slate-300">體質轉弱淘汰</div>
                  </div>
                  <div className="p-2 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300">
                    <div className="font-bold text-sm">F 級</div>
                    <div>Stage 0 未過</div>
                    <div className="text-[10px] text-slate-300">一票否決禁買</div>
                  </div>
                </div>
                <p className="text-[11px] text-amber-300">
                  ※ <strong>防偏科降級（Anti-Bias Downgrade）</strong>：就算總分衝破 80 分，只要品質 <strong>Q &lt; 50%</strong> 或估值 <strong>V &lt; 40%</strong>（代表「基本面普通但靠題材飆漲」或「品質極佳但貴到毫無安全邊際」），系統會強制將其由 A 級降為 B 級，避免投資人追在高檔泡沫區。
                </p>
              </div>

              {/* 實戰算分範例 */}
              <div className="space-y-2.5">
                <h3 className="text-sm font-bold text-cyan-200">
                  📐 實戰算分範例（一步一步算給你看）
                </h3>

                <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1.5 text-xs">
                  <div className="font-bold text-emerald-300">
                    範例一：標準品質電子龍頭（看「風險屬性」與「防偏科」如何改變分數）
                  </div>
                  <p className="text-slate-300">
                    假設某科技龍頭通過所有階段零防雷，在同產業內百分位為：<strong>Q 品質 = 92</strong>、<strong>V 估值 = 65</strong>、<strong>C 填息低波 = 70</strong>、<strong>M 營收動能 = 88</strong>，60 日法人連買（籌碼微調 <strong>+1.5 分</strong>）：
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-300 font-mono text-[11px]">
                    <li>
                      在【穩健複利・常態】(Q38/V30/C22/M10)：(92×38 + 65×30 + 70×22 + 88×10)/100 + 1.5 = <strong>80.16 分 → A 級</strong>
                    </li>
                    <li>
                      切換【積極成長・常態】(Q35/V25/C15/M25)：(92×35 + 65×25 + 70×15 + 88×25)/100 + 1.5 = <strong>82.45 分 → A 級（排名大幅往前！）</strong>
                    </li>
                    <li>
                      切換【保守收息・防禦】(Q44/V30/C24/M2)：(92×44 + 65×30 + 70×24 + 88×2)/100 + 1.5 = <strong>80.04 分</strong>，但若此股估值過貴（假設 V 掉到 35），即使總分仍在 80 上下，也會因 <strong>V &lt; 40 觸發防偏科降級 → 改判 B 級</strong>提醒勿追高。
                    </li>
                  </ul>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1.5 text-xs">
                  <div className="font-bold text-amber-300">
                    範例二：高股息 ETF（如何識破「配息 10% 卻貼息」的左手換右手陷阱）
                  </div>
                  <p className="text-slate-300">
                    假設某檔高股息 ETF 表面配息殖利率高達 <strong>10.0%</strong>，但因成分股基本面衰退，近 1 年<strong>含息總報酬僅 +4.0%</strong>（代表賺了 10% 息、賠了 6% 價差）。
                  </p>
                  <p className="text-slate-300">
                    由於 <strong>4.0% &lt; 10.0% × 85% (= 8.5%)</strong>，系統立即觸發「<strong className="text-rose-300">高息貼息陷阱熔斷器</strong>」：不管表面殖利率多誘人，評級直接<strong>封頂鎖死在 C 級</strong>並在健檢書紅字警示，幫您避開「配老本」假高息地雷。
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1.5 text-xs">
                  <div className="font-bold text-sky-300">
                    範例三：美債／投資級債券 ETF（為何不套用本益比，且免證交稅、免停損？）
                  </div>
                  <p className="text-slate-300">
                    債券 ETF 沒有「每股盈餘 (EPS)」，改用 <strong>E1 費用率與規模（越低費越大越高分）</strong>＋<strong>E2 相對美國 10 年期公債 (TNX) 的信用利差與信評</strong>＋<strong>E3 殖利率鎖息位階</strong>計分。同時依台灣稅法套用 <strong>0% 證交稅</strong>，並於持倉監控鎖定「<strong>絕不設技術停損</strong>」，大盤重挫時反而提示作為股債再平衡的核心防禦盾牌。
                  </p>
                </div>
              </div>
            </div>
          )}

          {section === 'industries' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs">
                <strong className="text-emerald-300">嚴格跨產業分軌原則</strong>：在首頁、搜尋池與健檢書中，金融股與景氣循環股皆已從標準 EV/EBITDA 池獨立分流，各自套用專屬估值引擎與防過熱／監理熔斷器，絕不拿錯的尺評錯的行業！
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/90 text-slate-300">
                    <tr>
                      <th className="py-2 px-3">產業／資產軌道</th>
                      <th className="py-2 px-3">代表標的</th>
                      <th className="py-2 px-3">專用核心評分模型</th>
                      <th className="py-2 px-3">專屬熔斷與稅負規則</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">1. 標準品質／科技／AI 伺服器</td>
                      <td className="py-2 px-3 font-mono text-slate-400">2330, 2382, 6669, 2308</td>
                      <td className="py-2 px-3">同產業 Z-Score 四因子 (Q/V/C/M)＋有效填息殖利率＋月營收加速度</td>
                      <td className="py-2 px-3">製造業 Altman Z &lt; 1.81；3Y OCF &lt; 0；證交稅 0.3%</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">2. 非製造／電信／軟體／生技</td>
                      <td className="py-2 px-3 font-mono text-slate-400">2412, 6472, 資訊服務</td>
                      <td className="py-2 px-3">同產業 Z-Score 四因子（電信／民生受惠低波與高填息 C 因子）</td>
                      <td className="py-2 px-3">自動切換非製造業 Altman Z&apos;&apos; &lt; 1.10，不誤殺輕資產企業</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">3. 重資產景氣循環</td>
                      <td className="py-2 px-3 font-mono text-slate-400">航運 2603, 鋼鐵 2002, 面板, 記憶體</td>
                      <td className="py-2 px-3">Cyclical-QVM：5–7Y P/B 河流 (20分)＋跨週期常態化 EV/EBIT＋谷底流動性</td>
                      <td className="py-2 px-3">5Y 跨週期 OCF；<strong>景氣過熱熔斷器</strong>（P/B &gt;= 85分位鎖死 C 級）</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">4. 存貨訂單週期／營建業</td>
                      <td className="py-2 px-3 font-mono text-slate-400">設備 3131, IC設計 2454, 營建 2548</td>
                      <td className="py-2 px-3">Cyclical-QVM：常態化 EV/EBIT (17分)＋合約負債(預收房地款)＋DIO 存貨轉折＋毛利 QoQ</td>
                      <td className="py-2 px-3">高 P/B＋毛利轉負觸發 <strong>P1-C 週期見頂提前減碼</strong></td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">5. 銀行與官股金控</td>
                      <td className="py-2 px-3 font-mono text-slate-400">2886, 2884, 2891, 5880</td>
                      <td className="py-2 px-3">Fin-QVM (40/40/20)：5Y ROE 穩定度＋<strong>Gordon 合理 P/B</strong>＋殖利率利差＋5Y 填息</td>
                      <td className="py-2 px-3">絕不用 EV/EBITDA；檢核 CAR/CET1/DLR/NPL；深度折價左側存股許可</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">6. 壽險雙引擎金控</td>
                      <td className="py-2 px-3 font-mono text-slate-400">2881, 2882, 2883</td>
                      <td className="py-2 px-3">Fin-QVM：較高 Ke (9.5%) 推算合理 P/B＋雙重槓桿比與配息真實度</td>
                      <td className="py-2 px-3">額外檢核壽險清償率 <strong>RBC / TW-ICS</strong> 與 OCI 配息限制</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">7. 市值／因子 &amp; 高股息 ETF</td>
                      <td className="py-2 px-3 font-mono text-slate-400">0050, 006208, 00713, 0056, 00878, 00919</td>
                      <td className="py-2 px-3">ETF 三支柱：E1 費用率/AUM/折溢價＋E2 3Y含息 CAGR/Sortino/MaxDD＋E3 填息與 200MA 左側帶</td>
                      <td className="py-2 px-3"><strong>防左手換右手熔斷</strong>（含息報酬 &lt; 85%殖利率鎖 C 級）；自動還原分割(如0050 1拆4)；稅率 <strong>0.1%</strong>＋免停損</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">8. 美債／投資級債券 ETF</td>
                      <td className="py-2 px-3 font-mono text-slate-400">00679B, 00687B, 00937B, 00720B</td>
                      <td className="py-2 px-3">債券 ETF 模型：低費用率＋相對 <strong>美債 10Y (TNX) 信用利差</strong>＋信評＋利率鎖息區</td>
                      <td className="py-2 px-3">依法<strong>免徵證交稅 (0%)</strong>＋免技術停損＋防禦再平衡核心盾牌</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'risk' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 text-xs space-y-1">
                <div className="font-bold text-slate-100">
                  為什麼提供「三階可切換風險屬性」？（目前系統設定：
                  <span className="text-emerald-300">{RISK_PROFILE_POLICIES[riskProfile].label}</span>）
                </div>
                <p className="text-slate-400">
                  不同人生階段與現金流需求的投資人，承受回撤的能力完全不同。切換頂部「風險屬性」按鈕後，系統會即時連動更新：個股四因子權重、ETF 三支柱權重、核心－衛星目標股債比、單股／產業上限、以及停損與換股緩衝門檻。
                </p>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="bg-slate-900/90 text-slate-300">
                    <tr>
                      <th className="py-2 px-3">參數項目</th>
                      <th className="py-2 px-3 text-sky-300">保守收息 CONSERVATIVE</th>
                      <th className="py-2 px-3 text-emerald-300">穩健複利 BALANCED (預設)</th>
                      <th className="py-2 px-3 text-violet-300">積極成長 GROWTH</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">常態個股權重 (Q/V/C/M)</td>
                      <td className="py-2 px-3 font-mono">40 / 30 / 25 / 5</td>
                      <td className="py-2 px-3 font-mono">38 / 30 / 22 / 10</td>
                      <td className="py-2 px-3 font-mono">35 / 25 / 15 / 25</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">防禦個股權重 (Q/V/C/M)</td>
                      <td className="py-2 px-3 font-mono">44 / 30 / 24 / 2</td>
                      <td className="py-2 px-3 font-mono">42 / 32 / 21 / 5</td>
                      <td className="py-2 px-3 font-mono">42 / 30 / 18 / 10</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">目標配置 (債ETF/市值/高息/個股)</td>
                      <td className="py-2 px-3 font-mono">40% / 20% / 20% / 20%</td>
                      <td className="py-2 px-3 font-mono">20% / 30% / 15% / 35%</td>
                      <td className="py-2 px-3 font-mono">10% / 25% / 10% / 55%</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">單股上限 / 單一產業上限</td>
                      <td className="py-2 px-3 font-mono">8% / 22%</td>
                      <td className="py-2 px-3 font-mono">12% / 28%</td>
                      <td className="py-2 px-3 font-mono">15% / 30%</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">ETF 跌破 200MA 紀律</td>
                      <td className="py-2 px-3 text-emerald-300">絕不停損（左側加碼＋再平衡）</td>
                      <td className="py-2 px-3 text-emerald-300">絕不停損（左側加碼＋再平衡）</td>
                      <td className="py-2 px-3 text-emerald-300">絕不停損（左側加碼＋再平衡）</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">個股 P1 技術停損 (破價+破200MA)</td>
                      <td className="py-2 px-3 text-sky-300">關閉（基本面破功才出場）</td>
                      <td className="py-2 px-3">開啟（雙軌：ETF長抱＋個股防線）</td>
                      <td className="py-2 px-3">開啟（完整本金回撤控管）</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-100">P2 評分淘汰 / 換股領先門檻</td>
                      <td className="py-2 px-3 font-mono">&lt; 55 分 / 領先 &gt;= 25 分</td>
                      <td className="py-2 px-3 font-mono">&lt; 60 分 / 領先 &gt;= 22 分</td>
                      <td className="py-2 px-3 font-mono">&lt; 65 分 / 領先 &gt;= 20 分</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'evidence' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs space-y-1">
                <div className="font-bold text-emerald-300">
                  真實台股 {backtestSummary?.universeSize ?? 392} 檔 × 73 個月嚴格 Point-In-Time 實證驗證
                </div>
                <p className="text-slate-300">
                  {backtestSummary?.assumptions.pitLagNote ??
                    '嚴格 Point-In-Time 財報生效延遲（季報+50日、年報+90日），零前視偏誤；實扣台股 6 折手續費、0.3% 證交稅與 0.1% 滑價。'}
                </p>
              </div>

              {backtestSummary && (
                <>
                  <div className="space-y-1.5">
                    <h3 className="text-sm font-bold text-slate-100">1. 各風險屬性策略 vs 舊版 v1 停損回測對照</h3>
                    <div className="overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full text-left text-xs tabular-nums">
                        <thead className="bg-slate-900/90 text-slate-300">
                          <tr>
                            <th className="py-2 px-3">策略模式</th>
                            <th className="py-2 px-2 text-right">稅後 CAGR</th>
                            <th className="py-2 px-2 text-right">年波動</th>
                            <th className="py-2 px-2 text-right">最大回撤</th>
                            <th className="py-2 px-2 text-right">Sharpe</th>
                            <th className="py-2 px-2 text-right">Sortino</th>
                            <th className="py-2 px-2 text-right">1Y勝率</th>
                            <th className="py-2 px-2 text-right">3Y勝率</th>
                            <th className="py-2 px-2 text-right">年換手</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80">
                          {backtestSummary.strategies.map((r) => (
                            <tr key={r.strategy} className="text-slate-300">
                              <td className="py-2 px-3 font-medium text-slate-100">{r.label}</td>
                              <td className="py-2 px-2 text-right font-mono">{r.cagrPct?.toFixed(2)}%</td>
                              <td className="py-2 px-2 text-right font-mono">{r.annualizedVolPct?.toFixed(1)}%</td>
                              <td className="py-2 px-2 text-right font-mono text-rose-300">
                                -{r.maxDrawdownPct?.toFixed(1)}%
                              </td>
                              <td className="py-2 px-2 text-right font-mono text-cyan-300">
                                {r.sharpe?.toFixed(2)}
                              </td>
                              <td className="py-2 px-2 text-right font-mono">{r.sortino?.toFixed(2)}</td>
                              <td className="py-2 px-2 text-right font-mono">{r.rolling1yWinRatePct?.toFixed(1)}%</td>
                              <td className="py-2 px-2 text-right font-mono text-emerald-300">
                                {r.rolling3yWinRatePct?.toFixed(1)}%
                              </td>
                              <td className="py-2 px-2 text-right font-mono">{r.annualTurnoverPct?.toFixed(0)}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {backtestSummary.factorDiagnostics && (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <h3 className="text-sm font-bold text-slate-100">
                          2. 單因子 12M Spearman Rank IC / t 檢定
                        </h3>
                        <div className="overflow-x-auto rounded-xl border border-slate-800">
                          <table className="w-full text-left text-xs tabular-nums">
                            <thead className="bg-slate-900/90 text-slate-300">
                              <tr>
                                <th className="py-1.5 px-2.5">因子名稱</th>
                                <th className="py-1.5 px-2 text-right">12M IC</th>
                                <th className="py-1.5 px-2 text-right">ICIR</th>
                                <th className="py-1.5 px-2 text-right">t-stat</th>
                                <th className="py-1.5 px-2 text-right">正向%</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/80">
                              {backtestSummary.factorDiagnostics.icTable.map((row) => (
                                <tr
                                  key={row.factor}
                                  className={
                                    row.factor === 'v2_balanced'
                                      ? 'bg-emerald-500/10 text-emerald-200 font-semibold'
                                      : 'text-slate-300'
                                  }
                                >
                                  <td className="py-1.5 px-2.5">{row.label}</td>
                                  <td className="py-1.5 px-2 text-right font-mono">
                                    {row.meanIc12m >= 0 ? '+' : ''}
                                    {row.meanIc12m.toFixed(4)}
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-mono">
                                    {row.icir12m >= 0 ? '+' : ''}
                                    {row.icir12m.toFixed(2)}
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-mono">
                                    {row.tStat12m >= 0 ? '+' : ''}
                                    {row.tStat12m.toFixed(2)}
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-mono">
                                    {row.positiveIcPct.toFixed(0)}%
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <h3 className="text-sm font-bold text-slate-100">
                          3. 五分位數單調性檢定（Q1最低 → Q5最高）
                        </h3>
                        <div className="overflow-x-auto rounded-xl border border-slate-800">
                          <table className="w-full text-left text-xs tabular-nums">
                            <thead className="bg-slate-900/90 text-slate-300">
                              <tr>
                                <th className="py-1.5 px-2.5">評分分組</th>
                                <th className="py-1.5 px-2 text-right">均未來 12M 報酬</th>
                                <th className="py-1.5 px-2 text-right">12M 報酬波動</th>
                                <th className="py-1.5 px-2 text-right">Sharpe 代理值</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/80">
                              {backtestSummary.factorDiagnostics.quintileMonotonicity.map((q) => (
                                <tr
                                  key={q.quintile}
                                  className={
                                    q.quintile === 'Q5'
                                      ? 'bg-cyan-500/10 text-cyan-200 font-semibold'
                                      : 'text-slate-300'
                                  }
                                >
                                  <td className="py-1.5 px-2.5 font-mono">{q.quintile}</td>
                                  <td className="py-1.5 px-2 text-right font-mono">
                                    +{q.meanFwd12mPct.toFixed(2)}%
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-mono">
                                    {q.stdFwd12mPct.toFixed(2)}%
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-mono text-emerald-300">
                                    {q.sharpeProxy.toFixed(2)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <p className="text-[11px] text-slate-400">
                          解讀：風險調整報酬（Sharpe）由 Q1 到 Q5 呈現完美嚴格單調遞增，且最高分組 Q5 波動率壓低逾 3 倍，證實評分具備真實排序效力。
                        </p>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {section === 'limits' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2">
                <h3 className="text-sm font-bold text-amber-300">
                  誠實揭露：本系統的 4 項客觀邊界（反過度自信聲明）
                </h3>
                <ul className="list-disc pl-5 space-y-1.5 text-slate-200">
                  <li>
                    <strong>回測倖存者偏誤（Survivorship Bias）</strong>：本地 392 檔快取池為 2026 年仍高流動性之存續台股，不含歷史已下市地雷股，故各策略絕對 CAGR 略偏樂觀；但策略間相對優劣與風險壓降效果仍具高度實證價值。
                  </li>
                  <li>
                    <strong>金控 MOPS 監理欄位需手動補齊</strong>：免費公開 API 無結構化 CAR / CET1 / DLR / NPL / RBC 端點，買進金融股前請至「MOPS 監理數據抽屜」補齊（僅存於本機瀏覽器 localStorage）。
                  </li>
                  <li>
                    <strong>ETF 盤中即時折溢價</strong>：每日收盤管線已涵蓋費用率、規模、歷史填息與 3Y 含息報酬；盤中下單當下仍建議花 10 秒於投信官網或券商 App 確認即時折溢價不超過 +1%（紅線 +3%）。
                  </li>
                  <li>
                    <strong>非保證獲利承諾</strong>：本系統以科學紀律協助長期提高勝率、避開財報地雷與減少情緒化換手，投資決策仍請自負風險。
                  </li>
                </ul>
              </div>

              <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2">
                <h3 className="text-sm font-bold text-slate-100">標準長期投資操作 SOP（5 步驟）</h3>
                <ol className="list-decimal pl-5 space-y-1.5 text-slate-300">
                  <li>
                    <strong>先選風險屬性</strong>：在頂部切換「保守收息／穩健複利／積極成長」，確認當前大盤常態或防禦體制。
                  </li>
                  <li>
                    <strong>核心打底</strong>：至「台股分類搜尋池」篩選「全部 ETF」，從市值／低波、高股息、債券三軌挑選 A/B 級核心 ETF。
                  </li>
                  <li>
                    <strong>衛星選股</strong>：依產業分軌檢視標準品質、景氣循環、金融股之 A 級候選，點開《深度健檢書》確認無紅燈與人工查核提醒。
                  </li>
                  <li>
                    <strong>股債試算與張數換算</strong>：在「資金與張數試算」對照四大桶目標比（±6%），依反波動率與產業上限算出整張與零股。
                  </li>
                  <li>
                    <strong>四季 PIT 紀律覆盤</strong>：僅於每年 4/1、5/16、8/15、11/15 財報公告後檢視「持倉監控與出場」，平時不頻繁盯盤換股；定期用右上角「匯出備份」保存個人帳本。
                  </li>
                </ol>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-slate-800 bg-[#0f172a] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span>
            完整原始碼與 Markdown 文件存檔：<code className="text-cyan-300">docs/SOFTWARE_MANUAL.md</code>
          </span>
          <button
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-semibold transition"
          >
            我已了解，返回終端機
          </button>
        </div>
      </div>
    </div>
  );
};
