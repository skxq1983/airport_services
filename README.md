# 机场地勤保障任务分配引擎 2.1.0

本版服务接收模拟机场 SIM 的航班动态，按岗位规则生成保障任务和候选人员。当班调度员在 Web 工作台确认后，分工立即生效。主验收运行日为 **2026-12-03**，扩展演示使用 **2026-12-04**，所有模拟时刻为 UTC。界面按页面标注的时区显示。

**本次移交请先阅读 [2.1 移交与验收说明](docs/2.1_移交与验收说明.md)。** 其中列出十类机场资料的登记和更正流程、首期十三项复验顺序、原有数据库升级步骤、发布异常恢复方法和已验证范围。机场须准备的数据、接口和规则单列在[机场待供事项](docs/机场待供事项.md)。

从源码目录或压缩包复算生产代码量使用 `python verify/source_lines.py` 或 `python verify/source_lines.py 交付包.zip`。统计包括三服务 Java、手写网页源文件、运行中的查询和数据库结构。测试、样例、部署脚本、第三方依赖、打包后的静态资源和可执行程序均单列在统计范围外。

## 在一台新主机上运行

准备带 Compose 的 Docker、Python 3.9 或更高版本。首次从源码构建需访问镜像仓库、Maven Central 和 npm。命令在本目录执行。已有值班数据的数据库应单独保留，验收使用全新的演示实例。

```sh
python ops/configure.py --demo
docker compose up -d --build
docker compose ps
```

首次启动在新卷内建立数据库，分别创建接入、引擎和 Web 账号，再装入 SIM 模拟班次。普通启动默认保留数据库与消息卷，执行 `docker compose down` 后可以重新启动。复用原来的 .env；生成工具拒绝覆盖现有凭据。业务库已初始化后，修改 DEMO_DATA 不会追加载入规则。需要空白部署时第一次运行 `python ops/configure.py`。

完整移交包附有三个可运行 JAR。使用同一目录下的预编译制品可省去前端和 Java 编译步骤：

```sh
docker compose -f compose.yaml -f compose.prebuilt.yaml up -d --build
```

Web 入口为 `http://127.0.0.1:8080/`，接入入口为 `http://127.0.0.1:8081/api/v1/acdm`。首次打开工作台请用 dispatcher 登录，口令见本机 .env 中的 WEB_PASSWORD。接班席位 relief 和只读席位 viewer 使用各自生成的口令。数据库、消息队列和引擎命令端口默认在容器网络中使用。需要跨机使用时请按机场提供的域名、TLS、服务身份及网段配置入口。

## 演示一次航班到派工

1. 从 ingest/examples 选择 flight.xml。向接入入口 POST 文件内容，Content-Type 为 application/xml，Authorization 为 Bearer 加本机 INTAKE_TOKEN。也可以直接执行下节的复验程序，由程序发送模拟报文。
2. 在“航班动态”查看航段、机位和修订号。接入提交成功后，引擎从 RabbitMQ 消费事件，按装载岗位的模拟规则生成 30 分钟任务。接入和消费进度可从页面与验证程序分别核对。
3. 打开任务，选择岗位名额，核对候选人的在岗、资格、空闲时长和双向转场说明。点击确认分工，再刷新页面核对人员及确认历史。
4. 换派需要选择新人员并填写原因。人员缺勤、航班改时或机位变更应查看受影响名额与缺口。把缺口移交下班时，接收人确认后才转移责任。

## 重做验收

在有模拟规则、**尚无任务**的独立实例上，按以下次序运行。第一步会建立四个测试航段，后续步骤复用相同事件和决定编号。每次重新验收使用独立的 Compose 项目名及两个未占用的宿主端口；另备一份 .env 并调整 WEB_PORT、INTAKE_PORT，同时把验证程序地址指向新端口。保留上一次环境可供对照。

```sh
python verify/acceptance.py --env-file .env
python verify/storage_proof.py
node verify/browser.cjs --env-file .env
```

浏览器复验需要 Node.js 22.13+ 和 Edge 或 Chrome，参数见 verify/browser.md。额外的过站共用、岗位前序、跨日和班末冻结用例见 engine/README.md 与 verify/extra.py。接入异常重放见 ingest/examples/replay.py。详细结果、未纳入的现场子项及机场待供资料见 docs 目录。

## 修改与重新构建

| 源码目录 | 制品 | 变更入口 |
| --- | --- | --- |
| ingest | ingest.jar | 模拟 XML、事实修订、重复和冲突处理、事务发件箱 |
| engine | engine.jar | 规则、班次与资格、相邻占用、候选和确认事务 |
| web | web.jar | Java 端查询和命令转交，frontend 内 Vue 页面 |

使用 Java 21、Maven 3.9、Node.js 22 与 npm。在 web/frontend 内执行 `npm ci`、`npm run build`。再分别进入 ingest、engine、web 目录执行 `mvn clean verify`，可执行 JAR 在各自 target 下。将三件分别命名为 ingest.jar、engine.jar、web.jar 放入 dist，即可使用预编译启动方式。模拟规则由 engine/db/demo.sql 导入；实际机场另行准备规则与授权资料。

无 Docker 时，可用独立 MySQL 8.4 和 RabbitMQ 4 实例。新库名使用 airport，字符集 utf8mb4。先用建库账号导入 ingest/db/ingest.sql、engine/db/engine.sql，依次创建 ingest_svc、engine_svc、web_svc（密码对应 .env），执行 ops/grants.sql，演示时再导入 engine/db/demo.sql。为 MQ 应用账号配置目标虚拟主机权限，确认应用主机可访问 MQ。原生启动前在 .env 设置 RABBIT_HOST（同机示例为 127.0.0.1）。三个服务使用独立进程；在三个终端分别运行以下命令。可用环境变量 JDBC_URL、RABBIT_HOST、RABBIT_PORT、ENGINE_URL 指定异机地址，`--port`、`--bind` 指定本服务监听地址。

```sh
python ops/run_service.py ingest
python ops/run_service.py engine
python ops/run_service.py web
```

## 接收与维护

交接从 [00 软件交付移交单](docs/00_软件交付移交单.docx) 开始。docs/ 直属目录内有 00 至 07 共八份 Word。01、02 是需求规格与架构设计，03、04 分别供调度席和维护人员使用，05 保存模拟联调与首期功能复验结果。现场签认使用 [06 软件开发与实施合同范本](docs/06_软件开发与实施合同范本.docx) 附件二《现场复验与差异关闭单》。07 供机场登记数据、接口和规则。另附 [机场待供事项](docs/机场待供事项.md) 和 [设计实现对照](docs/设计实现对照.md)。

在整包根目录运行 `python ops/check_package.py` 校验移交文件。有改动时先备份业务数据库和 .env，记录当前制品版本，再升级规则及程序。异常时先对照接入回执的 eventId、outbox、engine_inbox、任务及分工历史。发件箱未发送先排查 MQ 连接，已消费无任务检查规则及待核记录。涉及库结构转换须用备份演练升级和恢复，避免把旧程序直接连到未经验证的新库。
