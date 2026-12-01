import React, { useMemo, useState } from 'react';
import { Trash2, RefreshCw, AlertTriangle, Clock, Camera, XCircle } from 'lucide-react';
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
      className="flex items-center gap-1 p-0.5 pr-1.5 rounded-lg bg-slate-800 hover:bg-cyan-950 text-cyan-400 border border-slate-700 hover:border-cyan-500/50 transition shrink-0"
      title="Open the receipt photo"
    >
      {thumb && !failed ? (
        <img
          src={thumb}
          alt="receipt"
          loading="lazy"
          onError={() => setFailed(true)}
          className="w-7 h-7 rounded object-cover"
        />
      ) : (
        <Camera className="w-3.5 h-3.5 m-1" />
      )}
      <span className="text-[10px] font-semibold">receipt</span>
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
  title = 'Recent Transactions',
}) => {
  const [confirmItem, setConfirmItem] = useState<ExpenseEntry | null>(null);

  const visible = useMemo(() => {
    // The whole selected month, newest first. Today and yesterday are labelled,
    // so a purchase is never hidden just because it is two days old.
    return [...transactions].sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.timestamp || 0) - (a.timestamp || 0);
    });
  }, [transactions]);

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

  return (
    <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
          <span>{title}</span>
        </h3>
        <span className="text-[11px] font-mono text-slate-400 font-medium">
          {visible.length + pending.length} {visible.length + pending.length === 1 ? 'record' : 'records'}
        </span>
      </div>

      {pending.length > 0 && (
        <div className="mb-2 space-y-1.5">
          {pending.map((entry) => {
            const cat = CATEGORY_MAP[entry.category] || CATEGORY_MAP.misc;
            return (
              <div
                key={entry.id}
                className="flex items-center justify-between p-2.5 rounded-xl bg-amber-950/30 border border-amber-600/40"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-amber-900/40 flex items-center justify-center text-base shrink-0 border border-amber-700/40">
                    {cat.emoji}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">
                      {cat.name} · ₦{formatNaira(entry.amount)}
                    </p>
                    <p className="text-[10px] text-amber-300 font-mono">Waiting to send · {entry.date}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {onRetryPending && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerLightHaptic(hapticEnabled);
                        onRetryPending();
                      }}
                      className="px-2 py-1 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-200 text-[10px] font-bold hover:bg-amber-500/30 transition cursor-pointer"
                      title="Send this entry now"
                    >
                      Retry
                    </button>
                  )}
                  {onDiscardPending && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerLightHaptic(hapticEnabled);
                        onDiscardPending(entry.id);
                      }}
                      className="p-1.5 rounded-lg text-amber-300/80 hover:text-rose-300 hover:bg-rose-500/10 transition cursor-pointer shrink-0"
                      title="Discard this offline entry"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {visible.length === 0 && pending.length === 0 ? (
        <div className="text-center py-6 text-slate-500 text-xs">
          No transactions in this month yet.
        </div>
      ) : (
        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {visible.map((tx) => {
            const cat = CATEGORY_MAP[tx.category] || CATEGORY_MAP.misc;
            const isItemDeleting = deletingId === tx.id;

            return (
              <div
                key={tx.id}
                className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 border border-slate-700/60 hover:border-slate-600 transition"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1 mr-2">
                  <div className="w-8 h-8 rounded-lg bg-slate-800 flex items-center justify-center text-base shrink-0 border border-slate-700 select-none">
                    {cat.emoji}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-white truncate">{cat.name}</span>
                      <span className="text-[10px] text-slate-400 font-mono">{dateLabel(tx.date)}</span>
                    </div>
                    <p className="text-[11px] text-slate-300 truncate">{sanitizeNote(tx.note) || 'No note'}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {tx.receiptUrl && <ReceiptChip url={tx.receiptUrl} />}

                  <span className="font-mono font-bold text-xs text-white">₦{formatNaira(tx.amount)}</span>

                  <button
                    type="button"
                    onClick={() => handleOpenConfirm(tx)}
                    disabled={isItemDeleting || Boolean(deletingId)}
                    className="p-1.5 rounded-lg text-rose-500 hover:text-rose-400 hover:bg-rose-500/15 active:scale-90 transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    title="Delete this purchase from the ledger"
                  >
                    {isItemDeleting ? (
                      <RefreshCw className="w-4 h-4 animate-spin text-rose-400" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-xs rounded-2xl bg-[#1e293b] border border-rose-500/40 p-4 shadow-2xl relative text-left">
            <div className="flex items-center gap-2 text-rose-400 mb-2">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h4 className="text-sm font-bold text-white">Delete this purchase?</h4>
            </div>

            <div className="bg-slate-900/90 rounded-xl p-3 border border-slate-700/80 mb-4 text-xs space-y-1">
              <div className="flex justify-between items-center">
                <span className="text-slate-400">Category:</span>
                <span className="text-white font-medium">
                  {CATEGORY_MAP[confirmItem.category]?.emoji} {CATEGORY_MAP[confirmItem.category]?.name}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-400">Amount:</span>
                <span className="font-mono font-bold text-white">₦{formatNaira(confirmItem.amount)}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-400">Date:</span>
                <span className="text-white font-mono">{confirmItem.date}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-400">Note:</span>
                <span className="text-slate-200 truncate max-w-[160px]">
                  {sanitizeNote(confirmItem.note) || 'None'}
                </span>
              </div>
            </div>

            <p className="text-[10px] text-slate-400 mb-3">
              The row is removed from the ledger and the month tab is recalculated. Nothing else is touched.
            </p>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCancelConfirm}
                className="flex-1 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="flex-1 py-2 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 active:scale-95 text-white text-xs font-bold transition shadow-lg shadow-rose-950/40 cursor-pointer"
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
