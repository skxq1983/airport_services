// Run after npm ci under web/frontend. Load the maintained TS functions without a browser.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.join(__dirname,'../web/frontend')
const ts = require(path.join(root,'node_modules/typescript'))
const modules = new Map()
function load(name) {
  if(modules.has(name))return modules.get(name)
  const source=fs.readFileSync(path.join(root,'src',name+'.ts'),'utf8')
  const script=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  const module={exports:{}}
  vm.runInNewContext('(function(exports,module,require){'+script+'\n})',{Date,Error,Map,Set,JSON,URL,Blob,Math,Number,Object,Array})
    (module.exports,module,id=>load(id.replace('./','')))
  modules.set(name,module.exports)
  return module.exports
}
const file=load('airportFiles')
const road=load('roadNetwork')
const rotation=load('rotation')
const test=[]
function check(label,fn){fn();test.push(label)}
check('BOM、带引号的逗号、物理行号和重复表头映射',()=>{
  const result=file.readTable('\uFEFF工号,姓名\r\nP01,"模拟,甲"\r\n',',')
  assert.equal(result[1].line,2)
  assert.equal(result[1].values[1],'模拟,甲')
  assert.throws(()=>file.readTable('id,name\n1,"2"x\n',','))
  assert.equal(file.matchColumns([{name:'id',title:'工号'}],['工号','id'])[0].source,null)
})
check('列转换验证闰日并保留业务键重复的原行号',()=>{
  const columns=[{name:'id',title:'工号',optional:false,key:true},{name:'start',title:'开始',optional:false,key:false}]
  const input=file.readTable('工号;开始\nP1;2024-02-29 07:30\nP1;2026-02-29 07:30',';')
  const b=file.matchColumns(columns,input[0].values)
  b[1].convert='localTime'
  const out=file.convertTable(input,columns,b,'+08:00')
  assert.equal(out.rows[0][1],'2024-02-29T07:30:00+08:00')
  assert.equal(out.errors.length,2);assert.equal(out.csv,'')
})
check('单向路网、并列路径、封闭边、缺少反向时长',()=>{
  const stands=road.parseStands('stand,node,sameStandMinutes\nA,S,0\nB,T,')
  const roads=road.parseRoads('from,to,mode,minutes,closed\nS,X,V,2,0\nX,T,V,2,0\nS,T,V,5,0\nT,S,V,1,1')
  const matrix=road.routeMatrix(stands,roads,'V')
  const a=matrix.find(r=>r.origin==='A'&&r.destination==='B')
  assert.equal(a.paths[0].minutes,4);assert.equal(a.paths[1].minutes,5)
  assert.equal(matrix.find(r=>r.origin==='B'&&r.destination==='A').paths.length,0)
  assert.equal(matrix.find(r=>r.origin==='B'&&r.destination==='B').paths.length,0)
})
check('跨夜班、轮休、改班例外和负周期偏移',()=>{
  const plans=rotation.parsePatterns('plan,day,start,end,endDay\nALT,1,20:00,04:00,1\nALT,2,,,0')
  const people=rotation.parsePeople('person_id,plan,phase,stand,offsetMinutes\nP1,ALT,-1,A,0')
  const edits=rotation.parseRevisions('person_id,date,action,start,end,endDay,stand,reason\nP1,2026-12-04,SET,12:00,16:00,0,B,临时换班')
  const days=rotation.expandRoster(plans,people,edits,'2026-12-03','2026-12-02','2026-12-04','+08:00')
  assert.equal(days[0].start,'2026-12-02T12:00:00Z');assert.equal(days[0].end,'2026-12-02T20:00:00Z')
  assert.equal(days[1].start,null);assert.equal(days[2].stand,'B')
  assert.throws(()=>rotation.parsePatterns('plan,day,start,end,endDay\nA,2,10:00,11:00,0'))
})
console.log(JSON.stringify({checks:test},null,2))
