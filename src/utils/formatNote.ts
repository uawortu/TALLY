/**
 * Notes are stored verbatim. The old "• ₦amount: note" wrapper existed because
 * the month matrix had no per-entry amount column; the ledger does, so the
 * prefix is gone. This helper only strips legacy bracket ids and stray bullets.
 */
export function sanitizeNote(rawNote: string): string {
  return (rawNote || '')
    .replace(/\[\d+\]/g, '')
    .replace(/\[tx_[^\]]*\]/g, '')
    .replace(/\[[a-zA-Z0-9_-]{8,}\]/g, '')
    .replace(/^•\s*(?:₦|N|NGN)?\s*\d+(?:\.\d+)?\s*:\s*/i, '')
    .replace(/^[•\-*]\s*/, '')
    .trim();
}
