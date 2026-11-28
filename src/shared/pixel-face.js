// src/shared/pixel-face.js — Expressive Pixel Avatar with Pointer Tracking
export function renderPixelFace(size = 28, mood = 'idle', id = 'pf-widget') {
  return `
    <span class="pixel-face is-${mood}" id="${id}" style="width:${size}px;height:${size}px;" aria-hidden="true">
      <svg viewBox="0 0 100 84" class="pixel-face-svg">
        <defs>
          <clipPath id="${id}-clip">
            <path d="M20 4 90 24V34H100V80H0V34H10V24H20Z" />
          </clipPath>
          <clipPath id="${id}-shade">
            <path d="M30 34H70V44H80V70H70V86H30V70H20V44H30Z" />
          </clipPath>
        </defs>

        <!-- Outer shell — completely static in all modes and moods -->
        <path class="pixel-shell" d="M20 4 90 24V34H100V80H0V34H10V24H20Z" />

        <!-- Inner animated content clipped within the shell -->
        <g clip-path="url(#${id}-clip)">
          <g class="pixel-shade-wrap">
            <path class="pixel-shade" d="M30 34H70V44H80V70H70V86H30V70H20V44H30Z" />

            <!-- Thinking question mark above the visor -->
            <g class="pixel-qmark">
              <rect class="pixel-qdot pixel-qdot-1" x="50" y="27" width="3" height="3" rx="0.5" />
              <rect class="pixel-qdot pixel-qdot-2" x="55" y="27" width="3" height="3" rx="0.5" />
              <rect class="pixel-q-body" x="61" y="10" width="10" height="3" rx="0.5" />
              <rect class="pixel-q-body" x="68" y="13" width="3" height="5" rx="0.5" />
              <rect class="pixel-q-body" x="63" y="18" width="8" height="3" rx="0.5" />
              <rect class="pixel-q-body" x="63" y="21" width="3" height="4" rx="0.5" />
              <rect class="pixel-q-body" x="63" y="27" width="3.5" height="3.5" rx="0.5" />
            </g>

            <!-- Expressive pixel eyes — ONLY THE EYES follow the mouse cursor! -->
            <g class="pixel-face-gaze">
              <g class="pixel-eyes">
                <rect class="pixel-eye pixel-eye-left" x="32" y="50" width="13" height="13" rx="1.5" />
                <rect class="pixel-eye pixel-eye-right" x="55" y="50" width="13" height="13" rx="1.5" />
              </g>
            </g>
          </g>
        </g>
      </svg>
    </span>
  `;
}

// Global pointer tracker for all PixelFace instances
export function initPixelGaze() {
  let frame = 0;
  let targetX = 0, targetY = 0;
  let isTracking = false;
  let cachedCX = -1, cachedCY = -1;
  let lastCacheTime = 0;

  const onPointerMove = (e) => {
    const now = performance.now();
    if (cachedCX < 0 || now - lastCacheTime > 500) {
      const nodes = document.querySelectorAll('.pixel-face');
      if (!nodes.length) return;
      const rect = nodes[0].getBoundingClientRect();
      cachedCX = rect.left + rect.width / 2;
      cachedCY = rect.top + rect.height / 2;
      lastCacheTime = now;
    }

    const dx = e.clientX - cachedCX;
    const dy = e.clientY - cachedCY;
    const dist = Math.hypot(dx, dy);

    const maxDistance = 280;
    const factor = Math.min(1, Math.pow(dist / maxDistance, 0.7));
    const angle = Math.atan2(dy, dx);

    targetX = Math.cos(angle) * factor * 8;
    targetY = Math.sin(angle) * factor * 5;
    isTracking = true;

    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        const nodes = document.querySelectorAll('.pixel-face');
        nodes.forEach(node => {
          node.style.setProperty('--gaze-x', `${targetX.toFixed(2)}px`);
          node.style.setProperty('--gaze-y', `${targetY.toFixed(2)}px`);
          if (isTracking) node.classList.add('is-tracking');
          else node.classList.remove('is-tracking');
        });
      });
    }
  };

  const onPointerLeave = () => {
    targetX = 0;
    targetY = 0;
    isTracking = false;
    cachedCX = -1;
    const nodes = document.querySelectorAll('.pixel-face');
    nodes.forEach(node => {
      node.style.setProperty('--gaze-x', '0px');
      node.style.setProperty('--gaze-y', '0px');
      node.classList.remove('is-tracking');
    });
  };

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('blur', onPointerLeave);
  window.addEventListener('resize', () => { cachedCX = -1; });
}
