import { readTable, encodeTable } from './airportFiles'

export type PatternDay = { start: number; end: number } | null
export type PersonPlan = {
  id: string
  plan: string
  phase: number
  stand: string
  offset: number
}
export type Revision = {
  person: string
  date: string
  replacement: PatternDay
  stand: string
  reason: string
}
export type WorkDay = {
  person: string
  date: string
  plan: string
  cycleDay: number
  start: string | null
  end: string | null
  stand: string
  reason: string
}
const dayMillis = 86400000
function dateNumber(text: string) {
  if (!/^20\d\d-\d\d-\d\d$/.test(text)) throw Error('日期需要 YYYY-MM-DD')
  const day = new Date(text + 'T00:00:00Z')
  if (
    !Number.isFinite(day.valueOf()) ||
    day.toISOString().slice(0, 10) !== text
  )
    throw Error('无法识别日期 ' + text)
  return day.valueOf() / dayMillis
}
function clock(text: string) {
  const m = /^(\d\d):(\d\d)$/.exec(text)
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59)
    throw Error('时刻须为 00:00 至 23:59')
  return Number(m[1]) * 60 + Number(m[2])
}
function smallInt(text: string, lo: number, hi: number) {
  if (!/^-?\d+$/.test(text)) throw Error('须填写整数')
  const value = Number(text)
  if (value < lo || value > hi)
    throw Error('整数须在 ' + lo + ' 至 ' + hi + ' 之间')
  return value
}
function key(text: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,63}$/.test(text))
    throw Error('人员、班制或机位编码无效')
  return text
}
function read<T>(
  source: string,
  columns: string[],
  parse: (f: Record<string, string>) => T,
): T[] {
  const records = readTable(source, ',')
  const names = records[0].values.map((v) => v.trim())
  if (
    names.length !== columns.length ||
    !columns.every((n) => names.includes(n))
  )
    throw Error('需要以下列：' + columns.join(','))
  return records.slice(1).map((record) => {
    const fields = Object.fromEntries(
      columns.map((n) => [n, record.values[names.indexOf(n)].trim()]),
    )
    try {
      return parse(fields)
    } catch (e) {
      throw Error(
        '第 ' +
          record.line +
          ' 行：' +
          (e instanceof Error ? e.message : '资料无效'),
      )
    }
  })
}
function period(start: string, end: string, nextDay: string): PatternDay {
  if (!start && !end) {
    if (nextDay && nextDay !== '0') throw Error('轮休行不能填写跨日天数')
    return null
  }
  const first = clock(start),
    last = clock(end) + 1440 * smallInt(nextDay, 0, 1)
  if (last <= first || last - first > 1440)
    throw Error('班段须大于零且不超过 24 小时')
  return { start: first, end: last }
}
export function parsePatterns(source: string): Map<string, PatternDay[]> {
  const plans = new Map<string, Map<number, PatternDay>>()
  read(source, ['plan', 'day', 'start', 'end', 'endDay'], (f) => {
    const id = key(f.plan),
      day = smallInt(f.day, 1, 90),
      span = period(f.start, f.end, f.endDay)
    if (!plans.has(id)) plans.set(id, new Map())
    const days = plans.get(id)!
    if (days.has(day)) throw Error('班制周期中的同一天重复')
    days.set(day, span)
  })
  const result = new Map<string, PatternDay[]>()
  for (const [plan, rows] of plans) {
    const max = Math.max(...rows.keys())
    if (max !== rows.size)
      throw Error(plan + ' 的周期日须从 1 起连续，轮休日也须登记')
    result.set(
      plan,
      Array.from({ length: max }, (_, i) => rows.get(i + 1)!),
    )
  }
  return result
}
export function parsePeople(source: string): PersonPlan[] {
  const unique = new Set<string>()
  return read(
    source,
    ['person_id', 'plan', 'phase', 'stand', 'offsetMinutes'],
    (f) => {
      const person = key(f.person_id)
      if (unique.has(person)) throw Error('同一人员有多个周期归属')
      unique.add(person)
      return {
        id: person,
        plan: key(f.plan),
        phase: smallInt(f.phase, -90, 90),
        stand: key(f.stand),
        offset: smallInt(f.offsetMinutes, -720, 720),
      }
    },
  )
}
export function parseRevisions(source: string): Revision[] {
  if (!source.trim() || !source.trim().includes('\n')) return []
  const seen = new Set<string>()
  return read(
    source,
    [
      'person_id',
      'date',
      'action',
      'start',
      'end',
      'endDay',
      'stand',
      'reason',
    ],
    (f) => {
      const person = key(f.person_id)
      dateNumber(f.date)
      const token = person + '|' + f.date
      if (seen.has(token)) throw Error('同人同运行日期仅能有一条例外')
      seen.add(token)
      if (!f.reason || f.reason.length > 160) throw Error('请填写例外依据')
      let replacement: PatternDay
      if (f.action === 'OFF') {
        if (f.start || f.end || f.stand || (f.endDay && f.endDay !== '0'))
          throw Error('停班例外请清空时段和起点')
        replacement = null
      } else if (f.action === 'SET') {
        replacement = period(f.start, f.end, f.endDay)
        if (!replacement) throw Error('改班例外须提供起止时刻')
        key(f.stand)
      } else throw Error('例外类型须为 OFF 或 SET')
      return {
        person,
        date: f.date,
        replacement,
        stand: f.stand,
        reason: f.reason,
      }
    },
  )
}
function utcOffset(text: string) {
  const m = /^([+-])(\d\d):(\d\d)$/.exec(text)
  if (
    !m ||
    Number(m[2]) > 14 ||
    Number(m[3]) > 59 ||
    (Number(m[2]) === 14 && Number(m[3]) !== 0)
  )
    throw Error('当地偏移需要 ±HH:MM')
  return (Number(m[2]) * 60 + Number(m[3])) * (m[1] === '+' ? 1 : -1)
}
export function expandRoster(
  plans: Map<string, PatternDay[]>,
  people: PersonPlan[],
  exceptions: Revision[],
  epoch: string,
  from: string,
  through: string,
  zone: string,
): WorkDay[] {
  const base = dateNumber(epoch),
    first = dateNumber(from),
    last = dateNumber(through),
    offset = utcOffset(zone)
  if (last < first || last - first >= 62)
    throw Error('单次可编制 1 至 62 个运行日')
  if (people.length * (last - first + 1) > 10000)
    throw Error('单次最多展开一万个人员日，请缩短日期范围')
  const edits = new Map<string, Revision>()
  const peopleIds = new Set(people.map((p) => p.id))
  for (const e of exceptions) {
    if (!peopleIds.has(e.person))
      throw Error('例外人员不在本批名册：' + e.person)
    if (e.date < from || e.date > through)
      throw Error('例外日期超出本批编制范围：' + e.date)
    edits.set(e.person + '|' + e.date, e)
  }
  const rows: WorkDay[] = []
  for (const person of people) {
    const plan = plans.get(person.plan)
    if (!plan) throw Error(person.id + ' 找不到班制 ' + person.plan)
    let previousEnd: number | null = null
    for (let day = first; day <= last; day++) {
      const date = new Date(day * dayMillis).toISOString().slice(0, 10)
      const position =
        (((day - base + person.phase) % plan.length) + plan.length) %
        plan.length
      const edit = edits.get(person.id + '|' + date)
      const duty = edit ? edit.replacement : plan[position]
      const row: WorkDay = {
        person: person.id,
        date,
        plan: person.plan,
        cycleDay: position + 1,
        start: null,
        end: null,
        stand: edit?.stand || person.stand,
        reason: edit?.reason || (duty ? '周期班表' : '周期轮休'),
      }
      if (duty) {
        const shift = edit ? 0 : person.offset
        const start = day * dayMillis + (duty.start + shift - offset) * 60000
        const end = day * dayMillis + (duty.end + shift - offset) * 60000
        if (previousEnd !== null && start < previousEnd)
          throw Error(person.id + ' 在 ' + date + ' 与上一班段重叠')
        previousEnd = end
        row.start = new Date(start).toISOString().replace('.000', '')
        row.end = new Date(end).toISOString().replace('.000', '')
      }
      rows.push(row)
    }
  }
  return rows.sort(
    (a, b) => a.date.localeCompare(b.date) || a.person.localeCompare(b.person),
  )
}
export function rosterCsv(rows: WorkDay[]) {
  return encodeTable([
    ['person_id', 'start_at', 'end_at', 'start_stand'],
    ...rows
      .filter((r) => r.start && r.end)
      .map((r) => [r.person, r.start!, r.end!, r.stand]),
  ])
}
