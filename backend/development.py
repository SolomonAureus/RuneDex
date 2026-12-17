"""Discover explicit development tasks for the open project."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tomllib

from editor import file_path, project_root, read_bytes

PYTHON = {'.py', '.pyi', '.pyw'}
C = {'.c', '.h'}
CPP = {'.C', '.H', '.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx', '.ipp', '.tpp', '.ixx', '.cppm'}
TS = {'.ts', '.tsx', '.mts', '.cts'}
NPM_TASKS = ('dev', 'start', 'build', 'test', 'lint', 'check', 'typecheck', 'type-check')
FILE_INTERPRETERS = {
    '.sh': ('sh',), '.bash': ('bash',), '.zsh': ('zsh',), '.fish': ('fish',),
    '.rb': ('ruby',), '.pl': ('perl',), '.php': ('php',), '.lua': ('lua',),
    '.go': ('go', 'run'), '.java': ('java',), '.swift': ('swift',), '.kts': ('kotlinc', '-script'),
    '.dart': ('dart', 'run'), '.jl': ('julia',), '.r': ('Rscript',), '.ps1': ('pwsh', '-File'),
    '.htm': ('xdg-open',), '.html': ('xdg-open',),
}


def project_folders(root, directory):
    return [directory, *(parent for parent in directory.parents if parent.is_relative_to(root))]


def python_interpreter(folders):
    for folder in folders:
        candidate = folder / '.venv/bin/python'
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return 'python3'


def require_executable(command):
    executable = shutil.which(command[0])
    if executable is None:
        raise ValueError(f'{Path(command[0]).name} was not found. Install it or put it on PATH.')
    return [executable, *command[1:]]


def node_executable():
    if node := shutil.which('node'):
        return node
    # A desktop launch may not have sourced nvm.
    nvm = Path(os.environ.get('NVM_DIR', Path.home() / '.nvm'))
    candidates = [(tuple(map(int, item.parent.parent.name[1:].split('.'))), str(item))
                  for item in nvm.glob('versions/node/v*/bin/node')
                  if re.fullmatch(r'v\d+\.\d+\.\d+', item.parent.parent.name) and os.access(item, os.X_OK)]
    return max(candidates)[1] if candidates else None


def typescript_command(source, folders):
    node = node_executable()
    if node:
        for folder in folders:
            tsx = folder / 'node_modules/.bin/tsx'
            if tsx.is_file():
                return [node, str(tsx), str(source)]
    if tsx := shutil.which('tsx'):
        return [node, tsx, str(source)] if node else [tsx, str(source)]
    if bun := shutil.which('bun'):
        return [bun, str(source)]
    if source.suffix.lower() != '.jsx' and (deno := shutil.which('deno')):
        return [deno, 'run', str(source)]
    if node and source.suffix.lower() in {'.ts', '.mts', '.cts'}:
        version = subprocess.run([node, '--version'], capture_output=True, text=True, timeout=5).stdout
        if match := re.match(r'v(\d+)\.(\d+)', version):
            if tuple(map(int, match.groups())) >= (22, 6):
                return [node, '--experimental-strip-types', str(source)]
    raise ValueError('Install tsx or Bun to run this file.')


def rust_command(source, folders):
    for folder in folders:
        manifest = folder / 'Cargo.toml'
        if not manifest.is_file():
            continue
        relative = source.relative_to(folder)
        if relative == Path('src/main.rs'):
            with manifest.open('rb') as handle:
                name = tomllib.load(handle).get('package', {}).get('name')
        elif relative.parent == Path('src/bin'):
            name = source.stem
        elif source.name == 'main.rs' and relative.parent.parent == Path('src/bin'):
            name = source.parent.name
        else:
            return None
        if name:
            return ['cargo', 'run', '--manifest-path', str(manifest), '--bin', name]
    return None


def file_command(value):
    root, source = file_path(value)
    if not source.is_file():
        raise ValueError('Choose an existing file to run.')
    suffix = '.C' if source.suffix == '.C' else source.suffix.lower()
    cwd = str(source.parent)
    folders = project_folders(root, source.parent)
    first_line = read_bytes(source)[:4096].split(b'\n', 1)[0]
    if suffix in {'.py', '.pyw'}:
        command = [python_interpreter(folders), str(source)]
    elif suffix in {'.js', '.mjs', '.cjs'}:
        command = [node_executable() or 'node', str(source)]
    elif suffix in TS | {'.jsx'}:
        command = typescript_command(source, folders)
    elif suffix in {'.c', '.C', '.cc', '.cpp', '.cxx', '.c++', '.cp', '.ixx', '.cppm'}:
        compiler, language = ('cc', 'c') if suffix == '.c' else ('c++', 'c++')
        return cwd, require_executable([compiler, '-x', language, str(source)]), True
    elif suffix == '.rs':
        command = rust_command(source, folders)
        if command is None:
            return cwd, require_executable(['rustc', '--edition=2021', str(source)]), True
    elif suffix in FILE_INTERPRETERS:
        command = [*FILE_INTERPRETERS[suffix], str(source)]
    else:
        shebang = os.fsdecode(first_line[2:]).strip().split(maxsplit=1) if first_line.startswith(b'#!') else []
        if not shebang:
            raise ValueError('Rune could not find a runner for this file type.')
        if shebang == ['/usr/bin/env', 'node']:
            shebang = [node_executable() or 'node']
        command = [*shebang, str(source)]
    return cwd, require_executable(command), False


def tasks(value):
    root = project_root(value)
    source = None
    if value.get('path'):
        try:
            _, source = file_path(value)
        except (OSError, ValueError):
            pass
    suffix = source.suffix if source else ''
    directory = source.parent if source and source.parent.is_dir() else root
    folders = project_folders(root, directory)
    found = {}

    def add(key, label, cwd, *command):
        found[key] = {'label': label, 'cwd': cwd, 'command': command}

    def nearest(*names):
        return next((folder for folder in folders if any((folder / name).is_file() for name in names)), None)

    cargo = nearest('Cargo.toml')
    if cargo:
        for action in ('check', 'run', 'test'):
            add('cargo-' + action, 'Cargo ' + action, cargo, 'cargo', action)

    cmake = nearest('CMakeLists.txt')
    if cmake:
        add('cmake-configure', 'Configure CMake', cmake, 'cmake', '-S', '.', '-B', 'build')
        add('cmake-build', 'Build with CMake', cmake, 'cmake', '--build', 'build')
    make = nearest('GNUmakefile', 'makefile', 'Makefile')
    if make:
        add('make', 'Build with Make', make, 'make')

    python = nearest('manage.py', 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'pytest.ini')
    if python or suffix in PYTHON:
        cwd = python or root
        interpreter = python_interpreter(folders)
        if source and source.is_file() and suffix in PYTHON:
            add('python-check', 'Check Python syntax', cwd, interpreter, '-c',
                'import pathlib,sys; p=pathlib.Path(sys.argv[1]); compile(p.read_bytes(),str(p),"exec")', str(source))
            if suffix != '.pyi':
                add('python-run', 'Run Python file', cwd, interpreter, str(source))
        if python:
            add('pytest', 'Run pytest', python, interpreter, '-m', 'pytest')
        django = nearest('manage.py')
        if django:
            add('django-check', 'Check Django project', django, interpreter, 'manage.py', 'check')
            add('django-run', 'Run Django server', django, interpreter, 'manage.py', 'runserver')

    if source and source.is_file() and (suffix in C | CPP or suffix.lower() in CPP):
        is_cpp = suffix not in C
        compiler, language = ('c++', 'c++') if is_cpp else ('cc', 'c')
        add('c-syntax', f'Check {language.upper()} syntax', root, compiler, '-fsyntax-only', '-x', language, str(source))

    package = nearest('package.json')
    if package:
        try:
            with (package / 'package.json').open(encoding='utf-8') as manifest:
                data = json.load(manifest)
            scripts = data.get('scripts') if isinstance(data, dict) else None
        except (OSError, ValueError):
            scripts = None
        if isinstance(scripts, dict):
            for name in NPM_TASKS:
                if isinstance(scripts.get(name), str):
                    add('npm-' + name, 'npm run ' + name, package, 'npm', 'run', name)

    tsconfig = nearest('tsconfig.json')
    if tsconfig or (source and source.is_file() and suffix in TS):
        tsc = next((str(folder / 'node_modules/.bin/tsc') for folder in folders
                    if (folder / 'node_modules/.bin/tsc').is_file()), 'tsc')
        arguments = ['--project', str(tsconfig / 'tsconfig.json')] if tsconfig else [str(source)]
        add('ts-check', 'Type-check TypeScript', tsconfig or root, tsc, '--noEmit', *arguments)
    return found


def list_tasks(value):
    root = project_root(value)
    return [{'id': key, 'label': task['label'], 'directory': str(task['cwd'].relative_to(root))}
            for key, task in tasks(value).items()]


def task_command(value):
    task = tasks(value).get(value.get('task'))
    if task is None:
        raise ValueError('That development task is no longer available.')
    return str(task['cwd']), require_executable(task['command'])
