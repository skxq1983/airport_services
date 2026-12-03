'use strict';

const requirements = [
  ['FR-01', '航段识别、作业生成与含糊通知认领'],
  ['FR-02', '岗位名额、作业时限及前序条件'],
  ['FR-03', '人员在岗与岗位资格'],
  ['FR-04', '相邻作业、双向转场与插单保护'],
  ['FR-05', '候选解释、人工确认与换派'],
  ['FR-06', '分岗位缺额与到期回查'],
  ['FR-07', '知悉、到场、实际进度及更正'],
  ['FR-08', '航班改时及受影响分工'],
  ['FR-09', '待办换位及在办迁位分段'],
  ['FR-10', '缺勤、离岗与返岗复核'],
  ['FR-11', '撤销、收尾和实际释放'],
  ['FR-12', '跨班交接、收尾移交和改投'],
  ['FR-13', '按班核账、参与人次及迟报复核']
];
function trace(results) {
  const evidenceByRequirement = new Map(requirements.map(([id]) => [id, []]));
  const ids = new Set();
  for (const test of results) {
    if (!test.id || ids.has(test.id)) throw new Error('模拟场景编号缺失或重复：' + test.id);
    ids.add(test.id);
    const matches = String(test.requirements || '').match(/FR-\d{2}/g) || [];
    if (!matches.length) throw new Error('场景未关联功能编号：' + test.id);
    for (const id of new Set(matches)) {
      if (!evidenceByRequirement.has(id)) throw new Error('未知功能编号：' + id);
      evidenceByRequirement.get(id).push(test);
    }
  }
  return requirements.map(([id, title]) => {
    const linked = evidenceByRequirement.get(id);
    const result = !linked.length
      ? 'NO_CASE'
      : linked.every((test) => test.result === 'PASS')
        ? 'PASS'
        : 'FAIL';
    return { id, title, result, cases: linked.map((test) => test.id) };
  });
}

module.exports = { requirements, trace };
