window.createProjectTree = function (openFile) {
  const explorer = document.querySelector('#project-explorer');
  const name = document.querySelector('#explorer-name');
  const toggle = document.querySelector('#explorer-toggle');
  const refresh = document.querySelector('#explorer-refresh');
  const files = document.querySelector('#explorer-files');
  let cwd = '';
  let activePath = '';
  let expanded = new Set();
  let fileButtons = new Map();

  function markActive() {
    for (const [path, button] of fileButtons) {
      if (path === activePath) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function message(list, text) {
    const item = document.createElement('li');
    item.className = 'explorer-message';
    item.textContent = text;
    list.replaceChildren(item);
  }

  async function load(list, path) {
    try {
      const entries = await window.glass.editorList({ cwd, path: path ? './' + path : '.' });
      if (!list.isConnected) return;
      if (!entries.length) { message(list, 'Empty folder'); return; }
      for (const entry of entries) {
        const child = path ? path + '/' + entry.name : entry.name;
        const row = document.createElement('li');
        if (entry.kind === 'folder') {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          const children = document.createElement('ul');
          summary.textContent = entry.name;
          summary.title = child;
          details.append(summary, children);
          const expand = () => {
            if (!children.firstChild) {
              message(children, 'Loading…');
              load(children, child);
            }
          };
          details.open = expanded.has(child);
          if (details.open) queueMicrotask(expand);
          details.addEventListener('toggle', () => {
            if (!details.isConnected) return;
            if (details.open) { expanded.add(child); expand(); }
            else expanded.delete(child);
          });
          row.append(details);
        } else if (entry.kind === 'file') {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'explorer-file';
          button.textContent = entry.name;
          button.title = child;
          button.addEventListener('click', () => openFile('./' + child));
          fileButtons.set(child, button);
          row.append(button);
        } else {
          const label = document.createElement('span');
          label.className = 'explorer-file explorer-special';
          label.textContent = entry.name;
          label.title = child + (entry.kind === 'link' ? ' (symbolic link)' : ' (special file)');
          row.append(label);
        }
        list.append(row);
      }
      list.firstChild.remove(); // Loading message.
      markActive();
    } catch (error) {
      if (list.isConnected) message(list, error.message);
    }
  }

  function renderRoot() {
    // Replace the node so outstanding requests for the old tree cannot paint it.
    const root = document.createElement('li');
    const contents = document.createElement('ul');
    root.append(contents);
    files.replaceChildren(root);
    fileButtons = new Map();
    message(contents, 'Loading…');
    load(contents, '');
  }

  function setOpen(open) {
    explorer.inert = !open;
    toggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('explorer-open', open);
  }

  toggle.addEventListener('click', () => setOpen(explorer.inert));
  refresh.addEventListener('click', renderRoot);

  return {
    setProject(next, state = {}) {
      if (!window.glass?.editorList || !next) return;
      const alreadyOpen = cwd === next;
      cwd = next;
      toggle.hidden = false;
      name.textContent = cwd.split('/').pop() || cwd;
      name.title = cwd;
      setOpen(state.open ?? true);
      if (!alreadyOpen) expanded = new Set(state.expanded || []);
      renderRoot();
    },
    setActive(path) { activePath = path; markActive(); },
    get cwd() { return cwd; },
    snapshot() { return cwd ? { cwd, open: !explorer.inert, expanded: [...expanded] } : null; }
  };
};
