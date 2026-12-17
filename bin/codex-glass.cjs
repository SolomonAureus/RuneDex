#!/usr/bin/env node
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  console.log('runedex [Codex arguments]\n  Open the native Linux Runedex editor and Codex terminal on Wayland.\n\nrunedex --require-blur\n  Require native blur; exit if the compositor does not support it.\n\nrunedex --no-blur\n  Open the native window with transparency only.\n\nrunedex --plain [arguments]\n  Run the installed Codex CLI in this terminal.');
  process.exit(0);
}
const plain = args.indexOf('--plain');
if (args.includes('--electron')) {
  console.error('Runedex no longer supports --electron. Use runedex on Linux/Wayland, or --plain for the installed Codex CLI.');
  process.exit(1);
}
const root = path.resolve(__dirname, '..');
const nativeLinux = process.platform === 'linux' && plain < 0;
if ((!nativeLinux && args.some(arg => ['--require-blur', '--no-blur'].includes(arg))) || (args.includes('--require-blur') && args.includes('--no-blur'))) {
  console.error('Runedex: Blur flags need the native Linux host. Choose either --require-blur or --no-blur.');
  process.exit(1);
}
let command = 'codex';
let desktopArgs = [];
if (plain < 0) {
  if (nativeLinux) {
    if (!fs.existsSync(path.join(root, 'native/linux/build/glass-blur.so'))) {
      console.error('Native blur bridge is missing. Run npm run build:native in the Runedex project.');
      process.exit(1);
    }
    command = '/usr/bin/python3';
    desktopArgs = [path.join(root, 'native/linux/host.py'), ...args];
  } else {
    console.error('Runedex desktop requires Linux and a Wayland session. Use --plain to run the installed Codex CLI in this terminal.');
    process.exit(1);
  }
}
if (plain >= 0) args.splice(args.indexOf('--plain'), 1);
const launchEnv = { ...process.env };
launchEnv.GLASS_CODEX_ARGS = JSON.stringify(args);
if (nativeLinux) launchEnv.GDK_BACKEND = 'wayland';
const child = spawn(command, plain >= 0 ? args : desktopArgs, {
  stdio: 'inherit', shell: process.platform === 'win32' && plain >= 0,
  env: plain >= 0 ? process.env : launchEnv
});
child.on('error', error => { console.error(`Could not launch ${plain >= 0 ? 'Codex' : 'Runedex'}: ${error.message}`); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
