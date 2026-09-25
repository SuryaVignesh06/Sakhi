/**
 * Power management, as a provider interface.
 *
 * Three things are deliberately separate here:
 *
 *   - the OPERATION the user asked for (sleep, shut down),
 *   - the PROVIDER that can carry it out (the running OS, Wake-on-LAN,
 *     out-of-band management hardware),
 *   - the STATE the machine is in, which decides which providers are reachable
 *     at all.
 *
 * They are separate because they fail independently. A powered-off computer
 * cannot be asked to sleep by its own operating system, because its operating
 * system is not running; that is not an error to report, it is a capability
 * that was never there. Capability detection therefore returns a reason, and
 * the phone renders the reason instead of a button.
 */

/**
 * Every power state a machine can be in, from the point of view of something
 * trying to reach it.
 *
 * Most of these are not observable by the desktop agent itself — a process
 * cannot report that its own computer is off. They exist because the *phone*
 * needs to name what it is looking at, and "offline" alone conflates "asleep",
 * "shut down" and "on a different wifi", which call for different advice.
 */
export type PowerState =
  | 'online'
  | 'locked'
  | 'sleeping'
  | 'hibernating'
  | 'shutting_down'
  | 'restarting'
  | 'powered_off'
  | 'waking'
  | 'booting'
  | 'offline'
  | 'unknown';

export type PowerOperation =
  | 'lock'
  | 'sleep'
  | 'hibernate'
  | 'restart'
  | 'shutdown'
  | 'wake'
  | 'cancel';

/**
 * What a machine is expected to be in after an operation succeeds.
 *
 * Used for the one honest claim the desktop can make about its own shutdown:
 * it can say what it is about to do, and it can say when it said it. It cannot
 * report having arrived, because reporting requires being awake.
 */
export const EXPECTED_STATE: Record<PowerOperation, PowerState> = {
  lock: 'locked',
  sleep: 'sleeping',
  hibernate: 'hibernating',
  restart: 'restarting',
  shutdown: 'powered_off',
  wake: 'waking',
  cancel: 'online',
};

export interface PowerCapability {
  operation: PowerOperation;
  supported: boolean;
  /** Why not, in a sentence a person reads. Present only when unsupported. */
  reason?: string;
}

export interface PowerRequest {
  operation: PowerOperation;
  /**
   * Grace period before the machine acts, in seconds.
   *
   * Not cosmetic: it is what lets the HTTP response reach the phone, and on
   * Windows it is what makes `cancel` meaningful — a shutdown with no delay
   * cannot be called back.
   */
  delaySeconds?: number;
  /** Close applications without waiting for them to agree. */
  force?: boolean;
}

export interface PowerProvider {
  /** Stable id, shown in diagnostics and the audit log. */
  readonly id: string;
  readonly label: string;
  /** Everything this provider could ever do, with reasons for what it cannot. */
  capabilities(): Promise<PowerCapability[]>;
  perform(request: PowerRequest): Promise<void>;
}

export class PowerUnsupported extends Error {
  constructor(readonly operation: PowerOperation, reason: string) {
    super(reason);
    this.name = 'PowerUnsupported';
  }
}

export class PowerFailed extends Error {
  constructor(readonly operation: PowerOperation, message: string) {
    super(message);
    this.name = 'PowerFailed';
  }
}
