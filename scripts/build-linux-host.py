#!/usr/bin/env python3
"""Build only the small Wayland client bridge; GTK/WebKit remain system libraries."""
from pathlib import Path
import shlex
import shutil
import subprocess
import sys

if sys.platform != 'linux':
    raise SystemExit(0)
root = Path(__file__).resolve().parents[1]
native = root / 'native/linux'
build = native / 'build'
for tool in ('cc', 'wayland-scanner', 'pkg-config'):
    if not shutil.which(tool):
        raise SystemExit(f'Missing {tool}. Install build-essential, libwayland-dev and libwayland-bin.')
build.mkdir(parents=True, exist_ok=True)
for filename, stem in [('ext-background-effect-v1.xml', 'background-effect'),
                       ('server-decoration.xml', 'server-decoration')]:
    protocol = native / 'protocol' / filename
    subprocess.run(['wayland-scanner', 'client-header', str(protocol), str(build / f'{stem}-client.h')], check=True)
    subprocess.run(['wayland-scanner', 'private-code', str(protocol), str(build / f'{stem}-protocol.c')], check=True)
flags = shlex.split(subprocess.check_output(['pkg-config', '--cflags', '--libs', 'wayland-client'], text=True))
subprocess.run(['cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-fPIC', '-shared',
                '-I', str(build), str(native / 'blur.c'), str(native / 'decoration.c'),
                str(build / 'background-effect-protocol.c'), str(build / 'server-decoration-protocol.c'),
                '-o', str(build / 'glass-blur.so'), *flags, '-lm'], check=True)
print(f'Built {build / "glass-blur.so"}')
