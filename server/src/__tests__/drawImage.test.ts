import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPixelArt, extractSvg, pixelArtToSvg, sanitizeSvg } from '../tools/drawImage.js';

test('the SVG is found in a fenced block after the plan', () => {
  const answer = 'PLAN\n- sun top right, #ffcc00\n\n```svg\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>\n```';
  assert.equal(extractSvg(answer), '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
  assert.equal(extractSvg('no drawing here'), null);
});

test('a drawing cannot run code or load anything', () => {
  const dirty =
    '<svg onload="alert(1)"><script>alert(2)</script><image href="http://x/y.png"/>' +
    '<a href="https://evil"><rect onclick="x()" fill="url(#g)"/></a><foreignObject><div/></foreignObject></svg>';
  const clean = sanitizeSvg(dirty, 100, 80);
  assert.doesNotMatch(clean.replace(/xmlns="[^"]*"/, ""), /script|onload|onclick|foreignObject|<image|https?:/i);
  assert.match(clean, /fill="url\(#g\)"/);
  assert.match(clean, /width="100" height="80"/);
  assert.match(clean, /viewBox="0 0 100 80"/);
});

test('pixel art: palette + rows become crisp rects', () => {
  const answer = 'PLAN: a red dot\n```json\n{"palette": {".": "#000000", "r": "#ff0000", "bad": "#123456", "x": "nope"}, "rows": ["..", ".r"]}\n```';
  const art = extractPixelArt(answer)!;
  assert.deepEqual(art.palette, { '.': '#000000', r: '#ff0000' });
  const svg = pixelArtToSvg({ palette: art.palette, rows: ['r'.repeat(8), ...Array(7).fill('.'.repeat(8))] }, 80);
  assert.match(svg, /shape-rendering="crispEdges"/);
  /* One merged run for the red top row, plus the background. */
  assert.equal((svg.match(/<rect/g) ?? []).length, 2);
});
