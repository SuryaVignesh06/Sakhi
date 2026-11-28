import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentGrant, Principal } from './types.js';

/**
 * Which specialist is running, as the server knows it.
 *
 * The agent loop enters `runAsAgent` before it streams a single token, and
 * every tool call that loop makes — however deep, across however many awaits —
 * reads the grant back from here. A model cannot change it: nothing a model
 * emits reaches this store, and a tool call's own arguments are never
 * consulted for identity. That is what turns an agent's tool list from a
 * suggestion in its prompt into a boundary.
 */
const agentScope = new AsyncLocalStorage<AgentGrant>();

export function runAsAgent<T>(grant: AgentGrant, work: () => Promise<T>): Promise<T> {
  return agentScope.run(grant, work);
}

export function currentAgent(): AgentGrant | null {
  return agentScope.getStore() ?? null;
}

/**
 * The turn a tool body is running in.
 *
 * Entered by the tool registry around a tool's `run`. Code deep inside a tool
 * that has to read a file of its own — an attachment the user supplied for a
 * form — asks the gateway on behalf of this turn, so the read is judged for
 * the same principal as the call that led to it without every function in
 * between having to carry a handle.
 */
export interface TurnScope {
  channel?: string;
  conversationId?: string;
  correlationId?: string;
  emit?: (type: any, payload: any) => void;
  /** The request's trusted context (trust/context.ts), so a nested read is judged for the same party. */
  security?: import('../trust/context.js').RequestContext;
  /**
   * Who server code established the work is for, where there is no request
   * context: a queued action from a paired phone. Steps the action takes are
   * judged for that phone — re-read at each one — and never for "this
   * computer" because they happen to run on it.
   */
  principal?: Principal;
}
const turnScope = new AsyncLocalStorage<TurnScope>();
export const runInTurn = <T>(turn: TurnScope, work: () => Promise<T>): Promise<T> => turnScope.run(turn, work);
export const currentTurn = (): TurnScope => turnScope.getStore() ?? {};

let testDirCleanup = false;

/**
 * Where the gateway keeps its policy and its audit log.
 *
 * On this machine only, beside the scheduled-jobs file. A test run gets a
 * throwaway directory so exercising the gateway never writes into the real
 * history of what the agent did.
 */
export function securityDir(): string {
  if (process.env.SAKHI_SECURITY_DIR) return path.resolve(process.env.SAKHI_SECURITY_DIR);
  if (process.env.NODE_TEST_CONTEXT) {
    const dir = path.join(os.tmpdir(), `sakhi-security-test-${process.pid}`);
    if (!testDirCleanup) {
      testDirCleanup = true;
      process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
    }
    return dir;
  }
  const base = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Sakhi')
    : path.join(os.homedir(), '.sakhi');
  return path.join(base, 'security');
}
