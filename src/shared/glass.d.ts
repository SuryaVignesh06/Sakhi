export interface GlassOptions {
  variant?: 'frosted' | 'clear' | 'blur' | 'dark';
  shape?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'pill' | 'circle' | 'sharp';
  blur?: number;
  tint?: number;
  interactive?: boolean;
  refract?: boolean;
  adaptive?: boolean;
  lum?: number;
}

export function behindLuminance(el: HTMLElement): number | null;
export function updateGlassLum(el: HTMLElement): void;
export function glassAdapt(el: HTMLElement): () => void;
export function refreshAllGlassLuminance(root?: ParentNode | null): void;
export function enableGlassRefractIfChromium(): void;
export function startGlassObserver(root?: HTMLElement | null): () => void;
export const glass: ((el: HTMLElement, opts?: GlassOptions) => HTMLElement) & {
  destroy: (el: HTMLElement) => void;
};
