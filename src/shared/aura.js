// aura.js — Drives the dynamic aura color engine for island and app (SPEC B4)

export function setAuraColors({ low = '#5a2a8a', mid = '#1d1030', glow = '#5ac8fa', accent = '#8ab4ff' } = {}, root = document.documentElement) {
  root.style.setProperty('--g-low', low);
  root.style.setProperty('--g-mid', mid);
  root.style.setProperty('--g-glow', glow);
  root.style.setProperty('--accent', accent);
}

export function updateIslandAura(page, shell = document.querySelector('.shell')) {
  if (!shell) return;
  let opacity = 0;
  if (page === 'music') opacity = 1;
  else if (page === 'sakhi') opacity = 0.35;
  else if (page === 'focus') opacity = 0.2;
  else opacity = 0;

  shell.style.setProperty('--aura', String(opacity));
}
