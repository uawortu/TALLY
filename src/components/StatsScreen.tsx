import React, { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Calendar,
  TrendingUp,
  Download,
  ChevronDown,
  BarChart3,
  SlidersHorizontal,
  ChevronUp,
  Eye,
  EyeOff,
  RotateCcw,
  Check,
  AlertCircle,
} from 'lucide-react';
import {
  AllMonthsData,
  CategoryId,
  ExpenseEntry,
  MonthSnapshot,
  PendingEntry,
  StatsCardId,
  StatsCardLayoutItem,
} from '../types';
import { CATEGORIES, CATEGORY_MAP } from '../utils/categories';
import { formatNaira } from '../utils/math';
import { triggerLightHaptic } from '../utils/haptics';
import { exportTransactionsToCSV } from '../utils/storage';
import {
  MONTH_NAMES,
  MONTH_SHORT,
  addMonths,
  currentMonthKey,
  daysInMonth,
  isoOf,
  monthLabel,
  monthKeyOf,
} from '../utils/dates';
import { RecentTransactions } from './RecentTransactions';

interface Props {
  snapshot: MonthSnapshot | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  activeMonth: string;
  targetMonth: string;
  allMonths: AllMonthsData | null;
  allMonthsLoading: boolean;
  onRequestAllMonths: () => void;
  onRefreshWebhook: () => Promise<void>;
  onDeleteTransaction: (entry: ExpenseEntry) => Promise<void>;
  deletingId: string | null;
  hapticEnabled: boolean;
  onSelectMonth: (month: string) => void;
  onReconcile: () => Promise<void>;
  onRetryPending?: () => void;
  pendingEntries?: PendingEntry[];
  onDiscardPending?: (id?: string) => void;
}

const CATEGORY_COLORS: Record<CategoryId, { bg: string; text: string; hex: string }> = {
  food: { bg: 'bg-emerald-500', text: 'text-emerald-400', hex: '#2fbf8f' },
  airtime: { bg: 'bg-sky-500', text: 'text-sky-400', hex: '#7aa7e8' },
  transport: { bg: 'bg-amber-500', text: 'text-amber-400', hex: '#ddb15c' },
  misc: { bg: 'bg-purple-500', text: 'text-purple-400', hex: '#a493e6' },
  electricity: { bg: 'bg-pink-400', text: 'text-pink-300', hex: '#dd8fa8' },
  pos: { bg: 'bg-slate-400', text: 'text-slate-300', hex: '#93a1b5' },
};

const STACK_CATEGORIES: CategoryId[] = ['food', 'airtime', 'transport', 'misc', 'electricity', 'pos'];
const SHORT_CATEGORY: Record<CategoryId, string> = {
  food: 'Food',
  airtime: 'Airtime',
  transport: 'Transport',
  misc: 'Misc',
  electricity: 'Power',
  pos: 'POS',
};

const DEFAULT_CARDS: StatsCardLayoutItem[] = [
  { id: 'totalSpend', visible: true },
  { id: 'scoreChart', visible: true },
  { id: 'categoryBreakdown', visible: true },
  { id: 'recentFeed', visible: true },
];

function normalizeCatId(rawCat: string): CategoryId {
  const lower = (rawCat || '').toLowerCase().trim();
  if (lower === 'food' || lower.includes('food') || lower.includes('groc')) return 'food';
  if (lower === 'airtime' || lower.includes('airtime') || lower.includes('data')) return 'airtime';
  if (lower === 'transport' || lower.includes('transport') || lower.includes('ride') || lower.includes('fuel')) return 'transport';
  if (lower === 'electricity' || lower.includes('electric') || lower.includes('light') || lower.includes('nepa') || lower.includes('power')) return 'electricity';
  if (lower === 'pos' || lower.includes('pos') || lower.includes('charge') || lower.includes('atm')) return 'pos';
  return 'misc';
}

function formatCompact(val: number): string {
  if (val >= 1000000) return `${(val / 1000000).toFixed(1)}m`;
  if (val >= 1000) return `${Math.round(val / 1000)}k`;
  return String(Math.round(val));
}

function emptyBreakdown(): Record<CategoryId, number> {
  return { food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0 };
}

type Timeframe = 'Week' | 'Month' | 'Quarter' | 'Year';

interface BarSegment {
  category: CategoryId;
  amount: number;
  color: string;
}

interface BarData {
  id: string;
  label: string;
  fullDate: string;
  total: number;
  breakdown: Record<CategoryId, number>;
  segments: BarSegment[];
}

function buildBar(id: string, label: string, fullDate: string, rows: ExpenseEntry[]): BarData {
  const breakdown = emptyBreakdown();
  rows.forEach((tx) => {
    const cat = normalizeCatId(tx.category);
    breakdown[cat] += Number(tx.amount) || 0;
  });
  const total = STACK_CATEGORIES.reduce((sum, cat) => sum + breakdown[cat], 0);
  const segments = STACK_CATEGORIES.filter((cat) => breakdown[cat] > 0).map((cat) => ({
    category: cat,
    amount: breakdown[cat],
    color: CATEGORY_COLORS[cat].hex,
  }));
  return { id, label, fullDate, total, breakdown, segments };
}

export const StatsScreen: React.FC<Props> = ({
  snapshot,
  status,
  error,
  activeMonth,
  targetMonth,
  allMonths,
  allMonthsLoading,
  onRequestAllMonths,
  onRefreshWebhook,
  onDeleteTransaction,
  deletingId,
  hapticEnabled,
  onSelectMonth,
  onReconcile,
  onRetryPending,
  pendingEntries = [],
  onDiscardPending,
}) => {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [timeframe, setTimeframe] = useState<Timeframe>('Week');
  const [selectedBarIdx, setSelectedBarIdx] = useState<number | null>(null);
  const [isReconciling, setIsReconciling] = useState(false);

  const layout = DEFAULT_CARDS;

  const monthTransactions = snapshot?.transactions ?? [];
  const totalSpent = snapshot?.totalSpent ?? 0;
  const activeMonthName = snapshot?.label || monthLabel(activeMonth);
  const isCurrentMonth = activeMonth === currentMonthKey();

  // Multi-month views ask for ?month=ALL once; everything else reads the month snapshot.
  useEffect(() => {
    if ((timeframe === 'Quarter' || timeframe === 'Year') && !allMonths && !allMonthsLoading) {
      onRequestAllMonths();
    }
  }, [timeframe, allMonths, allMonthsLoading, onRequestAllMonths]);

  const pool = useMemo(() => {
    const map = new Map<string, ExpenseEntry>();
    (allMonths?.transactions || []).forEach((tx) => map.set(tx.id, tx));
    monthTransactions.forEach((tx) => map.set(tx.id, tx));
    return Array.from(map.values());
  }, [allMonths, monthTransactions]);

  const categoryTotals = useMemo(() => {
    const totals: Record<CategoryId, { total: number; count: number }> = {
      food: { total: 0, count: 0 },
      airtime: { total: 0, count: 0 },
      transport: { total: 0, count: 0 },
      misc: { total: 0, count: 0 },
      electricity: { total: 0, count: 0 },
      pos: { total: 0, count: 0 },
    };
    Object.entries(snapshot?.breakdown || {}).forEach(([key, value]) => {
      totals[normalizeCatId(key)].total = Number(value) || 0;
    });
    monthTransactions.forEach((tx) => {
      totals[normalizeCatId(tx.category)].count += 1;
    });
    return totals;
  }, [snapshot, monthTransactions]);

  const chartBars: BarData[] = useMemo(() => {
    const now = new Date();
    const monthStart = (() => {
      const [year, month] = activeMonth.split('-').map(Number);
      return new Date(year, month - 1, 1);
    })();
    const monthDayCount = daysInMonth(activeMonth);

    if (timeframe === 'Week') {
      // Seven days that always sit inside the selected month: the last week of a
      // past month, or the last seven days up to today for the current month.
      const endDay = isCurrentMonth ? now.getDate() : monthDayCount;
      const bars: BarData[] = [];
      for (let offset = 6; offset >= 0; offset--) {
        const day = endDay - offset;
        if (day < 1) continue;
        const date = new Date(monthStart.getFullYear(), monthStart.getMonth(), day);
        const iso = isoOf(date);
        const label = iso === isoOf(now) ? 'Today' : date.toLocaleDateString('en-US', { weekday: 'short' });
        const fullDate = date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        bars.push(buildBar(iso, label, fullDate, monthTransactions.filter((tx) => tx.date === iso)));
      }
      return bars;
    }

    if (timeframe === 'Month') {
      const bars: BarData[] = [];
      for (let day = 1; day <= monthDayCount; day++) {
        const date = new Date(monthStart.getFullYear(), monthStart.getMonth(), day);
        const iso = isoOf(date);
        const fullDate = date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        const label = day % 5 === 0 || day === 1 || day === monthDayCount ? String(day) : '';
        bars.push(buildBar(`day_${day}`, label, fullDate, monthTransactions.filter((tx) => tx.date === iso)));
      }
      return bars;
    }

    if (timeframe === 'Quarter') {
      const bars: BarData[] = [];
      for (let weeksAgo = 7; weeksAgo >= 0; weeksAgo--) {
        const start = new Date();
        start.setDate(now.getDate() - weeksAgo * 7 - 6);
        const end = new Date();
        end.setDate(now.getDate() - weeksAgo * 7);
        const startIso = isoOf(start);
        const endIso = isoOf(end);
        const label = weeksAgo === 0 ? 'This wk' : `-${weeksAgo}w`;
        const fullDate = `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
        const rows = pool.filter((tx) => tx.date >= startIso && tx.date <= endIso);
        bars.push(buildBar(`week_${weeksAgo}`, label, fullDate, rows));
      }
      return bars;
    }

    // Year: twelve months for the year of the active month.
    const year = monthStart.getFullYear();
    const bars: BarData[] = [];
    for (let index = 0; index < 12; index++) {
      const key = `${year}-${String(index + 1).padStart(2, '0')}`;
      const summary = allMonths?.months.find((month) => month.month === key);
      const isActive = key === activeMonth;
      const breakdown = emptyBreakdown();
      if (isActive && snapshot) {
        Object.entries(snapshot.breakdown).forEach(([cat, value]) => {
          breakdown[normalizeCatId(cat)] = Number(value) || 0;
        });
      } else if (summary?.breakdown) {
        Object.entries(summary.breakdown).forEach(([cat, value]) => {
          breakdown[normalizeCatId(cat)] = Number(value) || 0;
        });
      }
      const total = STACK_CATEGORIES.reduce((sum, cat) => sum + breakdown[cat], 0);
      bars.push({
        id: `month_${index}`,
        label: MONTH_SHORT[index],
        fullDate: `${MONTH_NAMES[index]} ${year}`,
        total,
        breakdown,
        segments: STACK_CATEGORIES.filter((cat) => breakdown[cat] > 0).map((cat) => ({
          category: cat,
          amount: breakdown[cat],
          color: CATEGORY_COLORS[cat].hex,
        })),
      });
    }
    return bars;
  }, [timeframe, activeMonth, isCurrentMonth, monthTransactions, pool, allMonths, snapshot]);

  const activeSelectedBar = useMemo(() => {
    if (chartBars.length === 0) return null;
    if (selectedBarIdx !== null && selectedBarIdx >= 0 && selectedBarIdx < chartBars.length) {
      return chartBars[selectedBarIdx];
    }
    return chartBars[chartBars.length - 1];
  }, [chartBars, selectedBarIdx]);

  const monthOptions = useMemo(() => {
    const options: string[] = [];
    let cursor = currentMonthKey();
    for (let i = 0; i < 24; i++) {
      options.push(cursor);
      cursor = addMonths(cursor, -1);
    }
    if (!options.includes(activeMonth)) options.push(activeMonth);
    return options;
  }, [activeMonth]);

  const monthChips = useMemo(() => {
    const chips = monthOptions.slice(0, 6);
    if (!chips.includes(activeMonth)) chips.unshift(activeMonth);
    return chips.slice(0, 7);
  }, [monthOptions, activeMonth]);

  const handleRefresh = async () => {
    triggerLightHaptic(hapticEnabled);
    setIsRefreshing(true);
    try {
      await onRefreshWebhook();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleExportCSV = () => {
    triggerLightHaptic(hapticEnabled);
    exportTransactionsToCSV(monthTransactions);
  };

  const handleReconcile = async () => {
    triggerLightHaptic(hapticEnabled);
    setIsReconciling(true);
    try {
      await onReconcile();
    } finally {
      setIsReconciling(false);
    }
  };

  const syncedAt = snapshot?.fetchedAt
    ? new Date(snapshot.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  const renderTotalSpendCard = () => {
    const budget = snapshot?.budget?.total || 0;
    const over = budget > 0 && totalSpent > budget;
    const pct = budget > 0 ? Math.min(100, (totalSpent / budget) * 100) : 0;
    const left = Math.abs(budget - totalSpent);

    return (
      <section key="totalSpend" className="pt-1">
        <div className="flex items-center justify-between">
          <span className="text-[12px] text-[var(--muted)]">{activeMonthName.charAt(0) + activeMonthName.slice(1).toLowerCase()}</span>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="p-1 -mr-1 text-[var(--faint)] hover:text-[var(--muted)] transition cursor-pointer disabled:opacity-60"
            title="Sync with the sheet"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex items-baseline gap-2 mt-1.5">
          <span className="text-[24px] font-medium text-[#7f8da1] leading-none">₦</span>
          <span className="display num text-[44px] leading-none text-[var(--ink)]">
            {snapshot ? formatNaira(totalSpent) : status === 'error' ? '—' : '···'}
          </span>
        </div>

        <div className="flex items-baseline justify-between mt-2.5 text-[11.5px] num">
          <span className="text-[var(--faint)]">
            {budget > 0 ? `of ₦${formatNaira(budget)}` : 'no monthly budget set'}
          </span>
          {budget > 0 && (
            <span className="font-medium" style={{ color: over ? '#fb7185' : 'var(--accent-text)' }}>
              ₦{formatNaira(left)} {over ? 'over' : 'left'}
            </span>
          )}
        </div>

        {budget > 0 && (
          <div className="h-[3px] rounded-full bg-[var(--track)] mt-3 overflow-hidden">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${pct}%`, backgroundColor: over ? '#fb7185' : 'var(--accent-color)' }}
            />
          </div>
        )}

        <div className="flex items-baseline justify-between mt-2 text-[10.5px] text-[var(--faint)] num">
          <span>{monthTransactions.length} {monthTransactions.length === 1 ? 'entry' : 'entries'}</span>
          <span>{syncedAt ? `Updated ${syncedAt}` : 'Not loaded'}</span>
        </div>
      </section>
    );
  };

  const renderStackedBarChartCard = () => {
    const maxVal = Math.max(...chartBars.map((bar) => bar.total), 0);
    const niceMax = maxVal > 0 ? Math.max(1000, Math.ceil((maxVal * 1.12) / 1000) * 1000) : 5000;

    const svgWidth = 420;
    const svgHeight = 148;
    const pl = 6;
    const pr = 6;
    const pt = 10;
    const pb = 18;
    const plotW = svgWidth - pl - pr;
    const plotH = svgHeight - pt - pb;
    const baselineY = pt + plotH;

    const count = chartBars.length || 1;
    const gap = count > 20 ? 3 : count > 10 ? 5 : 10;
    const barWidth = Math.max(3, Math.min(26, (plotW - gap * (count - 1)) / count));
    const startX = pl + (plotW - (count * barWidth + gap * (count - 1))) / 2;

    const dailyBudget =
      snapshot?.budget && snapshot.budget.total > 0 ? snapshot.budget.total / daysInMonth(activeMonth) : 0;
    const budgetY =
      dailyBudget > 0 && dailyBudget <= niceMax ? pt + (1 - dailyBudget / niceMax) * plotH : null;

    const timeframes: Timeframe[] = ['Week', 'Month', 'Quarter', 'Year'];

    return (
      <section key="scoreChart" className="pt-4 mt-1 border-t border-[var(--line)]">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[11px] text-[var(--muted)]">Daily spend</span>
          <div className="flex items-center gap-0.5">
            {timeframes.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => {
                  triggerLightHaptic(hapticEnabled);
                  setTimeframe(tf);
                  setSelectedBarIdx(null);
                }}
                className={`px-2 py-1 rounded-md text-[10px] font-medium transition cursor-pointer ${
                  timeframe === tf ? 'text-[var(--ink)] bg-[var(--panel)] border border-[var(--line)]' : 'text-[var(--faint)] hover:text-[var(--muted)]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {timeframe !== 'Week' && timeframe !== 'Month' && !allMonths && (
          <button
            type="button"
            onClick={onRequestAllMonths}
            className="text-[10px] text-[var(--faint)] flex items-center gap-1.5 mb-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${allMonthsLoading ? 'animate-spin' : ''}`} />
            {allMonthsLoading ? 'Loading every month…' : 'Load every month'}
          </button>
        )}

        <svg viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="w-full h-auto select-none overflow-visible">
          {budgetY !== null && (
            <g>
              <line
                x1={pl}
                y1={budgetY}
                x2={svgWidth - pr}
                y2={budgetY}
                stroke="var(--line-strong, rgba(255,255,255,.14))"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <text x={pl + 2} y={budgetY - 4} textAnchor="start" fill="var(--faint)" fontSize="8.5">
                ₦{formatCompact(dailyBudget)}/day
              </text>
            </g>
          )}

          <line x1={pl} y1={baselineY} x2={svgWidth - pr} y2={baselineY} stroke="var(--line)" strokeWidth="1" />

          {chartBars.map((bar, index) => {
            const barX = startX + index * (barWidth + gap);
            const isSelected = activeSelectedBar?.id === bar.id;
            let currentBottomY = baselineY;

            return (
              <g key={bar.id}>
                {isSelected && (
                  <rect
                    x={barX - Math.max(2, gap / 2)}
                    y={pt}
                    width={barWidth + Math.max(4, gap)}
                    height={plotH + 2}
                    fill="rgba(255,255,255,.04)"
                    rx="4"
                  />
                )}

                {bar.total === 0 ? (
                  <rect x={barX} y={baselineY - 1.5} width={barWidth} height={1.5} fill="var(--track)" rx="1" />
                ) : (
                  bar.segments.map((segment, segmentIndex) => {
                    const segmentHeight = Math.max(1.5, (segment.amount / niceMax) * plotH);
                    const segmentY = currentBottomY - segmentHeight;
                    currentBottomY -= segmentHeight;
                    return (
                      <rect
                        key={segment.category}
                        x={barX}
                        y={segmentY}
                        width={barWidth}
                        height={segmentHeight}
                        fill={segment.color}
                        rx={segmentIndex === bar.segments.length - 1 ? 1.5 : 0}
                        className="pointer-events-none"
                      />
                    );
                  })
                )}

                {bar.label && (
                  <text
                    x={barX + barWidth / 2}
                    y={svgHeight - 6}
                    textAnchor="middle"
                    fill={isSelected ? 'var(--muted)' : 'var(--faint)'}
                    fontSize="8"
                    className="pointer-events-none num"
                  >
                    {bar.label}
                  </text>
                )}

                <rect
                  x={barX - Math.max(2, gap / 2)}
                  y={pt}
                  width={barWidth + Math.max(4, gap)}
                  height={plotH + 18}
                  fill="transparent"
                  onClick={() => {
                    triggerLightHaptic(hapticEnabled);
                    setSelectedBarIdx(index);
                  }}
                  onMouseEnter={() => setSelectedBarIdx(index)}
                  className="cursor-pointer"
                />
              </g>
            );
          })}
        </svg>

        {activeSelectedBar && (
          <div className="flex items-baseline gap-2 mt-1.5 text-[10px] num">
            <span className="text-[var(--muted)] shrink-0">{activeSelectedBar.fullDate}</span>
            <span className="text-[var(--faint)] truncate">
              {STACK_CATEGORIES.filter((cat) => (activeSelectedBar.breakdown[cat] || 0) > 0)
                .map((cat) => SHORT_CATEGORY[cat])
                .join(' · ') || 'nothing logged'}
            </span>
            <span className="text-[var(--ink)] font-medium ml-auto shrink-0">₦{formatNaira(activeSelectedBar.total)}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2.5">
          {CATEGORIES.map((cat) => (
            <span key={cat.id} className="flex items-center gap-1 text-[9.5px] text-[var(--faint)]">
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: CATEGORY_COLORS[cat.id].hex }} />
              {SHORT_CATEGORY[cat.id]}
            </span>
          ))}
        </div>
      </section>
    );
  };

  const renderCategoryBreakdownCard = () => (
    <section key="categoryBreakdown" className="pt-4 mt-1 border-t border-[var(--line)]">
      <div className="flex items-baseline justify-between mb-2.5">
        <span className="text-[11px] text-[var(--muted)]">By category</span>
        <span className="text-[10px] text-[var(--faint)]">this month</span>
      </div>

      {totalSpent > 0 ? (
        <div className="space-y-2.5">
          {CATEGORIES.map((cat) => {
            const data = categoryTotals[cat.id];
            if (data.total <= 0) return null;
            const percent = Math.round((data.total / totalSpent) * 100);
            return (
              <div key={cat.id} className="grid grid-cols-[7px_1fr_auto] gap-x-2 items-center">
                <span className="w-[7px] h-[7px] rounded-full" style={{ backgroundColor: CATEGORY_COLORS[cat.id].hex }} />
                <span className="text-[11.5px] text-[#c3cddc]">{cat.name}</span>
                <span className="text-[11.5px] num text-[var(--ink)] font-medium">₦{formatNaira(data.total)}</span>
                <div className="col-start-2 col-span-2 h-[2px] rounded-full bg-[var(--track)] mt-1 overflow-hidden">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${percent}%`, backgroundColor: CATEGORY_COLORS[cat.id].hex }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[11px] text-[var(--faint)] pb-1">Nothing logged in this month yet.</p>
      )}
    </section>
  );

  const renderRecentFeedCard = () => (
    <section key="recentFeed" className="pt-4 mt-1 border-t border-[var(--line)]">
      <RecentTransactions
        transactions={monthTransactions}
        pending={pendingEntries}
        onDiscardPending={onDiscardPending}
        onDeleteTransaction={onDeleteTransaction}
        deletingId={deletingId}
        hapticEnabled={hapticEnabled}
        title="Entries"
        onRetryPending={onRetryPending}
      />
    </section>
  );

  const renderCardById = (cardId: StatsCardId) => {
    switch (cardId) {
      case 'totalSpend':
        return renderTotalSpendCard();
      case 'scoreChart':
        return renderStackedBarChartCard();
      case 'categoryBreakdown':
        return renderCategoryBreakdownCard();
      case 'recentFeed':
        return renderRecentFeedCard();
      default:
        return null;
    }
  };

  const otherCards = DEFAULT_CARDS.filter((card) => card.visible && card.id !== 'totalSpend');

  return (
    <div className="w-full max-w-md mx-auto px-5 pb-28 pt-1">
      {error && (
        <div className="flex items-start gap-2 mb-4 px-3 py-2.5 rounded-xl bg-rose-500/[.07] border border-rose-500/30 text-rose-200 text-[11px]">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <div className="flex-1">{error}</div>
          <button
            type="button"
            onClick={handleRefresh}
            className="px-2 py-0.5 rounded-md bg-rose-500/20 border border-rose-400/30 font-semibold shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {snapshot?.warnings?.length ? (
        <div className="mb-4 px-3 py-2.5 rounded-xl bg-amber-500/[.06] border border-amber-500/25 text-amber-200/90 text-[10.5px] space-y-1">
          {snapshot.warnings.map((warning, index) => (
            <p key={index}>{warning}</p>
          ))}
          {snapshot.warnings.some((warning) => /tab shows/i.test(warning)) && (
            <button
              type="button"
              onClick={handleReconcile}
              disabled={isReconciling}
              className="mt-1 text-[10.5px] font-semibold text-amber-300 underline underline-offset-2 disabled:opacity-60 cursor-pointer"
            >
              {isReconciling ? 'Reconciling…' : 'Adopt what was typed in the sheet'}
            </button>
          )}
        </div>
      ) : null}

      {renderTotalSpendCard()}

      <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-1 -mx-1 px-1 mt-4">
        {monthChips.map((key) => {
          const isActive = key === activeMonth;
          const [year, month] = key.split('-');
          const short = new Date(Number(year), Number(month) - 1, 1).toLocaleDateString(undefined, {
            month: 'short',
          });
          const label = year === String(new Date().getFullYear()) ? short : `${short} '${year.slice(2)}`;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                triggerLightHaptic(hapticEnabled);
                onSelectMonth(key);
              }}
              className={`shrink-0 px-3 py-1.5 rounded-full text-[10.5px] font-medium border transition cursor-pointer ${
                isActive
                  ? 'border-transparent'
                  : 'border-[var(--line)] text-[#a9b5c6] hover:text-[var(--ink)]'
              }`}
              style={isActive ? { backgroundColor: 'var(--accent-color)', color: 'var(--accent-ink)' } : undefined}
            >
              {label}
            </button>
          );
        })}
      </div>

      {otherCards.map((card) => renderCardById(card.id))}

      <button
        type="button"
        onClick={handleExportCSV}
        disabled={monthTransactions.length === 0}
        className="w-full mt-4 py-3 text-[10.5px] text-[var(--faint)] hover:text-[var(--muted)] transition disabled:opacity-40 cursor-pointer"
      >
        Export {monthTransactions.length} {monthTransactions.length === 1 ? 'entry' : 'entries'} as CSV
      </button>
    </div>
  );
};
