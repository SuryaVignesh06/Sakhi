/** Windows accessibility strings can contain raw control characters. Repair
 * only those characters inside JSON strings; never guess missing structure. */
export function parseFormJson(raw: string): any {
  const text = raw.replace(/^\uFEFF/, '').trim();
  try { return JSON.parse(text); } catch {}
  let quoted = false, escaped = false, repaired = '', changed = false;
  for (const char of text) {
    if (quoted && char.charCodeAt(0) < 32) {
      repaired += `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
      changed = true;
      // A literal control character following a backslash cannot be safely
      // repaired: it could change the meaning of an escape sequence.
      if (escaped) throw new Error('The form reader returned an invalid escape sequence. Try reading the form again.');
      continue;
    }
    repaired += char;
    if (escaped) { escaped = false; continue; }
    if (quoted && char === '\\') escaped = true;
    else if (char === '"') quoted = !quoted;
  }
  if (changed) { try { return JSON.parse(repaired); } catch {} }
  throw new Error('The form reader returned incomplete or invalid screen data. Try reading the form again.');
}

export function parseNativeFormResult(stdout: string): any {
  const lines = stdout.trim().split(/\r?\n/);
  const framed = [...lines].reverse().find(line => line.startsWith('SAKHI_FORM_RESULT:'));
  if (framed) return parseFormJson(Buffer.from(framed.slice('SAKHI_FORM_RESULT:'.length), 'base64').toString('utf8'));
  return parseFormJson(stdout.trim());
}

/** Extract JSON safely from models that wrap output in markdown code blocks,
 * conversational text, or explanations before/after the payload. */
export function extractJsonFromModelText(text: string): any {
  if (!text || typeof text !== 'string') {
    throw new Error('The selected model returned an empty response.');
  }
  const clean = text.replace(/^\uFEFF/, '').trim();

  // 1. Direct parse attempt
  try {
    return parseFormJson(clean);
  } catch {}

  // 2. Extract from markdown code fence (```json ... ``` or ``` ... ```)
  const codeBlockMatch = clean.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch) {
    try {
      return parseFormJson(codeBlockMatch[1].trim());
    } catch {}
  }

  // 3. Find outermost JSON object { ... }
  const firstBrace = clean.indexOf('{');
  const lastBrace = clean.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = clean.slice(firstBrace, lastBrace + 1);
    try {
      return parseFormJson(candidate);
    } catch {
      try {
        const withoutTrailingCommas = candidate.replace(/,\s*([}\]])/g, '$1');
        return parseFormJson(withoutTrailingCommas);
      } catch {}
    }
  }

  // 4. Find outermost JSON array [ ... ]
  const firstBracket = clean.indexOf('[');
  const lastBracket = clean.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    const candidate = clean.slice(firstBracket, lastBracket + 1);
    try {
      return parseFormJson(candidate);
    } catch {
      try {
        const withoutTrailingCommas = candidate.replace(/,\s*([}\]])/g, '$1');
        return parseFormJson(withoutTrailingCommas);
      } catch {}
    }
  }

  return parseFormJson(clean);
}

export interface NormalizedFormAction {
  action: 'fill' | 'select' | 'check' | 'click' | 'scroll' | 'upload';
  id: string;
  value?: string | string[];
  checked?: boolean;
  direction?: 'up' | 'down' | 'top' | 'reveal';
  amount?: number;
  fileIds?: string[];
  confidence?: number;
  reason?: string;
  [key: string]: unknown;
}

export interface NormalizedFormPlan {
  status: 'continue' | 'done' | 'need_input' | 'need_vision';
  actions: NormalizedFormAction[];
  checks?: unknown[];
  message?: string;
  missingFields?: string[];
}

/** Robustly normalizes model plans to match the FormPlan schema without throwing
 * on minor structural variations (e.g. single action, array of actions, completed synonym,
 * need_input without empty actions array, number values, etc.). */
export function normalizeFormPlan(raw: any, originalIds?: Map<string, string>): NormalizedFormPlan {
  if (!raw || typeof raw !== 'object') {
    throw new Error('The selected model did not return a usable form plan. Nothing from that plan was executed.');
  }

  let result = raw;
  if (result.plan && typeof result.plan === 'object') result = result.plan;
  else if (result.form_plan && typeof result.form_plan === 'object') result = result.form_plan;
  else if (result.response && typeof result.response === 'object') result = result.response;
  else if (result.result && typeof result.result === 'object') result = result.result;
  else if (result.data && typeof result.data === 'object') result = result.data;

  if (Array.isArray(result)) {
    result = { status: 'continue', actions: result };
  } else if (result && typeof result === 'object' && (result.action || result.type) && !result.actions && !result.status) {
    result = { status: 'continue', actions: [result] };
  } else if (result.action && (!Array.isArray(result.actions) || !result.actions.length)) {
    result.actions = Array.isArray(result.action) ? result.action : [result.action];
  }

  if (!Array.isArray(result.actions)) {
    result.actions = [];
  }

  let status = String(result.status || '').toLowerCase().trim();
  if (['completed', 'complete', 'finished', 'finish', 'success', 'ready'].includes(status)) {
    status = 'done';
  } else if (['in_progress', 'inprogress', 'progress', 'ongoing', 'next', 'action', 'step', 'executing', 'answering'].includes(status)) {
    status = 'continue';
  } else if (['ask_user', 'user_input', 'input_needed', 'needinput', 'question', 'ask'].includes(status)) {
    status = 'need_input';
  } else if (['vision', 'needvision', 'need_image'].includes(status)) {
    status = 'need_vision';
  }

  if (!['continue', 'done', 'need_input', 'need_vision'].includes(status)) {
    if (result.actions.length > 0) status = 'continue';
    else if (Array.isArray(result.checks) && result.checks.length > 0) status = 'done';
    else if (typeof result.message === 'string' && result.message.trim()) status = 'need_input';
    else status = 'continue';
  }

  if (status === 'done' && result.actions.length > 0) {
    status = 'continue';
  }

  if (result.actions.length > 12) {
    result.actions = result.actions.slice(0, 12);
  }

  const normalizeItem = (item: any): any => {
    if (!item || typeof item !== 'object') return item;
    const a = { ...item };
    if (a.target && typeof a.target === 'object' && a.target.id && !a.id) {
      a.id = a.target.id;
    }
    if (typeof a.id === 'string') {
      a.id = a.id.replace(/^[#'"]+|[#'"]+$/g, '');
      if (originalIds && originalIds.has(a.id)) {
        a.id = originalIds.get(a.id);
      }
    }
    if (!a.action && a.type) a.action = String(a.type).toLowerCase();
    a.action = String(a.action || '').toLowerCase().trim();
    if (['type', 'write', 'input', 'enter', 'set'].includes(a.action)) a.action = 'fill';
    else if (['choose', 'pick'].includes(a.action)) a.action = 'select';
    else if (['tick'].includes(a.action)) a.action = 'check';

    if (typeof a.confidence !== 'number' || !Number.isFinite(a.confidence)) {
      if (typeof a.confidence === 'string') {
        const num = parseFloat(a.confidence);
        a.confidence = Number.isFinite(num) ? num : 0.95;
      } else {
        a.confidence = 0.95;
      }
    }
    if (typeof a.reason !== 'string' || !a.reason.trim()) {
      a.reason = 'Model chosen action';
    }
    if (a.action === 'fill') {
      if (typeof a.value === 'number' || typeof a.value === 'boolean') {
        a.value = String(a.value);
      }
    }
    if (a.action === 'check') {
      if (typeof a.checked !== 'boolean') {
        if (a.checked === 'true' || a.value === 'true' || a.value === true) a.checked = true;
        else if (a.checked === 'false' || a.value === 'false' || a.value === false) a.checked = false;
        else if (a.checked === undefined) a.checked = true;
      }
    }
    return a;
  };

  result.actions = result.actions.map(normalizeItem);
  if (Array.isArray(result.checks)) {
    result.checks = result.checks.map(normalizeItem);
  }

  return {
    status: status as NormalizedFormPlan['status'],
    actions: result.actions,
    checks: result.checks || [],
    message: typeof result.message === 'string' ? result.message : undefined,
    missingFields: Array.isArray(result.missingFields) ? result.missingFields : undefined,
  };
}
