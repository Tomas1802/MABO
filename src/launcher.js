// Start screen on a fresh terminal: shows where you are and a centered input for the first
// command, with inline prediction from shell history (→ or Tab accepts, ↑↓ recall). While typing
// `cd` a folder button opens an optional folder picker. `cd` runs here and keeps the screen
// open; any other command runs in the terminal and the screen goes away. Esc dismisses it.
import { invoke } from '@tauri-apps/api/core';
import { parseArg } from './cdcomplete.js';


/** Breadcrumb segments [label, path] for the full path: C: › Users › tparr › … */
export function crumbs(cwd) {
  if (!cwd) return [];
  const [drive, ...parts] = cwd.split('\\').filter(Boolean);
  let path = `${drive}\\`;
  const out = [[drive, path]];
  for (const part of parts) {
    path = path.endsWith('\\') ? path + part : `${path}\\${part}`;
    out.push([part, path]);
  }
  return out;
}

/**
 * @param {{ el: HTMLElement, term: import('@xterm/xterm').Terminal, cwd: string | null }} tab
 * @param {(data: string) => void} write sends input to the tab's shell
 * @returns {{ input: HTMLInputElement, update: () => void }} update re-reads tab.cwd
 */
export function attachLauncher(tab, write) {
  const wrap = document.createElement('div');
  wrap.className = 'launcher';
  wrap.innerHTML = `
    <div class="card">
      <div class="logo">
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <defs><linearGradient id="mabo-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" style="stop-color:var(--accent)"/><stop offset="1" style="stop-color:var(--accent2)"/>
          </linearGradient></defs>
          <rect x="3" y="3" width="58" height="58" rx="15" fill="none" stroke="url(#mabo-g)" stroke-width="2.5"/>
          <path d="M19 23 L30 32 L19 41" fill="none" stroke="url(#mabo-g)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
          <rect class="caret" x="34" y="38" width="14" height="5" rx="2.5"/>
        </svg>
        <span>MABO</span>
      </div>
      <div class="where" title="Current folder"></div>
      <label class="cmd">
        <span>❯</span>
        <span class="field"><span class="ghost"><span class="typed"></span><span class="rest"></span></span><input spellcheck="false" placeholder="Type a command · ↑ history" /></span>
        <button class="folders" title="Browse folders" hidden>📁</button>
      </label>
      <div class="suggest" hidden></div>
    </div>`;
  const input = wrap.querySelector('input');
  const whereEl = wrap.querySelector('.where');
  const list = wrap.querySelector('.suggest');
  const folderBtn = wrap.querySelector('.folders');
  const typedEl = wrap.querySelector('.typed');
  const restEl = wrap.querySelector('.rest');

  let history = [];
  let prediction = ''; // rest of the newest history entry starting with the input

  // ---- inline prediction + history recall ----
  const predict = () => {
    const v = input.value;
    const hit = v && history.find((h) => h.length > v.length && h.toLowerCase().startsWith(v.toLowerCase()));
    prediction = hit ? hit.slice(v.length) : '';
    typedEl.textContent = v;
    restEl.textContent = input.selectionStart === v.length ? prediction : '';
  };
  const acceptPrediction = () => {
    if (!prediction) return false;
    input.value += prediction;
    changed();
    return true;
  };
  let pos = -1; // history recall position; -1 is the user's draft
  let draft = '';
  const recall = (next) => {
    if (next < -1 || next >= history.length) return;
    if (pos === -1) draft = input.value;
    pos = next;
    input.value = pos === -1 ? draft : history[pos];
    changed(false);
  };

  // ---- optional folder picker (cd) ----
  let dirs = []; // [label, path]
  let sel = -1;
  let seq = 0;
  const pickerOpen = () => !list.hidden;
  const renderDirs = () => {
    list.replaceChildren(
      ...dirs.map(([label], i) => {
        const b = document.createElement('button');
        b.className = `k-dir${i === sel ? ' sel' : ''}`; // k- prefix: .cmd is the input box
        b.textContent = label;
        b.onmousedown = (e) => e.preventDefault(); // keep focus in the input
        b.onclick = () => pickDir(i);
        return b;
      }),
    );
    list.children[sel]?.scrollIntoView({ block: 'nearest' });
  };
  async function listDirs() {
    const my = ++seq;
    const { dirPart, base, prefix } = parseArg(input.value.replace(/^cd\s*/i, ''), tab.cwd ?? '');
    const names = await invoke('list_dirs', { path: base }).catch(() => []);
    if (my !== seq) return;
    dirs = [
      ...('..'.startsWith(prefix) ? [['..', `${dirPart}..`]] : []),
      ...names.filter((n) => n.toLowerCase().startsWith(prefix)).map((n) => [n, `${dirPart}${n}`]),
    ];
    sel = -1;
    renderDirs();
  }
  const setPicker = (open) => {
    list.hidden = !open;
    folderBtn.classList.toggle('on', open);
    if (open) listDirs();
  };
  function pickDir(i) {
    const path = `${dirs[i][1]}\\`;
    input.value = `cd ${/\s/.test(path) ? `'${path}'` : path}`;
    changed();
    input.focus();
  }

  /** After any edit: refresh prediction, the folder button, and the open picker. */
  function changed(resetRecall = true) {
    if (resetRecall) pos = -1;
    const isCd = /^cd(\s|$)/i.test(input.value);
    folderBtn.hidden = !isCd || !tab.cwd;
    if (!isCd) setPicker(false);
    else if (pickerOpen()) listDirs();
    predict();
  }

  let pendingCd = null; // { cmd, from } until the next prompt reports the folder
  function submit(cmd) {
    write(`${cmd}\r`);
    history = [cmd, ...history.filter((h) => h !== cmd)];
    if (/^cd(\s|$)/i.test(cmd)) {
      pendingCd = { cmd, from: tab.cwd };
      input.value = ''; // stay: the location line updates when the shell reports the new folder
      setPicker(false);
      changed();
    } else {
      close();
      tab.term.focus();
    }
  }

  folderBtn.onmousedown = (e) => e.preventDefault();
  folderBtn.onclick = () => {
    if (!/\s$/.test(input.value) && !/^cd\s+\S/i.test(input.value)) input.value = 'cd ';
    setPicker(!pickerOpen());
    predict();
  };
  input.addEventListener('input', () => changed());
  input.addEventListener('keyup', predict); // caret moves hide/show the prediction
  input.addEventListener('keydown', (e) => {
    const arrow = e.key === 'ArrowDown' || e.key === 'ArrowUp';
    if (arrow && pickerOpen() && dirs.length) {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      sel = sel < 0 ? (d > 0 ? 0 : dirs.length - 1) : (sel + d + dirs.length) % dirs.length;
      renderDirs();
    } else if (arrow) {
      e.preventDefault();
      recall(pos + (e.key === 'ArrowUp' ? 1 : -1));
    } else if ((e.key === 'ArrowRight' || e.key === 'End') && input.selectionStart === input.value.length) {
      if (acceptPrediction()) e.preventDefault();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (pickerOpen() && sel >= 0) pickDir(sel);
      else acceptPrediction();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (pickerOpen() && sel >= 0) pickDir(sel);
      else if (input.value.trim()) submit(input.value.trim());
    } else if (e.key === 'Escape') {
      if (pickerOpen()) setPicker(false);
      else {
        close();
        tab.term.focus();
      }
    }
  });
  // The terminal stays hidden behind it, so there is one place to type; a click anywhere
  // off the card returns focus to the input.
  wrap.addEventListener('mousedown', (e) => {
    if (!e.target.closest('button, input')) {
      e.preventDefault();
      input.focus();
    }
  });

  function update() {
    // Same folder after a cd that should have moved it: the target wasn't found.
    const failed = pendingCd && pendingCd.from === tab.cwd && !/^cd\s*(\.)?$/i.test(pendingCd.cmd);
    const segs = crumbs(tab.cwd);
    const nodes = segs.flatMap(([label, path], i) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.title = path;
      if (i === segs.length - 1) b.className = 'here';
      else {
        b.onmousedown = (e) => e.preventDefault();
        b.onclick = () => {
          write(`cd -LiteralPath '${path.replace(/'/g, "''")}'\r`);
          input.focus();
        };
      }
      return i ? [Object.assign(document.createElement('i'), { textContent: '›' }), b] : [b];
    });
    if (failed) nodes.push(Object.assign(document.createElement('em'), { textContent: `not found: ${pendingCd.cmd.slice(3).trim()}` }));
    whereEl.replaceChildren(...nodes);
    pendingCd = null;
    if (pickerOpen()) listDirs();
  }
  function close() {
    tab.el.classList.remove('launching');
    wrap.remove();
    tab.launcher = null;
  }

  invoke('shell_history').catch(() => []).then((h) => {
    history = h;
    update();
    changed();
  });
  tab.el.classList.add('launching');
  tab.el.append(wrap);
  update();
  return { input, update };
}
