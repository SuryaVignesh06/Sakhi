import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pixelChoices, pixelFields, unlabeledOutlines, type OcrLine } from '../computerUse/pixelControls.js';

function bitmap() {
  const width = 400, height = 240, pixels = new Uint8Array(width * height * 3).fill(255);
  const paint = (x: number, y: number) => { const at = (y * width + x) * 3; pixels[at] = pixels[at + 1] = pixels[at + 2] = 0; };
  const circle = (cx: number, cy: number, selected = false) => {
    for (let y = cy - 12; y <= cy + 12; y++) for (let x = cx - 12; x <= cx + 12; x++) {
      const d = Math.hypot(x - cx, y - cy); if (d >= 10.5 && d <= 12 || selected && d < 6) paint(x, y);
    }
  };
  const box = (x: number, y: number, w: number, h: number) => { for (let px = x; px < x + w; px++) { paint(px, y); paint(px, y + h - 1); } for (let py = y; py < y + h; py++) { paint(x, py); paint(x + w - 1, py); } };
  return { pixels, width, height, circle, box };
}
const line = (text: string, x: number, y: number, w = 30): OcrLine => ({ text, words: [{ text, x, y, w, h: 20 }] });

test('pixel choices use actual outlines and inner pixels for selected states', () => {
  const b = bitmap(); b.circle(62, 80); b.circle(62, 130, true); b.box(50, 175, 24, 24);
  const choices = pixelChoices(b.pixels, b.width, b.height, 3, [line('What is 2 + 2?', 30, 25, 170), line('3', 100, 70), line('4', 100, 120), line('Interests', 30, 145, 130), line('Music', 100, 177)]);
  assert.deepEqual(choices.map(c => [c.label, c.type, c.checked]), [['3', 'radiobutton', false], ['4', 'radiobutton', true], ['Music', 'checkbox', false]]);
  assert.equal(choices[1].context, 'What is 2 + 2?'); assert.equal(choices[2].context, 'Interests');
});

test('outlined fields pair with labels and left-aligned readback; buttons are excluded', () => {
  const b = bitmap(); b.box(25, 65, 280, 35);
  const lines = [line('Full name', 30, 30, 100), line('Surya', 33, 72, 60)];
  const fields = pixelFields(b.pixels, b.width, b.height, 3, lines);
  assert.equal(fields.length, 1); assert.equal(fields[0].label, 'Full name'); assert.equal(fields[0].value, 'Surya');
  assert.equal(pixelFields(b.pixels, b.width, b.height, 3, [lines[0], line('Submit', 130, 72, 60)]).length, 0);
});

test('known text glyphs and clipped outlines cannot become application pixel targets', () => {
  const b = bitmap(); b.circle(62, 80);
  assert.equal(unlabeledOutlines(b.pixels, b.width, b.height, 3, [line('Observed text', 45, 65, 70)]).length, 0);
  assert.equal(unlabeledOutlines(b.pixels, b.width, b.height, 3, []).length, 1);
  assert.equal(pixelChoices(b.pixels, b.width, b.height, 3, [line('3', 70, 70)]).length, 0, 'A label overlapping the outline does not provide a complete target');
});

test('OCR border overhang reads back input without treating its value as a label for a narrow button', () => {
  const b = bitmap(); b.box(25, 65, 280, 35); b.box(25, 130, 128, 45);
  const fields = pixelFields(b.pixels, b.width, b.height, 3, [line('Full name', 30, 30, 100),
    line('Surya', 23, 72, 60), line('Preview', 38, 140, 98)]);
  assert.equal(fields.length, 1); assert.equal(fields[0].value, 'Surya');
});

test('OCR zero-shaped radio glyphs are excluded while literal zero answers survive', () => {
  const b = bitmap(); b.circle(62, 80); b.circle(62, 130);
  const words = (value: string, y: number): OcrLine => ({ text: `0 ${value} minutes`, words: [
    { text: '0', x: 50, y: y - 12, w: 24, h: 24 },
    { text: value, x: 100, y: y - 7, w: 8, h: 14 },
    { text: 'minutes', x: 118, y: y - 7, w: 60, h: 14 },
  ] });
  const choices = pixelChoices(b.pixels, b.width, b.height, 3, [line('How many minutes?', 30, 25, 170), words('5', 80), words('0', 130)]);
  assert.deepEqual(choices.map(c => c.label), ['5 minutes', '0 minutes']);
  assert.ok(choices.every(c => c.context === 'How many minutes?'));
});

test('wrapped question text remains attached to all its aligned answer choices', () => {
  const b = bitmap(); b.circle(62, 110); b.circle(62, 170);
  const choices = pixelChoices(b.pixels, b.width, b.height, 3, [
    line('If five machines make five products,', 30, 20, 330),
    line('how long will a hundred take?', 30, 50, 300),
    line('5 minutes', 100, 100, 100), line('500 minutes', 100, 160, 110),
  ]);
  assert.equal(choices.length, 2);
  assert.ok(choices.every(c => c.context === 'If five machines make five products, how long will a hundred take?'));
});
