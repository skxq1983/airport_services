import { readTable, encodeTable } from './airportFiles'

export type Road = {
  from: string
  to: string
  mode: string
  minutes: number
  closed: boolean
}
export type Stand = { code: string; node: string; same: number | null }
export type Path = { nodes: string[]; minutes: number }
export type RoutePair = {
  origin: string
  destination: string
  paths: Path[]
  reason: string
}
type Arc = { to: string; minutes: number }
type Graph = Map<string, Arc[]>

function fieldRows(source: string, columns: string[]) {
  const data = readTable(source, ',')
  const header = data[0].values.map((s) => s.trim())
  if (
    header.length !== columns.length ||
    !columns.every((col) => header.includes(col))
  )
    throw Error('需要以下列：' + columns.join(','))
  return data.slice(1).map((row) => {
    const fields = Object.fromEntries(
      columns.map((col) => [col, row.values[header.indexOf(col)].trim()]),
    )
    return { fields, line: row.line }
  })
}
function code(value: string, line: number, title: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,31}$/.test(value))
    throw Error('第 ' + line + ' 行' + title + '编码无效')
  return value
}
function minutes(value: string, line: number, min: number) {
  if (!/^\d{1,4}$/.test(value) || Number(value) < min || Number(value) > 1440)
    throw Error('第 ' + line + ' 行分钟数超出范围')
  return Number(value)
}
export function parseStands(text: string): Stand[] {
  const ids = new Set<string>()
  const rows = fieldRows(text, ['stand', 'node', 'sameStandMinutes'])
  if (rows.length > 40) throw Error('单次最多核算 40 个机位')
  return rows.map(({ fields: f, line }) => {
    const id = code(f.stand, line, '机位')
    if (ids.has(id)) throw Error('第 ' + line + ' 行机位重复')
    ids.add(id)
    return {
      code: id,
      node: code(f.node, line, '路网点位'),
      same:
        f.sameStandMinutes === '' ? null : minutes(f.sameStandMinutes, line, 0),
    }
  })
}
export function parseRoads(text: string): Road[] {
  const seen = new Set<string>()
  return fieldRows(text, ['from', 'to', 'mode', 'minutes', 'closed']).map(
    ({ fields: f, line }) => {
      const from = code(f.from, line, '起点'),
        to = code(f.to, line, '终点')
      if (from === to) throw Error('第 ' + line + ' 行道路起终点相同')
      if (!f.mode || f.mode.length > 32)
        throw Error('第 ' + line + ' 行方式无效')
      const key = JSON.stringify([from, to, f.mode])
      if (seen.has(key)) throw Error('第 ' + line + ' 行同方向同方式重复')
      seen.add(key)
      if (!['false', 'true', '0', '1'].includes(f.closed))
        throw Error('第 ' + line + ' 行请显式注明通行或封闭')
      return {
        from,
        to,
        mode: f.mode,
        minutes: minutes(f.minutes, line, 1),
        closed: ['true', '1'].includes(f.closed),
      }
    },
  )
}

function edge(a: string, b: string) {
  return JSON.stringify([a, b])
}
function rank(a: Path, b: Path) {
  if (a.minutes !== b.minutes) return a.minutes - b.minutes
  const left = JSON.stringify(a.nodes),
    right = JSON.stringify(b.nodes)
  return left < right ? -1 : left > right ? 1 : 0
}
function graphFor(roads: Road[], mode: string): Graph {
  const graph: Graph = new Map()
  for (const road of roads) {
    if (road.mode !== mode || road.closed) continue
    if (!graph.has(road.from)) graph.set(road.from, [])
    graph.get(road.from)!.push({ to: road.to, minutes: road.minutes })
    if (!graph.has(road.to)) graph.set(road.to, [])
  }
  if (graph.size > 120) throw Error('单次最多 120 个通行点位')
  return graph
}
function fastest(
  graph: Graph,
  origin: string,
  to: string,
  without: Set<string>,
  nodes: Set<string>,
  spend: () => void,
): Path | null {
  const pending: Path[] = [{ nodes: [origin], minutes: 0 }]
  const final = new Set<string>()
  while (pending.length) {
    pending.sort(rank)
    const best = pending.shift()!
    const at = best.nodes[best.nodes.length - 1]
    if (final.has(at)) continue
    final.add(at)
    spend()
    if (at === to) return best
    for (const arc of graph.get(at) || []) {
      if (
        final.has(arc.to) ||
        nodes.has(arc.to) ||
        without.has(edge(at, arc.to))
      )
        continue
      pending.push({
        nodes: [...best.nodes, arc.to],
        minutes: best.minutes + arc.minutes,
      })
    }
  }
  return null
}
function alternative(
  graph: Graph,
  best: Path,
  to: string,
  spend: () => void,
): Path | null {
  const options: Path[] = []
  let prefixCost = 0
  for (let i = 0; i < best.nodes.length - 1; i++) {
    const spur = best.nodes[i],
      next = best.nodes[i + 1]
    const prefix = best.nodes.slice(0, i)
    const result = fastest(
      graph,
      spur,
      to,
      new Set([edge(spur, next)]),
      new Set(prefix),
      spend,
    )
    if (result)
      options.push({
        nodes: [...prefix, ...result.nodes],
        minutes: prefixCost + result.minutes,
      })
    prefixCost += graph.get(spur)!.find((a) => a.to === next)!.minutes
  }
  return options.sort(rank)[0] || null
}
export function routeMatrix(
  stands: Stand[],
  roads: Road[],
  mode: string,
): RoutePair[] {
  if (!roads.some((r) => r.mode === mode)) throw Error('路网没有此通行方式')
  const graph = graphFor(roads, mode)
  let budget = 220000
  function spend() {
    if (--budget < 0) throw Error('本次路网核算量过大，请缩小机位范围')
  }
  const pairs: RoutePair[] = []
  for (const a of stands)
    for (const b of stands) {
      const item: RoutePair = {
        origin: a.code,
        destination: b.code,
        paths: [],
        reason: '',
      }
      if (a.code === b.code) {
        if (a.same === null) item.reason = '同机位分钟尚未核实'
        else item.paths.push({ nodes: [a.node], minutes: a.same })
      } else if (a.node === b.node) {
        item.reason = '不同机位映射到同点，实际接续耗时须单独核实'
      } else {
        const best = fastest(graph, a.node, b.node, new Set(), new Set(), spend)
        if (best && best.minutes <= 1440) {
          item.paths.push(best)
          const spare = alternative(graph, best, b.node, spend)
          if (spare) item.paths.push(spare)
        } else item.reason = best ? '最短耗时超过一天' : '没有可通行的有向路径'
      }
      pairs.push(item)
    }
  return pairs
}
export function routeCsv(pairs: RoutePair[]) {
  return encodeTable([
    ['from_stand', 'to_stand', 'minutes_needed'],
    ...pairs
      .filter((pair) => pair.paths.length)
      .map((p) => [p.origin, p.destination, String(p.paths[0].minutes)]),
  ])
}
