# Web 调度服务

本服务从 MySQL 读取航班动态、保障任务、岗位名额、正式分工和决定历史。人工确认、换派、人员在岗变更、缺额跟进、交接和班末清点由 Web 校验用户身份后交给引擎。调度员确认成功即形成有效分工。

## 启动与开发

整套服务按照项目根目录部署说明启动。Web 监听 8080，浏览器访问根路径。运行包已经包含编译好的页面，值班席无需安装 Node.js 或连接外网。修改页面后按以下顺序构建。

```sh
cd frontend
npm ci
npm run build
cd ..
mvn clean verify
java -jar target/dispatch-web-2.0.0.jar
```

构建需要 Node.js 22.12 或更新版本、JDK 21 和 Maven 3.9。npm 锁文件固定依赖版本、制品地址和完整性摘要。Vite 将 Vue 页面编译到 `src/main/resources/static`。Java 服务使用 MySQL 8.4，只读数据源所需表权限见项目的 `ops/grants.sql`。

## 运行配置

| 名称 | 用途 |
| --- | --- |
| JDBC_URL、DB_USER、DB_PASSWORD | MySQL 连接和 Web 专用只读账号 |
| ENGINE_URL、ENGINE_TOKEN | 引擎内网地址及服务间认证 |
| WEB_USER、WEB_PASSWORD | 主调度员账号及口令，同一账号须在引擎授权 |
| WEB_AIRPORT | 可见机场，模拟环境为 SIM |
| WEB_SHIFT、WEB_ROLE | 限定主调度员和接班账号可见班次、岗位，空值表示本站全部 |
| WEB_RELIEF_USER、WEB_RELIEF_PASSWORD | 接班账号，用户名默认 relief，配置口令后启用 |
| WEB_VIEWER_USER、WEB_VIEWER_PASSWORD | 只读账号，用户名默认 viewer，配置口令后启用 |
| WEB_VIEWER_SHIFT、WEB_VIEWER_ROLE | 只读席位的班次、岗位限制 |
| WEB_SECURE_COOKIE | HTTPS 部署设为 true，强制只经加密连接发送会话标识 |

浏览器成功登录后使用 HttpOnly、SameSite=Strict 会话，20 分钟空闲后重新登录。机器复验可使用 HTTP Basic 调用同源接口。所有写请求均需 `X-Requested-With: dispatch-web`。请将正式环境的入口置于机场 HTTPS 网关之后，口令通过部署环境注入。

## 调度员办理

1. 在「航班动态」核对航班运行日、方向、时刻和机位，比较航班版本和任务计算水位。
2. 进入「任务分工」，按班次、机位、岗位或缺额筛选。时间按 UTC 展示。选择任务后查看到位限制、所需名额和已有分工。
3. 选择名额，核对候选资格说明。按「确认分工」提交，按钮在请求完成前锁定。引擎返回成功后显示正式人员、记录人和确认时刻。改派须说明原因。出现冲突时刷新当前名额再决定。
4. 发生超时可按「核实原操作」，浏览器按原幂等键查询办理结果。刷新页面后仍可核实本标签页内的原请求。正式记录可在「确认记录」复查。
5. 空缺或原分工待复核时，可登记跟进人和回查时间。跟进人提出交接，接班人用自己的账号登录后接收。人员在岗变更填写起止时间和原因。受班次或岗位限制的账号无权修改全站人员可用时段。
6. 在「班次清点」输入班次，可见按岗位计数。原分工进入复核时保留原有人员和审计记录，已派计数只纳入有效安排。拥有整班授权的调度员可保存班末清点，并用返回编号回查保存时的数据。

## 复验接口

- `GET /api/v1/flights` 支持 operationDate、direction、flightId。航班、任务、历史三类列表均返回 items 和 nextCursor。继续翻页使用同一筛选条件及 cursor，数据发生变化时重新从首页查询。
- 「待核报文」通过 `GET /api/v1/intake-review?flightId=...` 展示已归属本机场的冲突和待补序报文。调度席可核对航段、源版本、接收时间以及需核实的事项。此列表读取脱敏视图 acdm_review；归属不明的输入由接入运维隔离处理。
- `GET /api/v1/tasks` 支持 shiftId、stand、role、flightId、missing=true。通过任务与航段关联表查询共用作业。`GET /api/v1/tasks/{id}` 返回每个可见名额的版本、人员、确认记录和待办。
- `GET /api/v1/tasks/{id}/candidates?slotId=...` 在引擎读取一致性视图，返回当时的资格说明和版本。
- `POST /api/v1/assignments/confirm` 提交 taskId、slotId、personId、expectedTaskVersion、expectedSlotVersion 和 reason。命令头 Idempotency-Key 标识一次用户决定。重复请求使用同一键和内容，换派使用新的决定和原因。服务端从会话取得操作者、机场和授权范围。
- `POST /api/v1/gaps/followup` 登记 slotId、owner、dueAt、reason。`POST /api/v1/handover/offer` 提交 slotId、toOperator、reason，接班人用 `POST /api/v1/handover/accept` 接收。
- `POST /api/v1/availability` 接受 personId、startAt、endAt、available 和 reason。时间输入使用 ISO 8601 UTC。
- `GET /api/v1/history` 可按 taskId、shiftId 查询。实时班次清点为 `GET /api/v1/ledger?shiftId=...`。冻结清点用 `POST /api/v1/ledger/close` 提交 shiftId、reason。回查在原班次查询上增传 snapshotId。
- `GET /health` 提供进程存活状态。运行依赖通过受权航班查询和引擎查询验证。

在已加载模拟人员和规则的隔离环境，可运行 `python verify/fr01-review.py --env-file .env --report verification-output/fr01-review.json`。脚本于 2026-12-04 的模拟班次创建独立航段，实际确认一个名额，再送入冲突源版本和外站冒用航段的报文。报告对比完整决定记录、时间、版本和缺额，检查 Web 待核清单及只读权限，最后撤销本次演练航段。运行时可用 `--web`、`--ingest` 指定两个 HTTP 入口。

## 2.1 工作台补充

人员日历、派工前核查、双人选人依据、接入值守和班次清点的真实浏览器复验入口为 verify/workbench_browser.cjs。操作步骤见[移交与验收说明](../docs/2.1_移交与验收说明.md)。
