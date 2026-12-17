#!/usr/bin/python3
"""Launch the native Linux app from a desktop icon without a shell or Node.js."""
import os
from pathlib import Path
import sys


def main():
    root = Path(__file__).resolve().parents[1]
    env = dict(os.environ)
    # Desktop sessions do not source .bashrc, which adds the user's Codex CLI.
    env['PATH'] = os.pathsep.join((str(Path.home() / '.local/bin'),
                                  env.get('PATH', os.defpath)))
    env['GDK_BACKEND'] = 'wayland'
    # A dock launch has no project directory. Start at home; projects can be
    # selected in the app. The terminal launcher still inherits its caller's cwd.
    os.chdir(Path.home())
    env['GLASS_START_CWD'] = str(Path.home())
    os.execve('/usr/bin/python3', ['/usr/bin/python3',
              str(root / 'native/linux/host.py'), *sys.argv[1:]], env)


if __name__ == '__main__':
    main()
