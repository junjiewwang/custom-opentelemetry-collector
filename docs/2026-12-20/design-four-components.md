# 四组件拆分：collector / writer / query-api / console

> 后续演进：query-api 已瘦身为通用查询层，业务查询逻辑迁至新增的 controller
> 组件，见 `docs/2026-12-21/design-controller-query-layer.md`；本文件记录的是
> 首次拆分时的设计与验证历史。

### 背景

改造前仓库只有一个部署组件：`cmd/customcol` 一个二进制，
`config/build/config.yaml` 在**同一进程**里装配 8 个扩展，
接收、写入、查询 API 与 React WebUI 全挤在一起，一个 Deployment +
一个 `collector.local` Ingress。扩展之间通过 `component.Host.GetExtensions()`
与硬类型断言耦合：`observabilitystorageexporter/exporter.go` 直接调
`*observabilitystorageext.ObservabilityStorage.WriteTraces/WriteMetrics/WriteLogs`，
`adminext/extension.go:566-604` 又从同一扩展取
`TraceReader/MetricReader/LogReader/StorageAdmin`。

### 需求 / 目标

基于 `main` 拆成 4 个独立可部署组件：

| 组件 | 职责 |
| --- | --- |
| `collector` | OTLP/Jaeger 接收、token 校验、metricgen，导出到 Kafka |
| `writer` | 从 Kafka 消费，写入 ES（traces/logs）与 VictoriaMetrics（metrics） |
| `query-api` | 只读读者 + 全部管理/兼容 API + MCP，不提供 WebUI |
| `console` | 内嵌 WebUI 静态资源 + 反向代理到 query-api |

collector 与 writer 通过官方 contrib `kafkaexporter` / `kafkareceiver`
（`v0.120.0`，`encoding: otlp_proto`）交互；同时必须保留 all-in-one 形态。
硬约束：Tempo / Prometheus / Loki 兼容端点与响应语义不变；
`collector.local` 原入口不动；真实 minikube Ingress + 真实浏览器验证，
不用 port-forward；文档/代码不写凭据值、不出现禁用前端关键字。

### 方案设计

```mermaid
graph LR
    Browser["浏览器"] -->|"split.local/ui/"| Console["console :8080"]
    Browser -->|"split.local/api/v2/*"| Console
    Console -->|"反向代理（保留鉴权/Upgrade）"| QueryAPI["query-api :8088"]
    Client["OTLP/Jaeger 客户端"] -->|"split.local/v1/*"| Collector["collector :4318/:4317"]
    Collector -->|"otel-traces / otel-metrics / otel-logs"| Kafka[("Kafka :9092")]
    Kafka -->|"otel-writer 消费组"| Writer["writer"]
    Writer -->|"写入"| ES[("Elasticsearch")]
    Writer -->|"写入"| VM[("VictoriaMetrics")]
    QueryAPI -->|"只读"| ES
    QueryAPI -->|"只读"| VM
    AllInOne["customcol（all-in-one）"] -.->|"collector.local 原链路不变"| ES
    AllInOne -.-> VM
```

关键点：writer 与 query-api **各自**持一份 `observability_storage`
扩展连同一外部存储，因此无需重写 2600 行 Tempo/PromQL/LogQL handler，
也没有新增读写进程间的查询协议；两个进程间唯一的传输边界是 Kafka。
`adminext` 增加 `webui.enabled`（默认 `true`），collector / query-api 置
`false`；`adminext.NewWebUIHandler()` 导出给 `cmd/console` 复用同一个
`//go:embed webui-react/dist/*`，不复制前端产物。
四个角色各有自己的 `cmd/<role>/main.go`，共享
`internal/components.New()` 的唯一 factory 注册点；
`service.yaml build.commands.build` 一次构建 5 个二进制进同一镜像，
`deploy/components/` 用 `command`/`args` 选择角色与 ConfigMap。

### 实施进展

- [x] 从 `main` 新建 `feat/four-components` 分支；`go build ./...`、
      `go test ./...`（42 个包 ok、0 FAIL）与 `collector.local` 基线记录。
- [x] 引入官方 `kafkaexporter`/`kafkareceiver` v0.120.0，注册到共享 factory；
      all-in-one 的 `cmd/customcol` 改用 `internal/components.Run`。
- [x] 4 个独立二进制 + WebUI 开关 + console 反向代理（含 Go 单测）。
- [x] `config/template/components/` 三份角色模板（仅占位符、无凭据），
      渲染到 `config/build/components/`；三份配置通过 `otelcol validate`。
- [x] `deploy/components/` 部署清单、Kafka（KRaft）、topic Job、
      ConfigMap 渲染脚本与 `split.local` Ingress；4 组件 + Kafka 全部 Ready。
- [x] 真实 OTLP → Kafka → writer → 存储 → query-api → console 链路，
      Tempo/PromQL/LogQL/v2 API 均查到唯一 marker。
- [x] 干净全量 Playwright（split.local 与 collector.local）、
      负向验证、最终验收记录。
- [x] 关闭 Kafka 自动建 topic、apply 顺序改为「Job 完成再起组件」，
      三 topic 均为 3 分区；新增可复现 `deploy/components/verify.sh`
      并验证 writer 扩到 2 副本时分区在两个 pod 间分配。

### 验收记录

| 项 | 结果 |
| --- | --- |
| Go 静态检查 | `go test ./...` 42 包 ok / 0 FAIL；`go build ./...`；`npx tsc --noEmit`；`git diff --check`；关键字扫描 0 命中 |
| 镜像 | 一次 `make MINIKUBE=1 docker-build`；镜像内 5 个二进制（`collector`/`writer`/`query-api`/`console`/`custom-otlp-collector`） |
| 配置 | 3 份角色 `validate` 通过；渲染无 `[[`/`<no value>` 残留；all-in-one `config/build/config.yaml` 未改 |
| Pod/Ingress | kafka、otel-collector、otel-writer、query-api、console 均 1/1 Running；`split.local`、`collector.local` 均指向 192.168.58.2 |
| Kafka 边界 | 三 topic 各 3 分区（`KAFKA_AUTO_CREATE_TOPICS_ENABLE=false` + topic Job 先完成）；`otel-writer` 消费组三分区 LAG=0；writer 日志无 Kafka 解码错误 |
| 可复现验收 | `deploy/components/verify.sh` **15/15**：pod/Ingress、分区数、消费组覆盖、16 个资源与 `/ui/` 字节、API 口径、真实 OTLP→Tempo marker、WebSocket 101；在 writer=1、writer=2、恢复 1 三种状态各跑一次均 15/15 |
| writer 横向扩展 | `kubectl scale deploy/otel-writer --replicas=2` 后消费组 9 条分区分配横跨 2 个 pod IP、LAG=0，真实 marker 仍经完整链路可查 |
| API 口径 | `/health`、Tempo echo、PromQL `up`、Loki labels、`auth/me`、`/ui/`、`/mcp` 状态码一致；无 key 时两拓扑均 401；`/ui/` 与 16 个 `dist/assets` 在两拓扑与本地 dist sha256 全等 |
| 真实链路 | 带有效 token 的 OTLP JSON 三信号经 `split.local/v1/*` 返回 200；`split.local` 上 Tempo tags/TraceQL、PromQL instant/range、LogQL range、`/api/v2/observability/traces` 全部查到 `split-verify-…` marker |
| 真实浏览器 | `VERIFY_BASE_URL=http://split.local npm run test:e2e` **307 passed（0 failed，18.4m）**；`VERIFY_BASE_URL=http://collector.local npm run test:e2e` 同为 **307 passed（18.4m）**，all-in-one 零回归；Chrome 打开 `/ui/metrics` 得 3 张真实数据面板、pageerror 0，截图 `grafana-shots/b162-split-metrics.png` 与 `b162-allinone-metrics.png`；`/ui/` 与 16 个资源在两拓扑字节全等 |
| WebSocket / 鉴权 | 经 console 向 `/api/v2/arthas/ws?token=…` 发起 Upgrade 得到 **101 Switching Protocols**（WS token 由 console 反代的 `/api/v2/auth/ws-token` 获取）；无 API key 时 `/api/v2/auth/me` 两拓扑均 401 |
| 负向验证 | `/tmp/b162-negative.sh` **14/14**：停 writer → LAG=4、marker 不可查、恢复后可查且 LAG=0；停 query-api → console `/ui/` 200 / API 502；停 console → `split.local` 504 而 `collector.local` 200、恢复后 200；停 Kafka → collector `Exporting failed … kafka` 重试日志、marker 不可查、OTLP 入口如实仍返回 200（开启 sending_queue，缓冲而非拒绝） |

#### 工具自查（如实记录）

- 首个负向脚本 11/14：三处红都属于夹具口径而非产品问题——
  nginx 无 endpoint 时返回 **504**（写成 503）、console 恢复后
  Ingress 端点生效需要轮询（立即断言 200 过早）、Kafka 重试日志
  落在 `sleep 8` 之后（改成最多 40s 轮询）。按真实状态修正后 14/14，
  断言强度没有放宽。
- 首次带 marker 的 OTLP JSON 被 `tokenauth` 如实丢弃
  （`Dropped traces/metrics/logs due to invalid token`）；改用
  controlplane 的自监控 token 后三信号通过，并在 Tempo/PromQL/LogQL
  查到同一 marker。没有绕过 tokenauth 造数据。
- Kafka 首次因 `KAFKA_CONTROLLER_QUORUM_VOTERS=1@kafka:9093`
  形成 Service endpoint 与就绪探针的循环依赖而 CrashLoop；
  改成本节点 `1@localhost:9093`、探针用绝对路径后 1/1 Ready。
  ConfigMap 名称与 topic Job 的 PATH 也按真实报错修正。
- 首版 topic 只有 1 分区：exporter 在 topic Job 之前自动建了 topic，
  `--create --if-not-exists --partitions 3` 对已有 topic 不生效。
  改为关闭 `KAFKA_AUTO_CREATE_TOPICS_ENABLE`、apply 顺序加
  `kubectl wait --for=condition=complete job/kafka-topics`，重建后
  三 topic 各 3 分区，writer=2 时分区确实分到两个 pod。

### 遗留问题

- Kafka 是单副本 KRaft + `emptyDir`，仅用于组件化验证，不是生产高可用方案。
  首版因 exporter 抢先自动建 topic 得到 1 分区；现已关闭自动建 topic、
  让 `apply.sh` 等 topic Job 完成后再起组件，真实 `--describe` 为 3 分区，
  并在工具自查里如实记录这次修正。
- 验证期间 all-in-one 与 query-api **同时**运行 lifecycle scheduler /
  rollup（都指向同一外部存储）；正式上线只应保留一个属主，需要按部署形态
  选择，当前两者靠 Redis 分布式协调，未观察到冲突但明确不作为生产拓扑推荐。
- console 停掉时 nginx 返回 504（不是 503），恢复后 Ingress 端点生效有秒级延迟；
  负向脚本按真实状态轮询，不把时序波动写成产品缺陷。
- writer 日志出现 1 条既有 ES `mapper_parsing_exception`
  （`attributes.admin` boolean 字段），属于数据形状与索引映射的历史问题，
  不是 Kafka 解码错误；本批未改动存储写入逻辑。
- `scripts/verify/compose.yaml` 在本 checkout 不存在，因此用
  Ingress-backed `VERIFY_BASE_URL` 跑真实浏览器，未走容器重建路径。
