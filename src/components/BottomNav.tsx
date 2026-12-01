import React from 'react';
import { Plus, BarChart3, SlidersHorizontal } from 'lucide-react';
import { triggerLightHaptic } from '../utils/haptics';

export type TabType = 'log' | 'stats' | 'config';

interface Props {
  activeTab: TabType;
  onChangeTab: (tab: TabType) => void;
  hapticEnabled: boolean;
}

export const BottomNav: React.FC<Props> = ({
  activeTab,
  onChangeTab,
  hapticEnabled,
}) => {
  const handleTabClick = (tab: TabType) => {
    if (tab !== activeTab) {
      triggerLightHaptic(hapticEnabled);
      onChangeTab(tab);
    }
  };

  const tabs: { id: TabType; label: string; icon: React.ReactNode }[] = [
    { id: 'log', label: 'Log', icon: <Plus className="w-[18px] h-[18px]" strokeWidth={1.8} /> },
    { id: 'stats', label: 'Stats', icon: <BarChart3 className="w-[18px] h-[18px]" strokeWidth={1.8} /> },
    { id: 'config', label: 'Settings', icon: <SlidersHorizontal className="w-[18px] h-[18px]" strokeWidth={1.8} /> },
  ];

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 bg-[var(--app-bg)]/92 backdrop-blur-xl border-t border-[var(--line)] pb-[env(safe-area-inset-bottom,0px)]">
      <div className="max-w-md mx-auto grid grid-cols-3 h-16 items-center px-4">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabClick(tab.id)}
              className={`flex flex-col items-center justify-center gap-1 py-1 transition select-none touch-manipulation cursor-pointer ${
                isActive ? 'text-[var(--accent-text)]' : 'text-[var(--faint)]'
              }`}
            >
              {tab.icon}
              <span className={`text-[9.5px] tracking-tight ${isActive ? 'font-semibold' : 'font-medium'}`}>
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
