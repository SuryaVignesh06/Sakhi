import React, { useEffect, useRef } from 'react';
import { glassAdapt } from '../../shared/glass.js';
import '../../shared/glass.css';

export type GlassVariant = 'frosted' | 'clear' | 'blur' | 'dark';
export type GlassShape = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'pill' | 'circle' | 'sharp';
export type GlassTag =
  | 'div'
  | 'section'
  | 'article'
  | 'header'
  | 'footer'
  | 'nav'
  | 'aside'
  | 'main'
  | 'button'
  | 'span'
  | 'a';

export interface GlassProps extends React.AllHTMLAttributes<HTMLElement> {
  as?: GlassTag;
  variant?: GlassVariant;
  shape?: GlassShape;
  blur?: number;
  tint?: number;
  interactive?: boolean;
  refract?: boolean;
  adaptive?: boolean;
  lum?: number;
}

/**
 * Background-Adaptive Glass UI v2 Component (GLASS_UI.md §11.2)
 */
export function Glass({
  as: Tag = 'div',
  variant = 'frosted',
  shape = 'lg',
  blur,
  tint,
  interactive,
  refract,
  adaptive = true,
  lum,
  className = '',
  style,
  children,
  ...rest
}: GlassProps) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (adaptive && lum == null && ref.current) {
      return glassAdapt(ref.current);
    }
  }, [adaptive, lum]);

  const shapeCls = ['pill', 'circle', 'sharp'].includes(shape) ? `glass--${shape}` : `glass--r-${shape}`;
  const vars: React.CSSProperties & Record<string, string | number> = { ...(style || {}) };
  if (blur != null) vars['--g-blur'] = `${blur}px`;
  if (tint != null) vars['--g-tint'] = tint;
  if (lum != null) vars['--g-lum'] = lum;

  const cls = [
    'glass',
    `glass--${variant}`,
    shapeCls,
    interactive ? 'glass--interactive' : '',
    refract ? 'glass--refract' : '',
    className
  ].filter(Boolean).join(' ');

  return React.createElement(Tag, { ref, style: vars, className: cls, ...rest }, children);
}

export default Glass;
