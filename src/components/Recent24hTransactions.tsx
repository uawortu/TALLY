import React, { useState } from 'react';
import { Trash2, RefreshCw, AlertTriangle, Clock, Camera, X } from 'lucide-react';
import { ExpenseEntry } from '../types';
import { CATEGORY_MAP } from '../utils/categories';
import { formatNaira } from '../utils/math';
import { triggerLightHaptic } from '../utils/haptics';
import { sanitizeNote } from '../utils/formatNote';

interface Props {
  transactions: ExpenseEntry[];
  onDeleteTransaction: (entry: ExpenseEntry) => Promise<void>;
  deletingId: string | null;
  hapticEnabled: boolean;
  title?: string;
  showAllIfPastMonth?: boolean;
}

export const Recent24hTransactions: React.FC<Props> = ({
  transactions,
  onDeleteTransaction,
  deletingId,
  hapticEnabled,
  title = 'Recent Transactions (Past 24 Hours)',
  showAllIfPastMonth = false,
}) => {
  const [confirmItem, setConfirmItem] = useState<ExpenseEntry | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<string | null>(null);

  // Filter transactions: if showAllIfPastMonth, show transactions list directly; otherwise strictly past 24 hours
  const now = Date.now();
  const twentyFourHoursAgo = now - 24 * 60 * 60 * 1000;
  const recent24hList = showAllIfPastMonth
    ? [...transactions].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    : transactions
        .filter((tx) => {
          // 1. If explicit timestamp exists (from app log or sheet)
          if (tx.timestamp) {
            return (
              tx.timestamp >= twentyFourHoursAgo &&
              tx.timestamp <= now + 5 * 60 * 1000
            );
          }
          // 2. If date string exists (e.g., "2026-10-08")
          if (tx.date) {
            const dateObj = new Date(
              tx.date.includes('T') ? tx.date : `${tx.date}T12:00:00`
            );
            const txTime = dateObj.getTime();
            if (!isNaN(txTime)) {
              return (
                txTime >= twentyFourHoursAgo &&
                txTime <= now + 5 * 60 * 1000
              );
            }
          }
          // 3. Fallback: match today's day number
          if (tx.day) {
            const today = new Date().getDate();
            const txDay = parseInt(String(tx.day), 10);
            return txDay === today;
          }
          return false;
        })
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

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
          {recent24hList.length} {recent24hList.length === 1 ? 'record' : 'records'}
        </span>
      </div>

      {recent24hList.length === 0 ? (
        <div className="text-center py-6 text-slate-500 text-xs">
          No transactions logged in the past 24 hours.
        </div>
      ) : (
        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {recent24hList.map((tx) => {
            const cat = CATEGORY_MAP[tx.category] || CATEGORY_MAP.misc;
            const isItemDeleting = deletingId === tx.id;

            return (
              <div
                key={tx.id}
                className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 border border-slate-700/60 hover:border-slate-600 transition"
              >
                {/* Left: Emoji & Info */}
                <div className="flex items-center gap-2.5 min-w-0 flex-1 mr-2">
                  <div className="w-8 h-8 rounded-lg bg-slate-800 flex items-center justify-center text-base shrink-0 border border-slate-700 select-none">
                    {cat.emoji}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-white truncate">
                        {cat.name}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        ({tx.day || (tx.date ? tx.date.split('-')[2] : '')})
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 truncate">
                      {sanitizeNote(tx.note) || 'No note'}
                    </p>
                  </div>
                </div>

                {/* Right: Amount & Red Trash Delete Icon */}
                <div className="flex items-center gap-2 shrink-0">
                  {tx.receiptBase64 && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerLightHaptic(hapticEnabled);
                        setPreviewReceipt(tx.receiptBase64!);
                      }}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-cyan-950 text-cyan-400 border border-slate-700 hover:border-cyan-500/50 transition cursor-pointer"
                      title="View attached receipt"
                    >
                      <Camera className="w-3.5 h-3.5" />
                    </button>
                  )}

                  <span className="font-mono font-bold text-xs text-white">
                    ₦{formatNaira(tx.amount)}
                  </span>

                  <button
                    type="button"
                    onClick={() => handleOpenConfirm(tx)}
                    disabled={isItemDeleting || Boolean(deletingId)}
                    className="p-1.5 rounded-lg text-rose-500 hover:text-rose-400 hover:bg-rose-500/15 active:scale-90 transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    title="Delete record from Sheet"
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

      {/* Confirmation Modal */}
      {confirmItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-xs rounded-2xl bg-[#1e293b] border border-rose-500/40 p-4 shadow-2xl relative text-left">
            <div className="flex items-center gap-2 text-rose-400 mb-2">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h4 className="text-sm font-bold text-white">
                Delete this record from Sheet?
              </h4>
            </div>

            <div className="bg-slate-900/90 rounded-xl p-3 border border-slate-700/80 mb-4 text-xs space-y-1">
              <div className="flex justify-between items-center">
                <span className="text-slate-400">Category:</span>
                <span className="text-white font-medium">
                  {CATEGORY_MAP[confirmItem.category]?.emoji}{' '}
                  {CATEGORY_MAP[confirmItem.category]?.name}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-400">Amount:</span>
                <span className="font-mono font-bold text-white">
                  ₦{formatNaira(confirmItem.amount)}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-400">Note:</span>
                <span className="text-slate-200 truncate max-w-[160px]">
                  {sanitizeNote(confirmItem.note) || 'None'}
                </span>
              </div>
            </div>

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

      {/* Attached Receipt Photo Modal Preview */}
      {previewReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-sm rounded-2xl bg-[#1e293b] border border-slate-700 p-4 shadow-2xl relative">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                <Camera className="w-4 h-4 text-cyan-400" />
                <span>Attached Receipt</span>
              </h4>
              <button
                type="button"
                onClick={() => setPreviewReceipt(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 transition cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-xl overflow-hidden border border-slate-800 bg-slate-950 flex items-center justify-center max-h-[70vh]">
              <img
                src={previewReceipt}
                alt="Receipt"
                className="w-full h-auto max-h-[65vh] object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
