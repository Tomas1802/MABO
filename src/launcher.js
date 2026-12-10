// Start screen on a fresh terminal: a centered input for the first command (Up/Down walk the
// shell's command history). It goes away once a command runs or on Esc.
import { invoke } from '@tauri-apps/api/core';

/**
 * @param {{ el: HTMLElement, term: import('@xterm/xterm').Terminal, cwd: string | null }} tab
 * @param {(data: string) => void} write sends input to the tab's shell
 * @returns {HTMLInputElement} the input, for focusing when the tab is shown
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
      <label class="cmd"><span>❯</span><input spellcheck="false" placeholder="Type your first command…   ↑ history" /></label>
    </div>`;
  const input = wrap.querySelector('input');

  const run = (cmd) => {
    close();
    write(`${cmd}\r`);
    tab.term.focus();
  };

  // Up/Down walk recent commands, newest first; -1 is the user's own draft.
  let history = [];
  let pos = -1;
  let draft = '';
  invoke('shell_history').then((h) => (history = h)).catch(() => {});
  const recall = (next) => {
    if (next < -1 || next >= history.length) return;
    if (pos === -1) draft = input.value;
    pos = next;
    input.value = pos === -1 ? draft : history[pos];
    input.setSelectionRange(input.value.length, input.value.length);
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      recall(pos + (e.key === 'ArrowUp' ? 1 : -1));
    } else if (e.key === 'Enter' && input.value.trim()) run(input.value);
    else if (e.key === 'Escape') {
      close();
      tab.term.focus();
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
  function close() {
    tab.el.classList.remove('launching');
    wrap.remove();
  }
  tab.el.classList.add('launching');
  tab.el.append(wrap);
  return input;
}
