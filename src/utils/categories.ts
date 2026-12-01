import { CategoryDef, CategoryId } from '../types';

export const BASE_CATEGORIES: CategoryDef[] = [
  {
    id: 'food',
    name: 'Food',
    emoji: '🍲',
    color: '#2fbf8f', // emerald
    bgColor: 'bg-emerald-500/15',
    borderColor: 'border-emerald-500/40',
    keywords: [
      'shawarma', 'food', 'drink', 'drinks', 'lunch', 'dinner', 'breakfast',
      'rice', 'meat', 'beef', 'chicken', 'fish', 'suya', 'bread', 'water',
      'snacks', 'biscuit', 'coke', 'pepsi', 'fanta', 'coffee', 'tea', 'fruit',
      'plantain', 'dodo', 'egg', 'beans', 'soup', 'garri', 'amala', 'restaurant',
      'chop', 'eat', 'groceries', 'supermarket', 'mall'
    ],
  },
  {
    id: 'airtime',
    name: 'Airtime',
    emoji: '📲',
    color: '#7aa7e8', // cyan
    bgColor: 'bg-cyan-500/15',
    borderColor: 'border-cyan-500/40',
    keywords: [
      'airtime', 'data', 'recharge', 'card', 'mtn', 'glo', 'airtel', '9mobile',
      'sub', 'subscription', 'bundle', 'megabytes', 'gigabytes', 'wifi', 'internet'
    ],
  },
  {
    id: 'transport',
    name: 'Transportation',
    emoji: '🛺',
    color: '#ddb15c', // amber
    bgColor: 'bg-amber-500/15',
    borderColor: 'border-amber-500/40',
    keywords: [
      'keke', 'ride', 'uber', 'bolt', 'indrive', 'fuel', 'petrol', 'bus',
      'danfo', 'transport', 'transportation', 'bike', 'okada', 'cab', 'taxi',
      'fare', 'brt', 'toll', 'tollgate', 'gas'
    ],
  },
  {
    id: 'misc',
    name: 'Miscellaneous',
    emoji: '📦',
    color: '#a493e6', // purple
    bgColor: 'bg-purple-500/15',
    borderColor: 'border-purple-500/40',
    keywords: [
      'misc', 'miscellaneous', 'stuff', 'item', 'repair', 'barber', 'haircut',
      'laundry', 'cloth', 'clothes', 'shoes', 'pharmacy', 'medicine', 'gift',
      'donation', 'church', 'mosque', 'tip', 'printing', 'cable'
    ],
  },
  {
    id: 'electricity',
    name: 'Electricity',
    emoji: '💡',
    color: '#dd8fa8', // yellow
    bgColor: 'bg-yellow-500/15',
    borderColor: 'border-yellow-500/40',
    keywords: [
      'electricity', 'nepa', 'phcn', 'light', 'units', 'power', 'meter',
      'disco', 'ikedc', 'ekedc', 'aedc', 'eedc', 'ibedc', 'electric', 'token'
    ],
  },
  {
    id: 'pos',
    name: 'POS',
    emoji: '🏧',
    color: '#93a1b5', // pink
    bgColor: 'bg-pink-500/15',
    borderColor: 'border-pink-500/40',
    keywords: [
      'pos', 'cash', 'withdrawal', 'atm', 'charges', 'charge', 'agent',
      'transfer fee', 'fee', 'stamp duty'
    ],
  },
];

export function getCategoriesWithCustomEmojis(
  customEmojis?: Partial<Record<CategoryId, string>>
): CategoryDef[] {
  if (!customEmojis) return BASE_CATEGORIES;
  return BASE_CATEGORIES.map((cat) => ({
    ...cat,
    emoji: customEmojis[cat.id] || cat.emoji,
  }));
}

export function getCategoryMap(
  customEmojis?: Partial<Record<CategoryId, string>>
): Record<CategoryId, CategoryDef> {
  const cats = getCategoriesWithCustomEmojis(customEmojis);
  return cats.reduce((acc, cat) => {
    acc[cat.id] = cat;
    return acc;
  }, {} as Record<CategoryId, CategoryDef>);
}

export const CATEGORIES = BASE_CATEGORIES;
export const CATEGORY_MAP = getCategoryMap();

export function detectCategoryFromKeyword(text: string, fallback: CategoryId = 'misc'): CategoryId {
  const lower = text.toLowerCase().trim();
  
  for (const cat of BASE_CATEGORIES) {
    for (const kw of cat.keywords) {
      const regex = new RegExp(`\\b${kw}\\b`, 'i');
      if (regex.test(lower)) {
        return cat.id;
      }
    }
  }

  for (const cat of BASE_CATEGORIES) {
    for (const kw of cat.keywords) {
      if (lower.includes(kw)) {
        return cat.id;
      }
    }
  }

  return fallback;
}
