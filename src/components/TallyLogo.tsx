import React from 'react';

interface TallyLogoProps {
  className?: string;
  size?: number | string;
  glow?: boolean;
}

export const TallyLogo: React.FC<TallyLogoProps> = ({
  className = 'w-full h-full',
  size,
  glow = true,
}) => {
  return (
    <svg
      viewBox="0 0 100 100"
      className={className}
      style={size ? { width: size, height: size } : undefined}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {glow && (
        <defs>
          <filter id="tallyNeonGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur1" />
            <feGaussianBlur in="SourceGraphic" stdDeviation="1.5" result="blur2" />
            <feMerge>
              <feMergeNode in="blur1" />
              <feMergeNode in="blur2" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
      )}

      {/* 4 Vertical Bars */}
      <g
        stroke="#00f59b"
        strokeWidth="6.5"
        strokeLinecap="round"
        filter={glow ? 'url(#tallyNeonGlow)' : undefined}
      >
        <line x1="30" y1="19" x2="30" y2="81" />
        <line x1="43.3" y1="19" x2="43.3" y2="81" />
        <line x1="56.6" y1="19" x2="56.6" y2="81" />
        <line x1="70" y1="19" x2="70" y2="81" />

        {/* Diagonal Strike */}
        <line x1="16" y1="71" x2="84" y2="29" />
      </g>
    </svg>
  );
};
