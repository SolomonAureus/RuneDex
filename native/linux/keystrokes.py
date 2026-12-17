"""Validate the shortcut settings accepted by the desktop bridge."""
import re
import unicodedata


TARGETS = {'files-toggle', 'history-toggle', 'new-session', 'settings-toggle', 'mode-toggle',
           'codex-toggle', 'editor-toggle', 'terminal-toggle', 'reload-rune'}
TARGETS.update(f'chat-slot-{i}' for i in range(1, 6))
DEFAULTS = {'history-toggle': ('Control+H', 'Meta+H'), 'reload-rune': ('Control+Shift+R',)}
FUNCTION_KEY = re.compile(r'F(?:[1-9]|1[0-9]|2[0-4])')
NAMED_KEY = re.compile(r'Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)')
SHORTCUT = re.compile(r'((?:Control\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?)(.+)')
COMMAND_MODIFIER = re.compile(r'(?:Control|Alt|Meta)\+')
RESERVED = re.compile(r'(?:Control|Meta)\+(?:[CVXZ]|(?:Shift\+)?[FOS]|(?:Shift\+)?Enter|Shift\+[CV])')


def validate_keystrokes(bindings):
    if not isinstance(bindings, dict) or bindings.keys() - TARGETS:
        raise ValueError('Invalid keystroke target')

    shortcuts = [key for target, keys in DEFAULTS.items() if target not in bindings for key in keys]
    for shortcut in bindings.values():
        if shortcut is None:
            continue
        parts = SHORTCUT.fullmatch(shortcut) if isinstance(shortcut, str) else None
        if not parts:
            raise ValueError('Invalid shortcut')
        modifiers, key = parts.groups()
        text_key = len(key) == 1 and unicodedata.category(key)[0] in 'LMNPS' and not 'a' <= key <= 'z'
        if not (shortcut == 'Meta' or key == 'Space' or text_key or FUNCTION_KEY.fullmatch(key) or
                (NAMED_KEY.fullmatch(key) and COMMAND_MODIFIER.search(modifiers))):
            raise ValueError('Invalid shortcut key')
        if RESERVED.fullmatch(shortcut):
            raise ValueError('Runedex already uses that shortcut')
        shortcuts.append(shortcut)
    if len(shortcuts) != len(set(shortcuts)):
        raise ValueError('Duplicate shortcuts')
