export interface MonitorAssessment {
  observationId: string; timestamp: number; source: 'UIA' | 'VISION';
  application: string; windowTitle: string; buttons: string[];
  risk: 'low' | 'medium' | 'high' | 'prohibited';
  decision: 'UNCERTAIN'; reason: string; confidence: number;
  contextSufficient: false; fingerprint: string;
}
export interface MonitorStatus {
  enabled: boolean; state: 'idle' | 'monitoring' | 'analyzing' | 'error';
  intervalMs: number; observations: number; duplicates: number; analyses: number;
  lastCaptureMs?: number; lastAnalysisMs?: number; lastObservedAt?: number;
  assessment?: MonitorAssessment; error?: string;
}
export interface MonitorDependencies {
  observe(signal: AbortSignal): Promise<{ fingerprint: string; assess(): Promise<MonitorAssessment> }>;
  record(operation: string, status: MonitorStatus): boolean;
}

/** One observation at a time. Stop invalidates even native calls that cannot abort. */
export class MonitorLoop {
  private status: MonitorStatus = { enabled: false, state: 'idle', intervalMs: 5000, observations: 0, duplicates: 0, analyses: 0 };
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight?: Promise<void>;
  private generation = 0;
  private fingerprint?: string;
  constructor(private deps: MonitorDependencies) {}
  private record(operation: string, status: MonitorStatus): boolean {
    try { return this.deps.record(operation, status); }
    catch { return false; }
  }
  snapshot(): MonitorStatus { return structuredClone(this.status); }
  start(): void {
    if (this.status.enabled) return;
    if (this.inFlight) throw new Error('The previous observation is stopping. Try again when it finishes.');
    const next: MonitorStatus = { ...this.status, enabled: true, state: 'monitoring', error: undefined, assessment: undefined };
    if (!this.record('monitor.start', next)) throw new Error('Monitoring cannot start because the audit log is unavailable.');
    this.status = next;
    this.fingerprint = undefined;
    this.controller = new AbortController();
    const generation = ++this.generation;
    const run = () => {
      if (!this.status.enabled || generation !== this.generation) return;
      const began = Date.now();
      this.inFlight = this.tick(this.controller!.signal, generation).finally(() => {
        this.inFlight = undefined;
        if (this.status.enabled && generation === this.generation) {
          this.timer = setTimeout(run, Math.max(0, this.status.intervalMs - (Date.now() - began)));
          this.timer.unref?.();
        }
      });
    };
    run();
  }
  stop(): void {
    if (!this.status.enabled) return;
    ++this.generation;
    clearTimeout(this.timer);
    this.controller?.abort();
    this.status = { ...this.status, enabled: false, state: 'idle', assessment: undefined, error: undefined };
    if (!this.record('monitor.stop', this.status)) this.status = { ...this.status, state: 'error', error: 'Monitoring stopped, but the audit log could not record the stop.' };
  }
  private async tick(signal: AbortSignal, generation: number): Promise<void> {
    const valid = () => !signal.aborted && generation === this.generation;
    try {
      const began = Date.now();
      // Timeout aborts downstream calls; do not race and leave a native capture running.
      const timeout = AbortSignal.timeout(20_000);
      const bounded = AbortSignal.any([signal, timeout]);
      const observed = await this.deps.observe(bounded);
      bounded.throwIfAborted();
      if (!valid()) return;
      this.status.lastCaptureMs = Date.now() - began;
      this.status.lastObservedAt = Date.now();
      this.status.observations++;
      if (observed.fingerprint === this.fingerprint) {
        /* Nothing new on screen: counted, and reported with the next change. */
        this.status.duplicates++;
        return;
      }
      this.status.state = 'analyzing';
      const analysisStart = Date.now();
      const assessment = await observed.assess();
      bounded.throwIfAborted();
      if (!valid()) return;
      this.fingerprint = observed.fingerprint;
      this.status = { ...this.status, state: 'monitoring', assessment, analyses: this.status.analyses + 1, lastAnalysisMs: Date.now() - analysisStart };
      if (!this.record('monitor.assessed', this.status)) throw new Error('Audit storage unavailable.');
    } catch {
      if (!valid()) return;
      this.status = { ...this.status, enabled: false, state: 'error', assessment: undefined,
        error: 'Screen observation could not be assessed. Monitoring stopped; restart after checking permissions, capture and Logs.' };
      this.controller?.abort();
      this.record('monitor.failed', this.status);
    }
  }
}
