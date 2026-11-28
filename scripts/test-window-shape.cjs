const assert = require('node:assert/strict');
const { roundedWindowRects } = require('../electron/windowShape.cjs');
for (const [width, height] of [[960,640], [1440,900], [36,24]]) {
  const rects = roundedWindowRects(width, height);
  const inside = (x,y) => rects.some(r => x>=r.x && y>=r.y && x<r.x+r.width && y<r.y+r.height);
  assert.ok(!inside(0,0) && !inside(width-1,height-1), 'corners excluded');
  assert.ok(inside(width/2,0) && inside(0,height/2), 'edge centers retained');
  assert.ok(rects.every(r=>r.x>=0 && r.y>=0 && r.width>=0 && r.height>=0 && r.x+r.width<=width && r.y+r.height<=height));
}
console.log('PASS: Rounded window regions exclude corners and preserve edge hit areas.');
