import React, { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  ExternalLink,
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
  sheetUrl: string;
  allMonths: AllMonthsData | null;
  allMonthsLoading: boolean;
  onRequestAllMonths: () => void;
  onRefreshWebhook: () => Promise<void>;
  onDeleteTransaction: (entry: ExpenseEntry) => Promise<void>;
  deletingId: string | null;
  hapticEnabled: boolean;
  onSelectMonth: (month: string) => void;
  layout?: StatsCardLayoutItem[];
  onLayoutChange: (layout: StatsCardLayoutItem[]) => void;
  pendingEntries?: PendingEntry[];
  onDiscardPending?: (id?: string) => void;
}

const CATEGORY_COLORS: Record<CategoryId, { bg: string; text: string; hex: string }> = {
  food: { bg: 'bg-emerald-500', text: 'text-emerald-400', hex: '#10b981' },
  airtime: { bg: 'bg-sky-500', text: 'text-sky-400', hex: '#0ea5e9' },
  transport: { bg: 'bg-amber-500', text: 'text-amber-400', hex: '#f59e0b' },
  misc: { bg: 'bg-purple-500', text: 'text-purple-400', hex: '#a855f7' },
  electricity: { bg: 'bg-yellow-400', text: 'text-yellow-300', hex: '#facc15' },
  pos: { bg: 'bg-rose-500', text: 'text-rose-400', hex: '#f43f5e' },
};

const STACK_CATEGORIES: CategoryId[] = ['food', 'airtime', 'transport', 'misc', 'electricity', 'pos'];

const DEFAULT_CARDS: StatsCardLayoutItem[] = [
  { id: 'totalSpend', visible: true },
  { id: 'scoreChart', visible: true },
  { id: 'categoryBreakdown', visible: true },
  { id: 'recentFeed', visible: true },
];

const CARD_LABELS: Record<StatsCardId, { title: string; subtitle: string; icon: string }> = {
  totalSpend: { title: 'Total Spend Card', subtitle: 'Hero monthly spend summary', icon: '💳' },
  scoreChart: { title: 'Stacked Expense Bar Chart', subtitle: 'Category-segmented daily expenditure', icon: '📊' },
  categoryBreakdown: { title: 'Category Breakdown', subtitle: 'Progress bar & category allocations', icon: '📈' },
  recentFeed: { title: 'Recent Transactions Feed', subtitle: 'Today and yesterday', icon: '🕒' },
};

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

function mergeLayout(layout?: StatsCardLayoutItem[]): StatsCardLayoutItem[] {
  if (!Array.isArray(layout) || layout.length === 0) return DEFAULT_CARDS;
  const seen = new Set(layout.map((item) => item.id));
  const merged = layout.filter((item) => DEFAULT_CARDS.some((def) => def.id === item.id));
  DEFAULT_CARDS.forEach((def) => {
    if (!seen.has(def.id)) merged.push(def);
  });
  return merged;
}

export const StatsScreen: React.FC<Props> = ({
  snapshot,
  status,
  error,
  activeMonth,
  targetMonth,
  sheetUrl,
  allMonths,
  allMonthsLoading,
  onRequestAllMonths,
  onRefreshWebhook,
  onDeleteTransaction,
  deletingId,
  hapticEnabled,
  onSelectMonth,
  layout: layoutProp,
  onLayoutChange,
  pendingEntries = [],
  onDiscardPending,
}) => {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [timeframe, setTimeframe] = useState<Timeframe>('Week');
  const [isEditingLayout, setIsEditingLayout] = useState(false);
  const [selectedBarIdx, setSelectedBarIdx] = useState<number | null>(null);

  const layout = mergeLayout(layoutProp);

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

  const updateLayout = (next: StatsCardLayoutItem[]) => {
    onLayoutChange(next);
  };

  const handleMoveCard = (index: number, direction: 'up' | 'down') => {
    triggerLightHaptic(hapticEnabled);
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= layout.length) return;
    const next = [...layout];
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    updateLayout(next);
  };

  const handleToggleCardVisibility = (id: StatsCardId) => {
    triggerLightHaptic(hapticEnabled);
    updateLayout(layout.map((card) => (card.id === id ? { ...card, visible: !card.visible } : card)));
  };

  const handleResetLayout = () => {
    triggerLightHaptic(hapticEnabled);
    updateLayout(DEFAULT_CARDS);
  };

  const handleShowAllCards = () => {
    triggerLightHaptic(hapticEnabled);
    updateLayout(layout.map((card) => ({ ...card, visible: true })));
  };

  const syncedAt = snapshot?.fetchedAt
    ? new Date(snapshot.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  const renderTotalSpendCard = () => (
    <div key="totalSpend" className="rounded-2xl bg-gradient-to-br from-[#1e293b] to-slate-900 border border-slate-700/80 p-5 shadow-xl relative overflow-hidden">
      <div
        className="absolute -right-6 -bottom-6 w-32 h-32 rounded-full blur-3xl opacity-20 pointer-events-none"
        style={{ backgroundColor: 'var(--accent-color)' }}
      />

      <div className="flex items-center justify-between text-xs text-slate-400 font-medium mb-1">
        <span className="flex items-center gap-1.5">
          <TrendingUp className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
          Total Monthly Spend
        </span>

        <div className="relative flex items-center">
          <select
            value={targetMonth}
            onChange={(e) => {
              triggerLightHaptic(hapticEnabled);
              onSelectMonth(e.target.value);
            }}
            className="bg-slate-900 border border-slate-700/90 hover:border-slate-500 text-slate-200 text-[11px] font-semibold rounded-lg px-2 py-0.5 pr-6 appearance-none cursor-pointer focus:outline-none focus:border-cyan-500 transition shadow-sm"
          >
            <option value="AUTO">Current ({monthLabel(currentMonthKey())})</option>
            {monthOptions.map((key) => (
              <option key={key} value={key}>
                {monthLabel(key)}
              </option>
            ))}
          </select>
          <ChevronDown className="w-3 h-3 text-slate-400 absolute right-1.5 pointer-events-none" />
        </div>
      </div>

      <div className="text-3xl font-extrabold text-white font-mono tracking-tight my-1">
        {snapshot ? `₦${formatNaira(totalSpent)}` : status === 'error' ? '—' : 'Loading…'}
      </div>

      {snapshot?.budget && snapshot.budget.total > 0 && (
        <div className="flex items-center justify-between text-xs py-1 px-2.5 rounded-lg bg-slate-900/80 border border-slate-700/60 my-2">
          <div className="flex items-center gap-1.5 text-slate-300">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">Target Budget</span>
            <span className="font-mono font-bold text-white">₦{formatNaira(snapshot.budget.total)}</span>
          </div>
          <div className="text-right font-mono text-[11px]">
            {snapshot.budget.total >= totalSpent ? (
              <span className="text-emerald-400 font-semibold">
                ₦{formatNaira(snapshot.budget.total - totalSpent)} left
              </span>
            ) : (
              <span className="text-rose-400 font-semibold">
                ₦{formatNaira(totalSpent - snapshot.budget.total)} over
              </span>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>
          Showing <strong className="text-slate-200">{activeMonthName}</strong>
        </span>
        <span className="font-mono">
          {snapshot ? `${monthTransactions.length} entries${syncedAt ? ` · ${syncedAt}` : ''}` : 'Not loaded'}
        </span>
      </div>
    </div>
  );

  const renderStackedBarChartCard = () => {
    const maxVal = Math.max(...chartBars.map((bar) => bar.total), 0);
    const niceMax = maxVal > 0 ? Math.max(5000, Math.ceil((maxVal * 1.15) / 1000) * 1000) : 5000;

    const svgWidth = 420;
    const svgHeight = 175;
    const paddingLeft = 44;
    const paddingRight = 14;
    const paddingTop = 16;
    const paddingBottom = 26;

    const plotWidth = svgWidth - paddingLeft - paddingRight;
    const plotHeight = svgHeight - paddingTop - paddingBottom;
    const baselineY = paddingTop + plotHeight;

    const count = chartBars.length || 1;
    const gap = count > 20 ? 3 : count > 10 ? 6 : 14;
    const totalGap = gap * (count - 1);
    const barWidth = Math.max(4, Math.min(32, (plotWidth - totalGap) / count));
    const effectivePlotWidth = count * barWidth + totalGap;
    const startX = paddingLeft + (plotWidth - effectivePlotWidth) / 2;
    const gridTicks = [niceMax, niceMax * 0.66, niceMax * 0.33, 0];
    const needsAll = timeframe === 'Quarter' || timeframe === 'Year';

    return (
      <div key="scoreChart" className="p-4 rounded-2xl bg-[#1e293b] border border-slate-700/80 shadow-md space-y-3 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-36 h-36 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="flex items-center justify-between relative z-10">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-cyan-400 uppercase tracking-widest flex items-center gap-1.5">
              <BarChart3 className="w-3.5 h-3.5 text-cyan-400" />
              Expense Distribution
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-950/80 text-cyan-300 border border-cyan-500/30">
              Stacked
            </span>
          </div>

          <div className="relative">
            <select
              value={timeframe}
              onChange={(e) => {
                triggerLightHaptic(hapticEnabled);
                setTimeframe(e.target.value as Timeframe);
                setSelectedBarIdx(null);
              }}
              className="bg-slate-900 border border-slate-700/90 text-slate-200 text-xs rounded-xl px-2.5 py-1.5 pr-7 font-medium appearance-none focus:outline-none focus:border-cyan-500 cursor-pointer shadow-sm hover:border-slate-600 transition"
            >
              <option value="Week">Week</option>
              <option value="Month">Month (Daily)</option>
              <option value="Quarter">Quarter (Weekly)</option>
              <option value="Year">Year (Monthly)</option>
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-2.5 pointer-events-none" />
          </div>
        </div>

        {needsAll && !allMonths && (
          <p className="text-[10px] text-slate-400 font-mono flex items-center gap-1.5">
            <RefreshCw className={`w-3 h-3 ${allMonthsLoading ? 'animate-spin' : ''}`} />
            {allMonthsLoading ? 'Loading every month from the ledger…' : 'Tap refresh if this stays empty.'}
          </p>
        )}

        <div className="w-full bg-[#131b2e]/90 rounded-xl p-2.5 border border-slate-800/80 relative">
          <svg viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="w-full h-auto overflow-visible select-none">
            {gridTicks.map((tick, index) => {
              const y = paddingTop + (1 - tick / niceMax) * plotHeight;
              return (
                <g key={index}>
                  <line
                    x1={paddingLeft - 4}
                    y1={y}
                    x2={svgWidth - paddingRight}
                    y2={y}
                    stroke="#334155"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                    opacity="0.5"
                  />
                  <text
                    x={paddingLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    fill="#64748b"
                    fontSize="9"
                    fontFamily="ui-monospace, monospace"
                    fontWeight="600"
                  >
                    ₦{formatCompact(tick)}
                  </text>
                </g>
              );
            })}

            {chartBars.map((bar, index) => {
              const barX = startX + index * (barWidth + gap);
              const isSelected = activeSelectedBar?.id === bar.id;
              let currentBottomY = baselineY;
              const renderedSegments = bar.segments.map((segment, segmentIndex) => {
                const segmentHeight = Math.max(1.5, (segment.amount / niceMax) * plotHeight);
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
                    rx={segmentIndex === bar.segments.length - 1 ? 2.5 : 0}
                    className="transition-all duration-300 pointer-events-none"
                  />
                );
              });

              return (
                <g key={bar.id}>
                  {isSelected && (
                    <rect
                      x={barX - 2.5}
                      y={paddingTop}
                      width={barWidth + 5}
                      height={plotHeight + 2}
                      fill="#06b6d4"
                      fillOpacity="0.12"
                      rx="4"
                    />
                  )}

                  {bar.total === 0 ? (
                    <rect x={barX} y={baselineY - 2} width={barWidth} height={2} fill="#334155" rx="1" />
                  ) : (
                    renderedSegments
                  )}

                  {isSelected && (
                    <circle
                      cx={barX + barWidth / 2}
                      cy={Math.max(paddingTop + 4, currentBottomY - 4)}
                      r="2.5"
                      fill="#00f59b"
                      stroke="#ffffff"
                      strokeWidth="1"
                    />
                  )}

                  {bar.label && (
                    <text
                      x={barX + barWidth / 2}
                      y={svgHeight - 8}
                      textAnchor="middle"
                      fill={isSelected ? '#06b6d4' : '#64748b'}
                      fontSize={count > 20 ? '7.5' : '9'}
                      fontWeight={isSelected ? 'bold' : 'normal'}
                      fontFamily="ui-monospace, monospace"
                      className="pointer-events-none"
                    >
                      {bar.label}
                    </text>
                  )}

                  <rect
                    x={barX - Math.max(2, gap / 2)}
                    y={paddingTop}
                    width={barWidth + Math.max(4, gap)}
                    height={plotHeight + 22}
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
        </div>

        {activeSelectedBar && (
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-700/80 shadow-md space-y-2">
            <div className="flex items-center justify-between pb-1.5 border-b border-slate-800 text-xs">
              <div className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-cyan-400" />
                <span className="font-bold text-white">{activeSelectedBar.fullDate}</span>
              </div>
              <span className="font-mono font-extrabold text-white text-sm">
                Total: ₦{formatNaira(activeSelectedBar.total)}
              </span>
            </div>

            {activeSelectedBar.total > 0 ? (
              <div className="grid grid-cols-2 gap-1.5">
                {STACK_CATEGORIES.map((catId) => {
                  const amount = activeSelectedBar.breakdown[catId] || 0;
                  if (amount <= 0) return null;
                  const cat = CATEGORY_MAP[catId];
                  const percent = Math.round((amount / activeSelectedBar.total) * 100);
                  return (
                    <div
                      key={catId}
                      className="flex items-center justify-between p-2 rounded-lg bg-slate-950/70 border border-slate-800 text-xs"
                    >
                      <span className="flex items-center gap-1.5 truncate text-slate-300">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: CATEGORY_COLORS[catId].hex }} />
                        <span className="truncate">
                          {cat?.emoji} {cat?.name}
                        </span>
                      </span>
                      <span className="font-mono font-bold text-white shrink-0 ml-1">
                        ₦{formatNaira(amount)}
                        <span className="text-[10px] text-slate-400 ml-1 font-normal font-mono">{percent}%</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] text-slate-400 font-mono text-center py-1">₦0 recorded • No expenses for this date</p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-1 text-[10px] text-slate-400 border-t border-slate-800/80">
          {CATEGORIES.map((cat) => (
            <div key={cat.id} className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: CATEGORY_COLORS[cat.id].hex }} />
              <span className="text-slate-300">{cat.name}</span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderCategoryBreakdownCard = () => (
    <div key="categoryBreakdown" className="space-y-4">
      <div className="p-4 rounded-2xl bg-[#1e293b] border border-slate-700/80 shadow-md space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-300 uppercase tracking-wider">Spending Distribution</span>
          <span className="font-mono text-slate-400 text-[11px]">
            {totalSpent > 0 ? '100% of Total' : 'No spend recorded'}
          </span>
        </div>

        <div className="w-full h-3 bg-slate-900 rounded-full overflow-hidden flex shadow-inner">
          {totalSpent > 0 ? (
            CATEGORIES.map((cat) => {
              const data = categoryTotals[cat.id];
              const percent = (data.total / totalSpent) * 100;
              if (percent <= 0) return null;
              return (
                <div
                  key={cat.id}
                  style={{ width: `${percent}%`, backgroundColor: CATEGORY_COLORS[cat.id].hex }}
                  className="h-full transition-all duration-500 first:rounded-l-full last:rounded-r-full"
                  title={`${cat.name}: ₦${formatNaira(data.total)} (${Math.round(percent)}%)`}
                />
              );
            })
          ) : (
            <div className="w-full h-full bg-slate-800 rounded-full" />
          )}
        </div>

        {totalSpent > 0 && (
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 pt-1 text-[11px]">
            {CATEGORIES.map((cat) => {
              const data = categoryTotals[cat.id];
              if (data.total <= 0) return null;
              const percent = Math.round((data.total / totalSpent) * 100);
              return (
                <div key={cat.id} className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: CATEGORY_COLORS[cat.id].hex }} />
                  <span className="text-slate-300 font-medium">
                    {cat.emoji} {cat.name}
                  </span>
                  <span className="text-slate-400 font-mono text-[10px]">{percent}%</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2.5">Category Breakdown</h3>
        <div className="grid grid-cols-2 gap-2.5">
          {CATEGORIES.map((cat) => {
            const data = categoryTotals[cat.id];
            const percent = totalSpent > 0 ? Math.round((data.total / totalSpent) * 100) : 0;
            return (
              <div
                key={cat.id}
                className="p-3 rounded-2xl bg-[#1e293b]/80 border border-slate-700/70 shadow-md relative overflow-hidden"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-lg">{cat.emoji}</span>
                    <span className="text-xs font-bold text-white truncate">{cat.name}</span>
                  </div>
                  <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                    {percent}%
                  </span>
                </div>

                <div className="text-sm font-bold font-mono text-white mb-2">₦{formatNaira(data.total)}</div>

                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${percent}%`, backgroundColor: CATEGORY_COLORS[cat.id].hex }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  const renderRecentFeedCard = () => {
    const feedTitle = isCurrentMonth
      ? 'Recent Transactions (Today & Yesterday)'
      : `${activeMonthName} Transactions (${monthTransactions.length})`;

    return (
      <div key="recentFeed">
        <RecentTransactions
          transactions={monthTransactions}
          pending={pendingEntries}
          onDiscardPending={onDiscardPending}
          onDeleteTransaction={onDeleteTransaction}
          deletingId={deletingId}
          hapticEnabled={hapticEnabled}
          title={feedTitle}
          recentOnly={isCurrentMonth}
        />
      </div>
    );
  };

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

  const visibleCards = layout.filter((card) => card.visible);

  return (
    <div className="w-full max-w-md mx-auto px-4 pb-28 pt-2 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 font-semibold uppercase tracking-wider">
            <Calendar className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
            <span>Target Month</span>
          </div>
          <h2 className="text-xl font-bold text-white tracking-tight">{activeMonthName}</h2>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setIsEditingLayout(!isEditingLayout);
            }}
            className={`p-2.5 rounded-xl border transition flex items-center gap-1.5 text-xs font-semibold shadow-sm cursor-pointer ${
              isEditingLayout
                ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-bold shadow-cyan-500/20'
                : 'bg-[#1e293b] hover:bg-slate-700 text-slate-300 border-slate-700'
            }`}
            title="Customize dashboard cards and order"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{isEditingLayout ? 'Done' : 'Edit Layout'}</span>
          </button>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="p-2.5 rounded-xl bg-[#1e293b] hover:bg-slate-700 active:scale-95 border border-slate-700 text-slate-300 transition flex items-center gap-1.5 text-xs font-semibold shadow-sm cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
              style={{ color: 'var(--accent-color)' }}
            />
            <span>{isRefreshing ? 'Syncing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-[11px]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="font-semibold">Could not load {monthLabel(activeMonth)}</p>
            <p className="opacity-80">{error}</p>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            className="px-2 py-1 rounded-lg bg-rose-500/20 border border-rose-400/40 font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {snapshot?.warnings?.length ? (
        <div className="p-3 rounded-xl bg-amber-950/50 border border-amber-500/40 text-amber-200 text-[11px] space-y-1">
          {snapshot.warnings.map((warning, index) => (
            <p key={index}>{warning}</p>
          ))}
        </div>
      ) : null}

      {isEditingLayout && (
        <div className="p-4 rounded-2xl bg-[#1a2333] border border-cyan-500/40 shadow-xl space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm">🎛️</span>
              <div>
                <h3 className="text-xs font-bold text-white uppercase tracking-wider">Customize Dashboard</h3>
                <p className="text-[11px] text-slate-400">Reorder cards or toggle visibility</p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleResetLayout}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium transition flex items-center gap-1 cursor-pointer border border-slate-700"
                title="Reset layout to default"
              >
                <RotateCcw className="w-3 h-3 text-slate-400" />
                <span className="text-[11px]">Reset</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerLightHaptic(hapticEnabled);
                  setIsEditingLayout(false);
                }}
                className="py-1 px-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5 stroke-[3]" />
                <span>Done</span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            {layout.map((item, index) => {
              const meta = CARD_LABELS[item.id];
              return (
                <div
                  key={item.id}
                  className={`flex items-center justify-between p-2.5 rounded-xl border transition ${
                    item.visible
                      ? 'bg-slate-900/90 border-slate-700/80 text-white'
                      : 'bg-slate-950/60 border-slate-800/80 text-slate-500 opacity-60'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-base shrink-0">{meta.icon}</span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold truncate">{meta.title}</span>
                        {!item.visible && (
                          <span className="text-[9px] font-mono px-1.5 py-0.2 bg-slate-800 text-slate-400 rounded">
                            Hidden
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-400 truncate">{meta.subtitle}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleMoveCard(index, 'up')}
                      disabled={index === 0}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                      title="Move up"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleMoveCard(index, 'down')}
                      disabled={index === layout.length - 1}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                      title="Move down"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleCardVisibility(item.id)}
                      className={`p-1.5 rounded-lg transition cursor-pointer ml-1 ${
                        item.visible
                          ? 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30'
                          : 'bg-slate-800 text-slate-500 hover:text-slate-300'
                      }`}
                      title={item.visible ? 'Hide card' : 'Show card'}
                    >
                      {item.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {visibleCards.length === 0 ? (
        <div className="p-8 rounded-2xl bg-[#1e293b] border border-slate-700 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-300">All dashboard cards are currently hidden.</p>
          <p className="text-xs text-slate-500">Use "Edit Layout" to show cards or restore defaults.</p>
          <button
            type="button"
            onClick={handleShowAllCards}
            className="px-4 py-2 rounded-xl bg-cyan-500 text-slate-950 font-bold text-xs cursor-pointer hover:bg-cyan-400 transition"
          >
            Show All Cards
          </button>
        </div>
      ) : (
        visibleCards.map((item) => renderCardById(item.id))
      )}

      <div className="space-y-2.5 pt-2">
        <button
          type="button"
          onClick={handleExportCSV}
          disabled={monthTransactions.length === 0}
          className="w-full py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-[0.98] border border-slate-700 text-white font-medium text-xs transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
        >
          <Download className="w-4 h-4 text-emerald-400" />
          <span>Export CSV ({monthTransactions.length} Records)</span>
        </button>

        {sheetUrl ? (
          <a
            href={sheetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full py-3.5 px-4 rounded-xl active:scale-[0.98] text-slate-950 font-bold text-sm transition flex items-center justify-center gap-2 shadow-lg cursor-pointer"
            style={{ backgroundColor: 'var(--accent-color)' }}
          >
            <span>Open in Google Sheets</span>
            <ExternalLink className="w-4 h-4" />
          </a>
        ) : (
          <div className="p-3 rounded-xl bg-[#1e293b] border border-slate-700/80 text-center">
            <p className="text-xs text-slate-400 mb-1">
              Configure your Google Sheet URL in Settings for 1-tap deep-linking.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
