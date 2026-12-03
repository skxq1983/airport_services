'use strict';

const fs = require('node:fs');

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_RECORDS = 50000;

function parseCsv(input, label = '表格') {
  const text = input.replace(/^\uFEFF/, '');
  const rows = [];
  let cells = [];
  let value = '';
  let quoted = false;
  let justClosed = false;
  let line = 1;
  let startLine = 1;
  let started = false;

  function error(message) {
    throw new Error(label + ' 第 ' + line + ' 行：' + message);
  }

  function endCell() {
    cells.push(value);
    value = '';
    justClosed = false;
    if (cells.length > 128) error('列数超过128');
  }

  function endRow() {
    endCell();
    if (started || cells.some((cell) => cell !== '')) {
      rows.push({ line: startLine, cells });
    }
    if (rows.length > MAX_RECORDS) error('记录数超过文件上限');
    cells = [];
    started = false;
  }

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\0') error('文本含有空字符');
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          value += '"';
          i += 1;
        } else {
          quoted = false;
          justClosed = true;
        }
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i += 1;
        value += '\n';
        line += 1;
      } else {
        value += ch;
      }
    } else if (ch === ',') {
      started = true;
      endCell();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      endRow();
      line += 1;
      startLine = line;
    } else if (justClosed) {
      error('闭引号后只允许分隔符或换行');
    } else if (ch === '"') {
      if (value.length) error('字段中的引号须用双引号包裹并转义');
      quoted = true;
      started = true;
    } else {
      started = true;
      value += ch;
    }
  }
  if (quoted) error('引号未闭合');
  if (started || cells.length || value.length) endRow();
  return rows;
}

function tableRows(text, headings, file) {
  const records = parseCsv(text, file);
  if (records.length === 0) throw new Error(file + ' 缺少表头');
  const columns = records[0].cells.map((h) => h.trim());
  const unique = new Set(columns);
  if (unique.size !== columns.length) throw new Error(file + ' 表头含重复列');
  const missing = headings.filter((h) => !unique.has(h));
  const extra = columns.filter((h) => !headings.includes(h));
  if (missing.length || extra.length) {
    throw new Error(
      file + ' 表头不匹配；缺列：' + missing.join('、') + '；多余列：' + extra.join('、')
    );
  }
  return records.slice(1).map(({ line, cells }) => {
    if (cells.length !== columns.length) throw new Error(file + ' 第 ' + line + ' 行列数错误');
    const data = Object.fromEntries(columns.map((column, i) => [column, cells[i].trim()]));
    return { line, file, data };
  });
}

function encodeCsv(headings, values) {
  function cell(value) {
    const s = value == null ? '' : String(value);
    return /[,"\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  }
  return (
    '\uFEFF' + [headings, ...values].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n'
  );
}

function readText(filename) {
  const stat = fs.statSync(filename);
  if (!stat.isFile() || stat.size > MAX_BYTES)
    throw new Error('文件须为 8 MiB 以内的普通文本：' + filename);
  const bytes = fs.readFileSync(filename);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    return decoder.decode(bytes);
  } catch {
    throw new Error(filename + ' 不是有效的 UTF-8 文件，请按 CSV UTF-8 另存');
  }
}

module.exports = { parseCsv, tableRows, encodeCsv, readText };
