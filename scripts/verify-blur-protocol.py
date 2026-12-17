#!/usr/bin/env python3
"""Compile and run the native blur protocol regression without a desktop."""
from pathlib import Path
import shlex
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
native = root / 'native/linux'
subprocess.run(['/usr/bin/python3', str(root / 'scripts/build-linux-host.py')], check=True)
with tempfile.TemporaryDirectory(prefix='codex-glass-blur-') as temporary:
    directory = Path(temporary)
    flags = shlex.split(subprocess.check_output(['pkg-config', '--cflags', '--libs', 'wayland-client'], text=True))
    executable = directory / 'verify-blur-protocol'
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-pthread',
                    '-I', str(directory), '-I', str(native / 'build'),
                    str(root / 'scripts/verify-blur-protocol.c'),
                    str(native / 'build/background-effect-protocol.c'),
                    str(native / 'build/server-decoration-protocol.c'), '-o', str(executable), *flags, '-lm'], check=True)
    subprocess.run([str(executable)], check=True, timeout=15)
