import React from 'react';
import { Sun, Moon } from 'lucide-react';
import PixelSwap from './components/reactbits/PixelSwap';

interface AnimatedThemeTogglerProps {
  theme: 'dark' | 'light';
  onToggle: () => void;
}

/* The icon itself swaps sun ↔ moon with React Bits' PixelSwap, matching the
   pixel sweep the whole screen does (pixelThemeSwap.ts). */
export const AnimatedThemeToggler: React.FC<AnimatedThemeTogglerProps> = ({ theme, onToggle }) => {
  const isDark = theme === 'dark';

  return (
    <button
      onClick={onToggle}
      className={`animated-theme-toggler-btn ${isDark ? 'is-dark' : 'is-light'}`}
      title={`Switch to ${isDark ? 'Light' : 'Dark'} mode`}
      aria-label={`Theme: ${theme}. Switch to ${isDark ? 'light' : 'dark'}`}
    >
      <PixelSwap
        className="toggler-pixelswap"
        firstContent={<span className="toggler-glyph"><Moon size={18} strokeWidth={1.8} /></span>}
        secondContent={<span className="toggler-glyph"><Sun size={18} strokeWidth={1.8} /></span>}
        trigger="manual"
        active={!isDark}
        pixelSize={8}
        pixelRadius={30}
        pixelScale={0.35}
        duration={520}
        pixelDuration={260}
        pattern="diagonal"
        aspectRatio="1 / 1"
        style={{ width: 20 }}
      />
    </button>
  );
};

export default AnimatedThemeToggler;
