/**
 * Strict note formatting utility.
 * Guarantees notes strictly follow the format: "• ₦<amount>: <note>"
 * Strictly strips and prevents bracketed IDs like [1790544338708].
 */
export function formatExpenseNote(rawNote: string, amount: number): string {
  // 1. Strip any bracketed IDs (e.g. [1790544338708], [tx_...], or any [digits])
  let cleaned = (rawNote || '')
    .replace(/\[\d+\]/g, '')
    .replace(/\[tx_[^\]]*\]/g, '')
    .replace(/\[[a-zA-Z0-9_-]{8,}\]/g, '')
    .trim();

  // 2. If it already starts with bullet and amount prefix, e.g. "• ₦200: ", strip it so we don't duplicate
  cleaned = cleaned.replace(/^•\s*(?:₦|N|NGN)?\s*\d+(?:\.\d+)?\s*:\s*/i, '').trim();

  // 3. Strip leading bullet, dash, or asterisk if entered manually
  cleaned = cleaned.replace(/^[•\-\*]\s*/, '').trim();

  // 4. Return strictly "• ₦<amount>: <note>"
  return `• ₦${amount}: ${cleaned}`;
}

export function sanitizeNote(rawNote: string): string {
  return (rawNote || '')
    .replace(/\[\d+\]/g, '')
    .replace(/\[tx_[^\]]*\]/g, '')
    .replace(/\[[a-zA-Z0-9_-]{8,}\]/g, '')
    .trim();
}

/**
 * Extracts the pure note description, stripping any leading bullet, amount prefix, or bracket IDs.
 * e.g. "• ₦200: shawarma" -> "shawarma"
 * e.g. "shawarma" -> "shawarma"
 * e.g. "• ₦200" -> ""
 */
export function extractNoteDescription(rawNote: string): string {
  if (!rawNote) return '';

  let cleaned = (rawNote || '')
    .replace(/\[\d+\]/g, '')
    .replace(/\[tx_[^\]]*\]/g, '')
    .replace(/\[[a-zA-Z0-9_-]{8,}\]/g, '')
    .trim();

  // Strip prefix "• ₦<amount>:" or "• <amount>:"
  cleaned = cleaned.replace(/^•\s*(?:₦|N|NGN)?\s*[0-9,.]+\s*:\s*/i, '').trim();

  // If it was just "• ₦200" without description, remove it
  cleaned = cleaned.replace(/^•\s*(?:₦|N|NGN)?\s*[0-9,.]+\s*$/i, '').trim();

  // Strip leading bullet or dashes
  cleaned = cleaned.replace(/^[•\-\*]\s*/, '').trim();

  return cleaned;
}
