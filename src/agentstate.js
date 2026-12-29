// Agent status read from what the agent draws, so it works with no hooks or notification settings.
// Claude's orange spinner line ("✻ Crunching… (12s · ↓ 3.1k tokens · esc to interrupt)") means it is
// working; a "Do you want to…" menu with "❯ 1." means it waits for permission.
// ponytail: Claude Code's wording; other agents only get the bell/OSC attention signals.

const SPINNER = /^\s*[·✢✳✶✻✽*]\s+([^\s…]+…)\s*(?:\((.*?)\))?/;
const PERMISSION = /Do you want to|Would you like to/;
const MENU = /❯\s*1\.\s/;
const SCAN_MS = 400;

/** @param {string[]} lines @returns {{ working: boolean, permission: boolean, status: string | null }} */
export function scanScreen(lines) {
  let status = null;
  for (const line of lines) {
    const m = line.match(SPINNER);
    if (m) status = [m[1], m[2]?.replace(/\s*·?\s*esc to interrupt/i, '').trim()].filter(Boolean).join(' ');
  }
  const text = lines.join('\n');
  return { working: status != null, permission: PERMISSION.test(text) && MENU.test(text), status };
}

/** Rescans the bottom screen of `tab.term` after output settles; calls `onChange(tab, state)` on change. */
export function watchAgent(tab, onChange) {
  let timer = 0;
  let last = '';
  const scan = () => {
    timer = 0;
    const b = tab.term.buffer.active;
    const lines = [];
    for (let y = b.baseY; y < b.baseY + tab.term.rows; y++) lines.push(b.getLine(y)?.translateToString(true) ?? '');
    const state = scanScreen(lines);
    const key = JSON.stringify(state);
    if (key === last) return;
    last = key;
    onChange(tab, state);
  };
  tab.term.onWriteParsed(() => {
    timer ||= setTimeout(scan, SCAN_MS);
  });
}
