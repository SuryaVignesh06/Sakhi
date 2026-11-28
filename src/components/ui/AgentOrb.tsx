import type { CSSProperties } from 'react';
import { Orb, type AgentState } from './orb';
import './AgentOrb.css';

/**
 * An agent's orb, the way ElevenLabs UI presents it: the shader orb set in a
 * soft recessed bezel — a muted ring with an inner shadow around a background
 * well — so every agent everywhere in Sakhi reads as the same object.
 *
 * `still` draws a light CSS stand-in instead of the WebGL orb, for places
 * that show many orbs at once or orbs that never animate (old messages): a
 * page can only hold a handful of WebGL canvases before the browser starts
 * dropping them.
 */
export function AgentOrb({ colors, agentState = null, size, fill = false, still = false, seed, className = '' }: {
  colors: [string, string];
  agentState?: AgentState;
  /** Pixel size; omit with `fill` to take the parent's box. */
  size?: number;
  fill?: boolean;
  still?: boolean;
  seed?: number;
  className?: string;
}) {
  const style = { '--ao-c1': colors[0], '--ao-c2': colors[1], ...(size ? { width: size, height: size } : null) } as CSSProperties;
  return (
    <span className={`ao-bezel ${fill ? 'is-fill' : ''} ${size && size < 40 ? 'is-small' : ''} ${className}`} style={style} aria-hidden="true">
      <span className="ao-well">
        {still
          ? <span className={`ao-still ${agentState ? `is-${agentState}` : ''}`} />
          : <Orb colors={colors} seed={seed} agentState={agentState} className="ao-canvas" />}
      </span>
    </span>
  );
}

export default AgentOrb;
