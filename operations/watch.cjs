'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const app = path.resolve(__dirname, '../app');
const { configuredDir } = require('../app/storage.cjs');
const data = configuredDir();
const log = path.join(data, 'watch.log');
if (!fs.existsSync(path.join(data, 'dispatch.sqlite'))) {
  process.stderr.write('Select an initialized data directory before starting.\n');
  process.exit(2);
}
let child,
  timer,
  stopping = false,
  rapid = 0;
function note(s) {
  if (fs.existsSync(log) && fs.statSync(log).size >= 1024 * 1024) {
    fs.copyFileSync(log, log + '.1');
    fs.truncateSync(log, 0);
  }
  fs.appendFileSync(log, new Date().toISOString() + ' ' + s + '\n');
}
function start() {
  if (stopping) return;
  const began = Date.now();
  child = spawn(process.execPath, [path.join(app, 'server.cjs')], {
    cwd: app,
    windowsHide: true,
    env: { ...process.env, DISPATCH_DATA_DIR: data },
    stdio: ['ignore', 'inherit', 'inherit']
  });
  child.on('error', (err) => note('launch error ' + err.code));
  child.once('close', (code, signal) => {
    child = null;
    note('service ended code=' + code + ' signal=' + signal);
    if (stopping) return;
    rapid = Date.now() - began < 60_000 ? rapid + 1 : 0;
    if (rapid >= 4) {
      note('stopped after four rapid exits; inspect service configuration and database');
      process.exitCode = 1;
      return;
    }
    timer = setTimeout(start, Math.min(30, 2 ** rapid) * 1000);
  });
  note('service launch requested supervisor=' + process.pid + ' child=' + child.pid);
}
function stop() {
  stopping = true;
  clearTimeout(timer);
  if (child) child.kill('SIGTERM');
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
start();
