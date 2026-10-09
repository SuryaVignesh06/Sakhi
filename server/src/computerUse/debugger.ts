import type { ComputerAction, ScreenObservation } from './protocol.js';

/** Development-only in-memory trace. No files, new control server or production screenshots. */
export class ComputerUseDebugger {
  readonly entries: { at: number; kind: string; data: unknown }[] = [];
  private record(kind: string, data: unknown) {
    if (process.env.SAKHI_COMPUTER_DEBUG !== 'true' || process.env.NODE_ENV === 'production') return;
    this.entries.push({ at: Date.now(), kind, data }); if (this.entries.length > 60) this.entries.shift();
  }
  observation(observation: ScreenObservation) {
    // Raw screenshots/profile values are intentionally not retained, even in development.
    this.record('observation', { id: observation.observationId, grounding: observation.grounding,
      viewport: observation.viewport, coordinates: observation.coordinateSpace,
      elements: observation.semanticElements.filter(c => !c.password).map(c => ({ id: c.id, type: c.type, bounds: c.bounds })) });
  }
  action(action: ComputerAction) { this.record('action', { id: action.actionId, type: action.type,
    target: { id: action.target?.id, x: action.target?.x, y: action.target?.y, bounds: action.target?.bounds }, confidence: action.confidence }); }
  verification(verified: boolean) { this.record('verification', { verified }); }
}
