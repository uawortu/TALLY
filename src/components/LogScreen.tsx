import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Check, Sparkles, Layers, AlertCircle, ArrowRight, Target, Camera, X, ImageIcon, RefreshCw, Calendar } from 'lucide-react';
import { CategoryId, ExpenseEntry, NewExpenseEntry } from '../types';
import { CATEGORIES, CATEGORY_MAP } from '../utils/categories';
import { evaluateExpression, formatNaira } from '../utils/math';
import { parseMultiItemNote } from '../utils/parser';
import { triggerLightHaptic, triggerSuccessHaptic, triggerErrorHaptic } from '../utils/haptics';
import { sanitizeNote } from '../utils/formatNote';
import { todayIso } from '../utils/dates';
import { compressImageToThumbnail } from '../utils/imageCompressor';

interface Props {
  onLogExpense: (entries: NewExpenseEntry[]) => Promise<{ ok: boolean; message?: string }>;
  hapticEnabled: boolean;
  dailyBudget?: number;
  transactions?: ExpenseEntry[];
}

function newEntryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export const LogScreen: React.FC<Props> = ({
  onLogExpense,
  hapticEnabled,
  dailyBudget,
  transactions = [],
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(todayIso());
  const [amountStr, setAmountStr] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<CategoryId>('food');
  const [noteStr, setNoteStr] = useState<string>('');
  const [receiptImage, setReceiptImage] = useState<string | null>(null);
  const [isCompressingReceipt, setIsCompressingReceipt] = useState<boolean>(false);
  const [autoSplitEnabled, setAutoSplitEnabled] = useState<boolean>(true);
  const [justLogged, setJustLogged] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isShaking, setIsShaking] = useState<boolean>(false);

  const amountInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingIdsRef = useRef<string[]>([]);

  const activeCategories = CATEGORIES;
  const categoryMap = CATEGORY_MAP;

  // Compute Today and Yesterday date strings & labels
  const dateInfo = useMemo(() => {
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);

    const formatLabel = (d: Date) => {
      const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
      const dayNum = d.getDate();
      return `${dayName}, ${dayNum}`;
    };

    const toIsoDate = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    return {
      todayLabel: formatLabel(today),
      yesterdayLabel: formatLabel(yesterday),
      todayIso: toIsoDate(today),
      yesterdayIso: toIsoDate(yesterday),
      todayDayNumber: String(today.getDate()).padStart(2, '0'),
      yesterdayDayNumber: String(yesterday.getDate()).padStart(2, '0'),
    };
  }, []);

  // Auto-focus amount input on mount
  useEffect(() => {
    const timer = setTimeout(() => {
      amountInputRef.current?.focus();
    }, 150);
    return () => clearTimeout(timer);
  }, []);

  // Live evaluation of inline math in amount field
  const evaluatedAmount = useMemo(() => {
    if (!amountStr.trim()) return null;
    return evaluateExpression(amountStr);
  }, [amountStr]);

  // Auto-split multi-item parsing
  const detectedSplitItems = useMemo(() => {
    if (!noteStr.trim()) return null;
    return parseMultiItemNote(noteStr, selectedCategory);
  }, [noteStr, selectedCategory]);

  const isMultiItem = Boolean(detectedSplitItems && detectedSplitItems.length > 0 && autoSplitEnabled);

  // Mandatory Note Validation check
  const isNoteEmpty = !noteStr.trim();

  // Calculate today's total spend so far
  const todaySpent = useMemo(() => {
    if (!transactions || transactions.length === 0) return 0;
    const today = todayIso();
    return transactions.reduce((sum, t) => {
      return t.date === today ? sum + (Number(t.amount) || 0) : sum;
    }, 0);
  }, [transactions]);

  // Daily budget monitoring calculation
  const budgetInfo = useMemo(() => {
    if (!dailyBudget || dailyBudget <= 0) return null;
    const spent = todaySpent;
    const ratio = spent / dailyBudget;
    const percent = Math.round(ratio * 100);
    const remaining = Math.max(0, dailyBudget - spent);
    const isExceeded = spent >= dailyBudget;
    const isApproaching = !isExceeded && ratio >= 0.8;
    return {
      dailyBudget,
      spent,
      percent,
      remaining,
      isExceeded,
      isApproaching,
    };
  }, [dailyBudget, todaySpent]);

  // Quick-Add Amount Chips: [+100], [+200], [+500], [+1000], [+2000], and [Clear]
  const handleQuickAdd = (value: number) => {
    triggerLightHaptic(hapticEnabled);
    setErrorMessage(null);

    if (evaluatedAmount && evaluatedAmount.value !== null) {
      const current = evaluatedAmount.value;
      const nextVal = current + value;
      setAmountStr(String(nextVal));
    } else if (!amountStr.trim()) {
      setAmountStr(String(value));
    } else {
      setAmountStr((prev) => `${prev}+${value}`);
    }

    amountInputRef.current?.focus();
  };

  const handleClearAmount = () => {
    triggerLightHaptic(hapticEnabled);
    setAmountStr('');
    setErrorMessage(null);
    amountInputRef.current?.focus();
  };

  const handleCategorySelect = (id: CategoryId) => {
    triggerLightHaptic(hapticEnabled);
    setSelectedCategory(id);
  };

  const triggerShake = (msg: string) => {
    triggerErrorHaptic(hapticEnabled);
    setErrorMessage(msg);
    setIsShaking(true);
    setTimeout(() => setIsShaking(false), 500);
  };

  // Receipt photo is compressed in the browser, then uploaded straight to Drive.
  const handleReceiptFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    triggerLightHaptic(hapticEnabled);
    setIsCompressingReceipt(true);
    setErrorMessage(null);

    try {
      const compressed = await compressImageToThumbnail(file, 1000, 0.7);
      setReceiptImage(compressed);
    } catch (err) {
      console.error('Failed to process receipt photo', err);
      triggerShake('Could not read that photo');
    } finally {
      setIsCompressingReceipt(false);
    }
  };

  const handleRemoveReceipt = () => {
    triggerLightHaptic(hapticEnabled);
    setReceiptImage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);

    // Rule 1: Mandatory Note Rule.
    if (isNoteEmpty) {
      triggerShake('Note / Details is strictly required to log');
      noteInputRef.current?.focus();
      return;
    }

    const activeIsoDate = selectedDate || dateInfo.todayIso;
    const activeDayValue = Number(activeIsoDate.slice(8, 10));
    // The entry belongs to the month of its date. The month dropdown only
    // changes what you look at; it must never decide where a purchase is filed.
    const entryMonth = activeIsoDate.slice(0, 7);

    let entriesToCreate: NewExpenseEntry[] = [];

    // Case 1: Multi-item auto-split batch logging
    if (isMultiItem && detectedSplitItems) {
      entriesToCreate = detectedSplitItems.map((item, index) => ({
        amount: item.amount,
        rawExpression: String(item.amount),
        category: item.category,
        categoryName: categoryMap[item.category].name,
        note: sanitizeNote(item.note),
        date: activeIsoDate,
        day: activeDayValue,
        month: entryMonth,
        receiptBase64: index === 0 ? receiptImage || undefined : undefined,
      }));
    } else {
      // Case 2: Standard single expense logging
      if (!amountStr.trim()) {
        triggerShake('Please enter an amount or tap a quick chip');
        amountInputRef.current?.focus();
        return;
      }

      const evalResult = evaluateExpression(amountStr);
      if (evalResult.error || evalResult.value === null || evalResult.value <= 0) {
        triggerShake(evalResult.error || 'Please enter a valid positive amount');
        amountInputRef.current?.focus();
        return;
      }

      entriesToCreate = [
        {
          amount: evalResult.value,
          rawExpression: amountStr.trim(),
          category: selectedCategory,
          categoryName: categoryMap[selectedCategory].name,
          note: sanitizeNote(noteStr.trim()),
          date: activeIsoDate,
          day: activeDayValue,
          month: entryMonth,
          receiptBase64: receiptImage || undefined,
        },
      ];
    }

    // Keep ids stable across retries so a timed-out request cannot double-book.
    if (pendingIdsRef.current.length !== entriesToCreate.length) {
      pendingIdsRef.current = entriesToCreate.map(() => newEntryId());
    }
    const payload: NewExpenseEntry[] = entriesToCreate.map((entry, index) => ({
      ...entry,
      id: pendingIdsRef.current[index],
    }));

    const draft = {
      amountStr,
      noteStr,
      category: selectedCategory,
      date: selectedDate,
      receiptImage,
    };

    // Queue-first: the App returns as soon as the entry is in the outbox.
    triggerSuccessHaptic(hapticEnabled);
    setIsSubmitting(true);
    setAmountStr('');
    setNoteStr('');
    setReceiptImage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    amountInputRef.current?.focus();

    const result = await onLogExpense(payload);
    setIsSubmitting(false);

    if (!result.ok) {
      pendingIdsRef.current = [];
      setAmountStr(draft.amountStr);
      setNoteStr(draft.noteStr);
      setSelectedCategory(draft.category);
      setSelectedDate(draft.date);
      setReceiptImage(draft.receiptImage);
      setErrorMessage(result.message || 'The sheet did not confirm the entry. Nothing was changed.');
      triggerErrorHaptic(hapticEnabled);
      return;
    }

    pendingIdsRef.current = [];
    setJustLogged(true);
    setTimeout(() => setJustLogged(false), 450);
  };

  return (
    <div className="w-full max-w-md mx-auto px-4 pb-24 pt-2">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleReceiptFileChange}
      />

      {/* 1. Date: today, yesterday, or any earlier day */}
      <div className="flex items-center justify-center gap-1.5 mb-4">
        <div className="bg-[#1e293b]/90 p-1 rounded-2xl border border-slate-700/80 flex items-center shadow-inner flex-1">
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setSelectedDate(dateInfo.todayIso);
            }}
            className={`flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              selectedDate === dateInfo.todayIso
                ? 'text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            style={
              selectedDate === dateInfo.todayIso
                ? { backgroundColor: 'var(--accent-color)' }
                : undefined
            }
          >
            <span>Today</span>
            <span className="text-[10px] opacity-80 font-mono">({dateInfo.todayLabel})</span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setSelectedDate(dateInfo.yesterdayIso);
            }}
            className={`flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              selectedDate === dateInfo.yesterdayIso
                ? 'text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            style={
              selectedDate === dateInfo.yesterdayIso
                ? { backgroundColor: 'var(--accent-color)' }
                : undefined
            }
          >
            <span>Yesterday</span>
            <span className="text-[10px] opacity-80 font-mono">({dateInfo.yesterdayLabel})</span>
          </button>
        </div>

        <label
          className={`relative shrink-0 px-3 py-2.5 rounded-2xl border text-xs font-semibold transition cursor-pointer ${
            selectedDate !== dateInfo.todayIso && selectedDate !== dateInfo.yesterdayIso
              ? 'text-slate-950 border-transparent'
              : 'bg-[#1e293b] text-slate-300 border-slate-700 hover:bg-slate-700'
          }`}
          style={
            selectedDate !== dateInfo.todayIso && selectedDate !== dateInfo.yesterdayIso
              ? { backgroundColor: 'var(--accent-color)' }
              : undefined
          }
          title="Pick another date"
        >
          <input
            type="date"
            value={selectedDate}
            max={dateInfo.todayIso}
            onChange={(e) => setSelectedDate(e.target.value || dateInfo.todayIso)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            aria-label="Pick another date"
          />
          <span className="flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5" />
            <span className="font-mono text-[10px]">
              {selectedDate !== dateInfo.todayIso && selectedDate !== dateInfo.yesterdayIso
                ? new Date(`${selectedDate}T12:00:00`).toLocaleDateString(undefined, {
                    day: 'numeric',
                    month: 'short',
                  })
                : 'Date'}
            </span>
          </span>
        </label>
      </div>

      {/* Daily Budget Monitoring Indicator (if configured) */}
      {budgetInfo && (
        <div
          className={`mb-3.5 p-3 rounded-2xl border transition-all shadow-sm ${
            budgetInfo.isExceeded
              ? 'bg-rose-950/40 border-rose-500/50 text-rose-200'
              : budgetInfo.isApproaching
              ? 'bg-amber-950/40 border-amber-500/50 text-amber-200'
              : 'bg-[#1e293b]/70 border-slate-700/70 text-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs mb-1.5 font-medium">
            <span className="flex items-center gap-1.5">
              <Target
                className="w-3.5 h-3.5"
                style={{
                  color: budgetInfo.isExceeded
                    ? '#f43f5e'
                    : budgetInfo.isApproaching
                    ? '#f59e0b'
                    : 'var(--accent-color)',
                }}
              />
              <span className="font-semibold text-white">
                {budgetInfo.isExceeded
                  ? 'Daily Limit Exceeded'
                  : budgetInfo.isApproaching
                  ? 'Approaching Daily Limit'
                  : 'Daily Spend Target'}
              </span>
            </span>

            <span className="font-mono text-[11px] font-bold">
              ₦{formatNaira(budgetInfo.spent)} / ₦{formatNaira(budgetInfo.dailyBudget)}
              <span className="ml-1 opacity-75">({budgetInfo.percent}%)</span>
            </span>
          </div>

          {/* Mini progress bar */}
          <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden mb-1.5">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                budgetInfo.isExceeded
                  ? 'bg-rose-500'
                  : budgetInfo.isApproaching
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
              }`}
              style={{
                width: `${Math.min(100, budgetInfo.percent)}%`,
                backgroundColor:
                  !budgetInfo.isExceeded && !budgetInfo.isApproaching
                    ? 'var(--accent-color)'
                    : undefined,
              }}
            />
          </div>

          <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
            <span>
              {budgetInfo.isExceeded
                ? `Exceeded by ₦${formatNaira(budgetInfo.spent - budgetInfo.dailyBudget)}`
                : `₦${formatNaira(budgetInfo.remaining)} remaining today`}
            </span>
            <span className="opacity-75">Today's Spend</span>
          </div>
        </div>
      )}

      {/* 2. Amount Input Card with Live Math Evaluation & Naira Symbol */}
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-5 shadow-xl relative overflow-hidden mb-3">
        <div className="flex items-center justify-between text-xs text-slate-400 font-medium mb-1">
          <span>Amount</span>
          {evaluatedAmount && evaluatedAmount.value !== null && evaluatedAmount.value > 0 && (
            <span className="font-mono text-emerald-400 font-semibold text-xs flex items-center gap-1 animate-in fade-in">
              <Check className="w-3 h-3 stroke-[3]" />
              = ₦{formatNaira(evaluatedAmount.value)}
            </span>
          )}
        </div>

        <div className="relative flex items-center">
          <span
            className="text-3xl font-extrabold select-none mr-2 font-mono"
            style={{ color: 'var(--accent-color)' }}
          >
            ₦
          </span>

          <input
            ref={amountInputRef}
            type="text"
            inputMode="decimal"
            value={amountStr}
            onChange={(e) => {
              setAmountStr(e.target.value);
              setErrorMessage(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                noteInputRef.current?.focus();
              }
            }}
            placeholder="0 or 2500+1200"
            className="w-full bg-transparent text-3xl font-extrabold text-white placeholder-slate-600 focus:outline-none font-mono tracking-tight"
          />
        </div>

        {evaluatedAmount?.error && (
          <p className="text-[11px] text-rose-400 mt-1 font-mono">{evaluatedAmount.error}</p>
        )}
      </div>

      {/* 3. Quick-Add Amount Chips: [+100], [+200], [+500], [+1000], [+2000], [Clear] */}
      <div className="grid grid-cols-6 gap-1.5 mb-4">
        {[100, 200, 500, 1000, 2000].map((val) => (
          <button
            key={val}
            type="button"
            onClick={() => handleQuickAdd(val)}
            className="py-2 px-1 rounded-xl bg-[#1e293b]/90 hover:bg-slate-700 active:scale-95 border border-slate-700 text-slate-200 text-xs font-mono font-bold transition flex items-center justify-center shadow-sm cursor-pointer"
          >
            +{val >= 1000 ? `${val / 1000}k` : val}
          </button>
        ))}

        <button
          type="button"
          onClick={handleClearAmount}
          className="py-2 px-1 rounded-xl bg-slate-800/80 hover:bg-rose-950/40 hover:border-rose-700/50 active:scale-95 border border-slate-700 text-slate-400 hover:text-rose-400 text-xs font-semibold transition flex items-center justify-center cursor-pointer"
        >
          Clear
        </button>
      </div>

      {/* 4. Category Selector (2x3 Grid with High-Contrast Selected State) */}
      <div className="mb-4">
        <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
          Category
        </label>
        <div className="grid grid-cols-3 gap-2">
          {activeCategories.map((cat) => {
            const isSelected = selectedCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => handleCategorySelect(cat.id)}
                className={`py-3 px-2 rounded-2xl flex flex-col items-center justify-center gap-1 transition-all duration-200 cursor-pointer border ${
                  isSelected
                    ? 'shadow-md scale-[1.02]'
                    : 'bg-[#1e293b]/80 border-slate-700/70 text-slate-300 hover:bg-slate-800'
                }`}
                style={
                  isSelected
                    ? {
                        backgroundColor: 'var(--accent-bg)',
                        borderColor: 'var(--accent-color)',
                        color: '#ffffff',
                        boxShadow: '0 0 16px var(--accent-ring)',
                      }
                    : undefined
                }
              >
                <span className="text-xl select-none">{cat.emoji}</span>
                <span className="text-xs font-bold truncate max-w-full tracking-tight">
                  {cat.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 5. Note / Details Input with Receipt Camera Button */}
      <div className="mb-4">
        <div className="flex items-center justify-between mb-1.5">
          <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1">
            <span>Note / Details</span>
            <span className="text-rose-400 font-bold">*</span>
          </label>

          {/* Auto-Split toggle indicator */}
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setAutoSplitEnabled(!autoSplitEnabled);
            }}
            className={`text-[10px] font-mono px-2 py-0.5 rounded-full border transition flex items-center gap-1 cursor-pointer ${
              autoSplitEnabled
                ? 'bg-cyan-950/80 text-cyan-300 border-cyan-500/40'
                : 'bg-slate-800 text-slate-500 border-slate-700'
            }`}
          >
            <Layers className="w-2.5 h-2.5" />
            <span>Split: {autoSplitEnabled ? 'ON' : 'OFF'}</span>
          </button>
        </div>

        {/* Input container with camera attachment button */}
        <div className="relative flex items-center">
          <input
            ref={noteInputRef}
            type="text"
            value={noteStr}
            onChange={(e) => {
              setNoteStr(e.target.value);
              setErrorMessage(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="e.g., shawarma and drink or 1200 shawarma, 300 keke"
            className={`w-full bg-[#1e293b]/90 border rounded-xl pl-3.5 pr-11 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none transition shadow-sm ${
              isNoteEmpty && errorMessage
                ? 'border-rose-500/80 ring-2 ring-rose-500/30'
                : 'border-slate-700 focus:border-slate-500'
            }`}
          />

          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              fileInputRef.current?.click();
            }}
            disabled={isCompressingReceipt}
            className={`absolute right-2 p-1.5 rounded-lg transition cursor-pointer flex items-center justify-center ${
              receiptImage
                ? 'bg-cyan-500 text-slate-950 hover:bg-cyan-400 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/80'
            }`}
            title="Attach a receipt photo"
          >
            {isCompressingReceipt ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
          </button>
        </div>

        {receiptImage && (
          <div className="mt-2.5 flex items-center justify-between p-2 rounded-xl bg-slate-900/90 border border-cyan-500/40">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={receiptImage}
                alt="Receipt preview"
                className="w-9 h-9 rounded-lg object-cover border border-cyan-500/50 shrink-0"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <ImageIcon className="w-3 h-3 text-cyan-400" />
                  <span className="text-xs font-semibold text-white">Receipt attached</span>
                </div>
                <p className="text-[10px] text-cyan-300 font-mono truncate">Uploads to Drive when you save</p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleRemoveReceipt}
              className="p-1 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
              title="Remove receipt"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Multi-Item Auto-Split Detection Card */}
        {isMultiItem && detectedSplitItems && (
          <div className="mt-2.5 p-3 rounded-xl bg-[#1e293b] border border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="flex items-center justify-between text-xs font-semibold mb-2" style={{ color: 'var(--accent-color)' }}>
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Detected {detectedSplitItems.length} split expenses:
              </span>
              <span className="font-mono text-white">
                Total: ₦
                {formatNaira(
                  detectedSplitItems.reduce((acc, curr) => acc + curr.amount, 0)
                )}
              </span>
            </div>
            <div className="space-y-1.5">
              {detectedSplitItems.map((item, idx) => {
                const cat = categoryMap[item.category] || categoryMap.misc;
                return (
                  <div
                    key={idx}
                    className="flex items-center justify-between bg-slate-900/80 px-2.5 py-1.5 rounded-lg border border-slate-700/60 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span>{cat.emoji}</span>
                      <span className="text-slate-300 font-medium">{item.note}</span>
                      <span className="text-[10px] text-slate-500 font-mono">({cat.name})</span>
                    </div>
                    <span className="font-mono font-bold" style={{ color: 'var(--accent-color)' }}>
                      ₦{formatNaira(item.amount)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Warning / Error message */}
      {errorMessage && (
        <div className="mb-3.5 p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2 animate-in fade-in">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* 6. Submit Button: ZERO-DELAY OPTIMISTIC SUBMIT */}
      <div className={isShaking ? 'animate-shake' : ''}>
        <button
          type="button"
          onClick={() => handleSubmit()}
          disabled={isSubmitting || isCompressingReceipt}
          className={`w-full py-4 px-6 rounded-2xl font-bold text-base transition-all duration-200 flex items-center justify-center select-none touch-manipulation border shadow-lg ${
            isNoteEmpty || isSubmitting || isCompressingReceipt
              ? 'cursor-not-allowed'
              : 'cursor-pointer active:scale-[0.98]'
          }`}
          style={{
            backgroundColor: justLogged
              ? '#10b981'
              : isNoteEmpty
              ? 'var(--accent-bg)'
              : 'var(--accent-color)',
            borderColor: isNoteEmpty ? 'var(--accent-border)' : 'transparent',
            color: isNoteEmpty ? 'var(--accent-color)' : '#ffffff',
            boxShadow: justLogged
              ? '0 0 24px rgba(16, 185, 129, 0.4)'
              : isNoteEmpty
              ? 'none'
              : '0 8px 24px var(--accent-ring)',
            opacity: isNoteEmpty ? 0.85 : 1,
          }}
        >
          {justLogged ? (
            <div className="flex items-center gap-2 animate-in zoom-in-75 duration-150">
              <Check className="w-5 h-5 stroke-[3] text-white" />
              <span className="font-bold tracking-tight text-white">Logged!</span>
            </div>
          ) : isSubmitting ? (
            <div className="flex items-center gap-2">
              <span>Saving to the sheet…</span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span>
                {isMultiItem && detectedSplitItems
                  ? `Log ${detectedSplitItems.length} Expenses (Batch)`
                  : 'Log Expense'}
              </span>
              <ArrowRight className="w-4 h-4 stroke-[2.5]" />
            </div>
          )}
        </button>
      </div>

      {/* Speed Tip */}
      <p className="text-center text-[11px] text-slate-500 mt-3 font-mono">
        Note is required • Emojis & Theme customizable in Config
      </p>
    </div>
  );
};
