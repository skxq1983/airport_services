'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const groups = ['运行服务和调度规则', '调度工作台', '部署和资料核对工具', '测试、模拟和测量程序'];

function groupOf(file) {
  if (!/\.(?:cjs|js|css|html|cmd|ps1)$/i.test(file)) return null;
  if (
    /\.test\.cjs$|scenarios\.cjs$|(?:^|\/)(?:simulate|requirements|performance|acceptance|browser-acceptance|browser-workflow-cases|review-browser|http-performance|supervision-check|source-metrics)\.cjs$|^verify\.cmd$/.test(
      file
    )
  )
    return groups[3];
  if (file.startsWith('app/public/')) return groups[1];
  if (file.startsWith('app/')) return groups[0];
  if (file.startsWith('operations/') || !file.includes('/')) return groups[2];
  return null;
}

function filesUnder(directory) {
  const files = [];
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    if (item.isSymbolicLink()) continue;
    const name = path.join(directory, item.name);
    if (item.isFile()) files.push(name);
    else if (item.isDirectory()) files.push(...filesUnder(name));
  }
  return files;
}

function measure(source, extension) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  let nonempty = 0;
  let code = 0;
  let waitingFor = null;
  for (const line of lines) {
    let remaining = line.trim();
    if (!remaining) continue;
    nonempty++;
    // Skip standalone comments, including multi-line comments followed by code on the last line.
    while (remaining) {
      if (waitingFor) {
        const index = remaining.indexOf(waitingFor);
        if (index < 0) break;
        remaining = remaining.slice(index + waitingFor.length).trimStart();
        waitingFor = null;
      } else if (extension === '.ps1' && remaining.startsWith('#')) {
        break;
      } else if (extension === '.ps1' && remaining.startsWith('<#')) {
        remaining = remaining.slice(2);
        waitingFor = '#>';
      } else if (extension === '.cmd' && /^(?:@?rem(?:\s|$)|::)/i.test(remaining)) {
        break;
      } else if (extension !== '.cmd' && remaining.startsWith('/*')) {
        remaining = remaining.slice(2);
        waitingFor = '*/';
      } else if (extension === '.html' && remaining.startsWith('<!--')) {
        remaining = remaining.slice(4);
        waitingFor = '-->';
      } else if (['.js', '.cjs'].includes(extension) && remaining.startsWith('//')) {
        break;
      } else {
        code++;
        break;
      }
    }
  }
  return { physical: lines.length, nonempty, code };
}

function report() {
  const files = ['app', 'operations'].flatMap((item) => filesUnder(path.join(root, item)));
  for (const name of fs.readdirSync(root, { withFileTypes: true })) {
    if (name.isFile() && name.name.endsWith('.cmd')) files.push(path.join(root, name.name));
  }
  const counts = () => ({ files: 0, physical: 0, nonempty: 0, code: 0 });
  const categories = Object.fromEntries(groups.map((group) => [group, counts()]));
  const total = counts();
  const detail = [];
  for (const name of files.sort()) {
    const file = path.relative(root, name).split(path.sep).join('/');
    const category = groupOf(file);
    if (!category) continue;
    const measurement = measure(fs.readFileSync(name, 'utf8'), path.extname(name));
    detail.push({ file, category, ...measurement });
    for (const dest of [categories[category], total]) {
      dest.files++;
      for (const key of ['physical', 'nonempty', 'code']) dest[key] += measurement[key];
    }
  }
  return {
    release: '1.1.0',
    basis:
      '自有源文件。code 排除空行与整行注释，包含结构定界符。运行时、第三方软件、数据和文档均排除。',
    categories,
    total,
    detail
  };
}
if (require.main === module) process.stdout.write(JSON.stringify(report(), null, 2) + '\n');
module.exports = { report, measure, groupOf };
