-- 机位与转场
-- 临时封闭与时段耗时
-- 核对指定期间每个方向的封闭、临时和常态耗时。
-- 核实通行通知的起止时刻和方向。单向限制仅作用于本方向。
SELECT w.from_stand AS 起点,w.to_stand AS 终点,w.starts_at AS 开始,w.ends_at AS 结束,
       CASE WHEN w.minutes_needed IS NULL THEN '封闭' ELSE '临时耗时' END AS 类型,
       w.minutes_needed AS 临时分钟,t.minutes_needed AS 常态分钟,w.notice AS 依据
FROM transfer_window w JOIN transfer_time t
  ON t.airport=w.airport AND t.from_stand=w.from_stand AND t.to_stand=w.to_stand
WHERE w.airport=:airport AND w.starts_at<:end AND w.ends_at>:start
ORDER BY w.starts_at,w.from_stand,w.to_stand
