import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('../../../extensions/sakhi-youtube/page.js', import.meta.url), 'utf8');
function page(html: string) {
  const dom = new JSDOM(html, { url: 'https://example.test', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window as any;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, width: 200, height: 40 });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLElement.prototype.scrollTo = function ({ top }: { top: number }) { this.scrollTop = top; };
  w.getComputedStyle = (el: HTMLElement) => ({ display: el.style.display || 'block', visibility: 'visible', opacity: '1', overflowY: el.style.overflowY || 'visible' });
  w.document.execCommand = () => false;
  Object.defineProperty(w.HTMLElement.prototype, 'isContentEditable', { get() { return this.getAttribute('contenteditable') === 'true'; } });
  w.eval(source);
  return { document: w.document as Document, run: (op: string, args: object) => w.__sakhiPage.run(op, args), close: () => w.close() };
}

test('typing resolves associated labels, preserves multiline text, and emits form events', () => {
  const p = page('<label for="name">Full name</label><input id="name" value="Old name"><textarea aria-labelledby="message-label"></textarea><span id="message-label">Message</span>');
  try {
    let inputs = 0; p.document.querySelector('input')!.addEventListener('input', () => inputs++);
    assert.equal(p.run('type', { field: 'Full name', text: 'Surya' }).ok, true);
    assert.equal((p.document.querySelector('input') as HTMLInputElement).value, 'Surya');
    assert.equal(inputs, 1);
    assert.equal(p.run('type', { field: 'Message', text: 'Hello!\nSecond LINE.' }).ok, true);
    assert.equal((p.document.querySelector('textarea') as HTMLTextAreaElement).value, 'Hello!\nSecond LINE.');
  } finally { p.close(); }
});

test('a missing or ambiguous requested field never writes into another input', () => {
  const p = page('<input aria-label="Email" value="Keep"><input aria-label="Name"><input aria-label="Name">');
  try {
    (p.document.querySelector('input') as HTMLInputElement).focus();
    assert.equal(p.run('type', { field: 'Address', text: 'Wrong' }).ok, false);
    assert.equal(p.run('type', { field: 'Name', text: 'Wrong' }).error, 'ambiguous_field');
    assert.equal((p.document.querySelector('input') as HTMLInputElement).value, 'Keep');
  } finally { p.close(); }
});

test('form dropdowns match their visible options and reject unknown values', () => {
  const p = page('<label for="country">Country</label><select id="country"><option value="">Choose</option><option value="IN">India</option></select>');
  try {
    const select = p.document.querySelector('select') as HTMLSelectElement;
    assert.equal(p.run('type', { field: 'Country', text: 'India' }).ok, true);
    assert.equal(select.value, 'IN');
    assert.equal(p.run('type', { field: 'Country', text: 'Unknown' }).ok, false);
    assert.equal(select.value, 'IN');
  } finally { p.close(); }
});

test('native role=textbox inputs and contenteditable editors receive text correctly', () => {
  const p = page('<input role="textbox" aria-label="Subject"><div contenteditable="true" aria-label="Body">Existing</div>');
  try {
    assert.equal(p.run('type', { field: 'Subject', text: 'New subject' }).ok, true);
    assert.equal((p.document.querySelector('input') as HTMLInputElement).value, 'New subject');
    assert.equal(p.run('type', { field: 'Body', text: '\nMore', append: true }).ok, true);
    assert.equal(p.document.querySelector('div')!.textContent, 'Existing\nMore');
  } finally { p.close(); }
});

test('scrolling targets a focused nested panel and supports top and bottom', () => {
  const p = page('<main style="overflow-y:auto" aria-label="Article"><input aria-label="Message"></main>');
  try {
    const pane = p.document.querySelector('main')!;
    Object.defineProperties(pane, { scrollHeight: { value: 2000 }, clientHeight: { value: 400 }, clientWidth: { value: 600 } });
    (p.document.querySelector('input') as HTMLInputElement).focus();
    assert.equal(p.run('scroll', { direction: 'down', amount: 2 }).ok, true);
    assert.equal(pane.scrollTop, 640);
    p.run('scroll', { direction: 'top' }); assert.equal(pane.scrollTop, 0);
    p.run('scroll', { direction: 'bottom' }); assert.equal(pane.scrollTop, 2000);
    assert.equal(p.run('scroll', { direction: 'down', target: 'Missing' }).ok, false);
  } finally { p.close(); }
});
