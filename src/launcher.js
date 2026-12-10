// Start screen on a fresh terminal: shows where you are and a centered input for the first
// command. Below it, suggestions you can walk with Up/Down and take with Enter (Tab fills in):
// recent commands, or folders while typing `cd …`. `cd` runs here and keeps the screen open;
// any other command runs in the terminal and the screen goes away. Esc dismisses it.
import { invoke } from '@tauri-apps/api/core';
import { parseArg } from './cdcomplete.js';

const MAX_ITEMS = 8;
const CD = /^cd\s+(.*)$/i;

/** Home-relative display of a folder, matching the prompt. */
function where(cwd, home) {
  if (!cwd) return '…';
  if (home && cwd.toLowerCase() === home.toLowerCase()) return 'home';
  if (home && cwd.toLowerCase().startsWith(`${home.toLowerCase()}\\`)) return cwd.slice(home.length + 1).replace(/\\/g, '/');
  return cwd;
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
      <label class="cmd"><span>❯</span><input spellcheck="false" placeholder="Type a command · cd to move · ↑↓ suggestions" /></label>
      <div class="suggest"></div>
    </div>`;
  const input = wrap.querySelector('input');
  const whereEl = wrap.querySelector('.where');
  const list = wrap.querySelector('.suggest');

  let history = [];
  let home = null;
  let items = []; // [label, kind, value]
  let sel = -1;
  let seq = 0; // drops stale async folder listings

  const render = () => {
    list.replaceChildren(
      ...items.map(([label, kind], i) => {
        const b = document.createElement('button');
        b.className = `k-${kind}${i === sel ? ' sel' : ''}`; // k- prefix: .cmd is the input box
        b.textContent = label;
        b.onmousedown = (e) => e.preventDefault(); // keep focus in the input
        b.onclick = () => accept(i, true);
        return b;
      }),
    );
    list.children[sel]?.scrollIntoView({ block: 'nearest' });
  };

  async function suggest() {
    const value = input.value;
    const my = ++seq;
    const cd = value.match(CD);
    if (cd && tab.cwd) {
      const { dirPart, base, prefix } = parseArg(cd[1], tab.cwd);
      const names = await invoke('list_dirs', { path: base }).catch(() => []);
      if (my !== seq) return;
      items = [
        ...('..'.startsWith(prefix) ? [['..', 'dir', `${dirPart}..`]] : []),
        ...names.filter((n) => n.toLowerCase().startsWith(prefix)).map((n) => [n, 'dir', `${dirPart}${n}`]),
      ].slice(0, 50);
    } else {
      const q = value.trim().toLowerCase();
      items = history
        .filter((h) => !q || (h.toLowerCase().includes(q) && h.toLowerCase() !== q))
        .slice(0, MAX_ITEMS)
        .map((h) => [h, 'cmd', h]);
    }
    sel = -1;
    render();
  }

  /** Takes suggestion i: a folder fills `cd <path>\`; a command fills in (and runs if `run`). */
  function accept(i, run) {
    const [, kind, value] = items[i];
    if (kind === 'dir') {
      const path = `${value}\\`;
      input.value = `cd ${/\s/.test(path) ? `'${path}'` : path}`;
      suggest();
    } else if (run) submit(value);
    else {
      input.value = value;
      suggest();
    }
    input.focus();
  }

  let pendingCd = null; // { cmd, from } until the next prompt reports the folder
  function submit(cmd) {
    write(`${cmd}\r`);
    if (/^cd(\s|$)/i.test(cmd)) {
      pendingCd = { cmd, from: tab.cwd };
      input.value = ''; // stay: the location line updates when the shell reports the new folder
      suggest();
    } else {
      close();
      tab.term.focus();
    }
  }

  input.addEventListener('input', suggest);
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      sel = sel < 0 ? (d > 0 ? 0 : items.length - 1) : sel + d;
      if (sel >= items.length) sel = 0;
      if (sel < -1) sel = items.length - 1;
      render();
    } else if (e.key === 'Tab' && items.length) {
      e.preventDefault();
      accept(Math.max(sel, 0), false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (sel >= 0) accept(sel, items[sel][1] === 'cmd');
      else if (input.value.trim()) submit(input.value.trim());
    } else if (e.key === 'Escape') {
      if (sel >= 0) {
        sel = -1;
        render();
      } else {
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
    whereEl.classList.toggle('error', !!failed);
    whereEl.textContent = `📁 ${where(tab.cwd, home)}${failed ? `  ·  not found: ${pendingCd.cmd.slice(3).trim()}` : ''}`;
    pendingCd = null;
    whereEl.title = tab.cwd ?? '';
    if (CD.test(input.value)) suggest();
  }
  function close() {
    tab.el.classList.remove('launching');
    wrap.remove();
    tab.launcher = null;
  }

  Promise.all([invoke('shell_history').catch(() => []), invoke('home_dir').catch(() => null)]).then(([h, dir]) => {
    history = h;
    home = dir;
    update();
    suggest();
  });
  tab.el.classList.add('launching');
  tab.el.append(wrap);
  update();
  return { input, update };
}
