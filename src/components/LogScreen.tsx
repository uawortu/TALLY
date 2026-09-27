import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Check, Sparkles, Layers, AlertCircle, ArrowRight, RefreshCw } from 'lucide-react';
import { CategoryId, ExpenseEntry } from '../types';
import { CATEGORIES, CATEGORY_MAP } from '../utils/categories';
import { evaluateExpression, formatNaira } from '../utils/math';
import { parseMultiItemNote } from '../utils/parser';
import { playSuccessChime } from '../utils/sound';
import { triggerSuccessHaptic, triggerLightHaptic, triggerErrorHaptic } from '../utils/haptics';
import { formatExpenseNote } from '../utils/formatNote';

interface Props {
  onLogExpense: (entries: Omit<ExpenseEntry, 'id' | 'timestamp' | 'synced'>[]) => Promise<void>;
  targetMonth: string;
  soundEnabled: boolean;
  hapticEnabled: boolean;
}

export const LogScreen: React.FC<Props> = ({
  onLogExpense,
  targetMonth,
  soundEnabled,
  hapticEnabled,
}) => {
  const [selectedDateMode, setSelectedDateMode] = useState<'today' | 'yesterday'>('today');
  const [amountStr, setAmountStr] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<CategoryId>('food');
  const [noteStr, setNoteStr] = useState<string>('');
  const [autoSplitEnabled, setAutoSplitEnabled] = useState<boolean>(true);
  const [isSuccessState, setIsSuccessState] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isShaking, setIsShaking] = useState<boolean>(false);

  const amountInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);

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

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting || isSuccessState) return;
    setErrorMessage(null);

    // Rule 1: Mandatory Note Rule. Button blocks submission with shake animation and warning message if empty
    if (isNoteEmpty) {
      triggerShake('Note / Details is strictly required to log');
      noteInputRef.current?.focus();
      return;
    }

    const activeIsoDate =
      selectedDateMode === 'today' ? dateInfo.todayIso : dateInfo.yesterdayIso;
    const activeDayValue =
      selectedDateMode === 'today' ? dateInfo.todayDayNumber : dateInfo.yesterdayDayNumber;

    // Determine target month string
    const currentMonth =
      targetMonth === 'AUTO'
        ? new Date(activeIsoDate).toLocaleDateString('en-US', { month: 'long' }).toUpperCase()
        : targetMonth;

    // Case 1: Multi-item auto-split batch logging
    if (isMultiItem && detectedSplitItems) {
      const entriesToCreate = detectedSplitItems.map((item) => ({
        amount: item.amount,
        rawExpression: String(item.amount),
        category: item.category,
        categoryName: categoryMap[item.category].name,
        note: formatExpenseNote(item.note, item.amount),
        date: activeIsoDate,
        day: activeDayValue,
        month: currentMonth,
      }));

      await executeSubmit(entriesToCreate);
      return;
    }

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

    const singleEntry = [
      {
        amount: evalResult.value,
        rawExpression: amountStr.trim(),
        category: selectedCategory,
        categoryName: categoryMap[selectedCategory].name,
        note: formatExpenseNote(noteStr.trim(), evalResult.value),
        date: activeIsoDate,
        day: activeDayValue,
        month: currentMonth,
      },
    ];

    await executeSubmit(singleEntry);
  };

  const executeSubmit = async (
    entries: Omit<ExpenseEntry, 'id' | 'timestamp' | 'synced'>[]
  ) => {
    if (isSubmitting || isSuccessState) return;
    setIsSubmitting(true);
    try {
      // Native vibration on log
      triggerSuccessHaptic(hapticEnabled);

      // Play synthesized audio ping sound (the only sound in the app)
      playSuccessChime(soundEnabled);

      // Morph button into animated circular green checkmark for 1.2s
      setIsSuccessState(true);

      // Call parent log handler
      await onLogExpense(entries);

      // Reset form after delay
      setTimeout(() => {
        setIsSuccessState(false);
        setAmountStr('');
        setNoteStr('');
        setErrorMessage(null);
        setIsSubmitting(false);
        amountInputRef.current?.focus();
      }, 1200);
    } catch {
      setIsSubmitting(false);
      setIsSuccessState(false);
      triggerShake('Failed to log expense. Please try again.');
    }
  };

  return (
    <div className="w-full max-w-md mx-auto px-4 pb-24 pt-2">
      {/* 1. Date Toggle: Horizontal pill toggle at top */}
      <div className="flex items-center justify-center mb-4">
        <div className="bg-[#1e293b]/90 p-1 rounded-2xl border border-slate-700/80 flex items-center shadow-inner w-full max-w-xs">
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setSelectedDateMode('today');
            }}
            className={`flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              selectedDateMode === 'today'
                ? 'text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            style={{
              backgroundColor: selectedDateMode === 'today' ? 'var(--accent-color)' : 'transparent',
            }}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                selectedDateMode === 'today' ? 'bg-white' : 'bg-emerald-400'
              }`}
            />
            <span>Today ({dateInfo.todayLabel})</span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setSelectedDateMode('yesterday');
            }}
            className={`flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              selectedDateMode === 'yesterday'
                ? 'text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            style={{
              backgroundColor: selectedDateMode === 'yesterday' ? 'var(--accent-color)' : 'transparent',
            }}
          >
            <span>Yesterday ({dateInfo.yesterdayLabel})</span>
          </button>
        </div>
      </div>

      {/* 2. Quick-Add Amount Chips: [+100], [+200], [+500], [+1000], [+2000], and [Clear] */}
      <div className="flex items-center justify-between gap-1.5 mb-3 overflow-x-auto no-scrollbar py-1">
        {[100, 200, 500, 1000, 2000].map((val) => (
          <button
            key={val}
            type="button"
            onClick={() => handleQuickAdd(val)}
            className="flex-1 min-w-[54px] py-2 px-1 rounded-xl bg-[#1e293b]/90 hover:bg-slate-700 active:scale-95 border border-slate-700 text-xs font-mono font-semibold transition shadow-sm touch-manipulation cursor-pointer text-center"
            style={{ color: 'var(--accent-color)' }}
          >
            +{val >= 1000 ? `${val / 1000}k` : val}
          </button>
        ))}
        <button
          type="button"
          onClick={handleClearAmount}
          className="min-w-[50px] py-2 px-2 rounded-xl bg-[#1e293b]/50 hover:bg-red-500/20 active:scale-95 border border-slate-700/80 text-slate-400 hover:text-red-300 text-xs font-medium transition touch-manipulation cursor-pointer"
        >
          Clear
        </button>
      </div>

      {/* 3. Amount Input Field: Large auto-focused text field */}
      <div className="relative mb-4">
        <div
          className="relative rounded-2xl bg-[#1e293b]/90 border-2 border-slate-700 transition-all p-3.5 shadow-lg focus-within:ring-2"
          style={{
            borderColor: evaluatedAmount && !evaluatedAmount.error ? 'var(--accent-border)' : undefined,
          }}
        >
          <div className="flex items-baseline justify-between">
            <span
              className="text-2xl font-bold select-none mr-2 font-mono"
              style={{ color: 'var(--accent-color)' }}
            >
              ₦
            </span>
            <input
              ref={amountInputRef}
              type="text"
              inputMode="text"
              value={amountStr}
              onChange={(e) => {
                setAmountStr(e.target.value);
                setErrorMessage(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (isNoteEmpty) {
                    noteInputRef.current?.focus();
                  } else {
                    handleSubmit();
                  }
                }
              }}
              placeholder="0 or 800+700"
              className="w-full bg-transparent text-2xl font-bold text-white placeholder-slate-500 focus:outline-none font-mono tracking-tight"
            />
          </div>

          {/* Inline math evaluation preview */}
          {evaluatedAmount && evaluatedAmount.value !== null && evaluatedAmount.value > 0 && amountStr.match(/[+\-*/]/) && (
            <div className="mt-1 flex items-center justify-between text-xs font-mono border-t border-slate-700/60 pt-1.5">
              <span className="text-slate-400 flex items-center gap-1">
                <Sparkles className="w-3 h-3" style={{ color: 'var(--accent-color)' }} />
                Expression total:
              </span>
              <span className="font-bold text-sm" style={{ color: 'var(--accent-color)' }}>
                = ₦{formatNaira(evaluatedAmount.value)}
              </span>
            </div>
          )}

          {evaluatedAmount && evaluatedAmount.error && amountStr.trim().length > 0 && (
            <div className="mt-1 text-[11px] text-amber-400 font-mono flex items-center gap-1">
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span>{evaluatedAmount.error}</span>
            </div>
          )}
        </div>
      </div>

      {/* 4. Category Quick-Select: 6 prominent, clean toggle buttons in a 3x2 grid */}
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
                className={`flex flex-col items-center justify-center p-3 rounded-xl border text-center transition-all active:scale-95 touch-manipulation cursor-pointer ${
                  isSelected
                    ? `${cat.bgColor} border-current ring-2 shadow-md`
                    : 'bg-[#1e293b]/70 border-slate-700/70 hover:bg-[#1e293b] text-slate-300'
                }`}
                style={{
                  color: isSelected ? 'var(--accent-color)' : undefined,
                  borderColor: isSelected ? 'var(--accent-color)' : undefined,
                }}
              >
                <span className="text-2xl mb-1 select-none">{cat.emoji}</span>
                <span
                  className={`text-xs font-medium tracking-tight ${
                    isSelected ? 'text-white font-bold' : 'text-slate-300'
                  }`}
                >
                  {cat.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 5. Notes / Details Input (STRICTLY REQUIRED) */}
      <div className="mb-5">
        <div className="flex items-center justify-between mb-1.5">
          <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
            <span>Note / Details</span>
            <span className="text-rose-400 text-xs font-bold">*Required</span>
          </label>
          {detectedSplitItems && (
            <button
              type="button"
              onClick={() => {
                triggerLightHaptic(hapticEnabled);
                setAutoSplitEnabled(!autoSplitEnabled);
              }}
              className="text-[11px] font-medium flex items-center gap-1 px-2 py-0.5 rounded-md border transition cursor-pointer"
              style={{
                backgroundColor: autoSplitEnabled ? 'var(--accent-bg)' : '#1e293b',
                borderColor: autoSplitEnabled ? 'var(--accent-border)' : '#334155',
                color: autoSplitEnabled ? 'var(--accent-color)' : '#94a3b8',
              }}
            >
              <Layers className="w-3 h-3" />
              <span>Auto-split: {autoSplitEnabled ? 'ON' : 'OFF'}</span>
            </button>
          )}
        </div>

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
              handleSubmit();
            }
          }}
          placeholder="e.g., shawarma and drink or 1200 shawarma, 300 keke"
          className={`w-full bg-[#1e293b]/90 border rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none transition shadow-sm ${
            isNoteEmpty && errorMessage
              ? 'border-rose-500/80 ring-2 ring-rose-500/30'
              : 'border-slate-700 focus:border-slate-500'
          }`}
        />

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
                const cat = categoryMap[item.category];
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

      {/* 6. Submit Button: Unified Theme Color Tone */}
      <div className={isShaking ? 'animate-shake' : ''}>
        <button
          type="button"
          onClick={() => handleSubmit()}
          disabled={isSuccessState || isSubmitting}
          className={`w-full py-4 px-6 rounded-2xl font-bold text-base transition-all duration-300 flex items-center justify-center select-none touch-manipulation border shadow-lg ${
            isSubmitting
              ? 'cursor-not-allowed opacity-80'
              : isNoteEmpty
              ? 'cursor-not-allowed'
              : 'cursor-pointer'
          }`}
          style={{
            backgroundColor: isSuccessState
              ? 'var(--accent-color)'
              : isNoteEmpty
              ? 'var(--accent-bg)'
              : 'var(--accent-color)',
            borderColor: isNoteEmpty ? 'var(--accent-border)' : 'transparent',
            color: isNoteEmpty ? 'var(--accent-color)' : '#ffffff',
            boxShadow: isSuccessState
              ? '0 0 24px var(--accent-ring)'
              : isNoteEmpty
              ? 'none'
              : '0 8px 24px var(--accent-ring)',
            opacity: isNoteEmpty && !isSubmitting ? 0.85 : 1,
          }}
        >
          {isSuccessState ? (
            <div className="flex items-center gap-2 animate-in zoom-in-50 duration-200">
              <div className="w-6 h-6 rounded-full bg-slate-950 text-white flex items-center justify-center">
                <Check className="w-4 h-4 stroke-[3]" />
              </div>
              <span className="font-bold tracking-tight text-white">Logged!</span>
            </div>
          ) : isSubmitting ? (
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Logging Expense...</span>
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
