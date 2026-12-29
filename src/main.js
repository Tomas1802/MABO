import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { invoke, Channel } from '@tauri-apps/api/core';
import { listen, emitTo } from '@tauri-apps/api/event';
import { getCurrentWindow, UserAttentionType } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { THEMES, loadThemeName, saveThemeName, applyChrome } from './themes.js';
import { attachIntegration, jumpToPrompt, lastOutput } from './integration.js';
import { fileLinkProvider } from './links.js';
import { attachCdComplete } from './cdcomplete.js';
import { attachLauncher } from './launcher.js';
import { createDocTab, isMarkdown } from './docview.js';
import { FONTS, DEFAULT_FONT, fontStack, loadFont } from './fonts.js';
import { loadPref, savePref } from './prefs.js';
import { startUpdater } from './updater.js';
import { openSettings } from './settings.js';
import { WebviewWindow, getAllWebviewWindows } from '@tauri-apps/api/webviewWindow';
import { watchAgent } from './agentstate.js';

const win = getCurrentWindow();
const tabsEl = document.getElementById('tabs');
const termsEl = document.getElementById('terms');

const tabs = [];
let active = null;
// Unique across page reloads, so a stale shell's exit event can't close a new tab.
let nextId = (Date.now() % 1_000_000) * 1000;
let themeName = loadThemeName();
let fontName = loadPref('font', (v) => FONTS.includes(v), DEFAULT_FONT);
let fontSize = Number(loadPref('fontSize', (v) => +v >= 8 && +v <= 32, '14'));
let canNotify = false;

const report = (what) => (e) => console.error(`${what} failed`, e);

// ---------- tabs ----------

function renderTab(tab) {
  tab.tabEl.classList.toggle('active', tab === active);
  tab.tabEl.classList.toggle('attention', tab.attention);
  tab.tabEl.classList.toggle('approvable', (tab.attention && tab.approvable) || tab.agent === 'permission');
  for (const s of ['working', 'permission', 'done']) tab.tabEl.classList.toggle(`agent-${s}`, tab.agent === s);
  tab.tabEl.querySelector('.title').textContent = tab.title.replace(/^[^\p{L}\p{N}~\\/.]+\s*/u, '') || tab.title;
  tab.tabEl.querySelector('.status').textContent =
    { working: tab.agentStatus, permission: 'Needs your permission', done: 'Done' }[tab.agent] ?? '';
  tab.tabEl.title = tab.cwd ?? tab.path ?? tab.title;
  const bar = tab.tabEl.querySelector('.progress');
  if (tab.progress === 'none') delete tab.tabEl.dataset.progress;
  else tab.tabEl.dataset.progress = tab.progress;
  bar.style.transform = tab.progress === 'indeterminate' ? '' : `scaleX(${tab.percent / 100})`;
}

function activate(tab) {
  const prev = active;
  active = tab;
  tab.attention = false;
  if (tab.agent === 'done') tab.agent = null; // seen
  if (prev) {
    prev.el.classList.remove('active');
    renderTab(prev);
  }
  tab.el.classList.add('active');
  renderTab(tab);
  tab.show();
}

function makeTabEl(tab) {
  const el = document.createElement('div');
  el.className = 'tab';
  el.innerHTML = '<span class="glyph"></span><span class="dot"></span><span class="spin">✻</span><span class="text"><span class="title"></span><span class="status"></span></span><button class="approve" title="Approve: sends Enter to the agent">✓ Approve</button><button class="close" title="Close (Ctrl+Shift+W)">×</button><span class="progress"></span>';
  el.querySelector('.glyph').textContent = tab.glyph;
  el.addEventListener('pointerdown', (e) => {
    if (e.button === 1) return closeTab(tab);
    if (e.button !== 0 || e.target.closest('button')) return;
    activate(tab);
    // Capture so a drop outside the window still reaches us (tab tear-off).
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (mv) => {
      if (Math.abs(mv.clientY - e.clientY) > 60) return; // heading out: tear-off, not reorder
      reorder(tab, mv.clientX);
    };
    el.onpointerup = async (up) => {
      el.onpointerup = el.onpointermove = null;
      const outside = up.clientX < 0 || up.clientY < 0 || up.clientX > innerWidth || up.clientY > innerHeight;
      const target = outside && (await windowAt(up.screenX, up.screenY).catch(() => null));
      if (target) return mergeInto(target, tab);
      const far = Math.abs(up.clientY - e.clientY) > 60 || up.clientX < 0 || up.clientX > innerWidth;
      if (far && tabs.length > 1) tearOff(tab, up.screenX, up.screenY);
    };
  });
  el.querySelector('.close').addEventListener('click', () => closeTab(tab));
  el.querySelector('.approve').addEventListener('click', () => approve(tab));
  return el;
}

/** Drag-to-reorder: moves `tab` to the slot under pointer x (crossing a neighbour's middle). */
function reorder(tab, x) {
  const others = tabs.filter((t) => t !== tab);
  const at = others.findIndex((t) => {
    const r = t.tabEl.getBoundingClientRect();
    return x < r.left + r.width / 2;
  });
  const to = at < 0 ? others.length : at;
  if (tabs.indexOf(tab) === to) return;
  tabs.splice(tabs.indexOf(tab), 1);
  tabs.splice(to, 0, tab);
  syncOrder(); // CSS order, not a DOM move: moving the element would drop the drag's pointer capture
}

const syncOrder = () => tabs.forEach((t, i) => (t.tabEl.style.order = i));

/** Another MABO window under screen point (x, y), if any. */
async function windowAt(x, y) {
  const px = x * devicePixelRatio; // ponytail: assumes both windows are on monitors with the same scale
  const py = y * devicePixelRatio;
  for (const w of await getAllWebviewWindows()) {
    if (w.label === win.label) continue;
    const [p, s] = await Promise.all([w.outerPosition(), w.outerSize()]);
    if (px >= p.x && px < p.x + s.width && py >= p.y && py < p.y + s.height) return w;
  }
  return null;
}

/** Hands a tab to another window (dropped on it); this window closes when it was its last tab. */
async function mergeInto(w, tab) {
  await emitTo(w.label, 'adopt-tab', tabParams(tab));
  tab.moved = true;
  closeTab(tab);
  w.setFocus().catch(() => {});
}

const tabParams = (tab) => (tab.kind === 'doc' ? { doc: tab.path } : { attach: tab.id, cwd: tab.cwd ?? '', title: tab.title });

/** One-click yes to an agent's permission prompt: Enter picks its highlighted (first) option. */
function approve(tab) {
  invoke('pty_write', { id: tab.id, data: '\r' }).catch(report('approve'));
  tab.attention = false;
  tab.approvable = false;
  renderTab(tab);
}

/** Moves a tab into a new MABO window; a running shell keeps running there. */
function tearOff(tab, x, y) {
  const w = new WebviewWindow(`mabo-${Date.now()}`, {
    url: `index.html?${new URLSearchParams(tabParams(tab))}`,
    title: 'MABO',
    x: Math.max(0, x - 160),
    y: Math.max(0, y - 20),
    width: innerWidth,
    height: innerHeight,
    decorations: false,
  });
  w.once('tauri://error', (e) => report('new window')(e.payload));
  tab.moved = true; // keep its shell alive for the new window
  closeTab(tab);
}

/** @param {string | null} [cwd] folder to start in; defaults to the user's home */
/** @param {string | null} [cwd] @param {number | null} [attach] id of a running terminal to take over (tab moved from another window) */
async function newTab(cwd = null, attach = null, title = null) {
  const id = attach ?? nextId++;
  const el = document.createElement('div');
  el.className = 'term-host';
  termsEl.append(el);

  const term = new Terminal({
    fontFamily: fontStack(fontName),
    fontSize,
    lineHeight: 1.15,
    cursorBlink: true,
    cursorStyle: 'bar',
    scrollback: 10000,
    allowProposedApi: true,
    theme: THEMES[themeName],
    overviewRuler: { width: 8 },
    // OSC 8 hyperlinks (Claude Code prints file:// links this way).
    linkHandler: {
      allowNonHttpProtocols: true,
      activate: (e, uri) => {
        if (/^file:/i.test(uri)) pathMenu(e, decodeURIComponent(uri.replace(/^file:\/\/\/?/i, '')).replace(/\//g, '\\'));
        else if (/^(https?|mailto):/i.test(uri)) openUrl(uri).catch(report('open url'));
      },
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => openUrl(uri).catch(report('open url'))));
  term.open(el);
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    term.loadAddon(gl);
  } catch (e) {
    report('webgl (falling back to DOM renderer)')(e);
  }

  const tab = {
    kind: 'term', id, term, fit, el, glyph: '❯', title: title || 'New Terminal', cwd: cwd || null,
    show() {
      fit.fit();
      if (tab.launcher?.input.isConnected) tab.launcher.input.focus();
      else term.focus();
    },
    dispose() {
      if (!this.moved) invoke('pty_kill', { id }).catch(() => {});
      term.dispose();
    },
  };
  addTab(tab, false);

  term.registerLinkProvider(fileLinkProvider(term, () => tab.cwd, (path, e) => pathMenu(e, path)));
  attachIntegration(tab, {
    onNotify,
    onProgress,
    onCwd: (t) => {
      renderTab(t);
      t.launcher?.update();
    },
  });
  attachCdComplete(tab, showMenu);
  watchAgent(tab, onAgent);
  if (attach == null) tab.launcher = attachLauncher(tab, (data) => invoke('pty_write', { id, data }).catch(report('launcher')));
  term.attachCustomKeyEventHandler((e) => handleKey(e, tab));
  term.onData((data) => invoke('pty_write', { id, data }).catch(() => {}));
  term.onResize(({ cols, rows }) => invoke('pty_resize', { id, cols, rows }).catch(() => {}));
  term.onTitleChange((title) => {
    tab.title = !title || title === '~' ? 'New Terminal' : title;
    renderTab(tab);
  });

  activate(tab);
  const onData = new Channel();
  onData.onmessage = (data) => tab.moved || term.write(data);
  try {
    if (attach != null) {
      await invoke('pty_attach', { id, onData });
      await invoke('pty_resize', { id, cols: term.cols, rows: term.rows });
    } else {
      await invoke('pty_spawn', { id, cols: term.cols, rows: term.rows, cwd, onData });
    }
  } catch (e) {
    term.write(`\x1b[31mFailed to start shell: ${e}\x1b[0m\r\n`);
  }
}

/** Registers a tab; `besideActive` inserts it right after the current tab instead of at the end. */
function addTab(tab, besideActive) {
  Object.assign(tab, { attention: false, progress: 'none', percent: 0 });
  tab.tabEl = makeTabEl(tab);
  const at = besideActive && active ? tabs.indexOf(active) + 1 : tabs.length;
  tabsEl.insertBefore(tab.tabEl, tabs[at]?.tabEl ?? null);
  tabs.splice(at, 0, tab);
  syncOrder();
}

function openPath(path) {
  if (!isMarkdown(path)) {
    revealItemInDir(path).catch(report('reveal'));
    return;
  }
  const existing = tabs.find((t) => t.kind === 'doc' && t.path.toLowerCase() === path.toLowerCase());
  if (existing) return activate(existing);
  const tab = createDocTab(path, openPath);
  termsEl.append(tab.el);
  addTab(tab, true);
  activate(tab);
}

const CODE_EXT = new Set((
  "js mjs cjs ts tsx jsx mts cts vue svelte astro py pyi ipynb cs csx fs vb java kt kts scala groovy gradle go rs " +
  "c h cpp cc cxx hpp hh m mm swift dart rb php pl lua r jl ex exs erl clj hs elm zig nim sql graphql gql proto " +
  "sh bash zsh fish ps1 psm1 psd1 bat cmd json jsonc json5 yaml yml toml ini cfg conf env properties xml xsd xaml " +
  "csproj fsproj vbproj sln props targets html htm css scss sass less md mdx rst txt log csv tsv lock " +
  "dockerfile makefile cmake tf tfvars hcl editorconfig gitignore gitattributes"
).split(" "));
const BROWSER_EXT = new Set("pdf html htm svg png jpg jpeg gif webp avif bmp ico mp4 webm mp3 wav ogg json xml txt".split(" "));
const OFFICE_EXT = new Set("doc docx docm dot dotx rtf odt xls xlsx xlsm xlsb csv ods ppt pptx pptm pps ppsx odp vsd vsdx one".split(" "));
const IN_DRIVE = /[\\/](My Drive|Shared drives|Mi unidad|Unidades compartidas|Google Drive)[\\/]/i;

/** Menu entries for a path, by kind and extension. */
function pathActions(path, dir) {
  const name = path.split(/[\\/]/).pop();
  const ext = (name.includes(".") ? name.split(".").pop() : name).toLowerCase();
  const open = (how) => () => invoke("open_with", { path, how }).catch(report("open with " + how));
  const copy = ["Copy path", () => invoke("clipboard_copy", { text: path }).catch(report("copy"))];
  if (dir) {
    return [copy, ["Open in new tab", () => newTab(path)], ["Open in VS Code", open("vscode")], ["Open in Explorer", open("default")]];
  }
  return [
    copy,
    isMarkdown(path) && ["Open in tab", () => openPath(path)],
    BROWSER_EXT.has(ext) && ["Open in browser", open("browser")],
    CODE_EXT.has(ext) && ["Open in VS Code", open("vscode")],
    OFFICE_EXT.has(ext) && IN_DRIVE.test(path) &&
      ["Open in Drive", () => openUrl("https://drive.google.com/drive/search?q=" + encodeURIComponent(name)).catch(report("drive"))],
    ["Open with default app", open("default")],
    ["Show in Explorer", () => revealItemInDir(path).catch(report("reveal"))],
  ].filter(Boolean);
}

/** Click on a path: small menu of what to do with it. */
async function pathMenu(e, path) {
  const dir = await invoke("is_dir", { path }).catch(() => false);
  showMenu(e.clientX, e.clientY, pathActions(path, dir));
}

/** Popup menu at (x, y); items are [label, run]. Replaces any open menu. Dispatch "close" on it to close. */
function showMenu(x, y, items) {
  document.querySelector(".ctx-menu")?.dispatchEvent(new Event("close"));
  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  for (const [label, run] of items) {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => { close(); active?.term?.focus(); run(); };
    menu.append(b);
  }
  // Keyboard: Up/Down highlight, Enter/Tab pick the highlighted item. Returns true if handled.
  const btns = [...menu.children];
  let sel = -1;
  menu.nav = (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      const d = ev.key === "ArrowDown" ? 1 : -1;
      sel = sel < 0 ? (d > 0 ? 0 : btns.length - 1) : (sel + d + btns.length) % btns.length;
      btns.forEach((b, i) => b.classList.toggle("sel", i === sel));
      btns[sel].scrollIntoView({ block: "nearest" });
      return true;
    }
    if ((ev.key === "Enter" || ev.key === "Tab") && sel >= 0) {
      btns[sel].click();
      return true;
    }
    return false;
  };
  document.body.append(menu);
  const { innerWidth: w, innerHeight: h } = window;
  menu.style.left = Math.max(4, Math.min(x, w - menu.offsetWidth - 4)) + "px";
  menu.style.top = Math.max(4, Math.min(y, h - menu.offsetHeight - 4)) + "px";
  const onDown = (ev) => { if (!menu.contains(ev.target)) close(); };
  const onKey = (ev) => { if (ev.key === "Escape") close(); };
  function close() {
    menu.remove();
    removeEventListener("mousedown", onDown, true);
    removeEventListener("keydown", onKey, true);
    removeEventListener("blur", close);
  }
  menu.addEventListener("close", close);
  setTimeout(() => {
    addEventListener("mousedown", onDown, true);
    addEventListener("keydown", onKey, true);
    addEventListener("blur", close);
  });
  return menu;
}

function closeTab(tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  tab.dispose();
  tab.el.remove();
  tab.tabEl.remove();
  if (!tabs.length) return void win.close();
  if (tab === active) activate(tabs[Math.min(i, tabs.length - 1)]);
  syncTaskbar();
}

function cycle(dir) {
  const i = tabs.indexOf(active);
  activate(tabs[(i + dir + tabs.length) % tabs.length]);
}

function nextAttention() {
  const i = tabs.indexOf(active);
  const order = [...tabs.slice(i + 1), ...tabs.slice(0, i)];
  const tab = order.find((t) => t.attention);
  if (tab) activate(tab);
}

// ---------- agent signals ----------

function onNotify(tab, title, body) {
  const focused = document.hasFocus();
  if (tab === active && focused) return;
  tab.attention = true;
  tab.approvable = /permission|approv|allow/i.test(`${title ?? ''} ${body ?? ''}`);
  renderTab(tab);
  if (focused) return;
  win.requestUserAttention(UserAttentionType.Informational).catch(() => {});
  // The bell only badges; real notifications (OSC 9/777/99) also toast.
  if (body != null && canNotify) sendNotification({ title: title || tab.title, body: body || 'Needs your attention' });
}

/** Claude state from its screen: working (orange ✻), permission (orange blink), done (green until seen). */
function onAgent(tab, { working, permission, status }) {
  const prev = tab.agent;
  const watching = tab === active && document.hasFocus();
  if (permission) tab.agent = 'permission';
  else if (working) tab.agent = 'working';
  else if (prev === 'working' || prev === 'permission') tab.agent = watching ? null : 'done';
  tab.agentStatus = status;
  renderTab(tab);
  const arrived = tab.agent !== prev && (tab.agent === 'permission' || tab.agent === 'done');
  if (arrived && !document.hasFocus()) win.requestUserAttention(UserAttentionType.Informational).catch(() => {});
}

function onProgress(tab, state, percent) {
  tab.progress = state;
  tab.percent = percent;
  renderTab(tab);
  syncTaskbar();
}

const RANK = { none: 0, normal: 1, indeterminate: 2, paused: 3, error: 4 };

function syncTaskbar() {
  // Taskbar shows the most severe progress across all tabs.
  const worst = tabs.reduce((a, t) => (RANK[t.progress] > RANK[a.progress] ? t : a), { progress: 'none', percent: 0 });
  win.setProgressBar({ status: worst.progress, progress: Math.round(worst.percent) }).catch(() => {});
}

// ---------- clipboard & keys ----------

const quote = (p) => (/\s/.test(p) ? `"${p}"` : p);

async function paste(tab) {
  try {
    const r = await invoke('clipboard_paste');
    if (r.kind === 'text') tab.term.paste(r.text);
    else if (r.kind === 'paths') tab.term.paste(r.paths.map(quote).join(' '));
  } catch (e) {
    report('paste')(e);
  }
}

const TYPE_CHUNK = 32;
const TYPE_DELAY_MS = 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends clipboard text as if typed: no bracketed-paste markers, newlines as ESC+CR
 * (Shift+Enter), in small timed chunks so agents don't detect it as a paste.
 */
async function typePaste(tab) {
  try {
    const r = await invoke('clipboard_paste');
    if (r.kind !== 'text') return paste(tab);
    const text = r.text.replace(/\r\n?/g, '\n');
    for (let i = 0; i < text.length; i += TYPE_CHUNK) {
      const data = text.slice(i, i + TYPE_CHUNK).replace(/\n/g, '\x1b\r');
      await invoke('pty_write', { id: tab.id, data });
      await sleep(TYPE_DELAY_MS);
    }
  } catch (e) {
    report('type paste')(e);
  }
}

function copy(text) {
  if (text) invoke('clipboard_copy', { text }).catch(report('copy'));
}

function setFontSize(size) {
  fontSize = Math.min(32, Math.max(8, size));
  savePref('fontSize', fontSize);
  for (const t of tabs.filter((t) => t.term)) {
    t.term.options.fontSize = fontSize;
    t.fit.fit();
  }
}

function navAction(e, k, ctrl, tab) {
  return (
    (ctrl && e.shiftKey && k === 't' && (() => newTab(tab.cwd))) ||
    (ctrl && e.shiftKey && k === 'w' && (() => closeTab(tab))) ||
    (ctrl && k === 'tab' && (() => cycle(e.shiftKey ? -1 : 1))) ||
    (ctrl && e.shiftKey && k === 'u' && nextAttention) ||
    (k === 'f11' && toggleFullscreen)
  );
}

function termAction(e, k, ctrl, tab) {
  return (
    (ctrl && e.shiftKey && k === 'arrowup' && (() => jumpToPrompt(tab, -1))) ||
    (ctrl && e.shiftKey && k === 'arrowdown' && (() => jumpToPrompt(tab, 1))) ||
    (ctrl && e.shiftKey && k === 'o' && (() => copy(lastOutput(tab)))) ||
    (ctrl && k === 'c' && (e.shiftKey || tab.term.hasSelection()) && (() => {
      copy(tab.term.getSelection());
      tab.term.clearSelection();
    })) ||
    (ctrl && k === 'v' && (() => (e.shiftKey ? typePaste(tab) : paste(tab)))) ||
    (ctrl && (k === '=' || k === '+') && (() => setFontSize(fontSize + 1))) ||
    (ctrl && k === '-' && (() => setFontSize(fontSize - 1))) ||
    (ctrl && k === '0' && (() => setFontSize(14))) ||
    // ponytail: xterm.js lacks the kitty keyboard protocol; ESC+CR is what Claude Code etc. read as a newline.
    (e.shiftKey && !e.ctrlKey && !e.altKey && k === 'enter' && (() => invoke('pty_write', { id: tab.id, data: '\x1b\r' })))
  );
}

function handleKey(e, tab) {
  if (e.type !== 'keydown') return true;
  if (tab.cdKey?.(e)) { // folder list open: arrows/Enter drive it
    e.preventDefault();
    return false;
  }
  const k = e.key.toLowerCase();
  const ctrl = e.ctrlKey && !e.altKey;
  const action = navAction(e, k, ctrl, tab) || (tab.term && termAction(e, k, ctrl, tab));
  if (!action) return true;
  e.preventDefault();
  action();
  return false;
}

// Doc tabs have no xterm, so their shortcuts come from the document.
document.addEventListener('keydown', (e) => {
  if (active?.kind === 'doc') handleKey(e, active);
});

// ---------- themes ----------

function setTheme(name) {
  themeName = name;
  saveThemeName(name);
  applyChrome(THEMES[name]);
  for (const t of tabs.filter((t) => t.term)) t.term.options.theme = THEMES[name];
}

applyChrome(THEMES[themeName]);

// ---------- fonts ----------

async function setFont(name) {
  fontName = name;
  savePref('font', name);
  await loadFont(name);
  for (const t of tabs.filter((t) => t.term)) {
    t.term.options.fontFamily = fontStack(name);
    t.term.clearTextureAtlas();
    t.fit.fit();
  }
}

document.getElementById('settings-btn').addEventListener('click', () =>
  openSettings({
    themes: THEMES,
    fonts: FONTS,
    theme: themeName,
    font: fontName,
    size: fontSize,
    onTheme: setTheme,
    onFont: (name) => setFont(name),
    onSize: setFontSize,
    onClose: () => active?.show(),
  }),
);

// ---------- window ----------

document.getElementById('new-tab').addEventListener('click', () => newTab(active?.cwd));
document.getElementById('win-min').addEventListener('click', () => win.minimize());
const fullscreenBtn = document.getElementById('fullscreen-btn');
async function toggleFullscreen() {
  const on = !(await win.isFullscreen());
  await win.setFullscreen(on);
  fullscreenBtn.innerHTML = on ? '&#xE73F;' : '&#xE740;'; // BackToWindow : FullScreen
  fullscreenBtn.title = on ? 'Exit full screen (F11)' : 'Full screen (F11)';
}
fullscreenBtn.addEventListener('click', () => toggleFullscreen().catch(report('full screen')));
document.getElementById('win-max').addEventListener('click', () => win.toggleMaximize());
document.getElementById('win-close').addEventListener('click', () => win.close());
document.getElementById('titlebar').addEventListener('dblclick', (e) => {
  if (e.target.hasAttribute('data-tauri-drag-region')) win.toggleMaximize();
});

new ResizeObserver(() => active?.fit?.fit()).observe(termsEl);
window.addEventListener('focus', () => {
  if (active?.attention || active?.agent === 'done') activate(active);
});

// A tab dropped here from another MABO window.
win.listen('adopt-tab', ({ payload: p }) => {
  if (p.doc) openPath(p.doc);
  else newTab(p.cwd || null, Number(p.attach), p.title);
  win.setFocus().catch(() => {});
});

// "Open MABO here" while MABO is already running: new tab in that folder.
listen('open-tab', ({ payload }) => newTab(payload));

listen('pty-exit', ({ payload }) => {
  const tab = tabs.find((t) => t.id === payload);
  if (tab) closeTab(tab);
});

getCurrentWebview().onDragDropEvent(({ payload }) => {
  if (payload.type === 'drop' && active?.term && payload.paths.length) {
    active.term.paste(payload.paths.map(quote).join(' '));
    active.term.focus();
  }
});

(async () => {
  canNotify = (await isPermissionGranted()) || (await requestPermission()) === 'granted';
})().catch(report('notification permission'));

// Windows made by a tab tear-off say what to show in their URL; the first window uses argv.
const start = new URLSearchParams(location.search);
Promise.all([loadFont(fontName), win.label === 'main' ? invoke('initial_cwd') : null])
  .then(([, cwd]) => {
    if (start.has('doc')) return openPath(start.get('doc'));
    if (start.has('attach')) return newTab(start.get('cwd'), Number(start.get('attach')), start.get('title'));
    return newTab(cwd);
  })
  .catch(report('first tab'));
if (win.label === 'main') startUpdater(document.getElementById('update'));
