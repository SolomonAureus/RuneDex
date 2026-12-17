/* Runedex's embedded baseline editor. Zed's native GPUI engine is not embedded. */
window.createRuneEditor = function (onError, onFileChange = () => {}, onDirtyChange = () => {}) {
  const input = document.querySelector('#editor-input');
  const lines = document.querySelector('#editor-lines');
  const languageSelect = document.querySelector('#editor-language');
  const detectedLanguage = document.querySelector('#editor-detected-language');
  const pane = document.querySelector('#editor-pane');
  const findForm = document.querySelector('#editor-find-form');
  const findQuery = document.querySelector('#editor-find-query');
  const findCount = document.querySelector('#editor-find-count');
  const findPrevious = document.querySelector('#editor-find-previous');
  const findNext = document.querySelector('#editor-find-next');
  let matches = [];
  let matchIndex = -1;
  let searchedText = null;
  let searchedQuery = null;
  const drafts = new Map();
  let cwd = '';
  let path = '';
  let fileCwd = '';
  let languageOverride = '';
  let revision = null;
  let saved = '';
  let newline = '\n';
  let busy = false;
  let reloading = false;
  let detectedText = null;
  let detectedPath = null;
  let reportedPath = null;
  let reportedCwd = null;
  let reportedDirty = null;
  const manualLanguages = ['Plain Text', 'C', 'C++', 'JavaScript', 'Python', 'Rust', 'TypeScript'];
  const languages = {
    Astro: ['astro'], C: ['c'], 'C#': ['cs'], 'C++': ['cpp', 'C', 'H', 'cc', 'cxx', 'c++', 'cp', 'hh', 'hpp', 'hxx', 'ipp', 'tpp', 'ixx', 'cppm'],
    'C/C++': ['h'], CMake: ['cmake'], CSS: ['css'], Dart: ['dart'], Dockerfile: ['dockerfile'], Go: ['go'],
    HTML: ['html', 'htm'], Java: ['java'], JavaScript: ['js', 'cjs', 'mjs'], JSON: ['json'], JSONC: ['jsonc'], JSX: ['jsx'],
    Julia: ['jl'], Kotlin: ['kt', 'kts'], Lua: ['lua'], Make: ['mk'], Markdown: ['md', 'markdown'], Perl: ['pl'],
    PHP: ['php'], 'Plain Text': ['txt'], PowerShell: ['ps1'], Python: ['py', 'pyi', 'pyw'], R: ['r'], Ruby: ['rb'],
    Rust: ['rs'], Shell: ['sh', 'bash', 'zsh', 'fish'], SQL: ['sql'],
    Svelte: ['svelte'], Swift: ['swift'], TOML: ['toml'], TSX: ['tsx'], TypeScript: ['ts', 'mts', 'cts'],
    Vue: ['vue'], XML: ['xml', 'svg'], YAML: ['yaml', 'yml']
  };
  const extensions = new Map(Object.entries(languages).flatMap(([language, suffixes]) => suffixes.map(suffix => [suffix, language])));
  const languageNames = { 'CMakeLists.txt': 'CMake', 'Dockerfile': 'Dockerfile', 'Makefile': 'Make', 'GNUmakefile': 'Make',
    '.bashrc': 'Shell', '.zshrc': 'Shell', '.profile': 'Shell', 'Gemfile': 'Ruby', 'Rakefile': 'Ruby' };
  const contentSignatures = [
    ['HTML', /^<(?:!doctype\s+html\b|html[\s>])/i], ['XML', /^<\?xml\s/], ['PHP', /^<\?php\b/],
    ['Python', /^(?:\s*(?:async\s+)?def\s+\w+\([^\n]*\).*:\s*$|\s*from\s+[\w.]+\s+import\s+)/m],
    ['Rust', /^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/m],
    ['C++', /^\s*(?:#\s*include\s*<(?:iostream|vector|string)>|using\s+namespace\s+std\s*;)/m],
    ['C', /^\s*#\s*include\s*<(?:stdio|stdlib|stdint)\.h>/m],
    ['Go', /^package\s+\w+\s*\n[\s\S]*?^(?:import\s+[("]|func\s+\w+\s*\()/m],
    ['TypeScript', /^\s*(?:export\s+)?(?:interface\s+\w+\s*[{<]|type\s+\w+\s*=|(?:const|let)\s+\w+\s*:\s*\w+\s*=)/m],
    ['JavaScript', /^\s*(?:export\s+)?(?:(?:const|let|var)\s+\w+\s*=|(?:async\s+)?function\s+\w+\s*\()/m]
  ];
  languageSelect.replaceChildren(...['', ...manualLanguages].map(language => {
    const option = document.createElement('option');
    option.value = language;
    option.textContent = language || 'Auto';
    return option;
  }));

  function detectLanguage(file, text) {
    const name = file.split('/').pop();
    if (Object.hasOwn(languageNames, name)) return languageNames[name];
    if (name.toLowerCase() === 'makefile') return 'Make';
    const suffix = name.includes('.') ? name.split('.').pop() : '';
    const fromExtension = extensions.get(suffix) || extensions.get(suffix.toLowerCase());
    if (fromExtension) return fromExtension;

    const sample = text.slice(0, 8192).trimStart();
    if (sample.startsWith('#!')) {
      const shebang = sample.split('\n', 1)[0];
      if (/(?:\/|\s)python[\d.]*(?:\s|$)/.test(shebang)) return 'Python';
      if (/(?:\/|\s)(?:node|deno|bun)(?:\s|$)/.test(shebang)) return 'JavaScript';
      if (/(?:\/|\s)(?:sh|bash|dash|zsh|fish|ksh)(?:\s|$)/.test(shebang)) return 'Shell';
      if (/(?:\/|\s)ruby(?:\s|$)/.test(shebang)) return 'Ruby';
    }
    if (text.length <= 8192 && /^(?:\{|\[)/.test(sample)) {
      try { JSON.parse(sample); return 'JSON'; } catch { /* Continue with the source signatures. */ }
    }
    return contentSignatures.find(([, pattern]) => pattern.test(sample))?.[0] || 'Plain Text';
  }

  function suggestedName(language) {
    if (language === 'CMake') return 'CMakeLists.txt';
    if (language === 'Dockerfile') return 'Dockerfile';
    if (language === 'Make') return 'Makefile';
    return `Untitled.${languages[language][0]}`;
  }

  function syncScroll() {
    lines.scrollTop = input.scrollTop;
  }
  function update() {
    const text = input.value;
    const count = text.split('\n').length;
    if (lines.dataset.count !== String(count)) {
      lines.textContent = Array.from({ length: count }, (_, i) => i + 1).join('\n');
      lines.dataset.count = String(count);
    }
    if (!languageOverride && (detectedText !== text || detectedPath !== path)) {
      detectedText = text;
      detectedPath = path;
      detectedLanguage.textContent = detectLanguage(path, text);
    }
    if (languageSelect.value !== languageOverride) languageSelect.value = languageOverride;
    detectedLanguage.hidden = Boolean(languageOverride);
    syncScroll();
    const before = input.value.slice(0, input.selectionStart);
    document.querySelector('#editor-position').textContent = `Ln ${before.split('\n').length}, Col ${before.length - before.lastIndexOf('\n')}`;
    const dirty = input.value !== saved;
    document.querySelector('#editor-dirty').hidden = !dirty;
    if (dirty !== reportedDirty) {
      reportedDirty = dirty;
      onDirtyChange(dirty);
    }
    document.querySelector('#editor-file').textContent = path ? path.split('/').pop() : 'Untitled';
    document.querySelector('#editor-file').title = fileCwd && fileCwd !== cwd ? absoluteFile(fileCwd, path) : path || 'Untitled';
    document.querySelector('#editor-project').textContent = cwd || 'Runedex';
    const projectPath = fileCwd === cwd ? path : '';
    if (projectPath !== reportedPath || cwd !== reportedCwd) {
      reportedPath = projectPath;
      reportedCwd = cwd;
      onFileChange(projectPath);
    }
    if (!findForm.hidden && (searchedText !== input.value || searchedQuery !== findQuery.value)) refreshFind();
  }
  function updateFindCount() {
    findCount.textContent = findQuery.value ? (matches.length ? `${matchIndex + 1} of ${matches.length}` : 'No matches') : '';
    findPrevious.disabled = findNext.disabled = matches.length === 0;
  }
  function refreshFind() {
    searchedText = input.value;
    searchedQuery = findQuery.value;
    matches = [];
    // Literal, case-insensitive search preserves source offsets.
    if (searchedQuery) {
      const pattern = new RegExp(searchedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      matches = Array.from(searchedText.matchAll(pattern), match => match.index);
    }
    matchIndex = matches.findIndex(start => start >= input.selectionStart);
    if (matchIndex < 0 && matches.length) matchIndex = 0;
    updateFindCount();
  }
  function revealMatch() {
    if (matchIndex < 0) return;
    const start = matches[matchIndex];
    input.setSelectionRange(start, start + findQuery.value.length);
    const style = getComputedStyle(input);
    const lineHeight = parseFloat(style.lineHeight);
    const before = input.value.slice(0, start).split('\n');
    input.scrollTop = Math.max(0, (before.length - 1) * lineHeight - input.clientHeight / 2 + lineHeight);
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = style.font;
    let column = 0;
    const expanded = before.pop().replace(/\t|[^\t]/g, char => {
      const width = char === '\t' ? 4 - column % 4 : 1;
      column += width;
      return char === '\t' ? ' '.repeat(width) : char;
    });
    input.scrollLeft = Math.max(0, measure.measureText(expanded).width - input.clientWidth / 2);
    syncScroll();
    update();
  }
  function showFind() {
    const selection = input.value.slice(input.selectionStart, input.selectionEnd);
    if (document.activeElement === input && selection && !selection.includes('\n')) findQuery.value = selection;
    findForm.hidden = false;
    refreshFind();
    revealMatch();
    findQuery.focus();
    findQuery.select();
  }
  function closeFind() {
    findForm.hidden = true;
    input.focus();
  }
  function moveMatch(direction) {
    if (searchedText !== input.value || searchedQuery !== findQuery.value) refreshFind();
    if (!matches.length) return;
    matchIndex = (matchIndex + direction + matches.length) % matches.length;
    updateFindCount();
    revealMatch();
  }
  pane.addEventListener('keydown', event => {
    const key = event.key.toLowerCase();
    const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey;
    if (shortcut && key === 's') {
      event.preventDefault();
      save();
    } else if (shortcut && key === 'f') {
      event.preventDefault();
      showFind();
    } else if (!findForm.hidden && event.key === 'Escape') {
      event.preventDefault();
      closeFind();
    } else if (!findForm.hidden && event.key === 'Enter' && !event.isComposing && event.target === findQuery) {
      event.preventDefault();
      moveMatch(event.shiftKey ? -1 : 1);
    }
  });
  findQuery.addEventListener('input', () => { refreshFind(); revealMatch(); });
  findForm.addEventListener('submit', event => { event.preventDefault(); moveMatch(1); });
  findPrevious.addEventListener('click', () => moveMatch(-1));
  document.querySelector('#editor-find-close').addEventListener('click', closeFind);
  function absoluteFile(root, name) {
    return root.replace(/\/$/, '') + '/' + name;
  }
  async function save() {
    if (busy) return;
    const currentTarget = path ? { cwd: fileCwd, path } : null;
    if (!window.glass?.editorWrite || (!currentTarget && !window.glass.choosePath)) {
      onError('Saving files is available in the Runedex desktop app.');
      return;
    }
    busy = true;
    try {
      const target = currentTarget || await window.glass.choosePath({ kind: 'save', cwd,
        path: suggestedName(languageOverride || detectLanguage(path, input.value)) });
      if (!target) return;
      const text = input.value;
      const result = await window.glass.editorWrite({ cwd: target.cwd, path: target.path,
        text: newline === '\r\n' ? text.replace(/\n/g, '\r\n') : text, revision });
      if (!currentTarget) languageOverride = '';
      path = result.path;
      fileCwd = target.cwd;
      revision = result.revision;
      saved = text;
      update();
      return true;
    } catch (error) { onError(error.message); }
    finally {
      busy = false;
      if (!pane.inert) input.focus();
    }
  }
  async function open(target) {
    if (busy) return;
    if (!window.glass?.editorRead) { onError('Opening project files is available in the Runedex desktop app.'); return; }
    if (input.value !== saved && !window.confirm('Discard the unsaved changes in this file?')) return;
    busy = true;
    try {
      const result = await window.glass.editorRead({ cwd, path: target });
      path = result.path;
      fileCwd = cwd;
      languageOverride = '';
      revision = result.revision;
      input.value = result.text;
      saved = input.value;
      newline = result.newline || '\n';
      input.scrollTop = 0;
      input.focus();
      input.setSelectionRange(0, 0);
      update();
    } catch (error) { onError(error.message); }
    finally { busy = false; }
  }
  function insert(text, start = input.selectionStart, end = input.selectionEnd) {
    input.setSelectionRange(start, end);
    // Native editing preserves the textarea's undo/redo history in WebKit and Chromium.
    if (!document.execCommand('insertText', false, text)) input.setRangeText(text, start, end, 'end');
    update();
  }
  input.addEventListener('keydown', event => {
    if (event.key === 'Tab') {
      event.preventDefault();
      const start = input.selectionStart;
      const end = input.selectionEnd;
      if (start === end && !event.shiftKey) { insert('    '); return; }
      const lineStart = input.value.lastIndexOf('\n', start - 1) + 1;
      const selection = input.value.slice(lineStart, end);
      insert(selection.split('\n').map(line => event.shiftKey ? line.replace(/^( {1,4}|\t)/, '') : '    ' + line).join('\n'), lineStart, end);
    } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) {
      event.preventDefault();
      const current = input.value.slice(0, input.selectionStart).split('\n').pop();
      insert('\n' + (current.match(/^\s*/)?.[0] || '') + (/[{[:]\s*$/.test(current) ? '    ' : ''));
    }
  });
  input.addEventListener('input', update);
  input.addEventListener('scroll', syncScroll);
  input.addEventListener('click', update);
  input.addEventListener('keyup', update);
  document.addEventListener('selectionchange', () => { if (document.activeElement === input) update(); });
  languageSelect.addEventListener('change', () => {
    languageOverride = languageSelect.value;
    update();
  });
  document.querySelector('#editor-save').addEventListener('click', () => save());
  document.querySelector('#editor-new').addEventListener('click', () => {
    if (busy || (input.value !== saved && !window.confirm('Discard the unsaved changes in this file?'))) return;
    loadDraft(emptyDraft());
    input.focus();
  });
  window.addEventListener('beforeunload', event => {
    if (!reloading && (input.value !== saved || [...drafts.values()].some(draft => draft.text !== draft.saved))) {
      event.preventDefault(); event.returnValue = '';
    }
  });
  function emptyDraft() {
    return { text: '', path: '', fileCwd: '', languageOverride: '', saved: '', revision: null,
      newline: '\n', start: 0, end: 0, scroll: 0, scrollLeft: 0 };
  }
  function currentDraft() {
    return { text: input.value, path, fileCwd, languageOverride, saved, revision, newline, start: input.selectionStart, end: input.selectionEnd,
      direction: input.selectionDirection, scroll: input.scrollTop, scrollLeft: input.scrollLeft };
  }
  function loadDraft(draft) {
    ({ path, fileCwd = path ? cwd : '', saved, revision, newline } = draft);
    languageOverride = manualLanguages.includes(draft.languageOverride) ? draft.languageOverride : '';
    input.value = draft.text;
    input.setSelectionRange(draft.start, draft.end, draft.direction);
    input.scrollTop = draft.scroll;
    input.scrollLeft = draft.scrollLeft;
    update();
  }
  update();
  return {
    setProject(next) {
      if (busy || next === cwd) return;
      drafts.set(cwd, currentDraft());
      cwd = next || '';
      const draft = drafts.get(cwd) || emptyDraft();
      drafts.delete(cwd);
      loadDraft(draft);
    },
    snapshot() {
      return { cwd, draft: currentDraft(), drafts: [...drafts],
        findField: findForm.hidden ? null : findQuery.value, matchIndex };
    },
    restore(state) {
      cwd = state.cwd;
      for (const [project, draft] of state.drafts) drafts.set(project, draft);
      loadDraft(state.draft);
      if (state.findField !== null) {
        findForm.hidden = false;
        findQuery.value = state.findField;
        refreshFind();
        matchIndex = Math.min(state.matchIndex, matches.length - 1);
        updateFindCount();
      }
    },
    setReloading(value) { reloading = value; },
    focus() { input.focus(); },
    get busy() { return busy; },
    get dirty() { return input.value !== saved; },
    get runFile() { return path ? { cwd: fileCwd, path } : null; },
    get projectPath() { return fileCwd === cwd ? path : ''; },
    get cwd() { return cwd; },
    get shellCwd() {
      if (!path) return cwd;
      const file = absoluteFile(fileCwd, path);
      return file.slice(0, file.lastIndexOf('/')) || '/';
    },
    open, save
  };
};
