import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Sparkles, Layers, AlertCircle, Camera, X, RefreshCw, Calendar, Utensils, Smartphone, Car, Package, Zap, CreditCard } from 'lucide-react';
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

const CATEGORY_ICONS: Record<string, React.ComponentType<{ className?: string; strokeWidth?: number }>> = {
  food: Utensils,
  airtime: Smartphone,
  transport: Car,
  misc: Package,
  electricity: Zap,
  pos: CreditCard,
};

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

  const saveLabel = (() => {
    const [y, m] = selectedDate.split('-').map(Number);
    if (!y || !m) return '';
    return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  })();

  const ctaAmount = evaluatedAmount?.value ?? 0;

  return (
    <div className="w-full max-w-md mx-auto px-5 pb-24 pt-1">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleReceiptFileChange}
      />

      {/* Date */}
      <div className="flex items-center gap-1.5 mb-6">
        <div className="flex flex-1 items-center gap-1 p-1 rounded-2xl border border-[var(--line)] bg-[var(--panel)]/60">
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setSelectedDate(dateInfo.todayIso);
            }}
            className={`flex-1 py-1.5 rounded-xl text-[11px] font-medium transition cursor-pointer ${
              selectedDate === dateInfo.todayIso ? 'text-[var(--accent-ink)]' : 'text-[var(--muted)]'
            }`}
            style={selectedDate === dateInfo.todayIso ? { backgroundColor: 'var(--accent-color)' } : undefined}
          >
            Today
            <span className={`block text-[9px] font-normal mt-0.5 ${selectedDate === dateInfo.todayIso ? 'opacity-70' : 'text-[var(--faint)]'}`}>
              {dateInfo.todayLabel}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setSelectedDate(dateInfo.yesterdayIso);
            }}
            className={`flex-1 py-1.5 rounded-xl text-[11px] font-medium transition cursor-pointer ${
              selectedDate === dateInfo.yesterdayIso ? 'text-[var(--accent-ink)]' : 'text-[var(--muted)]'
            }`}
            style={selectedDate === dateInfo.yesterdayIso ? { backgroundColor: 'var(--accent-color)' } : undefined}
          >
            Yesterday
            <span className={`block text-[9px] font-normal mt-0.5 ${selectedDate === dateInfo.yesterdayIso ? 'opacity-70' : 'text-[var(--faint)]'}`}>
              {dateInfo.yesterdayLabel}
            </span>
          </button>
        </div>

        <label
          className="relative shrink-0 w-[46px] h-[46px] rounded-2xl border border-[var(--line)] flex items-center justify-center text-[var(--faint)] cursor-pointer"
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
          <Calendar className="w-4 h-4" />
        </label>
      </div>

      {/* Amount */}
      <div className="text-center">
        <div className="text-[11px] text-[var(--muted)] mb-1.5">How much?</div>
        <div className="flex items-baseline justify-center gap-1.5">
          <span className="text-[24px] text-[#7f8da1] leading-none">₦</span>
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
            placeholder="0"
            style={{ width: `${Math.max(1, (amountStr || '0').length)}ch` }}
            className="display num bg-transparent text-[56px] leading-none text-center text-[var(--ink)] placeholder:text-[#27303d] focus:outline-none tracking-tight min-w-[1ch]"
          />
        </div>
        <div className="text-[10px] text-[var(--faint)] mt-2 h-4">
          {evaluatedAmount?.error ? (
            <span className="text-rose-300">{evaluatedAmount.error}</span>
          ) : ctaAmount > 0 ? (
            <span className="num">= ₦{formatNaira(ctaAmount)}</span>
          ) : (
            'Tap a category, add a note, log it'
          )}
        </div>
      </div>

      {/* Quick add */}
      <div className="flex items-center justify-center gap-1.5 mt-2 mb-6">
        {[100, 200, 500, 1000, 2000].map((val) => (
          <button
            key={val}
            type="button"
            onClick={() => handleQuickAdd(val)}
            className="px-2.5 py-1 rounded-full border border-[var(--line)] text-[10px] text-[var(--muted)] hover:text-[var(--ink)] transition cursor-pointer num"
          >
            +{val >= 1000 ? `${val / 1000}k` : val}
          </button>
        ))}
        {amountStr && (
          <button
            type="button"
            onClick={handleClearAmount}
            className="px-2 py-1 text-[10px] text-[var(--faint)] hover:text-rose-300 transition cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {/* Categories */}
      <div className="grid grid-cols-3 gap-1.5 mb-6">
        {activeCategories.map((cat) => {
          const isSelected = selectedCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => handleCategorySelect(cat.id)}
              className={`flex flex-col items-center gap-1.5 py-2.5 rounded-2xl border transition cursor-pointer ${
                isSelected
                  ? 'bg-[var(--accent-bg)] border-[var(--accent-border)]'
                  : 'border-transparent hover:bg-white/[.03]'
              }`}
            >
              {(() => {
                const Icon = CATEGORY_ICONS[cat.id] || Package;
                return (
                  <span
                    className={`w-9 h-9 rounded-xl flex items-center justify-center border ${
                      isSelected
                        ? 'bg-[var(--accent-bg)] border-[var(--accent-border)] text-[var(--accent-text)]'
                        : 'bg-[var(--panel)] border-[var(--line)] text-[var(--muted)]'
                    }`}
                  >
                    <Icon className="w-[15px] h-[15px]" strokeWidth={1.7} />
                  </span>
                );
              })()}
              <span className={`text-[10px] ${isSelected ? 'text-[var(--ink)]' : 'text-[var(--muted)]'}`}>
                {cat.name}
              </span>
            </button>
          );
        })}
      </div>

      {/* Note */}
      <div className="mb-1">
        <div className="flex items-center justify-between mb-1.5">
          <label className="text-[10px] text-[var(--faint)]">
            Note <span className="text-rose-400/80">*</span>
          </label>
          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              setAutoSplitEnabled(!autoSplitEnabled);
            }}
            className={`text-[9px] px-2 py-0.5 rounded-full border transition flex items-center gap-1 cursor-pointer ${
              autoSplitEnabled
                ? 'text-[var(--accent-text)] border-[var(--accent-border)] bg-[var(--accent-bg)]'
                : 'text-[var(--faint)] border-[var(--line)]'
            }`}
          >
            <Layers className="w-2.5 h-2.5" />
            Split {autoSplitEnabled ? 'on' : 'off'}
          </button>
        </div>

        <div
          className={`flex items-center gap-3 border-b pb-2.5 transition ${
            isNoteEmpty && errorMessage ? 'border-rose-500/70' : 'border-[var(--line-strong)] focus-within:border-[var(--accent-border)]'
          }`}
        >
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
            placeholder="What was it for?"
            className="flex-1 bg-transparent text-[12.5px] text-[var(--ink)] placeholder:text-[var(--faint)] focus:outline-none"
          />

          <button
            type="button"
            onClick={() => {
              triggerLightHaptic(hapticEnabled);
              fileInputRef.current?.click();
            }}
            disabled={isCompressingReceipt}
            className={`p-1.5 transition cursor-pointer disabled:opacity-60 ${
              receiptImage ? 'text-[var(--accent-text)]' : 'text-[var(--faint)] hover:text-[var(--muted)]'
            }`}
            title="Attach a receipt photo"
          >
            {isCompressingReceipt ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
          </button>
        </div>

        {receiptImage && (
          <div className="mt-2.5 flex items-center gap-2.5">
            <img src={receiptImage} alt="Receipt preview" className="w-9 h-9 rounded-lg object-cover border border-[var(--line)]" />
            <div className="min-w-0 flex-1">
              <p className="text-[10.5px] text-[#d7dfea]">Receipt attached</p>
              <p className="text-[9.5px] text-[var(--faint)]">Uploads to Drive when you save</p>
            </div>
            <button
              type="button"
              onClick={handleRemoveReceipt}
              className="p-1 text-[var(--faint)] hover:text-rose-300 transition cursor-pointer"
              title="Remove receipt"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {isMultiItem && detectedSplitItems && (
          <div className="mt-3 pt-3 border-t border-[var(--line)]">
            <div className="flex items-center justify-between text-[10px] mb-1.5">
              <span className="text-[var(--accent-text)] flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                {detectedSplitItems.length} split expenses
              </span>
              <span className="num text-[var(--muted)]">
                ₦{formatNaira(detectedSplitItems.reduce((acc, curr) => acc + curr.amount, 0))}
              </span>
            </div>
            {detectedSplitItems.map((item, idx) => {
              const cat = categoryMap[item.category] || categoryMap.misc;
              return (
                <div key={idx} className="flex items-center justify-between py-1 text-[10.5px]">
                  <span className="text-[#c3cddc]">
                    {cat.name} · {item.note}
                  </span>
                  <span className="num text-[var(--muted)]">₦{formatNaira(item.amount)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {errorMessage && (
        <div className="mt-3 flex items-center gap-2 text-[10.5px] text-rose-300">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {budgetInfo && (
        <div className="mt-5">
          <div className="flex items-baseline justify-between text-[10px] text-[var(--faint)] num">
            <span>Today so far</span>
            <span>
              ₦{formatNaira(budgetInfo.spent)} of ₦{formatNaira(budgetInfo.dailyBudget)}
            </span>
          </div>
          <div className="h-[2px] rounded-full bg-[var(--track)] mt-1.5 overflow-hidden">
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.min(100, budgetInfo.percent)}%`,
                backgroundColor: budgetInfo.isExceeded ? '#fb7185' : 'var(--accent-color)',
              }}
            />
          </div>
        </div>
      )}

      <div className={`mt-6 ${isShaking ? 'animate-shake' : ''}`}>
        <button
          type="button"
          onClick={() => handleSubmit()}
          disabled={isNoteEmpty || ctaAmount <= 0 || isSubmitting || isCompressingReceipt}
          className="w-full h-[52px] rounded-[15px] text-[14px] font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.99] num disabled:cursor-not-allowed"
          style={
            isNoteEmpty || ctaAmount <= 0
              ? { backgroundColor: 'var(--panel)', color: 'var(--faint)' }
              : { backgroundColor: 'var(--accent-color)', color: 'var(--accent-ink)' }
          }
        >
          {isSubmitting ? 'Saving…' : ctaAmount > 0 ? `Log ₦${formatNaira(ctaAmount)}` : 'Log expense'}
        </button>
        <p className="text-center text-[10px] text-[var(--faint)] mt-2.5">Saves to {saveLabel}</p>
      </div>
    </div>
  );
};
