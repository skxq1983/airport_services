-- 任务规则
-- 适用模板与名额
-- 显示与所选期间相交的岗位规则、有效期与前序，供值班前复核。
-- 按方向、模板和版本对照机场签认的保障岗位及名额。
SELECT direction AS 方向, template_id AS 模板, version_no AS 版本, role_id AS 岗位,
       capacity AS 名额,start_offset AS 开始偏移,duration_min AS 作业分钟,
       arrive_offset AS 到位偏移,predecessor AS 前序,valid_from AS 生效,valid_until AS 失效
FROM task_rule
WHERE airport=:airport AND valid_from<:end AND valid_until>:start
ORDER BY direction,template_id,version_no DESC,role_id
