-- 名额与交班
-- 班末清点记录索引
-- 按登记时刻查看已保存的清点编号和办理人。
-- 到班次清点输入班次和记录编号，核对当时的人员明细。
SELECT shift_id AS 班次,snapshot_id AS 清点编号,operator_id AS 登记人,recorded_at AS 登记时刻
FROM ledger_snapshot
WHERE airport=:airport AND recorded_at>=:start AND recorded_at<:end
ORDER BY recorded_at DESC,snapshot_id
