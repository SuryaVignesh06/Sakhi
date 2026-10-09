/**
 * How a scheduled run went, read from what the agent wrote. It is asked to
 * close on a `Status: done — …` / `Status: not done — …` line (see
 * UNATTENDED_BRIEF in runner.ts); without one the words are judged, leaning
 * towards "failed" rather than claiming a success nobody saw.
 */
export function verdict(text: string): { status: 'done' | 'failed'; report: string } {
  const t = text.trim();
  const m = t.match(/(?:^|\n)\s*\**status\**\s*:\s*\**\s*(done|not done)\b\**\s*[—–:\-]*\s*(.*)$/i);
  if (m) {
    const report = (m[2].trim() || t.slice(0, m.index).trim()).replace(/\*+/g, '').trim();
    return { status: m[1].toLowerCase() === 'done' ? 'done' : 'failed', report };
  }
  /* No status line: judge the words, and say less rather than claim success. */
  const failed = /\b(?:couldn'?t|could not|can'?t|cannot|unable to|failed to|wasn'?t able|was not able|did not|didn'?t)\b/i.test(t);
  const last = t.split(/\n+/).filter(Boolean).pop() ?? '';
  return { status: failed || !t ? 'failed' : 'done', report: last.slice(0, 300) };
}
