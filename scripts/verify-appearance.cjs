const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const appearance = require('../src/appearance.js');
const root = path.resolve(__dirname, '..');

// Exercise renderer appearance validation, including malformed input.
for (const settings of [{ codeSize: 10 }, { codeSize: 13.5 }, { codeSize: true }, { uiFont: 'url(file)' }, { codeFont: 'serif' }, { foreground: 'red' }, { background: '#fff' }, { unknown: 'value' }, []]) {
  assert.throws(() => appearance.validate('dark', settings));
}
assert.throws(() => appearance.validate('toString', {}));
assert.equal(appearance.resolve({ theme: 'unknown' }).theme, 'light');
assert.equal(appearance.resolve({ theme: 'dark', appearance: { dark: { codeSize: -1 } } }).codeSize, 13);

// Run the actual app with a DOM/desktop double to test settings interactions.
class Element {
  constructor() {
    this.value = ''; this.dataset = {}; this.hidden = false; this.attributes = {};
    this.children = [];
    this.listeners = {}; this.properties = {};
    this.style = { setProperty: (key, value) => { this.properties[key] = value; }, removeProperty: key => { delete this.properties[key]; } };
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
  dispatch(name, event = {}) { for (const callback of this.listeners[name] || []) callback({ target: this, ...event }); }
  click() { this.dispatch('click'); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  append(...children) { this.children.push(...children); }
  replaceChildren() { this.children = []; }
  get childElementCount() { return this.children.length; }
  closest(selector) { return selector.split(', ').includes(this.selector) ? this : null; }
  matches(selector) { return selector === ':hover' && Boolean(this.hovered); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  insertBefore() {} focus() {} checkValidity() { return true; }
  get selectedOptions() { return [{ textContent: this.value.charAt(0).toUpperCase() + this.value.slice(1) }]; }
}
(async () => {
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, Object.assign(new Element(), { selector }));
    return elements.get(selector);
  };
  const fields = { '#ui-font': 'uiFont', '#code-font': 'codeFont', '#code-size': 'codeSize', '#background-color': 'background', '#foreground-color': 'foreground', '#accent-color': 'accent' };
  for (const [selector, key] of Object.entries(fields)) element(selector).dataset.appearance = key;
  element('#code-size').type = 'number';
  element('#files-menu').hidden = true;
  const keyHandlers = { keydown: [], keyup: [] };
  const document = {
    querySelector: element,
    getElementById: id => element('#chat-pins').children.find(child => child.id === id) || element(`#${id}`),
    querySelectorAll: selector => selector === '[data-appearance]' ? Object.keys(fields).map(element) : [],
    createElement: () => new Element(),
    documentElement: new Element(), body: new Element(),
    addEventListener(name, callback) { keyHandlers[name]?.push(callback); },
    hasFocus: () => true
  };
  const sendKey = (type, key, options = {}) => {
    let stopped = false;
    const event = {
      key, target: element('#editor-input'), ...options,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { stopped = true; }
    };
    for (const handler of keyHandlers[type]) {
      handler(event);
      if (stopped) break;
    }
    return event.defaultPrevented;
  };
  const press = (key, options) => sendKey('keydown', key, options);
  const release = (key, options) => sendKey('keyup', key, options);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const saved = { theme: 'dark', pins: require('../config.example.json').pins, appearance: { dark: { codeSize: 16, accent: '#fc9867' } }, keystrokes: { 'files-toggle': 'F8', 'codex-toggle': 'F7' } };
  const codexCalls = [];
  let modeChanges = 0;
  const terminal = { cwd: '/fixture', setAppearance(value) { this.appearance = value; }, async start(options) {
    codexCalls.push(options);
    this.active = { key: options.sessionId ? `resume:${options.sessionId}` : 'live' };
    return { cwd: options.cwd || '/fixture' };
  }, focus() {}, cycleMode() { modeChanges++; },
    snapshot: async () => ({ active: 'live' }), restore: async state => assert.equal(state.active, 'live') };
  const shellCalls = [];
  const runs = new Map();
  const shellTerminal = { ...terminal,
    runSession: cwd => runs.get(cwd),
    showRun(cwd) { this.active = runs.get(cwd); },
    async start(options) {
      shellCalls.push(options);
      this.active = { cwd: options.cwd, file: options.runFile };
      if (options.runFile) runs.set(options.cwd, this.active);
    }
  };
  let chunks = [];
  let reloadCount = 0;
  const chats = [
    { id: 'a', title: 'First chat', cwd: '/fixture/a', date: 'Today' },
    { id: 'b', title: 'Second chat', cwd: '/fixture/b', date: 'Today' }
  ];
  const pinnedChats = Array(5).fill(null);
  const window = {
    runeAppearance: appearance,
    glass: {
      readConfig: async () => JSON.parse(JSON.stringify(saved)),
      saveTheme: async theme => { saved.theme = theme; },
      saveAppearance: async ({ theme, settings }) => { saved.appearance[theme] = { ...settings }; },
      saveKeystrokes: async value => { saved.keystrokes = { ...value }; },
      terminalStart: async () => {},
      listHistory: async () => chats,
      listChatPins: async () => [...pinnedChats],
      changeChatPin: async ({ id, pinned }) => {
        if (pinned) pinnedChats[pinnedChats.indexOf(null)] = chats.find(chat => chat.id === id);
        else pinnedChats[pinnedChats.findIndex(chat => chat?.id === id)] = null;
        return [...pinnedChats];
      },
      beginReload: async () => { chunks = []; },
      reloadChunk: async value => typeof value === 'number' ? chunks[value] : chunks.push(value),
      applyReload: async () => { if (++reloadCount === 1) throw new Error('test reload failure'); },
      finishReload: async () => { chunks = []; }
    },
    createRuneEditor: (_onError, onFileChange) => ({ setProject(cwd) { this.cwd = cwd; onFileChange('', cwd); }, focus() {}, snapshot: () => ({ text: 'unsaved draft' }),
      restore: state => assert.equal(state.text, 'unsaved draft'), setReloading() {} }),
    createGlassTerminal: (_config, _onState, _onError, options) => options?.shell ? shellTerminal : terminal,
    addEventListener() {}, matchMedia: () => ({ matches: true })
  };
  const hoverTimers = new Map();
  let timerId = 0;
  const context = vm.createContext({ window, document, setInterval() {},
    setTimeout(callback, delay) {
      const id = ++timerId;
      if (delay === 180) hoverTimers.set(id, callback);
      return id;
    },
    clearTimeout(id) { hoverTimers.delete(id); }
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'src/keystrokes.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/project-tree.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/app.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(window.previewReady, true);
  const historyToggle = element('#history-toggle');
  const historyDrawer = element('#history-drawer');
  const rail = element('.rail');
  historyDrawer.inert = true;
  let railLeft = -24;
  rail.getBoundingClientRect = () => ({ left: railLeft });
  let finishSlide;
  let closingSlide = false;
  let slide = { transitionProperty: 'transform', playState: 'running', finished: new Promise(resolve => { finishSlide = resolve; }) };
  historyDrawer.getAnimations = () => slide && (!historyDrawer.inert || closingSlide) ? [slide] : [];
  function runHoverTimers() {
    for (const [id, callback] of [...hoverTimers]) {
      if (hoverTimers.delete(id)) callback();
    }
  }

  historyToggle.hovered = true;
  historyToggle.dispatch('mouseenter');
  assert.equal(hoverTimers.size, 0, 'A moving rail does not open History');
  railLeft = 0;
  rail.dispatch('transitionend', { propertyName: 'transform' });
  runHoverTimers();
  assert.equal(historyToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(historyDrawer.dataset.settled, undefined);
  historyToggle.hovered = false;
  historyToggle.dispatch('mouseleave');
  assert.equal(hoverTimers.size, 0, 'Leaving the button cannot close a moving drawer');
  historyDrawer.hovered = true;
  slide = null;
  finishSlide();
  await flush();
  runHoverTimers();
  assert.equal(historyDrawer.dataset.settled, '');
  assert.equal(historyToggle.getAttribute('aria-expanded'), 'true');
  historyDrawer.hovered = false;
  historyDrawer.dispatch('mouseleave');
  runHoverTimers();
  assert.equal(historyToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(historyDrawer.dataset.settled, undefined);
  slide = { transitionProperty: 'transform', playState: 'running' };
  closingSlide = true;
  historyToggle.hovered = true;
  historyToggle.dispatch('mouseenter');
  assert.equal(hoverTimers.size, 0, 'Hover cannot reverse the closing slide');
  historyToggle.hovered = false;
  slide = null;

  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.equal(element('#code-size').value, 16);
  assert.equal(terminal.appearance.accent, '#fc9867');
  assert.equal(shellTerminal.appearance, terminal.appearance);
  element('#terminal-toggle').dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('.workspace').dataset.view, 'editor');
  assert.equal(element('.workspace').dataset.shellOpen, 'true');
  assert.equal(element('#editor-pane').inert, true, 'only the shell accepts input in the overlay');
  assert.equal(element('#terminal-toggle').attributes['aria-expanded'], 'true');
  assert.deepEqual(shellCalls.map(call => call.cwd), ['/fixture']);
  element('#terminal-toggle').dispatch('click');
  assert.equal(element('.workspace').dataset.view, 'editor');
  assert.equal(element('#editor-pane').inert, false);
  assert.equal(element('#terminal-toggle').attributes['aria-expanded'], 'false');
  element('#codex-toggle').dispatch('click');
  element('#terminal-toggle').dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('.workspace').dataset.view, 'terminal');
  assert.equal(element('.terminal-pane').inert, true, 'only the shell accepts input in the overlay');
  assert.equal(element('#shell-pane').inert, false);
  element('#terminal-toggle').dispatch('click');
  assert.equal(element('.workspace').dataset.view, 'terminal');
  assert.equal(element('.terminal-pane').inert, false);
  assert.equal(element('#shell-pane').inert, true);
  element('#settings-toggle').dispatch('click');
  assert.equal(element('#appearance-panel').hidden, false);
  assert.equal(element('#account-panel').hidden, true);
  element('#theme').value = 'light';
  element('#theme').dispatch('change');
  assert.equal(element('#code-size').value, 13);
  element('#code-size').value = '19';
  element('#code-size').dispatch('change');
  assert.equal(terminal.appearance.codeSize, 19);
  assert.equal(document.documentElement.properties['--code-size'], '19px');
  element('#theme').value = 'dark';
  element('#theme').dispatch('change');
  assert.equal(element('#code-size').value, 16, 'theme customizations are independent');
  element('#reset-appearance').dispatch('click');
  assert.equal(terminal.appearance.codeSize, 13);
  assert.equal(terminal.appearance.accent, '#a9dc76');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved.theme, 'dark');
  assert.equal(saved.appearance.light.codeSize, 19, 'reset affects only the selected theme');
  assert.deepEqual(saved.appearance.dark, {});
  element('#account-tab').dispatch('click');
  assert.equal(element('#appearance-panel').hidden, true);
  assert.equal(element('#account-panel').hidden, false);
  assert.equal(element('#files-toggle').attributes['aria-keyshortcuts'], 'F8');
  assert(press('F8'));
  assert.equal(element('#files-toggle').attributes['aria-expanded'], 'true');
  assert.equal(press('h', { ctrlKey: true, target: element('#shell-host') }), undefined);
  assert(press('h', { ctrlKey: true }));
  assert.equal(element('#history-toggle').attributes['aria-expanded'], 'true');
  element('#settings-toggle').click();
  element('#keystrokes-tab').click();
  assert.equal(element('#keystrokes-panel').hidden, false);
  assert.equal(element('#appearance-panel').hidden, true);
  const leftRows = element('#left-bar-keystrokes').children;
  const rightRows = element('#right-bar-keystrokes').children;
  assert.deepEqual(leftRows.map(row => row.children[0].textContent), [
    'Open file or folder', 'History', 'New session', 'Settings', 'Switch Codex mode',
    'Pinned chat 1', 'Pinned chat 2', 'Pinned chat 3', 'Pinned chat 4', 'Pinned chat 5'
  ]);
  assert.deepEqual(rightRows.map(row => row.children[0].textContent), ['Runedex terminal', 'Code editor', 'Skullminal', 'Reload Runedex']);
  const assign = (row, key, modifiers) => { row.children[1].click(); press(key, modifiers); };
  assign(leftRows[0], '1', { ctrlKey: true, altKey: true });
  await flush();
  assert.equal(saved.keystrokes['files-toggle'], 'Control+Alt+1');
  assert.equal(press('F8'), undefined);
  assert(press('1', { ctrlKey: true, altKey: true }));
  assert.equal(element('#files-toggle').attributes['aria-expanded'], 'true');
  assert(press('1', { ctrlKey: true, altKey: true, repeat: true }));
  assert.equal(element('#files-toggle').attributes['aria-expanded'], 'true');
  element('#settings-toggle').click();
  element('#keystrokes-tab').click();
  assign(rightRows[1], '1', { ctrlKey: true, altKey: true });
  await flush();
  assert.match(element('#keystroke-status').textContent, /already assigned to Open file or folder/);
  assign(leftRows[1], 'f', { ctrlKey: true });
  assert.match(element('#keystroke-status').textContent, /already uses/);
  assert(press('Escape'));
  assert.equal(element('#account-menu').hidden, false);
  assign(leftRows[2], 'F9');
  assign(leftRows[3], 'p', { ctrlKey: true, altKey: true });
  await flush();
  assert.equal(saved.keystrokes['new-session'], 'F9');
  assert(press('F9'));
  await flush();
  assert.equal(codexCalls.at(-1).fresh, true);
  assert(press('p', { ctrlKey: true, altKey: true }));
  assert.equal(element('#account-menu').hidden, false);
  element('#keystrokes-tab').click();
  leftRows[2].children[2].click();
  await flush();
  assert.equal(saved.keystrokes['new-session'], null);
  assert.equal(press('F9'), undefined);
  assign(rightRows[1], 'F10');
  assign(rightRows[2], '2', { ctrlKey: true, altKey: true });
  await flush();
  assert.equal(saved.keystrokes['editor-toggle'], 'F10');
  assert.equal(saved.keystrokes['terminal-toggle'], 'Control+Alt+2');
  assert.equal(element('#codex-toggle').attributes['aria-keyshortcuts'], 'F7');
  assert(press('F7'));
  assert.equal(element('.workspace').dataset.view, 'terminal');
  assert(press('F10'));
  assert.equal(element('.workspace').dataset.view, 'editor');
  assert(press('2', { ctrlKey: true, altKey: true }));
  await flush();
  assert.equal(element('#terminal-toggle').attributes['aria-expanded'], 'true');
  assert.equal(shellCalls.length, 3);
  assert.equal(shellCalls.at(-1).cwd, '/fixture');
  assert(press('2', { ctrlKey: true, altKey: true }));
  assert.equal(element('#terminal-toggle').attributes['aria-expanded'], 'false');
  element('#settings-toggle').click();
  element('#keystrokes-tab').click();
  rightRows[2].children[2].click();
  await flush();
  assert.equal(saved.keystrokes['terminal-toggle'], null);
  assert.equal(press('2', { ctrlKey: true, altKey: true }), undefined);
  assign(leftRows[0], '`');
  assign(rightRows[1], '+', { ctrlKey: true });
  await flush();
  assert.equal(saved.keystrokes['files-toggle'], '`');
  assert.equal(saved.keystrokes['editor-toggle'], 'Control++');
  assert.equal(element('#editor-toggle').attributes['aria-keyshortcuts'], 'Control+Plus');
  assert(press('`', { target: element('#shell-host') }));
  assert.equal(element('#files-menu').hidden, false);
  assert(press('+', { ctrlKey: true }));
  assert.equal(element('.workspace').dataset.view, 'editor');
  element('#settings-toggle').click();
  element('#keystrokes-tab').click();
  assign(rightRows[2], 'OS', { code: 'MetaLeft' });
  await flush();
  assert.equal(saved.keystrokes['terminal-toggle'], null);
  release('OS', { code: 'MetaLeft' });
  await flush();
  assert.equal(saved.keystrokes['terminal-toggle'], 'Meta');
  assert.equal(rightRows[2].children[1].textContent, 'Super');
  assign(rightRows[1], 'Super', { code: 'MetaRight' });
  press('j');
  release('Super', { code: 'MetaRight' });
  await flush();
  assert.equal(saved.keystrokes['editor-toggle'], 'Meta+J');
  assert.equal(rightRows[1].children[1].textContent, 'Super+J');
  element('#codex-toggle').click();
  press('Meta', { code: 'MetaLeft', metaKey: true });
  assert(press('j', { metaKey: true }));
  release('Meta', { code: 'MetaLeft' });
  assert.equal(element('.workspace').dataset.view, 'editor');
  assert.equal(element('#terminal-toggle').attributes['aria-expanded'], 'false');
  press('Meta', { code: 'MetaRight', metaKey: true });
  press('Meta', { code: 'MetaRight', metaKey: true, repeat: true });
  assert.equal(element('#terminal-toggle').attributes['aria-expanded'], 'false');
  assert(release('Meta', { code: 'MetaRight' }));
  assert.equal(element('#terminal-toggle').attributes['aria-expanded'], 'true');
  element('#settings-toggle').click();
  element('#keystrokes-tab').click();
  element('#reload-rune').click();
  await flush();
  assert.equal(window.previewReady, true);
  assert.match(element('#toast').textContent, /test reload failure/);
  assert.equal(element('#reload-rune').attributes['aria-keyshortcuts'], 'Control+Shift+R');
  assert(press('R', { ctrlKey: true, shiftKey: true }));
  await flush();
  assert.equal(reloadCount, 2);
  assert.equal(window.previewReady, false);
  const workspace = JSON.parse(chunks.join(''));
  assert.equal(workspace.editor.text, 'unsaved draft');
  assert.equal(workspace.view, 'editor');
  assert.equal(workspace.shellOpen, true);
  assert.equal(workspace.settingsOpen, true);
  assert.equal(workspace.settingsTab, 'keystrokes');
  const sessionsStarted = codexCalls.length + shellCalls.length;
  await vm.runInContext('init()', context);
  assert.equal(window.previewReady, true);
  assert.equal(codexCalls.length + shellCalls.length, sessionsStarted);
  assert.equal(element('.workspace').dataset.shellOpen, 'true');
  assert.equal(element('#keystrokes-tab').attributes['aria-selected'], 'true');
  const [firstSlot, secondSlot] = element('#chat-pins').children;
  assert.equal(press('F1', { ctrlKey: true }), undefined, 'an empty slot leaves the keystroke available');
  element('#history-toggle').click();
  await flush();
  const historyPin = title => element('#history-list').children.flatMap(group => group.children.slice(1))
    .map(row => row.children[1]).find(pin => pin.getAttribute('aria-label') === `Pin chat: ${title}`);
  historyPin('First chat').click();
  historyPin('Second chat').click();
  await flush();
  assert.equal(firstSlot.getAttribute('aria-label'), 'Pinned chat 1: First chat');
  assert.equal(secondSlot.getAttribute('aria-keyshortcuts'), 'Control+F2');
  assert(press('F2', { ctrlKey: true }));
  await flush();
  assert.equal(codexCalls.at(-1).sessionId, 'b');
  assert.equal(secondSlot.getAttribute('aria-current'), 'true');
  assert.equal(element('.workspace').dataset.view, 'terminal');
  assert.equal(element('#history-toggle').getAttribute('aria-expanded'), 'false');
  firstSlot.click();
  await flush();
  assert.equal(codexCalls.at(-1).sessionId, 'a');
  element('#history-toggle').click();
  await flush();
  historyPin('First chat').click();
  await flush();
  assert.equal(firstSlot.hidden, true);
  assert.equal(secondSlot.getAttribute('aria-label'), 'Pinned chat 2: Second chat');
  saved.keystrokes['files-toggle'] = 'Control+F2';
  await vm.runInContext('init()', context);
  assert.equal(secondSlot.hidden, false);
  assert.equal(secondSlot.getAttribute('aria-keyshortcuts'), null, 'existing assignments take priority over new defaults');
  assert(press('F2', { ctrlKey: true }));
  assert.equal(element('#files-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(element('#mode-toggle').getAttribute('aria-keyshortcuts'), 'Control+M');
  assert(press('m', { ctrlKey: true, getModifierState: key => key === 'Fn' }));
  assert.equal(modeChanges, 1);
  assert.equal(element('.workspace').dataset.view, 'terminal');

  element('#editor-toggle').click();
  const runButton = element('#editor-run');
  const editor = window.runeEditor;
  const shellCount = shellCalls.length;
  runButton.click();
  assert.match(element('#toast').textContent, /Open a file/);
  assert.equal(shellCalls.length, shellCount);
  editor.dirty = true;
  editor.saveForRun = async () => false;
  runButton.click();
  assert.equal(element('#editor-run-label').textContent, 'Save & Run');
  await flush();
  assert.equal(shellCalls.length, shellCount, 'canceling the save prevents running the file');
  editor.saveForRun = async () => {
    editor.runFile = { cwd: editor.cwd, path: 'main.py' };
    editor.dirty = false;
    return true;
  };
  runButton.click();
  await flush();
  assert.equal(editor.dirty, false);
  assert.equal(shellCalls.at(-1).runFile, editor.runFile);
  assert.equal(shellCalls.at(-1).cwd, editor.cwd);
  assert.equal(element('#shell-run-switch').textContent, 'Shell');
  const startedRunCount = shellCalls.length;
  element('#terminal-toggle').click();
  element('#terminal-toggle').click();
  await flush();
  assert.equal(shellCalls.length, startedRunCount, 'reopening Skullminal keeps the run output');
  console.log('PASS: appearance, shortcuts, pinned chats, and editor Run controls. DOM/desktop are test doubles.');
})().catch(error => { console.error(error); process.exitCode = 1; });
