// Settings panel: theme, font and font size. Changes apply live; Esc or a click outside closes.
import { fontStack } from './fonts.js';

const SAMPLE = '❯ cd ~/projects  0O 1lI {}';
const SWATCH_KEYS = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'];

/**
 * @param {{
 *   themes: Record<string, any>, fonts: string[], theme: string, font: string, size: number,
 *   onTheme: (name: string) => void, onFont: (name: string) => void, onSize: (size: number) => void,
 * }} o
 */
export function openSettings(o) {
  document.getElementById('settings')?.remove();
  const dlg = document.createElement('dialog');
  dlg.id = 'settings';
  dlg.innerHTML = `
    <header><h2>Settings</h2><button class="x" title="Close (Esc)">&#xE8BB;</button></header>
    <section><h3>Theme</h3><div class="themes"></div></section>
    <section>
      <h3>Font <span class="size"><button data-d="-1">−</button><b></b><button data-d="1">+</button></span></h3>
      <div class="fonts"></div>
    </section>`;

  const themesEl = dlg.querySelector('.themes');
  for (const [name, th] of Object.entries(o.themes)) {
    const card = document.createElement('button');
    card.className = 'theme-card';
    card.dataset.name = name;
    card.style.background = th.background;
    card.style.color = th.foreground;
    card.innerHTML = `<span class="dots">${SWATCH_KEYS.map((k) => `<i style="background:${th[k]}"></i>`).join('')}</span><span></span>`;
    card.lastChild.textContent = name;
    card.onclick = () => {
      o.onTheme(name);
      mark(themesEl, name);
    };
    themesEl.append(card);
  }

  const fontsEl = dlg.querySelector('.fonts');
  for (const name of o.fonts) {
    const row = document.createElement('button');
    row.className = 'font-row';
    row.dataset.name = name;
    row.innerHTML = '<span class="name"></span><span class="sample"></span>';
    row.firstChild.textContent = name;
    row.lastChild.textContent = SAMPLE;
    row.lastChild.style.fontFamily = fontStack(name);
    row.onclick = () => {
      o.onFont(name);
      mark(fontsEl, name);
    };
    fontsEl.append(row);
  }

  let size = o.size;
  const sizeEl = dlg.querySelector('.size b');
  sizeEl.textContent = size;
  for (const b of dlg.querySelectorAll('.size button')) {
    b.onclick = () => {
      size = Math.min(32, Math.max(8, size + Number(b.dataset.d)));
      sizeEl.textContent = size;
      o.onSize(size);
    };
  }

  mark(themesEl, o.theme);
  mark(fontsEl, o.font);
  dlg.querySelector('.x').onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => e.target === dlg && dlg.close()); // backdrop
  dlg.addEventListener('close', () => {
    dlg.remove();
    o.onClose?.();
  });
  document.body.append(dlg);
  dlg.showModal();
  dlg.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}

function mark(list, name) {
  for (const el of list.children) el.classList.toggle('selected', el.dataset.name === name);
}
