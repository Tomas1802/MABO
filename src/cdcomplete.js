// Folder suggestions while typing `cd …` at the MABO prompt: a popup at the cursor lists the
// subfolders (plus ..) matching what's typed; clicking one completes it in the command line.
import { invoke } from '@tauri-apps/api/core';

const CD_LINE = /^❯ cd\s+(.*)$/i; // our prompt's second line; ponytail: plain `cd` only
const BACKSPACE = '\x7f';

/** Splits the typed argument into the folder to list and the name prefix to filter by. */
export function parseArg(raw, cwd) {
  const arg = raw.replace(/^['"]|['"]$/g, '');
  const cut = Math.max(arg.lastIndexOf('\\'), arg.lastIndexOf('/')) + 1;
  const dirPart = arg.slice(0, cut);
  const base = /^[a-z]:/i.test(dirPart) ? dirPart : `${cwd.replace(/\\$/, '')}\\${dirPart}`;
  return { arg, dirPart, base, prefix: arg.slice(cut).toLowerCase() };
}

/**
 * @param {{ id: number, term: import('@xterm/xterm').Terminal, el: HTMLElement, cwd: string | null }} tab
 * @param {(x: number, y: number, items: [string, () => void][]) => HTMLElement} showMenu
 */
export function attachCdComplete(tab, showMenu) {
  const { term } = tab;
  let menu = null;
  let shown = ''; // key of what the open menu shows, to skip redundant redraws

  const close = () => {
    menu?.dispatchEvent(new Event('close'));
    menu = null;
    shown = '';
  };

  const write = (data) => invoke('pty_write', { id: tab.id, data }).catch(() => {});
  tab.cdKey = (e) => !!menu?.isConnected && menu.nav(e);

  async function update() {
    const buf = term.buffer.active;
    const line = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(false).slice(0, buf.cursorX) ?? '';
    const m = tab.cwd && line.match(CD_LINE);
    if (!m) return close();
    const raw = m[1];
    const { dirPart, base, prefix } = parseArg(raw, tab.cwd);
    const key = `${base}|${prefix}`;
    if (key === shown && menu?.isConnected) return;
    shown = key;
    const names = await invoke('list_dirs', { path: base }).catch(() => []);
    if (shown !== key) return; // typed on while listing
    const pick = (name) => () => {
      const next = `${dirPart}${name}\\`;
      write(BACKSPACE.repeat(raw.length) + (/\s/.test(next) ? `'${next}'` : next));
    };
    const items = [
      ...('..'.startsWith(prefix) ? [['..', pick('..')]] : []),
      ...names.filter((n) => n.toLowerCase().startsWith(prefix)).map((n) => [`📁  ${n}`, pick(n)]),
    ];
    if (!items.length) return close();
    const screen = tab.el.querySelector('.xterm-screen').getBoundingClientRect();
    const cellW = screen.width / term.cols;
    const cellH = screen.height / term.rows;
    menu = showMenu(screen.left + buf.cursorX * cellW, screen.top + (buf.cursorY + 1) * cellH + 2, items);
  }

  term.onWriteParsed(() => {
    if (tab.el.classList.contains('active')) update();
  });
  term.onKey(({ domEvent }) => {
    if (domEvent.key === 'Enter') close();
  });
}
