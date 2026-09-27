import React from 'react';
import { PlusCircle, BarChart3, Settings } from 'lucide-react';
import { triggerLightHaptic } from '../utils/haptics';

export type TabType = 'log' | 'stats' | 'config';

interface Props {
  activeTab: TabType;
  onChangeTab: (tab: TabType) => void;
  pendingCount: number;
  hapticEnabled: boolean;
}

export const BottomNav: React.FC<Props> = ({
  activeTab,
  onChangeTab,
  pendingCount,
  hapticEnabled,
}) => {
  const handleTabClick = (tab: TabType) => {
    if (tab !== activeTab) {
      triggerLightHaptic(hapticEnabled);
      onChangeTab(tab);
    }
  };

  const tabs: { id: TabType; label: string; icon: React.ReactNode }[] = [
    {
      id: 'log',
      label: 'Log',
      icon: <PlusCircle className="w-5 h-5 transition-transform group-active:scale-90" />,
    },
    {
      id: 'stats',
      label: 'Stats',
      icon: <BarChart3 className="w-5 h-5 transition-transform group-active:scale-90" />,
    },
    {
      id: 'config',
      label: 'Config',
      icon: <Settings className="w-5 h-5 transition-transform group-active:scale-90" />,
    },
  ];

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 bg-[#0b0f19]/95 backdrop-blur-xl border-t border-slate-800/80 pb-[env(safe-area-inset-bottom,0px)]">
      <div className="max-w-md mx-auto grid grid-cols-3 h-16 items-center px-4">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabClick(tab.id)}
              className="relative group flex flex-col items-center justify-center py-1 transition-all select-none touch-manipulation cursor-pointer"
              style={{
                color: isActive ? 'var(--accent-color)' : '#94a3b8',
              }}
            >
              {/* Active glow indicator */}
              {isActive && (
                <span
                  className="absolute -top-1 w-10 h-1 rounded-full transition-all duration-300"
                  style={{
                    backgroundColor: 'var(--accent-color)',
                    boxShadow: '0 0 10px var(--accent-color)',
                  }}
                />
              )}

              <div className="relative mb-0.5">
                {tab.icon}
                {tab.id === 'config' && pendingCount > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 bg-amber-500 text-slate-950 font-bold text-[10px] w-4 h-4 rounded-full flex items-center justify-center animate-pulse">
                    {pendingCount > 9 ? '9+' : pendingCount}
                  </span>
                )}
              </div>

              <span
                className={`text-[11px] tracking-tight font-medium ${
                  isActive ? 'font-bold' : 'text-slate-400'
                }`}
                style={{
                  color: isActive ? 'var(--accent-color)' : undefined,
                }}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
