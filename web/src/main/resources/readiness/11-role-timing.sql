-- 任务规则
-- 同模板岗位时间窗不一致
-- 检查同版本模板的岗位行是否对作业起止、要求到位时间和前序给出了不同定义。
-- 逐岗位核实。时间或前序不同的作业应明确区分模板。
SELECT direction AS 方向, template_id AS 模板, version_no AS 版本,
       COUNT(DISTINCT role_id) AS 岗位数, MIN(start_offset) AS 最早开始偏移,
       MAX(start_offset) AS 最晚开始偏移, MIN(duration_min) AS 最短作业分钟,
       MAX(duration_min) AS 最长作业分钟,
       COUNT(DISTINCT COALESCE(predecessor,'〈无〉')) AS 前序种数
FROM task_rule
WHERE airport=:airport AND valid_from<:end AND valid_until>:start
GROUP BY direction,template_id,version_no
HAVING MIN(start_offset)<>MAX(start_offset) OR MIN(duration_min)<>MAX(duration_min)
    OR MIN(arrive_offset)<>MAX(arrive_offset) OR COUNT(DISTINCT COALESCE(predecessor,'〈无〉'))>1
    OR MIN(valid_from)<>MAX(valid_from) OR MIN(valid_until)<>MAX(valid_until)
    OR MIN(published_at)<>MAX(published_at)
ORDER BY direction,template_id,version_no
