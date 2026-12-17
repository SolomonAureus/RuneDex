#!/usr/bin/env python3
"""Private stdio RPC worker. Owns POSIX PTYs; never opens a network listener."""
import base64
import codecs
from datetime import datetime, timedelta
import errno
import fcntl
from functools import lru_cache
import json
import os
from pathlib import Path
import pwd
import selectors
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time
import uuid
import development
import editor

CODEX_HOME = Path(os.environ.get('CODEX_HOME', str(Path.home() / '.codex')))
COMPILE_AND_RUN = """import os, subprocess, sys
program = sys.argv[1]
status = subprocess.call([*sys.argv[2:], '-o', program])
if status:
    sys.exit(status if status > 0 else 128 - status)
os.execv(program, [program])
"""


def emit(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=True) + '\n')
    sys.stdout.flush()


def interactive_shell():
    try:
        login_shell = pwd.getpwuid(os.getuid()).pw_shell
    except KeyError:
        login_shell = ''
    for candidate in (os.environ.get('SHELL', ''), login_shell, '/bin/bash', '/bin/sh'):
        shell = Path(candidate)
        if shell.is_absolute() and shell.is_file() and os.access(shell, os.X_OK):
            if shell.name == 'bash':
                return [str(shell), '--rcfile', str(Path(__file__).with_name('skullminal.bashrc')), '-i']
            return [str(shell), '-i']
    raise ValueError('No interactive shell was found.')


def indexed_titles():
    """Load Codex's persisted conversation names, including later renames."""
    titles = {}
    try:
        with (CODEX_HOME / 'session_index.jsonl').open(encoding='utf-8', errors='replace') as index:
            for line in index:
                try:
                    row = json.loads(line)
                    identifier = str(uuid.UUID(row['id']))
                    title = ' '.join(row['thread_name'].split())[:180]
                    if title:
                        titles[identifier] = title
                except (ValueError, TypeError, KeyError, AttributeError):
                    continue
    except OSError:
        pass
    return titles


@lru_cache(maxsize=2048)
def rollout_metadata(file, modified_ns, size):
    """Read a bounded prefix of a rollout for resume data and legacy titles."""
    meta, title = None, None
    with file.open('rb') as source:
        remaining = 8 * 1024 * 1024
        while remaining > 0 and (line := source.readline(remaining)):
            remaining -= len(line)
            try:
                record = json.loads(line)
            except (ValueError, UnicodeError):
                continue
            payload = record.get('payload', {})
            if record.get('type') == 'session_meta':
                meta = payload
            text = ''
            if record.get('type') == 'event_msg' and payload.get('type') == 'user_message':
                text = payload.get('message', '')
            elif record.get('type') == 'response_item' and payload.get('role') == 'user':
                text = '\n'.join(c.get('text', '') for c in payload.get('content', []) if c.get('type') == 'input_text')
            if isinstance(text, str) and text.strip() and not text.lstrip().startswith(('<environment_context>', '<permissions instructions>', '# AGENTS.md', '<INSTRUCTIONS>')):
                title = ' '.join(text.split())[:180]
            if meta and title:
                break
    return meta, title


def history():
    titles = indexed_titles()
    items = {}
    now = datetime.now().astimezone()
    for file in (CODEX_HOME / 'sessions').rglob('rollout-*.jsonl'):
        try:
            stat = file.stat()
            meta, prompt = rollout_metadata(file, stat.st_mtime_ns, stat.st_size)
            if not meta:
                continue
            identifier = str(uuid.UUID(meta.get('id') or meta.get('session_id')))
            stamp = datetime.fromtimestamp(stat.st_mtime).astimezone()
            if identifier in items and items[identifier]['timestamp'] >= stamp.timestamp():
                continue
            group = 'Today' if stamp.date() == now.date() else 'Yesterday' if stamp.date() == (now - timedelta(days=1)).date() else 'Earlier'
            seconds = max(0, (now - stamp).total_seconds())
            ago = ('Just now' if seconds < 60 else f'{int(seconds // 60)} min ago' if seconds < 3600 else
                   f'{int(seconds // 3600)} hours ago' if group == 'Today' else 'Yesterday' if group == 'Yesterday' else
                   f'{max(1, (now.date() - stamp.date()).days)} days ago')
            items[identifier] = {'id': identifier, 'title': titles.get(identifier) or prompt or 'Untitled conversation',
                                 'cwd': meta.get('cwd', ''), 'date': group, 'ago': ago, 'timestamp': stamp.timestamp()}
        except (OSError, ValueError, TypeError, AttributeError):
            continue
    return sorted(items.values(), key=lambda item: item['timestamp'], reverse=True)


def account(command):
    status = subprocess.run([command, 'login', 'status'], capture_output=True, timeout=10)
    result = {'loggedIn': status.returncode == 0, 'name': 'Codex', 'email': '', 'plan': 'Unknown'}
    if not result['loggedIn']:
        result['name'] = 'Account'
        return result
    try:
        auth = json.loads((CODEX_HOME / 'auth.json').read_text())
        token = auth.get('tokens', {}).get('id_token', '')
        claims = json.loads(base64.urlsafe_b64decode(token.split('.')[1] + '==='))
        # These are display hints from the local cache, not verified identity claims.
        result['name'] = str(claims.get('name') or claims.get('email') or 'Codex')[:100]
        result['email'] = str(claims.get('email', ''))[:200]
        result['plan'] = str(claims.get('https://api.openai.com/auth', {}).get('chatgpt_plan_type') or 'Unknown')[:60]
    except (OSError, ValueError, IndexError, TypeError, AttributeError):
        pass
    # Never return command output, auth mode secrets, or raw tokens.
    return result


class Worker:
    def __init__(self):
        self.selector = selectors.DefaultSelector()
        self.sessions = {}
        self.fresh_shell = None
        self.project_runs = {}
        self.command = shutil.which('codex')
        self.initial_args = json.loads(os.environ.get('GLASS_CODEX_ARGS', '[]'))
        self.initial_cwd = os.environ.get('GLASS_START_CWD', os.getcwd())
        self.first_start = True
        self.running = True

    @staticmethod
    def dimensions(value):
        cols, rows = value.get('cols', 80), value.get('rows', 24)
        if type(cols) is not int or type(rows) is not int or not 2 <= cols <= 1000 or not 1 <= rows <= 500:
            raise ValueError('Invalid terminal dimensions')
        return cols, rows

    def start(self, value):
        if not isinstance(value, dict):
            raise ValueError('Invalid terminal request')
        cols, rows = self.dimensions(value)
        cwd = str(Path(value.get('cwd') or self.initial_cwd).expanduser().resolve())
        if not Path(cwd).is_dir():
            raise ValueError(f'Project folder does not exist: {cwd}')
        session_id = value.get('sessionId')
        mode = value.get('mode')
        run_file = value.get('runFile')
        project = cwd
        compile_file = False
        if mode not in (None, 'login', 'shell'):
            raise ValueError('Invalid session mode')
        replace = None
        if mode == 'shell':
            if session_id:
                raise ValueError('Skullminal cannot resume a Codex conversation.')
            if run_file is not None:
                replace = self.project_runs.get(cwd)
                if replace in self.sessions:
                    return {'key': replace, 'cwd': self.sessions[replace]['cwd'], 'alreadyRunning': True}
                key = 'shell:run:' + str(uuid.uuid4())
                cwd, command, compile_file = development.file_command(run_file)
            elif value.get('task'):
                task_cwd, command = development.task_command({**value, 'cwd': cwd})
                key = 'shell:task:' + str(uuid.uuid5(uuid.NAMESPACE_URL, json.dumps([task_cwd, command])))
                cwd = task_cwd
            elif value.get('fresh'):
                replace = self.fresh_shell
                key = 'shell:fresh:' + str(uuid.uuid4())
                command = interactive_shell()
            else:
                key = 'shell:' + cwd
                command = interactive_shell()
        else:
            if not self.command:
                raise ValueError('Codex CLI was not found on PATH. Install it before opening codexN.')
            if session_id:
                session_id = str(uuid.UUID(session_id))
                if not any(item['id'] == session_id for item in history()):
                    raise ValueError('This Codex conversation is no longer available')
            key = 'resume:' + session_id if session_id else 'project:' + cwd
            if value.get('fresh') or mode:
                key = str(uuid.uuid4())
            args = ['login', '--device-auth'] if mode == 'login' else ['resume', session_id] if session_id else self.initial_args if self.first_start else []
            command = [self.command, *args]
        previous = self.sessions.get(key)
        if previous and previous['process'].poll() is None:
            return {'key': key, 'cwd': cwd}
        if previous:
            self.close_session(key)
        if len(self.sessions) >= 16 and replace not in self.sessions:
            raise ValueError('Sixteen sessions are open. Close a session or reopen the window to start another.')
        master, slave = os.openpty()
        build = None
        try:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
            env = dict(os.environ, TERM='xterm-256color', COLORTERM='truecolor', COLORFGBG='0;15')
            if mode == 'shell' and run_file is None and not value.get('task'):
                env['SHELL'] = command[0]
            if compile_file:
                build = tempfile.TemporaryDirectory(prefix='rune-build-')
                command = [sys.executable, '-c', COMPILE_AND_RUN, str(Path(build.name) / 'program'), *command]
            # A standalone, single-threaded worker makes preexec_fn safe here.
            process = subprocess.Popen(command, cwd=cwd, env=env, stdin=slave, stdout=slave, stderr=slave,
                                       start_new_session=True, preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0))
        except BaseException:
            os.close(master)
            if build:
                build.cleanup()
            raise
        finally:
            os.close(slave)
        os.set_blocking(master, False)
        self.sessions[key] = {'process': process, 'fd': master, 'decoder': codecs.getincrementaldecoder('utf-8')('replace'),
                              'input': bytearray(), 'cwd': cwd, 'build': build}
        self.selector.register(master, selectors.EVENT_READ, key)
        if mode == 'shell' and run_file is not None:
            self.project_runs[project] = key
        elif mode == 'shell' and value.get('fresh') and not value.get('task'):
            self.fresh_shell = key
            if replace:
                self.close_session(replace)
        if mode != 'shell':
            self.first_start = False
        result = {'key': key, 'cwd': cwd}
        if replace:
            result['replaced'] = replace
        return result

    def close_session(self, key, notify=True):
        session = self.sessions.pop(key, None)
        if not session:
            return
        process = session['process']
        try:
            os.killpg(process.pid, signal.SIGHUP)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=1)
        # A child may ignore HUP after its parent exits. Reap the entire owned
        # process group, including those descendants, before dropping the PTY.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        if session['fd'] is not None:
            self.selector.unregister(session['fd'])
            os.close(session['fd'])
        if session['build']:
            session['build'].cleanup()
        if notify:
            emit({'event': 'terminal:exit', 'key': key, 'code': process.returncode})

    def request(self, action, value):
        if action in ('editor:read', 'editor:write'):
            return editor.request(action, value)
        if action == 'editor:list':
            return editor.list_directory(value)
        if action == 'editor:tasks':
            return development.list_tasks(value)
        if action == 'terminal:start':
            return self.start(value)
        if action in ('terminal:write', 'terminal:resize', 'terminal:stop'):
            if not isinstance(value, dict):
                raise ValueError('Invalid terminal request')
            session = self.sessions.get(value.get('key'))
            if not session:
                raise ValueError('Session has ended')
            if action == 'terminal:stop':
                self.close_session(value['key'])
            elif action == 'terminal:resize':
                cols, rows = self.dimensions(value)
                if session['fd'] is not None:
                    fcntl.ioctl(session['fd'], termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
            else:
                text = value.get('data')
                if not isinstance(text, str) or len(text) > 65536:
                    raise ValueError('Invalid terminal input')
                if session['fd'] is None or session['process'].poll() is not None:
                    raise ValueError('Session has ended')
                encoded = text.encode('latin1' if value.get('binary') else 'utf-8')
                if len(session['input']) + len(encoded) > 1024 * 1024:
                    raise ValueError('Terminal input queue is full')
                session['input'].extend(encoded)
                self.selector.modify(session['fd'], selectors.EVENT_READ | selectors.EVENT_WRITE, value['key'])
            return None
        if action == 'history:list':
            return history()
        if action == 'account:read':
            if not self.command:
                return {'loggedIn': False, 'name': 'Account', 'email': '', 'plan': 'Unknown'}
            return account(self.command)
        if action == 'account:logout':
            if not self.command:
                raise ValueError('Codex CLI was not found on PATH')
            completed = subprocess.run([self.command, 'logout'], capture_output=True, timeout=10)
            if completed.returncode:
                raise ValueError('Codex sign out failed. Check codex logout in your terminal.')
            return account(self.command)
        raise ValueError('Unknown desktop action')

    def terminal_io(self, key, mask):
        session = self.sessions[key]
        fd = session['fd']
        if mask & selectors.EVENT_WRITE:
            try:
                count = os.write(fd, session['input'])
                del session['input'][:count]
                if not session['input']:
                    self.selector.modify(fd, selectors.EVENT_READ, key)
            except BlockingIOError:
                pass
            except OSError:
                session['input'].clear()
                self.selector.modify(fd, selectors.EVENT_READ, key)
        if mask & selectors.EVENT_READ:
            try:
                data = os.read(fd, 32768)
            except BlockingIOError:
                return
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                data = b''
            if data:
                emit({'event': 'terminal:data', 'key': key, 'data': session['decoder'].decode(data)})
                if key.startswith('shell:'):
                    try:
                        cwd = os.readlink(f'/proc/{session["process"].pid}/cwd')
                    except OSError:
                        return
                    if cwd != session['cwd']:
                        session['cwd'] = cwd
                        emit({'event': 'terminal:cwd', 'key': key, 'cwd': cwd})
            else:
                tail = session['decoder'].decode(b'', final=True)
                if tail:
                    emit({'event': 'terminal:data', 'key': key, 'data': tail})
                self.selector.unregister(fd)
                os.close(fd)
                session['fd'] = None

    def run(self):
        self.selector.register(sys.stdin.fileno(), selectors.EVENT_READ, None)
        pending = b''
        try:
            while self.running:
                for selected, mask in self.selector.select(.1):
                    if selected.data is not None:
                        if selected.data in self.sessions:
                            self.terminal_io(selected.data, mask)
                        continue
                    data = os.read(sys.stdin.fileno(), 65536)
                    if not data:
                        return
                    pending += data
                    # A 2 MiB editor buffer can expand sixfold in JSON escapes.
                    if len(pending) > 16 * 1024 * 1024:
                        raise ValueError('Oversized desktop message')
                    while b'\n' in pending:
                        line, pending = pending.split(b'\n', 1)
                        identifier = None
                        try:
                            message = json.loads(line)
                            identifier = message['id']
                            result = self.request(message['action'], message.get('value'))
                            emit({'id': identifier, 'result': result})
                        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
                            # Command stderr and auth-file contents must never enter RPC errors.
                            error = sys.exception()
                            emit({'id': identifier, 'error': str(error) if isinstance(error, ValueError) else 'The desktop operation failed.'})
                for key, session in list(self.sessions.items()):
                    if session['fd'] is None and session['process'].poll() is not None:
                        self.close_session(key)
        finally:
            for key in list(self.sessions):
                self.close_session(key, notify=False)
            self.selector.close()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        Worker().run()
    except BrokenPipeError:
        pass
