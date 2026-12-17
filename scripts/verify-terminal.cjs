const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

class Element {
  constructor() { this.style = {}; this.dataset = {}; this.hidden = false; this.listeners = {}; }
  append() {}
  remove() {}
  addEventListener(name, callback) { this.listeners[name] = callback; }
  getBoundingClientRect() { return { width: 800, height: 500 }; }
  closest() { return main; }
}
const main = new Element();
const host = new Element();
const scrollBottom = new Element();
const shellHost = new Element();
const shellScrollBottom = new Element();
const shellDirectory = new Element();
host.parentElement = new Element();
shellHost.parentElement = new Element();
const elements = { '#terminal-host': host, '#terminal-scroll-bottom': scrollBottom, '#shell-host': shellHost, '#shell-scroll-bottom': shellScrollBottom, '#shell-cwd': shellDirectory };
class Terminal {
  constructor(options) {
    this.options = options; this.cols = 80; this.rows = 24; this.output = '';
    this.modes = { mouseTrackingMode: 'none' };
    this.buffer = { active: { viewportY: 0, baseY: 0 } };
    this.osc = new Map();
    this.parser = { registerOscHandler: (id, callback) => this.osc.set(id, callback) };
    this._core = { _renderService: { dimensions: { css: { cell: { width: 8, height: 17 } } } } };
  }
  open(element) { assert.equal(element.hidden, false, 'xterm opens in a visible parent'); }
  onData(callback) { this.input = callback; }
  onScroll(callback) { this.scrolled = callback; }
  onWriteParsed(callback) { this.parsed = callback; }
  onResize() {}
  scrollToBottom() {
    this.buffer.active.viewportY = this.buffer.active.baseY;
    this.scrolled();
  }
  onBinary(callback) { this.binary = callback; }
  attachCustomKeyEventHandler(callback) { this.key = callback; }
  attachCustomWheelEventHandler(callback) { this.wheel = callback; }
  resize(cols, rows) { this.cols = cols; this.rows = rows; }
  write(data, callback) {
    this.output += data;
    for (const [, id, payload] of data.matchAll(/\x1b\](\d+);([^\x1b\x07]*)(?:\x1b\\|\x07)/g)) this.osc.get(Number(id))?.(payload);
    callback?.();
  }
  scrollToLine(line) { this.buffer.active.viewportY = line; this.scrolled(); }
  getSelectionPosition() { return this.selection; }
  select(x, y, length) { this.restoredSelection = [x, y, length]; }
  focus() { this.focusCount = (this.focusCount || 0) + 1; }
  dispose() { this.disposed = true; }
  hasSelection() { return false; }
}

(async () => {
  const writes = [];
  const states = [];
  const errors = [];
  const listeners = [];
  const running = new Set();
  let finishShellStart;
  const listener = value => {
    if (value.event === 'terminal:exit') running.delete(value.key);
    for (const callback of listeners) callback(value);
  };
  const glass = {
    terminalStart: async options => {
      const key = options.mode === 'shell' ? 'shell:' + options.cwd : options.cwd;
      // Exercise output that reaches the bridge before its start promise resolves.
      if (!running.has(key)) listener({ event: 'terminal:data', key, data: 'early output' });
      running.add(key);
      if (options.cwd === '/delayed' && !finishShellStart) {
        await new Promise(resolve => { finishShellStart = resolve; });
      }
      return { key, cwd: options.cwd };
    },
    terminalWrite: async value => { writes.push(value); },
    terminalResize: async () => {},
    onTerminal(callback) { listeners.push(callback); }
  };
  const window = { glass, dispatchEvent() {} };
  const context = vm.createContext({
    window, Terminal, navigator: {}, Event: class {},
    WheelEvent: class { constructor(type, init) { Object.assign(this, init, { type }); } },
    setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: callback => callback(),
    ResizeObserver: class { observe() {} },
    document: { querySelector: selector => elements[selector], createElement: () => new Element(), fonts: { ready: Promise.resolve() } }
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'src/terminal.js'), 'utf8'), context);
  const terminal = window.createGlassTerminal({}, state => states.push(state), error => errors.push(error));
  await terminal.start({ cwd: '/a' });
  const first = terminal.active;
  assert.equal(first.term.output, 'early output', 'preserve output before start resolves');
  assert.equal(first.term.cols, 98);
  assert.equal(first.term.rows, 29);
  await terminal.start({ cwd: '/b' });
  assert.equal(first.element.hidden, true);
  const second = terminal.active;
  assert.equal(scrollBottom.hidden, true);
  second.term.buffer.active.baseY = 1000;
  second.term.parsed();
  assert.equal(scrollBottom.hidden, false);
  scrollBottom.listeners.click();
  assert.equal(second.term.buffer.active.viewportY, 1000);
  assert.equal(scrollBottom.hidden, true);
  assert.equal(second.term.options.scrollSensitivity, 5);
  assert.equal(second.term.options.smoothScrollDuration, 0);
  const wheelReports = [];
  const wheel = {
    deltaX: 0, deltaY: -120, clientX: 50, clientY: 60,
    target: { dispatchEvent(event) {
      wheelReports.push(event);
      assert.equal(second.term.wheel(event), true);
    } }
  };
  assert.equal(second.term.wheel(wheel), true);
  assert.equal(wheelReports.length, 0, 'the viewport handles its own scroll speed');
  second.term.modes.mouseTrackingMode = 'vt200';
  assert.equal(second.term.wheel(wheel), true);
  assert.equal(wheelReports.length, 2, 'mouse tracking gets two extra reports');
  assert(wheelReports.every(event => event.deltaY === -120 && event.clientX === 50 && event.clientY === 60));
  second.term.wheel({ ...wheel, shiftKey: true });
  second.term.wheel({ ...wheel, deltaX: 120, deltaY: -1 });
  assert.equal(wheelReports.length, 2, 'modified and horizontal wheel events keep their usual behavior');
  const appearance = require('../src/appearance.js').resolve({ theme: 'dark', appearance: { dark: { codeFont: 'dejavu', codeSize: 17 } } });
  terminal.setAppearance(appearance);
  for (const session of [first, second]) {
    assert.equal(session.term.options.theme.foreground, '#fcfcfa');
    assert.equal(session.term.options.theme.background, '#2d2a2e00');
    assert.equal(session.term.options.theme.red, '#ff6188');
    assert.equal(session.term.options.fontSize, 17);
    assert.equal(session.term.options.fontFamily, appearance.codeFamily);
  }
  assert.equal(first.term.output, 'early output', 'changing appearance preserves terminal output');
  listener({ event: 'terminal:exit', key: '/a', code: 0 });
  assert.equal(first.state, 'success');
  assert.equal(second.state, 'working', 'background session exit must not change active state');
  const event = (values) => ({ type: 'keydown', key: 'Enter', preventDefault() {}, ...values });
  assert.equal(second.term.key(event({ ctrlKey: true })), false);
  assert.equal(second.term.key(event({ shiftKey: true })), false);
  const paste = 'x'.repeat(16383) + '🙂end';
  second.term.input(paste);
  second.term.binary('\xff');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes[0].data, '\x1b[13;5u');
  assert.equal(writes[1].data, '\x1b[13;2u');
  assert.equal(writes.slice(2, -1).map(item => item.data).join(''), paste);
  for (const item of writes.slice(2, -1)) assert(!/[\uD800-\uDBFF]$/.test(item.data), 'paste must not split a surrogate pair');
  assert.equal(writes.at(-1).binary, true);
  listener({ event: 'terminal:exit', key: '/b', code: 7 });
  assert.equal(states.at(-1), 'error');
  await terminal.start({ cwd: '/b' });
  assert(second.term.disposed, 'dispose an exited terminal before reusing its key');
  assert.equal(terminal.active.term.options.fontSize, 17, 'new sessions inherit the current font');
  assert.equal(terminal.active.term.options.theme.red, '#ff6188');
  assert.deepEqual(errors, []);

  const codex = terminal.active;
  const shell = window.createGlassTerminal({}, () => {}, error => errors.push(error), { shell: true });
  await shell.start({ cwd: '/a' });
  const shellSession = shell.active;
  assert.equal(shellSession.term.options.scrollSensitivity, 2);
  assert.equal(shellSession.term.wheel, undefined);
  assert.equal(shellSession.key, 'shell:/a');
  assert.equal(shellSession.term.output, 'early output');
  assert.equal(shellDirectory.textContent, '/a');
  assert.equal(main.dataset.cwd, '/b', 'the shell does not switch Rune projects');
  assert.equal(shellSession.term.key(event({ ctrlKey: true, key: 'h' })), true);
  assert.equal(shellSession.term.key(event({ shiftKey: true })), true);
  shellSession.term.input('pwd\r');
  let prevented = false;
  assert.equal(shellSession.term.key(event({ key: 'Tab', preventDefault() { prevented = true; } })), false);
  assert(prevented, 'Tab stays in the shell');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.at(-1).key, 'shell:/a');
  assert.equal(writes.at(-1).data, '\t', 'Tab is sent to the shell');
  listener({ event: 'terminal:data', key: 'shell:/a', data: '/a' });
  listener({ event: 'terminal:cwd', key: 'shell:/a', cwd: '/a/subdir' });
  assert.equal(shellDirectory.textContent, '/a/subdir');
  assert.equal(shellSession.term.output, 'early output/a');
  assert.equal(codex.term.output, 'early output');
  shellHost.parentElement.inert = true;
  const focusCount = shellSession.term.focusCount;
  shell.focus();
  assert.equal(shellSession.term.focusCount, focusCount, 'a closed overlay cannot receive focus');
  listener({ event: 'terminal:data', key: 'shell:/a', data: ' while hidden' });
  shellHost.parentElement.inert = false;
  await shell.start({ cwd: '/a' });
  assert.equal(shell.active, shellSession, 'reopening preserves the shell buffer');
  assert.equal(shellSession.term.output, 'early output/a while hidden');
  assert.equal(shellDirectory.textContent, '/a/subdir', 'reopening preserves the shell directory');
  listener({ event: 'terminal:exit', key: 'shell:/a', code: 0 });
  assert(shellSession.term.options.disableStdin);
  await shell.start({ cwd: '/a' });
  assert(shellSession.term.disposed);
  assert.equal(shell.active.term.output, 'early output', 'a restarted shell receives its initial output');
  assert.equal(shellDirectory.textContent, '/a');
  const opening = shell.start({ cwd: '/delayed' });
  shellHost.parentElement.inert = true;
  finishShellStart();
  await opening;
  const delayedSession = shell.active;
  assert.equal(delayedSession.term.output, 'early output', 'a shell can finish starting while closed');
  assert.equal(delayedSession.term.focusCount, undefined, 'an asynchronous start cannot steal focus from Codex');
  shellHost.parentElement.inert = false;
  await shell.start({ cwd: '/delayed' });
  assert.equal(shell.active, delayedSession);
  assert.equal(delayedSession.term.focusCount, 1);
  assert.equal(terminal.active, codex);
  assert.deepEqual(errors, []);

  delayedSession.term.buffer.active.viewportY = 4;
  delayedSession.term.selection = { start: { x: 2, y: 4 }, end: { x: 6, y: 4 } };
  const shellState = JSON.parse(JSON.stringify(await shell.snapshot()));
  const codexState = JSON.parse(JSON.stringify(await terminal.snapshot()));
  listeners.length = 0;
  const restoredShell = window.createGlassTerminal({}, () => {}, error => errors.push(error), { shell: true });
  const restoredCodex = window.createGlassTerminal({}, () => {}, error => errors.push(error));
  await Promise.all([restoredShell.restore(shellState), restoredCodex.restore(codexState)]);
  assert.equal(restoredShell.active.key, delayedSession.key);
  assert.equal(restoredShell.active.term.output, delayedSession.term.output);
  assert.equal(restoredShell.active.term.buffer.active.viewportY, 4);
  assert.deepEqual(restoredShell.active.term.restoredSelection, [2, 4, 4]);
  assert.equal(restoredCodex.active.key, codex.key);
  assert.equal(restoredCodex.active.term.output, codex.term.output);
  listener({ event: 'terminal:data', key: restoredShell.active.key, data: ' after reload' });
  assert.equal(restoredShell.active.term.output, 'early output after reload');

  const modes = [];
  const modeErrors = [];
  const modeIssues = [];
  const modalTerminal = window.createGlassTerminal({}, () => {}, error => modeErrors.push(error), {
    onMode: (mode, pending, issue) => {
      modes.push([mode, pending]);
      if (issue) modeIssues.push(issue);
    }
  });
  await modalTerminal.start({ cwd: '/modes' });
  const term = modalTerminal.active.term;
  term.modes.bracketedPasteMode = true;
  let footer = '';
  const composer = (draft = '', placeholder = false, nextLine = '') => {
    const line = `› ${draft}${placeholder ? 'Ask Codex' : ''}`;
    Object.assign(term.buffer.active, {
      cursorX: draft.length + 2,
      cursorY: 0,
      getLine: index => {
        const text = index === 0 ? line : index === 1 ? nextLine : index === 2 ? footer : '';
        return {
          translateToString: (trim, start, end) => trim ? text.slice(start, end).trimEnd() : text.slice(start, end),
          getCell: column => ({ isDim: () => placeholder && column >= 2 })
        };
      }
    });
  };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const output = data => listener({ event: 'terminal:data', key: '/modes', data });
  const programStatus = state => output(`\x1b]7501;state=${state}:app=codex\x1b\\`);
  composer('', true);
  term.input('/model');
  composer('/model');
  term.input('\r');
  await flush();
  assert.deepEqual(writes.slice(-2).map(entry => entry.data), ['/model', '\r']);
  composer('', true);
  term.input('/');
  term.input('m');
  term.input('o');
  term.input('d');
  term.input('e');
  composer('/mode');
  term.input('\r');
  await flush();
  assert.deepEqual(writes.slice(-2).map(entry => entry.data), ['\x7f'.repeat(5), '\x1b[Z']);
  assert.deepEqual(modes.at(-1), ['all', 'discussion']);
  output('\x1b[?2026h• Plan mode unavailable right now.\x1b[?2026l');
  assert.match(modeIssues.pop(), /Plan mode is unavailable/);
  assert.deepEqual(modes.at(-1), ['all', undefined]);
  assert(!term.output.includes('Plan mode unavailable'), 'a mode warning stays out of the terminal');
  composer('Keep the first line', false, '  Existing second line');
  term.buffer.active.cursorY = 1;
  term.buffer.active.cursorX = 7;
  const beforeDraft = writes.length;
  modalTerminal.cycleMode();
  await flush();
  assert.deepEqual(writes.slice(beforeDraft).map(entry => entry.data), ['\x1b[Z'], 'mode switch leaves the whole draft alone');
  const beginFrame = '\x1b[?2026h';
  const endFrame = '\x1b[?2026l';
  const ordinaryModel = `${beginFrame}Model changed to gpt-6-sol.${endFrame}`;
  output(ordinaryModel);
  assert(term.output.endsWith(ordinaryModel), 'a separate native model notification stays visible');
  const planNoticeStart = `${beginFrame}\x1b[1;1H\x1b[2m`;
  output(planNoticeStart.slice(0, 3));
  output(planNoticeStart.slice(3) + '• Mo');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert(term.output.endsWith(ordinaryModel), 'no partial frame is painted during a delayed PTY read');
  output('del\x1b[1;9Hchanged\x1b[1;17Hto\x1b[1;20Hgpt-6-sol\x1b[1;30Hmedium\x1b[1;37Hfor\x1b[1;');
  assert(term.output.endsWith(ordinaryModel));
  footer = '  Plan mode (shift+tab to cycle)';
  const planFooter = '\x1b[32;95HPlan mode (shift+tab to cycle)';
  output(`41HPlan\x1b[1;46Hmode.${planFooter}${endFrame}`);
  assert.deepEqual(modes.at(-1), ['discussion', undefined]);
  assert(term.output.endsWith(`${planNoticeStart}       \x1b[1;9H       \x1b[1;17H  \x1b[1;20H         \x1b[1;30H      \x1b[1;37H   \x1b[1;41H    \x1b[1;46H     ${planFooter}${endFrame}`));
  footer = '';
  programStatus('working');
  const whileResponding = writes.length;
  modalTerminal.cycleMode();
  await flush();
  assert.equal(writes.length, whileResponding, 'defer during an active Codex response');
  assert.deepEqual(modes.at(-1), ['discussion', 'work']);
  const queuedSnapshot = await modalTerminal.snapshot();
  assert.equal(queuedSnapshot.sessions[0].modeTarget, 'work');
  footer = '  Plan mode (shift+tab to cycle)';
  programStatus('idle');
  await flush();
  assert.equal(writes.length, whileResponding + 1, 'apply the queued switch when Codex becomes idle');
  assert.equal(writes.at(-1).data, '\x1b[Z');
  assert.deepEqual(modes.at(-1), ['discussion', 'work']);
  footer = '';
  const approval = '\x1b[28;1HAllow this command?';
  output(`${beginFrame}\x1b[3;1H• Model changed to gpt-6-sol default for Default mode.${approval}${endFrame}`);
  assert.deepEqual(modes.at(-1), ['work', undefined]);
  assert(term.output.endsWith(`${approval}${endFrame}`), 'the same frame can contain unrelated task output');
  assert(!term.output.includes('for Default mode.'));
  const previousWrites = writes.length;
  modalTerminal.cycleMode();
  await flush();
  assert.deepEqual(modes.at(-1), ['all', undefined]);
  assert.equal(writes.length, previousWrites, 'entering All from Work preserves Codex task settings');
  const savedModes = await modalTerminal.snapshot();
  const restoredModes = window.createGlassTerminal({}, () => {}, error => modeErrors.push(error));
  await restoredModes.restore(savedModes);
  assert.equal(restoredModes.active.term.output, term.output);
  // A native Shift+Tab switch can wrap the notice across terminal rows.
  const wrappedNoticeStart = `${beginFrame}\x1b[1;2r\x1b[1;1H\r\n\x1b[K\x1b[2m`;
  const beforeWrapped = term.output;
  output(wrappedNoticeStart + '• \x1b[22mModel changed to gpt-6.2-sol\x1b[0m\r\n\x1b[Kmedium for Plan');
  assert.equal(term.output, beforeWrapped, 'hold a wrapped notice before rendering either row');
  output(` mode.\x1b[0m\x1b[r${planFooter}${endFrame}`);
  assert(!term.output.includes('Model changed to gpt-6.2-sol'));
  assert(!term.output.includes('medium for Plan mode.'));
  const nativeDefaultNotice = '\r\n• Model changed to gpt-6.2-sol high for Default mode.';
  output(`${beginFrame}${nativeDefaultNotice}${nativeDefaultNotice}${approval}${endFrame}`);
  assert(!term.output.includes('high for Default mode.'));
  assert(term.output.endsWith(`${approval}${endFrame}`));
  output('\r\n• Model changed to gpt-6-sol high for Def');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert(!term.output.includes('for Def'), 'hold identifiable notices even outside a render frame');
  output('ault mode.\r\nUser-visible output\r\n');
  assert(!term.output.includes('high for Default mode.'));
  assert(term.output.includes('User-visible output'));
  modalTerminal.cycleMode();
  footer = '  Plan mode (shift+tab to cycle)';
  output(`${beginFrame}${planFooter}${endFrame}`);
  assert.deepEqual(modes.at(-1), ['discussion', undefined], 'the footer confirms switches without a model-change notice');
  await modalTerminal.start({ cwd: '/login', mode: 'login', fresh: true });
  modalTerminal.cycleMode();
  assert.match(modeIssues.pop(), /active Codex chat/);
  assert.deepEqual(modeIssues, []);
  assert.deepEqual(modeErrors, []);

  const source = fs.readFileSync(path.join(root, 'native/linux/host.py'), 'utf8').match(/BOOTSTRAP = r"""([\s\S]*?)"""/)[1];
  const messages = [];
  const nativeWindow = { webkit: { messageHandlers: { glass: { postMessage: raw => messages.push(JSON.parse(raw)) } } } };
  vm.runInNewContext(source, { window: nativeWindow, crypto: require('node:crypto').webcrypto });
  const request = nativeWindow.glass.terminalStart({ cwd: '/project' });
  assert.equal(messages[0].action, 'terminal:start');
  nativeWindow.__glassReply({ id: messages[0].id, result: { key: 'session' } });
  assert.equal((await request).key, 'session');
  const rejection = nativeWindow.glass.saveFog(.8);
  nativeWindow.__glassReply({ id: messages[1].id, error: 'test error' });
  await assert.rejects(rejection, /test error/);
  const read = nativeWindow.glass.editorRead({ cwd: '/project', path: 'main.rs' });
  const readMessage = messages.at(-1);
  assert.equal(readMessage.action, 'editor:read');
  nativeWindow.__glassReply({ id: readMessage.id, result: { path: 'main.rs', text: 'fn main() {}' } });
  assert.equal((await read).text, 'fn main() {}');
  const save = nativeWindow.glass.editorWrite({ cwd: '/project', path: 'main.rs', text: 'fn main() {}' });
  const saveMessage = messages.at(-1);
  assert.equal(saveMessage.action, 'editor:write');
  nativeWindow.__glassReply({ id: saveMessage.id, result: { revision: 'saved' } });
  assert.equal((await save).revision, 'saved');
  const appearanceSave = nativeWindow.glass.saveAppearance({ theme: 'dark', settings: { codeSize: 17 } });
  const appearanceMessage = messages.at(-1);
  assert.equal(appearanceMessage.action, 'config:appearance');
  assert.equal(appearanceMessage.value.settings.codeSize, 17);
  nativeWindow.__glassReply({ id: appearanceMessage.id, result: null });
  await appearanceSave;
  let delivered;
  const unsubscribe = nativeWindow.glass.onTerminal(value => { delivered = value; });
  nativeWindow.__glassEvent({ event: 'terminal:data', key: 'session' });
  assert.equal(delivered.key, 'session');
  unsubscribe();
  console.log('PASS: renderer event routing, early output, session isolation, geometry, modified Enter, Unicode paste, binary input and native bridge RPC. DOM/xterm are test doubles; visual rendering remains unverified.');
})().catch(error => { console.error(error); process.exitCode = 1; });
