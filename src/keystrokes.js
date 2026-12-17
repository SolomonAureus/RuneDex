window.createRuneKeystrokes = function (save, activate, chatSlots) {
  const pinActions = chatSlots.map((target, index) => [target.id, `Pinned chat ${index + 1}`, [`Control+F${index + 1}`]]);
  const groups = {
    'left-bar-keystrokes': [
      ['files-toggle', 'Open file or folder'],
      ['history-toggle', 'History', ['Control+H', 'Meta+H']],
      ['new-session', 'New session'],
      ['settings-toggle', 'Settings'],
      ['mode-toggle', 'Switch Codex mode', ['Control+M']],
      ...pinActions
    ],
    'right-bar-keystrokes': [
      ['codex-toggle', 'Runedex terminal'],
      ['editor-toggle', 'Code editor'],
      ['terminal-toggle', 'Skullminal'],
      ['reload-rune', 'Reload Runedex', ['Control+Shift+R']]
    ]
  };
  const actions = Object.values(groups).flat();
  const functionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/;
  const namedKey = /^(?:Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right))$/;
  const textKey = /^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u;
  const keyParts = /^((?:Control\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?)(.+)$/u;
  const commandModifier = /(?:Control|Alt|Meta)\+/;
  const modifierKey = /^(?:Control|Alt|Shift)$/;
  const superKey = /^(?:Meta|Super|OS)$/;
  const superCode = /^(?:Meta|Super|OS)(?:Left|Right)$/;
  const reserved = /^(?:Control|Meta)\+(?:[CVXZ]|(?:Shift\+)?[FOS]|(?:Shift\+)?Enter|Shift\+[CV])$/;
  const status = document.querySelector('#keystroke-status');
  const controls = new Map();
  let bindings = {};
  let recording;
  let updates = Promise.resolve();
  const heldSuperKeys = new Set();
  let superTap = false;

  function valid(shortcut) {
    if (shortcut === 'Meta') return true;
    if (typeof shortcut !== 'string' || reserved.test(shortcut)) return false;
    const parts = keyParts.exec(shortcut);
    if (!parts) return false;
    const [, modifiers, key] = parts;
    return key === 'Space' || functionKey.test(key) || (textKey.test(key) && !/^[a-z]$/.test(key)) ||
      (namedKey.test(key) && commandModifier.test(modifiers));
  }

  function fromEvent(event) {
    const typed = event.key === 'Dead' && event.code === 'Backquote' ? (event.shiftKey ? '~' : '`') : event.key;
    const key = /^\p{Zs}$/u.test(typed) ? 'Space' : /^[a-z]$/.test(typed) ? typed.toUpperCase() : typed;
    const altGraph = event.getModifierState?.('AltGraph');
    const superHeld = event.metaKey || heldSuperKeys.size > 0;
    return [!altGraph && event.ctrlKey && 'Control', !altGraph && event.altKey && 'Alt', event.shiftKey && 'Shift', superHeld && 'Meta', key].filter(Boolean).join('+');
  }

  function keysFor(id, defaults = []) {
    if (Object.hasOwn(bindings, id)) return bindings[id] ? [bindings[id]] : [];
    if (id === 'mode-toggle' || id.startsWith('chat-slot-')) return defaults.filter(key => !Object.values(bindings).includes(key));
    return defaults;
  }

  function render() {
    for (const [id, label, defaults] of actions) {
      const { target, assign, clear } = controls.get(id);
      const keys = keysFor(id, defaults);
      const caption = keys.map(key => key.replace('Control+', 'Ctrl+').replace(/\bMeta\b/, 'Super')).join(' / ');
      assign.textContent = recording === id ? 'Press keys…' : caption || 'Set shortcut';
      assign.setAttribute('aria-label', caption ? `Change shortcut for ${label}. Current shortcut ${caption}` : `Set shortcut for ${label}`);
      clear.disabled = keys.length === 0;
      const accessibleKeys = keys.filter(key => key !== 'Meta');
      if (accessibleKeys.length) target.setAttribute('aria-keyshortcuts', accessibleKeys.map(key => key.replace(/\+$/, 'Plus')).join(' '));
      else target.removeAttribute('aria-keyshortcuts');
    }
  }

  function cancel() {
    if (!recording) return;
    recording = undefined;
    superTap = false;
    status.textContent = '';
    render();
  }

  function update(id, shortcut) {
    updates = updates.then(async () => {
      const conflict = shortcut && actions.find(([other, , defaults]) => other !== id && keysFor(other, defaults).includes(shortcut));
      if (conflict) {
        status.textContent = `That shortcut is already assigned to ${conflict[1]}.`;
        return;
      }
      const next = { ...bindings, [id]: shortcut };
      await save(next);
      bindings = next;
      if (!recording) status.textContent = 'Shortcut saved.';
      render();
    }).catch(() => { status.textContent = 'Could not save the shortcut.'; });
  }

  for (const [groupId, groupActions] of Object.entries(groups)) {
    const list = document.getElementById(groupId);
    for (const [id, label] of groupActions) {
      const row = document.createElement('div');
      row.className = 'keystroke-row';
      const name = document.createElement('span');
      name.textContent = label;
      const assign = document.createElement('button');
      assign.type = 'button';
      assign.id = `assign-${id}`;
      assign.className = 'editor-action';
      assign.dataset.assignKeystroke = id;
      assign.addEventListener('click', () => {
        superTap = false;
        recording = id;
        status.textContent = 'Press the new shortcut. Esc cancels.';
        assign.focus();
        render();
      });
      assign.addEventListener('blur', () => { if (recording === id) cancel(); });
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.id = `clear-${id}`;
      clear.className = 'editor-action';
      clear.textContent = 'Clear';
      clear.setAttribute('aria-label', `Clear shortcut for ${label}`);
      clear.addEventListener('click', () => { assign.focus(); update(id, null); });
      row.append(name, assign, clear);
      list.append(row);
      controls.set(id, { target: document.getElementById(id), assign, clear });
    }
  }

  function handleShortcut(event, shortcut) {
    if (recording) {
      if (shortcut === 'Tab' || shortcut === 'Shift+Tab') { cancel(); return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || modifierKey.test(event.key)) return;
      if (event.key === 'Escape') { cancel(); return; }
      if (!valid(shortcut)) {
        status.textContent = reserved.test(shortcut) ? 'Runedex already uses that shortcut.' : 'Press a text key, a function key, or a key combination.';
        return;
      }
      const id = recording;
      cancel();
      update(id, shortcut);
      return;
    }
    if (event.defaultPrevented || !window.previewReady) return;
    const action = actions.find(([id, , defaults]) => keysFor(id, defaults).includes(shortcut));
    if (!action) return;
    const [id] = action;
    const { target } = controls.get(id);
    if (target.hidden) return;
    if (id === 'history-toggle' && !Object.hasOwn(bindings, id) && event.target.closest?.('#shell-host')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) activate(target);
  }

  document.addEventListener('keydown', event => {
    if (superKey.test(event.key) || superCode.test(event.code)) {
      if (!event.repeat) {
        superTap = !heldSuperKeys.size && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.isComposing && !event.defaultPrevented;
        heldSuperKeys.add(event.code || event.key);
      }
      if (recording) {
        status.textContent = 'Release Super to use it alone, or hold it and press another key.';
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    superTap = false;
    if (event.key && !event.isComposing) handleShortcut(event, fromEvent(event));
  }, true);

  document.addEventListener('keyup', event => {
    if (!heldSuperKeys.delete(event.code || event.key) || !superTap) return;
    superTap = false;
    if (!event.isComposing && !event.ctrlKey && !event.altKey && !event.shiftKey) handleShortcut(event, 'Meta');
  }, true);

  window.addEventListener('blur', () => {
    heldSuperKeys.clear();
    superTap = false;
  });

  return {
    cancel,
    flush: () => updates,
    load(saved) {
      bindings = Object.fromEntries(actions.map(([id]) => [id, saved?.[id]])
        .filter(([, shortcut]) => shortcut === null || valid(shortcut)));
      if (!Object.hasOwn(bindings, 'reload-rune')) {
        for (const id of Object.keys(bindings)) {
          if (bindings[id] === 'Control+Shift+R') delete bindings[id];
        }
      }
      render();
    }
  };
};
