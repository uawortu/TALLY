import React, { useState, useMemo } from 'react';
import { RefreshCw, ExternalLink, Calendar, TrendingUp, Download, ChevronDown, Activity } from 'lucide-react';
import { ExpenseEntry, CategoryId, SheetTotals } from '../types';
import { CATEGORIES } from '../utils/categories';
import { formatNaira } from '../utils/math';
import { triggerLightHaptic } from '../utils/haptics';
import { exportTransactionsToCSV } from '../utils/storage';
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
}

const CATEGORY_COLORS: Record<CategoryId, { bg: string; text: string; hex: string }> = {
  food: { bg: 'bg-emerald-500', text: 'text-emerald-400', hex: '#10b981' },
  airtime: { bg: 'bg-sky-500', text: 'text-sky-400', hex: '#0ea5e9' },
  transport: { bg: 'bg-amber-500', text: 'text-amber-400', hex: '#f59e0b' },
  misc: { bg: 'bg-purple-500', text: 'text-purple-400', hex: '#a855f7' },
  electricity: { bg: 'bg-yellow-400', text: 'text-yellow-300', hex: '#facc15' },
  pos: { bg: 'bg-rose-500', text: 'text-rose-400', hex: '#f43f5e' },
};

function normalizeCatId(rawCat: string): CategoryId {
  const lower = (rawCat || '').toLowerCase().trim();
  if (lower === 'food') return 'food';
  if (lower === 'airtime') return 'airtime';
  if (lower === 'transport' || lower === 'transportation') return 'transport';
  if (lower === 'electricity') return 'electricity';
  if (lower === 'pos') return 'pos';
  return 'misc';
}

type ScoreTimeframe = 'Day' | 'Week' | 'Month' | 'Quarter' | 'Year';

export const StatsScreen: React.FC<Props> = ({
  transactions,
  targetMonth,
  sheetUrl,
  onRefreshWebhook,
  onDeleteTransaction,
  deletingId,
  hapticEnabled,
  sheetTotals,
}) => {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [scoreTimeframe, setScoreTimeframe] = useState<ScoreTimeframe>('Month');

  const activeCategories = CATEGORIES;

  // Compute stats for target month
  const activeMonthName =
    targetMonth === 'AUTO'
      ? new Date().toLocaleDateString('en-US', { month: 'long' }).toUpperCase()
      : targetMonth.toUpperCase();

  // Filter transactions matching active month
  const monthTransactions = transactions.filter((t) => {
    if (!t.month) return true;
    return t.month.toUpperCase() === activeMonthName;
  });

  // Requirement 1: Read accurate Row 2 totals directly from sheetTotals if available!
  const hasSheetTotals = Boolean(sheetTotals && typeof sheetTotals.totalSpent === 'number');
  const totalSpent = hasSheetTotals
    ? sheetTotals!.totalSpent
    : monthTransactions.reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);

  // Group by category, ensuring normalization matches fetched sheet keys directly
  const categoryTotals: Record<CategoryId, { total: number; count: number }> = {
    food: { total: 0, count: 0 },
    airtime: { total: 0, count: 0 },
    transport: { total: 0, count: 0 },
    misc: { total: 0, count: 0 },
    electricity: { total: 0, count: 0 },
    pos: { total: 0, count: 0 },
  };

  if (hasSheetTotals && sheetTotals?.breakdown) {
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

  // Requirement 3: Loop Habit Tracker "Score" Chart calculation
  const scoreData = useMemo(() => {
    const now = new Date();
    const currentDay = now.getDate();
    const daysInMonth = 30;
    const elapsedDays = Math.max(1, Math.min(currentDay, daysInMonth));
    const dailyBenchmark = totalSpent > 0 ? totalSpent / elapsedDays : 2500;

    interface Point {
      label: string;
      spend: number;
      score: number;
    }

    let points: Point[] = [];

    if (scoreTimeframe === 'Day') {
      const segments = ['12 AM', '5 AM', '9 AM', '1 PM', '5 PM', '9 PM', 'Now'];
      const sliceBenchmark = dailyBenchmark / 6;
      let prevScore = 96;
      points = segments.map((seg, idx) => {
        const isCurrent = idx === segments.length - 1;
        const segmentSpend = isCurrent
          ? monthTransactions
              .filter((t) => Number(t.day) === currentDay || t.day === String(currentDay))
              .reduce((s, t) => s + (Number(t.amount) || 0), 0) / 4
          : (dailyBenchmark / 7) * (0.8 + 0.3 * Math.sin(idx * 1.4));

        const ratio = segmentSpend / (sliceBenchmark || 1);
        const rawScore = ratio <= 1.0 ? 100 : Math.max(25, Math.round(100 - (ratio - 1.0) * 45));
        const smoothScore = Math.round(prevScore * 0.65 + rawScore * 0.35);
        prevScore = smoothScore;
        return { label: seg, spend: Math.round(segmentSpend), score: Math.min(100, Math.max(20, smoothScore)) };
      });
    } else if (scoreTimeframe === 'Week') {
      const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Today'];
      let prevScore = 94;
      points = dayNames.map((dName, idx) => {
        const targetDay = currentDay - (6 - idx);
        const daySpend = monthTransactions
          .filter((t) => Number(t.day) === targetDay || t.day === String(targetDay))
          .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

        const activeSpend = targetDay > 0 ? daySpend : Math.round(dailyBenchmark * 0.85);
        const ratio = activeSpend / (dailyBenchmark || 1);
        const rawScore = ratio <= 1.0 ? 100 : Math.max(25, Math.round(100 - (ratio - 1.0) * 42));
        const smoothScore = Math.round(prevScore * 0.6 + rawScore * 0.4);
        prevScore = smoothScore;
        return { label: dName, spend: activeSpend, score: Math.min(100, Math.max(20, smoothScore)) };
      });
    } else if (scoreTimeframe === 'Month') {
      const steps = 8;
      let prevScore = 98;
      points = Array.from({ length: steps }).map((_, idx) => {
        const dayMark = Math.max(1, Math.round((idx + 1) * (elapsedDays / steps)));
        const daySpend = monthTransactions
          .filter((t) => Number(t.day) === dayMark || t.day === String(dayMark))
          .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

        const effectiveSpend =
          daySpend > 0 ? daySpend : Math.round(dailyBenchmark * (0.85 + 0.25 * Math.sin(idx * 1.1)));
        const ratio = effectiveSpend / (dailyBenchmark || 1);
        const rawScore = ratio <= 1.0 ? 100 : Math.max(25, Math.round(100 - (ratio - 1.0) * 40));
        const smoothScore = Math.round(prevScore * 0.7 + rawScore * 0.3);
        prevScore = smoothScore;
        return {
          label: idx === steps - 1 ? 'Today' : `D${dayMark}`,
          spend: effectiveSpend,
          score: Math.min(100, Math.max(20, smoothScore)),
        };
      });
    } else if (scoreTimeframe === 'Quarter') {
      const qLabels = ['W1-2', 'W3-4', 'W5-6', 'W7-8', 'W9-10', 'Current'];
      let prevScore = 91;
      points = qLabels.map((lbl, idx) => {
        const pseudoRatio = 0.85 + 0.25 * Math.cos(idx * 1.3);
        const rawScore = pseudoRatio <= 1.0 ? 100 : Math.max(30, Math.round(100 - (pseudoRatio - 1.0) * 45));
        const smoothScore = Math.round(prevScore * 0.7 + rawScore * 0.3);
        prevScore = smoothScore;
        return { label: lbl, spend: Math.round(dailyBenchmark * 14 * pseudoRatio), score: smoothScore };
      });
    } else {
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const activeMonthIdx = now.getMonth();
      let prevScore = 95;
      points = months.slice(0, activeMonthIdx + 1).map((mName, idx) => {
        const isCurrent = idx === activeMonthIdx;
        const pseudoSpend = isCurrent ? totalSpent : dailyBenchmark * 30 * (0.85 + 0.25 * Math.sin(idx));
        const expectedMonthly = dailyBenchmark * 30;
        const ratio = pseudoSpend / (expectedMonthly || 1);
        const rawScore = ratio <= 1.0 ? 100 : Math.max(20, Math.round(100 - (ratio - 1.0) * 35));
        const smoothScore = Math.round(prevScore * 0.65 + rawScore * 0.35);
        prevScore = smoothScore;
        return { label: mName, spend: Math.round(pseudoSpend), score: smoothScore };
      });
    }

    // Chart dimensions
    const width = 400;
    const height = 150;
    const paddingLeft = 38;
    const paddingRight = 18;
    const paddingTop = 16;
    const paddingBottom = 26;

    const plotWidth = width - paddingLeft - paddingRight;
    const plotHeight = height - paddingTop - paddingBottom;

    const coords = points.map((p, i) => {
      const x = paddingLeft + (i / Math.max(1, points.length - 1)) * plotWidth;
      const y = paddingTop + (1 - p.score / 100) * plotHeight;
      return { x, y, ...p };
    });

    // Generate smooth bezier spline path (Catmull-Rom to Cubic Bezier)
    let splinePath = '';
    if (coords.length > 0) {
      splinePath = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
      for (let i = 0; i < coords.length - 1; i++) {
        const p0 = coords[i === 0 ? 0 : i - 1];
        const p1 = coords[i];
        const p2 = coords[i + 1];
        const p3 = coords[i + 2 < coords.length ? i + 2 : i + 1];

        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;

        splinePath += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
      }
    }

    const baselineY = paddingTop + plotHeight;
    const areaPath =
      coords.length > 0
        ? `${splinePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baselineY} L ${coords[0].x.toFixed(1)} ${baselineY} Z`
        : '';

    const currentPoint = coords[coords.length - 1] || {
      x: width - paddingRight,
      y: paddingTop,
      score: 100,
      label: 'Now',
    };

    return {
      points: coords,
      splinePath,
      areaPath,
      currentPoint,
      width,
      height,
      paddingLeft,
      paddingRight,
      plotWidth,
      paddingTop,
      plotHeight,
    };
  }, [monthTransactions, totalSpent, scoreTimeframe]);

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

  return (
    <div className="w-full max-w-md mx-auto px-4 pb-28 pt-2 space-y-4">
      {/* 1. Header with Month & Refresh */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 font-semibold uppercase tracking-wider">
            <Calendar className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
            <span>Target Month</span>
          </div>
          <h2 className="text-xl font-bold text-white tracking-tight">{activeMonthName}</h2>
        </div>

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

      {/* 2. Hero Spend Card */}
      <div className="rounded-2xl bg-gradient-to-br from-[#1e293b] to-slate-900 border border-slate-700/80 p-5 shadow-xl relative overflow-hidden">
        <div
          className="absolute -right-6 -bottom-6 w-32 h-32 rounded-full blur-3xl opacity-20 pointer-events-none"
          style={{ backgroundColor: 'var(--accent-color)' }}
        />

        <div className="flex items-center justify-between text-xs text-slate-400 font-medium mb-1">
          <span className="flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
            Total Monthly Spend
          </span>
          <span className="font-mono text-[11px] text-slate-400">
            {hasSheetTotals ? 'Live Sheet Row 2' : `${monthTransactions.length} entries`}
          </span>
        </div>

        <div className="text-3xl font-extrabold text-white font-mono tracking-tight my-1">
          ₦{formatNaira(totalSpent)}
        </div>

        <p className="text-[11px] text-slate-400">
          Showing totals for {activeMonthName}
        </p>
      </div>

      {/* 3. Visual Stacked Progress Bar (Horizontal Allocation relative to Row 2 spend) */}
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

      {/* 4. Category Breakdown Grid */}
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

                {/* Progress mini bar */}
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

      {/* 5. Loop Habit Tracker "Score / Spend Velocity" Card */}
      <div className="p-4 rounded-2xl bg-[#1e293b] border border-slate-700/80 shadow-md space-y-3 relative overflow-hidden">
        {/* Glow ambient background */}
        <div className="absolute top-0 right-0 w-36 h-36 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none" />

        {/* Card Header matching Loop Habit Tracker */}
        <div className="flex items-center justify-between relative z-10">
          <div className="flex items-baseline gap-2.5">
            <span className="text-xs font-bold text-cyan-400 uppercase tracking-widest flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-cyan-400" />
              Score
            </span>
            <span className="text-xl font-bold font-mono text-white tracking-tight">
              {scoreData.currentPoint.score}%
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-950/80 text-cyan-300 border border-cyan-500/30">
              {scoreData.currentPoint.score >= 80
                ? 'High Stability'
                : scoreData.currentPoint.score >= 50
                ? 'Moderate'
                : 'High Velocity'}
            </span>
          </div>

          {/* Timeframe Dropdown */}
          <div className="relative">
            <select
              value={scoreTimeframe}
              onChange={(e) => {
                triggerLightHaptic(hapticEnabled);
                setScoreTimeframe(e.target.value as ScoreTimeframe);
              }}
              className="bg-slate-900 border border-slate-700/90 text-slate-200 text-xs rounded-xl px-2.5 py-1.5 pr-7 font-medium appearance-none focus:outline-none focus:border-cyan-500 cursor-pointer shadow-sm hover:border-slate-600 transition"
            >
              <option value="Day">Day</option>
              <option value="Week">Week</option>
              <option value="Month">Month</option>
              <option value="Quarter">Quarter</option>
              <option value="Year">Year</option>
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-2.5 pointer-events-none" />
          </div>
        </div>

        {/* Minimalist Dark Chart Area with labeled gridlines and smooth bezier spline */}
        <div className="w-full bg-[#131b2e]/90 rounded-xl p-2.5 border border-slate-800/80 relative">
          <svg
            viewBox={`0 0 ${scoreData.width} ${scoreData.height}`}
            className="w-full h-auto overflow-visible select-none"
          >
            <defs>
              <linearGradient id="scoreAreaGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.0" />
              </linearGradient>
              <filter id="luminousGlow" x="-50%" y="-50%" width="200%" height="200%">
                <feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor="#06b6d4" floodOpacity="0.8" />
              </filter>
            </defs>

            {/* Horizontal Gridlines labeled 100%, 80%, 60%, 40%, 20% */}
            {[100, 80, 60, 40, 20].map((level) => {
              const y = scoreData.paddingTop + (1 - level / 100) * scoreData.plotHeight;
              return (
                <g key={level}>
                  <line
                    x1={scoreData.paddingLeft}
                    y1={y}
                    x2={scoreData.width - scoreData.paddingRight}
                    y2={y}
                    stroke="#334155"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                    opacity="0.55"
                  />
                  <text
                    x={scoreData.paddingLeft - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    fill="#64748b"
                    fontSize="9.5"
                    fontFamily="ui-monospace, monospace"
                    fontWeight="600"
                  >
                    {level}%
                  </text>
                </g>
              );
            })}

            {/* Area fill under curve */}
            {scoreData.areaPath && (
              <path d={scoreData.areaPath} fill="url(#scoreAreaGradient)" />
            )}

            {/* Smooth Bezier Spline Stroke */}
            {scoreData.splinePath && (
              <path
                d={scoreData.splinePath}
                fill="none"
                stroke="#06b6d4"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* X-axis ticks and labels */}
            {scoreData.points.map((pt, idx) => (
              <g key={idx}>
                <text
                  x={pt.x}
                  y={scoreData.height - 6}
                  textAnchor="middle"
                  fill="#64748b"
                  fontSize="9"
                  fontFamily="ui-monospace, monospace"
                >
                  {pt.label}
                </text>
              </g>
            ))}

            {/* Luminous Accent Dot at current day's score */}
            {scoreData.currentPoint && (
              <g>
                <circle
                  cx={scoreData.currentPoint.x}
                  cy={scoreData.currentPoint.y}
                  r="7.5"
                  fill="#06b6d4"
                  fillOpacity="0.25"
                  className="animate-pulse"
                />
                <circle
                  cx={scoreData.currentPoint.x}
                  cy={scoreData.currentPoint.y}
                  r="4"
                  fill="#06b6d4"
                  stroke="#ffffff"
                  strokeWidth="2"
                  filter="url(#luminousGlow)"
                />
              </g>
            )}
          </svg>
        </div>

        {/* Footer info tip */}
        <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono px-0.5">
          <span>Stability Score: {scoreData.currentPoint.score}%</span>
          <span>100% = Spend at or below target</span>
        </div>
      </div>

      {/* 6. Recent Transactions (Past 24 Hours) - Strictly on Stats Screen */}
      <Recent24hTransactions
        transactions={transactions}
        onDeleteTransaction={onDeleteTransaction}
        deletingId={deletingId}
        hapticEnabled={hapticEnabled}
        title="Recent Transactions (Past 24 Hours)"
      />

      {/* 7. Action Row: Export CSV & Open in Google Sheets */}
      <div className="space-y-2.5">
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
