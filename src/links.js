// File-path links: tokens that exist on disk become clickable; `onOpen` decides what a click does.
// A path broken across lines (soft wrap, or an agent's own hard wrap) is joined back together.
import { invoke } from '@tauri-apps/api/core';

const TOKEN = /[^\s"'`<>|()[\]{},;]+/g;
const MAX_LINES = 3; // ponytail: paths spanning more than 3 rows aren't joined
const looksLikePath = (s) =>
  !s.includes('://') && /\w/.test(s) && (/[\\/]/.test(s) || /\.\w{1,10}(:\d+){0,2}\.?$/.test(s));

/** Tokens of buffer row `y` (0-based) as { y, x, text } with x 0-based. */
function tokens(term, y) {
  const text = term.buffer.active.getLine(y)?.translateToString(true) ?? '';
  return { text, len: text.length, list: [...text.matchAll(TOKEN)].map((m) => ({ y, x: m.index, text: m[0] })) };
}

const START = /[A-Za-z]:[\\/]|~[\\/]|\\\\/g;
const STOP = /["'`<>|]|\s{2}/;
const MAX_WORDS = 8;

/**
 * Paths with spaces on row `y` ("C:\Users\me\My file.txt"): from each drive/home start, cut at a
 * quote or double space, the joins of 2..8 words, longest first. ponytail: one row only, no wrap joining.
 */
export function spacedCandidates(text, y) {
  const groups = [];
  for (const m of text.matchAll(START)) {
    let rest = text.slice(m.index);
    const stop = rest.slice(1).search(STOP);
    if (stop >= 0) rest = rest.slice(0, stop + 1);
    const words = rest.split(' ');
    const parts = [];
    for (let k = Math.min(words.length, MAX_WORDS); k >= 2; k--) {
      const t = words.slice(0, k).join(' ').replace(/[.,;:)\]]+$/, '');
      if (t.includes(' ')) parts.push([{ y, x: m.index, text: t }]);
    }
    if (parts.length) groups.push(parts);
  }
  return groups;
}

/** Pieces a token may continue with: last token of the rows above / first token of the rows below. */
function wrapPieces(term, y, hit, row) {
  const back = [];
  if (hit === row.list[0]) {
    for (let py = y - 1; py >= Math.max(0, y - MAX_LINES + 1); py--) {
      const prev = tokens(term, py);
      const last = prev.list.at(-1);
      if (!last || last.x + last.text.length !== prev.len) break;
      back.unshift(last);
      if (prev.list.length > 1) break;
    }
  }
  const fwd = [];
  if (hit === row.list.at(-1) && hit.x + hit.text.length === row.len) {
    for (let ny = y + 1; ny < y + MAX_LINES; ny++) {
      const next = tokens(term, ny);
      const first = next.list[0];
      if (!first) break;
      fwd.push(first);
      if (next.list.length > 1 || first.x + first.text.length !== next.len) break;
    }
  }
  return { back, fwd };
}

/** Every join of the token with its wrap pieces, longest first, so the fullest existing path wins. */
function candidates(hit, { back, fwd }) {
  const out = [];
  for (let b = 0; b <= back.length; b++) {
    for (let f = fwd.length; f >= 0; f--) {
      const parts = [...back.slice(b), hit, ...fwd.slice(0, f)];
      out.push(parts);
    }
  }
  return out.sort((a, z) => z.length - a.length);
}

export function fileLinkProvider(term, getCwd, onOpen) {
  return {
    async provideLinks(y, callback) {
      const row = tokens(term, y - 1);
      const groups = row.list
        .map((hit) => candidates(hit, wrapPieces(term, y - 1, hit, row)))
        .map((parts) => parts.filter((p) => looksLikePath(p.map((t) => t.text).join(''))))
        .filter((parts) => parts.length)
        .concat(spacedCandidates(row.text, y - 1));
      if (!groups.length) return callback(undefined);
      try {
        const flat = groups.flat();
        const resolved = await invoke('resolve_paths', {
          cwd: getCwd() ?? null,
          candidates: flat.map((p) => p.map((t) => t.text).join('')),
        });
        let i = 0;
        const links = groups.flatMap((parts) => {
          const found = parts.map((p) => [p, resolved[i++]]).find(([, r]) => r);
          if (!found) return [];
          const [p, path] = found;
          const first = p[0];
          const last = p.at(-1);
          return [{
            text: p.map((t) => t.text).join(''),
            range: { start: { x: first.x + 1, y: first.y + 1 }, end: { x: last.x + last.text.length, y: last.y + 1 } },
            activate: (e) => onOpen(path, e),
          }];
        });
        callback(links.length ? links : undefined);
      } catch (e) {
        console.error('resolve_paths failed', e);
        callback(undefined);
      }
    },
  };
}
