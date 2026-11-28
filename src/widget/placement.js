const KEY = 'sakhi.placement';
const POINTS = [[0,0,'Top left'],[.5,0,'Top'],[1,0,'Top right'],[0,.5,'Left'],[1,.5,'Right'],[0,1,'Bottom left'],[.5,1,'Bottom'],[1,1,'Bottom right']];
const clamp = value => Math.max(0, Math.min(1, value));

export function initPlacement(shell) {
  const wrapper = shell.parentElement;
  let position = { x:.5, y:0 };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) position = { x:clamp(saved.x), y:clamp(saved.y) };
  } catch {}
  let press = null;
  let timer = 0;
  let suppressClick = false;
  const guide = document.createElement('div');
  guide.className = 'placement-guide';
  guide.setAttribute('aria-hidden','true');
  guide.innerHTML = '<div class="placement-hint">Move to an edge or corner · Escape to cancel</div>';
  const targets = POINTS.map(([x,y,label]) => {
    const element = document.createElement('div');
    element.className = 'placement-target';
    element.textContent = label;
    element.style.left = (x*100)+'%';
    element.style.top = (y*100)+'%';
    element.style.setProperty('--tx',x);
    element.style.setProperty('--ty',y);
    element.style.borderRadius = x === 0 ? '0 32px 32px 0' : x === 1 ? '32px 0 0 32px' : y === 0 ? '0 0 32px 32px' : '32px 32px 0 0';
    guide.append(element);
    return {x,y,element};
  });
  document.body.append(guide);
  const keyboard = document.createElement('button');
  keyboard.className = 'island-move-accessible';
  keyboard.textContent = 'Move Island with arrow keys';
  wrapper.append(keyboard);
  function place() {
    if (shell.dataset.morphing === '1') return;
    const width = shell.offsetWidth, height = shell.offsetHeight;
    const isFloating = wrapper.classList.contains('island-floating') || shell.classList.contains('island-floating');
    const left = Math.round(position.x * Math.max(0, innerWidth - width));
    const baseTop = Math.round(position.y * Math.max(0, innerHeight - height));
    const floatGap = isFloating && position.y === 0 ? 10 : 0;
    const top = Math.min(Math.max(0, innerHeight - height), baseTop + floatGap);
    Object.assign(wrapper.style, { position: 'absolute', left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
    wrapper.style.setProperty('margin', '0', 'important');
    const edge = isFloating
      ? 'floating'
      : (position.x === 0 ? 'left' : position.x === 1 ? 'right' : position.y === 0 ? 'top' : position.y === 1 ? 'bottom' : 'floating');
    shell.dataset.edge = wrapper.dataset.edge = edge;
    wrapper.dataset.corner = (!isFloating && (position.x === 0 || position.x === 1) && (position.y === 0 || position.y === 1)) ? 'true' : 'false';
  }
  window.__sakhiPlaceIsland = place;
  function save() {
    try { localStorage.setItem(KEY,JSON.stringify(position)); } catch {}
    place();
  }
  function nearest() {
    return targets.find(target => Math.abs(target.x-position.x)*Math.max(1,innerWidth-shell.offsetWidth)<88 && Math.abs(target.y-position.y)*Math.max(1,innerHeight-shell.offsetHeight)<88);
  }
  function finish(cancelled=false) {
    clearTimeout(timer);
    if (!press) return;
    if (press.dragging) {
      const before = wrapper.getBoundingClientRect();
      const target = nearest();
      if (cancelled) position = press.start;
      else if (target) position = {x:target.x,y:target.y};
      save();
      const after = wrapper.getBoundingClientRect();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) wrapper.animate([
        {transform:'translate('+(before.x-after.x)+'px,'+(before.y-after.y)+'px)'},
        {transform:'translate(0,0)'}
      ],{duration:220,easing:'cubic-bezier(.22,1,.36,1)'});
    }
    if (shell.hasPointerCapture(press.id)) shell.releasePointerCapture(press.id);
    press = null;
    guide.classList.remove('is-visible');
    targets.forEach(target=>target.element.classList.remove('is-selected'));
    document.documentElement.classList.remove('island-positioning');
  }
  shell.addEventListener('pointerdown',event=>{
    if (event.button!==0 || event.target.closest('input,textarea,select,[role="slider"],button,a')) return;
    suppressClick = false;
    press = {x:event.clientX,y:event.clientY,start:{...position},id:event.pointerId,dragging:false};
    clearTimeout(timer);
    timer = setTimeout(()=>{
      if (!press) return;
      press.dragging = true;
      suppressClick = true;
      shell.setPointerCapture(press.id);
      document.documentElement.classList.add('island-positioning');
      guide.classList.add('is-visible');
      window.sakhi?.win?.setInteractive?.(true);
    },420);
  });
  window.addEventListener('pointermove',event=>{
    if (!press) return;
    if (!press.dragging) {
      if (Math.hypot(event.clientX-press.x,event.clientY-press.y)>8) finish(true);
      return;
    }
    position = {
      x:clamp(press.start.x+(event.clientX-press.x)/Math.max(1,innerWidth-shell.offsetWidth)),
      y:clamp(press.start.y+(event.clientY-press.y)/Math.max(1,innerHeight-shell.offsetHeight))
    };
    place();
    const selected = nearest();
    targets.forEach(target=>target.element.classList.toggle('is-selected',target===selected));
  });
  window.addEventListener('pointerup',()=>finish());
  window.addEventListener('pointercancel',()=>finish(true));
  window.addEventListener('blur',()=>finish(true));
  wrapper.addEventListener('click',event=>{
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  },true);
  window.addEventListener('keydown',event=>{
    if (event.key==='Escape' && press?.dragging) {
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(true);
    }
  },true);
  keyboard.addEventListener('keydown',event=>{
    const delta = {ArrowLeft:[-.05,0],ArrowRight:[.05,0],ArrowUp:[0,-.05],ArrowDown:[0,.05]}[event.key];
    if (!delta) return;
    event.preventDefault();
    position = {x:clamp(position.x+delta[0]),y:clamp(position.y+delta[1])};
    save();
  });
  const resize = new ResizeObserver(() => {
    if (shell.dataset.morphing !== '1') place();
  });
  resize.observe(shell);
  const changes = new MutationObserver(()=>{ finish(true); place(); });
  changes.observe(shell,{attributes:true,attributeFilter:['data-page']});
  window.addEventListener('resize',()=>{finish(true);place();});
  window.addEventListener('pagehide',()=>{finish(true);resize.disconnect();changes.disconnect();guide.remove();if(window.__sakhiPlaceIsland===place)delete window.__sakhiPlaceIsland;},{once:true});
  place();
}
