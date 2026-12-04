-- 任务规则
-- 规则无法满足最迟完成
-- 用开始偏移加持续分钟复算计划结束，列出本身超过最迟完成限制的规则。
-- 复核时刻基准、偏移方向和持续时间。
SELECT r.direction AS 方向,r.template_id AS 模板,r.version_no AS 版本,r.role_id AS 岗位,
       r.start_offset AS 开始偏移,r.duration_min AS 持续分钟,
       r.start_offset+r.duration_min AS 完成偏移,l.offset_minutes AS 最迟完成偏移,
       r.start_offset+r.duration_min-l.offset_minutes AS 超出分钟
FROM task_rule r
JOIN rule_finish_limit l ON l.airport=r.airport AND l.template_id=r.template_id AND l.version_no=r.version_no
WHERE r.airport=:airport AND r.valid_from<:end AND r.valid_until>:start
  AND r.start_offset+r.duration_min>l.offset_minutes
ORDER BY 超出分钟 DESC,r.direction,r.template_id,r.role_id
