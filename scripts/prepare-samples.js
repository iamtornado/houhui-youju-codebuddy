'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function run(script, ...args) {
  const node = process.execPath;
  const result = spawnSync(node, [path.join(ROOT, 'scripts', script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

run('generate-sample.js');
run('generate-sample.js', '--check');
run('generate-transcodes.js');
run('build-manifest.js');
