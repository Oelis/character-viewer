// Routing, gallery, character view and import page.
//   #/                       gallery
//   #/c/<id>?clip=<name>     a character (id = folder under characters/, e.g. my-game/hero)
//   #/import                 convert an FBX/GLB into a site entry
import { Viewer, loadFromUrl, loadFromFiles, FPS } from './viewer.js';
import { zipSync } from 'three/addons/libs/fflate.module.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const c of children) e.append(c);
  return e;
};
export const slugify = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const state = {
  catalog: [],          // [{ id, name, game, folder, model, thumbnail, animations, defaultAnimation, notes, size }]
  catalogError: null,
  gameFilter: null,
  route: null,
  charId: null,
  loadToken: 0,
  localServer: false,
  imported: null,       // { sourceName } of the model loaded in the import page
  thumbBlob: null,
};

const viewer = new Viewer($('stage'));

// ======================================================================== catalog

async function loadCatalog() {
  try {
    const res = await fetch('characters.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`characters.json: HTTP ${res.status}`);
    const data = await res.json();
    state.catalog = data.characters ?? [];
    state.catalogError = null;
  } catch (err) {
    state.catalog = [];
    state.catalogError = err;
  }
  $('gameList').replaceChildren(...games().map(g => el('option', { value: g })));
}

const games = () => [...new Set(state.catalog.map(c => c.game))].sort((a, b) => a.localeCompare(b));

async function detectLocalServer() {
  try {
    const res = await fetch('api/ping', { cache: 'no-store' });
    state.localServer = res.ok && (await res.json()).ok === true;
  } catch { state.localServer = false; }
}

// ======================================================================== router

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = raw.split('?');
  return { path, params: new URLSearchParams(query) };
}

async function route() {
  const { path, params } = parseHash();
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.remove('active'));
  if (path.startsWith('/c/')) {
    showCharacter(decodeURIComponent(path.slice(3)), params.get('clip'));
  } else if (path === '/import') {
    showImport();
  } else {
    showGallery();
  }
}
window.addEventListener('hashchange', route);

function setMode(mode) {
  state.route = mode;
  $('gallery').hidden = mode !== 'gallery';
  $('workspace').hidden = mode === 'gallery';
  $('viewInfo').hidden = mode !== 'character';
  $('importInfo').hidden = mode !== 'import';
  $('importPanel').hidden = mode !== 'import';
  $('copyLink').hidden = mode !== 'character';
  viewer.setActive(mode !== 'gallery');
  document.querySelector(`[data-nav="${mode === 'import' ? 'import' : 'gallery'}"]`)?.classList.add('active');
  if (mode !== 'gallery') viewer.resize();
}

// ======================================================================== gallery

function showGallery() {
  setMode('gallery');
  document.title = 'Character Viewer';
  renderGallery();
}

function renderGallery() {
  const q = $('gSearch').value.trim().toLowerCase();
  const allGames = games();
  if (state.gameFilter && !allGames.includes(state.gameFilter)) state.gameFilter = null;

  const chip = (label, value) => el('button', {
    className: 'chip' + (state.gameFilter === value ? ' active' : ''), textContent: label,
    onclick: () => { state.gameFilter = value; renderGallery(); },
  });
  $('gGames').replaceChildren(...(allGames.length > 1 ? [chip('All games', null), ...allGames.map(g => chip(g, g))] : []));

  const matches = state.catalog.filter(c =>
    (!state.gameFilter || c.game === state.gameFilter) &&
    (!q || c.name.toLowerCase().includes(q) || c.game.toLowerCase().includes(q)));

  const sections = [];
  for (const game of allGames) {
    const chars = matches.filter(c => c.game === game);
    if (!chars.length) continue;
    sections.push(
      el('h2', { className: 'game-title' }, game, el('span', { textContent: `${chars.length} character${chars.length > 1 ? 's' : ''}` })),
      el('div', { className: 'grid' }, ...chars.map(card)));
  }
  $('gList').replaceChildren(...sections);

  const empty = $('gEmpty');
  empty.hidden = sections.length > 0;
  if (state.catalogError) {
    empty.innerHTML = 'No <code>characters.json</code> found yet.<br><br>Run <code>python tools/serve.py</code> locally, or push to GitHub (the workflow builds it).';
  } else if (!state.catalog.length) {
    empty.innerHTML = 'No characters yet. <a href="#/import">Import your first one →</a>';
  } else {
    empty.textContent = 'No character matches your search.';
  }
}

function card(c) {
  const thumb = el('div', { className: 'thumb' });
  if (c.thumbnail) thumb.append(el('img', { src: c.thumbnail, alt: '', loading: 'lazy' }));
  else thumb.textContent = c.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return el('a', { className: 'card', href: '#/c/' + c.id, title: `${c.name} — ${c.game}` },
    thumb,
    el('div', { className: 'meta' }, el('div', { className: 'name', textContent: c.name }), el('div', { className: 'game', textContent: c.game })));
}

$('gSearch').addEventListener('input', renderGallery);

// ======================================================================== character view

async function showCharacter(id, clipName) {
  setMode('character');
  const c = state.catalog.find(x => x.id === id);
  if (!c) {
    viewer.clear();
    $('vName').textContent = 'Not found';
    $('vGame').textContent = id;
    $('vNotes').textContent = '';
    message(`No character "${id}" in characters.json.`);
    return;
  }
  document.title = `${c.name} — ${c.game}`;
  $('vName').textContent = c.name;
  $('vGame').textContent = c.game;
  $('vNotes').textContent = c.notes ?? '';
  const idx = state.catalog.indexOf(c);
  $('prevChar').disabled = idx <= 0;
  $('nextChar').disabled = idx >= state.catalog.length - 1;

  // Same character already shown (only the clip in the URL changed).
  if (state.charId === id && viewer.model) {
    const i = viewer.findClip(clipName);
    if (i >= 0 && i !== viewer.current) viewer.selectClip(i, true);
    return;
  }

  const token = ++state.loadToken;
  state.charId = id;
  viewer.clear();
  message('');
  showLoading(`Loading ${c.name}…` + (c.size ? ` (${formatSize(c.size)})` : ''), 0);
  try {
    const { object, animations } = await loadFromUrl(c.folder, c.model, c.animations ?? [],
      p => token === state.loadToken && showLoading(null, p));
    if (token !== state.loadToken) return;
    viewer.setModel(object, animations);
    viewer.selectClip(viewer.defaultClipIndex(clipName || c.defaultAnimation), true);
    if (!viewer.clips.length) message('This model has no animations.');
  } catch (err) {
    if (token !== state.loadToken) return;
    console.error(err);
    state.charId = null;
    message(`Could not load ${c.model}: ${err.message}`);
  } finally {
    if (token === state.loadToken) showLoading(false);
  }
}

$('prevChar').onclick = () => goRelative(-1);
$('nextChar').onclick = () => goRelative(1);
function goRelative(delta) {
  const i = state.catalog.findIndex(c => c.id === state.charId);
  const next = state.catalog[i + delta];
  if (next) location.hash = '#/c/' + next.id;
}

$('copyLink').onclick = async () => {
  const clip = viewer.clips[viewer.current];
  const url = new URL(location.href);
  url.hash = '#/c/' + state.charId + (clip ? '?clip=' + encodeURIComponent(clip.name) : '');
  try { await navigator.clipboard.writeText(url.href); flash($('copyLink'), 'Copied!'); }
  catch { prompt('Copy this link:', url.href); }
};

// Keep the URL in sync with the selected clip (without reloading).
function syncClipInUrl() {
  if (state.route !== 'character' || !state.charId) return;
  const clip = viewer.clips[viewer.current];
  const hash = '#/c/' + state.charId + (clip ? '?clip=' + encodeURIComponent(clip.name) : '');
  if (location.hash !== hash) history.replaceState(null, '', hash);
}

// ======================================================================== import

function showImport() {
  setMode('import');
  document.title = 'Import — Character Viewer';
  if (state.charId) { state.charId = null; state.loadToken++; viewer.clear(); }
  $('dropHint').hidden = !!viewer.model;
  message('');
  updateImportUI();
}

async function importFiles(files) {
  if (state.route !== 'import') location.hash = '#/import';
  status('');
  state.thumbBlob = null;
  $('iThumb').removeAttribute('src');
  showLoading('Reading files…', null);
  try {
    const { object, animations, sourceName } = await loadFromFiles(files);
    viewer.setModel(object, animations);
    viewer.selectClip(viewer.defaultClipIndex(), true);
    state.imported = { sourceName };
    $('iSource').textContent = `${sourceName} · ${viewer.clips.length} animation${viewer.clips.length === 1 ? '' : 's'}`;
    if (!$('iName').value) $('iName').value = sourceName.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ').trim();
    $('iDefault').replaceChildren(el('option', { value: '', textContent: '(auto: idle or first)' }),
      ...viewer.clips.map(c => el('option', { value: c.name, textContent: c.name })));
    $('iDefault').value = viewer.clips[viewer.current]?.name ?? '';
    $('dropHint').hidden = true;
    await new Promise(r => setTimeout(r, 400)); // let the first frame of the clip render
    await captureThumb();
  } catch (err) {
    console.error(err);
    status(err.message, 'err');
  } finally {
    showLoading(false);
    updateImportUI();
  }
}

function importTarget() {
  const game = $('iGame').value.trim(), name = $('iName').value.trim();
  const gs = slugify(game), ns = slugify(name);
  return { game, name, id: gs && ns ? `${gs}/${ns}` : '' };
}

function updateImportUI() {
  const { id } = importTarget();
  $('iFolder').textContent = 'characters/' + (id || '…') + '/';
  const ready = !!viewer.model && state.route === 'import' && !!id;
  $('iSave').disabled = !ready || !state.localServer;
  $('iZip').disabled = !ready;
  $('iSave').title = state.localServer ? '' : 'Only available when running tools/serve.py locally';
  $('iCapture').disabled = !viewer.model;
}
for (const id of ['iGame', 'iName']) $(id).addEventListener('input', updateImportUI);

async function captureThumb() {
  if (!viewer.model) return;
  state.thumbBlob = await viewer.capture(512);
  const img = $('iThumb');
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(state.thumbBlob);
}
$('iCapture').onclick = captureThumb;

async function buildPackage() {
  const { game, name, id } = importTarget();
  status('Converting to GLB…');
  const glb = new Uint8Array(await viewer.exportGlb());
  if (!state.thumbBlob) await captureThumb();
  const meta = {
    name, game,
    model: 'model.glb',
    thumbnail: 'thumbnail.webp',
    defaultAnimation: $('iDefault').value || undefined,
    notes: $('iNotes').value.trim() || undefined,
    source: state.imported?.sourceName,
    added: new Date().toISOString().slice(0, 10),
  };
  const files = {
    'model.glb': glb,
    'thumbnail.webp': new Uint8Array(await state.thumbBlob.arrayBuffer()),
    'character.json': new TextEncoder().encode(JSON.stringify(meta, null, 2) + '\n'),
  };
  return { id, files, glbSize: glb.byteLength };
}

$('iSave').onclick = () => withBusy(async () => {
  const { id } = importTarget();
  if (state.catalog.some(c => c.id === id) && !confirm(`"${id}" already exists. Replace it?`)) return;
  const pkg = await buildPackage();
  status(`Saving (${formatSize(pkg.glbSize)})…`);
  for (const [file, bytes] of Object.entries(pkg.files)) {
    const res = await fetch('api/file?path=' + encodeURIComponent(`characters/${pkg.id}/${file}`), { method: 'PUT', body: bytes });
    if (!res.ok) throw new Error(`Saving ${file} failed: ${await res.text()}`);
  }
  const res = await fetch('api/rebuild', { method: 'POST' });
  if (!res.ok) throw new Error('Rebuilding characters.json failed: ' + await res.text());
  await loadCatalog();
  status(`Saved to characters/${pkg.id}/ (model ${formatSize(pkg.glbSize)}).\nCommit and push to publish it.`, 'ok');
  const link = el('a', { href: '#/c/' + pkg.id, textContent: 'Open it →' });
  $('iStatus').append('\n', link);
});

$('iZip').onclick = () => withBusy(async () => {
  const pkg = await buildPackage();
  status('Zipping…');
  const entries = {};
  for (const [file, bytes] of Object.entries(pkg.files)) entries[`characters/${pkg.id}/${file}`] = [bytes, { level: 0 }];
  const blob = new Blob([zipSync(entries)], { type: 'application/zip' });
  const a = el('a', { href: URL.createObjectURL(blob), download: pkg.id.replace('/', '--') + '.zip' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  status(`Downloaded (model ${formatSize(pkg.glbSize)}).\nUnzip it into the site folder, then run tools/build_catalog.py (or just push).`, 'ok');
});

async function withBusy(fn) {
  $('iSave').disabled = $('iZip').disabled = true;
  try { await fn(); }
  catch (err) { console.error(err); status(err.message, 'err'); }
  finally { updateImportUI(); }
}

$('iFiles').onchange = e => { if (e.target.files.length) importFiles(e.target.files); e.target.value = ''; };

// Drag & drop anywhere goes to the import page.
let dragDepth = 0;
window.addEventListener('dragenter', e => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  importFiles(e.dataTransfer.files);
});
const hasFiles = e => [...(e.dataTransfer?.types ?? [])].includes('Files');

// ======================================================================== clip list + controls

viewer.onChange = () => { renderClips(); updatePlayButton(); syncClipInUrl(); };
viewer.onTime = updateTime;

function renderClips() {
  const q = $('clipSearch').value.trim().toLowerCase();
  const items = [];
  viewer.clips.forEach((c, i) => {
    if (q && !c.name.toLowerCase().includes(q)) return;
    const li = el('li', { className: i === viewer.current ? 'active' : '', title: c.name, onclick: () => viewer.selectClip(i, true) },
      el('span', { className: 'n', textContent: c.name }), el('span', { className: 'd', textContent: c.duration.toFixed(2) + 's' }));
    li.dataset.index = i;
    items.push(li);
  });
  $('clips').replaceChildren(...items);
  $('clipCount').textContent = viewer.clips.length
    ? `${items.length === viewer.clips.length ? '' : items.length + ' of '}${viewer.clips.length} animations` : 'Animations';
  $('clips').querySelector('.active')?.scrollIntoView({ block: 'nearest' });
}
$('clipSearch').addEventListener('input', renderClips);

function updatePlayButton() { $('bPlay').textContent = viewer.playing ? '⏸' : '▶'; }

let scrubbing = false;
function updateTime() {
  const d = viewer.duration, t = viewer.time;
  if (!scrubbing) $('timeline').value = d ? t / d : 0;
  $('time').textContent = `${t.toFixed(2)} / ${d.toFixed(2)} s · f${Math.round(t * FPS)}`;
}

$('bPlay').onclick = () => viewer.togglePlay();
$('bPrev').onclick = () => viewer.step(-1);
$('bNext').onclick = () => viewer.step(1);
$('timeline').addEventListener('pointerdown', () => { scrubbing = true; });
window.addEventListener('pointerup', () => { scrubbing = false; });
$('timeline').oninput = e => viewer.seek(e.target.value * viewer.duration);
$('speed').oninput = e => { viewer.speed = +e.target.value; $('speedVal').textContent = viewer.speed.toFixed(2) + '×'; };
$('tLoop').onchange = e => viewer.setLoop(e.target.checked);
$('tSkeleton').onchange = e => viewer.setDisplay({ skeleton: e.target.checked });
$('tGrid').onchange = e => viewer.setDisplay({ grid: e.target.checked });
$('tWire').onchange = e => viewer.setDisplay({ wireframe: e.target.checked });

window.addEventListener('keydown', e => {
  if (state.route === 'gallery' || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  if (e.code === 'Space') { e.preventDefault(); viewer.togglePlay(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); viewer.step(-1); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); viewer.step(1); }
  else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
    e.preventDefault();
    const visible = [...$('clips').children].map(li => +li.dataset.index);
    if (!visible.length) return;
    const pos = visible.indexOf(viewer.current);
    const next = pos < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, pos + (e.code === 'ArrowUp' ? -1 : 1)));
    viewer.selectClip(visible[next], viewer.playing || pos < 0);
  } else if (e.code === 'KeyF') viewer.frame();
});

// ======================================================================== helpers

function showLoading(text, progress) {
  if (text === false) { $('loading').hidden = true; return; }
  $('loading').hidden = false;
  if (text) $('loadingText').textContent = text;
  $('loadingBar').parentElement.hidden = progress === null;
  if (typeof progress === 'number') $('loadingBar').style.width = Math.round(progress * 100) + '%';
}
function message(text) { $('stageMsg').hidden = !text; $('stageMsg').textContent = text; }
function status(text, kind = '') { $('iStatus').textContent = text; $('iStatus').className = 'small ' + kind; }
function flash(button, text) { const old = button.textContent; button.textContent = text; setTimeout(() => { button.textContent = old; }, 1200); }
function formatSize(bytes) { return bytes > 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : Math.round(bytes / 1e3) + ' KB'; }

// ======================================================================== start

await Promise.all([loadCatalog(), detectLocalServer()]);
route();
