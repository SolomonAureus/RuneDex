const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

// Run the actual entry points with process/spawn doubles: no desktop or CLI starts.
function run(file, args = [], platform = 'linux', bridgeExists = true) {
  const launches = [];
  const output = [];
  let exit;
  const stopped = Symbol('exit');
  const processDouble = {
    argv: ['node', file, ...args], platform, env: { PATH: '/fixture/bin' },
    exit(code) { exit = code; throw stopped; }
  };
  const spawn = (command, argv, options) => {
    launches.push({ command, args: argv, options });
    return { on() {} };
  };
  const context = {
    __dirname: path.dirname(path.join(root, file)), process: processDouble,
    console: { log: value => output.push(value), error: value => output.push(value) },
    require(name) {
      if (name === 'node:path') return path;
      if (name === 'node:fs') return { existsSync: () => bridgeExists };
      if (name === 'node:child_process') return { spawn, spawnSync: (...values) => { spawn(...values); return { status: 0 }; } };
      throw new Error(`Unexpected launcher dependency: ${name}`);
    }
  };
  try { vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), context); }
  catch (error) { if (error !== stopped) throw error; }
  return { launches, output: output.join('\n'), exit };
}

const cli = 'bin/codex-glass.cjs';
const native = run(cli, ['resume', 'fixture-session']);
assert.equal(native.launches.length, 1);
assert.equal(native.launches[0].command, '/usr/bin/python3');
assert.equal(native.launches[0].args[0], path.join(root, 'native/linux/host.py'));
assert.equal(native.launches[0].options.env.GDK_BACKEND, 'wayland');
assert.deepEqual(JSON.parse(native.launches[0].options.env.GLASS_CODEX_ARGS), ['resume', 'fixture-session']);
for (const flag of ['--no-blur', '--require-blur']) {
  const result = run(cli, [flag]);
  assert.equal(result.launches.length, 1);
  assert.equal(result.launches[0].args[1], flag);
}
for (const args of [['--no-blur', '--require-blur'], ['--plain', '--no-blur'], ['--electron']]) {
  const result = run(cli, args);
  assert.equal(result.exit, 1);
  assert.equal(result.launches.length, 0);
}
const missing = run(cli, [], 'linux', false);
assert.equal(missing.exit, 1);
assert.match(missing.output, /build:native/);
for (const platform of ['darwin', 'win32']) {
  const unsupported = run(cli, [], platform);
  assert.equal(unsupported.exit, 1);
  assert.equal(unsupported.launches.length, 0);
  assert.match(unsupported.output, /requires Linux/);
  const plain = run(cli, ['--plain', '--version'], platform);
  assert.equal(plain.launches[0].command, 'codex');
  assert.deepEqual(Array.from(plain.launches[0].args), ['--version']);
}
const help = run(cli, ['--help']);
assert.equal(help.exit, 0);
assert.equal(help.launches.length, 0);
assert.match(help.output, /Wayland/);
const pack = run('scripts/package.cjs', ['--dist']);
assert.equal(pack.exit, 0);
assert.equal(pack.launches[0].command, '/usr/bin/python3');
assert.deepEqual(Array.from(pack.launches[0].args), [path.join(root, 'scripts/package-linux-host.py'), '--dist']);
for (const platform of ['darwin', 'win32']) {
  const pack = run('scripts/package.cjs', [], platform);
  assert.equal(pack.exit, 1);
  assert.equal(pack.launches.length, 0);
}
console.log('PASS: native launch, Codex argument forwarding, blur flags, plain mode, unsupported platforms and native packaging. No live processes started.');
