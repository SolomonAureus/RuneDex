/* xterm is local; all terminal execution remains in the desktop worker. */
const beginCodexFrame = '\x1b[?2026h';
const endCodexFrame = '\x1b[?2026l';
const modeNoticePrefixes = ['modelchangedto', 'planmodeunavailable', 'defaultmodeunavailable', 'collaborationmodesaredisabled'];

window.createGlassTerminal = function (config, onState, onError, { shell = false, onMode } = {}) {
  const prefix = shell ? 'shell' : 'terminal';
  const host = document.querySelector(`#${prefix}-host`);
  const pane = host.parentElement;
  const scrollBottom = document.querySelector(`#${prefix}-scroll-bottom`);
  const directory = shell ? document.querySelector('#shell-cwd') : null;
  const sessions = new Map();
  let active;
  let starting = false;
  let restoring = false;
  let pendingEvents = [];
  let writeQueue = Promise.resolve();
  const nextMode = { all: 'discussion', discussion: 'work', work: 'all' };
  const palette = config.palette || { foreground: '#283b3c', black: '#283b3c', red: '#842d3c', green: '#22543b', yellow: '#604500', blue: '#214c85', magenta: '#68366b', cyan: '#18555c', white: '#384c45' };
  let appearance;
  function appearanceOptions() {
    return appearance ? { fontFamily: appearance.codeFamily, fontSize: appearance.codeSize,
      theme: { ...palette, ...appearance.palette, background: appearance.background + '00', cursor: appearance.foreground, selectionBackground: appearance.selection } } : {};
  }

  function updateScrollButton() {
    const buffer = active?.term.buffer.active;
    scrollBottom.hidden = !buffer || buffer.viewportY >= buffer.baseY;
  }
  function updateDirectory() {
    if (!directory) return;
    const cwd = active?.cwd || '';
    directory.textContent = cwd;
    directory.title = cwd;
    directory.hidden = !cwd;
  }
  scrollBottom.addEventListener('click', () => {
    active.term.scrollToBottom();
    updateScrollButton();
    active.term.focus();
  });

  function composer(session) {
    const buffer = session.term.buffer.active;
    const rowIndex = buffer.baseY + buffer.cursorY;
    const row = buffer.getLine?.(rowIndex);
    const before = row?.translateToString(false, 0, buffer.cursorX);
    const prefix = before?.match(/^ *[›»] /u)?.[0];
    if (!prefix || row.getCell?.(prefix.search(/\S/))?.isDim()) return;
    const after = row.translateToString(true, buffer.cursorX);
    // Codex draws the empty composer's suggestion using dim cells.
    if (after.trim() && !row.getCell?.(buffer.cursorX + after.search(/\S/))?.isDim()) return;
    if (!after.trim()) {
      const below = buffer.getLine?.(rowIndex + 1)?.translateToString(true).trim();
      if (below && !/^─+$/u.test(below)) return;
    }
    return before.slice(prefix.length);
  }

  function reportMode(session, issue) {
    if (session === active) onMode?.(session.workflow, session.modeChange?.target, issue);
  }

  function modeScreen(session) {
    const { term, agentStatus } = session;
    const buffer = term.buffer.active;
    const line = row => buffer.getLine?.(buffer.baseY + row)?.translateToString(true) || '';
    let first = buffer.cursorY;
    // The cursor can be inside a wrapped or multiline draft.
    while (first >= 0 && !/^ *[›»](?: |$)/u.test(line(first))) {
      if (/^\s*─+\s*$/u.test(line(first)) || /^\S/u.test(line(first))) return;
      first--;
    }
    if (first === undefined || first < 0) return;
    const status = Array.from({ length: Math.min(first, 6) }, (_, index) => line(first - index - 1)).join(' ');
    const footer = Array.from({ length: term.rows - buffer.cursorY - 1 }, (_, index) => line(buffer.cursorY + index + 1)).join('\n');
    const running = agentStatus
      ? ['working', 'blocked'].includes(agentStatus)
      : /\bto interrupt\b/i.test(status) || /\btab to queue\b/i.test(footer);
    return {
      plan: /(?:^| {2,}) *Plan mode\b/m.test(footer),
      running
    };
  }

  function advanceModeChange(session, confirmedPlan) {
    const change = session.modeChange;
    if (!change || session.noticeTail) return;
    const screen = modeScreen(session);
    const running = screen?.running || ['working', 'blocked'].includes(session.agentStatus);
    if (change.sent !== undefined && running) change.wasRunning = true;
    if (confirmedPlan === undefined && (!screen || running)) return;
    const plan = confirmedPlan ?? screen?.plan;
    if (change.sent !== undefined) {
      if (plan !== change.sent && !(change.wasRunning && screen && !running)) return;
      clearTimeout(change.timer);
      change.sent = undefined;
    }
    const targetPlan = change.target === 'discussion';
    if (plan === targetPlan) {
      finishModeChange(session);
    } else if (screen && !running) {
      change.sent = targetPlan;
      change.wasRunning = false;
      change.timer = setTimeout(() => {
        const latest = modeScreen(session);
        if (!latest || latest.running) {
          change.sent = undefined;
          return;
        }
        finishModeChange(session, 'Codex did not confirm the mode change.');
      }, 5000);
      // BackTab changes collaboration mode without typing into the composer.
      session.write('\x1b[Z', false, message => finishModeChange(session, message));
    }
  }

  function finishModeChange(session, error) {
    const change = session.modeChange;
    if (!change) return;
    clearTimeout(change.timer);
    session.modeChange = null;
    if (!error) session.workflow = change.target;
    reportMode(session, error);
  }

  function cycleMode(remove = '') {
    const session = active;
    if (!session || session.kind === 'login' || session.ended || starting || !window.glass?.terminalWrite) {
      onMode?.(session?.workflow || 'all', undefined, 'Open an active Codex chat to switch modes.');
      return;
    }
    const change = session.modeChange ??= { target: session.workflow };
    change.target = nextMode[change.target];
    if (remove) session.write(remove);
    reportMode(session);
    advanceModeChange(session);
  }

  function create(key) {
    const element = document.createElement('div');
    element.className = 'terminal-session';
    // Keep pane geometry measurable even if it closed while the PTY was starting.
    element.hidden = false;
    host.append(element);
    const term = new Terminal({
      allowTransparency: true, fontFamily: '"DejaVu Sans Mono", "Cascadia Code", monospace',
      fontSize: 13, lineHeight: 1.3, scrollback: 10000, cursorBlink: true,
      scrollSensitivity: shell ? 2 : 5, smoothScrollDuration: 0,
      // Keep alpha zero while answering terminal color queries with a light
      // RGB value, so applications choose text for a light glass background.
      theme: { ...palette, background: '#f8fbf800', cursor: palette.foreground, selectionBackground: '#416e6640' },
      disableStdin: !window.glass?.terminalStart, convertEol: false,
      ...appearanceOptions()
    });
    term.open(element);
    if (!shell) {
      let replayingWheel = false;
      term.attachCustomWheelEventHandler(event => {
        const tracking = term.modes.mouseTrackingMode;
        if (tracking === 'none' || tracking === 'x10' || replayingWheel ||
            Math.abs(event.deltaY) <= Math.abs(event.deltaX) ||
            event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return true;
        // xterm sends at most one mouse report per event, even with higher scroll sensitivity.
        replayingWheel = true;
        try {
          event.target.dispatchEvent(new WheelEvent('wheel', event));
          event.target.dispatchEvent(new WheelEvent('wheel', event));
        } finally {
          replayingWheel = false;
        }
        return true;
      });
    }
    const session = { key, term, element, ended: false, state: 'idle', timer: null, journal: [], workflow: 'all', noticeTail: '', frameTail: '' };
    sessions.set(key, session);
    if (onMode) term.parser?.registerOscHandler(7501, data => {
      const fields = data.split(':');
      const status = fields[0].match(/^state=(idle|working|blocked|done|error)$/)?.[1];
      if (!status || !fields.includes('app=codex')) return false;
      session.agentStatus = status;
      return true;
    });
    const updateActiveScroll = () => {
      if (active === session) updateScrollButton();
    };
    term.onScroll(updateActiveScroll);
    term.onWriteParsed(updateActiveScroll);
    term.onResize(updateActiveScroll);
    const write = (data, binary = false, onFailure = onError) => {
      if (restoring || session.ended || !window.glass?.terminalWrite) return;
      // Preserve ordering and keep large bracketed pastes below the IPC limit.
      for (let offset = 0; offset < data.length;) {
        let end = Math.min(data.length, offset + 16384);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
        const part = data.slice(offset, end);
        offset = end;
        writeQueue = writeQueue.then(() => window.glass.terminalWrite({ key, data: part, binary })).catch(error => onFailure(error.message));
      }
    };
    session.write = write;
    let modeInput = '';
    term.onData(data => {
      if (onMode && active === session && session.kind !== 'login') {
        const text = data.replace(/^\x1b\[200~([\s\S]*)\x1b\[201~$/, '$1');
        // Leave the native slash menu and longer commands such as /model intact.
        if (modeInput === '/mode' && text === '\r') {
          modeInput = '';
          if (composer(session) === '/mode') {
            cycleMode('\x7f'.repeat('/mode'.length));
            return;
          }
        }
        if ((modeInput || (text.startsWith('/') && composer(session) === '')) && '/mode'.startsWith(modeInput + text)) modeInput += text;
        else modeInput = '';
      }
      write(data);
    });
    term.onBinary(data => write(data, true));
    term.attachCustomKeyEventHandler(event => {
      const mod = event.ctrlKey || event.metaKey;
      if (shell && event.type === 'keydown' && event.key === 'Tab' && !mod && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        write('\t');
        return false;
      }
      if (mod && event.shiftKey && event.code === 'KeyC') {
        if (event.type === 'keydown' && term.hasSelection()) navigator.clipboard?.writeText(term.getSelection()).catch(() => onError('Could not copy selection.'));
        return false;
      }
      if (!shell && event.type === 'keydown' && mod && event.key === 'Enter') {
        event.preventDefault(); write('\x1b[13;5u'); return false;
      }
      if (!shell && event.type === 'keydown' && event.shiftKey && event.key === 'Enter') {
        event.preventDefault(); write('\x1b[13;2u'); return false;
      }
      return true;
    });
    return session;
  }

  function writeCodexText(session, data, complete = false) {
    const raw = session.noticeTail + data;
    session.noticeTail = '';
    clearTimeout(session.noticeTimer);
    const positions = [];
    let visible = '';
    // Ratatui can wrap the notice or address each word with a cursor move.
    for (const { 0: part, index } of raw.matchAll(/\x1b\[(?:[0-?]*[ -/]*[@-~]|[0-?]*[ -/]*$)|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b[ -/]*[@-Z\\-_]|\S/g)) {
      if (part.startsWith('\x1b') && part !== endCodexFrame) continue;
      visible += part === endCodexFrame ? '\n' : part;
      positions.push(index);
    }
    const modes = new Set();
    let issue;
    let masked;
    let noticeEnd = 0;
    let unfinished;
    const noticePattern = /•?(?:Modelchangedto[\w./:+-]{1,128}?for(Plan|Default)mode\.?|(Plan|Default)mode(?:is)?unavailable(?:rightnow)?\.?|Collaborationmodesaredisabled\.?)/gi;
    for (const match of visible.matchAll(noticePattern)) {
      if (!complete && match.index + match[0].length === visible.length && !match[0].endsWith('.')) {
        unfinished = match.index;
        break;
      }
      masked ??= raw.split('');
      noticeEnd = match.index + match[0].length;
      for (const index of positions.slice(match.index, noticeEnd)) masked[index] = ' ';
      if (match[1]) modes.add(match[1].toLowerCase());
      else issue = match[2] ? `Codex ${match[2]} mode is unavailable.` : 'Codex collaboration modes are disabled.';
    }
    if (issue && session.modeChange) finishModeChange(session, issue);

    let end = raw.length;
    if (!complete) {
      const remainder = visible.slice(noticeEnd);
      let start = /•?Modelchangedto[\w./:+-]{0,128}$/i.exec(remainder)?.index;
      if (start === undefined) {
        const lower = remainder.toLowerCase();
        for (const prefix of modeNoticePrefixes) {
          const length = Array.from({ length: prefix.length }, (_, i) => prefix.length - i).find(size => lower.endsWith(prefix.slice(0, size)));
          if (!length) continue;
          const position = remainder.length - length;
          const candidate = remainder[position - 1] === '•' ? position - 1 : position;
          start = Math.min(start ?? candidate, candidate);
        }
      }
      if (unfinished !== undefined) start = Math.min(start ?? Infinity, unfinished - noticeEnd);
      if (start !== undefined) {
        const offset = positions[noticeEnd + start];
        if (raw.length - offset <= 4096) {
          end = offset;
          session.noticeTail = raw.slice(offset);
          const candidate = remainder.slice(start).replace(/^•/, '').toLowerCase();
          // Hold recognizable partial notices. Release ambiguous fragments such as a
          // trailing "M" or an ordinary model announcement after a short pause.
          const identified = unfinished !== undefined || (candidate.length >= 8 &&
            modeNoticePrefixes.some(prefix => prefix.startsWith(candidate) || candidate.startsWith(prefix) && !candidate.endsWith('.')));
          if (!identified) session.noticeTimer = setTimeout(() => writeCodexText(session, '', true), 250);
        }
      }
    }
    const output = (masked ? masked.join('') : raw).slice(0, end);
    if (output) renderOutput(session, output, modes);
  }

  function writeOutput(session, data) {
    if (shell || session.kind === 'login') {
      renderOutput(session, data);
      return;
    }
    let raw = session.frameTail + data;
    session.frameTail = '';
    for (let start = raw.indexOf(beginCodexFrame); start >= 0; start = raw.indexOf(beginCodexFrame)) {
      if (start || session.noticeTail) writeCodexText(session, raw.slice(0, start), true);
      const close = raw.indexOf(endCodexFrame, start + beginCodexFrame.length);
      if (close < 0) {
        // Synchronized writes may arrive many PTY chunks apart. Hold the frame
        // until Codex commits it so no partial notice ever reaches xterm.
        if (raw.length - start <= 1048576) session.frameTail = raw.slice(start);
        else writeCodexText(session, raw.slice(start), true);
        return;
      }
      const end = close + endCodexFrame.length;
      writeCodexText(session, raw.slice(start, end), true);
      raw = raw.slice(end);
    }
    for (let length = beginCodexFrame.length - 1; length > 0; length--) {
      if (!raw.endsWith(beginCodexFrame.slice(0, length))) continue;
      session.frameTail = raw.slice(-length);
      raw = raw.slice(0, -length);
      break;
    }
    if (raw) writeCodexText(session, raw);
  }

  function renderOutput(session, data, modes) {
    session.term.write(data, () => {
      // Log parsed writes in order with resizes so a reload can rebuild the live VT state.
      const last = session.journal.at(-1);
      if (typeof last === 'string' && last.length + data.length <= 65536) session.journal[session.journal.length - 1] += data;
      else session.journal.push(data);
      const sent = session.modeChange?.sent;
      advanceModeChange(session, sent !== undefined && modes?.has(sent ? 'plan' : 'default') ? sent : undefined);
    });
  }
  const flushOutput = term => new Promise(resolve => term.write('', resolve));

  function fit() {
    if (!active || restoring || (shell && pane.inert)) return;
    const rect = host.getBoundingClientRect();
    const probe = document.createElement('span');
    probe.textContent = 'W'.repeat(50);
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${active.term.options.fontSize}px ${active.term.options.fontFamily};line-height:1.3`;
    host.append(probe);
    const bounds = probe.getBoundingClientRect();
    probe.remove();
    // Match the renderer's rounded device-pixel cell sizes. The bundled xterm
    // version is pinned; measurement remains a fallback before first paint.
    const cell = active.term._core?._renderService?.dimensions?.css?.cell;
    const cols = Math.min(1000, Math.max(2, Math.floor((rect.width - 16) / (cell?.width || bounds.width / 50))));
    const rows = Math.min(500, Math.max(1, Math.floor(rect.height / (cell?.height || bounds.height))));
    if (cols !== active.term.cols || rows !== active.term.rows) {
      active.term.resize(cols, rows);
      active.journal.push([cols, rows]);
      if (active.key !== 'preview' && !active.ended) window.glass.terminalResize({ key: active.key, cols, rows }).catch(error => onError(error.message));
    }
  }

  function event(value) {
    if (value.event === 'terminal:error') {
      if (!shell) { onError(value.message); onState('error'); }
      return;
    }
    if (Boolean(value.key?.startsWith('shell:')) !== shell) return;
    const session = sessions.get(value.key);
    if (!session || (session.ended && value.event !== 'terminal:exit')) {
      if (starting && pendingEvents.length < 256) pendingEvents.push(value);
      return;
    }
    if (value.event === 'terminal:cwd') {
      session.cwd = value.cwd;
      if (session === active) updateDirectory();
    } else if (value.event === 'terminal:data') {
      writeOutput(session, value.data);
      session.state = 'working';
      clearTimeout(session.timer);
      // Output quietness is only an activity hint, never proof a task succeeded.
      session.timer = setTimeout(() => {
        session.state = 'idle';
        if (session === active) onState('idle');
      }, 1200);
      if (session === active) onState('working');
    } else if (value.event === 'terminal:exit') {
      session.ended = true;
      finishModeChange(session, 'Codex exited before confirming the mode change.');
      writeCodexText(session, session.frameTail, true);
      session.frameTail = '';
      clearTimeout(session.timer);
      session.state = value.code === 0 ? 'success' : 'error';
      if (session === active) onState(session.state);
      if (shell) {
        session.term.options.disableStdin = true;
        const exitCode = value.code < 0 ? 128 - value.code : value.code;
        const message = session.kind === 'run' ? `Run exited with code ${exitCode}.`
          : session.kind === 'task' ? `Task exited with code ${value.code}.` : 'Shell exited. Reopen Skullminal to start a new shell.';
        writeOutput(session, '\r\n' + message + '\r\n');
      } else {
        window.dispatchEvent(new Event('codex-account-refresh'));
      }
    }
  }
  window.glass?.onTerminal?.(event);
  new ResizeObserver(fit).observe(host);
  document.fonts.ready.then(fit);
  // Native WebKit may not expose Async Clipboard. Its editing commands still
  // support ordinary paste; this handler provides Ctrl+Shift+C selection copy.
  host.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyC' && active?.term.hasSelection() && !navigator.clipboard) {
      document.execCommand('copy');
    }
  });
  function focus() {
    if (!pane.inert) active?.term.focus();
  }
  function runSession(cwd) {
    return [...sessions.values()].find(session => session.kind === 'run' && session.project === cwd);
  }
  function activate(session) {
    if (active) active.element.hidden = true;
    active = session;
    active.element.hidden = false;
    fit();
    requestAnimationFrame(fit);
    updateScrollButton();
    updateDirectory();
    onState(active.state);
    reportMode(active);
    focus();
  }
  return {
    setAppearance(value) {
      appearance = value;
      for (const session of sessions.values()) Object.assign(session.term.options, appearanceOptions());
      fit();
      // xterm refreshes font metrics during its next render.
      requestAnimationFrame(fit);
      document.fonts.ready.then(fit);
    },
    async start(options = {}) {
      if (starting) return null;
      starting = true;
      pendingEvents = [];
      try {
        if (shell) options = { ...options, mode: 'shell' };
        const result = window.glass?.terminalStart
          ? await window.glass.terminalStart({ cols: active?.term.cols || 80, rows: active?.term.rows || 24, ...options })
          : { key: 'preview', cwd: options.cwd || '' };
        const replaced = sessions.get(result.replaced);
        if (replaced) {
          replaced.term.dispose();
          replaced.element.remove();
          sessions.delete(result.replaced);
          if (active === replaced) active = null;
        }
        let session = sessions.get(result.key);
        if (session?.ended) { session.term.dispose(); session.element.remove(); sessions.delete(result.key); session = null; }
        if (!session) {
          session = create(result.key);
          session.kind = options.runFile ? 'run' : options.task ? 'task' : options.mode;
          if (shell) session.project = options.cwd;
          if (shell && result.key === 'preview') writeOutput(session, 'Open Runedex on Linux to use Skullminal.');
        }
        if (shell) session.cwd ??= result.cwd;
        else host.closest('main').dataset.cwd = result.cwd;
        activate(session);
        for (const value of pendingEvents) event(value);
        return result;
      } finally { starting = false; pendingEvents = []; }
    },
    async snapshot() {
      await Promise.all([...sessions.values()].map(({ term }) => flushOutput(term)));
      await writeQueue;
      return { active: active?.key, cwd: host.closest('main').dataset.cwd, sessions: [...sessions.values()].map(session => ({
        key: session.key, cwd: session.cwd, ended: session.ended, state: session.state, workflow: session.workflow, kind: session.kind, project: session.project,
        modeTarget: session.modeChange?.target, frameTail: session.frameTail, noticeTail: session.noticeTail,
        journal: session.journal.slice(), viewport: session.term.buffer.active.viewportY,
        selection: session.term.getSelectionPosition()
      })) };
    },
    async restore(snapshot) {
      restoring = true;
      try {
        if (snapshot.cwd !== undefined) host.closest('main').dataset.cwd = snapshot.cwd;
        for (const saved of snapshot.sessions) {
          const session = create(saved.key);
          const { term } = session;
          session.cwd = saved.cwd;
          session.ended = saved.ended;
          session.state = saved.state === 'working' ? 'idle' : saved.state;
          if (Object.hasOwn(nextMode, saved.workflow)) session.workflow = saved.workflow;
          if (!session.ended && Object.hasOwn(nextMode, saved.modeTarget)) {
            session.modeChange = { target: saved.modeTarget };
          }
          session.kind = saved.kind;
          session.project = saved.project;
          session.frameTail = saved.frameTail || '';
          session.noticeTail = saved.noticeTail || '';
          session.journal = saved.journal;
          session.element.hidden = saved.key !== snapshot.active;
          if (!session.element.hidden) active = session;
          let pending = 0;
          for (const entry of saved.journal) {
            if (typeof entry === 'string') {
              term.write(entry);
              pending += entry.length;
              if (pending < 524288) continue;
              await flushOutput(term);
            } else {
              if (pending) await flushOutput(term);
              term.resize(...entry);
            }
            pending = 0;
          }
          if (pending) await flushOutput(term);
          term.scrollToLine(saved.viewport);
          if (saved.selection) {
            const { start, end } = saved.selection;
            term.select(start.x, start.y, (end.y - start.y) * term.cols + end.x - start.x);
          }
          if (shell && session.ended) term.options.disableStdin = true;
          if (session.noticeTail) writeCodexText(session, '');
        }
      } finally { restoring = false; }
      updateScrollButton();
      updateDirectory();
      if (active) { onState(active.state); reportMode(active); }
      requestAnimationFrame(fit);
    },
    get busy() { return starting || active?.modeChange?.sent !== undefined; },
    runSession,
    showRun(cwd) { activate(runSession(cwd)); },
    showInteractiveShell(cwd) {
      const session = [...sessions.values()].reverse().find(item =>
        item.kind === 'shell' && item.project === cwd && item.cwd === cwd && !item.ended);
      if (!session) return false;
      activate(session);
      return true;
    },
    cycleMode,
    focus,
    get cwd() { return host.closest('main').dataset.cwd; },
    // Used by renderer verification to inspect rendered ANSI without secrets.
    get active() { return active; }
  };
};
