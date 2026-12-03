'use strict';
const { Fault } = require('./storage.cjs');
const { inspectShift } = require('../operations/intake/readiness.cjs');
const { skeleton, compare } = require('../operations/intake/ledger.cjs');

function authorize(actor) {
  if (actor?.role !== 'supervisor')
    throw new Fault(403, 'DENIED', '资料预检与班次核账由负责人办理');
}
function reports(state) {
  return (state.reports || [])
    .map((report) => ({
      id: report.id,
      scopeShiftId: report.scopeShiftId || null,
      asOf: report.asOf,
      rowCount: Array.isArray(report.rows) ? report.rows.length : 0,
      hasParticipantCounts:
        Array.isArray(report.rows) &&
        report.rows.every(
          (row) =>
            Number.isSafeInteger(row.participantCount) &&
            Number.isSafeInteger(row.actualParticipantCount)
        )
    }))
    .sort((a, b) => Date.parse(b.asOf) - Date.parse(a.asOf) || a.id.localeCompare(b.id, 'zh-CN'));
}
function selectReport(state, source) {
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw Error('请选择一份班次结算');
  if (source.frozenId && source.document) throw Error('请选择一个结算来源');
  if (source.frozenId) {
    if (typeof source.frozenId !== 'string') throw Error('结算标识无效');
    const found = (state.reports || []).find((item) => item.id === source.frozenId);
    if (!found) throw Error('当前班次库中未找到指定结算，请刷新列表');
    return found;
  }
  if (!source.document || typeof source.document !== 'object' || Array.isArray(source.document))
    throw Error('请上传单份结算文件');
  return source.document;
}
function runReview(state, request) {
  try {
    if (request.action === 'readiness') {
      if (
        !request.document ||
        typeof request.document !== 'object' ||
        Array.isArray(request.document)
      )
        throw Error('请提供班次资料文件');
      return { action: 'readiness', result: inspectShift(request.document) };
    }
    if (request.action !== 'template' && request.action !== 'compare')
      throw Error('无法识别的核查操作');
    const report = selectReport(state, request.source);
    if (request.action === 'template')
      return { action: 'template', reportId: report.id, csv: skeleton(report) };
    if (typeof request.manual !== 'string' || !request.manual.trim())
      throw Error('请提供已独立填写的人工清点表');
    return { action: 'compare', result: compare(report, request.manual) };
  } catch (error) {
    throw new Fault(422, 'REVIEW_INPUT', error.message);
  }
}
module.exports = { authorize, reports, selectReport, runReview };
