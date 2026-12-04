-- 任务规则
-- 内部前序时间冲突
-- 核对同航段共用关联下，已生成的前序能否在后项开工前结束。
-- 核对模板的时间偏移，必要时重新核实航班时刻和前序状态。
SELECT DISTINCT t.task_id AS 后项,t.start_at AS 后项开始,
       prev.task_id AS 前项,prev.end_at AS 前项结束,prev.status AS 前项状态,
       TIMESTAMPDIFF(MINUTE,t.start_at,prev.end_at) AS 前项超时分钟
FROM task t
JOIN task_flight link ON link.task_id=t.task_id AND link.active=TRUE
JOIN task_flight other ON other.flight_id=link.flight_id AND other.active=TRUE
JOIN task prev ON prev.task_id=other.task_id AND prev.template_id=t.predecessor AND prev.airport=t.airport
WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
  AND (prev.end_at>t.start_at OR prev.status<>'ACTIVE')
ORDER BY 后项开始,后项,前项
