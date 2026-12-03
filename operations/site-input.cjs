'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { tables, sampleRows } = require('./intake/tables.cjs');
const { readText, encodeCsv } = require('./intake/csv.cjs');
const { readDirectory, buildState } = require('./intake/convert.cjs');
const { inspectShift } = require('./intake/readiness.cjs');
const { skeleton, compare } = require('./intake/ledger.cjs');
const { baseSnapshot, reviewChange } = require('./intake/change-review.cjs');
const { demoForDay, nextDemoDay } = require('../app/demo-date.cjs');

const help = [
  '机场试点资料准备与人工对账（只在本机读写独立文件）',
  'site-input.cmd template --dir 新目录 [--demo]',
  'site-input.cmd build --dir 表格目录 --out 新班次.json',
  'site-input.cmd check --file 班次.json [--out 预检结果.json]',
  'site-input.cmd baseline --backup 已验证备份.sqlite --out 新基线.json',
  'site-input.cmd diff --before 原班次.json --after 拟导入.json [--out 新差异.json]',
  'diff 退出码 0 表示本次未见差异，2 表示须人工核对，1 表示资料、规则校验或读取失败。',
  'site-input.cmd manual --report 已结算报告.json --out 新人工清点表.csv',
  'site-input.cmd compare --report 已结算报告.json --manual 人工清点表.csv [--out 对账结果.json]',
  'compare 退出码 0 表示一致，2 表示发现差异，1 表示输入或执行错误。',
  'check 退出码 2 表示尚有待核项，1 表示结构或文件错误；0 表示基本资料可提交业务复验。'
].join('\n');

const commandOptions = {
  template: { required: ['dir'], optional: ['demo'] },
  build: { required: ['dir', 'out'], optional: [] },
  check: { required: ['file'], optional: ['out'] },
  baseline: { required: ['backup', 'out'], optional: [] },
  diff: { required: ['before', 'after'], optional: ['out'] },
  manual: { required: ['report', 'out'], optional: [] },
  compare: { required: ['report', 'manual'], optional: ['out'] }
};

function parse(args) {
  const [cmd, ...remaining] = args;
  const spec = commandOptions[cmd];
  if (!spec || !Object.hasOwn(commandOptions, cmd)) throw new Error(help);
  const opts = {};
  for (let i = 0; i < remaining.length; i++) {
    const token = remaining[i];
    if (!token.startsWith('--')) throw new Error('未知参数 ' + token);
    const key = token.slice(2);
    if (!spec.required.includes(key) && !spec.optional.includes(key))
      throw new Error('本操作不接受 ' + token);
    if (Object.hasOwn(opts, key)) throw new Error('参数重复 ' + token);
    if (key === 'demo') opts[key] = true;
    else {
      const value = remaining[++i];
      if (!value || value.startsWith('--')) throw new Error('缺少参数值 ' + token);
      opts[key] = value;
    }
  }
  for (const key of spec.required) if (!opts[key]) throw new Error('缺少 --' + key);
  return { cmd, opts };
}

function readObject(file) {
  const object = JSON.parse(readText(file).replace(/^\uFEFF/, ''));
  if (!object || Array.isArray(object) || typeof object !== 'object')
    throw new Error('需要 JSON 对象');
  return object;
}

function output(blob, file) {
  const text = typeof blob === 'string' ? blob : JSON.stringify(blob, null, 2) + '\n';
  if (file)
    fs.writeFileSync(path.resolve(file), text, { flag: 'wx', encoding: 'utf8', mode: 0o600 });
  else process.stdout.write(text);
}

function makeTemplate(directory, withDemo) {
  const dest = path.resolve(directory);
  if (fs.existsSync(dest)) throw new Error('模板目录已存在，请选择新目录');
  const parent = path.dirname(dest);
  const staged = fs.mkdtempSync(path.join(parent, '.airport-tables-'));
  try {
    const seed = withDemo ? demoForDay(require('../app/demo.json'), nextDemoDay()) : null;
    const demoRows = seed ? sampleRows(seed) : {};
    for (const [key, schema] of Object.entries(tables)) {
      const csv = encodeCsv(schema.headers, demoRows[key] || []);
      output(csv, path.join(staged, schema.file));
    }
    fs.renameSync(staged, dest);
  } finally {
    // The temporary directory is created by this invocation and contains only its own drafts.
    if (fs.existsSync(staged)) fs.rmSync(staged, { recursive: true, force: true });
  }
  return {
    directory: dest,
    tables: Object.keys(tables).length,
    anonymousExample: Boolean(withDemo)
  };
}

function run(args) {
  const { cmd, opts } = parse(args);
  switch (cmd) {
    case 'template': {
      output(makeTemplate(opts.dir, opts.demo));
      return 0;
    }
    case 'build': {
      const state = buildState(readDirectory(path.resolve(opts.dir)));
      output(state, opts.out);
      output({
        tasks: state.tasks.length,
        flights: state.flights.length,
        staff: state.staff.length,
        result: '已生成，待主管预检并确认导入'
      });
      return 0;
    }
    case 'check': {
      const report = inspectShift(readObject(opts.file));
      output(report, opts.out);
      if (!report.structurallyValid) return 1;
      return report.findings.some((x) => x.level === '待核') ? 2 : 0;
    }
    case 'baseline': {
      const baseline = baseSnapshot(path.resolve(opts.backup));
      output(JSON.stringify(baseline.state), opts.out);
      output({
        已提取备份版本: baseline.version,
        观察时刻: baseline.state.asOf || null,
        输出文件: path.resolve(opts.out),
        内容: '完整班次业务资料'
      });
      return 0;
    }
    case 'diff': {
      const report = reviewChange(readObject(opts.before), readObject(opts.after));
      output(report, opts.out);
      return report.退出码;
    }
    case 'manual': {
      output(skeleton(readObject(opts.report)), opts.out);
      return 0;
    }
    case 'compare': {
      const result = compare(readObject(opts.report), readText(opts.manual));
      output(result, opts.out);
      return result.matched ? 0 : 2;
    }
  }
}

if (require.main === module) {
  try {
    if (!process.argv[2] || process.argv[2] === '--help') process.stdout.write(help + '\n');
    else process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { parse, run, makeTemplate };
