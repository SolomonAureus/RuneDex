# Runedex

A glass desktop coding workspace with an embedded code editor and the installed Codex CLI in a real PTY. Runedex uses Python, GTK4 and WebKit on Linux/Wayland, with optional compositor blur. The frontend is plain HTML, CSS and JavaScript in `src/`; it does not use Zed's GPUI. Desktop launch and packaging currently support Linux only.

## Run

### From the Linux archive

Use a Wayland desktop session and an archive built for your CPU architecture (`uname -m`). Rune needs system Python 3, PyGObject, GTK4, WebKitGTK 6.0 and the Wayland client library. On Ubuntu 24.04 or Pop!_OS 24.04, install them with:

```sh
sudo apt install python3-gi gir1.2-gtk-4.0 gir1.2-webkit-6.0 libwayland-client0
```

For the opening sound, also install `gir1.2-gstreamer-1.0`. Install the [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) separately, confirm `codex --version` works in your terminal, and run `codex login` to use your own account. The Rune launcher uses system Python directly.

```sh
tar -xzf runedex-linux.tar.gz
cd runedex
./rune --check
./rune
```

To add **Rune** to your app menu, keep the extracted directory in a permanent location and run `/usr/bin/python3 scripts/install-linux-desktop.py` from inside it. Run the installer again if you move the directory.

### From source

```sh
cd ~/Desktop/Porjects/Death_to_AI/ChodeX
npm start
# Or, from your project directory:
runedex
```

Launch from the terminal with `runedex`. The `rune` and `codexN` aliases also work. They inherit the calling directory and pass CLI arguments through, including `resume <session-id>`. `--plain` runs Codex in the calling terminal. Native Linux accepts `--no-blur` or `--require-blur`; both still require a Wayland desktop. The normal `codex` command is unchanged. The former `--electron` option is no longer supported.

The source CLI uses Node.js to start `/usr/bin/python3 native/linux/host.py`. The desktop icon launches the Python host directly. Built Linux packages use a shell launcher and need no Node.js at runtime. The host exposes `window.glass` to the WebView and sends private stdio JSON messages to `backend/worker.py`, which owns terminal sessions and delegates project-file operations to `backend/editor.py`.

npm manages development tools through `package.json` and `package-lock.json`. Run `npm ci` to install them. Playwright is the only npm development dependency; xterm is bundled locally under `src/vendor/xterm/`. Native runtime dependencies are system Python 3, PyGObject, GTK4, WebKit 6.0 bindings and the installed Codex CLI. Building the bridge also requires a C compiler, pkg-config, wayland-scanner and Wayland client development libraries.

Refresh the application-menu entry with `/usr/bin/python3 scripts/install-linux-desktop.py`. The desktop icon is labeled **Rune**. Hover over the right-hand terminal icon to see **Runedex**.

## Editor and terminal

Move the pointer to the left edge to reveal the navigation rail. The folder icon opens a menu with **Open file…** and **Open folder…**, using the native desktop file picker. Opening a folder slides its project tree into a separate panel next to the rail. Use **Project files** on the rail to close or reopen the panel. Click a folder to expand it or a file to edit it. The tree includes hidden files and loads directories as you expand them. Use the refresh button after changes on disk. Opening a file outside the current project switches to its parent folder before loading it.

Runedex starts in the full editor frame. The right bar provides:

- **Codex:** the full Codex terminal. The editor slides right in 0.2 seconds while the terminal slides left into view in 0.7 seconds.
- **Zed symbol:** the full editor, sliding left into view in 0.4 seconds.
- **Skullminal** slides in from the right over the editor or Codex. Click the flame again to close it and return focus to the workspace. The shell opens in the active file's parent folder, including for a newly saved file. With an untitled editor or a folder open on its own, it starts in the project folder. It uses `$SHELL`, the account's login shell, or Bash when available. Bash loads your usual `~/.bashrc`. Press Tab for shell completion and use `cd` to change directory. The path above the prompt updates as you move.

Click the mode letter in the left bar or press **Ctrl+M** to cycle through **Discuss**, **Work**, and **All**, including while you have an unsent draft. You can also enter `/mode` by itself. During a response, Runedex shows the requested mode with a dashed border and applies it when Codex accepts the switch. Discuss uses Codex Plan mode. Work is for implementation, and All is for discussion and coding. All three use your existing Codex approval and sandbox settings. The indicator uses the installed Dirtyline 36Daysoftype 2022 font.

Codex's **Plan** mode is available through `/plan` or **Shift+Tab**. Use `/permissions` to see the CLI's active permissions.

Reduced motion disables transitions and shows one flame frame. Rapid toggles cancel stale focus timers; hidden panes cannot receive keyboard input. Codex and shell sessions keep running as you switch views, and Runedex preserves the editor buffer. The companion stays anchored at the bottom-right.

The embedded editor supports UTF-8 files up to 2 MiB, line numbers, cursor position, Tab/Shift+Tab indentation and Enter auto-indentation. Use **New** to start an untitled file. The toolbar language menu defaults to **Auto**, which checks the filename and falls back to recognizable content. The detected language appears in the status bar. Manual choices are Plain Text, C, C++, JavaScript, Python, Rust and TypeScript. Open a file from the folder menu or with Ctrl/Cmd+O. **Save** and Ctrl/Cmd+S write directly to the current file. The first save of an untitled file opens the desktop location picker with a suggested filename. Browser preview supports editing and language selection. Opening and saving files requires the desktop app.

Click **Run** in the desktop editor to run the active file from its parent folder. Rune uses the file extension to choose a runner and falls back to a shebang when the extension has no matching runner. For example, it runs Python and JavaScript with their interpreters, compiles standalone C, C++ and Rust files, and opens HTML in your default browser. Install the runtime or compiler for the language you're using. **Save & Run** saves edits first and opens a save picker for an untitled file. In Skullminal, switch between **Shell** and **Run output**, or press Ctrl+C in the run terminal to interrupt the program.

Press Ctrl/Cmd+F anywhere inside the editor to find literal text, ignoring case. Enter and Shift+Enter in the search field move to the next and previous matches, wrapping at the ends; Escape closes search and returns to the code. The search bar shows the match count and scrolls to the selected result.

Saves preserve LF/CRLF format and existing permissions. New files use owner-only permissions. Writes are atomic and compare a revision hash against the disk file; a detected external change leaves the disk file and editor text intact. File access rejects project escapes, symlinks outside the project, binary files, non-UTF-8 text and special files.

The Zed logo and One Light reference theme come from the adjacent `zed-main/zed-main` folder. Notices are in `assets/editor/`. The editor runs in Runedex's WebView. Tree-sitter, language servers, completion, multi-cursor editing and Zed extensions are not implemented. Using the actual Zed editor requires moving the application surface to GPUI.

## Projects and existing controls

Project tiles now live inside History, leaving the right bar for editor and terminal controls. Switching projects preserves each project's in-memory editor draft and terminal session. Drafts do not persist across restarts; save them before closing. Opening another file asks before discarding unsaved changes. History search/resume, new terminal sessions, account/login, appearance settings, native blur and companion animation retain their existing behavior.

Use the pin beside a chat in History to keep it in the left bar. Runedex saves up to five pins across launches. Click a numbered pin or press Ctrl+F1 through Ctrl+F5 to open the chat. Use Ctrl+Fn+1 through Ctrl+Fn+5 on keyboards where Fn+number produces a function key. Unpin a chat from History to free its slot.

Ctrl/Cmd+H opens History by default. In **Settings → Keystrokes**, choose an action under **Left Bar** or **Right Bar** and press the shortcut you want to assign. Use **Clear** to remove a shortcut. Runedex saves these settings between launches.

Shortcuts can use printable keys, including punctuation. A shortcut assigned to a plain key also fires in the editor and terminal. Pair it with a modifier such as Ctrl to keep the plain key available for typing.

Press and release **Super** (the Windows key) to assign it by itself, or hold it while pressing another key to assign a combination. Desktop shortcuts that intercept Super take precedence over Runedex.

The reload button below Skullminal, or **Ctrl+Shift+R**, refreshes the interface, settings, and shortcut validation in the current window. Runedex restores the open view, unsaved drafts, and terminal output, with the existing Codex and Skullminal sessions still running. Changes to the GTK host itself or the terminal worker take effect when Runedex is reopened.

The real terminal retains Codex's approvals, keyboard controls, ANSI colors, scrollback, selection, paste, Ctrl+C and modified Enter behavior. Closing the window terminates owned PTYs, not an independently managed Codex daemon.

Settings remain at `${XDG_CONFIG_HOME:-~/.config}/codex-glass/config.json` on Linux. Existing custom projects and appearance settings are preserved. The old untouched first shortcut migrates to Runedex's current source folder.

Open the settings button to access the **Appearance** tab. Themes include Light, Warm and **Dark**, which uses Monokai Pro colors across the workspace, editor and terminal. Expand **Additional settings** to choose an interface font, editor/terminal font and code font size, or customize background, text and accent colors. Each theme saves its own customizations; **Reset this theme** restores only the selected theme. Changes apply to existing terminal sessions without clearing their output or the editor buffer. Fonts use installed system fonts with local fallbacks. Account controls are in the separate **Account** tab.

## Checks and packaging

```sh
npm run check
npm run verify:launcher
npm run verify:backend
npm run verify:terminal
npm run verify:editor
npm run verify:appearance
/usr/bin/python3 native/linux/host.py --check
npm run verify
npm run build
```

Backend checks use real PTYs with an isolated CLI double and temporary files, without using live authentication or models. Editor/terminal unit checks use DOM doubles. The Playwright suite checks interactions, geometry, transitions and reduced motion and writes screenshots only when it passes. `GLASS_CHROMIUM_PATH` selects an existing compatible Chromium binary. This sandbox currently prevents browser startup, so the updated layout has not been visually verified here.

`npm run build` produces `dist/linux-native/runedex` and the `rune` and `codexN` aliases. `npm run dist` additionally produces `dist/runedex-linux.tar.gz` for the build machine's CPU architecture. Share that archive with the installation steps above. It bundles the frontend, worker, native Wayland bridge and desktop-menu installer.

`npm run preview` serves `http://127.0.0.1:8788`. The browser has no execution bridge, account access or native desktop blur. Native blur remains compositor-controlled; protocol/capability checks do not establish its appearance. Verify on the actual Wayland desktop with high-contrast content behind the window.
