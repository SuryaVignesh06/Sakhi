import { randomUUID } from 'node:crypto';
import type { FormSnapshot, FormAction } from '../tools/screenTask.js';

export const ACTION_TYPES = ['CLICK', 'DOUBLE_CLICK', 'RIGHT_CLICK', 'MOVE_MOUSE', 'DRAG', 'SCROLL', 'TYPE',
  'KEY_PRESS', 'HOTKEY', 'WAIT', 'SELECT', 'CHECK', 'UNCHECK', 'FOCUS_WINDOW', 'SWITCH_WINDOW', 'OPEN_URL',
  'COPY', 'PASTE', 'SCREENSHOT', 'SUBMIT', 'BACK', 'FORWARD', 'UPLOAD'] as const;
export type ActionType = typeof ACTION_TYPES[number];
export type Grounding = 'DOM' | 'UIA' | 'VISION';
export interface Bounds { x: number; y: number; w: number; h: number }
export interface ComputerAction {
  actionId: string; type: ActionType; target?: { id?: string; label?: string; x?: number; y?: number; bounds?: Bounds };
  confidence: number; reason: string; requiresConfirmation: boolean;
  value?: string | string[]; keys?: string[]; direction?: 'up' | 'down' | 'top' | 'reveal'; amount?: number;
  fileIds?: string[]; durationMs?: number; destination?: { x: number; y: number };
}
export interface ScreenObservation {
  windows?: { id: string; title: string; app?: string }[];
  observationId: string; timestamp: number; screenWidth: number; screenHeight: number;
  displayId?: string; activeWindow?: string; activeApp?: string; cursor?: { x: number; y: number };
  scaleFactor?: number; viewport?: Bounds; coordinateSpace: 'desktop-physical' | 'viewport-css';
  grounding: Grounding; semanticElements: FormSnapshot['controls']; accessibilityTree?: unknown;
  screenshot?: FormSnapshot['image']; snapshot: FormSnapshot;
}
export type ComputerStatus = 'OBSERVING' | 'UNDERSTANDING' | 'PLANNING' | 'CLICKING' | 'TYPING' | 'SCROLLING'
  | 'VERIFYING' | 'WAITING' | 'READY_FOR_SUBMISSION' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export interface ComputerTaskState {
  taskId: string; goal: string; status: ComputerStatus; currentStep: string; completedSteps: string[];
  failedSteps: string[]; retryCount: number; lastObservationId?: string; lastActionId?: string; confidence?: number;
}
export const COMPUTER_EVENTS = ['started', 'observing', 'thinking', 'action_proposed', 'action_started',
  'action_completed', 'verification_started', 'verification_completed', 'recovery_started', 'user_required',
  'completed', 'failed'] as const;
export type ComputerEventType = `computer_use.${typeof COMPUTER_EVENTS[number]}`;
/** Metadata only: never send values, screenshots, profile data or secrets to replay logs. */
export interface ComputerEvent {
  taskId: string; state: ComputerStatus; message: string; provider?: string; model?: string;
  observationId?: string; actionId?: string; actionType?: ActionType; grounding?: Grounding;
  confidence?: number; verified?: boolean; retryCount: number;
}

export function formAction(action: FormAction, snapshot: FormSnapshot): ComputerAction {
  const target = snapshot.controls.find(c => c.id === action.id) || snapshot.scrollTargets?.find(c => c.id === action.id);
  return { actionId: randomUUID(), type: ({ fill: 'TYPE', click: 'CLICK', select: 'SELECT', check: action.checked ? 'CHECK' : 'UNCHECK',
    scroll: 'SCROLL', upload: 'UPLOAD' } as const)[action.action], target: { id: action.id, label: target?.label, bounds: target?.bounds },
    confidence: action.confidence ?? 1, reason: action.reason || 'Execute the validated form action', requiresConfirmation: false,
    value: action.value, direction: action.direction, amount: action.amount, fileIds: action.fileIds };
}

export function normalizeAction(raw: unknown): ComputerAction {
  if (!raw || typeof raw !== 'object') throw new Error('The selected model returned no usable action.');
  const a = raw as Record<string, unknown>;
  if (!ACTION_TYPES.includes(a.type as ActionType)) throw new Error('Unsupported computer action.');
  if (typeof a.confidence !== 'number' || !Number.isFinite(a.confidence) || a.confidence < 0 || a.confidence > 1)
    throw new Error('An action must include confidence between 0 and 1.');
  if (typeof a.reason !== 'string' || !a.reason.trim()) throw new Error('An action must explain its purpose.');
  if (a.target !== undefined && (!a.target || typeof a.target !== 'object' || Array.isArray(a.target))) throw new Error('Invalid action target.');
  const target = a.target as ComputerAction['target'];
  if (target && (target.id !== undefined && typeof target.id !== 'string' || target.label !== undefined && typeof target.label !== 'string')) throw new Error('Invalid target ID or label.');
  if (a.value !== undefined && !(typeof a.value === 'string' || Array.isArray(a.value) && a.value.every(v => typeof v === 'string'))) throw new Error('Invalid literal input.');
  if (a.keys !== undefined && (!Array.isArray(a.keys) || !a.keys.length || a.keys.length > 6 || a.keys.some(k => typeof k !== 'string'))) throw new Error('Invalid keyboard action.');
  return { actionId: randomUUID(), type: a.type as ActionType, target, confidence: a.confidence, reason: a.reason.slice(0, 500),
    requiresConfirmation: a.requiresConfirmation === true, value: a.value as ComputerAction['value'], keys: a.keys as string[] | undefined,
    direction: a.direction as ComputerAction['direction'], amount: a.amount as number | undefined,
    durationMs: a.durationMs as number | undefined, destination: a.destination as ComputerAction['destination'] };
}
