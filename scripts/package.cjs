const { spawnSync } = require('node:child_process');
const path = require('node:path');
const distribute = process.argv.includes('--dist');
if (process.platform !== 'linux') {
  console.error('Runedex desktop packaging currently supports Linux only.');
  process.exit(1);
}
const args = [path.join(__dirname, 'package-linux-host.py'), ...(distribute ? ['--dist'] : [])];
const result = spawnSync('/usr/bin/python3', args, { stdio: 'inherit' });
if (result.error) { console.error(result.error.message); process.exit(1); }
process.exit(result.status ?? 1);
