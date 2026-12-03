'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('./storage.cjs');

const root = path.resolve(__dirname, '..');
const windows = process.platform === 'win32';

function launcherEnvironment(changes = {}) {
  const env = { ...process.env };
  delete env.DISPATCH_DATA_DIR;
  delete env.DISPATCH_PORT;
  env.DISPATCH_UNATTENDED = '1';
  return { ...env, ...changes };
}

function runLauncher(command, env, unicodeBuiltins = false) {
  const flags = unicodeBuiltins ? ['/u', '/d', '/c'] : ['/d', '/c'];
  const result = spawnSync(process.env.ComSpec || 'cmd.exe', [...flags, command], {
    cwd: root,
    env,
    windowsHide: true,
    encoding: unicodeBuiltins ? 'utf16le' : 'utf8',
    timeout: 30_000
  });
  if (result.error) throw result.error;
  return result;
}

function settings(env) {
  const result = runLauncher('call deployment-defaults.cmd && set DISPATCH_', env, true);
  assert.equal(result.status, 0);
  const settings = {};
  for (const line of result.stdout.trim().split(/\r?\n/)) {
    const equals = line.indexOf('=');
    if (equals > 0) settings[line.slice(0, equals)] = line.slice(equals + 1);
  }
  return settings;
}

test('Windows 新版启动默认值和覆盖值与本地管理程序保持一致', { skip: !windows }, () => {
  const standard = settings(launcherEnvironment());
  assert.equal(standard.DISPATCH_PORT, '8766');
  assert.equal(
    path.resolve(standard.DISPATCH_DATA_DIR),
    path.resolve(root, '..', 'airport-pilot-data-v11')
  );
  const custom = path.resolve(os.tmpdir(), 'pilot staging 11');
  const overridden = settings(
    launcherEnvironment({ DISPATCH_DATA_DIR: custom, DISPATCH_PORT: '28516' })
  );
  assert.equal(overridden.DISPATCH_DATA_DIR, custom);
  assert.equal(overridden.DISPATCH_PORT, '28516');
});

test('直接调用管理程序与批处理均选用新版同级目录', () => {
  const initial = process.env.DISPATCH_DATA_DIR;
  try {
    delete process.env.DISPATCH_DATA_DIR;
    assert.equal(store.configuredDir(), path.resolve(root, '..', 'airport-pilot-data-v11'));
    const override = path.resolve(os.tmpdir(), 'alternate-dispatch-location');
    process.env.DISPATCH_DATA_DIR = override;
    assert.equal(store.configuredDir(), override);
  } finally {
    if (initial === undefined) delete process.env.DISPATCH_DATA_DIR;
    else process.env.DISPATCH_DATA_DIR = initial;
  }
});

test('空班次与演示班次可在两个独立目录安装，重复初始化返回失败', { skip: !windows }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch launcher '));
  try {
    for (const mode of ['empty', 'demo']) {
      const dataDir = path.join(dir, mode + ' installation');
      const env = launcherEnvironment({ DISPATCH_DATA_DIR: dataDir });
      const first = runLauncher('call init-' + mode + '.cmd', env);
      assert.equal(first.status, 0);
      const listed = runLauncher('call admin.cmd user-list', env);
      assert.equal(listed.status, 0);
      assert.deepEqual(
        JSON.parse(listed.stdout).map((x) => x.id),
        ['supervisor']
      );
      const again = runLauncher('call init-' + mode + '.cmd', env);
      assert.notEqual(again.status, 0);
      const db = store.dbOpen(dataDir);
      try {
        const snapshot = store.snapshot(db);
        assert.equal(snapshot.version, 0);
        assert.equal(snapshot.state.tasks.length > 0, mode === 'demo');
      } finally {
        db.close();
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
