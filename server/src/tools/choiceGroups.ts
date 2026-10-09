import type { FormAction, FormControl, FormSnapshot } from './screenTask.js';

const CHOICES = new Set(['checkbox', 'radio', 'radiobutton', 'switch']);

/** Membership comes from the native tree, never a guessed label match. */
export function choiceOptions(group: FormControl, snapshot: FormSnapshot): FormControl[] {
  if (group.type !== 'list' && !group.choiceGroup) return [];
  const all = snapshot.allControls || snapshot.controls;
  return all.filter(c => CHOICES.has(c.type) && (group.optionIds?.includes(c.id) || c.parentId === group.id));
}

/** The caller executes one child action, then reobserves before the next. */
export function expandChoiceSelection(raw: unknown, snapshot: FormSnapshot, checks = false): FormAction[] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const action = raw as FormAction;
  if (action.action !== 'select') return undefined;
  const group = snapshot.controls.find(c => c.id === action.id);
  if (!group) return undefined;
  const options = choiceOptions(group, snapshot);
  if (!options.length) {
    if (group.choiceGroup) throw new Error('Invalid form action: this question group has no readable answer controls; request need_vision.');
    return undefined;
  }
  const wanted = Array.isArray(action.value) ? action.value : [action.value];
  if (!wanted.every(value => typeof value === 'string')) throw new Error('Invalid form action: choose exact observed option labels.');
  const ids = new Set<string>();
  for (const label of wanted) {
    const matches = options.filter(c => c.label === label);
    if (matches.length !== 1 || matches[0].disabled || matches[0].readOnly || matches[0].password)
      throw new Error(`Invalid form action: the ${String(label)} option is unavailable or ambiguous within ${group.label}.`);
    ids.add(matches[0].id);
  }
  const radio = options.some(c => ['radio', 'radiobutton'].includes(c.type));
  if (radio && (ids.size !== 1 || options.some(c => !['radio', 'radiobutton'].includes(c.type))))
    throw new Error('Invalid form action: a radio question needs one exact answer.');
  const desired = options.filter(c => !c.disabled && !c.readOnly && !c.password).map(c => {
    if (typeof c.checked !== 'boolean') throw new Error('Invalid form action: option state is unreadable; request need_vision.');
    return { action: 'check' as const, id: c.id, checked: ids.has(c.id), confidence: action.confidence, reason: action.reason };
  });
  if (!desired.length) throw new Error('Invalid form action: the question has no available answer controls.');
  // Setting one radio clears its siblings; never try to click a radio off.
  if (checks) return desired;
  if (!ids.size) return desired;
  const changes = desired.filter(a => (!radio || a.checked) && options.find(c => c.id === a.id)!.checked !== a.checked);
  return changes.length ? changes : [desired.find(a => a.checked) || desired[0]];
}
