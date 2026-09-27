import { ThemeAccentConfig, ThemeAccentId } from '../types';

export const THEME_ACCENTS: ThemeAccentConfig[] = [
  {
    id: 'emerald',
    name: 'Emerald Green',
    hex: '#10b981',
    hoverHex: '#059669',
    bgRgba: 'rgba(16, 185, 129, 0.15)',
    borderRgba: 'rgba(16, 185, 129, 0.4)',
    ringRgba: 'rgba(16, 185, 129, 0.5)',
  },
  {
    id: 'violet',
    name: 'Electric Violet',
    hex: '#8b5cf6',
    hoverHex: '#7c3aed',
    bgRgba: 'rgba(139, 92, 246, 0.15)',
    borderRgba: 'rgba(139, 92, 246, 0.4)',
    ringRgba: 'rgba(139, 92, 246, 0.5)',
  },
  {
    id: 'cyan',
    name: 'Ocean Cyan',
    hex: '#06b6d4',
    hoverHex: '#0891b2',
    bgRgba: 'rgba(6, 182, 212, 0.15)',
    borderRgba: 'rgba(6, 182, 212, 0.4)',
    ringRgba: 'rgba(6, 182, 212, 0.5)',
  },
  {
    id: 'amber',
    name: 'Amber Gold',
    hex: '#f59e0b',
    hoverHex: '#d97706',
    bgRgba: 'rgba(245, 158, 11, 0.15)',
    borderRgba: 'rgba(245, 158, 11, 0.4)',
    ringRgba: 'rgba(245, 158, 11, 0.5)',
  },
  {
    id: 'rose',
    name: 'Rose Red',
    hex: '#f43f5e',
    hoverHex: '#e11d48',
    bgRgba: 'rgba(244, 63, 94, 0.15)',
    borderRgba: 'rgba(244, 63, 94, 0.4)',
    ringRgba: 'rgba(244, 63, 94, 0.5)',
  },
  {
    id: 'slate',
    name: 'Monochrome / Slate',
    hex: '#94a3b8',
    hoverHex: '#64748b',
    bgRgba: 'rgba(148, 163, 184, 0.15)',
    borderRgba: 'rgba(148, 163, 184, 0.4)',
    ringRgba: 'rgba(148, 163, 184, 0.5)',
  },
];

export const THEME_MAP = THEME_ACCENTS.reduce((acc, t) => {
  acc[t.id] = t;
  return acc;
}, {} as Record<ThemeAccentId, ThemeAccentConfig>);

export function applyThemeAccent(accentId: ThemeAccentId = 'emerald'): void {
  if (typeof document === 'undefined') return;
  const theme = THEME_MAP[accentId] || THEME_MAP.emerald;
  const root = document.documentElement;

  root.style.setProperty('--accent-color', theme.hex);
  root.style.setProperty('--accent-hover', theme.hoverHex);
  root.style.setProperty('--accent-bg', theme.bgRgba);
  root.style.setProperty('--accent-border', theme.borderRgba);
  root.style.setProperty('--accent-ring', theme.ringRgba);
}
