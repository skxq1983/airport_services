-- 名额与交班
-- 按班次和岗位核账
-- 逐名额重算应派、有效已派、空缺和待复核人数。
-- 用同一日期口径比较班末清点；跨日作业可能与相邻日期查询相交。
SELECT t.shift_id AS 班次,s.role_id AS 岗位,COUNT(*) AS 应派,
       SUM(a.slot_id IS NOT NULL AND a.review_reason IS NULL) AS 有效已派,
       SUM(a.slot_id IS NULL) AS 空缺,SUM(a.review_reason IS NOT NULL) AS 待复核,
       SUM(a.slot_id IS NULL OR a.review_reason IS NOT NULL) AS 待落实
FROM task t JOIN slot s ON s.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=s.slot_id
WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
GROUP BY t.shift_id,s.role_id ORDER BY t.shift_id,s.role_id
