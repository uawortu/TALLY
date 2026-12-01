import React, { useEffect, useState } from 'react';
import {
  Link2,
  CheckCircle2,
  XCircle,
  Smartphone,
  Cloud,
  RefreshCw,
  ChevronDown,
  FileSpreadsheet,
  Info,
  Palette,
  Target,
  FolderOpen,
} from 'lucide-react';
import { AppConfig, SheetBudget, ThemeAccentId } from '../types';
import { ping, describeError } from '../utils/api';
import { THEME_ACCENTS, applyThemeAccent, buildCustomTheme } from '../utils/theme';
import { monthLabel } from '../utils/dates';
import { triggerLightHaptic, triggerSuccessHaptic, triggerErrorHaptic } from '../utils/haptics';
import { PWAInstallButton } from './PWAInstallButton';

interface Props {
  config: AppConfig;
  onUpdateConfig: (updated: Partial<AppConfig>) => void;
  lastSynced: string | null;
  snapshotError: string | null;
  monthCount: number | null;
  activeMonth: string;
  monthBudget: SheetBudget | null;
  onSetMonthlyBudget: (split: Record<string, number>) => Promise<{ ok: boolean; message?: string }>;
}

const BUDGET_FIELDS: Array<{ key: keyof SheetBudget; label: string }> = [
  { key: 'food', label: 'Food' },
  { key: 'airtime', label: 'Airtime' },
  { key: 'transport', label: 'Transport' },
  { key: 'misc', label: 'Misc' },
  { key: 'electricity', label: 'Power' },
  { key: 'pos', label: 'POS' },
];

export const ConfigScreen: React.FC<Props> = ({
  config,
  onUpdateConfig,
  lastSynced,
  snapshotError,
  monthCount,
  activeMonth,
  monthBudget,
  onSetMonthlyBudget,
}) => {
  const [webhookInput, setWebhookInput] = useState(config.webhookUrl);
  const [sheetUrlInput, setSheetUrlInput] = useState(config.sheetUrl);
  const [receiptFolderInput, setReceiptFolderInput] = useState(config.receiptFolder || '');
  const [testStatus, setTestStatus] = useState<{
    loading: boolean;
    success?: boolean;
    message?: string;
  }>({ loading: false });

  const [showScriptModal, setShowScriptModal] = useState(false);
  const [budgetParts, setBudgetParts] = useState<Record<string, string>>({});
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [budgetMessage, setBudgetMessage] = useState<string | null>(null);

  useEffect(() => {
    setBudgetParts({
      food: monthBudget ? String(monthBudget.food ?? '') : '',
      airtime: monthBudget ? String(monthBudget.airtime ?? '') : '',
      transport: monthBudget ? String(monthBudget.transport ?? '') : '',
      misc: monthBudget ? String(monthBudget.misc ?? '') : '',
      electricity: monthBudget ? String(monthBudget.electricity ?? '') : '',
      pos: monthBudget ? String(monthBudget.pos ?? '') : '',
    });
    setBudgetMessage(null);
  }, [monthBudget, activeMonth]);

  const handleSaveBudget = async () => {
    const split: Record<string, number> = {};
    BUDGET_FIELDS.forEach((field) => {
      split[field.key] = parseFloat((budgetParts[field.key] || '').replace(/[^0-9.]/g, '')) || 0;
    });
    const total = Object.values(split).reduce((sum, value) => sum + value, 0);
    if (total <= 0) {
      setBudgetMessage('Enter at least one amount.');
      return;
    }
    setBudgetSaving(true);
    const result = await onSetMonthlyBudget(split);
    setBudgetSaving(false);
    setBudgetMessage(result.ok ? 'Saved to the sheet.' : result.message || 'Could not save.');
  };
  const [dailyBudgetInput, setDailyBudgetInput] = useState<string>(
    config.dailyBudget && config.dailyBudget > 0 ? String(config.dailyBudget) : ''
  );

  const handleSaveDailyBudget = (valStr: string) => {
    setDailyBudgetInput(valStr);
    const num = parseFloat(valStr.replace(/[^0-9.]/g, ''));
    if (!isNaN(num) && num > 0) {
      onUpdateConfig({ dailyBudget: num });
    } else {
      onUpdateConfig({ dailyBudget: 0 });
    }
  };

  const handleSaveWebhook = (url: string) => {
    setWebhookInput(url);
    onUpdateConfig({ webhookUrl: url.trim() });
  };

  const handleSaveSheetUrl = (url: string) => {
    setSheetUrlInput(url);
    onUpdateConfig({ sheetUrl: url.trim() });
  };

  const handleSaveReceiptFolder = (value: string) => {
    setReceiptFolderInput(value);
    onUpdateConfig({ receiptFolder: value.trim() });
  };

  const handleThemeChange = (themeId: ThemeAccentId) => {
    triggerLightHaptic(config.hapticEnabled);
    applyThemeAccent(themeId, config.customAccent);
    onUpdateConfig({ themeAccent: themeId });
  };

  const handleCustomColour = (hex: string) => {
    triggerLightHaptic(config.hapticEnabled);
    applyThemeAccent('custom', hex);
    onUpdateConfig({ themeAccent: 'custom', customAccent: hex });
  };

  const handleTestConnection = async () => {
    triggerLightHaptic(config.hapticEnabled);

    if (!webhookInput.trim()) {
      setTestStatus({
        loading: false,
        success: false,
        message: 'Please paste a Webhook URL first',
      });
      return;
    }

    setTestStatus({ loading: true });
    try {
      const result = await ping(webhookInput.trim());
      triggerSuccessHaptic(config.hapticEnabled);
      setTestStatus({
        loading: false,
        success: true,
        message: `Connected — ${result.monthTabs} month tab${result.monthTabs === 1 ? '' : 's'}, ledger ${result.ledger ? 'ready' : 'missing (run backfillLedger)'}`,
      });
    } catch (err) {
      triggerErrorHaptic(config.hapticEnabled);
      setTestStatus({ loading: false, success: false, message: describeError(err) });
    }
  };

  const selectedTheme =
    config.themeAccent === 'custom'
      ? buildCustomTheme(config.customAccent || '#10b981')
      : THEME_ACCENTS.find((t) => t.id === config.themeAccent) || THEME_ACCENTS[0];

  return (
    <div className="w-full max-w-md mx-auto px-5 pb-28 pt-1 space-y-0">
      {/* 1. Webhook Endpoint */}
      <div className="pt-5 border-t border-[var(--line)]">
        <div className="flex items-center justify-between mb-2">
          <label className="text-[11px] font-medium text-[var(--muted)] flex items-center gap-1.5">
            <Link2 className="w-3.5 h-3.5" style={{ color: 'var(--faint)' }} />
            <span>Google Apps Script Webhook URL</span>
          </label>
          <button
            type="button"
            onClick={() => setShowScriptModal(!showScriptModal)}
            className="text-[11px] font-medium underline flex items-center gap-1 cursor-pointer"
            style={{ color: 'var(--accent-color)' }}
          >
            <Info className="w-3 h-3" />
            <span>Setup Guide</span>
          </button>
        </div>

        <input
          type="url"
          value={webhookInput}
          onChange={(e) => handleSaveWebhook(e.target.value)}
          placeholder="https://script.google.com/macros/s/.../exec"
          className="w-full bg-[var(--app-bg)]/90 border border-[var(--line)] focus:border-slate-500 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition mb-2"
        />

        <div className="flex items-center justify-between gap-2 mt-2">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testStatus.loading}
            className="flex-1 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 border border-[var(--line)] text-xs font-semibold transition flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {testStatus.loading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent-color)' }} />
            ) : testStatus.success ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            ) : testStatus.success === false ? (
              <XCircle className="w-3.5 h-3.5 text-red-400" />
            ) : (
              <Cloud className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span>{testStatus.loading ? 'Testing...' : 'Test Connection'}</span>
          </button>
        </div>

        {testStatus.message && (
          <div
            className={`mt-2.5 p-2 rounded-lg text-xs font-mono flex items-center gap-2 border ${
              testStatus.success
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                : 'bg-red-500/15 border-red-500/30 text-red-300'
            }`}
          >
            {testStatus.success ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0 text-red-400" />
            )}
            <span className="truncate">{testStatus.message}</span>
          </div>
        )}
      </div>

      {/* 2. Google Sheet Link (Deep-Link) */}
      <div className="pt-5 border-t border-[var(--line)]">
        <label className="block text-[11px] font-medium text-[var(--muted)] mb-2 flex items-center gap-1.5">
          <FileSpreadsheet className="w-3.5 h-3.5" style={{ color: 'var(--faint)' }} />
          <span>Google Sheet Link (Deep-Link)</span>
        </label>
        <input
          type="url"
          value={sheetUrlInput}
          onChange={(e) => handleSaveSheetUrl(e.target.value)}
          placeholder="https://docs.google.com/spreadsheets/d/..."
          className="w-full bg-[var(--app-bg)]/90 border border-[var(--line)] focus:border-slate-500 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition"
        />
        <p className="text-[11px] text-slate-500 mt-1">
          Used by the link icon in the top-right header.
        </p>
      </div>

      {/* 2b. Receipt folder */}
      <div className="pt-5 border-t border-[var(--line)]">
        <label className="block text-[11px] font-medium text-[var(--muted)] mb-2 flex items-center gap-1.5">
          <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--faint)' }} />
          <span>Receipt Folder (Google Drive)</span>
        </label>
        <input
          type="text"
          value={receiptFolderInput}
          onChange={(e) => handleSaveReceiptFolder(e.target.value)}
          placeholder="https://drive.google.com/drive/folders/..."
          className="w-full bg-[var(--app-bg)]/90 border border-[var(--line)] focus:border-slate-500 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition"
        />
        <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
          Open the Drive folder you want, copy its link, paste it here. Leave blank to use a folder
          called <strong className="text-slate-300">Tally Receipts</strong> in My Drive. Photos are
          uploaded when you save an entry and linked from the ledger.
        </p>
      </div>

      {/* 3. Appearance & Preferences: Theme Accent Dropdown & Target Month */}
      <div className="pt-5 border-t border-[var(--line)] space-y-3.5">
        <h2 className="text-[11px] font-medium text-[var(--muted)] flex items-center gap-1.5">
          <Palette className="w-3.5 h-3.5" style={{ color: 'var(--faint)' }} />
          <span>Appearance & Preferences</span>
        </h2>

        {/* Theme swatches: six full palettes, not a dropdown */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-slate-300">Theme</label>
            <span className="text-[11px] text-slate-400">{selectedTheme.name}</span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {THEME_ACCENTS.map((t) => {
              const active = config.themeAccent === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => handleThemeChange(t.id)}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border transition cursor-pointer ${
                    active
                      ? 'border-[var(--accent-border)] bg-[var(--accent-bg)]'
                      : 'border-[var(--line)] hover:border-slate-600'
                  }`}
                  title={`${t.name} theme`}
                >
                  <span
                    className="w-[18px] h-[18px] rounded-full shrink-0"
                    style={{ backgroundColor: t.hex, boxShadow: `0 0 0 3px ${t.bgRgba}` }}
                  />
                  <span className={`text-[11px] ${active ? 'text-white font-semibold' : 'text-slate-300'}`}>
                    {t.name}
                  </span>
                </button>
              );
            })}

            <label
              className={`col-span-3 flex items-center gap-2.5 px-2.5 py-2 rounded-xl border transition cursor-pointer ${
                config.themeAccent === 'custom'
                  ? 'border-[var(--accent-border)] bg-[var(--accent-bg)]'
                  : 'border-[var(--line)] hover:border-slate-600'
              }`}
            >
              <span className="w-[18px] h-[18px] rounded-full overflow-hidden shrink-0 border border-white/20">
                <input
                  type="color"
                  value={config.customAccent || '#10b981'}
                  onChange={(e) => handleCustomColour(e.target.value)}
                  className="w-[150%] h-[150%] -m-[25%] p-0 border-0 cursor-pointer bg-transparent"
                  aria-label="Pick a custom accent colour"
                />
              </span>
              <span className={`text-[11px] ${config.themeAccent === 'custom' ? 'text-white font-semibold' : 'text-slate-300'}`}>
                Custom colour
              </span>
              <span className="ml-auto text-[10px] text-[var(--faint)] num">{config.customAccent || '#10B981'}</span>
            </label>
          </div>
        </div>

        {/* Target Month lives on the Stats screen only — one control for one value. */}
      </div>

      {/* 4. Daily Spend Target (Daily Budget) */}
      <div className="pt-5 border-t border-[var(--line)] space-y-3">
        <div className="flex items-center justify-between">
          <label className="text-[11px] font-medium text-[var(--muted)] flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5" style={{ color: 'var(--faint)' }} />
            <span>Daily Spend Target</span>
          </label>
          <span className="font-mono text-[11px] text-slate-400 font-semibold">
            {config.dailyBudget && config.dailyBudget > 0
              ? `₦${config.dailyBudget.toLocaleString()}/day`
              : 'Disabled'}
          </span>
        </div>

        <div className="relative flex items-center">
          <span
            className="absolute left-3 text-sm font-bold font-mono"
            style={{ color: 'var(--accent-color)' }}
          >
            ₦
          </span>
          <input
            type="number"
            inputMode="numeric"
            value={dailyBudgetInput}
            onChange={(e) => handleSaveDailyBudget(e.target.value)}
            placeholder="e.g., 5000 (0 to disable)"
            className="w-full bg-[var(--app-bg)]/90 border border-[var(--line)] focus:border-slate-500 rounded-xl pl-8 pr-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition"
          />
        </div>

        <p className="text-[11px] text-slate-400 leading-relaxed">
          Warns on the Log screen when you approach (≥80%) or exceed (≥100%) your daily expenditure target.
        </p>
      </div>

      {/* 4b. Monthly budget (writes to the sheet) */}
      <div className="pt-5 border-t border-[var(--line)]">
        <div className="flex items-baseline justify-between mb-2">
          <h2 className="text-[11px] font-medium text-[var(--muted)]">Monthly Budget</h2>
          <span className="text-[11px] text-[var(--faint)]">{monthLabel(activeMonth)}</span>
        </div>

        <div className="grid grid-cols-2 gap-x-4">
          {BUDGET_FIELDS.map((field) => (
            <label
              key={field.key}
              className="flex items-center justify-between gap-2 py-1.5 border-b border-[var(--line)]"
            >
              <span className="text-[10.5px] text-[var(--muted)]">{field.label}</span>
              <input
                type="number"
                inputMode="numeric"
                value={budgetParts[field.key] || ''}
                onChange={(e) => {
                  setBudgetParts((prev) => ({ ...prev, [field.key]: e.target.value }));
                  setBudgetMessage(null);
                }}
                placeholder="0"
                className="w-20 bg-transparent text-right text-[11px] num text-[var(--ink)] placeholder:text-[var(--faint)] focus:outline-none"
              />
            </label>
          ))}
        </div>

        <div className="flex items-center justify-between mt-3">
          <span className="text-[10.5px] text-[var(--faint)] num">
            Total ₦
            {BUDGET_FIELDS.reduce(
              (sum, field) => sum + (parseFloat((budgetParts[field.key] || '').replace(/[^0-9.]/g, '')) || 0),
              0
            ).toLocaleString()}
          </span>
          <button
            type="button"
            onClick={handleSaveBudget}
            disabled={budgetSaving}
            className="px-3.5 py-2 rounded-xl text-[11px] font-semibold transition disabled:opacity-60 cursor-pointer"
            style={{ backgroundColor: 'var(--accent-color)', color: 'var(--accent-ink)' }}
          >
            {budgetSaving ? 'Saving…' : 'Set'}
          </button>
        </div>

        <p className="text-[10px] text-[var(--faint)] mt-2 leading-relaxed">
          Writes the six amounts into row 3 of the month tab. The hero uses their total.
        </p>
        {budgetMessage && (
          <p className="text-[10px] mt-1" style={{ color: budgetMessage.startsWith('Saved') ? 'var(--accent-text)' : '#fb8fa0' }}>
            {budgetMessage}
          </p>
        )}
      </div>

      {/* 5. Sensory Settings */}
      <div className="pt-5 border-t border-[var(--line)]">
        <h2 className="text-[11px] font-medium text-[var(--muted)] mb-3">
          Sensory Feedback
        </h2>

        <div className="space-y-3">
          {/* Haptic Feedback Toggle */}
          <div className="flex items-center justify-between py-2.5">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-[var(--app-bg)]/60 border border-[var(--line)] flex items-center justify-center text-[var(--muted)]">
                <Smartphone
                  className="w-4 h-4"
                  style={{ color: config.hapticEnabled ? 'var(--accent-color)' : '#64748b' }}
                />
              </div>
              <div>
                <p className="text-xs font-semibold text-white">Tactile Haptics</p>
                <p className="text-[11px] text-slate-400">Native vibration on submit & tap</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                const nextVal = !config.hapticEnabled;
                onUpdateConfig({ hapticEnabled: nextVal });
                if (nextVal) triggerSuccessHaptic(true);
              }}
              className="w-11 h-6 rounded-full transition-colors relative p-0.5 cursor-pointer shrink-0"
              style={{
                backgroundColor: config.hapticEnabled ? 'var(--accent-color)' : '#334155',
              }}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white transition-transform ${
                  config.hapticEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* 5. Connection status */}
      <div className="pt-5 border-t border-[var(--line)]">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[11px] font-medium text-[var(--muted)] flex items-center gap-1.5">
            <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--faint)' }} />
            <span>Sheet Status</span>
          </h2>
          <span
            className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${
              snapshotError
                ? 'bg-rose-500/10 text-rose-300'
                : lastSynced
                ? 'bg-[var(--accent-bg)] text-[var(--accent-text)]'
                : 'bg-white/[.04] text-[var(--faint)]'
            }`}
          >
            {snapshotError ? 'Error' : lastSynced ? 'Synced' : 'Not loaded'}
          </span>
        </div>

        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Last read from the sheet</span>
            <span className="font-mono text-slate-200">
              {lastSynced ? new Date(lastSynced).toLocaleString() : '—'}
            </span>
          </div>
          {monthCount !== null && (
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Months in the ledger</span>
              <span className="font-mono text-slate-200">{monthCount}</span>
            </div>
          )}
          {snapshotError && (
            <p className="text-[11px] text-rose-300 font-mono pt-1">{snapshotError}</p>
          )}
        </div>

        <p className="text-[11px] text-slate-400 mt-3 leading-relaxed">
          The app keeps no copy of your transactions. Every number on screen comes from the
          {' '}<strong className="text-slate-300">TallyLog</strong> tab, read fresh each time. Entries logged
          offline wait in a small outbox and send themselves when the connection returns.
        </p>
      </div>

      {/* 6. PWA Homescreen Install Card */}
      <div className="pt-5 border-t border-[var(--line)]">
        <h2 className="text-[11px] font-medium text-[var(--muted)] mb-2">
          PWA Installation
        </h2>
        <PWAInstallButton variant="full" />
      </div>

      {/* Google Apps Script Modal */}
      {showScriptModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col rounded-2xl bg-[var(--panel)] border border-[var(--line)] p-5 shadow-2xl relative text-left">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4" style={{ color: 'var(--accent-color)' }} />
                <span>Google Apps Script Setup (2 Min)</span>
              </h3>
              <button
                onClick={() => setShowScriptModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="overflow-y-auto py-3 space-y-3 text-xs text-slate-300">
              <ol className="list-decimal list-inside space-y-1.5 text-slate-300">
                <li>Create or open your Google Sheet.</li>
                <li>Click <strong>Extensions</strong> → <strong>Apps Script</strong>.</li>
                <li>
                  Open{' '}
                  <a
                    href="https://github.com/uawortu/TALLY/blob/main/apps-script/Code.gs"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-semibold"
                    style={{ color: 'var(--accent-color)' }}
                  >
                    Code.gs on GitHub
                  </a>{' '}
                  and copy the whole file over the default code.
                </li>
              </ol>

              <ol start={4} className="list-decimal list-inside space-y-1.5 text-slate-300">
                <li>
                  Click <strong>Deploy</strong> → <strong>Manage deployments</strong> (or <strong>New deployment</strong>).
                </li>
                <li>
                  Click the <strong>edit pencil icon</strong> on your active deployment, change <strong>Version</strong> to <strong>New version</strong> (required for new code to take effect).
                </li>
                <li>
                  Ensure Execute as: <strong>Me</strong> and Who has access: <strong>Anyone</strong>.
                </li>
                <li>Click <strong>Deploy</strong>, copy the Web app URL, and paste it into Tally!</li>
                <li>
                  In the Apps Script editor, run <strong>backfillLedger</strong> once on a new sheet. If the
                  ledger already exists, run <strong>repairLedgerData</strong> instead (removes duplicate
                  imports, moves misdated rows). Then <strong>reconcileCurrentMonth</strong> adopts anything
                  typed straight into the current tab.
                </li>
              </ol>
            </div>

            <div className="pt-2 border-t border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setShowScriptModal(false)}
                className="px-4 py-2 rounded-xl text-white font-semibold text-xs transition cursor-pointer"
                style={{ backgroundColor: 'var(--accent-color)' }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
