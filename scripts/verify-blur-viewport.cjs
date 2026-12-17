const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../src/app.js'), 'utf8');
const sync = source.slice(source.indexOf('function syncBlurRegions('), source.indexOf('function showError('));
let queued;
const sent = [];
const window = { innerWidth: 1440, innerHeight: 900,
  glass: { setBlurRegions: regions => { sent.push(regions); return Promise.resolve(); } } };
const context = vm.createContext({ window, config: {}, blurFrame: 0,
  requestAnimationFrame: fn => { queued = fn; return 1; }, cancelAnimationFrame: () => {},
  showError: message => { throw Error(message); } });
vm.runInContext(sync, context);
for (const [width, height] of [[1440, 900], [800, 540], [1920, 1080]]) {
  window.innerWidth = width; window.innerHeight = height;
  vm.runInContext('syncBlurRegions()', context);
  queued();
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), [{x: 0, y: 0, width, height, radius: 0}]);
}
context.config.nativeBlur = false;
queued = null;
vm.runInContext('syncBlurRegions()', context);
assert.equal(queued, null);
console.log('PASS: full-window frost covers card gaps at three window sizes; transparency mode skips blur.');
