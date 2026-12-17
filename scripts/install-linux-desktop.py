#!/usr/bin/python3
"""Install the native app entry, preserving its existing COSMIC dock identity."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess


def exec_quote(value):
    # Desktop Entry Exec escaping: percent introduces field codes, while these
    # four characters need escaping inside a double-quoted argument.
    value = str(value).replace('%', '%%')
    for character in ('\\', '"', '`', '$'):
        value = value.replace(character, '\\' + character)
    return '"' + value + '"'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', type=Path, default=Path(
        os.environ.get('XDG_DATA_HOME', str(Path.home() / '.local/share'))))
    options = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    launcher = root / 'bin/codex-glass-desktop.py'
    if not (root / 'native/linux/build/glass-blur.so').is_file():
        parser.error('Native bridge is missing. Run npm run build:native first.')
    applications = options.data_dir / 'applications'
    applications.mkdir(parents=True, exist_ok=True)
    # The GTK application ID ends in .desktop; the file suffix is additional.
    entry = applications / 'dev.codexglass.desktop.desktop'
    entry.write_text('\n'.join((
        '[Desktop Entry]', 'Type=Application', 'Name=Rune',
        'Comment=Runedex code editor and Codex terminal',
        f'Exec=/usr/bin/python3 {exec_quote(launcher)}',
        'TryExec=/usr/bin/python3', 'Icon=codex-glass', 'Terminal=false',
        'Categories=Development;', 'StartupNotify=true', '',
    )))
    icon = options.data_dir / 'icons/hicolor/256x256/apps/codex-glass.png'
    icon.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(root / 'assets/app-icon.png', icon)
    if shutil.which('update-desktop-database'):
        subprocess.run(['update-desktop-database', str(applications)], check=True)
    print(f'Installed {entry}')
    print('The pinned Rune icon uses this launcher.')


if __name__ == '__main__':
    main()
