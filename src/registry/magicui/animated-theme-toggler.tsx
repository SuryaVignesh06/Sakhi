import React from 'react';
import { Sun, Moon } from 'lucide-react';
import { cn } from '@/lib/utils';
import './animated-theme-toggler.css';

export interface AnimatedThemeTogglerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  theme?: 'dark' | 'light';
  onToggle?: () => void;
  className?: string;
}

export const AnimatedThemeToggler: React.FC<AnimatedThemeTogglerProps> = ({
  theme = 'dark',
  onToggle,
  className,
  ...props
}) => {
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        'animated-theme-toggler-btn',
        isDark ? 'is-dark' : 'is-light',
        className
      )}
      title={`Switch to ${isDark ? 'Light' : 'Dark'} mode`}
      aria-label={`Switch to ${isDark ? 'Light' : 'Dark'} mode`}
      {...props}
    >
      <div className="toggler-icon-wrapper">
        <Sun className="icon-sun" size={17} strokeWidth={1.8} />
        <Moon className="icon-moon" size={17} strokeWidth={1.8} />
      </div>
      <span className="toggler-ripple" aria-hidden="true" />
    </button>
  );
};

export default AnimatedThemeToggler;
