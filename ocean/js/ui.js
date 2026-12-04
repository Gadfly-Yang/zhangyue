// 海 · 万象 —— 页面外壳：开机、提示、触屏摇杆、设置与说明。
// The renderer (main.js) owns WebGPU and the camera; this module owns everything around the canvas.

const $ = (id) => document.getElementById(id);

const COARSE = matchMedia('(pointer: coarse)').matches ||
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
document.body.classList.add(COARSE ? 'coarse' : 'fine');

/** Driving state the renderer reads every frame. */
export const input = { fwd: 0, side: 0, up: 0, auto: true };

/** Hooks the renderer installs once it has built its UI. */
export const hooks = { reset: null, togglePanel: null };

let toastTimer = 0;
export function toast(text, ms = 2000) {
  const el = $('toast');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------------------------------------------------------------- boot / error
export function setBootMsg(text) {
  const el = $('bootMsg');
  if (el) el.textContent = text;
}

export function bootReady() {
  const boot = $('boot');
  if (!boot) return;
  boot.classList.add('done');
  setTimeout(() => { boot.style.display = 'none'; }, 900);
  showHint();
}

export function bootError(message) {
  const boot = $('boot');
  if (boot) { boot.style.display = 'none'; }
  document.body.classList.add('failed');
  const err = $('err');
  const msg = $('errMsg');
  if (message && msg) msg.textContent = message;
  if (err) err.hidden = false;
}

// ---------------------------------------------------------------- hint
const HINTS = COARSE
  ? '单指拖动环视 · 左下摇杆移动 · 右侧升降'
  : '点击画面锁定鼠标环视 · WASD 移动 · 空格上升 · H 调参';
let hintTimer = 0;
export function showHint(text = HINTS, ms = 7000) {
  const el = $('hint');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------------------------------------------------------------- settings / help
const panel = $('panel');
const help = $('help');

export function togglePanel(force) {
  const show = force === undefined ? panel.classList.contains('hidden') : force;
  panel.classList.toggle('hidden', !show);
  document.body.classList.toggle('panel-open', show);
  if (show) closeHelp();
}
export function closePanel() {
  panel.classList.add('hidden');
  document.body.classList.remove('panel-open');
}
export function closeHelp() { help.classList.add('hidden'); }
export function toggleHelp(force) {
  const show = force === undefined ? help.classList.contains('hidden') : force;
  help.classList.toggle('hidden', !show);
  if (show) closePanel();
}
hooks.togglePanel = togglePanel;

$('bSet').onclick = () => togglePanel();
$('bPanelClose').onclick = () => closePanel();
$('bInfo').onclick = () => toggleHelp();
$('bHelpClose').onclick = () => closeHelp();
$('bReset').onclick = () => hooks.reset && hooks.reset();
$('bRetry').onclick = () => location.reload();
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePanel(); closeHelp(); }
});

// A tap on the sea itself dismisses whatever is floating over it.
$('c').addEventListener('pointerdown', () => { closePanel(); closeHelp(); }, { capture: true });

// ---------------------------------------------------------------- auto roam
const bAuto = $('bAuto');
export function setAuto(on, quiet) {
  input.auto = on;
  bAuto.classList.toggle('on', on);
  bAuto.textContent = on ? '▶' : 'Ⅱ';
  if (!quiet) toast(on ? '自动漫游已开启' : '自动漫游已暂停');
}
bAuto.onclick = () => setAuto(!input.auto);
setAuto(true, true);

/** Called when the visitor takes the camera into their own hands. */
export function pauseAuto() { if (input.auto) setAuto(false, true); }

// ---------------------------------------------------------------- altitude buttons
for (const [id, dir] of [['bUp', 1], ['bDown', -1]]) {
  const el = $(id);
  const down = (e) => {
    e.preventDefault();
    input.up = dir;
    el.classList.add('held');
    try { el.setPointerCapture(e.pointerId); } catch { /* synthetic or already gone */ }
  };
  const up = () => { input.up = 0; el.classList.remove('held'); };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ---------------------------------------------------------------- thumbstick
const pad = $('pad');
const stick = $('stick');
const knob = $('knob');
if (COARSE) pad.hidden = false;

let padPointer = null;
const MAX_TRAVEL = () => (stick.clientWidth - knob.offsetWidth) / 2;

function applyPad(e) {
  const r = stick.getBoundingClientRect();
  let dx = e.clientX - (r.left + r.width / 2);
  let dy = e.clientY - (r.top + r.height / 2);
  const max = MAX_TRAVEL();
  const len = Math.hypot(dx, dy);
  if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
  knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
  input.side = dx / max;
  input.fwd = -dy / max;
}

function releasePad() {
  padPointer = null;
  input.side = 0; input.fwd = 0;
  knob.style.transform = '';
}

stick.addEventListener('pointerdown', (e) => {
  if (padPointer !== null) return;
  e.preventDefault();
  padPointer = e.pointerId;
  try { stick.setPointerCapture(e.pointerId); } catch { /* synthetic or already gone */ }
  pauseAuto();
  applyPad(e);
});
stick.addEventListener('pointermove', (e) => { if (e.pointerId === padPointer) applyPad(e); });
stick.addEventListener('pointerup', releasePad);
stick.addEventListener('pointercancel', releasePad);
stick.addEventListener('lostpointercapture', releasePad);
stick.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------------------------------------------------------- stats readout
export function setStat(text) {
  const el = $('fps');
  if (el) el.textContent = text;
}

export { COARSE };
