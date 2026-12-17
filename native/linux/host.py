#!/usr/bin/env python3
"""Linux-only native GTK/WebKit host, with compositor-owned Wayland backdrop blur."""
from pathlib import Path
import ctypes
import fcntl
import json
import math
import os
import re
import runpy
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
CONFIG = Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home() / '.config'))) / 'codex-glass/config.json'
ENTRY = (ROOT / 'src/index.html').as_uri()
OPENING_SOUND = ROOT / 'assets/many-men-intro.mp3'
KEYSTROKES = ROOT / 'native/linux/keystrokes.py'
CHAT_PINS = CONFIG.with_name('chat-pins.json')
CHAT_PIN_LIMIT = 5

try:
    import gi
    gi.require_version('Gtk', '4.0')
    gi.require_version('WebKit', '6.0')
    gi.require_version('GdkWayland', '4.0')
    from gi.repository import Gtk, WebKit, Gdk, GdkWayland, Gio, GLib
except (ImportError, ValueError) as error:
    raise SystemExit(f'Native Linux host needs python3-gi, gir1.2-gtk-4.0 and gir1.2-webkit-6.0: {error}')

try:
    gi.require_version('Gst', '1.0')
    from gi.repository import Gst
except (ImportError, ValueError):
    Gst = None


class Rect(ctypes.Structure):
    _fields_ = [(key, ctypes.c_int) for key in ('x', 'y', 'width', 'height', 'radius')]


def load_bridge():
    try:
        library = ctypes.CDLL(str(ROOT / 'native/linux/build/glass-blur.so'))
    except OSError as error:
        raise SystemExit(f'Run npm run build:native first: {error}')
    library.glass_blur_create.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t]
    library.glass_blur_create.restype = ctypes.c_void_p
    library.glass_blur_update.argtypes = [ctypes.c_void_p, ctypes.POINTER(Rect), ctypes.c_size_t]
    library.glass_blur_update.restype = ctypes.c_int
    library.glass_blur_commit.argtypes = [ctypes.c_void_p]
    library.glass_blur_commit.restype = ctypes.c_int
    library.glass_blur_destroy.argtypes = [ctypes.c_void_p]
    library.glass_blur_destroy.restype = None
    library.glass_decoration_create.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t]
    library.glass_decoration_create.restype = ctypes.c_void_p
    library.glass_decoration_poll.argtypes = [ctypes.c_void_p]
    library.glass_decoration_poll.restype = ctypes.c_int
    library.glass_decoration_destroy.argtypes = [ctypes.c_void_p]
    library.glass_decoration_destroy.restype = None
    return library


def capsule_pointer(obj):
    getter = ctypes.pythonapi.PyCapsule_GetPointer
    getter.argtypes = [ctypes.py_object, ctypes.c_char_p]
    getter.restype = ctypes.c_void_p
    return getter(obj.__gpointer__, None)


def load_keystroke_validator():
    try:
        validator = runpy.run_path(str(KEYSTROKES)).get('validate_keystrokes')
        if not callable(validator):
            raise ValueError('validate_keystrokes is missing')
        return validator
    except Exception as error:
        raise ValueError(f'Could not load shortcut validation: {error}') from error


def read_chat_pins():
    try:
        return json.loads(CHAT_PINS.read_text())
    except FileNotFoundError:
        return [None] * CHAT_PIN_LIMIT


def change_chat_pin(data):
    identifier, pinned = data['id'], data['pinned']
    if not isinstance(identifier, str) or str(uuid.UUID(identifier)) != identifier or type(pinned) is not bool:
        raise ValueError('Invalid chat pin')
    if pinned and not (isinstance(data.get('title'), str) and 0 < len(data['title']) <= 180
                       and isinstance(data.get('cwd'), str)):
        raise ValueError('Invalid chat details')
    CHAT_PINS.parent.mkdir(parents=True, exist_ok=True)
    with CHAT_PINS.with_suffix('.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        pins = read_chat_pins()
        slot = next((i for i, pin in enumerate(pins) if pin and pin['id'] == identifier), None)
        if pinned and slot is None:
            if None not in pins:
                raise ValueError('You can pin up to five chats. Unpin a chat to make room.')
            pins[pins.index(None)] = {key: data[key] for key in ('id', 'title', 'cwd')}
        elif not pinned and slot is not None:
            pins[slot] = None
        else:
            return pins
        temporary = tempfile.NamedTemporaryFile(mode='w', dir=CHAT_PINS.parent, delete=False)
        path = Path(temporary.name)
        try:
            with temporary:
                json.dump(pins, temporary, indent=2)
                temporary.write('\n')
            path.replace(CHAT_PINS)
        finally:
            path.unlink(missing_ok=True)
        return pins


BOOTSTRAP = r"""(() => {
  const documentId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  let sequence = 0;
  const waiting = new Map();
  const listeners = new Set();
  const send = (action, value) => new Promise((resolve, reject) => {
    const id = `${documentId}:${++sequence}`;
    waiting.set(id, {resolve, reject});
    window.webkit.messageHandlers.glass.postMessage(JSON.stringify({id, action, value}));
  });
  window.__glassReply = ({id, result, error}) => {
    const item = waiting.get(id);
    if (!item) return;
    waiting.delete(id);
    if (error) item.reject(new Error(error)); else item.resolve(result);
  };
  window.__glassEvent = value => { for (const callback of listeners) callback(value); };
  window.glass = Object.freeze({
    readConfig: () => send('config:read'),
    saveFog: value => send('config:fog', value),
    saveTheme: value => send('config:theme', value),
    saveAppearance: value => send('config:appearance', value),
    saveKeystrokes: value => send('config:keystrokes', value),
    listChatPins: () => send('chat-pins:list'),
    changeChatPin: value => send('chat-pins:change', value),
    terminalStart: value => send('terminal:start', value),
    terminalWrite: value => send('terminal:write', value),
    terminalResize: value => send('terminal:resize', value),
    terminalStop: value => send('terminal:stop', value),
    choosePath: value => send('files:choose', value),
    editorRead: value => send('editor:read', value),
    editorWrite: value => send('editor:write', value),
    editorList: value => send('editor:list', value),
    editorTasks: value => send('editor:tasks', value),
    listHistory: () => send('history:list'),
    readAccount: () => send('account:read'),
    logout: () => send('account:logout'),
    beginReload: () => send('reload:begin'),
    reloadChunk: value => send('reload:chunk', value),
    applyReload: () => send('reload:apply'),
    finishReload: () => send('reload:finish'),
    playOpeningAudio: () => send('opening-audio:play'),
    stopOpeningAudio: () => send('opening-audio:stop'),
    onTerminal: callback => { listeners.add(callback); return () => listeners.delete(callback); },
    windowAction: value => send('window:action', value),
    setBlurRegions: value => send('blur:regions', value)
  });
})();
"""


class Glass(Gtk.Application):
    def __init__(self, codex_args=(), require_blur=False, no_blur=False):
        super().__init__(application_id='dev.codexglass.desktop', flags=Gio.ApplicationFlags.NON_UNIQUE)
        self.bridge = load_bridge()
        self.codex_args = list(codex_args)
        self.require_blur = require_blur
        self.no_blur = no_blur
        self.blur_reason = None
        self.blur = None
        self.decoration = None
        self.decoration_watch = None
        self.failure = None
        self.reported_regions = False
        self.blur_frame_clock = None
        self.blur_frame_handler = None
        self.config = {}
        self.window = None
        self.worker = None
        self.worker_input = bytearray()
        self.worker_output = b''
        self.worker_write_watch = None
        self.worker_read_watch = None
        self.worker_pending = set()
        self.reload_chunks = None
        self.reload_events = None
        self.opening_audio = None
        self.opening_audio_played = False

    def save_config(self):
        CONFIG.parent.mkdir(parents=True, exist_ok=True)
        temporary = CONFIG.with_name('config.json.tmp')
        temporary.write_text(json.dumps(self.config, indent=2) + '\n')
        temporary.replace(CONFIG)

    def do_activate(self):
        display = Gdk.Display.get_default()
        if display is None:
            self.fail('Cannot connect to the desktop display. Run codexN from your COSMIC Terminal session.')
            return
        if not isinstance(display, GdkWayland.WaylandDisplay):
            self.fail('Runedex requires a Wayland session. Open Runedex from a Wayland desktop, or use runedex --plain in your terminal.')
            return
        try:
            self.validate_keystrokes = load_keystroke_validator()
            self.config = json.loads(CONFIG.read_text()) if CONFIG.exists() else json.loads((ROOT / 'config.example.json').read_text())
            self.config.pop('wallpaper', None)
            if self.config.get('mascotSprite', 'assets/mascot.jpeg') == 'assets/mascot.jpeg':
                self.config['mascotSprite'] = 'assets/mascot.png'
            old_paths = ['~/Projects/codex-glass', '~/Projects/portfolio', '~/Projects/playground', '~/Projects/dotfiles']
            if [pin.get('path') for pin in self.config.get('pins', []) if isinstance(pin, dict)] == old_paths:
                # Replace only the untouched layout fixtures; keep custom pins.
                self.config['pins'] = json.loads((ROOT / 'config.example.json').read_text())['pins']
            pins = self.config.get('pins')
            first_pin = pins[0] if isinstance(pins, list) and pins and isinstance(pins[0], dict) else {}
            if first_pin.get('path') == '~/codex-glass' and first_pin.get('name') in ('Codex Glass', 'Rune', 'Runedex'):
                first_pin.update(name='Runedex', path=str(ROOT))
            elif first_pin.get('path') == str(ROOT) and first_pin.get('name') == 'Rune':
                first_pin['name'] = 'Runedex'
            self.save_config()
        except (OSError, ValueError) as error:
            self.fail(f'Could not load configuration: {error}')
            return
        provider = Gtk.CssProvider()
        provider.load_from_data(b'window.codex-native { background: transparent; box-shadow: none; }')
        Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        Gtk.IconTheme.get_for_display(display).add_search_path(str(ROOT / 'assets'))
        manager = WebKit.UserContentManager()
        manager.register_script_message_handler('glass', None)
        manager.add_script(WebKit.UserScript.new(BOOTSTRAP, WebKit.UserContentInjectedFrames.TOP_FRAME,
                                                WebKit.UserScriptInjectionTime.START, [ENTRY], None))
        manager.connect('script-message-received::glass', self.message)
        self.view = WebKit.WebView(user_content_manager=manager)
        clear = Gdk.RGBA()
        clear.parse('rgba(0,0,0,0)')
        self.view.set_background_color(clear)
        self.view.connect('decide-policy', self.navigation)
        self.view.connect('create', lambda *_: None)
        self.view.connect('context-menu', lambda *_: True)
        self.window = Gtk.ApplicationWindow(application=self)
        self.window.set_title('Runedex')
        self.window.set_icon_name('app-icon')
        self.window.set_decorated(False)
        self.window.set_default_size(1440, 900)
        self.window.set_size_request(800, 540)
        self.window.add_css_class('codex-native')
        self.window.set_child(self.view)
        self.window.connect('close-request', self.close)
        gesture = Gtk.GestureClick()
        gesture.set_button(1)
        gesture.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        gesture.connect('pressed', self.pressed)
        self.view.add_controller(gesture)
        # Negotiate controls on the GTK-owned wl_surface before mapping it.
        # GTK 4.14's Wayland backend ignores GdkToplevel:decorated.
        self.window.realize()
        surface = self.window.get_surface()
        gtk = ctypes.CDLL('libgtk-4.so.1')
        gtk.gdk_wayland_display_get_wl_display.argtypes = [ctypes.c_void_p]
        gtk.gdk_wayland_display_get_wl_display.restype = ctypes.c_void_p
        gtk.gdk_wayland_surface_get_wl_surface.argtypes = [ctypes.c_void_p]
        gtk.gdk_wayland_surface_get_wl_surface.restype = ctypes.c_void_p
        display_pointer = gtk.gdk_wayland_display_get_wl_display(capsule_pointer(display))
        surface_pointer = gtk.gdk_wayland_surface_get_wl_surface(capsule_pointer(surface))
        error = ctypes.create_string_buffer(512)
        self.decoration = self.bridge.glass_decoration_create(display_pointer, surface_pointer, error, len(error))
        if self.decoration:
            if not self.poll_decoration():
                return
            self.decoration_watch = GLib.timeout_add(250, self.poll_decoration)
        else:
            print(f'Runedex: {error.value.decode("utf-8", "replace")}', file=sys.stderr)
        self.window.present()
        if not self.configure_blur(display_pointer, surface_pointer):
            return
        if self.blur:
            self.blur_frame_clock = surface.get_frame_clock()
            self.blur_frame_handler = self.blur_frame_clock.connect_after('after-paint', self.commit_blur)
        env = dict(os.environ, GLASS_CODEX_ARGS=json.dumps(self.codex_args), GLASS_START_CWD=os.getcwd())
        self.worker = subprocess.Popen([sys.executable, '-u', str(ROOT / 'backend/worker.py')],
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, start_new_session=True)
        os.set_blocking(self.worker.stdin.fileno(), False)
        os.set_blocking(self.worker.stdout.fileno(), False)
        self.worker_read_watch = GLib.io_add_watch(self.worker.stdout.fileno(), GLib.IO_IN | GLib.IO_HUP, self.worker_read)
        self.view.load_uri(ENTRY)

    def poll_decoration(self):
        mode = self.bridge.glass_decoration_poll(self.decoration)
        if mode < 0:
            self.decoration_watch = None
            self.fail('The Wayland connection failed while negotiating window decorations.')
            return False
        return True

    def configure_blur(self, display_pointer, surface_pointer):
        if self.no_blur:
            self.blur_reason = 'Native blur disabled with --no-blur.'
        else:
            error = ctypes.create_string_buffer(512)
            self.blur = self.bridge.glass_blur_create(display_pointer, surface_pointer, error, len(error))
            if not self.blur:
                self.blur_reason = error.value.decode('utf-8', 'replace') or 'Native blur negotiation failed.'
        if self.blur:
            print('Native Wayland blur capability negotiated; waiting for pane regions. Visual confirmation still required.', file=sys.stderr)
            return True
        if self.require_blur:
            self.fail(self.blur_reason)
            return False
        print(f'Runedex: {self.blur_reason} Opening with desktop transparency; background blur is off.', file=sys.stderr)
        return True

    def fail(self, message):
        self.failure = message
        print(f'Runedex: {message}', file=sys.stderr)
        self.quit()

    def commit_blur(self, _clock):
        if self.blur and not self.bridge.glass_blur_commit(self.blur):
            self.fail('The Wayland connection failed while committing window blur.')

    def play_opening_audio(self):
        if self.opening_audio_played:
            return
        if Gst is None or not OPENING_SOUND.is_file():
            raise RuntimeError('Native opening audio needs GStreamer and the bundled MP3.')
        Gst.init(None)
        player = Gst.ElementFactory.make('playbin')
        if player is None:
            raise RuntimeError('The GStreamer audio player is unavailable.')
        player.set_property('uri', OPENING_SOUND.as_uri())
        bus = player.get_bus()
        bus.add_signal_watch()
        handler = bus.connect('message', self.opening_audio_message)
        self.opening_audio = (player, bus, handler)
        if player.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            error = bus.pop_filtered(Gst.MessageType.ERROR)
            detail = error.parse_error()[0].message if error else 'Could not start the audio output.'
            self.stop_opening_audio()
            raise RuntimeError(detail)
        self.opening_audio_played = True

    def opening_audio_message(self, _bus, message):
        if message.type == Gst.MessageType.ERROR:
            error, _ = message.parse_error()
            print(f'Runedex opening audio: {error.message}', file=sys.stderr)
        elif message.type != Gst.MessageType.EOS:
            return
        self.stop_opening_audio()

    def stop_opening_audio(self):
        if self.opening_audio is None:
            return
        player, bus, handler = self.opening_audio
        self.opening_audio = None
        bus.disconnect(handler)
        bus.remove_signal_watch()
        player.set_state(Gst.State.NULL)

    def close(self, *_):
        self.stop_opening_audio()
        if self.decoration_watch:
            GLib.source_remove(self.decoration_watch)
            self.decoration_watch = None
        if self.decoration:
            self.bridge.glass_decoration_destroy(self.decoration)
            self.decoration = None
        if self.blur_frame_handler:
            self.blur_frame_clock.disconnect(self.blur_frame_handler)
            self.blur_frame_handler = None
            self.blur_frame_clock = None
        if self.worker:
            for watch in (self.worker_read_watch, self.worker_write_watch):
                if watch: GLib.source_remove(watch)
            self.worker_read_watch = self.worker_write_watch = None
            self.worker.stdin.close()
            try:
                self.worker.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.worker.terminate()
                try: self.worker.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    self.worker.kill()
                    self.worker.wait()
            self.worker.stdout.close()
            self.worker = None
        if self.blur:
            self.bridge.glass_blur_destroy(self.blur)
            self.blur = None
        return False

    def do_shutdown(self):
        self.close()
        Gtk.Application.do_shutdown(self)

    def navigation(self, _view, decision, kind):
        if kind == WebKit.PolicyDecisionType.NAVIGATION_ACTION:
            if decision.get_navigation_action().get_request().get_uri() != ENTRY:
                decision.ignore()
                return True
        elif kind == WebKit.PolicyDecisionType.NEW_WINDOW_ACTION:
            decision.ignore()
            return True
        return False

    def reply(self, value):
        if 'event' in value and self.reload_events is not None:
            self.reload_events.append(value)
            return
        handler = '__glassEvent' if 'event' in value else '__glassReply'
        self.view.evaluate_javascript(f'window.{handler}({json.dumps(value)});', -1, None, None, None, None, None)

    def worker_read(self, _source, condition):
        try:
            data = os.read(self.worker.stdout.fileno(), 65536)
        except BlockingIOError:
            return True
        if not data:
            for identifier in self.worker_pending:
                self.reply({'id': identifier, 'error': 'Codex terminal worker stopped. Reopen codexN.'})
            self.worker_pending.clear()
            self.reply({'event': 'terminal:error', 'message': 'Codex terminal worker stopped. Reopen codexN.'})
            self.worker_read_watch = None
            return False
        self.worker_output += data
        while b'\n' in self.worker_output:
            line, self.worker_output = self.worker_output.split(b'\n', 1)
            value = json.loads(line)
            self.worker_pending.discard(value.get('id'))
            self.reply(value)
        return True

    def worker_write(self, _source, _condition):
        try:
            count = os.write(self.worker.stdin.fileno(), self.worker_input)
            del self.worker_input[:count]
        except BlockingIOError:
            return True
        except BrokenPipeError:
            self.worker_input.clear()
        if self.worker_input: return True
        self.worker_write_watch = None
        return False

    def choose_path(self, identifier, data):
        choices = {
            'file': ('Open file', Gtk.FileChooserAction.OPEN, 'Open'),
            'folder': ('Open project folder', Gtk.FileChooserAction.SELECT_FOLDER, 'Open'),
            'save': ('Save file', Gtk.FileChooserAction.SAVE, 'Save'),
        }
        if not isinstance(data, dict) or data.get('kind') not in choices:
            raise ValueError('Choose a file or folder.')
        if getattr(self, 'file_chooser', None):
            raise ValueError('A file picker is already open.')
        kind = data['kind']
        saving = kind == 'save'
        title, action, accept = choices[kind]
        cwd = Path(data.get('cwd') or os.getcwd()).expanduser().resolve()
        start = cwd
        if saving:
            suggested = Path(data.get('path') or 'Untitled')
            if suggested.is_absolute() and suggested.parent.is_dir():
                start = suggested.parent
        chooser = Gtk.FileChooserNative.new(title, self.window, action, accept, 'Cancel')
        chooser.set_modal(True)
        if start.is_dir():
            chooser.set_current_folder(Gio.File.new_for_path(str(start)))
        if saving:
            chooser.set_current_name(suggested.name)

        def selected(dialog, response):
            try:
                result = None
                if response == Gtk.ResponseType.ACCEPT:
                    chosen = dialog.get_file()
                    if chosen is None or chosen.get_path() is None:
                        raise ValueError('Choose a local file or folder.')
                    path = Path(chosen.get_path()).resolve(strict=not saving)
                    if kind == 'folder':
                        if not path.is_dir():
                            raise ValueError('Choose a folder.')
                        result = {'cwd': str(path)}
                    else:
                        if saving and not path.parent.is_dir():
                            raise ValueError('Choose an existing folder to save in.')
                        if (not saving or path.exists()) and not path.is_file():
                            raise ValueError('Choose a regular file.')
                        root = cwd if path.is_relative_to(cwd) else path.parent
                        result = {'cwd': str(root), 'path': str(path.relative_to(root))}
                self.reply({'id': identifier, 'result': result})
            except Exception as error:
                self.reply({'id': identifier, 'error': str(error)})
            finally:
                dialog.destroy()
                self.file_chooser = None
        self.file_chooser = chooser
        chooser.connect('response', selected)
        chooser.show()

    def message(self, _manager, value):
        identifier = None
        try:
            if self.view.get_uri() != ENTRY:
                return
            message = json.loads(value.to_string())
            identifier, action, data = message['id'], message['action'], message.get('value')
            result = None
            if action in ('terminal:start', 'terminal:write', 'terminal:resize', 'terminal:stop', 'history:list', 'account:read', 'account:logout', 'editor:read', 'editor:write', 'editor:list', 'editor:tasks'):
                if not self.worker or self.worker.poll() is not None:
                    raise ValueError('Codex terminal worker is unavailable')
                encoded = (json.dumps(message) + '\n').encode()
                limit = 16 * 1024 * 1024 if action.startswith('editor:') else 1024 * 1024
                if len(self.worker_input) + len(encoded) > limit:
                    raise ValueError('Desktop request queue is full')
                self.worker_input.extend(encoded)
                self.worker_pending.add(identifier)
                if not self.worker_write_watch:
                    self.worker_write_watch = GLib.io_add_watch(self.worker.stdin.fileno(), GLib.IO_OUT, self.worker_write)
                return
            if action == 'files:choose':
                self.choose_path(identifier, data)
                return
            if action == 'config:read':
                result = dict(self.config)
                result['initialCwd'] = os.getcwd()
                result['palette'] = json.loads((ROOT / 'src/palette.json').read_text())
                result['nativeBlur'] = bool(self.blur)
                result['nativeBlurReason'] = self.blur_reason
                mascot = self.config.get('mascotSprite', 'assets/mascot.png')
                image = Path(mascot).expanduser()
                if not image.is_absolute(): image = ROOT / image
                types = {'.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml'}
                if image.suffix.lower() in types and image.is_file():
                    import base64
                    result['mascotData'] = f'data:{types[image.suffix.lower()]};base64,{base64.b64encode(image.read_bytes()).decode()}'
            elif action == 'chat-pins:list':
                result = read_chat_pins()
            elif action == 'chat-pins:change':
                result = change_chat_pin(data)
            elif action == 'reload:begin':
                if self.reload_chunks is not None:
                    raise ValueError('A reload is already in progress')
                self.reload_chunks = []
                self.reload_events = []
            elif action == 'reload:chunk':
                if type(data) is int and data >= 0:
                    if self.reload_chunks is not None and data < len(self.reload_chunks):
                        result = self.reload_chunks[data]
                elif isinstance(data, str) and 0 < len(data) <= 262144 and self.reload_chunks is not None:
                    self.reload_chunks.append(data)
                else:
                    raise ValueError('Invalid reload state')
            elif action == 'reload:apply':
                if not self.reload_chunks:
                    raise ValueError('No workspace state to reload')
                validator = load_keystroke_validator()
                if CONFIG.exists():
                    updated = json.loads(CONFIG.read_text())
                    if not isinstance(updated, dict):
                        raise ValueError('Invalid Runedex configuration')
                    self.config = updated
                self.validate_keystrokes = validator
                GLib.idle_add(self.view.reload_bypass_cache)
            elif action == 'reload:finish':
                events = self.reload_events or []
                self.reload_chunks = self.reload_events = None
                for event in events:
                    self.reply(event)
            elif action == 'config:fog':
                if isinstance(data, bool) or not isinstance(data, (int, float)) or not math.isfinite(data) or not .65 <= data <= 1:
                    raise ValueError('Invalid fog value')
                self.config['fog'] = data
                self.save_config()
            elif action == 'config:theme':
                if data not in ('light', 'warm', 'dark'): raise ValueError('Invalid theme')
                self.config['theme'] = data
                self.save_config()
            elif action == 'config:appearance':
                if not isinstance(data, dict) or data.get('theme') not in ('light', 'warm', 'dark') or not isinstance(data.get('settings'), dict):
                    raise ValueError('Invalid appearance settings')
                settings = data['settings']
                for key, value in settings.items():
                    valid = (key == 'uiFont' and isinstance(value, str) and value in ('default', 'system', 'serif', 'mono')
                             or key == 'codeFont' and isinstance(value, str) and value in ('default', 'dejavu', 'liberation', 'system')
                             or key == 'codeSize' and type(value) is int and 11 <= value <= 22
                             or key in ('background', 'foreground', 'accent') and isinstance(value, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', value))
                    if not valid: raise ValueError('Invalid appearance setting')
                self.config.setdefault('appearance', {})[data['theme']] = settings
                self.save_config()
            elif action == 'config:keystrokes':
                self.validate_keystrokes(data)
                previous = self.config
                self.config = {**self.config, 'keystrokes': data}
                try:
                    self.save_config()
                except OSError:
                    self.config = previous
                    raise
            elif action == 'window:action':
                if data == 'minimize': self.window.minimize()
                elif data == 'maximize': self.window.unmaximize() if self.window.is_maximized() else self.window.maximize()
                elif data == 'close': self.window.close()
            elif action == 'opening-audio:play':
                self.play_opening_audio()
            elif action == 'opening-audio:stop':
                self.stop_opening_audio()
            elif action == 'blur:regions':
                if not self.blur:
                    self.reply({'id': identifier, 'result': {'enabled': False}})
                    return
                if not isinstance(data, list) or len(data) > 32: raise ValueError('Invalid blur regions')
                values = []
                for item in data:
                    numbers = [item[key] for key in ('x', 'y', 'width', 'height', 'radius')]
                    if any(isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n) or abs(n) > 32768 for n in numbers):
                        raise ValueError('Invalid blur coordinates')
                    values.append(Rect(*(round(number) for number in numbers)))
                regions = (Rect * len(values))(*values)
                if not self.bridge.glass_blur_update(self.blur, regions, len(values)):
                    self.bridge.glass_blur_destroy(self.blur)
                    self.blur = None
                    self.blur_reason = 'The compositor no longer provides blur.'
                    if self.require_blur:
                        self.fail(self.blur_reason)
                        return
                    print(f'Runedex: {self.blur_reason} Continuing with transparency.', file=sys.stderr)
                    self.reply({'id': identifier, 'result': {'enabled': False}})
                    return
                if not self.reported_regions:
                    print('Native Wayland frost requested across the whole Runedex window. Visual confirmation still required.', file=sys.stderr)
                    self.reported_regions = True
                surface = self.window.get_surface()
                surface.queue_render()
                self.blur_frame_clock.request_phase(Gdk.FrameClockPhase.AFTER_PAINT)
            else:
                raise ValueError('Unknown desktop action')
            reply = {'id': identifier, 'result': result}
        except (KeyError, TypeError, ValueError, OSError, RuntimeError) as error:
            reply = {'id': identifier, 'error': str(error)}
        self.reply(reply)

    def pressed(self, gesture, presses, x, y):
        width, height = self.view.get_width(), self.view.get_height()
        edge = None
        if x < 5: edge = Gdk.SurfaceEdge.NORTH_WEST if y < 5 else Gdk.SurfaceEdge.SOUTH_WEST if y > height - 5 else Gdk.SurfaceEdge.WEST
        elif x > width - 5: edge = Gdk.SurfaceEdge.NORTH_EAST if y < 5 else Gdk.SurfaceEdge.SOUTH_EAST if y > height - 5 else Gdk.SurfaceEdge.EAST
        elif y < 5: edge = Gdk.SurfaceEdge.NORTH
        elif y > height - 5: edge = Gdk.SurfaceEdge.SOUTH
        event = gesture.get_last_event(None)
        if event is None: return
        surface = self.window.get_surface()
        if edge is not None:
            surface.begin_resize(edge, event.get_device(), 1, x, y, event.get_time())
        elif y < 30 and max(48, width * .034) < x < width - 116:
            if presses == 2:
                self.window.unmaximize() if self.window.is_maximized() else self.window.maximize()
            else:
                surface.begin_move(event.get_device(), 1, x, y, event.get_time())
        else: return
        gesture.set_state(Gtk.EventSequenceState.CLAIMED)


if __name__ == '__main__':
    if sys.argv[1:] in (['--help'], ['-h']):
        print('runedex [Codex arguments]\n  Native desktop terminal; request blur when supported.\n\n--require-blur  Exit if native blur is unavailable.\n--no-blur       Use desktop transparency only.\n--check         Check imports and the native bridge without opening a window.')
        raise SystemExit(0)
    if '--check' in sys.argv:
        load_bridge()
        load_keystroke_validator()
        ctypes.CDLL('libgtk-4.so.1').gdk_wayland_surface_get_wl_surface
        print('Native host imports and Wayland bridge load. Compositor capability and visuals are not tested by --check.')
        raise SystemExit(0)
    require_blur = '--require-blur' in sys.argv[1:]
    no_blur = '--no-blur' in sys.argv[1:]
    if require_blur and no_blur:
        raise SystemExit('Runedex: Choose either --require-blur or --no-blur.')
    if not Gtk.init_check() or Gdk.Display.get_default() is None:
        raise SystemExit('Runedex: Cannot connect to the desktop display. Run this command from your COSMIC Terminal session.')
    codex_args = [arg for arg in sys.argv[1:] if arg not in ('--require-blur', '--no-blur')]
    application = Glass(codex_args, require_blur=require_blur, no_blur=no_blur)
    status = application.run([sys.argv[0]])
    raise SystemExit(1 if application.failure else status)
