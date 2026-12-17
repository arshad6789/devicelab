/* DeviceLab front-end */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const POPULAR = ['iphone-17-pro', 'iphone-se-3rd-gen', 'pixel-9', 'galaxy-s24', 'ipad-pro-11', 'laptop-1366-768'];
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('devicelab:' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('devicelab:' + k, JSON.stringify(v)),
};

const state = {
  devices: [],
  selected: new Set(store.get('selected', POPULAR)),
  url: store.get('url', ''),
  zoom: store.get('zoom', 50),
  mode: 'live',
  cards: new Map(), // deviceId -> { el, landscape, url, history, errors }
};

// ---------------------------------------------------------------- devices
async function init() {
  state.devices = await (await fetch('/api/devices')).json();
  const known = new Set(state.devices.map((d) => d.id));
  state.selected = new Set([...state.selected].filter((id) => known.has(id)));
  $('#urlInput').value = state.url;
  $('#zoom').value = state.zoom; $('#zoomVal').textContent = state.zoom + '%';
  renderDeviceList();
  render();
  // Allow ?url=... deep links
  const q = new URLSearchParams(location.search).get('url');
  if (q) { $('#urlInput').value = q; go(q); }
}

function renderDeviceList() {
  const filter = $('#deviceSearch').value.trim().toLowerCase();
  const groups = { phone: 'Phones', tablet: 'Tablets', desktop: 'Desktops' };
  const list = $('#deviceList');
  list.innerHTML = '';
  for (const [cat, title] of Object.entries(groups)) {
    const items = state.devices.filter((d) => d.category === cat &&
      (!filter || (d.name + ' ' + d.os).toLowerCase().includes(filter)));
    if (!items.length) continue;
    list.insertAdjacentHTML('beforeend', `<div class="group-title">${title}</div>`);
    for (const d of items) {
      const row = document.createElement('label');
      row.className = 'dev';
      row.innerHTML = `<input type="checkbox" ${state.selected.has(d.id) ? 'checked' : ''}>
        <span>${d.name}</span><span class="os">${d.os}</span><span class="meta">${d.width}×${d.height}</span>`;
      row.querySelector('input').addEventListener('change', (e) => {
        e.target.checked ? state.selected.add(d.id) : state.selected.delete(d.id);
        persistSelection(); render();
      });
      list.appendChild(row);
    }
  }
}

function persistSelection() { store.set('selected', [...state.selected]); }

$('#deviceSearch').addEventListener('input', renderDeviceList);
$$('.presets button').forEach((b) => b.addEventListener('click', () => {
  const p = b.dataset.preset;
  state.selected = new Set(
    p === 'none' ? [] : p === 'popular' ? POPULAR : state.devices.filter((d) => d.category === p).map((d) => d.id));
  persistSelection(); renderDeviceList(); render();
}));

// ---------------------------------------------------------------- url & mode
$('#urlForm').addEventListener('submit', (e) => { e.preventDefault(); go($('#urlInput').value); });

function normalize(u) {
  u = u.trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = (/^(localhost|127\.|\[::1\])/.test(u) ? 'http://' : 'https://') + u;
  return u;
}

function go(raw) {
  const url = normalize(raw);
  if (!url) return;
  state.url = url; store.set('url', url);
  $('#urlInput').value = url;
  history.replaceState(null, '', '?url=' + encodeURIComponent(url));
  for (const c of state.cards.values()) { c.url = url; c.history = []; }
  if (state.mode === 'live') render(true); else runShots();
}

$$('.mode').forEach((b) => b.addEventListener('click', () => {
  state.mode = b.dataset.mode;
  $$('.mode').forEach((x) => x.classList.toggle('active', x === b));
  $$('.live-only').forEach((x) => x.classList.toggle('hidden', state.mode !== 'live'));
  $$('.shots-only').forEach((x) => x.classList.toggle('hidden', state.mode !== 'shots'));
  $('#grid').classList.toggle('hidden', state.mode !== 'live');
  $('#shots').classList.toggle('hidden', state.mode !== 'shots');
  if (state.mode === 'shots') checkEngines();
  render();
}));

// ---------------------------------------------------------------- live grid
function frameSrc(card, device) {
  if (!$('#useProxy').checked) return card.url;
  return `/proxy?frame=${encodeURIComponent(device.id)}&device=${encodeURIComponent(device.id)}&url=${encodeURIComponent(card.url)}`;
}

function render(forceReload = false) {
  const n = state.selected.size;
  $('#selectionCount').textContent = `${n} device${n === 1 ? '' : 's'} selected`;
  const hasUrl = !!state.url;
  $('#empty').classList.toggle('hidden', hasUrl && n > 0);
  if (state.mode !== 'live') return;
  if (!hasUrl) { $('#grid').innerHTML = ''; state.cards.clear(); return; }

  // Remove deselected cards
  for (const [id, c] of state.cards) if (!state.selected.has(id)) { c.el.remove(); state.cards.delete(id); }
  // Add/refresh cards in catalog order
  const grid = $('#grid');
  for (const d of state.devices) {
    if (!state.selected.has(d.id)) continue;
    let c = state.cards.get(d.id);
    if (!c) {
      c = createCard(d);
      state.cards.set(d.id, c);
      forceReload = true;
      load(c, d);
    } else if (forceReload) load(c, d);
    grid.appendChild(c.el); // keeps order stable
  }
  applyZoom();
}

function createCard(d) {
  const el = $('#cardTpl').content.firstElementChild.cloneNode(true);
  const card = { el, device: d, landscape: false, url: state.url, history: [], errors: 0 };
  $('.dname', el).textContent = d.name;
  const frame = $('.frame', el);
  frame.classList.add(d.category, d.os === 'iOS' ? 'ios' : 'other');
  el.addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.act;
    if (!act) return;
    if (act === 'rotate') { card.landscape = !card.landscape; applyZoom(); }
    if (act === 'reload') load(card, d);
    if (act === 'back' && card.history.length) { card.url = card.history.pop(); load(card, d); }
    if (act === 'console') { $('.console', el).classList.toggle('hidden'); }
    if (act === 'clear') { $('.console-body', el).innerHTML = ''; card.errors = 0; updateBadge(card); }
    if (act === 'open') window.open(card.url, '_blank', 'noopener');
  });
  return card;
}

function load(card, d) {
  const iframe = $('iframe', card.el);
  iframe.src = frameSrc(card, d);
  updateMeta(card);
  log(card, 'nav', '→ ' + card.url);
}

function updateMeta(card) {
  const d = card.device;
  const w = card.landscape ? d.height : d.width, h = card.landscape ? d.width : d.height;
  $('.dmeta', card.el).textContent = `${d.os} · ${w}×${h} @${d.dpr}x${card.landscape ? ' · landscape' : ''}`;
  $('.curl', card.el).textContent = card.url;
  $('.curl', card.el).title = card.url;
}

function applyZoom() {
  const z = state.zoom / 100;
  for (const card of state.cards.values()) {
    const d = card.device;
    const w = card.landscape ? d.height : d.width, h = card.landscape ? d.width : d.height;
    const frame = $('.frame', card.el), screen = $('.screen', card.el), iframe = $('iframe', card.el);
    frame.classList.toggle('landscape', card.landscape);
    iframe.style.width = w + 'px'; iframe.style.height = h + 'px';
    iframe.style.transform = `scale(${z})`;
    screen.style.width = w * z + 'px'; screen.style.height = h * z + 'px';
    const pad = d.category === 'desktop' ? 0 : (d.category === 'tablet' ? 16 : 12) * Math.max(z, 0.5);
    frame.style.padding = d.category === 'desktop' ? '' : pad + 'px';
    if (d.category === 'phone') frame.style.borderRadius = Math.max(16, 76 * z) + 'px';
    $('.notch', card.el).style.top = pad + 'px';
    card.el.style.width = Math.max(w * z + pad * 2 + 22, 250) + 'px';
    updateMeta(card);
  }
}

$('#zoom').addEventListener('input', (e) => {
  state.zoom = +e.target.value; $('#zoomVal').textContent = state.zoom + '%';
  store.set('zoom', state.zoom); applyZoom();
});
$('#rotateAll').addEventListener('click', () => {
  const anyPortrait = [...state.cards.values()].some((c) => !c.landscape);
  for (const c of state.cards.values()) if (c.device.category !== 'desktop') c.landscape = anyPortrait;
  applyZoom();
});
$('#reloadAll').addEventListener('click', () => { for (const c of state.cards.values()) load(c, c.device); });
$('#useProxy').addEventListener('change', () => render(true));

// Messages from the injected agent inside each proxied iframe
window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || !m.__devicelab) return;
  const card = state.cards.get(m.frameId);
  if (!card) return;
  if (m.type === 'console') {
    log(card, m.data.level, m.data.text);
    if (m.data.level === 'error') { card.errors++; updateBadge(card); }
  } else if (m.type === 'navigate') {
    card.history.push(card.url);
    card.url = m.data.url; updateMeta(card); log(card, 'nav', '→ ' + m.data.url);
    if ($('#syncNav').checked) {
      for (const other of state.cards.values()) {
        if (other === card) continue;
        other.history.push(other.url); other.url = m.data.url; load(other, other.device);
      }
    }
  } else if (m.type === 'loaded') {
    card.url = m.data.url; updateMeta(card);
  }
});

function log(card, level, text) {
  const body = $('.console-body', card.el);
  const row = document.createElement('div');
  row.className = 'log ' + level;
  row.textContent = (level === 'nav' ? '' : `[${level}] `) + text;
  body.appendChild(row);
  while (body.children.length > 300) body.firstChild.remove();
  body.scrollTop = body.scrollHeight;
}
function updateBadge(card) {
  const b = $('.badge', card.el);
  b.textContent = card.errors; b.classList.toggle('hidden', !card.errors);
}

// ---------------------------------------------------------------- screenshots
let engineInfo = null;
async function checkEngines() {
  if (engineInfo) return;
  $('#engineStatus').textContent = 'checking engines…';
  engineInfo = await (await fetch('/api/engines')).json();
  $('#engineStatus').textContent = Object.entries(engineInfo).map(([k, v]) => `${k} ${v ? '✓' : '✗'}`).join(' · ');
  for (const opt of $$('#engine option')) if (opt.value in engineInfo && !engineInfo[opt.value]) opt.disabled = true;
}

$('#runShots').addEventListener('click', () => {
  const v = normalize($('#urlInput').value);
  if (v && v !== state.url) go(v); else runShots();
});

async function runShots() {
  const out = $('#shots');
  if (!state.url || !state.selected.size) { out.innerHTML = ''; return; }
  out.innerHTML = '';
  $('#runShots').disabled = true;
  const opts = { engine: $('#engine').value, fullPage: $('#fullPage').checked, landscape: $('#landscape').checked };
  const queue = state.devices.filter((d) => state.selected.has(d.id));
  const cards = new Map();
  for (const d of queue) {
    const el = document.createElement('article');
    el.className = 'card shot';
    el.innerHTML = `<div class="dname">${d.name}</div><div class="dmeta muted small">${d.os}</div><div class="spinner"></div>`;
    out.appendChild(el); cards.set(d.id, el);
  }
  // Run 3 at a time
  const workers = Array.from({ length: 3 }, async () => {
    while (queue.length) {
      const d = queue.shift();
      await shootOne(d, cards.get(d.id), opts);
    }
  });
  await Promise.all(workers);
  $('#runShots').disabled = false;
}

async function shootOne(d, el, opts) {
  try {
    const res = await fetch('/api/screenshot', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: state.url, deviceId: d.id, ...opts }),
    });
    const r = await res.json();
    if (!res.ok) throw Object.assign(new Error(r.error || 'Failed'), { logs: r.logs });
    const errors = r.logs.filter((l) => l.level === 'error').length;
    const net = r.logs.filter((l) => l.level === 'network').length;
    const pill = (ok, good, bad) => `<span class="pill ${ok ? 'ok' : 'bad'}">${ok ? good : bad}</span>`;
    el.innerHTML = `
      <div class="card-head"><div><div class="dname">${d.name}</div>
        <div class="dmeta muted small">${r.engine} · ${r.viewport.width}×${r.viewport.height} @${r.viewport.dpr}x</div></div>
        <a download="${d.id}.png" href="${r.image}"><button>⬇</button></a></div>
      <div class="checks">
        <span class="pill ${r.status && r.status < 400 ? 'ok' : 'bad'}">HTTP ${r.status ?? '—'}</span>
        <span class="pill ${r.loadMs < 3000 ? 'ok' : 'warn'}">${(r.loadMs / 1000).toFixed(1)}s</span>
        ${pill(!r.checks.horizontalOverflow, 'No overflow', 'Horizontal overflow')}
        ${d.category !== 'desktop' ? pill(r.checks.hasViewportMeta, 'Viewport meta', 'No viewport meta') : ''}
        ${pill(!errors, 'No JS errors', errors + ' JS error' + (errors > 1 ? 's' : ''))}
        ${net ? `<span class="pill warn">${net} failed request${net > 1 ? 's' : ''}</span>` : ''}
      </div>
      <img src="${r.image}" alt="${d.name} screenshot">
      ${r.logs.length ? `<details><summary>Console (${r.logs.length})</summary><div class="console"><div class="console-body"></div></div></details>` : ''}`;
    const body = $('.console-body', el);
    if (body) for (const l of r.logs) {
      const row = document.createElement('div'); row.className = 'log ' + l.level;
      row.textContent = `[${l.level}] ${l.text}`; body.appendChild(row);
    }
    $('img', el).addEventListener('click', () => lightbox(r.image));
  } catch (err) {
    el.innerHTML = `<div class="dname">${d.name}</div><p class="pill bad">${err.message}</p>`;
  }
}

function lightbox(src) {
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  lb.innerHTML = `<img src="${src}">`;
  lb.addEventListener('click', () => lb.remove());
  document.body.appendChild(lb);
}

init();
