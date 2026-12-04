export type FileCell = { line: number; values: string[] }
export type InputColumn = {
  name: string
  title: string
  hint: string
  optional: boolean
  key: boolean
}
export type Dialect = ',' | ';' | '\t'
export type Binding = {
  target: string
  source: number | null
  constant: string
  trim: boolean
  convert: 'none' | 'localTime' | 'direction' | 'flag'
}
export type FileProblem = { line: number; column: string; issue: string }
export type Conversion = {
  csv: string
  rows: string[][]
  errors: FileProblem[]
}

export function encodeTable(
  rows: (string | null)[][],
  spreadsheet = false,
): string {
  return (
    rows
      .map((row) =>
        row
          .map((cell) => {
            let text = cell ?? ''
            if (spreadsheet && /^\s*[=+@-]/.test(text)) text = "'" + text
            return /[",\r\n]/.test(text)
              ? '"' + text.replace(/"/g, '""') + '"'
              : text
          })
          .join(','),
      )
      .join('\r\n') + '\r\n'
  )
}

export function readTable(plain: string, delimiter: Dialect): FileCell[] {
  const text = plain.replace(/^\uFEFF/, '')
  if (text.length > 350000) throw Error('单文件最多 35 万字符')
  let line = 1,
    origin = 1,
    cell = '',
    quoted = false,
    closed = false,
    started = false
  const result: FileCell[] = []
  let row: string[] = []
  function emit() {
    row.push(cell)
    cell = ''
    closed = false
    if (row.length > 64) throw Error('第 ' + origin + ' 行超过 64 列')
  }
  function finish() {
    emit()
    result.push({ line: origin, values: row })
    row = []
    started = false
    if (result.length > 501) throw Error('请按每批最多 500 条资料拆分文件')
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\0') throw Error('文件含无效字符')
    if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++
      if (quoted) cell += '\n'
      else {
        if (started) finish()
        origin = line + 1
      }
      line++
      continue
    }
    started = true
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') {
        quoted = false
        closed = true
      } else cell += c
    } else if (c === delimiter) emit()
    else if (c === '"') {
      if (cell || closed) throw Error('第 ' + line + ' 行引号位置无效')
      quoted = true
    } else {
      if (closed) throw Error('第 ' + line + ' 行闭引号后还有内容')
      cell += c
    }
    if (cell.length > 1024) throw Error('第 ' + line + ' 行的单元格过长')
  }
  if (quoted) throw Error('第 ' + origin + ' 行引号未闭合')
  if (started) finish()
  if (result.length < 2) throw Error('需要一行表头和至少一行数据')
  const width = result[0].values.length
  if (result[0].values.some((h) => !h.trim())) throw Error('表头含有空列名')
  const bad = result.find((r) => r.values.length !== width)
  if (bad) throw Error('第 ' + bad.line + ' 行列数和表头不一致')
  return result
}

export function guessDelimiter(source: string): Dialect {
  const options: Dialect[] = [',', '\t', ';']
  const attempts = options.map((delimiter) => {
    try {
      return { delimiter, width: readTable(source, delimiter)[0].values.length }
    } catch {
      return { delimiter, width: 0 }
    }
  })
  attempts.sort((a, b) => b.width - a.width)
  return attempts[0].delimiter
}

export function matchColumns(
  schema: InputColumn[],
  header: string[],
): Binding[] {
  function normalize(s: string) {
    return s.trim().toLowerCase().replace(/[ _-]/g, '')
  }
  return schema.map((col) => {
    const matches = header
      .map((name, index) => [name, index] as const)
      .filter(([name]) =>
        [normalize(col.name), normalize(col.title)].includes(normalize(name)),
      )
    return {
      target: col.name,
      source: matches.length === 1 ? matches[0][1] : null,
      constant: '',
      trim: true,
      convert: 'none',
    }
  })
}

function localToOffset(value: string, offset: string): string {
  if (
    !/^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(offset) ||
    (/^[-+]14:/.test(offset) && !offset.endsWith(':00'))
  )
    throw Error('时区偏移无效')
  const fields =
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
      value,
    )
  if (!fields) throw Error('期望日期和当地时刻，如 2026-12-04 07:30')
  const [year, month, day, hour, minute, second] = fields
    .slice(1)
    .map((n) => Number(n || 0))
  if (year < 2000 || year > 2099 || hour > 23 || minute > 59 || second > 59)
    throw Error('日期或时分秒超出范围')
  const stamp = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day)
    throw Error('无效日历日期')
  return stamp.toISOString().slice(0, 19) + offset
}
function convertCell(raw: string, binding: Binding, offset: string): string {
  let text = binding.trim ? raw.trim() : raw
  if (!text) return ''
  switch (binding.convert) {
    case 'none':
      return text
    case 'localTime':
      return localToOffset(text, offset)
    case 'direction': {
      const arrivals = ['进港', '到达', 'ARR']
      const departures = ['离港', '出发', 'DEP']
      text = text.toUpperCase()
      if (arrivals.includes(text)) return 'ARR'
      if (departures.includes(text)) return 'DEP'
      throw Error('方向无法对应进港或离港')
    }
    case 'flag': {
      text = text.toLowerCase()
      if (['是', '已知', 'true', '1'].includes(text)) return 'true'
      if (['否', '未知', 'false', '0'].includes(text)) return 'false'
      throw Error('标志值无法对应是或否')
    }
  }
}

export function convertTable(
  source: FileCell[],
  schema: InputColumn[],
  bindings: Binding[],
  offset: string,
): Conversion {
  const errors: FileProblem[] = []
  const rows: string[][] = []
  const keys = new Map<string, number>()
  for (const record of source.slice(1)) {
    const values: string[] = []
    for (const col of schema) {
      const map = bindings.find((b) => b.target === col.name)
      try {
        if (!map) throw Error('请选择列')
        const raw =
          map.source === null ? map.constant : record.values[map.source]
        if (raw === undefined) throw Error('源文件缺少该列')
        const value = convertCell(raw, map, offset)
        if (!value && !col.optional) throw Error('必填资料为空')
        if (value.length > 512) throw Error('内容长度超过 512 字符')
        values.push(value)
      } catch (ex) {
        values.push('')
        errors.push({
          line: record.line,
          column: col.title,
          issue: ex instanceof Error ? ex.message : '无法转换',
        })
      }
    }
    const key = JSON.stringify(values.filter((_, i) => schema[i].key))
    const previous = keys.get(key)
    if (previous !== undefined)
      errors.push({
        line: record.line,
        column: '业务键',
        issue: '与第 ' + previous + ' 行重复',
      })
    else keys.set(key, record.line)
    rows.push(values)
  }
  return {
    csv: errors.length ? '' : encodeTable([schema.map((c) => c.name), ...rows]),
    rows,
    errors,
  }
}

export function saveFile(
  name: string,
  text: string,
  kind = 'text/csv;charset=utf-8',
) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: kind }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
