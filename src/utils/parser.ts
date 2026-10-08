import { CategoryId, ParsedSplitItem } from '../types';
import { detectCategoryFromKeyword } from './categories';

/**
 * Detects whether the user's note input contains multiple items with individual amounts.
 * Examples:
 * - "1200 shawarma, 300 keke"
 * - "1200 shawarma and 300 keke"
 * - "shawarma 1200, keke 300"
 * - "₦1500 lunch + 500 airtime"
 */
export function parseMultiItemNote(input: string, fallbackCategory: CategoryId): ParsedSplitItem[] | null {
  if (!input || !input.trim()) return null;

  const raw = input.trim();

  // Split by comma, semi-colon, newline, or explicit " and " / " & " / " + " between amount-phrases
  // First test if it looks like a multi-item list
  const delimiters = /[,;\n]|\s+and\s+|\s+&\s+|\s+\+\s+/i;
  const segments = raw.split(delimiters).map(s => s.trim()).filter(Boolean);

  if (segments.length < 2) {
    return null;
  }

  const parsedItems: ParsedSplitItem[] = [];

  for (const seg of segments) {
    // Try matching:
    // 1. Amount first: (₦?1200) (shawarma)
    // 2. Note first: (shawarma) (₦?1200)
    // 3. Amount with 'for': (₦?1200) for (shawarma)
    
    // Pattern 1: Starts with optional currency symbol and digits
    const patternAmountFirst = /^(?:₦|N|NGN)?\s*(\d+(?:\.\d+)?)\s*(?:for\s+)?([a-zA-Z0-9\s._'-]+)$/i;
    // Pattern 2: Text first followed by amount
    const patternAmountLast = /^([a-zA-Z0-9\s._'-]+?)\s*(?:for\s+)?(?:₦|N|NGN)?\s*(\d+(?:\.\d+)?)$/i;

    const match1 = seg.match(patternAmountFirst);
    const match2 = seg.match(patternAmountLast);

    if (match1) {
      const amount = parseFloat(match1[1]);
      const note = match1[2].trim();
      if (!isNaN(amount) && amount > 0 && note.length > 0) {
        const category = detectCategoryFromKeyword(note, fallbackCategory);
        parsedItems.push({ amount, category, note });
        continue;
      }
    } else if (match2) {
      const note = match2[1].trim();
      const amount = parseFloat(match2[2]);
      if (!isNaN(amount) && amount > 0 && note.length > 0) {
        const category = detectCategoryFromKeyword(note, fallbackCategory);
        parsedItems.push({ amount, category, note });
        continue;
      }
    } else {
      // If one of the segments doesn't have an amount, it's not a clear multi-split entry
      return null;
    }
  }

  // Must have at least 2 valid items with amounts
  if (parsedItems.length >= 2) {
    return parsedItems;
  }

  return null;
}
