const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  constructor() { this.listeners = {}; this.dataset = {}; this.hidden = false; this.children = []; this._value = ''; this.selectionStart = 0; this.selectionEnd = 0; this.scrollTop = 0; this.scrollLeft = 0; }
  set value(text) { this._value = text.replace(/\r\n?/g, '\n'); }
  get value() { return this._value; }
  addEventListener(type, callback) { (this.listeners[type] ||= []).push(callback); }
  emit(type, event = {}) { for (const callback of this.listeners[type] || []) callback({ key: '', preventDefault() {}, ...event }); }
  focus() { document.activeElement = this; }
  select() { this.setSelectionRange(0, this.value.length); }
  getContext() { return { measureText: text => ({ width: text.length * 8 }) }; }
  replaceChildren(...children) { this.children = children; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); this.setSelectionRange(start + text.length, start + text.length); }
}
const elements = new Map();
const get = selector => { if (!elements.has(selector)) elements.set(selector, new Element()); return elements.get(selector); };
const document = {
  querySelector: get, addEventListener() {}, execCommand: () => false,
  createElement: () => new Element()
};
const events = {};
const errors = [];
const writes = [];
const picks = [];
let selection = { cwd: '/project-a', path: 'source.js' };
let rejectSave = false;
const window = {
  confirm: () => false,
  addEventListener(type, callback) { events[type] = callback; },
  glass: {
    choosePath: async value => { picks.push(value); return selection; },
    editorRead: async value => ({ path: value.path, text: 'const one = 1;\r\n', revision: 'original', newline: '\r\n' }),
    editorWrite: async value => { writes.push(value); if (rejectSave) throw new Error('The file changed on disk.'); return { path: value.path, revision: 'saved' }; }
  }
};
const context = vm.createContext({ document, window, getComputedStyle: () => ({ lineHeight: '20px', font: '13px monospace' }) });
get('#editor-find-form').hidden = true;
vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/editor.js'), 'utf8'), context);
const editor = window.createRuneEditor(message => errors.push(message));
const input = get('#editor-input');
(async () => {
  editor.setProject('/project-a');
  await editor.open('source.js');
  assert.equal(input.value, 'const one = 1;\n');
  assert.equal(get('#editor-dirty').hidden, true, 'CRLF open must start clean');
  input.value = 'const two = 2;\n'; input.emit('input');
  assert.equal(get('#editor-dirty').hidden, false);
  assert.equal(get('#editor-lines').textContent, '1\n2');
  editor.setProject('/project-b');
  assert.equal(input.value, '');
  editor.setProject('/project-a');
  assert.equal(input.value, 'const two = 2;\n', 'switching projects preserves drafts');
  await editor.open('other.js');
  assert.equal(get('#editor-file').textContent, 'source.js', 'canceling discard keeps the file');
  await editor.save();
  assert.equal(writes[0].text, 'const two = 2;\r\n', 'preserve original newline format');
  assert.equal(writes[0].revision, 'original');
  assert.equal(writes[0].path, 'source.js');
  assert.equal(picks.length, 0, 'saving an existing file skips the picker');
  assert.equal(get('#editor-dirty').hidden, true);
  let prevented = false;
  events.beforeunload({ preventDefault() { prevented = true; } });
  assert.equal(prevented, false, 'a saved draft must not leave a stale dirty flag');
  input.value = 'if (true) {'; input.setSelectionRange(input.value.length, input.value.length);
  input.emit('keydown', { key: 'Enter' });
  assert.equal(input.value, 'if (true) {\n    ', 'indent after opening brace');
  input.emit('keydown', { key: 'Tab' });
  assert.equal(input.value, 'if (true) {\n        ');
  input.emit('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(input.value, 'if (true) {\n    ');
  rejectSave = true;
  await editor.save();
  assert.equal(get('#editor-dirty').hidden, false);
  assert.equal(input.value, 'if (true) {\n    ', 'failed save preserves edits');
  assert.deepEqual(errors, ['The file changed on disk.']);
  input.scrollTop = 80; input.scrollLeft = 120; input.emit('scroll');
  assert.equal(get('#editor-lines').scrollTop, 80);
  const pane = get('#editor-pane');
  const query = get('#editor-find-query');
  const findForm = get('#editor-find-form');
  const count = get('#editor-find-count');
  input.clientHeight = 100; input.clientWidth = 100;
  input.value = 'Alpha a.b alpha\n' + 'line\n'.repeat(100) + '\t' + 'x'.repeat(220) + ' ALPHA';
  input.setSelectionRange(0, 0); input.emit('input');
  let findPrevented = false;
  pane.emit('keydown', { key: 'f', ctrlKey: true, preventDefault() { findPrevented = true; } });
  assert(findPrevented);
  assert.equal(findForm.hidden, false);
  assert.equal(document.activeElement, query);
  query.value = 'alpha'; query.emit('input');
  assert.equal(count.textContent, '1 of 3');
  assert.equal(input.selectionStart, 0);
  pane.emit('keydown', { key: 'Enter', shiftKey: true, target: query });
  assert.equal(count.textContent, '3 of 3');
  assert(input.scrollTop > 0 && input.scrollLeft > 0);
  assert.equal(input.value.slice(input.selectionStart, input.selectionEnd), 'ALPHA');
  findForm.emit('submit');
  assert.equal(count.textContent, '1 of 3', 'next match wraps');
  get('#editor-find-previous').emit('click');
  assert.equal(count.textContent, '3 of 3', 'previous button wraps');
  query.value = 'a.b'; query.emit('input');
  assert.equal(count.textContent, '1 of 1', 'punctuation is literal');
  assert.equal(input.selectionStart, 6);
  query.value = '[missing]'; query.emit('input');
  assert.equal(count.textContent, 'No matches');
  assert.equal(get('#editor-find-next').disabled, true);
  query.value = ''; query.emit('input');
  assert.equal(count.textContent, '');
  pane.emit('keydown', { key: 'Escape' });
  assert.equal(findForm.hidden, true);
  assert.equal(document.activeElement, input);
  input.setSelectionRange(6, 9);
  pane.emit('keydown', { key: 'f', metaKey: true });
  assert.equal(query.value, 'a.b', 'seed query from selected code');
  query.value = 'alpha'; query.emit('input');
  input.value = 'alpha'; input.emit('input');
  assert.equal(count.textContent, '1 of 1', 'refresh after edits');
  editor.setProject('/project-search');
  assert.equal(count.textContent, 'No matches', 'refresh for a different buffer');
  get('#editor-find-close').emit('click');
  assert.equal(findForm.hidden, true);
  assert.equal(document.activeElement, input);
  editor.setProject('/project-a');
  input.setSelectionRange(1, 3);
  input.scrollTop = 40;
  input.scrollLeft = 20;
  const snapshot = JSON.parse(JSON.stringify(editor.snapshot()));
  prevented = false;
  events.beforeunload({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  editor.setReloading(true);
  prevented = false;
  events.beforeunload({ preventDefault() { prevented = true; } });
  assert.equal(prevented, false, 'reload can proceed after capturing dirty drafts');
  const restored = window.createRuneEditor(message => errors.push(message));
  restored.restore(snapshot);
  assert.equal(input.value, 'alpha');
  assert.equal(input.selectionStart, 1);
  assert.equal(input.selectionEnd, 3);
  assert.equal(input.scrollTop, 40);
  assert.equal(input.scrollLeft, 20);
  assert.equal(get('#editor-dirty').hidden, false);
  assert.equal(restored.snapshot().cwd, '/project-a');

  const language = get('#editor-language');
  const detectedLanguage = get('#editor-detected-language');
  assert.deepEqual(language.children.map(option => option.textContent), ['Auto', 'Plain Text', 'C', 'C++', 'JavaScript', 'Python', 'Rust', 'TypeScript']);
  restored.setProject('/new-project');
  assert.equal(detectedLanguage.textContent, 'Plain Text');
  assert.equal(restored.shellCwd, '/new-project');
  input.value = '#!/usr/bin/env python3\nprint("hello")\n';
  input.emit('input');
  assert.equal(detectedLanguage.textContent, 'Python');
  language.value = 'Rust'; language.emit('change');
  assert.equal(detectedLanguage.hidden, true);
  const manual = JSON.parse(JSON.stringify(restored.snapshot()));
  restored.setProject('/project-a');
  assert.equal(detectedLanguage.textContent, 'JavaScript');
  restored.setProject('/new-project');
  assert.equal(language.value, 'Rust', 'draft keeps the manual language');
  restored.restore(manual);
  assert.equal(language.value, 'Rust', 'reload keeps the manual language');
  selection = null;
  rejectSave = false;
  const beforeCancel = writes.length;
  await restored.save();
  assert.equal(picks.at(-1).path, 'Untitled.rs');
  assert.equal(writes.length, beforeCancel, 'canceling the picker leaves the draft unsaved');
  assert.equal(get('#editor-file').textContent, 'Untitled');
  assert.equal(get('#editor-dirty').hidden, false);
  selection = { cwd: '/outside', path: 'nested/script.py' };
  await restored.save();
  assert.equal(writes.at(-1).cwd, '/outside');
  assert.equal(writes.at(-1).revision, null);
  assert.equal(get('#editor-file').title, '/outside/nested/script.py');
  assert.equal(detectedLanguage.textContent, 'Python', 'detect the chosen extension after saving an untitled file');
  assert.equal(restored.cwd, '/new-project');
  assert.equal(restored.shellCwd, '/outside/nested');
  const beforeRepeatedSave = picks.length;
  input.value = 'print("saved again")\n';
  input.emit('input');
  assert.equal(await restored.save(), true);
  assert.equal(picks.length, beforeRepeatedSave, 'saving a previously untitled file skips the picker after its first save');
  assert.equal(writes.at(-1).cwd, '/outside');
  assert.equal(writes.at(-1).path, 'nested/script.py');
  assert.equal(writes.at(-1).revision, 'saved');
  assert.equal(writes.at(-1).text, 'print("saved again")\n');
  assert.equal(restored.dirty, false);
  get('#editor-new').emit('click');
  assert.equal(input.value, '');
  selection = null;
  assert.equal(await restored.save(), undefined, 'canceling the picker leaves an untitled file unsaved');
  assert.equal(language.value, '');
  assert.equal(detectedLanguage.textContent, 'Plain Text');
  await restored.open('nested/main.TS');
  assert.equal(detectedLanguage.textContent, 'TypeScript');
  assert.equal(restored.shellCwd, '/new-project/nested');
  await restored.open('styles.css');
  assert.equal(detectedLanguage.textContent, 'CSS', 'Auto still recognizes languages outside the manual menu');
  console.log('PASS: editor open/save picker, language selection and detection, conflict recovery, draft isolation, CRLF, indentation, line-number scrolling and find. DOM is a test double.');
})().catch(error => { console.error(error); process.exitCode = 1; });
