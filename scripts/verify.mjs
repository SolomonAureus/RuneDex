import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.GLASS_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const browser = await chromium.launch(process.env.GLASS_CHROMIUM_PATH ? { executablePath: process.env.GLASS_CHROMIUM_PATH } : {});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const errors = [];
async function revealRail() {
  await page.mouse.move(4, 4);
  await page.waitForFunction(() => document.querySelector('.rail').getBoundingClientRect().left === 0);
}
async function clickRail(selector) {
  await revealRail();
  await page.locator(selector).click();
}
page.on('pageerror', error => errors.push(error.message));
try {
  // The renderer suite uses a bridge double. Real PTYs are covered separately
  // by verify:backend; no model, account, or live conversation is touched here.
  await page.addInitScript(() => {
    const callbacks = new Set();
    let next = 0;
    window.testTerminalCalls = [];
    window.testTerminalInput = [];
    const saved = JSON.parse(sessionStorage.getItem('test-appearance') || '{"theme":"light","appearance":{}}');
    const runKeys = new Map();
    const saveAppearanceConfig = () => sessionStorage.setItem('test-appearance', JSON.stringify(saved));
    window.testTerminalEvent = value => { for (const callback of callbacks) callback(value); };
    window.glass = {
      readConfig: async () => ({ ...saved, fog: .8, initialCwd: '/fixture/default', pins: [
        { name: 'Project A', path: '/fixture/a', icon: 'terminal' },
        { name: 'Project B', path: '/fixture/b', icon: 'layers' },
        { name: 'Project C', path: '/fixture/c', icon: 'sparkles' },
        { name: 'Project D', path: '/fixture/d', icon: 'code' }
      ] }),
      terminalStart: async value => {
        window.testTerminalCalls.push(value);
        if (value.mode !== 'shell') return { key: value.sessionId || 'test-' + ++next, cwd: value.cwd };
        if (value.runFile) {
          const key = 'shell:run:' + ++next;
          const replaced = runKeys.get(value.cwd);
          runKeys.set(value.cwd, key);
          const source = value.runFile.cwd + '/' + value.runFile.path;
          const cwd = source.slice(0, source.lastIndexOf('/'));
          window.testRun = { key, cwd, file: value.runFile, savedFile: window.testEditorWrite };
          return { key, cwd, replaced };
        }
        const key = value.fresh ? 'shell:fresh:' + ++next : 'shell:' + value.cwd;
        const replaced = value.fresh ? window.testFreshShell : undefined;
        if (value.fresh) window.testFreshShell = key;
        return { key, cwd: value.cwd, replaced };
      },
      terminalWrite: async value => { window.testTerminalInput.push(value); },
      terminalResize: async () => {},
      choosePath: async value => {
        window.testPathChoice = value;
        if (value.kind === 'save') return { cwd: value.cwd, path: value.path.replace(value.cwd + '/', '') };
        return { cwd: '/fixture/default', path: 'src/demo.js' };
      },
      editorRead: async value => ({ path: value.path.replace(/^\.\//, ''), text: 'const greeting = "Hello Runedex";\n', revision: 'fixture-v1', newline: '\n' }),
      editorWrite: async value => { window.testEditorWrite = value; return { path: value.path, revision: 'fixture-v2' }; },
      editorList: async value => value.path === '.'
        ? [{ name: 'src', kind: 'folder' }, { name: '.gitignore', kind: 'file' }]
        : [{ name: 'app.ts', kind: 'file' }],
      onTerminal: callback => { callbacks.add(callback); },
      listHistory: async () => [
        { id: 'session-a', title: 'Refine layout', cwd: '/fixture/a', date: 'Today', ago: '10:00' },
        { id: 'session-b', title: 'Explore palette', cwd: '/fixture/b', date: 'Yesterday', ago: 'Yesterday' },
        { id: 'session-c', title: 'Update source', cwd: '/fixture/c', date: 'Earlier', ago: '24 Oct' }
      ],
      readAccount: async () => ({ loggedIn: true, name: 'Test Person', email: 'test@example.invalid', plan: 'Test plan' }),
      saveFog: async () => {},
      saveTheme: async theme => { saved.theme = theme; saveAppearanceConfig(); },
      saveAppearance: async ({ theme, settings }) => { saved.appearance[theme] = settings; saveAppearanceConfig(); },
      saveKeystrokes: async bindings => { saved.keystrokes = bindings; saveAppearanceConfig(); },
      windowAction: () => {}, setBlurRegions: async () => {}
    };
  });
  await page.goto(pathToFileURL(path.join(root, 'src/index.html')).href);
  await page.waitForFunction(() => window.previewReady);
  const rail = page.locator('.rail');
  assert((await rail.boundingBox()).x < 0, 'Navigation starts offscreen');
  const initialWorkspace = await page.locator('.workspace').boundingBox();
  await revealRail();
  const railWidth = (await rail.boundingBox()).width;
  assert.deepEqual(await page.locator('.workspace').boundingBox(), initialWorkspace);
  await page.mouse.move(400, 150);
  await page.waitForFunction(() => document.querySelector('.rail').getBoundingClientRect().right <= 0);
  await page.locator('[data-window=close]').focus();
  await page.keyboard.press('Tab');
  assert(await page.locator('#files-toggle').evaluate(button => button === document.activeElement));
  assert.equal((await rail.boundingBox()).x, 0, 'Tab into navigation reveals the rail');
  const initialText = await page.locator('body').innerText();
  for (const removed of ['CODEX GLASS', 'Ready', 'UTF-8', 'LAYOUT PREVIEW', 'A little clarity', 'Your ideas', 'PINNED PROJECTS', 'Choose wallpaper']) {
    assert(!initialText.includes(removed), `Unrequested label remains: ${removed}`);
  }
  assert.equal(await page.locator('#prompt-form, #transcript').count(), 0);
  assert.equal(await page.locator('.xterm').count(), 1);
  assert.equal(await page.evaluate(() => window.glassTerminal.active.term.buffer.active.getLine(0).translateToString(true)), '');
  assert.equal(await page.locator('.terminal-footer, .terminal-header, .wallpaper, .wallpaper-wash').count(), 0);
  for (const selector of ['html', 'body']) {
    assert.equal(await page.locator(selector).evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator(selector).evaluate(element => getComputedStyle(element).backgroundImage), 'none');
  }
  assert.equal(await page.title(), 'Runedex');
  assert.equal(await page.locator('.workspace').getAttribute('data-view'), 'editor');
  assert.equal(await page.locator('.flame-frames img').count(), 5);
  assert.equal(await page.locator('.flame-frames img').first().evaluate(element => getComputedStyle(element).opacity), '1');
  assert.equal(await page.locator('.editor-toolbar').getByRole('button', { name: /Open|Tasks/ }).count(), 0);
  const language = page.getByRole('combobox', { name: 'File language' });
  const detectedLanguage = page.locator('#editor-detected-language');
  assert.deepEqual(await language.locator('option').allTextContents(), ['Auto', 'Plain Text', 'C', 'C++', 'JavaScript', 'Python', 'Rust', 'TypeScript']);
  assert.equal(await detectedLanguage.textContent(), 'Plain Text');
  await language.selectOption('Python');
  assert.equal(await language.inputValue(), 'Python');
  assert.equal(await detectedLanguage.isVisible(), false);
  await page.locator('#editor-new').click();
  assert.equal(await language.inputValue(), '');
  await clickRail('#files-toggle');
  await page.locator('#choose-file').click();
  await page.waitForFunction(() => document.querySelector('#editor-input').value.includes('Hello Runedex'));
  assert.equal(await detectedLanguage.textContent(), 'JavaScript');
  assert.equal(await page.locator('#editor-dirty').isVisible(), false);
  const code = page.locator('#editor-input');
  const query = page.locator('#editor-find-query');
  await code.fill('Alpha a.b alpha\n' + 'line\n'.repeat(100) + '\t' + 'x'.repeat(220) + ' ALPHA');
  await code.evaluate(input => input.setSelectionRange(0, 0));
  await page.keyboard.press('Control+f');
  assert(await query.evaluate(input => document.activeElement === input));
  await query.fill('alpha');
  assert.equal(await page.locator('#editor-find-count').textContent(), '1 of 3');
  await query.press('Shift+Enter');
  assert.equal(await page.locator('#editor-find-count').textContent(), '3 of 3');
  assert(await code.evaluate(input => input.scrollTop > 0 && input.scrollLeft > 0));
  await query.press('Enter');
  assert.equal(await page.locator('#editor-find-count').textContent(), '1 of 3');
  await query.fill('a.b');
  assert.equal(await page.locator('#editor-find-count').textContent(), '1 of 1');
  assert.equal(await code.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd)), 'a.b');
  await query.fill('[missing]');
  assert.equal(await page.locator('#editor-find-count').textContent(), 'No matches');
  assert(await page.locator('#editor-find-next').isDisabled());
  await query.fill('');
  assert.equal(await page.locator('#editor-find-count').textContent(), '');
  await query.press('Escape');
  assert.equal(await page.locator('#editor-find-form').isVisible(), false);
  assert(await code.evaluate(input => document.activeElement === input));
  await code.evaluate(input => input.setSelectionRange(6, 9));
  await page.keyboard.press('Control+f');
  assert.equal(await query.inputValue(), 'a.b', 'seed find from selected code');
  await page.locator('#editor-find-close').click();
  await page.locator('#editor-save').focus();
  await page.keyboard.press('Control+f');
  assert(await query.evaluate(input => document.activeElement === input), 'find works from editor toolbar');
  await query.press('Escape');
  await page.locator('#editor-input').fill('const result = 42;\n');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.testEditorWrite?.text === 'const result = 42;\n');
  assert.deepEqual(await page.evaluate(() => window.testPathChoice), { kind: 'file', cwd: '/fixture/default' });
  assert.equal(await page.locator('#editor-dirty').isVisible(), false);
  assert.equal(await page.locator('#editor-highlight').count(), 0);
  assert.equal(await code.evaluate(element => getComputedStyle(element).color), 'rgb(36, 37, 41)');
  await page.screenshot({ path: path.join(root, 'docs/layout-editor.png'), omitBackground: true });
  const editorBuffer = await page.locator('#editor-input').inputValue();
  const terminalKey = await page.evaluate(() => window.glassTerminal.active.key);
  const editorPane = page.locator('#editor-pane');
  const editorBounds = await editorPane.boundingBox();
  const shellPane = page.locator('#shell-pane');
  const codexPane = page.locator('.terminal-pane');
  const shellInput = page.locator('#shell-host .terminal-session:not([hidden]) .xterm-helper-textarea');
  assert.equal(await page.locator('#terminal-toggle').getAttribute('title'), 'Skullminal');
  await page.locator('#terminal-toggle').click();
  assert.equal(await page.locator('.workspace').getAttribute('data-view'), 'editor');
  assert.equal(await shellPane.evaluate(element => element.inert), false);
  assert.equal(await editorPane.evaluate(element => element.inert), true);
  assert.deepEqual(await editorPane.boundingBox(), editorBounds);
  assert.equal(await page.locator('#terminal-toggle').getAttribute('aria-expanded'), 'true');
  const glass = await shellPane.evaluate(element => {
    const style = getComputedStyle(element, '::before');
    return { opacity: style.opacity, blur: style.backdropFilter };
  });
  assert.deepEqual(glass, { opacity: '0.5', blur: 'blur(12px)' });
  assert.equal(await code.evaluate(element => getComputedStyle(element).filter), 'none');
  const editorOverlay = await shellPane.boundingBox();
  await page.locator('#shell-host .xterm').waitFor();
  assert.equal(await page.locator('#terminal-host').isVisible(), false);
  assert.equal(await page.evaluate(() => window.testTerminalCalls.at(-1).mode), 'shell');
  assert.equal(await page.locator('#shell-cwd').textContent(), '/fixture/default/src');
  const initialShell = await page.evaluate(() => window.testFreshShell);
  await shellInput.press('Tab');
  await page.waitForFunction(key => window.testTerminalInput.some(input => input.key === key && input.data === '\t'), initialShell);
  await page.evaluate(key => window.testTerminalEvent({ event: 'terminal:cwd', key, cwd: '/fixture/default/subdir' }), initialShell);
  assert.equal(await page.locator('#shell-cwd').textContent(), '/fixture/default/subdir');
  await page.screenshot({ path: path.join(root, 'docs/layout-skullminal-editor.png'), omitBackground: true });
  await page.locator('#terminal-toggle').click();
  assert.equal(await shellPane.isVisible(), false);
  assert(await code.evaluate(input => document.activeElement === input));
  assert.equal(await page.locator('#editor-input').inputValue(), editorBuffer);
  assert.equal(await page.evaluate(() => window.glassTerminal.active.key), terminalKey);
  assert.equal(await codexPane.evaluate(element => element.inert), true);
  await page.locator('#codex-toggle').click();
  const codexBounds = await codexPane.boundingBox();
  const codexSize = await page.evaluate(() => {
    const { term } = window.glassTerminal.active;
    return [term.cols, term.rows];
  });
  await page.evaluate(() => {
    const data = Array.from({ length: 12 }, (_, i) => `Codex workspace output ${i + 1}\r\n`).join('');
    window.testTerminalEvent({ event: 'terminal:data', key: window.glassTerminal.active.key, data });
  });
  await page.locator('#terminal-toggle').click();
  await page.waitForFunction(key => window.testFreshShell !== key && document.querySelector('#shell-cwd').textContent === '/fixture/default/src', initialShell);
  await page.waitForFunction(() => document.activeElement.closest('#shell-host'));
  const secondShell = await page.evaluate(() => {
    window.testShellSession = document.querySelector('#shell-host .terminal-session');
    return window.testFreshShell;
  });
  assert.equal(await page.locator('.workspace').getAttribute('data-view'), 'terminal');
  assert.equal(await page.locator('#codex-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#terminal-host').isVisible(), true);
  assert.equal(await page.locator('#terminal-host').evaluate(element => getComputedStyle(element).filter), 'none');
  assert.deepEqual(await codexPane.boundingBox(), codexBounds);
  const overlay = await shellPane.boundingBox();
  assert.deepEqual(overlay, editorOverlay);
  assert(overlay.x > codexBounds.x && overlay.x + overlay.width < codexBounds.x + codexBounds.width);
  assert(overlay.y > codexBounds.y && overlay.y + overlay.height < codexBounds.y + codexBounds.height);
  assert(await shellPane.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), 'Skullminal is stacked over Codex');
  await page.evaluate(() => document.querySelector('#terminal-host .xterm-helper-textarea').focus());
  assert(await shellInput.evaluate(input => document.activeElement === input), 'Codex cannot take focus through the overlay');
  await page.keyboard.type('pwd');
  await page.waitForFunction(key => window.testTerminalInput.filter(input => input.key === key).slice(-3).map(input => input.data).join('') === 'pwd', secondShell);
  await page.evaluate(key => window.testTerminalEvent({
    event: 'terminal:data', key, data: 'Runedex shell> pwd'
  }), secondShell);
  const shellRows = page.locator('#shell-host .xterm-rows');
  await shellRows.getByText('Runedex shell> pwd').waitFor();
  await page.screenshot({ path: path.join(root, 'docs/layout-skullminal-overlay.png'), omitBackground: true });
  for (let i = 0; i < 2; i++) {
    await page.locator('#terminal-toggle').click();
    assert.equal(await shellPane.isVisible(), false);
    assert.equal(await page.locator('.workspace').getAttribute('data-view'), 'terminal');
    assert(await page.locator('#terminal-host .xterm-helper-textarea').evaluate(input => document.activeElement === input));
    await page.locator('#terminal-toggle').click();
    await page.waitForFunction(() => document.activeElement.closest('#shell-host'));
    assert(await page.evaluate(() => window.testShellSession === document.querySelector('#shell-host .terminal-session')));
    assert.equal(await page.locator('#shell-cwd').textContent(), '/fixture/default/src');
    assert((await shellRows.innerText()).includes('Runedex shell> pwd'));
  }
  await page.locator('#codex-toggle').click();
  assert.equal(await shellPane.isVisible(), false);
  assert.equal(await page.locator('#terminal-host').evaluate(element => getComputedStyle(element).filter), 'none');
  assert.deepEqual(await page.evaluate(() => {
    const { term } = window.glassTerminal.active;
    return [term.cols, term.rows];
  }), codexSize, 'the overlay leaves the Codex PTY dimensions intact');
  assert.equal(await page.evaluate(() => window.glassTerminal.active.key), terminalKey);
  await page.screenshot({ path: path.join(root, 'docs/layout-desktop.png'), omitBackground: true });
  const before = await page.locator('.terminal-pane').boundingBox();
  await clickRail('#history-toggle');
  await page.waitForTimeout(250);
  assert.deepEqual(await page.locator('.terminal-pane').boundingBox(), before, 'History must not shift terminal');
  await page.waitForFunction(() => document.querySelectorAll('.history-item').length === 3);
  await page.locator('#history-search').fill('palette');
  assert.equal(await page.locator('.history-item').count(), 1);
  await page.locator('#history-search').fill('');
  await page.screenshot({ path: path.join(root, 'docs/layout-history.png'), omitBackground: true });
  await page.locator('.history-item').first().click();
  await page.waitForFunction(() => window.testTerminalCalls.at(-1).sessionId === 'session-a');
  assert.equal(await page.locator('.workspace').getAttribute('data-cwd'), '/fixture/a');
  await clickRail('#history-toggle');
  await page.locator('.project-tile').nth(1).click();
  await page.waitForFunction(() => document.querySelector('.workspace').dataset.cwd === '/fixture/b');
  await page.locator('.project-tile').first().click();
  await page.locator('#history-close').click();
  await page.locator('#account-toggle').click();
  await page.waitForFunction(() => document.querySelector('#login-status').textContent === 'Signed in');
  assert.equal(await page.locator('#account-plan').textContent(), 'Test plan');
  await page.locator('#appearance-tab').click();
  await page.locator('#fog').fill('90');
  assert.equal(await page.locator('#fog-value').textContent(), '90%');
  await page.locator('#fog').fill('80');
  await page.screenshot({ path: path.join(root, 'docs/layout-settings.png'), omitBackground: true });
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.testTerminalEvent({ event: 'terminal:data', key: window.glassTerminal.active.key, data: '\x1b[31mANSI terminal output\x1b[0m\r\n' }));
  assert.equal(await page.locator('#mascot').getAttribute('data-state'), 'working');
  await page.waitForFunction(() => window.glassTerminal.active.term.buffer.active.getLine(0).translateToString(true).includes('ANSI terminal output'));
  await page.evaluate(() => window.glassTerminal.focus());
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Shift+Enter');
  await page.waitForFunction(() => window.testTerminalInput.some(item => item.data === '\x1b[13;5u') && window.testTerminalInput.some(item => item.data === '\x1b[13;2u'));
  const input = await page.evaluate(() => window.testTerminalInput.map(item => item.data));
  assert(input.includes('\x1b[13;5u'));
  assert(input.includes('\x1b[13;2u'));
  await page.evaluate(() => window.testTerminalEvent({ event: 'terminal:exit', key: window.glassTerminal.active.key, code: 0 }));
  assert.equal(await page.locator('#mascot').getAttribute('data-state'), 'success');
  await clickRail('#new-session');
  await page.evaluate(() => window.testTerminalEvent({ event: 'terminal:exit', key: window.glassTerminal.active.key, code: 7 }));
  assert.equal(await page.locator('#mascot').getAttribute('data-state'), 'error');
  assert.equal(await page.locator('.mascot-head').evaluate(element => getComputedStyle(element).animationName), 'none');
  const mascot = page.locator('#mascot');
  const mascotBox = await mascot.boundingBox();
  await mascot.click({ position: { x: mascotBox.width / 2, y: mascotBox.height - 12 } });
  assert.equal(await page.locator('#mascot').getAttribute('data-state'), 'success');
  await page.waitForFunction(() => document.querySelector('#mascot').dataset.state === 'idle');
  const resizeBuffer = await page.locator('#editor-input').inputValue();
  for (const [width, height] of [[1920, 1200], [1440, 900], [1024, 640], [800, 540]]) {
    await page.setViewportSize({ width, height });
    await page.locator('#editor-toggle').click();
    const editor = await page.locator('#editor-pane').boundingBox();
    const tools = await page.locator('.tools').boundingBox();
    assert(editor.x > 40 && editor.x + editor.width <= tools.x, `Editor fits beside tool bar at ${width}`);
    await page.locator('#terminal-toggle').click();
    const overlay = await shellPane.boundingBox();
    const code = await page.locator('#editor-pane').boundingBox();
    const toggle = await page.locator('.tools > #terminal-toggle:last-child').boundingBox();
    const flame = await page.locator('#terminal-toggle .flame-frames').boundingBox();
    const editorToggle = await page.locator('#editor-toggle').boundingBox();
    const companion = await mascot.boundingBox();
    assert.deepEqual(code, editor, `Opening Skullminal keeps the editor full-size at ${width}`);
    assert(overlay.x > code.x && overlay.x + overlay.width < code.x + code.width, `Overlay fits horizontally inside the editor at ${width}`);
    assert(overlay.y > code.y && overlay.y + overlay.height < code.y + code.height, `Overlay fits vertically inside the editor at ${width}`);
    assert(Math.abs(toggle.x + toggle.width / 2 - tools.x - tools.width / 2) <= 1, `Skullminal toggle is centered in the right toolbar at ${width}`);
    assert(Math.abs(toggle.y - editorToggle.y - editorToggle.height - 14) <= 1, `Skullminal toggle is in its original toolbar row at ${width}`);
    assert.deepEqual(flame, toggle, `Flame frames fill the Skullminal toggle evenly at ${width}`);
    assert(Math.abs(width - companion.x - companion.width - width * .012) <= 1, `Companion is anchored to the right at ${width}`);
    assert(Math.abs(height - companion.y - companion.height - height * .015) <= 1, `Companion is anchored to the bottom at ${width}`);
    assert.equal(await page.locator('#editor-input').inputValue(), resizeBuffer, 'Resizing preserves code');
  }
  await page.screenshot({ path: path.join(root, 'docs/layout-compact.png'), omitBackground: true });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#editor-toggle').click();
  assert((await page.locator('#editor-pane').evaluate(element => getComputedStyle(element).transitionDuration)).startsWith('0.4s'));
  await page.locator('#codex-toggle').click();
  assert((await page.locator('#editor-pane').evaluate(element => getComputedStyle(element).transitionDuration)).startsWith('0.2s'));
  assert((await page.locator('.terminal-pane').evaluate(element => getComputedStyle(element).transitionDuration)).startsWith('0.7s'));
  const slide = await shellPane.evaluate(element => {
    const position = () => ({ x: element.getBoundingClientRect().x, y: element.getBoundingClientRect().y });
    const start = position();
    document.querySelector('#terminal-toggle').click();
    getComputedStyle(element).transform;
    const transition = element.getAnimations().find(animation => animation.transitionProperty === 'transform');
    if (!transition) throw new Error('Skullminal has no slide transition');
    transition.pause();
    const duration = transition.effect.getTiming().duration;
    transition.currentTime = duration / 2;
    const middle = position();
    transition.finish();
    return { start, middle, end: position() };
  });
  assert(slide.start.x > slide.middle.x && slide.middle.x > slide.end.x, 'Skullminal slides from right to left');
  assert.equal(slide.start.y, slide.middle.y);
  assert.equal(slide.middle.y, slide.end.y);
  // Rapid toggles must leave keyboard focus in the final selected pane.
  await page.locator('#editor-toggle').click();
  await page.locator('#terminal-toggle').click();
  await page.locator('#editor-toggle').click();
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'editor-input');
  const frames = await page.locator('.flame-frames img').evaluateAll(elements => elements.map(element => element.getAnimations()[0]));
  assert.equal(frames.length, 5);
  await page.bringToFront();
  await page.evaluate(() => window.focus());
  await page.waitForFunction(() => !document.body.classList.contains('unfocused'));
  assert.equal(await page.locator('.mascot-head').evaluate(element => getComputedStyle(element).animationName), 'headshake');
  assert.equal(await page.locator('.mascot-body').evaluate(element => getComputedStyle(element).animationName), 'none');
  await page.locator('#mascot').click();
  assert.equal(await page.locator('.mascot-figure').evaluate(element => getComputedStyle(element).animationName), 'jump');
  // Freeze at the apex to inspect the PNG and the head separately from the body.
  await page.locator('.mascot-figure').evaluate(element => { const animation = element.getAnimations()[0]; animation.pause(); animation.currentTime = 360; });
  await page.screenshot({ path: path.join(root, 'docs/layout-companion-jump.png'), omitBackground: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await clickRail('#settings-toggle');
  assert.equal(await page.locator('#appearance-tab').getAttribute('aria-selected'), 'true');
  const themeBuffer = await page.locator('#editor-input').inputValue();
  const themeTerminal = await page.evaluate(() => window.glassTerminal.active.key);
  await page.locator('#theme').selectOption('dark');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await code.evaluate(element => getComputedStyle(element).color), 'rgb(252, 252, 250)');
  assert.equal(await page.evaluate(() => window.glassTerminal.active.term.options.theme.red), '#ff6188');
  await page.locator('#additional-settings summary').click();
  await page.locator('#ui-font').selectOption('serif');
  await page.locator('#code-font').selectOption('dejavu');
  await page.locator('#code-size').fill('17');
  await page.locator('#code-size').press('Tab');
  for (const [selector, value] of [['#background-color', '#252226'], ['#foreground-color', '#eeeeee'], ['#accent-color', '#fc9867']]) {
    await page.locator(selector).fill(value);
    await page.locator(selector).dispatchEvent('change');
  }
  assert.equal(await page.evaluate(() => window.glassTerminal.active.term.options.fontSize), 17);
  assert.equal(await page.locator('#editor-input').evaluate(element => getComputedStyle(element).fontSize), '17px');
  assert.equal(await page.evaluate(() => window.glassTerminal.active.term.options.theme.foreground), '#eeeeee');
  assert.equal(await page.locator('#editor-input').inputValue(), themeBuffer);
  assert.equal(await page.evaluate(() => window.glassTerminal.active.key), themeTerminal);
  await page.locator('#theme').selectOption('warm');
  assert.equal(await page.locator('#code-size').inputValue(), '13');
  assert.equal(await page.locator('#background-color').inputValue(), '#fff5e5');
  await page.locator('#theme').selectOption('dark');
  assert.equal(await page.locator('#code-size').inputValue(), '17');
  assert.equal(await page.locator('#accent-color').inputValue(), '#fc9867');
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('test-appearance')).appearance.dark?.accent === '#fc9867');
  await page.screenshot({ path: path.join(root, 'docs/layout-dark-settings.png'), omitBackground: true });
  await page.reload();
  await page.waitForFunction(() => window.previewReady);
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.evaluate(() => window.glassTerminal.active.term.options.fontSize), 17);
  await clickRail('#settings-toggle');
  await page.locator('#additional-settings summary').click();
  await page.locator('#reset-appearance').click();
  assert.equal(await page.locator('#background-color').inputValue(), '#2d2a2e');
  assert.equal(await page.locator('#code-size').inputValue(), '13');
  assert.equal(await page.locator('#ui-font').inputValue(), 'default');
  await page.locator('#theme').selectOption('light');
  assert.equal(await page.locator('#background-color').inputValue(), '#f8fbf8');
  await clickRail('#settings-toggle');
  assert.equal(await page.locator('.rail .brand').count(), 0);
  const filesBox = await page.locator('#files-toggle').boundingBox();
  const historyBox = await page.locator('#history-toggle').boundingBox();
  assert(filesBox.y <= 14 && filesBox.y + filesBox.height <= historyBox.y);
  assert(await page.locator('#files-toggle img').evaluate(img => img.complete && img.naturalWidth > 0));
  await page.evaluate(() => { window.glass.choosePath = async () => null; });
  const beforeCancel = await page.evaluate(() => window.glassTerminal.cwd);
  await clickRail('#files-toggle');
  await page.locator('#choose-file').click();
  assert.equal(await page.evaluate(() => window.glassTerminal.cwd), beforeCancel);
  await page.evaluate(() => { window.glass.choosePath = async () => ({ cwd: '/fixture/new-folder' }); });
  await clickRail('#files-toggle');
  await page.locator('#choose-folder').click();
  await page.waitForFunction(() => window.glassTerminal.cwd === '/fixture/new-folder');
  const shellToggle = page.locator('#terminal-toggle');
  await shellToggle.click();
  await page.waitForFunction(() => document.querySelector('#shell-cwd').textContent === '/fixture/new-folder');
  await shellToggle.click();
  const explorer = page.locator('#project-explorer');
  assert.equal(await explorer.locator('h2').textContent(), 'new-folder');
  assert.equal(await page.locator('.rail #project-explorer').count(), 0);
  await revealRail();
  await page.waitForFunction(() => {
    const rail = document.querySelector('.rail').getBoundingClientRect();
    return document.querySelector('#project-explorer').getBoundingClientRect().left === rail.right;
  });
  assert.equal((await rail.boundingBox()).width, railWidth);
  const explorerBox = await explorer.boundingBox();
  assert((await page.locator('.workspace').boundingBox()).x > explorerBox.x + explorerBox.width);
  await page.mouse.move(600, 150);
  await page.waitForFunction(() => document.querySelector('.rail').getBoundingClientRect().right <= 0);
  assert.equal((await explorer.boundingBox()).x, 0, 'The open explorer remains accessible when the rail retracts');
  await explorer.getByText('src', { exact: true }).click();
  await explorer.getByRole('button', { name: 'app.ts' }).click();
  await page.waitForFunction(() => document.querySelector('#editor-file').title === 'src/app.ts');
  assert.equal(await detectedLanguage.textContent(), 'TypeScript');
  await clickRail('#explorer-toggle');
  assert.equal(await page.locator('#explorer-toggle').getAttribute('aria-expanded'), 'false');
  await explorer.waitFor({ state: 'hidden' });
  await clickRail('#explorer-toggle');
  assert.equal(await explorer.getByRole('button', { name: 'app.ts' }).getAttribute('aria-current'), 'true');
  await shellToggle.click();
  await page.waitForFunction(() => document.querySelector('#shell-cwd').textContent === '/fixture/new-folder/src');
  const firstShell = await page.evaluate(() => window.testFreshShell);
  await page.evaluate(key => window.testTerminalEvent({ event: 'terminal:cwd', key, cwd: '/fixture/changed' }), firstShell);
  await shellToggle.click();
  await shellToggle.click();
  await page.waitForFunction(key => window.testFreshShell !== key && document.querySelector('#shell-cwd').textContent === '/fixture/new-folder/src', firstShell);
  await shellToggle.click();
  await page.locator('#editor-input').fill('unsaved folder draft');
  await page.evaluate(() => { window.glass.choosePath = async () => ({ cwd: '/fixture/elsewhere', path: 'chosen.rs' }); });
  await clickRail('#files-toggle');
  await page.locator('#choose-file').click();
  await page.waitForFunction(() => document.querySelector('#editor-file').textContent === 'chosen.rs');
  assert.equal(await detectedLanguage.textContent(), 'Rust');
  assert.equal(await page.locator('.workspace').getAttribute('data-view'), 'editor');
  await page.evaluate(() => { window.glass.choosePath = async () => ({ cwd: '/fixture/new-folder' }); });
  await clickRail('#files-toggle');
  await page.locator('#choose-folder').click();
  await page.waitForFunction(() => document.querySelector('#editor-input').value === 'unsaved folder draft');
  await clickRail('#files-toggle');
  await page.locator('#choose-file').press('Escape');
  assert.equal(await page.locator('#files-menu').isVisible(), false);
  await clickRail('#settings-toggle');
  await page.locator('#appearance-tab').press('ArrowRight');
  assert.equal(await page.locator('#keystrokes-tab').getAttribute('aria-selected'), 'true');
  await page.locator('[data-assign-keystroke="files-toggle"]').click();
  await page.keyboard.press('Control+Alt+Digit1');
  await page.waitForFunction(() => document.querySelector('#files-toggle').getAttribute('aria-keyshortcuts') === 'Control+Alt+1');
  await page.reload();
  await page.waitForFunction(() => window.previewReady);
  await page.keyboard.press('Control+Alt+Digit1');
  assert.equal(await page.locator('#files-menu').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.locator('#codex-toggle').click();
  await page.evaluate(() => new Promise(resolve => {
    window.glassTerminal.active.term.write('\x1b[?1049h\x1b[?1000h\x1b[?1006h', resolve);
  }));
  await page.locator('#terminal-host .xterm-screen').hover();
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => window.testTerminalInput.filter(item => item.data.startsWith('\x1b[<64;')).length === 3);
  await page.evaluate(() => new Promise(resolve => {
    window.glassTerminal.active.term.write('\x1b[?1006l\x1b[?1000l\x1b[?1049l', resolve);
  }));
  await page.locator('#editor-toggle').click();
  const runButton = page.locator('#editor-run');
  const runSwitch = page.locator('#shell-run-switch');
  await code.fill('const draft = true;\n');
  assert.equal(await page.locator('#editor-run-label').innerText(), 'Save & Run');
  await page.evaluate(() => {
    const choosePath = window.glass.choosePath;
    window.glass.choosePath = async value => {
      window.testPathChoice = value;
      return value.kind === 'save' ? null : choosePath(value);
    };
  });
  await runButton.click();
  await page.waitForFunction(() => window.testPathChoice?.kind === 'save' && !document.querySelector('#editor-run').disabled);
  assert.equal(await page.evaluate(() => window.testRun), undefined, 'canceling the save picker cancels the run');
  page.once('dialog', dialog => dialog.accept());
  await clickRail('#files-toggle');
  await page.locator('#choose-file').click();
  await page.waitForFunction(() => document.querySelector('#editor-file').title === 'src/demo.js');
  await code.fill('const savedBeforeRun = true;\n');
  await runButton.click();
  await page.waitForFunction(() => window.testRun?.savedFile?.text === 'const savedBeforeRun = true;\n');
  const firstRun = await page.evaluate(() => window.testRun);
  assert.deepEqual(firstRun.file, { cwd: '/fixture/default', path: 'src/demo.js' });
  assert.equal(firstRun.cwd, '/fixture/default/src');
  assert.equal(firstRun.savedFile.path, 'src/demo.js');
  await page.evaluate(key => {
    window.testTerminalEvent({ event: 'terminal:data', key, data: 'test passed\r\n' });
    window.testTerminalEvent({ event: 'terminal:exit', key, code: 0 });
  }, firstRun.key);
  const runRows = page.locator('#shell-host .terminal-session:not([hidden]) .xterm-rows');
  await runRows.getByText('Run exited with code 0.', { exact: true }).waitFor();
  await shellToggle.click();
  await shellToggle.click();
  await runRows.getByText('test passed', { exact: true }).waitFor();
  await runSwitch.click();
  await page.waitForFunction(() => document.querySelector('#shell-run-switch').textContent === 'Run output');
  await runSwitch.click();
  await runRows.getByText('test passed', { exact: true }).waitFor();
  await shellToggle.click();
  await page.locator('#editor-new').click();
  await code.fill('print("first save")\n');
  await page.evaluate(() => {
    window.glass.choosePath = async value => {
      window.testPathChoice = value;
      return { cwd: '/fixture/outside', path: 'nested/new.PY' };
    };
  });
  await page.locator('#editor-save').click();
  await page.waitForFunction(() => document.querySelector('#editor-file').textContent === 'new.PY');
  assert.equal(await detectedLanguage.textContent(), 'Python');
  await shellToggle.click();
  await page.waitForFunction(() => document.querySelector('#shell-cwd').textContent === '/fixture/outside/nested');
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(root, 'docs/visual-verification.json'), JSON.stringify({ result: 'passed', viewports: ['1920×1200','1440×900','1024×640','800×540'], checks: ['Runedex title','editor open/save bridge','hover navigation and separate project explorer','editor language and text color','Skullminal slide and localized overlay over editor and Codex','five SVG frames','0.4/0.2/0.7 second transitions','rapid toggle focus','buffers survive view changes and resize','transparent renderer','history search/resume and project shortcuts','account and fog','ANSI output and modified Enter','mascot activity','reduced motion','no renderer exceptions'], bridge: 'isolated test double', desktopBackdropVerified: false }, null, 2));
  console.log('PASS: terminal renderer interactions and screenshots in docs/. Bridge used isolated fixtures; see verify:backend for real PTY checks.');
} finally { await browser.close(); }
