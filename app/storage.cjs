'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const roles = new Set(['supervisor', 'dispatcher', 'crew', 'viewer']);
const fileName = 'dispatch.sqlite';
const SCHEMA = 1;
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const date = () => new Date().toISOString();
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const configuredDir = () =>
  path.resolve(
    process.env.DISPATCH_DATA_DIR || path.join(__dirname, '..', '..', 'airport-pilot-data-v11')
  );

class Fault extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function restrict(file, directory = false) {
  if (process.platform !== 'win32') {
    fs.chmodSync(file, directory ? 0o700 : 0o600);
    return;
  }
  const who = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    windowsHide: true,
    encoding: 'utf8'
  });
  const sid = who.match(/S-1-\d+(?:-\d+)+/i)?.[0];
  if (!sid) throw new Error('无法确认当前服务身份，未写入敏感数据');
  const access = directory ? '(OI)(CI)F' : 'F';
  execFileSync(
    'icacls.exe',
    [
      file,
      '/inheritance:r',
      '/grant:r',
      '*' + sid + ':' + access,
      '*S-1-5-18:' + access,
      '*S-1-5-32-544:' + access
    ],
    { windowsHide: true, stdio: 'pipe' }
  );
}
function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    restrict(dir, true);
  }
}
function exclusiveSecret(filename, contents) {
  const fd = fs.openSync(filename, 'wx', 0o600);
  let ok = false;
  try {
    restrict(filename);
    fs.writeFileSync(fd, contents, 'utf8');
    fs.fsyncSync(fd);
    ok = true;
  } finally {
    fs.closeSync(fd);
    if (!ok) fs.unlinkSync(filename);
  }
}
function lease(dir, mode) {
  ensureDir(dir);
  const lock = new DatabaseSync(path.join(dir, 'runtime-lock.sqlite'));
  try {
    lock.exec('PRAGMA busy_timeout=1200');
    lock.exec('CREATE TABLE IF NOT EXISTS lockpoint (n INTEGER)');
    const begin = { service: 'BEGIN IMMEDIATE', shared: 'BEGIN', maintenance: 'BEGIN EXCLUSIVE' }[
      mode
    ];
    if (!begin) throw new Error('invalid lease');
    lock.exec(begin);
    lock.prepare('SELECT COUNT(*) FROM lockpoint').get();
    return () => lock.close();
  } catch (error) {
    lock.close();
    if (String(error.message).includes('locked'))
      throw new Fault(409, 'BUSY', '数据正在使用。恢复前须停止服务及其他维护操作。');
    throw error;
  }
}
function dbOpen(dir, initialize = false) {
  const filename = path.join(dir, fileName);
  if (!initialize && !fs.existsSync(filename))
    throw new Error('尚未初始化数据，请先运行 admin.cjs init');
  const db = new DatabaseSync(filename);
  try {
    const format = db.prepare('PRAGMA user_version').get().user_version;
    if (format !== SCHEMA && (format !== 0 || !initialize)) throw new Error('库版本不受本服务支持');
    if (
      format === 0 &&
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()
    )
      throw new Error('目录已含其他数据，不能初始化');
    db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;'
    );
    if (initialize)
      db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, role TEXT NOT NULL, team TEXT NOT NULL, staff TEXT NOT NULL,
        salt TEXT NOT NULL, secret TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, epoch INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE TABLE IF NOT EXISTS revisions (
        version INTEGER PRIMARY KEY, state TEXT NOT NULL, digest TEXT NOT NULL, at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL, fingerprint TEXT NOT NULL,
        version INTEGER NOT NULL REFERENCES revisions(version)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS audit (
        seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, role TEXT NOT NULL,
        type TEXT NOT NULL, version INTEGER REFERENCES revisions(version)
      ) STRICT;
      PRAGMA user_version=1;
    `);
    if (db.prepare('PRAGMA user_version').get().user_version !== SCHEMA)
      throw new Error('库版本不受本服务支持');
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw e;
  }
}
function actorOf(row) {
  return { id: row.id, role: row.role, team: row.team || '', staffId: row.staff || '' };
}
function audit(db, actor, type, version = null) {
  db.prepare('INSERT INTO audit(at,actor,role,type,version) VALUES (?,?,?,?,?)').run(
    date(),
    actor.id,
    actor.role,
    type,
    version
  );
}
const operator = { id: 'local-admin', role: 'maintenance' };
function digestPassword(pass, salt) {
  return crypto
    .scryptSync(pass, Buffer.from(salt, 'hex'), 32, {
      N: 32768,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024
    })
    .toString('hex');
}
function makeAccount(db, id, role, team, staff, password) {
  if (!/^[\p{L}\p{N}_.@-]{1,64}$/u.test(id || '') || !roles.has(role))
    throw new Error('账号或角色不合法');
  if (
    typeof team !== 'string' ||
    team.length > 80 ||
    typeof staff !== 'string' ||
    staff.length > 80
  )
    throw new Error('班组或人员标识不合法');
  if (role === 'crew' && !team && !staff) throw new Error('班组账号须绑定 --team 或 --staff');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO users(id,role,team,staff,salt,secret) VALUES(?,?,?,?,?,?)').run(
    id,
    role,
    team,
    staff,
    salt,
    digestPassword(password, salt)
  );
  audit(db, operator, 'user-add/' + id);
}
function resetAccount(db, id, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const res = db
    .prepare('UPDATE users SET salt=?,secret=?,epoch=epoch+1 WHERE id=?')
    .run(salt, digestPassword(password, salt), id);
  if (!res.changes) throw new Error('账号不存在');
  audit(db, operator, 'password-reset/' + id);
}
function disableAccount(db, id) {
  const row = db.prepare('SELECT role,enabled FROM users WHERE id=?').get(id);
  if (!row) throw new Error('账号不存在');
  if (
    row.enabled &&
    row.role === 'supervisor' &&
    db.prepare("SELECT COUNT(*) AS n FROM users WHERE enabled=1 AND role='supervisor'").get().n <= 1
  )
    throw new Error('应保留至少一名可用主管');
  db.prepare('UPDATE users SET enabled=0,epoch=epoch+1 WHERE id=?').run(id);
  audit(db, operator, 'user-disable/' + id);
}
function checkedState(state, domain, recorded = false) {
  const json = JSON.stringify(state);
  if (!json || Buffer.byteLength(json) > MAX_STATE_BYTES)
    throw new Fault(413, 'STATE_SIZE', '班次快照超过本版本容量');
  try {
    if (domain.validate(state, { recorded }) === false) throw new Error('输入未通过校验');
  } catch (e) {
    throw new Fault(422, 'INVALID_STATE', String(e.message).slice(0, 300));
  }
  return json;
}
function addRevision(db, version, json) {
  db.prepare('INSERT INTO revisions(version,state,digest,at) VALUES(?,?,?,?)').run(
    version,
    json,
    hash(json),
    date()
  );
}
function initial(db, state, domain) {
  addRevision(db, 0, checkedState(state, domain));
  audit(db, operator, 'initialize', 0);
}
function snapshot(db, number) {
  const r =
    number === undefined
      ? db.prepare('SELECT * FROM revisions ORDER BY version DESC LIMIT 1').get()
      : db.prepare('SELECT * FROM revisions WHERE version=?').get(number);
  if (!r) throw new Fault(404, 'VERSION_UNKNOWN', '指定班次版本不存在');
  if (hash(r.state) !== r.digest) throw new Error('数据完整性核对失败');
  return { version: r.version, state: JSON.parse(r.state) };
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(value[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
function mutate(db, domain, actor, body, isImport) {
  if (
    !body ||
    typeof body.id !== 'string' ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(body.id) ||
    !Number.isSafeInteger(body.version) ||
    body.version < 0
  )
    throw new Fault(400, 'INVALID_REQUEST', '须提供有效操作流水号和非负班次版本');
  const operation = isImport ? body.state : body.command;
  if (!operation || Array.isArray(operation) || typeof operation !== 'object')
    throw new Fault(400, 'INVALID_REQUEST', '缺少操作内容');
  if (
    !isImport &&
    (typeof operation.type !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(operation.type))
  )
    throw new Fault(400, 'INVALID_REQUEST', '操作种类无效');
  if (
    (isImport && actor.role !== 'supervisor') ||
    (!isImport &&
      (actor.role === 'viewer' ||
        (actor.role === 'crew' && !['progress', 'acceptHandover'].includes(operation.type))))
  )
    throw new Fault(403, 'DENIED', '当前岗位无权执行此操作');
  if (
    !isImport &&
    ((operation.type === 'correctProgress' && actor.role !== 'supervisor') ||
      (operation.type === 'acceptHandover' &&
        actor.role === 'crew' &&
        operation.kind !== 'execution'))
  )
    throw new Fault(403, 'DENIED', '当前岗位无权执行此操作');
  const fingerprint = hash(
    canonical({ version: body.version, route: isImport ? 'import' : 'command', operation })
  );
  return transaction(db, () => {
    const row = db.prepare('SELECT * FROM requests WHERE id=?').get(body.id);
    if (row) {
      if (row.actor !== actor.id || row.fingerprint !== fingerprint)
        throw new Fault(409, 'ID_REUSED', '此操作流水号已用于不同请求，请核实当前分工');
      return { version: row.version, replayed: true };
    }
    const old = snapshot(db);
    if (old.version !== body.version)
      throw new Fault(409, 'STALE', '班次安排已更新，请重新核对后确认');
    let next;
    try {
      next = isImport ? operation : domain.apply(old.state, operation, actor);
    } catch (e) {
      if (e.code === 'DENIED') throw new Fault(403, 'DENIED', '当前账号无本项操作权限');
      throw new Fault(422, 'RULE_REJECTED', String(e.message).slice(0, 300));
    }
    const json = checkedState(next, domain, !isImport),
      version = old.version + 1;
    addRevision(db, version, json);
    db.prepare('INSERT INTO requests(id,actor,fingerprint,version) VALUES(?,?,?,?)').run(
      body.id,
      actor.id,
      fingerprint,
      version
    );
    audit(db, actor, isImport ? 'import' : operation.type, version);
    return { version, replayed: false };
  });
}
function inspect(filename, domain) {
  if (!fs.statSync(filename).isFile()) throw new Error('备份不是普通文件');
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (
      integrity.length !== 1 ||
      integrity[0].integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').all().length
    )
      throw new Error('SQLite完整性检查未通过');
    if (db.prepare('PRAGMA user_version').get().user_version !== SCHEMA)
      throw new Error('不兼容的备份版本');
    const users = db.prepare('SELECT * FROM users').all();
    if (!users.some((u) => u.role === 'supervisor' && u.enabled === 1))
      throw new Error('备份缺少可用主管');
    for (const u of users) {
      if (
        !roles.has(u.role) ||
        !/^[a-f0-9]{32}$/.test(u.salt) ||
        !/^[a-f0-9]{64}$/.test(u.secret) ||
        ![0, 1].includes(u.enabled)
      )
        throw new Error('备份账号数据不可用');
    }
    let count = 0;
    for (const r of db
      .prepare('SELECT version,state,digest FROM revisions ORDER BY version')
      .iterate()) {
      if (r.version !== count || hash(r.state) !== r.digest)
        throw new Error('历史版本或校验值不符');
      checkedState(JSON.parse(r.state), domain, true);
      count++;
    }
    if (!count) throw new Error('备份无业务版本');
    const ops = db.prepare('SELECT COUNT(*) AS n FROM requests').get().n;
    if (ops !== count - 1) throw new Error('业务版本与命令数量不一致');
    return {
      version: count - 1,
      users: users.length,
      audit: db.prepare('SELECT COUNT(*) AS n FROM audit').get().n
    };
  } finally {
    db.close();
  }
}
function backup(db, to, domain) {
  to = path.resolve(to);
  const tmp = path.join(path.dirname(to), '.dispatch-' + crypto.randomUUID() + '.sqlite');
  if (fs.existsSync(to)) throw new Error('备份目标已存在，请指定新文件');
  try {
    exclusiveSecret(tmp, '');
    db.prepare('VACUUM INTO ?').run(tmp);
    const report = inspect(tmp, domain);
    fs.linkSync(tmp, to);
    return report;
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
function restore(dir, from, domain) {
  from = path.resolve(from);
  const live = path.join(dir, fileName);
  if (from === path.resolve(live)) throw new Error('恢复输入不能是当前活动数据库');
  // Work from one private copy to avoid changes to the source between verification and import.
  const staged = path.join(dir, '.restore-' + crypto.randomUUID() + '.sqlite');
  const existing = fs.existsSync(live);
  let db, previous;
  try {
    fs.copyFileSync(from, staged, fs.constants.COPYFILE_EXCL);
    restrict(staged);
    inspect(staged, domain);
    db = dbOpen(dir, !existing);
    if (existing) {
      previous = path.join(dir, 'before-restore-' + crypto.randomUUID() + '.sqlite');
      backup(db, previous, domain);
    }
    db.prepare('ATTACH DATABASE ? AS restored').run(staged);
    transaction(db, () => {
      for (const name of ['requests', 'audit', 'revisions', 'users'])
        db.exec('DELETE FROM main.' + name);
      for (const name of ['users', 'revisions', 'requests', 'audit'])
        db.exec('INSERT INTO main.' + name + ' SELECT * FROM restored.' + name);
      const current = snapshot(db);
      audit(db, operator, 'restore', current.version);
    });
    return { version: snapshot(db).version, previous: previous || null };
  } finally {
    if (db) db.close();
    if (fs.existsSync(staged)) fs.unlinkSync(staged);
  }
}
module.exports = {
  roles,
  fileName,
  configuredDir,
  Fault,
  ensureDir,
  restrict,
  exclusiveSecret,
  lease,
  dbOpen,
  transaction,
  actorOf,
  audit,
  digestPassword,
  makeAccount,
  resetAccount,
  disableAccount,
  initial,
  snapshot,
  mutate,
  inspect,
  backup,
  restore,
  MAX_STATE_BYTES
};
