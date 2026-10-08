import React, { useState, useMemo } from 'react';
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
} from 'lucide-react';
import { ExpenseEntry, CategoryId, SheetTotals, StatsCardId, StatsCardLayoutItem } from '../types';
import { CATEGORIES, CATEGORY_MAP } from '../utils/categories';
import { formatNaira } from '../utils/math';
import { triggerLightHaptic } from '../utils/haptics';
import { exportTransactionsToCSV, MONTH_NAMES, normalizeMonthName, getCurrentMonthName } from '../utils/storage';
import { Recent24hTransactions } from './Recent24hTransactions';

interface Props {
  transactions: ExpenseEntry[];
  targetMonth: string;
  sheetUrl: string;
  onRefreshWebhook: () => Promise<void>;
  onDeleteTransaction: (entry: ExpenseEntry) => Promise<void>;
  deletingId: string | null;
  hapticEnabled: boolean;
  sheetTotals?: SheetTotals | null;
  onSelectMonth?: (month: string) => void;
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

function normalizeCatId(rawCat: string): CategoryId {
  const lower = (rawCat || '').toLowerCase().trim();
  if (lower === 'food' || lower.includes('food') || lower.includes('groc')) return 'food';
  if (lower === 'airtime' || lower.includes('airtime') || lower.includes('data')) return 'airtime';
  if (lower === 'transport' || lower === 'transportation' || lower.includes('transport') || lower.includes('ride') || lower.includes('fuel')) return 'transport';
  if (lower === 'electricity' || lower.includes('electric') || lower.includes('light') || lower.includes('nepa') || lower.includes('power')) return 'electricity';
  if (lower === 'pos' || lower.includes('pos') || lower.includes('charge') || lower.includes('atm')) return 'pos';
  return 'misc';
}

function formatCompact(val: number): string {
  if (val >= 1000000) return `${(val / 1000000).toFixed(1)}m`;
  if (val >= 1000) return `${Math.round(val / 1000)}k`;
  return String(Math.round(val));
}

type ScoreTimeframe = 'Week' | 'Month' | 'Quarter' | 'Year';

const DEFAULT_CARDS: StatsCardLayoutItem[] = [
  { id: 'totalSpend', visible: true },
  { id: 'scoreChart', visible: true },
  { id: 'categoryBreakdown', visible: true },
  { id: 'recentFeed', visible: true },
];

const CARD_LABELS: Record<StatsCardId, { title: string; subtitle: string; icon: string }> = {
  totalSpend: {
    title: 'Total Spend Card',
    subtitle: 'Hero monthly spend summary',
    icon: '💳',
  },
  scoreChart: {
    title: 'Stacked Expense Bar Chart',
    subtitle: 'Category-segmented daily expenditure',
    icon: '📊',
  },
  categoryBreakdown: {
    title: 'Category Breakdown',
    subtitle: 'Progress bar & category allocations',
    icon: '📈',
  },
  recentFeed: {
    title: 'Recent Transactions Feed',
    subtitle: 'Past 24 hours transactions',
    icon: '🕒',
  },
};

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

export const StatsScreen: React.FC<Props> = ({
  transactions,
  targetMonth,
  sheetUrl,
  onRefreshWebhook,
  onDeleteTransaction,
  deletingId,
  hapticEnabled,
  sheetTotals,
  onSelectMonth,
}) => {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [scoreTimeframe, setScoreTimeframe] = useState<ScoreTimeframe>('Week');
  const [isEditingLayout, setIsEditingLayout] = useState(false);
  const [selectedBarIdx, setSelectedBarIdx] = useState<number | null>(null);

  // Load customizable dashboard layout from localStorage
  const [layout, setLayout] = useState<StatsCardLayoutItem[]>(() => {
    try {
      const raw = localStorage.getItem('nairatrack_stats_layout');
      if (!raw) return DEFAULT_CARDS;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const existing = new Set(parsed.map((p: StatsCardLayoutItem) => p.id));
        const result = [...parsed];
        DEFAULT_CARDS.forEach((def) => {
          if (!existing.has(def.id)) {
            result.push(def);
          }
        });
        return result;
      }
      return DEFAULT_CARDS;
    } catch {
      return DEFAULT_CARDS;
    }
  });

  const activeCategories = CATEGORIES;

  // Compute stats for target month
  const activeMonthName =
    !targetMonth || targetMonth === 'AUTO'
      ? getCurrentMonthName()
      : normalizeMonthName(targetMonth);

  const getTxMonth = (t: ExpenseEntry): string => {
    if (t.month) {
      const norm = normalizeMonthName(t.month);
      if (norm) return norm;
    }
    if (t.date && typeof t.date === 'string' && t.date.includes('-')) {
      const parts = t.date.split('-');
      const mNum = parseInt(parts[1], 10);
      if (mNum >= 1 && mNum <= 12) {
        return MONTH_NAMES[mNum - 1];
      }
    }
    if (t.timestamp) {
      const d = new Date(t.timestamp);
      if (!isNaN(d.getTime())) {
        return MONTH_NAMES[d.getMonth()];
      }
    }
    return '';
  };

  // Filter transactions matching active month
  const monthTransactions = transactions.filter((t) => {
    return getTxMonth(t) === activeMonthName;
  });

  // Read Row 2 totals directly from sheetTotals if available for this specific month
  const hasSheetTotals = Boolean(
    sheetTotals &&
    typeof sheetTotals.totalSpent === 'number' &&
    sheetTotals.month &&
    normalizeMonthName(sheetTotals.month) === activeMonthName
  );

  const localTransactionsTotal = monthTransactions.reduce(
    (acc, curr) => acc + (Number(curr.amount) || 0),
    0
  );

  const totalSpent = hasSheetTotals && sheetTotals!.totalSpent > 0
    ? sheetTotals!.totalSpent
    : localTransactionsTotal;

  // Group by category, ensuring normalization matches fetched sheet keys directly
  const categoryTotals: Record<CategoryId, { total: number; count: number }> = {
    food: { total: 0, count: 0 },
    airtime: { total: 0, count: 0 },
    transport: { total: 0, count: 0 },
    misc: { total: 0, count: 0 },
    electricity: { total: 0, count: 0 },
    pos: { total: 0, count: 0 },
  };

  const hasValidSheetBreakdown = hasSheetTotals && sheetTotals?.breakdown && Object.values(sheetTotals.breakdown).some((v) => Number(v) > 0);

  if (hasValidSheetBreakdown && sheetTotals?.breakdown) {
    Object.entries(sheetTotals.breakdown).forEach(([key, val]) => {
      const catId = normalizeCatId(key);
      if (categoryTotals[catId]) {
        categoryTotals[catId].total = Number(val) || 0;
      }
    });
    // Add transaction count per category from local ledger
    monthTransactions.forEach((t) => {
      const catId = normalizeCatId(t.category);
      if (categoryTotals[catId]) {
        categoryTotals[catId].count += 1;
      }
    });
  } else {
    monthTransactions.forEach((t) => {
      const catId = normalizeCatId(t.category);
      const cat = categoryTotals[catId] || categoryTotals.misc;
      cat.total += Number(t.amount) || 0;
      cat.count += 1;
    });
  }

  // 1. Compute Stacked Bar Chart data based on selected Timeframe
  const chartBars: BarData[] = useMemo(() => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonthIdx = now.getMonth();

    const getTxCat = (t: ExpenseEntry): CategoryId => normalizeCatId(t.category);

    if (scoreTimeframe === 'Week') {
      // Past 7 days up to today
      const days: BarData[] = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(now.getDate() - i);
        const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const dayNum = String(d.getDate()).padStart(2, '0');
        const dayName = i === 0 ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' });
        const fullDate = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

        const breakdown: Record<CategoryId, number> = {
          food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0,
        };

        transactions.forEach((t) => {
          const matchesIso = t.date === iso;
          const matchesDay = (String(t.day) === dayNum || Number(t.day) === d.getDate()) &&
            (!t.month || t.month.toUpperCase() === d.toLocaleDateString('en-US', { month: 'long' }).toUpperCase());
          if (matchesIso || matchesDay) {
            const cat = getTxCat(t);
            breakdown[cat] = (breakdown[cat] || 0) + (Number(t.amount) || 0);
          }
        });

        const total = Object.values(breakdown).reduce((s, a) => s + a, 0);
        const segments: BarSegment[] = STACK_CATEGORIES
          .filter((cat) => breakdown[cat] > 0)
          .map((cat) => ({
            category: cat,
            amount: breakdown[cat],
            color: CATEGORY_COLORS[cat]?.hex || '#10b981',
          }));

        days.push({
          id: iso,
          label: dayName,
          fullDate,
          total,
          breakdown,
          segments,
        });
      }
      return days;
    } else if (scoreTimeframe === 'Month') {
      let targetMonthIdx = currentMonthIdx;
      MONTH_NAMES.forEach((m, idx) => {
        if (m === activeMonthName) targetMonthIdx = idx;
      });
      const daysInMonth = new Date(currentYear, targetMonthIdx + 1, 0).getDate();
      const days: BarData[] = [];

      for (let day = 1; day <= daysInMonth; day++) {
        const dayStr = String(day).padStart(2, '0');
        const isoMonth = String(targetMonthIdx + 1).padStart(2, '0');
        const iso = `${currentYear}-${isoMonth}-${dayStr}`;
        const dObj = new Date(currentYear, targetMonthIdx, day);
        const fullDate = dObj.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        const targetMonthUpper = MONTH_NAMES[targetMonthIdx];

        const breakdown: Record<CategoryId, number> = {
          food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0,
        };

        // Iterate through ALL transactions rather than monthTransactions
        transactions.forEach((t) => {
          const isSameMonth = getTxMonth(t) === targetMonthUpper;
          const matchesDay = (t.date === iso || Number(t.day) === day || String(t.day) === dayStr) && isSameMonth;
          if (matchesDay) {
            const cat = getTxCat(t);
            breakdown[cat] = (breakdown[cat] || 0) + (Number(t.amount) || 0);
          }
        });

        const total = Object.values(breakdown).reduce((s, a) => s + a, 0);
        const segments: BarSegment[] = STACK_CATEGORIES
          .filter((cat) => breakdown[cat] > 0)
          .map((cat) => ({
            category: cat,
            amount: breakdown[cat],
            color: CATEGORY_COLORS[cat]?.hex || '#10b981',
          }));

        days.push({
          id: `day_${day}`,
          label: day % 5 === 0 || day === 1 || day === daysInMonth ? String(day) : '',
          fullDate,
          total,
          breakdown,
          segments,
        });
      }
      return days;
    } else if (scoreTimeframe === 'Quarter') {
      // 8 weekly bars over the quarter
      const weeks: BarData[] = [];
      for (let w = 7; w >= 0; w--) {
        const startD = new Date();
        startD.setDate(now.getDate() - w * 7 - 6);
        const endD = new Date();
        endD.setDate(now.getDate() - w * 7);

        const startIso = `${startD.getFullYear()}-${String(startD.getMonth() + 1).padStart(2, '0')}-${String(startD.getDate()).padStart(2, '0')}`;
        const endIso = `${endD.getFullYear()}-${String(endD.getMonth() + 1).padStart(2, '0')}-${String(endD.getDate()).padStart(2, '0')}`;

        const label = w === 0 ? 'This Wk' : `W-${w}`;
        const fullDate = `${startD.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${endD.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;

        const breakdown: Record<CategoryId, number> = {
          food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0,
        };

        const startTime = new Date(startD).setHours(0, 0, 0, 0);
        const endTime = new Date(endD).setHours(23, 59, 59, 999);

        transactions.forEach((t) => {
          let tTime = t.timestamp;
          if ((!tTime || tTime <= 0) && t.date) {
            tTime = new Date(t.date).getTime();
          }
          const matchesIso = t.date && t.date >= startIso && t.date <= endIso;
          const matchesTime = tTime && tTime >= startTime && tTime <= endTime;
          if (matchesIso || matchesTime) {
            const cat = getTxCat(t);
            breakdown[cat] = (breakdown[cat] || 0) + (Number(t.amount) || 0);
          }
        });

        const total = Object.values(breakdown).reduce((s, a) => s + a, 0);
        const segments: BarSegment[] = STACK_CATEGORIES
          .filter((cat) => breakdown[cat] > 0)
          .map((cat) => ({
            category: cat,
            amount: breakdown[cat],
            color: CATEGORY_COLORS[cat]?.hex || '#10b981',
          }));

        weeks.push({
          id: `week_${w}`,
          label,
          fullDate,
          total,
          breakdown,
          segments,
        });
      }
      return weeks;
    } else {
      // 'Year': 12 monthly bars
      const months: BarData[] = [];
      const shortNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

      for (let m = 0; m < 12; m++) {
        const mName = MONTH_NAMES[m];
        const shortName = shortNames[m];
        const fullDate = `${mName} ${currentYear}`;

        const breakdown: Record<CategoryId, number> = {
          food: 0, airtime: 0, transport: 0, misc: 0, electricity: 0, pos: 0,
        };

        transactions.forEach((t) => {
          const isMonthMatch = getTxMonth(t) === mName;
          if (isMonthMatch) {
            const cat = getTxCat(t);
            breakdown[cat] = (breakdown[cat] || 0) + (Number(t.amount) || 0);
          }
        });

        if (hasSheetTotals && mName === activeMonthName && sheetTotals?.breakdown) {
          Object.entries(sheetTotals.breakdown).forEach(([k, v]) => {
            const cat = normalizeCatId(k);
            if (breakdown[cat] !== undefined) {
              breakdown[cat] = Number(v) || breakdown[cat];
            }
          });
        }

        const total = Object.values(breakdown).reduce((s, a) => s + a, 0);
        const segments: BarSegment[] = STACK_CATEGORIES
          .filter((cat) => breakdown[cat] > 0)
          .map((cat) => ({
            category: cat,
            amount: breakdown[cat],
            color: CATEGORY_COLORS[cat]?.hex || '#10b981',
          }));

        months.push({
          id: `month_${m}`,
          label: shortName,
          fullDate,
          total,
          breakdown,
          segments,
        });
      }
      return months;
    }
  }, [scoreTimeframe, transactions, monthTransactions, activeMonthName, hasSheetTotals, sheetTotals]);

  // Selected bar for popover inspection (default to last bar or user-selected)
  const activeSelectedBar = useMemo(() => {
    if (chartBars.length === 0) return null;
    if (selectedBarIdx !== null && selectedBarIdx >= 0 && selectedBarIdx < chartBars.length) {
      return chartBars[selectedBarIdx];
    }
    return chartBars[chartBars.length - 1];
  }, [chartBars, selectedBarIdx]);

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
    exportTransactionsToCSV(transactions);
  };

  // Reordering & Visibility handlers for customizable dashboard
  const handleMoveCard = (index: number, direction: 'up' | 'down') => {
    triggerLightHaptic(hapticEnabled);
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= layout.length) return;
    const newLayout = [...layout];
    const temp = newLayout[index];
    newLayout[index] = newLayout[targetIndex];
    newLayout[targetIndex] = temp;
    setLayout(newLayout);
    try {
      localStorage.setItem('nairatrack_stats_layout', JSON.stringify(newLayout));
    } catch {}
  };

  const handleToggleCardVisibility = (id: StatsCardId) => {
    triggerLightHaptic(hapticEnabled);
    const newLayout = layout.map((c) => (c.id === id ? { ...c, visible: !c.visible } : c));
    setLayout(newLayout);
    try {
      localStorage.setItem('nairatrack_stats_layout', JSON.stringify(newLayout));
    } catch {}
  };

  const handleResetLayout = () => {
    triggerLightHaptic(hapticEnabled);
    setLayout(DEFAULT_CARDS);
    try {
      localStorage.setItem('nairatrack_stats_layout', JSON.stringify(DEFAULT_CARDS));
    } catch {}
  };

  const handleShowAllCards = () => {
    triggerLightHaptic(hapticEnabled);
    const newLayout = layout.map((c) => ({ ...c, visible: true }));
    setLayout(newLayout);
    try {
      localStorage.setItem('nairatrack_stats_layout', JSON.stringify(newLayout));
    } catch {}
  };

  // 1. Total Spend Card Renderer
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

        {/* Month Selector Dropdown */}
        <div className="relative flex items-center">
          <select
            value={targetMonth}
            onChange={(e) => {
              triggerLightHaptic(hapticEnabled);
              if (onSelectMonth) onSelectMonth(e.target.value);
            }}
            className="bg-slate-900 border border-slate-700/90 hover:border-slate-500 text-slate-200 text-[11px] font-semibold rounded-lg px-2 py-0.5 pr-6 appearance-none cursor-pointer focus:outline-none focus:border-cyan-500 transition shadow-sm"
          >
            <option value="AUTO">Current ({MONTH_NAMES[new Date().getMonth()]})</option>
            {MONTH_NAMES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <ChevronDown className="w-3 h-3 text-slate-400 absolute right-1.5 pointer-events-none" />
        </div>
      </div>

      <div className="text-3xl font-extrabold text-white font-mono tracking-tight my-1">
        ₦{formatNaira(totalSpent)}
      </div>

      {sheetTotals?.budget && sheetTotals.budget.total > 0 && (
        <div className="flex items-center justify-between text-xs py-1 px-2.5 rounded-lg bg-slate-900/80 border border-slate-700/60 my-2">
          <div className="flex items-center gap-1.5 text-slate-300">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">Target Budget</span>
            <span className="font-mono font-bold text-white">₦{formatNaira(sheetTotals.budget.total)}</span>
          </div>
          <div className="text-right font-mono text-[11px]">
            {sheetTotals.budget.total >= totalSpent ? (
              <span className="text-emerald-400 font-semibold">
                ₦{formatNaira(sheetTotals.budget.total - totalSpent)} left
              </span>
            ) : (
              <span className="text-rose-400 font-semibold">
                ₦{formatNaira(totalSpent - sheetTotals.budget.total)} over
              </span>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>
          Showing totals for <strong className="text-slate-200">{activeMonthName}</strong>
        </span>
        <span className="font-mono">
          {hasSheetTotals ? 'Live Sheet synced' : `${monthTransactions.length} entries`}
        </span>
      </div>
    </div>
  );

  // 2. STACKED DAILY EXPENSE BAR CHART RENDERER (Replacing Score Line Chart)
  const renderStackedBarChartCard = () => {
    // Determine maximum total for scaling
    const maxVal = Math.max(...chartBars.map((b) => b.total), 0);
    // Round to comfortable ceiling
    const niceMax = maxVal > 0 ? Math.max(5000, Math.ceil((maxVal * 1.15) / 1000) * 1000) : 5000;

    // SVG Layout Dimensions
    const svgWidth = 420;
    const svgHeight = 175;
    const paddingLeft = 44;
    const paddingRight = 14;
    const paddingTop = 16;
    const paddingBottom = 26;

    const plotWidth = svgWidth - paddingLeft - paddingRight;
    const plotHeight = svgHeight - paddingTop - paddingBottom;
    const baselineY = paddingTop + plotHeight;

    const count = chartBars.length;
    // Compute bar dimensions
    const gap = count > 20 ? 3 : count > 10 ? 6 : 14;
    const totalGap = gap * (count - 1);
    const barWidth = Math.max(4, Math.min(32, (plotWidth - totalGap) / count));
    const effectivePlotWidth = count * barWidth + totalGap;
    const startX = paddingLeft + (plotWidth - effectivePlotWidth) / 2;

    // Gridline levels (4 ticks: niceMax, 66%, 33%, 0)
    const gridTicks = [niceMax, niceMax * 0.66, niceMax * 0.33, 0];

    return (
      <div key="scoreChart" className="p-4 rounded-2xl bg-[#1e293b] border border-slate-700/80 shadow-md space-y-3 relative overflow-hidden">
        {/* Glow ambient background */}
        <div className="absolute top-0 right-0 w-36 h-36 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />

        {/* Card Header with Timeframe Dropdown */}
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

          {/* Timeframe Dropdown */}
          <div className="relative">
            <select
              value={scoreTimeframe}
              onChange={(e) => {
                triggerLightHaptic(hapticEnabled);
                setScoreTimeframe(e.target.value as ScoreTimeframe);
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

        {/* Minimalist Dark SVG Stacked Bar Chart Area */}
        <div className="w-full bg-[#131b2e]/90 rounded-xl p-2.5 border border-slate-800/80 relative">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            className="w-full h-auto overflow-visible select-none"
          >
            {/* Horizontal Gridlines labeled with formatted Naira */}
            {gridTicks.map((tick, i) => {
              const y = paddingTop + (1 - tick / niceMax) * plotHeight;
              return (
                <g key={i}>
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

            {/* Bars */}
            {chartBars.map((bar, idx) => {
              const barX = startX + idx * (barWidth + gap);
              const isSelected = activeSelectedBar?.id === bar.id;

              // Stack segments from baseline upwards
              let currentBottomY = baselineY;
              const renderedSegments = bar.segments.map((seg, sIdx) => {
                const segHeight = Math.max(1.5, (seg.amount / niceMax) * plotHeight);
                const segY = currentBottomY - segHeight;
                currentBottomY -= segHeight;
                const isTopSegment = sIdx === bar.segments.length - 1;

                return (
                  <rect
                    key={seg.category}
                    x={barX}
                    y={segY}
                    width={barWidth}
                    height={segHeight}
                    fill={seg.color}
                    rx={isTopSegment ? 2.5 : 0}
                    className="transition-all duration-300 pointer-events-none"
                  />
                );
              });

              return (
                <g key={bar.id}>
                  {/* Active Selection Glow Column / Backdrop */}
                  {isSelected && (
                    <rect
                      x={barX - 2.5}
                      y={paddingTop}
                      width={barWidth + 5}
                      height={plotHeight + 2}
                      fill="#06b6d4"
                      fillOpacity="0.12"
                      rx="4"
                      className="animate-pulse"
                    />
                  )}

                  {/* If bar has no spending: tiny baseline indicator capsule */}
                  {bar.total === 0 ? (
                    <rect
                      x={barX}
                      y={baselineY - 2}
                      width={barWidth}
                      height={2}
                      fill="#334155"
                      rx="1"
                      className="pointer-events-none"
                    />
                  ) : (
                    renderedSegments
                  )}

                  {/* Active Top Highlight Indicator */}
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

                  {/* X-Axis Tick Label */}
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

                  {/* Transparent Interactive Hit-Area for Easy Touch/Tap */}
                  <rect
                    x={barX - Math.max(2, gap / 2)}
                    y={paddingTop}
                    width={barWidth + Math.max(4, gap)}
                    height={plotHeight + 22}
                    fill="transparent"
                    onClick={() => {
                      triggerLightHaptic(hapticEnabled);
                      setSelectedBarIdx(idx);
                    }}
                    onMouseEnter={() => {
                      setSelectedBarIdx(idx);
                    }}
                    className="cursor-pointer"
                  />
                </g>
              );
            })}
          </svg>
        </div>

        {/* Selected Day/Period Category Breakdown Popover */}
        {activeSelectedBar && (
          <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-700/80 shadow-md space-y-2 animate-in fade-in duration-150">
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
                  const amt = activeSelectedBar.breakdown[catId] || 0;
                  if (amt <= 0) return null;
                  const cat = CATEGORY_MAP[catId];
                  const percent = Math.round((amt / activeSelectedBar.total) * 100);

                  return (
                    <div
                      key={catId}
                      className="flex items-center justify-between p-2 rounded-lg bg-slate-950/70 border border-slate-800 text-xs"
                    >
                      <span className="flex items-center gap-1.5 truncate text-slate-300">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: CATEGORY_COLORS[catId]?.hex }}
                        />
                        <span className="truncate">{cat?.emoji} {cat?.name}</span>
                      </span>
                      <span className="font-mono font-bold text-white shrink-0 ml-1">
                        ₦{formatNaira(amt)}
                        <span className="text-[10px] text-slate-400 ml-1 font-normal font-mono">
                          {percent}%
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] text-slate-400 font-mono text-center py-1">
                ₦0 recorded • No expenses for this date
              </p>
            )}
          </div>
        )}

        {/* Color Legend for Stacked Categories */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-1 text-[10px] text-slate-400 border-t border-slate-800/80">
          {activeCategories.map((cat) => (
            <div key={cat.id} className="flex items-center gap-1">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: CATEGORY_COLORS[cat.id]?.hex }}
              />
              <span className="text-slate-300">{cat.name}</span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  // 3. Category Breakdown (Stacked Progress Bar & Cards Grid) Renderer
  const renderCategoryBreakdownCard = () => (
    <div key="categoryBreakdown" className="space-y-4">
      {/* Visual Stacked Progress Bar */}
      <div className="p-4 rounded-2xl bg-[#1e293b] border border-slate-700/80 shadow-md space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-300 uppercase tracking-wider">
            Spending Distribution
          </span>
          <span className="font-mono text-slate-400 text-[11px]">
            {totalSpent > 0 ? '100% of Total' : 'No spend recorded'}
          </span>
        </div>

        {/* Multi-segment Horizontal Stacked Bar */}
        <div className="w-full h-3 bg-slate-900 rounded-full overflow-hidden flex shadow-inner">
          {totalSpent > 0 ? (
            activeCategories.map((cat) => {
              const data = categoryTotals[cat.id] || { total: 0, count: 0 };
              const percent = (data.total / totalSpent) * 100;
              if (percent <= 0) return null;
              return (
                <div
                  key={cat.id}
                  style={{
                    width: `${percent}%`,
                    backgroundColor: CATEGORY_COLORS[cat.id]?.hex || 'var(--accent-color)',
                  }}
                  className="h-full transition-all duration-500 first:rounded-l-full last:rounded-r-full"
                  title={`${cat.name}: ₦${formatNaira(data.total)} (${Math.round(percent)}%)`}
                />
              );
            })
          ) : (
            <div className="w-full h-full bg-slate-800 rounded-full" />
          )}
        </div>

        {/* Legend */}
        {totalSpent > 0 && (
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 pt-1 text-[11px]">
            {activeCategories.map((cat) => {
              const data = categoryTotals[cat.id] || { total: 0, count: 0 };
              if (data.total <= 0) return null;
              const percent = Math.round((data.total / totalSpent) * 100);
              return (
                <div key={cat.id} className="flex items-center gap-1.5">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: CATEGORY_COLORS[cat.id]?.hex || 'var(--accent-color)' }}
                  />
                  <span className="text-slate-300 font-medium">
                    {cat.emoji} {cat.name}
                  </span>
                  <span className="text-slate-400 font-mono text-[10px]">
                    {percent}%
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Category Breakdown Grid */}
      <div>
        <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2.5">
          Category Breakdown
        </h3>
        <div className="grid grid-cols-2 gap-2.5">
          {activeCategories.map((cat) => {
            const data = categoryTotals[cat.id] || { total: 0, count: 0 };
            const percent = totalSpent > 0 ? Math.round((data.total / totalSpent) * 100) : 0;
            const catColor = CATEGORY_COLORS[cat.id]?.hex || 'var(--accent-color)';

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

                <div className="text-sm font-bold font-mono text-white mb-2">
                  ₦{formatNaira(data.total)}
                </div>

                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${percent}%`,
                      backgroundColor: catColor,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  // 4. Recent Transactions Feed Renderer
  const renderRecentFeedCard = () => {
    const isCurrentMonth = activeMonthName === MONTH_NAMES[new Date().getMonth()];
    const feedTitle = isCurrentMonth
      ? 'Recent Transactions (Past 24 Hours)'
      : `${activeMonthName} Transactions (${monthTransactions.length})`;

    return (
      <div key="recentFeed">
        <Recent24hTransactions
          transactions={monthTransactions}
          onDeleteTransaction={onDeleteTransaction}
          deletingId={deletingId}
          hapticEnabled={hapticEnabled}
          title={feedTitle}
          showAllIfPastMonth={!isCurrentMonth}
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
    }
  };

  const visibleCards = layout.filter((c) => c.visible);

  return (
    <div className="w-full max-w-md mx-auto px-4 pb-28 pt-2 space-y-4">
      {/* Header with Month, Edit Layout & Refresh */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 font-semibold uppercase tracking-wider">
            <Calendar className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
            <span>Target Month</span>
          </div>
          <h2 className="text-xl font-bold text-white tracking-tight">{activeMonthName}</h2>
        </div>

        <div className="flex items-center gap-2">
          {/* Edit Layout Toggle Button */}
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

          {/* Refresh Webhook Button */}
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

      {/* Customize Dashboard Tray (When Edit Layout is active) */}
      {isEditingLayout && (
        <div className="p-4 rounded-2xl bg-[#1a2333] border border-cyan-500/40 shadow-xl space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm">🎛️</span>
              <div>
                <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                  Customize Dashboard
                </h3>
                <p className="text-[11px] text-slate-400">
                  Reorder cards or toggle visibility
                </p>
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

          {/* Cards List with Up/Down buttons and Visibility toggle */}
          <div className="space-y-1.5">
            {layout.map((item, idx) => {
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
                        <span className="text-xs font-semibold truncate">
                          {meta.title}
                        </span>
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
                    {/* Move Up */}
                    <button
                      type="button"
                      onClick={() => handleMoveCard(idx, 'up')}
                      disabled={idx === 0}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                      title="Move up"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                    </button>

                    {/* Move Down */}
                    <button
                      type="button"
                      onClick={() => handleMoveCard(idx, 'down')}
                      disabled={idx === layout.length - 1}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                      title="Move down"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>

                    {/* Toggle Visibility */}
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
                      {item.visible ? (
                        <Eye className="w-3.5 h-3.5" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Render Dashboard Cards in Customized Order */}
      {visibleCards.length === 0 ? (
        <div className="p-8 rounded-2xl bg-[#1e293b] border border-slate-700 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-300">
            All dashboard cards are currently hidden.
          </p>
          <p className="text-xs text-slate-500">
            Use "Edit Layout" to show cards or restore defaults.
          </p>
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

      {/* Action Row: Export CSV & Open in Google Sheets */}
      <div className="space-y-2.5 pt-2">
        <button
          type="button"
          onClick={handleExportCSV}
          disabled={transactions.length === 0}
          className="w-full py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-[0.98] border border-slate-700 text-white font-medium text-xs transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
        >
          <Download className="w-4 h-4 text-emerald-400" />
          <span>Export CSV ({transactions.length} Records)</span>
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
              Configure your Google Sheet URL in Config for 1-tap deep-linking.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
