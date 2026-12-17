/* Theme defaults and appearance validation for the renderer. */
(function (root) {
  const fonts = {
    ui: { default: "Glass Sans,'Segoe UI',sans-serif", system: 'system-ui,sans-serif', serif: 'Georgia,serif', mono: "'DejaVu Sans Mono',monospace" },
    code: { default: "'Cascadia Code','SFMono-Regular','DejaVu Sans Mono',monospace", dejavu: "'DejaVu Sans Mono',monospace", liberation: "'Liberation Mono',monospace", system: 'monospace' }
  };
  const themes = {
    light: { background: '#f8fbf8', foreground: '#283b3c', accent: '#22543b', muted: '#384d42', editor: '#242529' },
    warm: { background: '#fff5e5', foreground: '#283b3c', accent: '#22543b', muted: '#384d42', editor: '#242529' },
    dark: { background: '#2d2a2e', foreground: '#fcfcfa', accent: '#a9dc76', muted: '#c1c0c0', editor: '#fcfcfa' }
  };
  const darkPalette = { black: '#727072', red: '#ff6188', green: '#a9dc76', yellow: '#ffd866', blue: '#78dce8', magenta: '#ab9df2', cyan: '#78dce8', white: '#fcfcfa', brightBlack: '#a09ba3', brightRed: '#ff6188', brightGreen: '#a9dc76', brightYellow: '#ffd866', brightBlue: '#78dce8', brightMagenta: '#ab9df2', brightCyan: '#78dce8', brightWhite: '#fcfcfa' };
  function validate(theme, settings) {
    if (!Object.hasOwn(themes, theme) || !settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid appearance settings');
    for (const [key, value] of Object.entries(settings)) {
      const valid = key === 'uiFont' ? Object.hasOwn(fonts.ui, value)
        : key === 'codeFont' ? Object.hasOwn(fonts.code, value)
        : key === 'codeSize' ? Number.isInteger(value) && value >= 11 && value <= 22
        : ['background', 'foreground', 'accent'].includes(key) && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
      if (!valid) throw new Error('Invalid appearance setting: ' + key);
    }
    return { ...settings };
  }
  function resolve(config) {
    const theme = Object.hasOwn(themes, config.theme) ? config.theme : 'light';
    let custom = {};
    try { custom = validate(theme, config.appearance?.[theme] || {}); } catch { /* Use defaults for malformed saved settings. */ }
    const colors = { ...themes[theme], ...custom };
    return { theme, ...colors, uiFont: custom.uiFont || 'default', codeFont: custom.codeFont || 'default', codeSize: custom.codeSize || 13,
      uiFamily: fonts.ui[custom.uiFont || 'default'], codeFamily: fonts.code[custom.codeFont || 'default'],
      editor: custom.foreground || colors.editor, muted: custom.foreground || colors.muted,
      palette: { ...(theme === 'dark' ? darkPalette : config.palette), foreground: colors.foreground },
      selection: colors.accent + '40' };
  }
  const api = { themes, fonts, validate, resolve };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.runeAppearance = api;
})(typeof window !== 'undefined' ? window : globalThis);
