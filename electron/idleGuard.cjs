/**
 * When is the person away?
 *
 * Windows reports how long ago the last keyboard or mouse input arrived. That
 * clock is also reset by input Sakhi itself sends — a screen task clicking, the
 * autopilot pressing a button — and that must not keep the desktop unlocked
 * forever. So Sakhi's own acting periods are reported here, and input that
 * lands inside one (plus a short tail) is not counted as the person.
 *
 * Background polling, model replies, timers and backend messages are not
 * input at all, so they never touch the clock. Pure and clock-injectable, so
 * it is tested without waiting minutes (server/src/__tests__/idle-guard.test.ts).
 */

function createIdleTracker({ timeoutMs = 0, now = () => Date.now() } = {}) {
  let limit = timeoutMs;
  let lastHuman = now();
  let lastSeenInput = null;
  /** Periods when Sakhi was sending input: [from, to]. `to` null while ongoing. */
  const agent = [];
  const TAIL_MS = 1500;

  const byAgent = (t) => agent.some(([from, to]) => t >= from - 250 && t <= (to ?? Infinity) + TAIL_MS);

  return {
    setTimeoutMs(ms) { limit = Math.max(0, Number(ms) || 0); },
    /** Sakhi started or stopped sending input of its own. */
    agentActing(on) {
      const t = now();
      const open = agent.find(([, to]) => to === null);
      if (on && !open) agent.push([t, null]);
      if (!on && open) open[1] = t;
      while (agent.length > 20) agent.shift();
    },
    /**
     * One look at the OS idle clock. Returns how long the person has been away
     * and whether the timeout has passed.
     */
    observe(osIdleSeconds) {
      const t = now();
      const lastInput = t - Math.max(0, Number(osIdleSeconds) || 0) * 1000;
      if (lastSeenInput === null || lastInput > lastSeenInput + 500) {
        if (!byAgent(lastInput)) lastHuman = Math.max(lastHuman, lastInput);
        lastSeenInput = lastInput;
      }
      const idleMs = t - lastHuman;
      return { idleMs, expired: limit > 0 && idleMs >= limit };
    },
    /** After a lock or an unlock: count from now. */
    reset() { lastHuman = now(); },
  };
}

/** Whether the full-screen guard must be up: Sakhi is locked and idle protection is on. */
function shouldGuard({ enabled, locked, pinConfigured }) {
  return Boolean(enabled && locked && pinConfigured);
}

module.exports = { createIdleTracker, shouldGuard };
