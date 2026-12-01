import React, { useMemo, useState } from 'react';
import { Trash2, RefreshCw, AlertTriangle, Camera, XCircle } from 'lucide-react';
import { ExpenseEntry, PendingEntry } from '../types';
import { CATEGORY_MAP } from '../utils/categories';
import { formatNaira } from '../utils/math';
import { triggerLightHaptic } from '../utils/haptics';
import { sanitizeNote } from '../utils/formatNote';
import { todayIso, yesterdayIso } from '../utils/dates';

interface Props {
  transactions: ExpenseEntry[];
  pending?: PendingEntry[];
  onDiscardPending?: (id?: string) => void;
  onDeleteTransaction: (entry: ExpenseEntry) => Promise<void>;
  onRetryPending?: () => void;
  deletingId: string | null;
  hapticEnabled: boolean;
  title?: string;
}

const ReceiptChip: React.FC<{ url: string }> = ({ url }) => {
  const [failed, setFailed] = useState(false);
  const match = url.match(/\/file\/d\/([^/]+)/) || url.match(/[?&]id=([^&]+)/);
  const thumb = match ? `https://drive.google.com/thumbnail?id=${match[1]}&sz=w200` : '';

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="shrink-0 rounded-[5px] overflow-hidden border border-[var(--line)] hover:border-[var(--accent-border)] transition"
      title="Open the receipt photo"
    >
      {thumb && !failed ? (
        <img
          src={thumb}
          alt="receipt"
          loading="lazy"
          onError={() => setFailed(true)}
          className="w-[22px] h-[22px] object-cover"
        />
      ) : (
        <span className="w-[22px] h-[22px] flex items-center justify-center text-[var(--faint)]">
          <Camera className="w-3 h-3" />
        </span>
      )}
    </a>
  );
};

function dateLabel(iso: string): string {
  if (iso === todayIso()) return 'Today';
  if (iso === yesterdayIso()) return 'Yesterday';
  const [year, month, day] = iso.split('-').map(Number);
  if (!year || !month || !day) return iso;
  return new Date(year, month - 1, day, 12).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const RecentTransactions: React.FC<Props> = ({
  transactions,
  pending = [],
  onDiscardPending,
  onDeleteTransaction,
  onRetryPending,
  deletingId,
  hapticEnabled,
  title = 'Entries',
}) => {
  const [confirmItem, setConfirmItem] = useState<ExpenseEntry | null>(null);

  const visible = useMemo(() => {
    // The whole selected month, newest first, grouped by day.
    return [...transactions].sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.timestamp || 0) - (a.timestamp || 0);
    });
  }, [transactions]);

  const groups = useMemo(() => {
    const out: Array<{ date: string; label: string; rows: ExpenseEntry[] }> = [];
    visible.forEach((tx) => {
      const last = out[out.length - 1];
      if (last && last.date === tx.date) last.rows.push(tx);
      else out.push({ date: tx.date, label: dateLabel(tx.date), rows: [tx] });
    });
    return out;
  }, [visible]);

  const handleOpenConfirm = (entry: ExpenseEntry) => {
    if (deletingId) return;
    triggerLightHaptic(hapticEnabled);
    setConfirmItem(entry);
  };

  const handleCancelConfirm = () => {
    triggerLightHaptic(hapticEnabled);
    setConfirmItem(null);
  };

  const handleConfirmDelete = async () => {
    if (!confirmItem || deletingId) return;
    const itemToDelete = confirmItem;
    setConfirmItem(null);
    await onDeleteTransaction(itemToDelete);
  };

  const total = visible.length + pending.length;

  return (
    <div>
      <div className="flex items-baseline justify-between mb-1">
        <h3 className="text-[11px] text-[var(--muted)]">{title}</h3>
        <span className="num text-[10px] text-[var(--faint)]">
          {total} {total === 1 ? 'entry' : 'entries'}
        </span>
      </div>

      {pending.length > 0 && (
        <div className="space-y-1 mb-1">
          {pending.map((entry) => {
            const cat = CATEGORY_MAP[entry.category] || CATEGORY_MAP.misc;
            return (
              <div
                key={entry.id}
                className="flex items-center gap-2.5 py-2 border-b border-[var(--line)]"
              >
                <span className="w-[6px] h-[6px] rounded-full bg-amber-400/80 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-[11.5px] text-[#d7dfea] truncate">
                    {cat.name} <span className="text-[var(--faint)]">· sending…</span>
                  </p>
                  <p className="text-[10px] text-[var(--faint)] num">{entry.date}</p>
                </div>
                <span className="num text-[11.5px] text-[var(--faint)]">₦{formatNaira(entry.amount)}</span>
                {onRetryPending && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerLightHaptic(hapticEnabled);
                      onRetryPending();
                    }}
                    className="p-1 text-amber-300/80 hover:text-amber-200 cursor-pointer"
                    title="Send this entry now"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                )}
                {onDiscardPending && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerLightHaptic(hapticEnabled);
                      onDiscardPending(entry.id);
                    }}
                    className="p-1 text-[var(--faint)] hover:text-rose-300 cursor-pointer"
                    title="Discard this entry"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {visible.length === 0 && pending.length === 0 ? (
        <p className="py-5 text-[10.5px] text-[var(--faint)]">Nothing logged in this month yet.</p>
      ) : (
        groups.map((group) => (
          <div key={group.date}>
            <div className="pt-2.5 pb-0.5 text-[10px] text-[var(--faint)]">{group.label}</div>
            {group.rows.map((tx) => {
              const cat = CATEGORY_MAP[tx.category] || CATEGORY_MAP.misc;
              const isItemDeleting = deletingId === tx.id;
              return (
                <div
                  key={tx.id}
                  className="flex items-center gap-2.5 py-2 border-b border-[var(--line)] group"
                >
                  <span
                    className="w-[6px] h-[6px] rounded-full shrink-0"
                    style={{ backgroundColor: cat.color || 'var(--faint)' }}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[11.5px] text-[#d7dfea] leading-tight">{cat.name}</p>
                    {sanitizeNote(tx.note) && (
                      <p className="text-[10px] text-[var(--faint)] truncate leading-tight mt-0.5">
                        {sanitizeNote(tx.note)}
                      </p>
                    )}
                  </div>
                  {tx.receiptUrl && <ReceiptChip url={tx.receiptUrl} />}
                  <span className="num text-[11.5px] text-[var(--ink)] font-medium shrink-0">
                    ₦{formatNaira(tx.amount)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleOpenConfirm(tx)}
                    disabled={isItemDeleting || Boolean(deletingId)}
                    className="p-1 -mr-1 text-[var(--faint)] hover:text-rose-300 transition disabled:opacity-40 cursor-pointer"
                    title="Delete this purchase from the ledger"
                  >
                    {isItemDeleting ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        ))
      )}

      {confirmItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-xs rounded-2xl bg-[var(--panel)] border border-[var(--line-strong)] p-4 shadow-2xl text-left">
            <div className="flex items-center gap-2 text-rose-300 mb-3">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <h4 className="text-[13px] font-semibold text-[var(--ink)]">Delete this purchase?</h4>
            </div>

            <div className="space-y-1.5 mb-4 text-[11px]">
              <div className="flex justify-between">
                <span className="text-[var(--faint)]">Category</span>
                <span className="text-[#d7dfea]">{CATEGORY_MAP[confirmItem.category]?.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--faint)]">Amount</span>
                <span className="num text-[var(--ink)] font-medium">₦{formatNaira(confirmItem.amount)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--faint)]">Date</span>
                <span className="num text-[#d7dfea]">{confirmItem.date}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[var(--faint)]">Note</span>
                <span className="text-[#d7dfea] truncate">{sanitizeNote(confirmItem.note) || 'None'}</span>
              </div>
            </div>

            <p className="text-[10px] text-[var(--faint)] mb-3">
              Removed from the ledger and the month tab is recalculated. Nothing else is touched.
            </p>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCancelConfirm}
                className="flex-1 py-2.5 rounded-xl border border-[var(--line)] text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="flex-1 py-2.5 rounded-xl bg-rose-500/90 hover:bg-rose-500 text-white text-[11.5px] font-semibold transition cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
