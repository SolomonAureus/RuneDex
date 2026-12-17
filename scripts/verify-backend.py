#!/usr/bin/env python3
"""Exercise real PTYs with an isolated CLI double; never use live auth or models."""
import base64
import json
import os
from pathlib import Path
import queue
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
SESSION_ID = '01a18ecc-78d5-7401-9e31-923bdfc3cf63'
FAKE_CODEX = r'''#!/usr/bin/python3
import json,os,signal,subprocess,sys,time
args=sys.argv[1:]
if args == ['login','status']:
 print('PRIVATE_AUTH_MUST_NOT_LEAK',file=sys.stderr)
 sys.exit(0)
if args == ['logout']:
 print('PRIVATE_AUTH_MUST_NOT_LEAK')
 sys.exit(0)
if args == ['login','--device-auth']:
 print('DEVICE_LOGIN')
 sys.exit(0)
def size(*_):
 s=os.get_terminal_size()
 print('SIZE:'+str(s.columns)+'x'+str(s.lines),flush=True)
signal.signal(signal.SIGWINCH,size)
print('\x1b[31mBOOT:'+json.dumps({'args':args,'cwd':os.getcwd(),'tty':os.isatty(0),'controlling':os.tcgetpgrp(0)==os.getpgrp(),'pid':os.getpid()})+'\x1b[0m',flush=True)
size()
for line in sys.stdin:
 line=line.strip()
 if line=='exit': sys.exit(0)
 if line=='fail': sys.exit(7)
 if line=='unicode':
  data='日本語🙂'.encode()
  for byte in data:
   os.write(1,bytes([byte])); time.sleep(.005)
  print('',flush=True)
 elif line=='child':
  child=subprocess.Popen([sys.executable,'-c','import signal,time; signal.signal(signal.SIGHUP,signal.SIG_IGN); time.sleep(120)'])
  print('CHILD:'+str(child.pid),flush=True)
 else: print('ECHO:'+line,flush=True)
'''


class Client:
    def __init__(self, env):
        self.process = subprocess.Popen([sys.executable, '-u', str(ROOT / 'backend/worker.py')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        self.messages = queue.Queue()
        self.saved = []
        self.identifier = 0
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.reader.start()

    def read(self):
        for line in self.process.stdout:
            self.messages.put(json.loads(line))

    def wait(self, predicate, timeout=5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for i, item in enumerate(self.saved):
                if predicate(item):
                    return self.saved.pop(i)
            try:
                item = self.messages.get(timeout=max(.01, deadline-time.monotonic()))
            except queue.Empty:
                break
            if predicate(item):
                return item
            self.saved.append(item)
        raise AssertionError('Timed out waiting for worker response')

    def request(self, action, value=None, error=False):
        self.identifier += 1
        identifier = self.identifier
        self.process.stdin.write(json.dumps({'id': identifier, 'action': action, 'value': value}) + '\n')
        self.process.stdin.flush()
        result = self.wait(lambda item: item.get('id') == identifier)
        if error:
            assert 'error' in result, result
            return result['error']
        assert 'error' not in result, result
        return result.get('result')

    def output(self, key, needle):
        text = ''
        deadline = time.monotonic() + 5
        while needle not in text:
            item = self.wait(lambda value: value.get('event') == 'terminal:data' and value.get('key') == key, timeout=max(.01, deadline-time.monotonic()))
            text += item['data']
        return text

    def close(self):
        if self.process.stdin and not self.process.stdin.closed:
            self.process.stdin.close()
        self.process.wait(timeout=5)
        self.reader.join(timeout=1)
        self.process.stdout.close()
        errors = self.process.stderr.read()
        self.process.stderr.close()
        assert self.process.returncode == 0, errors


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='codexN-tests-')
        self.root = Path(self.temporary.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        (self.bin / 'codex').write_text(FAKE_CODEX)
        (self.bin / 'codex').chmod(0o755)
        self.project = self.root / 'project with spaces; literal $()'
        self.project.mkdir()
        self.home = self.root / 'codex-home'
        (self.home / 'sessions').mkdir(parents=True)
        records = [{'type': 'session_meta', 'payload': {'id': SESSION_ID, 'cwd': str(self.project)}},
                   {'type': 'response_item', 'payload': {'role': 'user', 'content': [{'type': 'input_text', 'text': '<environment_context>ignore</environment_context>'}]}},
                   {'type': 'response_item', 'payload': {'role': 'user', 'content': [{'type': 'input_text', 'text': 'Actual first user prompt'}]}}]
        (self.home / 'sessions/rollout-one.jsonl').write_text('\n'.join(json.dumps(item) for item in records) + '\n{"partial":')
        (self.home / 'sessions/rollout-broken.jsonl').write_text('broken')
        (self.home / 'shell_history').write_text('DO_NOT_LIST_SHELL_HISTORY')
        claims = {'name': 'Test Person', 'email': 'test@example.invalid', 'https://api.openai.com/auth': {'chatgpt_plan_type': 'test-plan'}}
        encoded = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
        (self.home / 'auth.json').write_text(json.dumps({'tokens': {'id_token': 'x.' + encoded + '.x', 'access_token': 'PRIVATE_AUTH_MUST_NOT_LEAK'}}))
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ['PATH'], CODEX_HOME=str(self.home), GLASS_CODEX_ARGS='[]', GLASS_START_CWD=str(self.project))
        self.client = Client(self.env)

    def tearDown(self):
        self.client.close()
        self.temporary.cleanup()

    def start(self, **values):
        return self.client.request('terminal:start', {'cwd': str(self.project), 'cols': 91, 'rows': 27, **values})

    def test_tty_input_resize_unicode_and_exit(self):
        session = self.start()
        key = session['key']
        boot = self.client.output(key, 'SIZE:91x27')
        self.assertIn('"tty": true', boot)
        self.assertIn('"controlling": true', boot)
        self.assertIn('\x1b[31m', boot)
        self.client.request('terminal:resize', {'key': key, 'cols': 110, 'rows': 38})
        self.client.output(key, 'SIZE:110x38')
        self.client.request('terminal:write', {'key': key, 'data': 'hello\n'})
        self.client.output(key, 'ECHO:hello')
        self.client.request('terminal:write', {'key': key, 'data': 'unicode\n'})
        text = self.client.output(key, '日本語🙂')
        self.assertNotIn('\ufffd', text)
        self.client.request('terminal:write', {'key': key, 'data': 'exit\n'})
        ended = self.client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == key)
        self.assertEqual(ended['code'], 0)

    def test_skullminal_runs_an_interactive_shell_independently_of_codex(self):
        env = dict(self.env, SHELL='/bin/bash', HOME=str(self.root), LS_COLORS='di=01;34', GLASS_CODEX_ARGS='["--fixture"]')
        env.pop('NO_COLOR', None)
        client = Client(env)
        try:
            cwd = str(self.project)
            shell_options = {'mode': 'shell', 'cwd': cwd}
            shell = client.request('terminal:start', shell_options)
            key = shell['key']
            self.assertEqual(key, 'shell:' + cwd)
            client.output(key, '\x1b[1;34m')
            client.request('terminal:write', {
                'key': key, 'data': '[[ -t 0 && $- == *i* ]] && printf "Skull:%s:%s\\n" "$PWD" "$TERM"\n'
            })
            client.output(key, 'Skull:' + cwd + ':xterm-256color')
            completed_dir = self.project / 'completion-directory'
            completed_dir.mkdir()
            client.request('terminal:write', {'key': key, 'data': 'cd completion-dir\t\r'})
            client.wait(lambda item: item.get('event') == 'terminal:cwd' and item.get('cwd') == str(completed_dir))
            client.request('terminal:write', {'key': key, 'data': 'ls ..\r'})
            client.output(key, '\x1b[01;34mcompletion-directory')
            codex = client.request('terminal:start', {'cwd': cwd})
            self.assertNotEqual(codex['key'], key)
            self.assertIn('"args": ["--fixture"]', client.output(codex['key'], 'SIZE:80x24'))
            client.request('terminal:write', {'key': key, 'data': 'cd /; printf "Directory:%s\\n" "$PWD"\n'})
            client.output(key, 'Directory:/')
            client.request('terminal:write', {'key': key, 'data': 'printf "Still at:%s\\n"'})
            self.assertEqual(client.request('terminal:start', shell_options), shell)
            self.assertEqual(client.request('terminal:start', shell_options), shell)
            client.request('terminal:write', {'key': key, 'data': ' "$PWD"\nexit\n'})
            client.output(key, 'Still at:/')
            ended = client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == key)
            self.assertEqual(ended['code'], 0)
            self.assertEqual(client.request('terminal:start', shell_options), shell)
            client.request('terminal:write', {'key': key, 'data': 'printf "Reopened:%s\\n" "$PWD"\n'})
            client.output(key, 'Reopened:' + cwd)
        finally:
            client.close()

    def test_skullminal_loads_the_users_bashrc(self):
        self.root.joinpath('.bashrc').write_text("PS1='Fixture prompt> '\nalias skullfixture='echo FROM_BASHRC'\n")
        client = Client(dict(self.env, SHELL='/bin/bash', HOME=str(self.root)))
        try:
            shell = client.request('terminal:start', {'mode': 'shell'})
            client.output(shell['key'], 'Fixture prompt> ')
            client.request('terminal:write', {'key': shell['key'], 'data': 'skullfixture\r'})
            client.output(shell['key'], 'FROM_BASHRC')
        finally:
            client.close()

    def test_fresh_skullminal_restarts_at_project_after_cd(self):
        client = Client(dict(self.env, SHELL='/bin/bash', HOME=str(self.root)))
        try:
            cwd = str(self.project)
            options = {'mode': 'shell', 'cwd': cwd, 'fresh': True}
            first = client.request('terminal:start', options)
            client.request('terminal:write', {'key': first['key'], 'data': 'cd /\n'})
            client.wait(lambda item: item.get('event') == 'terminal:cwd' and item.get('cwd') == '/')
            second = client.request('terminal:start', options)
            self.assertNotEqual(first['key'], second['key'])
            self.assertEqual(second['replaced'], first['key'])
            client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == first['key'])
            client.request('terminal:write', {'key': second['key'], 'data': 'printf "Restarted:%s\\n" "$PWD"\n'})
            client.output(second['key'], 'Restarted:' + cwd)
        finally:
            client.close()

    def test_editor_lists_nested_project_folders_and_hidden_files(self):
        nested = self.project / 'src'
        nested.mkdir()
        (nested / 'main.rs').touch()
        (self.project / '.env.example').touch()
        (self.project / 'external').symlink_to(self.root, target_is_directory=True)
        (self.project / 'internal').symlink_to(nested / 'main.rs')
        cwd = str(self.project)
        self.assertEqual(self.client.request('editor:list', {'cwd': cwd, 'path': '.'}), [
            {'name': 'src', 'kind': 'folder'}, {'name': '.env.example', 'kind': 'file'},
            {'name': 'external', 'kind': 'link'}, {'name': 'internal', 'kind': 'file'}
        ])
        self.assertEqual(self.client.request('editor:list', {'cwd': cwd, 'path': 'src'}), [
            {'name': 'main.rs', 'kind': 'file'}
        ])
        self.assertIn('inside the current project', self.client.request('editor:list', {'cwd': cwd, 'path': 'external'}, error=True))

    def test_project_run_uses_its_own_pty_and_can_run_again_after_exit(self):
        cwd = str(self.root)
        shell_options = {'mode': 'shell', 'cwd': cwd}
        shell = self.client.request('terminal:start', shell_options)
        nested = self.root / 'nested project'
        nested.mkdir()
        source = nested / 'one file; literal $().PY'
        source.write_text('#!/bin/false\nimport os\nprint("RUN_CWD=" + os.getcwd(), flush=True)\nprint("INPUT=" + input())\nraise SystemExit(7)\n')
        options = {**shell_options, 'runFile': {'cwd': cwd, 'path': str(source.relative_to(self.root))}}
        run = self.client.request('terminal:start', options)
        self.assertNotEqual(shell['key'], run['key'])
        self.assertEqual(run['cwd'], str(nested))
        self.client.output(run['key'], 'RUN_CWD=' + str(nested))
        duplicate = self.client.request('terminal:start', options)
        self.assertEqual(duplicate['key'], run['key'])
        self.assertTrue(duplicate['alreadyRunning'])
        self.client.request('terminal:write', {'key': run['key'], 'data': 'hello\r'})
        self.client.output(run['key'], 'INPUT=hello')
        exited = self.client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == run['key'])
        self.assertEqual(exited['code'], 7)
        script = self.root / 'extensionless'
        script.write_text('#!/bin/sh\nprintf "RUN_AGAIN\\n"; IFS= read -r line\n')
        again = self.client.request('terminal:start', {**options, 'runFile': {'cwd': cwd, 'path': script.name}})
        self.assertEqual(again['replaced'], run['key'])
        self.assertNotEqual(again['key'], run['key'])
        self.client.output(again['key'], 'RUN_AGAIN')
        self.client.request('terminal:write', {'key': again['key'], 'data': '\x03'})
        interrupted = self.client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == again['key'])
        self.assertIn(interrupted['code'], (-signal.SIGINT, 128 + signal.SIGINT))
        self.assertEqual(self.client.request('terminal:start', shell_options)['key'], shell['key'])

    @unittest.skipUnless(shutil.which('cc'), 'C compiler unavailable')
    def test_run_c_file_compiles_in_a_temporary_directory(self):
        source = self.root / 'program with spaces.c'
        source.write_text('#include <stdio.h>\nint main(void) { puts("COMPILED_FILE"); return 0; }\n')
        cwd = str(self.root)
        run = self.client.request('terminal:start', {'mode': 'shell', 'cwd': cwd, 'runFile': {'cwd': cwd, 'path': source.name}})
        self.client.output(run['key'], 'COMPILED_FILE')
        event = self.client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == run['key'])
        self.assertEqual(event['code'], 0)
        self.assertEqual(list(self.root.glob('program*')), [source])

    def test_development_tasks_follow_manifests_and_use_project_working_directory(self):
        nested = self.project / 'packages' / 'app'
        nested.mkdir(parents=True)
        for name in ('Cargo.toml', 'CMakeLists.txt', 'Makefile', 'manage.py', 'tsconfig.json'):
            (nested / name).touch()
        (nested / 'package.json').write_text('{"scripts":{"dev":"vite","build":"tsc"}}')
        source = nested / 'hello world; literal $().py'
        source.write_text('from pathlib import Path\nprint("TASK_CWD:" + str(Path.cwd()))\n')
        (nested / 'module.hpp').touch()
        cwd = str(self.project)
        options = {'cwd': cwd, 'path': str(source.relative_to(self.project))}
        tasks = {task['id']: task for task in self.client.request('editor:tasks', options)}
        self.assertTrue({'python-run', 'python-check', 'django-check', 'pytest', 'cargo-check',
                         'cmake-build', 'make', 'npm-dev', 'npm-build', 'ts-check'} <= tasks.keys())
        self.assertEqual(tasks['npm-dev']['directory'], 'packages/app')
        header_tasks = self.client.request('editor:tasks', {'cwd': cwd, 'path': 'packages/app/module.hpp'})
        self.assertIn('Check C++ syntax', [item['label'] for item in header_tasks])
        shell = self.client.request('terminal:start', {**options, 'mode': 'shell', 'task': 'python-run'})
        self.assertEqual(shell['cwd'], str(nested))
        self.client.output(shell['key'], 'TASK_CWD:' + str(nested))
        ended = self.client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == shell['key'])
        self.assertEqual(ended['code'], 0)

    def test_history_reads_codex_titles_and_observes_renames(self):
        self.assertEqual(self.client.request('history:list')[0]['title'], 'Actual first user prompt')
        index = self.home / 'session_index.jsonl'
        index.write_text(json.dumps({'id': SESSION_ID, 'thread_name': 'Fix terminal scrolling'}) + '\n{"partial":\n')
        self.assertEqual(self.client.request('history:list')[0]['title'], 'Fix terminal scrolling')
        with index.open('a') as stream:
            stream.write(json.dumps({'id': SESSION_ID, 'thread_name': 'Improve terminal navigation'}) + '\n')
        items = self.client.request('history:list')
        self.assertEqual([(item['id'], item['title']) for item in items],
                         [(SESSION_ID, 'Improve terminal navigation')])

    def test_history_resume_and_persistent_project_sessions(self):
        items = self.client.request('history:list')
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['title'], 'Actual first user prompt')
        original = self.start()
        self.client.output(original['key'], 'SIZE:91x27')
        self.assertEqual(self.start()['key'], original['key'])
        resumed = self.start(sessionId=SESSION_ID)
        text = self.client.output(resumed['key'], 'SIZE:91x27')
        self.assertIn('"args": ["resume", "' + SESSION_ID + '"]', text)
        self.assertNotEqual(resumed['key'], original['key'])
        self.client.request('terminal:write', {'key': original['key'], 'data': 'still alive\n'})
        self.client.output(original['key'], 'ECHO:still alive')
        self.client.request('terminal:write', {'key': resumed['key'], 'data': 'fail\n'})
        ended = self.client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == resumed['key'])
        self.assertEqual(ended['code'], 7)

    def test_account_only_returns_display_fields_and_device_login(self):
        result = self.client.request('account:read')
        self.assertEqual(result, {'loggedIn': True, 'name': 'Test Person', 'email': 'test@example.invalid', 'plan': 'test-plan'})
        self.assertNotIn('PRIVATE_AUTH', json.dumps(self.client.request('account:logout')))
        login = self.start(mode='login')
        self.client.output(login['key'], 'DEVICE_LOGIN')
        ended = self.client.wait(lambda item: item.get('event') == 'terminal:exit' and item.get('key') == login['key'])
        self.assertEqual(ended['code'], 0)

    def test_reject_invalid_requests_without_losing_live_session(self):
        session = self.start()
        self.client.output(session['key'], 'SIZE:91x27')
        self.assertIn('does not exist', self.start_error(cwd=str(self.root / 'missing')))
        self.assertIn('dimensions', self.start_error(cols=True))
        self.assertIn('available', self.start_error(sessionId='00000000-0000-0000-0000-000000000000'))
        self.client.request('terminal:write', {'key': session['key'], 'data': 'x' * 65537}, error=True)
        self.client.request('terminal:write', {'key': session['key'], 'data': 'valid\n'})
        self.client.output(session['key'], 'ECHO:valid')

    def start_error(self, **values):
        return self.client.request('terminal:start', {'cwd': str(self.project), **values}, error=True)

    def test_editor_roundtrip_and_conflict_preserves_disk(self):
        path = self.project / 'source.py'
        path.write_bytes(b'print("hello")\r\n')
        path.chmod(0o750)
        value = {'cwd': str(self.project), 'path': 'source.py'}
        opened = self.client.request('editor:read', value)
        self.assertEqual(opened['newline'], '\r\n')
        saved = self.client.request('editor:write', {**value, 'text': 'print("日本語🙂")\r\n', 'revision': opened['revision']})
        self.assertEqual(path.read_bytes(), 'print("日本語🙂")\r\n'.encode())
        self.assertEqual(path.stat().st_mode & 0o777, 0o750)
        path.write_text('changed elsewhere')
        message = self.client.request('editor:write', {**value, 'text': 'overwrite', 'revision': saved['revision']}, error=True)
        self.assertIn('changed on disk', message)
        self.assertEqual(path.read_text(), 'changed elsewhere')
        self.assertEqual(list(self.project.glob('.rune-*')), [])

    def test_editor_new_file_never_overwrites_existing_file(self):
        value = {'cwd': str(self.project), 'path': 'new.rs', 'text': 'fn main() {}\n', 'revision': None}
        self.client.request('editor:write', value)
        self.assertIn('changed on disk', self.client.request('editor:write', value, error=True))
        opened = self.client.request('editor:read', {'cwd': str(self.project), 'path': 'new.rs'})
        self.assertEqual(opened['text'], value['text'])
        self.client.request('editor:write', {**value, 'path': 'missing/file.rs'}, error=True)
        self.assertEqual(list(self.project.glob('.rune-*')), [])

    def test_editor_rejects_escape_binary_large_and_special_files(self):
        outside = self.root / 'outside.txt'
        outside.write_text('outside')
        (self.project / 'escape').symlink_to(outside)
        (self.project / 'binary').write_bytes(b'\x00binary')
        (self.project / 'large').write_bytes(b'x' * (2 * 1024 * 1024 + 1))
        (self.project / 'not-utf8').write_bytes(b'\xff')
        os.mkfifo(self.project / 'fifo')
        for name in ('../outside.txt', 'escape', 'binary', 'large', 'not-utf8', 'fifo', '.'):
            self.client.request('editor:read', {'cwd': str(self.project), 'path': name}, error=True)
        self.client.request('editor:write', {'cwd': str(self.project), 'path': 'escape', 'text': 'changed'}, error=True)
        self.assertEqual(outside.read_text(), 'outside')

    def test_editor_large_unicode_message_keeps_worker_alive(self):
        text = '🙂' * 400000
        value = {'cwd': str(self.project), 'path': 'unicode.txt', 'text': text, 'revision': None}
        self.client.request('editor:write', value)
        opened = self.client.request('editor:read', {'cwd': str(self.project), 'path': 'unicode.txt'})
        self.assertEqual(opened['text'], text)
        self.assertEqual(self.client.request('history:list')[0]['title'], 'Actual first user prompt')

    def test_worker_eof_cleans_up_process_and_descendants(self):
        session = self.start()
        boot = self.client.output(session['key'], 'SIZE:91x27')
        parent = json.loads(boot.split('BOOT:', 1)[1].split('\x1b', 1)[0])['pid']
        self.client.request('terminal:write', {'key': session['key'], 'data': 'child\n'})
        output = self.client.output(session['key'], 'CHILD:')
        child = int(output.split('CHILD:', 1)[1].split()[0])
        time.sleep(.1)
        self.client.close()
        # Mark closed so tearDown is idempotent.
        self.client.close = lambda: None
        for pid in (parent, child):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                continue
            stat = Path(f'/proc/{pid}/stat')
            self.assertTrue(stat.exists() and stat.read_text().split()[2] == 'Z', f'Process {pid} survived worker close')


if __name__ == '__main__':
    unittest.main(verbosity=2)
