import React, { useState } from 'react';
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
import { AppConfig, ThemeAccentId } from '../types';
import { ping, describeError } from '../utils/api';
import { THEME_ACCENTS, applyThemeAccent } from '../utils/theme';
import { triggerLightHaptic, triggerSuccessHaptic, triggerErrorHaptic } from '../utils/haptics';
import { PWAInstallButton } from './PWAInstallButton';

interface Props {
  config: AppConfig;
  onUpdateConfig: (updated: Partial<AppConfig>) => void;
  lastSynced: string | null;
  snapshotError: string | null;
  monthCount: number | null;
}

export const ConfigScreen: React.FC<Props> = ({
  config,
  onUpdateConfig,
  lastSynced,
  snapshotError,
  monthCount,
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
    applyThemeAccent(themeId);
    onUpdateConfig({ themeAccent: themeId });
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

  const selectedTheme = THEME_ACCENTS.find((t) => t.id === config.themeAccent) || THEME_ACCENTS[0];

  return (
    <div className="w-full max-w-md mx-auto px-4 pb-28 pt-2 space-y-4">
      {/* 1. Webhook Endpoint */}
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg">
        <div className="flex items-center justify-between mb-2">
          <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
            <Link2 className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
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
          className="w-full bg-slate-900/90 border border-slate-700 focus:border-slate-500 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition mb-2"
        />

        <div className="flex items-center justify-between gap-2 mt-2">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testStatus.loading}
            className="flex-1 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 border border-slate-700 text-xs font-semibold transition flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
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
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg">
        <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1.5">
          <FileSpreadsheet className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
          <span>Google Sheet Link (Deep-Link)</span>
        </label>
        <input
          type="url"
          value={sheetUrlInput}
          onChange={(e) => handleSaveSheetUrl(e.target.value)}
          placeholder="https://docs.google.com/spreadsheets/d/..."
          className="w-full bg-slate-900/90 border border-slate-700 focus:border-slate-500 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition"
        />
        <p className="text-[11px] text-slate-500 mt-1">
          Used by the link icon in the top-right header.
        </p>
      </div>

      {/* 2b. Receipt folder */}
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg">
        <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1.5">
          <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
          <span>Receipt Folder (Google Drive)</span>
        </label>
        <input
          type="text"
          value={receiptFolderInput}
          onChange={(e) => handleSaveReceiptFolder(e.target.value)}
          placeholder="https://drive.google.com/drive/folders/..."
          className="w-full bg-slate-900/90 border border-slate-700 focus:border-slate-500 rounded-xl px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition"
        />
        <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
          Open the Drive folder you want, copy its link, paste it here. Leave blank to use a folder
          called <strong className="text-slate-300">Tally Receipts</strong> in My Drive. Photos are
          uploaded when you save an entry and linked from the ledger.
        </p>
      </div>

      {/* 3. Appearance & Preferences: Theme Accent Dropdown & Target Month */}
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg space-y-3.5">
        <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
          <Palette className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
          <span>Appearance & Preferences</span>
        </h2>

        {/* Compact Theme Accent Dropdown */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-medium text-slate-300">Theme Accent</label>
            <div className="flex items-center gap-1.5">
              <span
                className="w-3 h-3 rounded-full"
                style={{ backgroundColor: selectedTheme.hex }}
              />
              <span className="text-[11px] font-mono text-slate-400">
                {selectedTheme.name}
              </span>
            </div>
          </div>

          <div className="relative">
            <select
              value={config.themeAccent}
              onChange={(e) => handleThemeChange(e.target.value as ThemeAccentId)}
              className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-xs font-semibold text-white focus:outline-none transition appearance-none cursor-pointer pr-8"
            >
              {THEME_ACCENTS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.hex})
                </option>
              ))}
            </select>
            <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-3 pointer-events-none" />
          </div>
        </div>

        {/* Target Month lives on the Stats screen only — one control for one value. */}
      </div>

      {/* 4. Daily Spend Target (Daily Budget) */}
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg space-y-3">
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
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
            className="w-full bg-slate-900/90 border border-slate-700 focus:border-slate-500 rounded-xl pl-8 pr-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none transition"
          />
        </div>

        <p className="text-[11px] text-slate-400 leading-relaxed">
          Warns on the Log screen when you approach (≥80%) or exceed (≥100%) your daily expenditure target.
        </p>
      </div>

      {/* 5. Sensory Settings */}
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg">
        <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">
          Sensory Feedback
        </h2>

        <div className="space-y-3">
          {/* Haptic Feedback Toggle */}
          <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/60 border border-slate-700/60">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-slate-800 flex items-center justify-center text-slate-300">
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
              className="w-12 h-6 rounded-full transition-colors relative p-0.5 cursor-pointer"
              style={{
                backgroundColor: config.hapticEnabled ? 'var(--accent-color)' : '#334155',
              }}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white transition-transform ${
                  config.hapticEnabled ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* 5. Connection status */}
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
            <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--accent-color)' }} />
            <span>Sheet Status</span>
          </h2>
          <span
            className={`text-xs font-semibold px-2 py-0.5 rounded-full font-mono ${
              snapshotError
                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                : lastSynced
                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                : 'bg-slate-700/40 text-slate-300 border border-slate-600'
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
      <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 shadow-lg">
        <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
          PWA Installation
        </h2>
        <PWAInstallButton variant="full" />
      </div>

      {/* Google Apps Script Modal */}
      {showScriptModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col rounded-2xl bg-[#1e293b] border border-slate-700 p-5 shadow-2xl relative text-left">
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
