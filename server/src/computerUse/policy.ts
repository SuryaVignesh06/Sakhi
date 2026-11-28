import type { ComputerAction, ScreenObservation } from './protocol.js';
import { assertPoint } from './coordinates.js';

export class UserRequired extends Error {}
export class ConfirmationRequired extends UserRequired {}
const SENSITIVE = /\b(?:submit|send|publish|purchase|buy|pay|place\s+order|book|delete|remove|reset|sign\s+up|register|apply|transfer|format|uninstall)\b/i;
export function validateComputerAction(action: ComputerAction, observation: ScreenObservation, confirmed = false): void {
  if (action.confidence < 0.7) throw new Error('Low confidence: reobserve before acting.');
  const control = observation.semanticElements.find(c => c.id === action.target?.id);
  const scroll = observation.snapshot.scrollTargets?.find(c => c.id === action.target?.id);
  const windowTarget = observation.windows?.find(w => w.id === action.target?.id);
  if (control?.type === 'ocr-text' && action.type !== 'CLICK') throw new Error('Invalid action: OCR text supports a grounded click only.');
  if (!confirmed && (action.requiresConfirmation || action.type === 'SUBMIT' || SENSITIVE.test(action.target?.label || control?.label || '')))
    throw new ConfirmationRequired('Please confirm this specific final or sensitive action before I continue.');
  if (control && (control.disabled || control.readOnly && action.type === 'TYPE' || control.password || control.type === 'password')) throw new UserRequired('This control is unavailable or requires you to enter sensitive information.');
  if (action.target?.id && !control && !scroll && !windowTarget) throw new Error('stale_control: the proposed ID is not present in the current observation.');
  if (['FOCUS_WINDOW', 'SWITCH_WINDOW'].includes(action.type) && (!windowTarget || action.target?.label !== windowTarget.title)) throw new Error('Invalid window action: choose an observed window and its exact title.');
  if (action.type === 'COPY' && (!control || typeof control.value !== 'string' || !control.value)) throw new Error('Copy requires an observed non-empty value.');
  if (action.type === 'PASTE' && (!control || !['edit', 'text', 'textarea', 'email', 'tel', 'search', 'textbox', 'contenteditable'].includes(control.type))) throw new Error('Paste requires an observed editable field.');
  if (action.type === 'OPEN_URL') {
    if (typeof action.value !== 'string') throw new Error('Invalid web address.');
    const url = new URL(action.value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only http/https URLs without embedded credentials can be opened.');
  }
  if (action.target?.label && control && action.target.label !== control.label) throw new Error('control_changed: the target label does not match.');
  if (['CLICK', 'DOUBLE_CLICK', 'RIGHT_CLICK', 'MOVE_MOUSE', 'DRAG'].includes(action.type) && !control) {
    if (!observation.viewport || typeof action.target?.x !== 'number' || typeof action.target?.y !== 'number') throw new Error('Invalid action: no grounded target.');
    assertPoint({ x: action.target.x, y: action.target.y }, observation.viewport);
  }
  if (action.type === 'DRAG') {
    if (!action.destination || !observation.viewport) throw new Error('Invalid drag destination.');
    assertPoint(action.destination, observation.viewport);
  }
  if (['TYPE', 'SELECT', 'CHECK', 'UNCHECK'].includes(action.type) && !control) throw new Error('Invalid action: input requires an observed editable control.');
  if (action.type === 'TYPE' && (typeof action.value !== 'string' || !['edit', 'document', 'text', 'textarea', 'email', 'number', 'search', 'url', 'tel', 'date', 'time', 'textbox', 'contenteditable', 'slider', 'spinner'].includes(control!.type))) throw new Error('Invalid action: target is not an observed text or value field.');
  if (['CHECK', 'UNCHECK'].includes(action.type) && !['checkbox', 'radio', 'radiobutton', 'switch'].includes(control!.type)) throw new Error('Invalid action: target has no check state.');
  if (action.type === 'SELECT' && typeof action.value !== 'string' && !Array.isArray(action.value)) throw new Error('Invalid selection.');
  if (action.type === 'SCROLL' && (!scroll || !['up', 'down', 'top', 'reveal'].includes(action.direction || 'down')
    || action.amount !== undefined && (!Number.isFinite(action.amount) || action.amount < 0.25 || action.amount > 1))) throw new Error('Invalid action: scroll an observed panel by at most one viewport.');
  if (['KEY_PRESS', 'HOTKEY'].includes(action.type) && !action.keys?.length) throw new Error('Invalid keyboard action.');
  if (['KEY_PRESS', 'HOTKEY'].includes(action.type) && (!observation.snapshot.focusedControl || observation.snapshot.focusedControl.password)) throw new UserRequired('The keyboard focus must be observed and must not be a password field.');
  // Enter and arbitrary shortcuts can send messages or execute terminal commands.
  if (!confirmed && ['KEY_PRESS', 'HOTKEY'].includes(action.type) && action.keys?.some(k => /^(?:enter|return|delete|del|f4)$/i.test(k))) throw new ConfirmationRequired('This key could send, execute, delete or close content. Confirm the specific action.');
  if (action.type === 'WAIT' && action.durationMs !== undefined && (!Number.isFinite(action.durationMs) || action.durationMs < 0 || action.durationMs > 5000)) throw new Error('Invalid wait duration.');
}
