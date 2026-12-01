import { ThemeAccentConfig, ThemeAccentId } from '../types';

/**
 * Six complete palettes, not just six accent colors. Each one moves the page
 * background and the panel tint a little so switching feels like a different
 * room, while the layout and type stay identical.
 */
export const THEME_ACCENTS: ThemeAccentConfig[] = [
  {
    id: 'emerald',
    name: 'Emerald',
    hex: '#10b981',
    hoverHex: '#34d399',
    bgRgba: 'rgba(16, 185, 129, 0.12)',
    borderRgba: 'rgba(16, 185, 129, 0.38)',
    ringRgba: 'rgba(16, 185, 129, 0.5)',
    bg: '#0a0e16',
    panel: '#0e1521',
    accentText: '#37d6a0',
    accentInk: '#04150e',
  },
  {
    id: 'violet',
    name: 'Violet',
    hex: '#8b5cf6',
    hoverHex: '#a78bfa',
    bgRgba: 'rgba(139, 92, 246, 0.14)',
    borderRgba: 'rgba(139, 92, 246, 0.4)',
    ringRgba: 'rgba(139, 92, 246, 0.5)',
    bg: '#0b0a14',
    panel: '#12101f',
    accentText: '#b9a3ff',
    accentInk: '#0b0417',
  },
  {
    id: 'cyan',
    name: 'Cyan',
    hex: '#06b6d4',
    hoverHex: '#22d3ee',
    bgRgba: 'rgba(6, 182, 212, 0.12)',
    borderRgba: 'rgba(6, 182, 212, 0.4)',
    ringRgba: 'rgba(6, 182, 212, 0.5)',
    bg: '#071016',
    panel: '#0b1a21',
    accentText: '#4ed8ea',
    accentInk: '#031015',
  },
  {
    id: 'amber',
    name: 'Amber',
    hex: '#f59e0b',
    hoverHex: '#fbbf24',
    bgRgba: 'rgba(245, 158, 11, 0.12)',
    borderRgba: 'rgba(245, 158, 11, 0.4)',
    ringRgba: 'rgba(245, 158, 11, 0.5)',
    bg: '#0f0c07',
    panel: '#1a150d',
    accentText: '#f5c46a',
    accentInk: '#160d01',
  },
  {
    id: 'rose',
    name: 'Rose',
    hex: '#f43f5e',
    hoverHex: '#fb7185',
    bgRgba: 'rgba(244, 63, 94, 0.12)',
    borderRgba: 'rgba(244, 63, 94, 0.4)',
    ringRgba: 'rgba(244, 63, 94, 0.5)',
    bg: '#120a0e',
    panel: '#1d1016',
    accentText: '#fb8fa0',
    accentInk: '#170409',
  },
  {
    id: 'slate',
    name: 'Slate',
    hex: '#94a3b8',
    hoverHex: '#cbd5e1',
    bgRgba: 'rgba(148, 163, 184, 0.12)',
    borderRgba: 'rgba(148, 163, 184, 0.4)',
    ringRgba: 'rgba(148, 163, 184, 0.5)',
    bg: '#0b0e13',
    panel: '#131821',
    accentText: '#c3cedd',
    accentInk: '#0a0f16',
  },
];

export const THEME_MAP = THEME_ACCENTS.reduce((acc, t) => {
  acc[t.id] = t;
  return acc;
}, {} as Record<string, ThemeAccentConfig>);

function hexToRgb(hex: string): [number, number, number] {
  const clean = String(hex || '').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num) || full.length !== 6) return [16, 185, 129];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function toHex(rgb: [number, number, number]): string {
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function mix(hex: string, target: string, amount: number): string {
  const a = hexToRgb(hex);
  const b = hexToRgb(target);
  return toHex([
    a[0] + (b[0] - a[0]) * amount,
    a[1] + (b[1] - a[1]) * amount,
    a[2] + (b[2] - a[2]) * amount,
  ]);
}

/** Builds a palette around any accent, keeping the neutral dark surfaces. */
export function buildCustomTheme(hex: string): ThemeAccentConfig {
  const base = THEME_MAP.emerald;
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#10b981';
  const [r, g, b] = hexToRgb(clean);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return {
    ...base,
    id: 'custom',
    name: 'Custom',
    hex: clean,
    hoverHex: mix(clean, '#ffffff', 0.18),
    accentText: mix(clean, '#ffffff', 0.42),
    accentInk: luminance > 0.55 ? '#0a0f14' : '#ffffff',
    bgRgba: `rgba(${r}, ${g}, ${b}, 0.12)`,
    borderRgba: `rgba(${r}, ${g}, ${b}, 0.38)`,
    ringRgba: `rgba(${r}, ${g}, ${b}, 0.5)`,
  };
}

export function applyThemeAccent(accentId: ThemeAccentId = 'emerald', customHex?: string): void {
  if (typeof document === 'undefined') return;
  const theme =
    accentId === 'custom' && customHex
      ? buildCustomTheme(customHex)
      : THEME_MAP[accentId] || THEME_MAP.emerald;
  const root = document.documentElement;

  root.style.setProperty('--accent-color', theme.hex);
  root.style.setProperty('--accent-hover', theme.hoverHex);
  root.style.setProperty('--accent-bg', theme.bgRgba);
  root.style.setProperty('--accent-border', theme.borderRgba);
  root.style.setProperty('--accent-ring', theme.ringRgba);
  root.style.setProperty('--accent-text', theme.accentText);
  root.style.setProperty('--accent-ink', theme.accentInk);
  root.style.setProperty('--app-bg', theme.bg);
  root.style.setProperty('--panel', theme.panel);

  document.body.style.backgroundColor = theme.bg;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme.bg);
}
