import { loadPref, savePref } from './prefs.js';

// Each theme is an xterm ITheme; the window chrome derives its colors from it.
const t = (bg, fg, sel, cursor, n, b = n) => ({
  background: bg,
  foreground: fg,
  cursor,
  cursorAccent: bg,
  selectionBackground: sel,
  overviewRulerBorder: bg, // hide the ruler's light edge line
  black: n[0], red: n[1], green: n[2], yellow: n[3],
  blue: n[4], magenta: n[5], cyan: n[6], white: n[7],
  brightBlack: b[8] ?? n[8], brightRed: b[1], brightGreen: b[2], brightYellow: b[3],
  brightBlue: b[4], brightMagenta: b[5], brightCyan: b[6], brightWhite: b[7],
});

const brights = (n, black, white) => [...n.slice(0, 7), white, black];

const tokyo = ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6', '#414868'];
const mocha = ['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#bac2de', '#585b70'];
const dracula = ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2', '#6272a4'];
const draculaB = ['#21222c', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff', '#6272a4'];
const nord = ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0', '#4c566a'];
const gruv = ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984', '#928374'];
const gruvB = ['#282828', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2', '#928374'];
const onedark = ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf', '#5c6370'];
const rose = ['#26233a', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4', '#6e6a86'];
const solar = ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#002b36'];
const solarB = ['#073642', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3', '#002b36'];
const gh = ['#24292f', '#cf222e', '#116329', '#4d2d00', '#0969da', '#8250df', '#1b7c83', '#6e7781', '#57606a'];
const ghB = ['#24292f', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f', '#57606a'];
const monokai = ['#272822', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2', '#75715e'];
const ayu = ['#11151c', '#ea6c73', '#7fd962', '#f9af4f', '#53bdfa', '#cda1fa', '#90e1c6', '#c7c7c7', '#686868'];
const kana = ['#16161d', '#c34043', '#76946a', '#c0a36e', '#7e9cd8', '#957fb8', '#6a9589', '#c8c093', '#727169'];
const kanaB = ['#16161d', '#e82424', '#98bb6c', '#e6c384', '#7fb4ca', '#938aa9', '#7aa89f', '#dcd7ba', '#727169'];
const forest = ['#343f44', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#d3c6aa', '#859289'];
const owl = ['#011627', '#ef5350', '#22da6e', '#c5e478', '#82aaff', '#c792ea', '#21c7a8', '#ffffff', '#575656'];
const owlB = ['#011627', '#ef5350', '#22da6e', '#ffeb95', '#82aaff', '#c792ea', '#7fdbca', '#ffffff', '#575656'];
const synth = ['#262335', '#fe4450', '#72f1b8', '#fede5d', '#03edf9', '#ff7edb', '#03edf9', '#ffffff', '#614d85'];
const latte = ['#5c5f77', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#acb0be', '#6c6f85'];
// NES-style primaries.
const nes = ['#000000', '#f83800', '#00b800', '#f8b800', '#0078f8', '#d800cc', '#00e8d8', '#bcbcbc', '#7c7c7c'];
const nesB = ['#000000', '#f87858', '#58d854', '#fce0a8', '#6888fc', '#f878f8', '#58f898', '#fcfcfc', '#7c7c7c'];
// Four-shade handheld LCD.
const gb = ['#0f380f', '#306230', '#306230', '#0f380f', '#0f380f', '#306230', '#306230', '#8bac0f', '#306230'];
const amber = ['#1a1000', '#ff8c00', '#ffb000', '#ffcc33', '#e6a000', '#ff9933', '#ffc04d', '#ffb000', '#805800'];
const phosphor = ['#001400', '#00cc44', '#33ff33', '#99ff66', '#00ff99', '#66ff66', '#33ffcc', '#33ff33', '#1a661a'];

export const THEMES = {
  'Tokyo Night': t('#1a1b26', '#c0caf5', '#33467c', '#c0caf5', tokyo, brights(tokyo, '#414868', '#c0caf5')),
  'Catppuccin Mocha': t('#1e1e2e', '#cdd6f4', '#585b70', '#f5e0dc', mocha, brights(mocha, '#585b70', '#a6adc8')),
  Dracula: t('#282a36', '#f8f8f2', '#44475a', '#f8f8f2', dracula, draculaB),
  Nord: t('#2e3440', '#d8dee9', '#434c5e', '#d8dee9', nord, brights(nord, '#4c566a', '#eceff4')),
  'Gruvbox Dark': t('#282828', '#ebdbb2', '#504945', '#ebdbb2', gruv, gruvB),
  'One Dark': t('#282c34', '#abb2bf', '#3e4451', '#528bff', onedark, brights(onedark, '#5c6370', '#ffffff')),
  'Rosé Pine': t('#191724', '#e0def4', '#403d52', '#524f67', rose, brights(rose, '#6e6a86', '#e0def4')),
  'Solarized Light': t('#fdf6e3', '#657b83', '#eee8d5', '#586e75', solar, solarB),
  'GitHub Light': t('#ffffff', '#24292f', '#b6e3ff', '#0969da', gh, ghB),
  Monokai: t('#272822', '#f8f8f2', '#49483e', '#f8f8f0', monokai, brights(monokai, '#75715e', '#f9f8f5')),
  'Ayu Dark': t('#0b0e14', '#bfbdb6', '#273747', '#e6b450', ayu, brights(ayu, '#686868', '#ffffff')),
  Kanagawa: t('#1f1f28', '#dcd7ba', '#2d4f67', '#c8c093', kana, kanaB),
  Everforest: t('#2d353b', '#d3c6aa', '#475258', '#d3c6aa', forest, brights(forest, '#859289', '#fdf6e3')),
  'Night Owl': t('#011627', '#d6deeb', '#1d3b53', '#80a4c2', owl, owlB),
  'Synthwave 84': t('#262335', '#ffffff', '#463465', '#ff7edb', synth, brights(synth, '#614d85', '#ffffff')),
  'Catppuccin Latte': t('#eff1f5', '#4c4f69', '#acb0be', '#dc8a78', latte, brights(latte, '#6c6f85', '#bcc0cc')),
  '8-Bit Arcade': t('#14102b', '#fcfcfc', '#3c1e7c', '#f8b800', nes, nesB),
  'Game Boy': t('#9bbc0f', '#0f380f', '#8bac0f', '#306230', gb, gb),
  'Amber CRT': t('#1a1000', '#ffb000', '#4d3300', '#ffb000', amber, brights(amber, '#805800', '#ffd27f')),
  'Green Phosphor': t('#001400', '#33ff33', '#0a4d0a', '#33ff33', phosphor, brights(phosphor, '#1a661a', '#ccffcc')),
};

export const loadThemeName = () => loadPref('theme', (v) => v in THEMES, 'Tokyo Night');
export const saveThemeName = (name) => savePref('theme', name);

export function applyChrome(theme) {
  const s = document.documentElement.style;
  s.setProperty('--bg', theme.background);
  s.setProperty('--fg', theme.foreground);
  s.setProperty('--accent', theme.blue);
  s.setProperty('--accent2', theme.magenta);
  s.setProperty('--muted', theme.brightBlack);
  s.setProperty('--warn', theme.yellow);
  s.setProperty('--error', theme.red);
}
