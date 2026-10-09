import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerCatalog, compileAnswers, modelQuestions, resolveFormTarget, singleAnswerPlan } from '../computerUse/answerLayer.js';
import { screenBindings, groundTarget } from '../computerUse/targetLayer.js';
import type { FormSnapshot } from '../tools/screenTask.js';

function fixture(): FormSnapshot {
  return { controls: [
    { id: 'opaque-name-uuid', type: 'text', label: 'Name', value: '' },
    { id: 'math3', type: 'radio', label: '3', context: '2 + 2?', checked: false },
    { id: 'math4', type: 'radio', label: '4', context: '2 + 2?', checked: false },
    { id: 'other4', type: 'radio', label: '4', context: '3 + 3?', checked: false },
    { id: 'country', type: 'select-one', label: 'Country', options: [{ label: 'India', value: 'IN' }, { label: 'France', value: 'FR' }] },
    { id: 'cpp', type: 'checkbox', label: 'C++', context: 'Languages', checked: false },
    { id: 'python', type: 'checkbox', label: 'Python', context: 'Languages', checked: true },
    { id: 'java', type: 'checkbox', label: 'Java', context: 'Languages', checked: true },
  ] };
}

test('answer questions conceal native IDs and bind choices inside their question', () => {
  const catalog = answerCatalog(fixture());
  assert.doesNotMatch(JSON.stringify(modelQuestions(catalog)), /opaque-name-uuid|math4|other4/);
  const plan = compileAnswers({ answers: [{ questionId: 'q2', answer: 4 }] }, catalog)!;
  assert.deepEqual(plan.actions.map((a: any) => [a.id, a.checked]), [['math4', true]]);
  assert.equal(plan.status, 'continue');
});

test('answer shapes support text, semantic question labels, native dropdown values and multiple choices', () => {
  const catalog = answerCatalog(fixture());
  assert.equal((compileAnswers({ answers: { Name: 'Surya' } }, catalog)!.actions[0] as any).value, 'Surya');
  assert.equal((compileAnswers({ question: 'Country', value: 'IN' }, catalog)!.actions[0] as any).value, 'India');
  const plan = compileAnswers({ answers: [{ question: 'Languages', selectedOptions: ['C++', 'Python'] }] }, catalog)!;
  assert.deepEqual(plan.actions.map((a: any) => [a.id, a.checked]), [['cpp', true], ['python', true], ['java', false]]);
});

test('unavailable, disabled, duplicate options and ambiguous question labels cannot produce input', () => {
  const snapshot = fixture(), catalog = answerCatalog(snapshot);
  assert.throws(() => compileAnswers({ answers: { q2: '6' } }, catalog), /unavailable/);
  assert.throws(() => compileAnswers({ answers: { q2: ['3', '4'] } }, catalog), /one option/);
  snapshot.controls[2].disabled = true;
  assert.throws(() => compileAnswers({ answers: { q2: '4' } }, answerCatalog(snapshot)), /unavailable/);
  snapshot.controls.push({ id: 'duplicateName', type: 'text', label: 'Name' });
  assert.throws(() => compileAnswers({ answers: { Name: 'Surya' } }, answerCatalog(snapshot)), /ambiguous/);
  snapshot.controls.push({ id: 'duplicate4', type: 'radio', label: '4', context: '2 + 2?' });
  assert.throws(() => compileAnswers({ answers: { q2: '4' } }, answerCatalog(snapshot)), /ambiguous/);
});

test('unknown and uncertain answers request information or reobservation without actions', () => {
  const catalog = answerCatalog(fixture());
  assert.equal(compileAnswers({ answers: { q1: null } }, catalog)!.status, 'need_input');
  assert.throws(() => compileAnswers({ answers: [{ questionId: 'q2', answer: '4', confidence: 0.3 }] }, catalog), /Low confidence/);
  assert.equal(compileAnswers({ actions: [], answerQuestion: 'Name' }, catalog), undefined);
});

test('legacy invalid IDs resolve through unique questions, never common option labels', () => {
  const snapshot = fixture();
  const action = { action: 'check' as const, id: 'made-up', questionId: 'q2', value: '4' };
  assert.equal(resolveFormTarget(action, snapshot)?.id, 'math4');
  assert.equal(action.id, 'math4');
  assert.equal(resolveFormTarget({ action: 'check', id: '4', checked: true }, snapshot), undefined);
  assert.equal(resolveFormTarget({ action: 'fill', id: 'Name', value: 'Surya' }, snapshot)?.id, 'opaque-name-uuid');
});

test('desktop target layer grounds short IDs and unique labels across model providers', () => {
  const snapshot = fixture(), binding = screenBindings(snapshot);
  assert.equal(groundTarget({ type: 'TYPE', target: { id: 'c1' } }, snapshot, binding.ids).target.id, 'opaque-name-uuid');
  assert.equal(groundTarget({ type: 'TYPE', target: { id: 'invented', label: 'Name' } }, snapshot, binding.ids).target.id, 'opaque-name-uuid');
  assert.equal(groundTarget({ type: 'CHECK', target: { id: 'c2', label: '4', context: '2 + 2?' } }, snapshot, binding.ids).target.id, 'math4');
  assert.equal(groundTarget({ type: 'CHECK', target: { label: '4', context: '2 + 2?' } }, snapshot, binding.ids).target.id, 'math4');
  assert.throws(() => groundTarget({ type: 'CHECK', target: { label: '4' } }, snapshot, binding.ids), /ambiguous/);
  assert.throws(() => groundTarget({ type: 'TYPE', target: { label: '4' } }, snapshot, binding.ids), /unavailable/);
});

test('reasoning-only replies bind scalar and plain answers to the question asked by the application', () => {
  const catalog = answerCatalog(fixture()), math = catalog[1];
  for (const reply of ['4', 'The answer is 4.', '{"answer":"4"}', '```json\n{"value":4}\n```']) {
    const action = singleAnswerPlan(reply, math).actions[0] as any;
    assert.equal(action.id, 'math4'); assert.equal(action.checked, true);
  }
  assert.deepEqual(singleAnswerPlan('C++ and Python', catalog[4]).actions.map((a: any) => [a.id, a.checked]), [['cpp', true], ['python', true], ['java', false]]);
  assert.equal((singleAnswerPlan('Surya', catalog[0]).actions[0] as any).value, 'Surya');
  assert.throws(() => singleAnswerPlan('3 or 4', math), /unavailable|ambiguous/);
  assert.throws(() => singleAnswerPlan('{"status":"continue","actions":[]}', math), /did not answer/);
});

test('batch reasoning supports question maps and answer arrays without a tool plan', () => {
  const catalog = answerCatalog(fixture());
  assert.deepEqual(compileAnswers({ q1: 'Surya', q2: 4 }, catalog)!.actions.map((a: any) => a.id), ['opaque-name-uuid', 'math4']);
  assert.deepEqual(compileAnswers([{ questionId: 'q2', answer: 4 }], catalog)!.actions.map((a: any) => a.id), ['math4']);
});
