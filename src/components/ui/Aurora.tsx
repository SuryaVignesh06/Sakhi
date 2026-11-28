'use client';

import { useEffect, useRef, type CSSProperties } from 'react';
import { mountAurora, type AuroraController, type AuroraInput } from '../../shared/aurora-gl';
import './Aurora.css';

export interface AuroraProps extends AuroraInput {
  className?: string;
  style?: CSSProperties;
}

const Aurora = ({
  colorStops = ['#5227FF', '#7cff67', '#5227FF'],
  amplitude = 1,
  blend = 0.5,
  speed = 1,
  time,
  height = 0.45,
  scale = 1,
  glow = 0.6,
  brightness = 1,
  layers = 1,
  direction = 'top',
  mouseInteraction = true,
  intro = true,
  opacity = 1,
  lightMode = false,
  paused = false,
  dpr,
  className = '',
  style
}: AuroraProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctrlRef = useRef<AuroraController | null>(null);
  const propsRef = useRef<AuroraInput>({});
  propsRef.current = {
    colorStops,
    amplitude,
    blend,
    speed,
    time,
    height,
    scale,
    glow,
    brightness,
    layers,
    direction,
    mouseInteraction,
    intro,
    opacity,
    lightMode,
    paused,
    dpr
  };

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return undefined;
    const ctrl = mountAurora(container, canvas, propsRef.current);
    ctrlRef.current = ctrl;
    return () => {
      ctrl?.destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.update(propsRef.current);
  });

  return (
    <div ref={containerRef} className={`aurora-container${className ? ` ${className}` : ''}`} style={style}>
      <canvas ref={canvasRef} className="aurora-canvas" aria-hidden="true" />
    </div>
  );
};

export default Aurora;
