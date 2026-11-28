/* OKLab helpers (Björn Ottosson) — docs/v3.md Part 4 */
const lin = c => ((c /= 255) <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
const gam = x => Math.round(Math.min(1, Math.max(0, x <= .0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - .055)) * 255);

function toOklab(r, g, b) {
  r = lin(r); g = lin(g); b = lin(b);
  const l = Math.cbrt(.4122214708*r + .5363325363*g + .0514459929*b),
        m = Math.cbrt(.2119034982*r + .6806995451*g + .1073969566*b),
        s = Math.cbrt(.0883024619*r + .2817188376*g + .6299787005*b);
  return [.2104542553*l + .7936177850*m - .0040720468*s,
          1.9779984951*l - 2.4285922050*m + .4505937099*s,
          .0259040371*l + .7827717662*m - .8086757660*s];
}

function fromOklch(L, C, h) {
  const a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180);
  const l = (L + .3963377774*a + .2158037573*b) ** 3,
        m = (L - .1055613458*a - .0638541728*b) ** 3,
        s = (L - .0894841775*a - 1.2914855480*b) ** 3;
  return [gam( 4.0767416621*l - 3.3077115913*m + .2309699292*s),
          gam(-1.2684380046*l + 2.6097574011*m - .3413193965*s),
          gam(-.0041960863*l - .7034186147*m + 1.7076147010*s)];
}

const css = ([r, g, b]) => `rgb(${r} ${g} ${b})`;
const relLum = ([r, g, b]) => .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b);
const contrastWhite = rgb => 1.05 / (relLum(rgb) + .05);

const fallback = () => ({
  "--g-low": "#5a2a8a",
  "--g-mid": "#1d1030",
  "--g-glow": "#5ac8fa",
  "--accent": "#8ab4ff"
});

export function paletteFromBitmap(bmp) {
  const N = 24, cv = new OffscreenCanvas(N, N), cx = cv.getContext("2d", { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0, N, N);
  const d = cx.getImageData(0, 0, N, N).data, bins = Array.from({ length: 12 }, () => ({ w: 0, L: 0, C: 0, h: 0, x: 0, y: 0 }));
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    const [L, a, b] = toOklab(d[i], d[i + 1], d[i + 2]), C = Math.hypot(a, b);
    if (C < .035 || L < .12 || L > .96) continue;
    const h = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360, k = Math.floor(h / 30) % 12, w = C * C;
    const o = bins[k]; o.w += w; o.L += L * w; o.C += C * w; o.x += Math.cos(h * Math.PI / 180) * w; o.y += Math.sin(h * Math.PI / 180) * w;
  }
  const ranked = bins.filter(b => b.w > 0).sort((a, b) => b.w - a.w);
  if (!ranked.length) return fallback();
  const hueOf = o => (Math.atan2(o.y, o.x) * 180 / Math.PI + 360) % 360;
  const p = ranked[0], h1 = hueOf(p), C1 = p.C / p.w;
  const s = ranked.find(o => { const dh = Math.abs(((hueOf(o) - h1 + 540) % 360) - 180); return dh > 40; });
  const h2 = s ? hueOf(s) : (h1 + 28) % 360;

  const C = Math.min(.2, Math.max(.12, C1 * 1.15));
  let low = fromOklch(.40, C, h1), mid = fromOklch(.25, C * .8, h1);
  for (let L = .40; contrastWhite(low) < 4.8 && L > .2; L -= .02) low = fromOklch(L, C, h1);
  return {
    "--g-low":  css(low),
    "--g-mid":  css(mid),
    "--g-glow": css(fromOklch(.56, .17, h2)),
    "--accent": css(fromOklch(.70, .19, h1)),
  };
}

self.onmessage = async (e) => {
  const { bmp } = e.data;
  if (bmp) {
    const tokens = paletteFromBitmap(bmp);
    self.postMessage({ tokens });
  }
};
