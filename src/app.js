const $ = selector => document.querySelector(selector);
const defaultPins = [
  { name: 'Runedex', path: '~/codex-glass', icon: 'terminal' },
  { name: 'Work', path: '~/Desktop/Work', icon: 'layers' },
  { name: 'Source', path: '~/src', icon: 'sparkles' },
  { name: 'Home', path: '~', icon: 'code' }
];
const projectArtwork = ['hou9.jpeg', 'spider-man.jpeg', 'lodestar.jpeg', 'snorlax.jpeg'];
let histories = [];
let chatPins = [];
let config = { pins: defaultPins, fog: .8 };
let drawerPinned = false;
let hoverTimer;
let stateTimer;
let selectedPin = -1;
let terminal;
let shellTerminal;
let shellStart = Promise.resolve();
let shellRequest = 0;
let editor;
let projectTree;
let viewTimer;
let historyLoading = false;
let blurFrame = 0;
let settingsSave = Promise.resolve();
let chatPinsSave = Promise.resolve();
const reloadButton = $('#reload-rune');
const startupOverlay = $('#rune-opening');
const startupGlass = $('#rune-opening-glass');
const startupWorkspace = $('#rune-workspace');
const modeButton = $('#mode-toggle');
const leftSidebar = $('.left-sidebar');
const rail = $('.rail');
const historyToggle = $('#history-toggle');
const historyDrawer = $('#history-drawer');
const runButton = $('#editor-run');
const shellRunSwitch = $('#shell-run-switch');
let runBusy = false;
$('.rail-edge').addEventListener('pointerenter', () => { leftSidebar.dataset.hover = ''; });
leftSidebar.addEventListener('pointerleave', () => { delete leftSidebar.dataset.hover; });
const modeLabels = { all: 'All', discussion: 'Discuss', work: 'Work' };
const reloadStorageKey = 'rune-reload-state';
const settingsTabs = ['account', 'appearance', 'keystrokes'];
const pinIcon = '<svg aria-hidden="true"><use href="#i-pin"/></svg>';
const chatSlots = Array.from({ length: 5 }, (_, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = `chat-slot-${index + 1}`;
  button.className = 'chat-slot';
  button.hidden = true;
  button.innerHTML = `${pinIcon}<span aria-hidden="true">${index + 1}</span>`;
  button.addEventListener('click', () => openConversation(chatForSlot(index)));
  $('#chat-pins').append(button);
  return button;
});
const keystrokes = window.createRuneKeystrokes(bindings => window.glass?.saveKeystrokes(bindings), target => {
  if (startupWorkspace.inert) return;
  if (target !== reloadButton) dismissMenusOutside(target);
  target.click();
}, chatSlots);
function saveSetting(save) {
  settingsSave = settingsSave.then(save).catch(() => showError('Could not save appearance settings.'));
}
function selectSettingsTab(tab) {
  if (tab !== 'keystrokes') keystrokes.cancel();
  for (const name of settingsTabs) {
    const selected = name === tab;
    $(`#${name}-tab`).setAttribute('aria-selected', String(selected));
    $(`#${name}-tab`).tabIndex = selected ? 0 : -1;
    $(`#${name}-panel`).hidden = !selected;
  }
}
function applyAppearance() {
  const appearance = window.runeAppearance.resolve(config);
  config.theme = appearance.theme;
  const style = document.documentElement.style;
  document.documentElement.dataset.theme = appearance.theme;
  style.colorScheme = appearance.theme === 'dark' ? 'dark' : 'light';
  const rgb = [1, 3, 5].map(offset => parseInt(appearance.background.slice(offset, offset + 2), 16)).join(',');
  for (const property of ['--rail-tint', '--drawer-tint']) {
    if (config.appearance?.[appearance.theme]?.background) style.setProperty(property, rgb);
    else style.removeProperty(property);
  }
  for (const [key, value] of Object.entries({
    '--glass-tint': rgb, '--ink': appearance.foreground, '--muted': appearance.muted,
    '--green': appearance.accent, '--ui-font': appearance.uiFamily, '--mono': appearance.codeFamily,
    '--code-size': appearance.codeSize + 'px', '--code-line': Math.round(appearance.codeSize * 20 / 13) + 'px',
    '--editor-ink': appearance.editor, '--selection': appearance.selection
  })) style.setProperty(key, value);
  $('#theme').value = appearance.theme;
  $('#custom-theme-name').textContent = $('#theme').selectedOptions[0].textContent;
  document.querySelectorAll('[data-appearance]').forEach(input => { input.value = appearance[input.dataset.appearance]; });
  terminal?.setAppearance(appearance);
  shellTerminal?.setAppearance(appearance);
  syncBlurRegions();
}
function syncBlurRegions() {
  if (!window.glass?.setBlurRegions || config.nativeBlur === false) return;
  cancelAnimationFrame(blurFrame);
  blurFrame = requestAnimationFrame(() => {
    // Frost the entire native window, including the space between/below cards.
    // CSS backdrop-filter can only blur content inside this WebView.
    const regions = [{ x: 0, y: 0, width: window.innerWidth,
      height: window.innerHeight, radius: 0 }];
    window.glass.setBlurRegions(regions).catch(() => showError('Desktop blur is unavailable.'));
  });
}
function showError(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
}
function updateMode(mode, pending, issue) {
  const label = `${modeLabels[mode]} mode`;
  modeButton.dataset.mode = mode;
  if (pending) modeButton.dataset.pending = '';
  else delete modeButton.dataset.pending;
  modeButton.title = pending ? `${modeLabels[pending]} mode pending` : issue ? `${label}. ${issue}` : label;
  modeButton.setAttribute('aria-label', pending || issue ? modeButton.title : `${label}. Switch mode.`);
  modeButton.setAttribute('aria-busy', String(Boolean(pending)));
  $('#mode-letter').textContent = modeLabels[pending || mode][0];
}
modeButton.addEventListener('click', () => {
  if (!window.previewReady) return;
  $('#toast').hidden = true;
  setWorkspaceView('terminal');
  terminal.cycleMode();
});
function focusWorkspace() {
  if (!$('#shell-pane').inert) shellTerminal?.focus();
  else if ($('.workspace').dataset.view === 'terminal') terminal?.focus();
  else editor?.focus();
  syncBlurRegions();
}
function setWorkspaceView(view, shellOpen = false, focus = true) {
  clearTimeout(viewTimer);
  const workspace = $('.workspace');
  const viewChanged = workspace.dataset.view !== view;
  workspace.dataset.view = view;
  workspace.dataset.shellOpen = String(shellOpen);
  const codexOpen = view === 'terminal';
  $('#editor-pane').inert = codexOpen || shellOpen;
  $('.terminal-pane').inert = !codexOpen || shellOpen;
  $('#shell-pane').inert = !shellOpen;
  if (!shellOpen) shellRequest++;
  $('#editor-toggle').setAttribute('aria-pressed', String(!codexOpen));
  $('#codex-toggle').setAttribute('aria-pressed', String(codexOpen));
  $('#terminal-toggle').setAttribute('aria-expanded', String(shellOpen));
  renderChatSlots();
  if (!focus) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (viewChanged && !reduced) viewTimer = setTimeout(focusWorkspace, codexOpen ? 700 : 400);
  else focusWorkspace();
}
$('#editor-toggle').addEventListener('click', () => setWorkspaceView('editor'));
$('#codex-toggle').addEventListener('click', () => setWorkspaceView('terminal'));
function queueShell(start) {
  const request = ++shellRequest;
  shellStart = shellStart.then(async () => {
    if (request !== shellRequest || $('#shell-pane').inert) return;
    await start();
    updateShellRunSwitch();
  }).catch(error => showError(error.message));
  return shellStart;
}
function updateShellRunSwitch() {
  const run = shellTerminal.runSession(editor.cwd);
  shellRunSwitch.hidden = !run;
  shellRunSwitch.textContent = run && shellTerminal.active === run ? 'Shell' : 'Run output';
}
function openShell(forceInteractive = false) {
  queueShell(async () => {
    const cwd = editor.shellCwd || terminal.cwd || config.initialCwd;
    const hasFile = Boolean(editor.runFile);
    const run = shellTerminal.runSession(editor.cwd);
    if (!forceInteractive && run && run.cwd === cwd && shellTerminal.active === run) shellTerminal.focus();
    else if ((forceInteractive || (hasFile && !projectTree.cwd)) && shellTerminal.showInteractiveShell(cwd)) return;
    else await shellTerminal.start({ cwd, fresh: hasFile || Boolean(projectTree.cwd) });
  });
}
$('#terminal-toggle').addEventListener('click', () => {
  if (!window.previewReady) return;
  const open = $('#shell-pane').inert;
  setWorkspaceView($('.workspace').dataset.view, open);
  if (open) openShell();
});
shellRunSwitch.addEventListener('click', () => {
  const cwd = editor.cwd;
  const run = shellTerminal.runSession(cwd);
  if (!run) return;
  if (shellTerminal.active === run) openShell(true);
  else queueShell(() => shellTerminal.showRun(cwd));
});

function updateRunControls(dirty = editor?.dirty) {
  $('#editor-run-label').textContent = dirty ? 'Save & Run' : 'Run';
  runButton.disabled = !window.glass?.terminalStart || runBusy;
  runButton.title = window.glass?.terminalStart ? 'Run the active file' : 'Run is available in the Rune desktop app.';
}
runButton.addEventListener('click', async () => {
  if (!window.previewReady || choosingPath || editor.busy || runBusy) return;
  if (!editor.runFile && !editor.dirty) {
    showError('Open a file or write some code to run.');
    return;
  }
  const cwd = editor.cwd;
  runBusy = true;
  updateRunControls();
  try {
    if (editor.dirty && !await editor.save()) return;
    if (editor.cwd !== cwd) return;
    if (editor.dirty) throw new Error('The file changed while saving. Use Save & Run again.');
    const runFile = editor.runFile;
    $('#toast').hidden = true;
    setWorkspaceView('editor', true);
    await queueShell(async () => {
      if (editor.cwd !== cwd) return;
      try {
        const result = await shellTerminal.start({ cwd, runFile });
        if (result?.alreadyRunning) showError('A file is already running for this project. Press Ctrl+C in Run output to stop it.');
      } catch (error) {
        setWorkspaceView('editor');
        throw error;
      }
    });
  } catch (error) {
    showError(error.message);
  } finally {
    runBusy = false;
    updateRunControls();
  }
});

function setEditorProject(cwd, showTree = false) {
  editor.setProject(cwd);
  if (showTree || (projectTree.cwd && projectTree.cwd !== cwd)) projectTree.setProject(cwd);
}

function setFilesMenu(open) {
  $('#files-menu').hidden = !open;
  $('#files-toggle').setAttribute('aria-expanded', String(open));
}
$('#files-toggle').addEventListener('click', () => {
  const open = $('#files-menu').hidden;
  setFilesMenu(open);
  if (open) $('#choose-file').focus();
});
let choosingPath = false;
async function choosePath(kind, returnToEditor = false) {
  setFilesMenu(false);
  if (choosingPath || editor?.busy) return;
  if (!window.glass?.choosePath) {
    showError('File and folder selection is available in the Runedex desktop app.');
    return;
  }
  choosingPath = true;
  try {
    const selection = await window.glass.choosePath({ kind, cwd: editor.cwd });
    if (!selection) return;
    if (editor.busy) throw new Error('Wait for the file operation to finish before switching projects.');
    setEditorProject(selection.cwd, kind === 'folder');
    if (selection.cwd !== terminal.cwd) {
      try { await terminal.start({ cwd: selection.cwd }); }
      catch (error) { showError(error.message); }
      selectedPin = -1;
      document.querySelectorAll('.project-tile').forEach(tile => tile.setAttribute('aria-pressed', 'false'));
    }
    setWorkspaceView('editor');
    if (selection.path) await editor.open(selection.path);
  } catch (error) { showError(error.message); }
  finally {
    choosingPath = false;
    if (returnToEditor) focusWorkspace();
    else $('#files-toggle').focus();
  }
}
$('#choose-file').addEventListener('click', () => choosePath('file'));
$('#choose-folder').addEventListener('click', () => choosePath('folder'));
$('#editor-pane').addEventListener('keydown', event => {
  if (!window.previewReady || !(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'o') return;
  event.preventDefault();
  choosePath('file', true);
});
function setMascot(state) {
  clearTimeout(stateTimer);
  $('#mascot').dataset.state = state;
  $('#mascot').setAttribute('aria-label', `Companion: ${state}. Click to jump.`);
  if (state === 'success' || state === 'error') stateTimer = setTimeout(() => setMascot('idle'), 2200);
}
function setDrawer(open, focus = false, refresh = true) {
  clearTimeout(hoverTimer);
  const wasOpen = historyToggle.getAttribute('aria-expanded') === 'true';
  historyDrawer.classList.toggle('open', open);
  historyDrawer.inert = !open;
  historyToggle.setAttribute('aria-expanded', String(open));
  if (!open) delete historyDrawer.dataset.settled;
  else if (!wasOpen) settleHistoryDrawer(refresh);
  if (focus && open) $('#history-search').focus();
  if (open && refresh) refreshHistory();
  syncBlurRegions();
}
function setMenu(open) {
  $('#account-menu').hidden = !open;
  $('#account-toggle').setAttribute('aria-expanded', String(open));
  if (open) refreshAccount();
  else keystrokes.cancel();
  syncBlurRegions();
}
async function selectProject(pin, index) {
  if (editor?.busy) { showError('Wait for the file operation to finish before switching projects.'); return; }
  try {
    const result = await terminal.start({ cwd: pin.path });
    if (!result) return;
    setEditorProject(result.cwd);
    if (!$('#shell-pane').inert) openShell();
    selectedPin = index;
    renderChatSlots();
    $('#toast').hidden = true;
    document.querySelectorAll('.project-tile').forEach((tile, i) => tile.setAttribute('aria-pressed', String(i === selectedPin)));
  } catch (error) { showError(error.message); setMascot('error'); }
}
function renderPins() {
  $('#project-grid').replaceChildren();
  config.pins.slice(0, 4).forEach((pin, index) => {
    const tile = document.createElement('button');
    tile.className = 'project-tile glass';
    tile.setAttribute('aria-pressed', String(index === selectedPin));
    tile.setAttribute('aria-label', pin.name);
    const image = document.createElement('img');
    image.className = 'project-image';
    image.src = `../assets/projects/${projectArtwork[index]}`;
    image.alt = '';
    image.draggable = false;
    const title = document.createElement('span');
    title.className = 'project-title';
    title.textContent = pin.name;
    tile.append(title, image);
    tile.addEventListener('click', () => selectProject(pin, index));
    $('#project-grid').append(tile);
  });
}
function chatForSlot(index) {
  const pin = chatPins[index];
  return pin && (histories.find(item => item.id === pin.id) || pin);
}

function renderChatSlots() {
  $('#chat-pins').hidden = !chatPins.some(Boolean);
  for (const [index, button] of chatSlots.entries()) {
    const item = chatForSlot(index);
    button.hidden = !item;
    if (!item) continue;
    button.title = item.title;
    button.setAttribute('aria-label', `Pinned chat ${index + 1}: ${item.title}`);
    if (terminal?.active?.key === `resume:${item.id}`) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

async function openConversation(item) {
  if (!item) return;
  if (editor?.busy) { showError('Wait for the file operation to finish before switching projects.'); return; }
  try {
    const result = await terminal.start({ cwd: item.cwd, sessionId: item.id });
    if (!result) return;
    setEditorProject(result.cwd);
    setWorkspaceView('terminal');
    $('#toast').hidden = true;
    selectedPin = -1;
    document.querySelectorAll('.project-tile').forEach(tile => tile.setAttribute('aria-pressed', 'false'));
    drawerPinned = false;
    setDrawer(false);
    terminal.focus();
  } catch (error) { showError(error.message); }
}

function changeChatPin(item, pinned, button) {
  chatPinsSave = chatPinsSave.then(async () => {
    chatPins = await window.glass.changeChatPin({ id: item.id, title: item.title, cwd: item.cwd, pinned });
    const focused = document.activeElement === button;
    $('#toast').hidden = true;
    renderChatSlots();
    renderHistory($('#history-search').value, focused ? item.id : undefined);
  }).catch(error => showError(error.message));
}

function renderHistory(query = '', focusPinId) {
  const container = $('#history-list');
  container.replaceChildren();
  const filter = item => `${item.title} ${item.cwd}`.toLowerCase().includes(query.toLowerCase());
  const pinned = chatSlots.map((_, index) => chatForSlot(index)).filter(Boolean);
  const pinnedIds = new Set(pinned.map(item => item.id));
  const items = histories.filter(item => !pinnedIds.has(item.id) && filter(item));
  const groups = [
    ['Pinned chats', pinned.filter(filter)],
    ...['Today', 'Yesterday', 'Earlier'].map(group => [group, items.filter(item => item.date === group)])
  ];
  let focusPin;
  for (const [group, matches] of groups) {
    if (!matches.length) continue;
    const section = document.createElement('section');
    section.className = 'history-group';
    const heading = document.createElement('h3');
    heading.textContent = group;
    section.append(heading);
    for (const item of matches) {
      const row = document.createElement('div');
      row.className = 'history-row';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'history-item';
      const title = document.createElement('strong');
      title.textContent = item.title;
      const info = document.createElement('span');
      const cwd = document.createElement('span');
      cwd.className = 'history-path';
      cwd.textContent = item.cwd;
      const date = document.createElement('span');
      date.textContent = item.ago || '';
      info.append(cwd, date);
      button.append(title, info);
      button.addEventListener('click', () => openConversation(item));
      row.append(button);
      if (window.glass?.changeChatPin) {
        const pin = document.createElement('button');
        const isPinned = pinnedIds.has(item.id);
        pin.type = 'button';
        pin.className = 'history-pin';
        pin.innerHTML = pinIcon;
        pin.title = isPinned ? 'Unpin chat' : 'Pin chat';
        pin.setAttribute('aria-label', `Pin chat: ${item.title}`);
        pin.setAttribute('aria-pressed', String(isPinned));
        pin.addEventListener('click', () => changeChatPin(item, !isPinned, pin));
        if (item.id === focusPinId) focusPin = pin;
        row.append(pin);
      }
      section.append(row);
    }
    container.append(section);
  }
  if (!container.childElementCount) {
    const empty = document.createElement('p');
    empty.className = 'empty-history';
    empty.textContent = 'No conversations found.';
    container.append(empty);
  }
  if (focusPinId) (focusPin || $('#history-search')).focus();
}

async function refreshChatPins() {
  if (!window.glass?.listChatPins) return;
  const pending = chatPinsSave;
  await pending;
  const pins = await window.glass.listChatPins();
  if (chatPinsSave === pending) chatPins = pins;
}
async function refreshHistory() {
  if (!window.glass?.listHistory || historyLoading) return;
  historyLoading = true;
  try {
    [histories] = await Promise.all([window.glass.listHistory(), refreshChatPins()]);
    renderChatSlots();
    renderHistory($('#history-search').value);
  } catch (error) { showError(error.message); }
  finally { historyLoading = false; }
}
async function refreshAccount() {
  if (!window.glass?.readAccount) return;
  try {
    const account = await window.glass.readAccount();
    const name = account.name || 'Account';
    $('.account-name').textContent = name;
    $('#account-name').textContent = name;
    $('#account-name').title = account.email || '';
    document.querySelectorAll('.avatar').forEach(element => { element.textContent = name[0].toUpperCase(); });
    $('#login-status').textContent = account.loggedIn ? 'Signed in' : 'Signed out';
    $('#account-plan').textContent = account.loggedIn ? account.plan || 'Unknown' : '—';
    $('#sign-out').disabled = !account.loggedIn;
    $('#sign-out').hidden = !account.loggedIn;
    $('#sign-in').hidden = account.loggedIn;
  } catch { $('#login-status').textContent = 'Unavailable'; }
}
function setFog(value) {
  const fog = Math.min(1, Math.max(.65, Number(value) || .8));
  document.documentElement.style.setProperty('--fog', fog);
  $('#fog').value = Math.round(fog * 100);
  $('#fog-value').value = `${Math.round(fog * 100)}%`;
}
function historyDrawerSlide() {
  return historyDrawer.getAnimations?.().find(animation => animation.transitionProperty === 'transform' &&
    (animation.pending || animation.playState === 'running'));
}
function settleHistoryDrawer(closeOnLeave) {
  if (historyDrawer.inert || Object.hasOwn(historyDrawer.dataset, 'settled')) return;
  const slide = historyDrawerSlide();
  if (slide) {
    const check = () => settleHistoryDrawer(closeOnLeave);
    slide.finished.then(check, check);
    return;
  }
  historyDrawer.dataset.settled = '';
  if (closeOnLeave) scheduleHistoryClose();
}
function scheduleHistoryOpen() {
  if (!historyDrawer.inert || rail.getBoundingClientRect().left < 0 || !historyToggle.matches(':hover') || historyDrawerSlide()) return;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if (historyDrawer.inert && rail.getBoundingClientRect().left >= 0 && historyToggle.matches(':hover') && !historyDrawerSlide()) setDrawer(true);
  }, 180);
}
function scheduleHistoryClose() {
  clearTimeout(hoverTimer);
  if (drawerPinned || !Object.hasOwn(historyDrawer.dataset, 'settled')) return;
  hoverTimer = setTimeout(() => {
    if (!drawerPinned && !historyToggle.matches(':hover') && !historyDrawer.matches(':hover') &&
      !historyDrawer.contains(document.activeElement)) setDrawer(false);
  }, 180);
}
historyToggle.addEventListener('click', () => {
  drawerPinned = !drawerPinned;
  setDrawer(drawerPinned, drawerPinned);
});
historyToggle.addEventListener('mouseenter', () => {
  clearTimeout(hoverTimer);
  scheduleHistoryOpen();
});
historyToggle.addEventListener('mouseleave', scheduleHistoryClose);
historyDrawer.addEventListener('mouseenter', () => clearTimeout(hoverTimer));
historyDrawer.addEventListener('mouseleave', scheduleHistoryClose);
rail.addEventListener('transitionend', event => {
  if (event.target === rail && event.propertyName === 'transform') scheduleHistoryOpen();
});
$('#history-close').addEventListener('click', () => {
  drawerPinned = false;
  setDrawer(false);
  $('#history-toggle').focus();
});
$('#history-search').addEventListener('input', event => renderHistory(event.target.value));
$('#account-toggle').addEventListener('click', () => { selectSettingsTab('account'); setMenu($('#account-menu').hidden); });
$('#settings-toggle').addEventListener('click', () => { selectSettingsTab('appearance'); setMenu(true); $('#theme').focus(); });
for (const [index, name] of settingsTabs.entries()) {
  $(`#${name}-tab`).addEventListener('click', () => selectSettingsTab(name));
  $(`#${name}-tab`).addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? settingsTabs.length - 1 :
      (index + step + settingsTabs.length) % settingsTabs.length;
    const next = settingsTabs[nextIndex];
    selectSettingsTab(next);
    $(`#${next}-tab`).focus();
  });
}
function dismissMenusOutside(target) {
  if (!target.closest('#files-menu, #files-toggle')) setFilesMenu(false);
  if (!target.closest('.account-menu, .account-area, #settings-toggle')) setMenu(false);
  if (!target.closest('.history-drawer, #history-toggle')) { drawerPinned = false; setDrawer(false); }
}
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('#reload-rune')) dismissMenusOutside(event.target);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    setFilesMenu(false); drawerPinned = false; setDrawer(false); setMenu(false);
  }
});
$('#new-session').addEventListener('click', async () => {
  try {
    await terminal.start({ cwd: editor.cwd || terminal.cwd || config.initialCwd, fresh: true });
    setWorkspaceView('terminal');
    $('#toast').hidden = true;
    selectedPin = -1;
    document.querySelectorAll('.project-tile').forEach(tile => tile.setAttribute('aria-pressed', 'false'));
  } catch (error) { showError(error.message); }
});
$('#sign-in').addEventListener('click', async () => {
  try { await terminal.start({ cwd: config.initialCwd, mode: 'login', fresh: true }); setMenu(false); setWorkspaceView('terminal'); }
  catch (error) { showError(error.message); }
});
$('#sign-out').addEventListener('click', async () => {
  $('#sign-out').disabled = true;
  try { await window.glass.logout(); await refreshAccount(); }
  catch (error) { showError(error.message); $('#sign-out').disabled = false; }
});
$('#fog').addEventListener('input', event => setFog(Number(event.target.value) / 100));
$('#fog').addEventListener('change', event => {
  config.fog = Number(event.target.value) / 100;
  const value = config.fog;
  saveSetting(() => window.glass?.saveFog(value));
});
$('#theme').addEventListener('change', event => {
  config.theme = event.target.value;
  applyAppearance();
  const value = config.theme;
  saveSetting(() => window.glass?.saveTheme(value));
});
document.querySelectorAll('[data-appearance]').forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checkValidity()) { input.reportValidity(); return; }
    const theme = config.theme;
    const settings = { ...config.appearance?.[theme], [input.dataset.appearance]: input.type === 'number' ? Number(input.value) : input.value };
    window.runeAppearance.validate(theme, settings);
    config.appearance = { ...config.appearance, [theme]: settings };
    applyAppearance();
    saveSetting(() => window.glass?.saveAppearance({ theme, settings }));
  });
});
$('#reset-appearance').addEventListener('click', () => {
  const theme = config.theme;
  config.appearance = { ...config.appearance, [theme]: {} };
  applyAppearance();
  saveSetting(() => window.glass?.saveAppearance({ theme, settings: {} }));
});
document.querySelectorAll('[data-window]').forEach(button => {
  button.addEventListener('click', () => window.glass?.windowAction(button.dataset.window));
});
function focusState() { document.body.classList.toggle('unfocused', document.hidden || !document.hasFocus()); }
$('#mascot').addEventListener('click', () => {
  setMascot('idle');
  // Restart a jump even when clicked again before the previous one settles.
  void $('#mascot').offsetWidth;
  setMascot('success');
});
// Keep the periodic jump independent of terminal activity and status timers.
setInterval(() => {
  if (document.hidden || !document.hasFocus() || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  $('#mascot').classList.add('periodic-jump');
}, 30000);
$('.mascot-figure').addEventListener('animationend', event => {
  if (event.animationName === 'jump') $('#mascot').classList.remove('periodic-jump');
});
window.addEventListener('blur', focusState);
window.addEventListener('focus', focusState);
window.addEventListener('codex-account-refresh', refreshAccount);
window.addEventListener('resize', syncBlurRegions);
$('#history-drawer').addEventListener('transitionend', syncBlurRegions);
document.addEventListener('visibilitychange', focusState);
focusState();

function restoreFocus({ id, start, end, direction }) {
  const element = id && document.getElementById(id);
  if (element) {
    element.focus({ preventScroll: true });
    if (typeof start === 'number') element.setSelectionRange?.(start, end, direction);
  } else focusWorkspace();
}

async function reloadRune() {
  if (!window.previewReady) return;
  if (choosingPath || editor.busy || runBusy || terminal.busy || shellTerminal.busy) {
    showError('Wait for the current file or session operation to finish before reloading.');
    return;
  }
  const focused = document.activeElement;
  const focus = { id: focused?.id, start: focused?.selectionStart, end: focused?.selectionEnd, direction: focused?.selectionDirection };
  window.previewReady = false;
  document.body.inert = true;
  reloadButton.disabled = true;
  clearTimeout(viewTimer);
  let paused = false;
  try {
    await Promise.all([shellStart, settingsSave, chatPinsSave, keystrokes.flush()]);
    if (window.glass?.beginReload) {
      await window.glass.beginReload();
      paused = true;
    }
    const [codex, shell] = await Promise.all([terminal.snapshot(), shellTerminal.snapshot()]);
    const state = JSON.stringify({ codex, shell, focus, editor: editor.snapshot(), explorer: projectTree.snapshot(),
      view: $('.workspace').dataset.view, shellOpen: !$('#shell-pane').inert,
      pinPath: config.pins[selectedPin]?.path, filesOpen: !$('#files-menu').hidden,
      settingsOpen: !$('#account-menu').hidden, settingsTab: settingsTabs.find(tab => $(`#${tab}-tab`).getAttribute('aria-selected') === 'true'),
      settingsScroll: $('#account-menu').scrollTop, additionalSettings: $('#additional-settings').open,
      histories, drawerOpen: !$('#history-drawer').inert, drawerPinned,
      historyQuery: $('#history-search').value, historyScroll: $('#history-list').scrollTop,
      toast: $('#toast').hidden ? null : $('#toast').textContent });
    if (paused) {
      const chunkSize = 131072;
      for (let offset = 0; offset < state.length; offset += chunkSize) {
        await window.glass.reloadChunk(state.slice(offset, offset + chunkSize));
      }
      editor.setReloading(true);
      await window.glass.applyReload();
    } else {
      window.sessionStorage.setItem(reloadStorageKey, state);
      editor.setReloading(true);
      window.location.reload();
    }
  } catch (error) {
    if (paused) await window.glass.finishReload().catch(() => {});
    editor.setReloading(false);
    document.body.inert = false;
    reloadButton.disabled = false;
    window.previewReady = true;
    restoreFocus(focus);
    showError(`Could not reload Runedex. ${error.message}`);
  }
}
reloadButton.addEventListener('mousedown', event => event.preventDefault());
reloadButton.addEventListener('click', reloadRune);

async function readReloadState() {
  if (!window.glass?.reloadChunk) {
    try { return JSON.parse(window.sessionStorage?.getItem(reloadStorageKey) || 'null'); }
    catch { return null; }
  }
  const chunks = [];
  for (let index = 0; ; index++) {
    const chunk = await window.glass.reloadChunk(index);
    if (chunk == null) break;
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(chunks.join('')) : null;
}

async function restoreWorkspace(state) {
  const { view, shellOpen, pinPath, settingsTab, settingsOpen, filesOpen, drawerOpen, historyQuery, toast } = state;
  selectedPin = config.pins.findIndex(pin => pin.path === pinPath);
  renderPins();
  setWorkspaceView(view, shellOpen, false);
  editor.restore(state.editor);
  if (state.explorer) projectTree.setProject(state.explorer.cwd, state.explorer);
  await Promise.all([terminal.restore(state.codex), shellTerminal.restore(state.shell)]);
  updateShellRunSwitch();
  histories = state.histories;
  renderChatSlots();
  drawerPinned = state.drawerPinned;
  $('#history-search').value = historyQuery;
  renderHistory(historyQuery);
  setDrawer(drawerOpen, false, false);
  $('#history-list').scrollTop = state.historyScroll;
  selectSettingsTab(settingsTab || 'account');
  setMenu(settingsOpen);
  $('#additional-settings').open = state.additionalSettings;
  $('#account-menu').scrollTop = state.settingsScroll;
  setFilesMenu(filesOpen);
  if (toast != null) showError(toast);
  if (window.glass?.finishReload) await window.glass.finishReload();
  else window.sessionStorage.removeItem(reloadStorageKey);
}

function showStartupWorkspace() {
  startupOverlay.hidden = true;
  startupGlass.hidden = true;
  startupWorkspace.inert = false;
}

async function init() {
  const reloadState = await readReloadState();
  if (reloadState) {
    document.body.inert = true;
    document.documentElement.classList.add('restoring-workspace');
    showStartupWorkspace();
  } else {
    const started = window.startRuneOpening?.(() => {
      showStartupWorkspace();
      if (window.previewReady && document.activeElement === document.body) focusWorkspace();
    });
    if (!started) showStartupWorkspace();
  }
  try {
    const loaded = window.glass ? await window.glass.readConfig() : location.protocol === 'file:' ? {} : await (await fetch('../config.example.json')).json();
    config = { ...config, ...loaded };
    if (!Array.isArray(config.pins) || config.pins.length !== 4) config.pins = defaultPins;
    if (config.mascotData) document.querySelectorAll('#mascot img').forEach(image => { image.src = config.mascotData; });
    $('#mascot').classList.toggle('chibi-rig', !config.mascotSprite || config.mascotSprite === 'assets/mascot.png');
  } catch { showError('Could not load configuration.'); }
  keystrokes.load(config.keystrokes);
  setFog(config.fog);
  applyAppearance();
  renderPins();
  // Keep project shortcuts in the history drawer, leaving a narrow right tool bar.
  $('#history-drawer').insertBefore($('.projects'), $('#history-list'));
  try { await refreshChatPins(); }
  catch (error) { showError(error.message); }
  renderChatSlots();
  renderHistory();
  projectTree = window.createProjectTree(path => {
    setWorkspaceView('editor');
    if (path !== './' + editor.projectPath) editor.open(path);
  });
  editor = window.createRuneEditor(showError, path => projectTree.setActive(path), updateRunControls);
  window.runeEditor = editor;
  editor.setProject(config.initialCwd || config.pins[0].path);
  terminal = window.createGlassTerminal(config, setMascot, showError, { onMode: updateMode });
  shellTerminal = window.createGlassTerminal(config, () => {}, showError, { shell: true });
  const appearance = window.runeAppearance.resolve(config);
  terminal.setAppearance(appearance);
  shellTerminal.setAppearance(appearance);
  window.glassTerminal = terminal;
  if (reloadState) {
    await restoreWorkspace(reloadState);
  } else {
    try { await terminal.start({ cwd: config.initialCwd }); }
    catch (error) { showError(error.message); setMascot('error'); }
    editor.setProject(terminal.cwd || config.initialCwd || config.pins[0].path);
    setWorkspaceView('editor');
  }
  if (!reloadState?.settingsOpen) refreshAccount();
  document.body.inert = false;
  document.documentElement.classList.remove('restoring-workspace');
  reloadButton.disabled = false;
  window.previewReady = true;
  if (reloadState) restoreFocus(reloadState.focus);
  syncBlurRegions();
}
init().catch(error => {
  if (!Object.hasOwn(startupOverlay.dataset, 'active')) showStartupWorkspace();
  document.body.inert = false;
  document.documentElement.classList.remove('restoring-workspace');
  showError(`Could not initialize Runedex. ${error.message}`);
});
