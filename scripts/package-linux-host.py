#!/usr/bin/env python3
"""Package the native Linux GTK/WebKit host and its shared frontend assets."""
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

root = Path(__file__).resolve().parents[1]
subprocess.run([sys.executable, str(root / 'scripts/build-linux-host.py')], check=True)
package = root / 'dist/linux-native'
if package.exists():
    shutil.rmtree(package)
package.mkdir(parents=True, exist_ok=True)
for directory in ('src', 'assets', 'backend'):
    shutil.copytree(root / directory, package / directory, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
for filename in ('config.example.json', 'README.md'):
    shutil.copyfile(root / filename, package / filename)
for relative in ('bin/codex-glass-desktop.py', 'scripts/install-linux-desktop.py',
                 'native/linux/host.py', 'native/linux/keystrokes.py', 'native/linux/build/glass-blur.so',
                 'native/linux/protocol/ext-background-effect-v1.xml',
                 'native/linux/protocol/server-decoration.xml'):
    destination = package / relative
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(root / relative, destination)
launcher = package / 'runedex'
launcher.write_text('#!/bin/sh\nset -eu\nglass_package_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexport GDK_BACKEND=wayland\nexec /usr/bin/python3 "$glass_package_dir/native/linux/host.py" "$@"\n')
launcher.chmod(0o755)
shutil.copy2(launcher, package / 'codexN')
shutil.copy2(launcher, package / 'rune')
print(f'Built native Linux application: {launcher}')
if '--dist' in sys.argv:
    archive = root / 'dist/runedex-linux.tar.gz'
    with tarfile.open(archive, 'w:gz') as bundle:
        bundle.add(package, arcname='runedex')
    print(f'Created {archive}')
