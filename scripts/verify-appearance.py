"""Exercise native config RPC and disk persistence without loading GTK."""
import ast
import fcntl
import json
import math
from pathlib import Path
import re
import runpy
import tempfile
import uuid
from types import SimpleNamespace

root = Path(__file__).resolve().parents[1]
tree = ast.parse((root / 'native/linux/host.py').read_text())
methods = [method for node in tree.body if isinstance(node, ast.ClassDef)
           for method in node.body if isinstance(method, ast.FunctionDef) and method.name in ('message', 'reply', 'save_config')]
assert len(methods) == 3
loader = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'load_keystroke_validator')
helpers = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in ('read_chat_pins', 'change_chat_pin')]
with tempfile.TemporaryDirectory(prefix='rune-appearance-') as directory:
    config_path = Path(directory) / 'codex-glass/config.json'
    shortcut_path = Path(directory) / 'keystrokes.py'
    shortcut_source = (root / 'native/linux/keystrokes.py').read_text()
    shortcut_path.write_text(shortcut_source)
    scheduled = []
    scope = dict(json=json, math=math, re=re, runpy=runpy, KEYSTROKES=shortcut_path, CONFIG=config_path, ENTRY='fixture',
                 fcntl=fcntl, tempfile=tempfile, uuid=uuid, Path=Path,
                 CHAT_PINS=config_path.with_name('chat-pins.json'), CHAT_PIN_LIMIT=5,
                 GLib=SimpleNamespace(idle_add=scheduled.append))
    exec(compile(ast.Module(body=[loader, *helpers, *methods], type_ignores=[]), '<native config RPC>', 'exec'), scope)
    replies = []
    worker = object()
    host = SimpleNamespace(config={'pins': ['preserved'], 'appearance': {'light': {'codeSize': 15}}},
                           view=SimpleNamespace(get_uri=lambda: 'fixture'), reply=replies.append, worker=worker,
                           validate_keystrokes=scope['load_keystroke_validator']())
    host.save_config = lambda: scope['save_config'](host)

    def request(action, value):
        raw = json.dumps(dict(id=len(replies), action=action, value=value))
        scope['message'](host, None, SimpleNamespace(to_string=lambda: raw))
        return replies[-1]

    assert 'error' not in request('config:theme', 'dark')
    settings = dict(codeSize=17, uiFont='serif', codeFont='dejavu', background='#2d2a2e', foreground='#fcfcfa', accent='#fc9867')
    assert 'error' not in request('config:appearance', dict(theme='dark', settings=settings))
    disk = json.loads(config_path.read_text())
    assert disk['theme'] == 'dark' and disk['appearance']['dark'] == settings
    assert disk['pins'] == ['preserved'] and disk['appearance']['light'] == dict(codeSize=15)
    for invalid in [dict(codeSize=True), dict(codeSize=30), dict(codeSize=13.5), dict(uiFont='unknown'), dict(foreground='red'), dict(unknown='value')]:
        assert 'error' in request('config:appearance', dict(theme='dark', settings=invalid))
        assert json.loads(config_path.read_text()) == disk
    assert 'error' in request('config:theme', 'unknown')
    assert 'error' not in request('config:appearance', dict(theme='dark', settings={}))
    disk = json.loads(config_path.read_text())
    assert disk['appearance']['dark'] == {} and disk['appearance']['light'] == dict(codeSize=15)
    bindings = {'files-toggle': 'Control+Alt+1', 'history-toggle': None, 'new-session': 'F9'}
    assert 'error' not in request('config:keystrokes', bindings)
    assert json.loads(config_path.read_text()) == {**disk, 'keystrokes': bindings}
    bindings.update({'codex-toggle': '`', 'editor-toggle': 'Control++', 'terminal-toggle': 'é',
                     'settings-toggle': 'Meta', 'reload-rune': 'Meta+J'})
    assert 'error' not in request('config:keystrokes', bindings)
    persisted = json.loads(config_path.read_text())
    assert persisted == {**disk, 'keystrokes': bindings}
    for invalid in ({'files-toggle': 'Control+H'}, {'files-toggle': 'Control+F'},
                    {'files-toggle': 'Tab'}, {'files-toggle': 'Alt+Control+1'},
                    {'files-toggle': 'Control+Shift+R'}, {'settings-toggle': 'emoji'},
                    {'files-toggle': 'F9', 'editor-toggle': 'F9'}, {'unknown': 'F9'}):
        assert 'error' in request('config:keystrokes', invalid)
        assert json.loads(config_path.read_text()) == persisted

    scripts = []
    host.view.evaluate_javascript = lambda script, *_: scripts.append(script)
    host.view.reload_bypass_cache = lambda: scripts.append('reload')
    host.reload_chunks = host.reload_events = None
    assert request('reload:chunk', 0)['result'] is None
    assert 'error' in request('reload:apply', None)
    assert 'error' not in request('reload:begin', None)
    assert 'error' in request('reload:begin', None)
    assert 'error' not in request('reload:chunk', '{"value":')
    assert 'error' not in request('reload:chunk', '42}')
    output = {'event': 'terminal:data', 'key': 'terminal-key', 'data': 'output during reload'}
    scope['reply'](host, output)
    assert scripts == []
    config_path.write_text(json.dumps({**persisted, 'theme': 'warm'}))
    previous_validator = host.validate_keystrokes
    shortcut_path.write_text('def validate_keystrokes(:\n')
    assert 'Could not load shortcut validation' in request('reload:apply', None)['error']
    assert host.validate_keystrokes is previous_validator and host.config['theme'] == 'dark'
    assert scheduled == []

    old_rules = shortcut_source.replace("shortcut == 'Meta' or ", '')
    shortcut_path.write_text(old_rules)
    assert 'error' not in request('reload:apply', None)
    assert host.config['theme'] == 'warm'
    scheduled.pop()()
    assert scripts == ['reload']
    assert json.loads(request('reload:chunk', 0)['result'] + request('reload:chunk', 1)['result']) == {'value': 42}
    assert request('reload:chunk', 2)['result'] is None
    assert 'error' not in request('reload:finish', None)
    assert replies[-2] == output
    assert request('reload:chunk', 0)['result'] is None
    assert 'error' in request('config:keystrokes', bindings)

    shortcut_path.write_text(shortcut_source)
    assert 'error' in request('config:keystrokes', bindings)
    assert 'error' not in request('reload:begin', None)
    assert 'error' not in request('reload:chunk', '{}')
    assert 'error' not in request('reload:apply', None)
    scheduled.pop()()
    assert 'error' not in request('reload:finish', None)
    assert 'error' not in request('config:keystrokes', bindings)
    assert host.worker is worker
    assert 'error' not in request('config:keystrokes', {'files-toggle': 'Control+F1', 'chat-slot-2': 'Control+Alt+2'})
    assert request('chat-pins:list', None)['result'] == [None] * 5
    chats = [dict(id=str(uuid.uuid4()), title=f'Chat {i}', cwd='/fixture') for i in range(6)]
    for i, chat in enumerate(chats[:5]):
        assert request('chat-pins:change', {**chat, 'pinned': True})['result'][i] == chat
    assert request('chat-pins:change', {**chats[0], 'pinned': True})['result'] == chats[:5]
    assert 'up to five' in request('chat-pins:change', {**chats[5], 'pinned': True})['error']
    assert 'error' in request('chat-pins:change', {**chats[5], 'cwd': None, 'pinned': True})
    assert request('chat-pins:list', None)['result'] == chats[:5]
    assert request('chat-pins:change', dict(id=chats[1]['id'], pinned=False))['result'] == [chats[0], None, *chats[2:5]]
    assert request('chat-pins:change', {**chats[5], 'pinned': True})['result'] == [chats[0], chats[5], *chats[2:5]]
    assert json.loads(scope['CHAT_PINS'].read_text()) == [chats[0], chats[5], *chats[2:5]]

    host.worker = SimpleNamespace(poll=lambda: None)
    host.worker_input = bytearray()
    host.worker_pending = set()
    host.worker_write_watch = 1
    run = {'cwd': directory, 'mode': 'shell', 'runFile': {'cwd': directory, 'path': 'main.py'}}
    request('terminal:start', run)
    assert json.loads(host.worker_input)['value'] == run
print('PASS: native configuration, shortcut validation, reload handoff, chat pins, and run-file routing.')
