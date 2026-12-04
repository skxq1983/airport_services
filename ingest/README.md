# 航班信息接入服务

端口 8081。数据库迁移脚本为 `db/ingest.sql`。服务依赖 Java 21、MySQL 8.4、RabbitMQ 4；环境变量与端口见 `src/main/resources/application.properties`。数据库连接时区应设为 UTC。构建和启动使用 `mvn clean package`、`java -jar target/ingest-2.0.0.jar`。

## 模拟接口

对 `POST /api/v1/acdm` 提交 UTF-8 XML，带 `Content-Type: application/xml` 及 `Authorization: Bearer <INTAKE_TOKEN>`。完整快照和局部改时见 examples 下两份报文。单条报文仅含一个航段，上限 64 KiB。命名空间固定为 `urn:airport:acdm:simulation:1`。机场协议、代码字典、来源优先级和签认样例须由机场另行提供。

| 输入 | 业务含义 |
|---|---|
| messageId、flightId、sourceVersion | 消息的全源唯一标识、单一模拟来源内跨日唯一的航段标识、正整数源版本。相同消息标识须以原字节重传。 |
| mode | 默认 SNAPSHOT，由完整快照建立基线。PATCH 只更新给出的字段，必须依赖紧邻前版。 |
| Airport、FlightNo、Direction、OperationDate | 机场代号、承运航班号、ARR 或 DEP、本站运行日。一个航段登记后机场不可改变。 |
| Stand、ScheduledAt、EstimatedAt | 机场自定义机位代码、计划时刻和可选预计时刻。时刻带 UTC 或时差，归一到 UTC 微秒。PATCH 中省略字段代表保留，空 EstimatedAt 清空预计值。 |
| Status | SCHEDULED、DELAYED 或 CANCELLED。恢复需提交更高源版本。 |

首次生效返回 201 APPLIED。重送复用原处置并标出 duplicate；过期与同值修订返回 200。同键异文或冲突返回 409。缺少前版的增量持久等待并返回 202；补齐后自动续处理。每个生效的业务修订在同一事务写入 flight_current、flight_event 和 outbox。结构或字段错误返回 422，原始内容、摘要及原因记入 acdm_quarantine。未持久化的存储故障返回 503，可按原消息重送。超限报文直接返回 413。

## 发布与排查

消息以固定标识发送到持久 quorum 队列 airport.flight.v1，使用 persistent 消息、mandatory 路由及 publisher confirm。消息代理不可用时，接入仍可提交数据库，待发记录按退避时间重试。多实例按租约领取，发布和数据库状态之间中断可能重复投递。引擎需按 eventId 幂等消费。

通过 `GET /health` 查看数据库可用性与待发数量。以 acdm_receipt.message_id 定位输入，再按 event_id 关联 flight_event、outbox 和消费记录。outbox.state=PUBLISHED 表示已获路由确认，业务完成须与引擎消费记录及调度员确认回执分别核对。现场应设置 HTTPS、消息重放窗口、原文及隔离记录的访问范围和保留期限。

Web 的航班待核清单仅查询 `acdm_review` 视图。其中包含已能归属本站航段的缺版增量、源版本冲突和消息编号冲突，返回稳定的待核标识、航段、源版本、时刻及需核对的原因。机场未明和外站冲突由接入运维按授权核对；正常网页不读取原始报文。缺失前版补齐后，等待项随接入事务退出清单。此前已按早期表结构初始化的 2.0 模拟环境可一次性应用 `db/migrations/001_dispatch_review.sql` 并补授 Web 账号对视图的 SELECT。新库直接使用 `ingest.sql`。

## 2.1 接入端补充

批次 XML 预检、来源回执、带摘要的事件和发布异常恢复接口见[移交与验收说明](../docs/2.1_移交与验收说明.md)。恢复演练使用 verify/delivery_retry.py 的 hold、recover 两步。
