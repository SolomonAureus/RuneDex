"""UTF-8 project file access for Runedex's embedded editor."""
import hashlib
import os
from pathlib import Path
import stat
import tempfile

LIMIT = 2 * 1024 * 1024


def project_root(value):
    if not isinstance(value, dict) or not isinstance(value.get('cwd'), str) or not value['cwd']:
        raise ValueError('Choose a project before opening a file.')
    root = Path(value['cwd']).expanduser().resolve(strict=True)
    if not root.is_dir():
        raise ValueError('Project folder does not exist.')
    return root


def file_path(value, *, allow_root=False):
    root = project_root(value)
    name = value.get('path')
    if not isinstance(name, str) or not name or '\x00' in name:
        raise ValueError('Enter a file path.')
    path = Path(name)
    if name.startswith('~/'):
        path = path.expanduser()
    try:
        path = (path if path.is_absolute() else root / path).resolve()
    except RuntimeError:
        raise ValueError('The file path contains a symbolic link loop.') from None
    if not path.is_relative_to(root) or (path == root and not allow_root):
        raise ValueError('Choose a file inside the current project.')
    return root, path


def list_directory(value):
    root, directory = file_path(value, allow_root=True)
    entries = []
    try:
        children = os.scandir(directory)
    except OSError as error:
        raise ValueError(f'Could not list this folder: {error.strerror}.') from None
    with children:
        for child in children:
            if child.is_symlink():
                try:
                    target = Path(child.path).resolve(strict=True)
                    kind = 'file' if target.is_relative_to(root) and target.is_file() else 'link'
                except (OSError, RuntimeError):
                    kind = 'link'
            elif child.is_dir(follow_symlinks=False):
                kind = 'folder'
            else:
                kind = 'file' if child.is_file(follow_symlinks=False) else 'special'
            entries.append({'name': child.name, 'kind': kind})
    return sorted(entries, key=lambda entry: (entry['kind'] != 'folder', entry['name'].casefold(), entry['name']))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_bytes(path):
    if not stat.S_ISREG(path.stat().st_mode):
        raise ValueError('Choose a regular text file.')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), 'rb') as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise ValueError('Choose a regular text file.')
        data = source.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError('The baseline editor supports files up to 2 MiB.')
    if b'\x00' in data:
        raise ValueError('This file contains binary data.')
    return data


def request(action, value):
    root, path = file_path(value)
    if action == 'editor:read':
        data = read_bytes(path)
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            raise ValueError('The baseline editor supports UTF-8 text files.') from None
        return {'path': str(path.relative_to(root)), 'text': text, 'revision': digest(data),
                'newline': '\r\n' if b'\r\n' in data else '\n'}
    text = value.get('text')
    if not isinstance(text, str):
        raise ValueError('Invalid file contents.')
    data = text.encode('utf-8')
    if len(data) > LIMIT or b'\x00' in data:
        raise ValueError('Save UTF-8 text without binary data, up to 2 MiB.')
    current = read_bytes(path) if path.exists() else None
    revision = value.get('revision')
    if revision != (digest(current) if current is not None else None):
        raise ValueError('The file changed on disk. Reopen it before saving; your edits are still in the editor.')
    mode = stat.S_IMODE(path.stat().st_mode) if current is not None else 0o600
    # Write beside the destination, then atomically replace it. No partial file
    # is left if encoding, permissions, or disk space fail.
    fd, temporary = tempfile.mkstemp(prefix='.rune-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, mode)
        if current is None:
            # A concurrent creator must not be overwritten by a new-file save.
            os.link(temporary, path)
        else:
            if digest(read_bytes(path)) != revision:
                raise ValueError('The file changed on disk. Reopen it before saving.')
            os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return {'path': str(path.relative_to(root)), 'revision': digest(data)}
