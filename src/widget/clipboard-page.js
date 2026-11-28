// src/widget/clipboard-page.js — Real Persistent Clipboard History + Live AI Ask (580x440, r32)
import { icon } from '../shared/icons.js';
import { initAmbientWash } from '../shared/ambient-wash.js';

let items = [];
let selectedId = null;
let activeFilter = 'All';
let searchQuery = '';
let isPaused = false;
let menuOpen = false;
let askScope = 'Latest'; // Latest | Selected | Last 5 | Pinned
let askStreaming = false;
let askStream = null;
let askAnswer = '';
let askError = '';
let unsubscribeClipboard = null;

const SCOPES = ['Latest', 'Selected', 'Last 5', 'Pinned'];

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function relativeTime(ts) {
  const diff = Math.max(0, Math.round((Date.now() - Number(ts || Date.now())) / 1000));
  if (diff < 10) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function typeVisual(type) {
  switch (type) {
    case 'link': return { iconName: 'link', bg: 'rgba(91,156,255,0.20)', fg: '#5B9CFF' };
    case 'code': return { iconName: 'code', bg: 'rgba(108,240,160,0.20)', fg: '#6CF0A0' };
    case 'image': return { iconName: 'image', bg: 'rgba(176,124,255,0.20)', fg: '#B07CFF' };
    case 'file': return { iconName: 'file', bg: 'rgba(245,185,74,0.20)', fg: '#F5B94A' };
    default: return { iconName: 'text', bg: 'rgba(255,255,255,0.14)', fg: '#E2E4EA' };
  }
}

function itemContent(it) {
  return String(it?.content ?? it?.text ?? it?.preview ?? '');
}

function filterItems(list) {
  const q = searchQuery.trim().toLowerCase();
  return list.filter(it => {
    if (activeFilter === 'Links' && it.type !== 'link') return false;
    if (activeFilter === 'Code' && it.type !== 'code') return false;
    if (activeFilter === 'Text' && it.type !== 'text') return false;
    if (activeFilter === 'Images' && it.type !== 'image') return false;
    if (activeFilter === 'Pinned' && !it.pinned) return false;
    if (q) {
      const hay = `${itemContent(it)} ${it.owner || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function resolveAskContext() {
  if (askScope === 'Selected') {
    const sel = items.find(i => i.id === selectedId) || items[0];
    return sel ? [sel] : [];
  }
  if (askScope === 'Last 5') return items.slice(0, 5);
  if (askScope === 'Pinned') return items.filter(i => i.pinned).slice(0, 8);
  return items[0] ? [items[0]] : [];
}

function renderRow(item) {
  const tv = typeVisual(item.type);
  const raw = itemContent(item).replace(/\s+/g, ' ').trim();
  const preview = raw || (item.type === 'image' ? 'Image snapshot' : 'Empty entry');
  const owner = item.owner || 'Windows';
  const rel = relativeTime(item.ts);
  const isSel = selectedId === item.id;

  return `
    <div class="cb-row ${item.pinned ? 'is-pinned' : ''} ${isSel ? 'is-selected' : ''}" data-id="${escHtml(item.id)}">
      <div class="cb-type-circle" style="background:${tv.bg}; color:${tv.fg};">
        ${item.type === 'image' && item.imageDataUrl
          ? `<img class="cb-thumb-img" src="${escHtml(item.imageDataUrl)}" alt="" />`
          : icon(tv.iconName, { size: 17, color: tv.fg })}
      </div>

      <div class="cb-row-main">
        <div class="cb-row-preview">${escHtml(preview)}</div>
        <div class="cb-row-meta">${escHtml(owner)} · ${rel}${item.pinned ? ' · Pinned' : ''}</div>
      </div>

      <div class="cb-row-actions">
        <button class="cb-ask-row-btn" data-action="ask-row" data-id="${escHtml(item.id)}" type="button" title="Ask Sakhi about this">
          Ask
        </button>
        <button class="cb-icon-circle" data-action="copy" data-id="${escHtml(item.id)}" type="button" aria-label="Copy entry" title="Copy">
          ${icon('copy', { size: 14 })}
        </button>
        <button class="cb-icon-circle ${item.pinned ? 'active' : ''}" data-action="pin" data-id="${escHtml(item.id)}" type="button" aria-label="${item.pinned ? 'Unpin' : 'Pin'}" title="${item.pinned ? 'Unpin' : 'Pin'}">
          ${icon('pin', { size: 14 })}
        </button>
        <button class="cb-icon-circle danger" data-action="delete" data-id="${escHtml(item.id)}" type="button" aria-label="Delete entry" title="Delete">
          ${icon('trash-2', { size: 14 })}
        </button>
      </div>
    </div>
  `;
}

export function renderClipboardPage() {
  const filtered = filterItems(items);
  const filters = ['All', 'Links', 'Code', 'Text', 'Images', 'Pinned'];

  return `
    <div class="clipboard-page" id="clipboard-page" data-hit="true" role="region" aria-label="Clipboard History">
      <canvas class="ambient-wash-canvas cb-ambient" id="cb-ambient"></canvas>

      <!-- Header -->
      <header class="cb-header">
        <div class="cb-header-left">
          <button class="cb-hdr-circle" id="cb-back-btn" type="button" aria-label="Back to Home" title="Home">
            ${icon('chevron-left', { size: 16 })}
          </button>
          <span class="cb-title">Clipboard</span>
          <span class="cb-count-chip" id="cb-count-chip">${items.length}</span>
        </div>

        <div class="cb-header-right">
          <button class="cb-pause-pill ${isPaused ? 'is-paused' : ''}" id="cb-pause-btn" type="button">
            <span class="cb-pause-dot"></span>
            <span>${isPaused ? 'Paused' : 'Live'}</span>
          </button>

          <div class="cb-menu-wrap">
            <button class="cb-hdr-circle" id="cb-menu-btn" type="button" aria-label="Clipboard options" title="More">
              ${icon('more-horizontal', { size: 16 })}
            </button>
            <div class="cb-popover-menu" id="cb-popover-menu" ${menuOpen ? '' : 'hidden'}>
              <button class="cb-menu-item danger" id="cb-clear-all-btn" type="button">
                ${icon('trash-2', { size: 14 })}
                <span>Clear unpinned history</span>
              </button>
            </div>
          </div>

          <button class="cb-hdr-circle" id="cb-close-btn" type="button" aria-label="Close clipboard" title="Close">
            ${icon('x', { size: 14 })}
          </button>
        </div>
      </header>

      <!-- Glass Search + Filter Chips -->
      <div class="cb-toolbar">
        <div class="cb-search-glass">
          ${icon('search', { size: 14, color: 'rgba(255,255,255,0.55)' })}
          <input type="text" class="cb-search-input" id="cb-search-input"
                 placeholder="Search copied text, links, or code..."
                 value="${escHtml(searchQuery)}" />
          ${searchQuery ? `<button class="cb-search-clear" id="cb-search-clear" type="button" aria-label="Clear search">${icon('x', { size: 12 })}</button>` : ''}
        </div>

        <div class="cb-filter-row" role="tablist" aria-label="Filter clipboard items">
          ${filters.map(f => `
            <button class="cb-filter-chip ${activeFilter === f ? 'active' : ''}" data-filter="${f}" type="button">${f}</button>
          `).join('')}
        </div>
      </div>

      <!-- Scrollable List (64px r20 rows) -->
      <div class="cb-list-scroll scroll-masked" id="cb-list-scroll">
        ${filtered.length
          ? filtered.map(renderRow).join('')
          : `<div class="cb-empty-state">
               <div class="cb-empty-title">${searchQuery || activeFilter !== 'All' ? 'No matching entries' : 'Clipboard history is empty'}</div>
               <div class="cb-empty-sub">Copy text, links, code, or images on Windows to see them appear here automatically.</div>
             </div>`}
      </div>

      <!-- Inline AI Answer Panel (when active or error) -->
      <div class="cb-ai-drawer" id="cb-ai-drawer" ${(askAnswer || askStreaming || askError) ? '' : 'hidden'}>
        <div class="cb-ai-drawer-hdr">
          <span class="cb-ai-drawer-badge">Sakhi · ${escHtml(askScope)}</span>
          <div class="cb-ai-drawer-tools">
            ${askAnswer ? `<button class="cb-mini-btn" id="cb-ai-copy" type="button" aria-label="Copy answer">${icon('copy', { size: 12 })}</button>` : ''}
            <button class="cb-mini-btn" id="cb-ai-dismiss" type="button" aria-label="Dismiss answer">${icon('x', { size: 12 })}</button>
          </div>
        </div>
        <div class="cb-ai-drawer-body" id="cb-ai-drawer-body">
          ${askError
            ? `<span class="cb-ai-err">${escHtml(askError)}</span>`
            : askAnswer
              ? escHtml(askAnswer)
              : '<span class="cb-ai-thinking">Thinking...</span>'}
        </div>
      </div>

      <!-- Bottom Glass Ask Pill -->
      <form class="cb-ask-pill" id="cb-ask-form">
        <button class="cb-scope-chip" id="cb-scope-btn" type="button" title="Click to change context scope">
          ${escHtml(askScope)}
        </button>
        <input type="text" class="cb-ask-input" id="cb-ask-input"
               placeholder="Ask Sakhi about clipboard..." />
        <button class="cb-ask-send action-primary-white" id="cb-ask-send" type="submit"
                aria-label="${askStreaming ? 'Stop' : 'Send'}">
          ${askStreaming ? icon('square', { size: 13, color: '#0a0a0c' }) : icon('arrow-up', { size: 15, color: '#0a0a0c', strokeWidth: 2.2 })}
        </button>
      </form>
    </div>
  `;
}

function redrawList(containerEl) {
  const scrollEl = containerEl.querySelector('#cb-list-scroll');
  const countChip = containerEl.querySelector('#cb-count-chip');
  if (countChip) countChip.textContent = String(items.length);
  if (!scrollEl) return;

  const filtered = filterItems(items);
  scrollEl.innerHTML = filtered.length
    ? filtered.map(renderRow).join('')
    : `<div class="cb-empty-state">
         <div class="cb-empty-title">${searchQuery || activeFilter !== 'All' ? 'No matching entries' : 'Clipboard history is empty'}</div>
         <div class="cb-empty-sub">Copy text, links, code, or images on Windows to see them appear here automatically.</div>
       </div>`;
}

function updateDrawerDOM(containerEl) {
  const drawer = containerEl.querySelector('#cb-ai-drawer');
  const body = containerEl.querySelector('#cb-ai-drawer-body');
  const sendBtn = containerEl.querySelector('#cb-ask-send');
  if (!drawer || !body) return;

  drawer.hidden = !(askAnswer || askStreaming || askError);
  if (askError) {
    body.innerHTML = `<span class="cb-ai-err">${escHtml(askError)}</span>`;
  } else if (askAnswer) {
    body.textContent = askAnswer;
  } else if (askStreaming) {
    body.innerHTML = '<span class="cb-ai-thinking">Thinking...</span>';
  }
  if (sendBtn) {
    sendBtn.setAttribute('aria-label', askStreaming ? 'Stop' : 'Send');
    sendBtn.innerHTML = askStreaming
      ? icon('square', { size: 13, color: '#0a0a0c' })
      : icon('arrow-up', { size: 15, color: '#0a0a0c', strokeWidth: 2.2 });
  }
}

export function attachClipboardPageEvents(containerEl, { onBackHome, onClose } = {}) {
  if (!containerEl) return;

  const ambientCanvas = containerEl.querySelector('#cb-ambient');
  if (ambientCanvas) {
    try { initAmbientWash(ambientCanvas, { theme: 'blue' }); } catch {}
  }

  const refreshFromBridge = async () => {
    try {
      const res = await window.sakhi?.clipboard?.list?.();
      if (res && Array.isArray(res.items)) {
        items = res.items;
        isPaused = Boolean(res.paused);
      } else if (Array.isArray(res)) {
        items = res;
      }
      if (!containerEl.isConnected) return;
      redrawList(containerEl);
      const pauseBtn = containerEl.querySelector('#cb-pause-btn');
      if (pauseBtn) {
        pauseBtn.classList.toggle('is-paused', isPaused);
        pauseBtn.innerHTML = `<span class="cb-pause-dot"></span><span>${isPaused ? 'Paused' : 'Live'}</span>`;
      }
    } catch {}
  };

  refreshFromBridge();

  try { unsubscribeClipboard?.(); } catch {}
  unsubscribeClipboard = window.sakhi?.clipboard?.onChange?.(payload => {
    if (!containerEl.isConnected) return;
    const arr = Array.isArray(payload) ? payload : (Array.isArray(payload?.items) ? payload.items : null);
    if (arr) {
      items = arr;
      if (typeof payload?.paused === 'boolean') isPaused = payload.paused;
      redrawList(containerEl);
    }
  });

  // Navigation
  containerEl.querySelector('#cb-back-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    onBackHome?.();
  });
  containerEl.querySelector('#cb-close-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    if (onClose) onClose();
    else onBackHome?.();
  });

  // Pause live tracking
  containerEl.querySelector('#cb-pause-btn')?.addEventListener('click', async e => {
    e.stopPropagation();
    isPaused = !isPaused;
    await window.sakhi?.clipboard?.setPaused?.(isPaused);
    e.currentTarget.classList.toggle('is-paused', isPaused);
    e.currentTarget.innerHTML = `<span class="cb-pause-dot"></span><span>${isPaused ? 'Paused' : 'Live'}</span>`;
  });

  // Overflow Clear menu
  const menuBtn = containerEl.querySelector('#cb-menu-btn');
  const menuPop = containerEl.querySelector('#cb-popover-menu');
  menuBtn?.addEventListener('click', e => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    if (menuPop) menuPop.hidden = !menuOpen;
  });

  containerEl.querySelector('#cb-clear-all-btn')?.addEventListener('click', async e => {
    e.stopPropagation();
    menuOpen = false;
    if (menuPop) menuPop.hidden = true;
    await window.sakhi?.clipboard?.clear?.();
    await refreshFromBridge();
  });

  // Search & Filter chips
  const searchInput = containerEl.querySelector('#cb-search-input');
  searchInput?.addEventListener('input', () => {
    searchQuery = searchInput.value;
    redrawList(containerEl);
  });
  containerEl.querySelector('#cb-search-clear')?.addEventListener('click', () => {
    searchQuery = '';
    if (searchInput) searchInput.value = '';
    redrawList(containerEl);
  });

  containerEl.querySelectorAll('.cb-filter-chip').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      activeFilter = btn.dataset.filter || 'All';
      containerEl.querySelectorAll('.cb-filter-chip').forEach(b => b.classList.toggle('active', b === btn));
      redrawList(containerEl);
    });
  });

  // Delegated Row Click & Row Action Buttons
  const listEl = containerEl.querySelector('#cb-list-scroll');
  listEl?.addEventListener('click', async e => {
    const actionBtn = e.target.closest('[data-action]');
    const row = e.target.closest('.cb-row');
    if (!row) return;
    const id = row.dataset.id;

    if (actionBtn) {
      e.stopPropagation();
      const act = actionBtn.dataset.action;
      if (act === 'copy') {
        await window.sakhi?.clipboard?.copy?.(id);
        window.sakhiShowToast?.('Copied to clipboard');
      } else if (act === 'pin') {
        await window.sakhi?.clipboard?.pin?.(id);
        await refreshFromBridge();
      } else if (act === 'delete') {
        await window.sakhi?.clipboard?.remove?.(id);
        await refreshFromBridge();
      } else if (act === 'ask-row') {
        selectedId = id;
        askScope = 'Selected';
        const scopeBtn = containerEl.querySelector('#cb-scope-btn');
        if (scopeBtn) scopeBtn.textContent = askScope;
        runClipboardAsk(containerEl, containerEl.querySelector('#cb-ask-input')?.value?.trim() || 'Summarize and explain this copied item concisely.');
      }
      return;
    }

    selectedId = id;
    await window.sakhi?.clipboard?.copy?.(id);
    window.sakhiShowToast?.('Copied to clipboard');
    redrawList(containerEl);
  });

  // Scope cycler
  containerEl.querySelector('#cb-scope-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    const idx = SCOPES.indexOf(askScope);
    askScope = SCOPES[(idx + 1) % SCOPES.length];
    e.currentTarget.textContent = askScope;
  });

  // AI Drawer Copy / Dismiss
  containerEl.querySelector('#cb-ai-copy')?.addEventListener('click', async () => {
    if (!askAnswer) return;
    try { await navigator.clipboard.writeText(askAnswer); } catch {}
    window.sakhiShowToast?.('Answer copied');
  });
  containerEl.querySelector('#cb-ai-dismiss')?.addEventListener('click', () => {
    askAnswer = '';
    askError = '';
    askStreaming = false;
    if (askStream) { try { askStream.cancel(); } catch {} askStream = null; }
    updateDrawerDOM(containerEl);
  });

  // Bottom Ask form
  containerEl.querySelector('#cb-ask-form')?.addEventListener('submit', e => {
    e.preventDefault();
    if (askStreaming) {
      if (askStream) { try { askStream.cancel(); } catch {} askStream = null; }
      askStreaming = false;
      updateDrawerDOM(containerEl);
      return;
    }
    const input = containerEl.querySelector('#cb-ask-input');
    const prompt = input?.value?.trim() || 'Summarize or help with this clipboard content.';
    if (input) input.value = '';
    runClipboardAsk(containerEl, prompt);
  });
}

async function runClipboardAsk(containerEl, prompt) {
  const ctxItems = resolveAskContext();
  if (!ctxItems.length) {
    askError = 'Clipboard history is empty. Copy something first.';
    askAnswer = '';
    askStreaming = false;
    updateDrawerDOM(containerEl);
    return;
  }

  const contextBlock = ctxItems
    .map((c, idx) => `[${idx + 1}] (${c.type}, ${c.owner || 'Windows'}): ${itemContent(c)}`)
    .join('\n---\n');

  if (!window.sakhi?.ai?.ask) {
    askError = 'Sakhi AI bridge is unavailable.';
    askAnswer = '';
    updateDrawerDOM(containerEl);
    return;
  }

  if (askStream) { try { askStream.cancel(); } catch {} askStream = null; }
  askStreaming = true;
  askAnswer = '';
  askError = '';
  updateDrawerDOM(containerEl);

  const emitter = window.sakhi.ai.ask({
    text: `User request: ${prompt}\n\nClipboard context (${askScope}):\n${contextBlock}`,
    history: [],
    context: { attachScreen: false }
  });
  askStream = emitter;

  emitter
    .onToken(token => {
      if (!containerEl.isConnected || askStream !== emitter) return;
      askAnswer += token || '';
      updateDrawerDOM(containerEl);
    })
    .onDone(finalText => {
      if (!containerEl.isConnected || askStream !== emitter) return;
      askStreaming = false;
      askStream = null;
      if (finalText && !askAnswer) askAnswer = finalText;
      updateDrawerDOM(containerEl);
    })
    .onError(err => {
      if (!containerEl.isConnected || askStream !== emitter) return;
      askStreaming = false;
      askStream = null;
      if (err?.code !== 'CANCELLED') {
        askError = err?.message || 'Unable to reach AI provider. Check Sakhi AI settings.';
      }
      updateDrawerDOM(containerEl);
    });
}
