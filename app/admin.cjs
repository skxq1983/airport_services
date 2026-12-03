'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const store = require('./storage.cjs');
const { demoForDay, nextDemoDay } = require('./demo-date.cjs');

const help = `机场保障调度管理
  node admin.cjs init --user <主管账号> [--demo] [--secret-file 新文件]
  node admin.cjs user-add --user <账号> --role supervisor|dispatcher|crew|viewer [--team 班组] [--staff 人员编号] [--secret-file 新文件]
  node admin.cjs user-reset --user <账号> [--secret-file 新文件]
  node admin.cjs user-disable --user <账号>
  node admin.cjs user-list
  node admin.cjs backup --file <新备份.sqlite>
  node admin.cjs verify --file <已有备份.sqlite>
  node admin.cjs restore --file <已有备份.sqlite>
  数据目录由 DISPATCH_DATA_DIR 指定；恢复前须停服。`;
function parse(argv) {
  const [cmd, ...args] = argv,
    out = {};
  const options = {
    init: ['user', 'demo', 'secret-file'],
    'user-add': ['user', 'role', 'staff', 'team', 'secret-file'],
    'user-reset': ['user', 'secret-file'],
    'user-disable': ['user'],
    'user-list': [],
    backup: ['file'],
    verify: ['file'],
    restore: ['file']
  };
  if (!Object.hasOwn(options, cmd || '')) throw new Error(help);
  for (let i = 0; i < args.length; i++) {
    const name = args[i].slice(2);
    if (!args[i].startsWith('--') || !options[cmd].includes(name) || Object.hasOwn(out, name))
      throw new Error('未知或重复参数');
    if (name === 'demo') out.demo = true;
    else {
      const v = args[++i];
      if (!v || v.startsWith('--')) throw new Error('缺少参数 ' + name);
      out[name] = v;
    }
  }
  if (['init', 'user-add', 'user-reset', 'user-disable'].includes(cmd) && !out.user)
    throw new Error('须指定 --user');
  if (['backup', 'verify', 'restore'].includes(cmd) && !out.file) throw new Error('须指定 --file');
  if (cmd === 'user-add' && !out.role) throw new Error('须指定 --role');
  return { cmd, o: out };
}
function checkNewDb(dir, db) {
  if (
    db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n ||
    db.prepare('SELECT COUNT(*) AS n FROM users').get().n
  )
    throw new Error('本目录已有业务数据，不能重复初始化');
}
function main(argv, domain = require('./domain.cjs')) {
  const { cmd, o } = parse(argv),
    dir = store.configuredDir();
  if (cmd === 'verify') return store.inspect(path.resolve(o.file), domain);
  if (!['init', 'restore'].includes(cmd) && !fs.existsSync(path.join(dir, store.fileName)))
    throw new Error('未找到数据库');
  const release = store.lease(dir, ['init', 'restore'].includes(cmd) ? 'maintenance' : 'shared');
  let db;
  try {
    if (cmd === 'restore') return store.restore(dir, o.file, domain);
    db = store.dbOpen(dir, cmd === 'init');
    if (cmd === 'backup') return store.backup(db, o.file, domain);
    if (cmd === 'user-list')
      return db.prepare('SELECT id,role,team,staff,enabled FROM users ORDER BY id').all();
    if (cmd === 'user-disable') {
      store.transaction(db, () => store.disableAccount(db, o.user));
      return { disabled: o.user };
    }
    let secretFile;
    const password = crypto.randomBytes(24).toString('base64url');
    const credentialDir = path.join(dir, 'credentials');
    if (!o['secret-file']) store.ensureDir(credentialDir);
    const file = path.resolve(
      o['secret-file'] || path.join(credentialDir, 'access-' + crypto.randomUUID() + '.txt')
    );
    try {
      store.transaction(db, () => {
        if (cmd === 'init') {
          checkNewDb(dir, db);
          const seed = o.demo
            ? demoForDay(require('./demo.json'), nextDemoDay())
            : domain.emptyState();
          store.initial(db, seed, domain);
          store.makeAccount(db, o.user, 'supervisor', '', '', password);
        } else if (cmd === 'user-add')
          store.makeAccount(db, o.user, o.role, o.team || '', o.staff || '', password);
        else store.resetAccount(db, o.user, password);
        store.exclusiveSecret(file, 'username=' + o.user + '\npassword=' + password + '\n');
        secretFile = file;
      });
    } catch (e) {
      if (secretFile && fs.existsSync(secretFile)) fs.unlinkSync(secretFile);
      throw e;
    }
    return {
      user: o.user,
      secretFile,
      detail: '口令仅写入受限凭据文件。移交后请妥善保管或删除该文件。'
    };
  } finally {
    if (db) db.close();
    release();
  }
}
if (require.main === module) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
  } catch (e) {
    console.error(String(e.message));
    process.exitCode = 1;
  }
}
module.exports = { main, parse };
