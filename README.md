# 🔭 Custom OpenTelemetry Collector

> **"不只是收集数据，还能远程看病、AI 问诊，甚至帮你反编译 Java 代码。"**

一个在 [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) 之上长出「控制面大脑」的定制化 Collector —— 集 **可观测数据收集** + **可观测数据存储与查询 (Loki/Tempo API)** + **Java Agent 全生命周期管理** + **Arthas 远程诊断** + **AI 驱动运维 (MCP)** 于一体的统一平台。

---

## 🤔 这玩意儿解决了什么问题？

你是否经历过：

- 🔥 线上 Java 应用 CPU 飙了，想 `arthas trace` 一下，但得先 SSH 到机器、找容器、attach... 黄花菜都凉了
- 📊 Traces、Metrics、Logs 分散在不同收集器里，每个都要单独配一遍；存储在不同后端，查一个 Trace 要跳三个系统
- 🤖 想让 AI 帮你排查问题，但 AI 只能"纸上谈兵"，碰不到你的线上环境
- 🎛️ 几百个 Agent 分散在各处，配置更新得一台台去改
- 📦 ES 索引模板被覆盖/删了，半夜被 mapping 错误告警炸醒

**这个项目就是来治这些"病"的。** 一个 Collector 搞定所有事 —— 收数据、存数据、查数据、诊断线上、AI 问诊。

---

## 🏗️ 整体架构

> 看一张图，秒懂全貌。

```mermaid
graph TB
    subgraph Users["👥 使用者"]
        Human["🧑‍💻 运维人员<br/>(浏览器)"]
        AI["🤖 AI Agent<br/>(Claude / GPT)"]
        JavaAgent["☕ Java Agent<br/>(探针)"]
        ArthasAgent["🔧 Arthas<br/>(JVM 诊断进程)"]
        Grafana["📊 Grafana<br/>(Dashboard 用户)"]
    end

    subgraph Collector["🔭 Custom OpenTelemetry Collector"]
        subgraph Gateway["🚪 统一网关层"]
            Receiver["AgentGateway Receiver<br/>:4317 gRPC / :4318 HTTP+WS"]
            OTLP["OTLP Receiver<br/>:4317/:4318"]
        end

        subgraph Pipeline["⚙️ 数据处理管线"]
            TokenAuth["TokenAuth Processor<br/>(Token 验证 + 缓存)"]
            Batch["Batch Processor"]
            MetricGen["MetricGen Connector<br/>(Traces → RED + Service Graph)"]
            StorageExporter["ObsStorage Exporter<br/>(Traces/Metrics/Logs → ES/PG)"]
            Exporters["Exporters<br/>(OTLP / Jaeger / PrometheusRW)"]
        end

        subgraph Extensions["🧠 扩展层 (核心大脑)"]
            ObsStorage["📊 ObsStorage Extension<br/>(Elasticsearch / Postgres 存储)<br/>Loki API + Tempo API + Prometheus API"]
            Storage["📦 Storage Extension<br/>(Redis / Nacos / COS)"]
            ControlPlane["🧠 ControlPlane Extension<br/>(注册 / 任务 / 配置 / Token)"]
            ArthasTunnel["🔧 Arthas Tunnel Extension<br/>(WebSocket 隧道)"]
            Admin["🖥️ Admin Extension<br/>:8088 REST API + WebUI"]
            MCP["🤖 MCP Extension<br/>:8686 AI Tool Server"]
        end
    end

    subgraph External["☁️ 外部服务"]
        Redis[("Redis<br/>(注册表 / 任务队列)")]
        Nacos[("Nacos<br/>(配置中心)")]
        BlobStore[("BlobStore<br/>(COS / Local)")]
        ES[("Elasticsearch<br/>(可观测数据存储)")]
        PG[("PostgreSQL<br/>(可观测数据存储)")]
        Backend["📊 后端<br/>(Jaeger / Prometheus)"]
    end

    %% 用户连接
    Human -->|"REST API / WebUI"| Admin
    AI -->|"MCP Protocol"| MCP
    JavaAgent -->|"Protobuf / OTLP / gRPC"| Receiver
    ArthasAgent -->|"WebSocket"| Receiver
    Grafana -->|"Loki / Tempo / Prometheus API"| Admin

    %% 网关到管线
    Receiver -->|"OTLP 数据"| TokenAuth
    TokenAuth --> Batch
    Batch --> MetricGen
    MetricGen -->|"Metrics"| StorageExporter
    MetricGen -->|"Traces"| StorageExporter
    Batch --> StorageExporter
    StorageExporter --> ES
    StorageExporter --> PG
    Batch --> Exporters
    Exporters --> Backend

    %% 网关到扩展
    Receiver -->|"控制面 API"| ControlPlane
    Receiver -->|"Arthas WS"| ArthasTunnel

    %% 扩展间依赖
    Storage --> Redis
    Storage --> Nacos
    Storage --> BlobStore
    ControlPlane -.->|"依赖"| Storage
    ArthasTunnel -.->|"分布式模式"| Storage
    ObsStorage -.->|"查询/管理"| ES
    ObsStorage -.->|"查询/管理"| PG
    Admin -.->|"Loki/Tempo/PromQL API"| ObsStorage
    Admin -.->|"依赖"| ControlPlane
    Admin -.->|"依赖"| ArthasTunnel
    MCP -.->|"依赖"| ControlPlane
    MCP -.->|"依赖"| ArthasTunnel
    TokenAuth -.->|"验证 Token"| ControlPlane
```

**一句话总结**：Java Agent 通过统一网关连进来，控制面管理它们的生死，数据存入 ES/PostgreSQL 并提供 Loki/Tempo/PromQL 兼容 API 供 Grafana 查询，Arthas Tunnel 让你能远程"把脉"，MCP 让 AI 也能亲自上手"问诊"。

上图是**单进程 all-in-one** 视图：所有扩展装在 `cmd/customcol` 一个二进制里。自 2026-12 起仓库同时支持**组件化拆分**，两种形态共用一套代码、同一外部存储，all-in-one 入口 `collector.local` 保持不变。

### 🧱 组件化部署形态（可选）

```mermaid
graph LR
    Browser["浏览器 / Grafana"] -->|"split.local"| Console["console :8080<br/>静态 WebUI + 反向代理"]
    Console -->|"API / WebSocket"| Controller["controller :8088 / :8686<br/>上层业务查询逻辑"]
    Agent["OTLP / Java Agent"] -->|"split.local/v1/*"| Collector["collector :4318 / :4317<br/>业务写入逻辑"]
    Collector -->|"otel-traces / otel-metrics / otel-logs"| Kafka[("Kafka :9092")]
    Kafka -->|"消费组"| Writer["writer<br/>通用写入层"]
    Writer --> ES[("Elasticsearch")]
    Writer --> VM[("VictoriaMetrics")]
    Controller -->|"中性查询契约 /internal/v1/*"| QueryAPI["query-api :8088 / :8090<br/>通用查询层"]
    QueryAPI -->|"只读"| ES
    QueryAPI -->|"只读"| VM
    AllInOne["customcol（all-in-one）"] -.->|"collector.local 原链路不变"| ES
```

| 角色 | 定位 | 入口 / 端口 |
|------|------|-------------|
| `cmd/customcol` | all-in-one（原有形态） | `collector.local` → `:8088` / `:4318` / `:8686` |
| `cmd/collector` | 业务写入逻辑：接收 OTLP/控制面，导出到 Kafka | `split.local/v1/` → `:4318` |
| `cmd/writer` | 屏蔽底层存储的**通用写入层**：消费 Kafka 写入 ES/VM | Kafka 消费组 |
| `cmd/query-api` | 屏蔽底层存储的**通用查询层**：存储路由 + 只读兼容 API | `:8088`、查询桥 `:8090` |
| `cmd/controller` | 承载上层业务查询逻辑（含 MCP），经查询桥调用 query-api | `:8088` / `:8686` |
| `cmd/console` | 静态 WebUI（复用 `adminext.NewWebUIHandler`）+ 反向代理 | `:8080` → `controller:8088` |

- 六个二进制共享 `internal/components.New()` 这个唯一 factory 注册点，一次镜像构建全部产出；角色由 `deploy/components/*.yaml` 的 `command`/`args` 与 `config/template/components/` 渲染出的 ConfigMap 决定。
- `internal/querybridge` 是 controller ↔ query-api 的中性查询 RPC（`/internal/v1/query`、`/capabilities`、`/routing`）；`/internal/v1/routing` 暴露真实存储后端，让通用查询层能看到查询的存储路由与存储查询 Span。
- 组件间自监控通过 W3C `tracecontext` 串成同一条 trace（含存储路由 Span 与 ES/VM 查询 CLIENT Span）；Tempo/Prometheus/Loki 兼容端点与响应语义在两种形态下保持一致。
- 设计与验收细节见 [四组件拆分设计](docs/2026-12-20/design-four-components.md) 与 [WebUI/API 契约优化记录](docs/2026-12-11/optimize-webui-and-api-contract.md)。

---

## 🧩 Extension 依赖关系 — 谁先启动，谁依赖谁

> Extensions 是整个系统的"大脑"，它们之间有严格的依赖与启动顺序。

```mermaid
graph LR
    Storage["📦 Storage<br/><i>地基层</i><br/>Redis / Nacos / COS"]
    ObsStorage["📊 ObsStorage<br/><i>数据存储层</i><br/>ES / PG 读写 + 索引生命周期"]
    CP["🧠 ControlPlane<br/><i>核心业务层</i><br/>注册 / 任务 / 配置"]
    AT["🔧 ArthasTunnel<br/><i>诊断能力层</i><br/>WebSocket 隧道"]
    Admin["🖥️ Admin<br/><i>人类交互层</i><br/>REST API + Grafana API + WebUI"]
    MCP["🤖 MCP<br/><i>AI 交互层</i><br/>Tool Server"]

    Storage ==>|"硬依赖"| CP
    Storage -.->|"分布式模式"| AT
    ObsStorage ==>|"硬依赖"| Admin
    CP ==>|"硬依赖"| Admin
    CP ==>|"硬依赖"| MCP
    AT ==>|"硬依赖"| Admin
    AT ==>|"硬依赖"| MCP
    CP -.->|"auto_detach"| AT
```

**启动顺序**：`Storage` → `ObsStorage` / `ControlPlane` → `ArthasTunnel` → `Admin` / `MCP`

---

## 🔌 核心组件详解

### 1. 📦 Storage Extension — 存储界的"万能插座"

> **角色**：最底层的基础设施，给所有组件提供外部存储连接。别人都得喊它一声"大哥"。

| 能力 | 说明 |
|------|------|
| **Redis** | 支持 Standalone / Cluster / Sentinel 三种模式，按名称获取（如 `GetRedis("default")`） |
| **Nacos** | 配置中心 + 服务发现客户端 |
| **BlobStore** | 大文件存储（Profiling 数据等），支持 Local / COS / Noop |

---

### 2. 📊 ObservabilityStorage Extension — 可观测数据的"私人仓库"

> **角色**：替代外部 Jaeger/Prometheus/Loki 后端，直接在 Collector 内存储 Traces/Metrics/Logs 到 Elasticsearch 或 PostgreSQL，并通过 Grafana 兼容 API 对外暴露查询能力。

```mermaid
graph TB
    subgraph ObsStorage["📊 ObsStorage Extension"]
        Provider["Provider 层<br/>(ES / PG 适配)"]
        Lifecycle["🔄 生命周期管理<br/>索引 Purge/Archive<br/>分布式调度 + 选主"]
        Retained["📦 Retention 策略<br/>按数据量/时间/索引数"]
        StoredModel["🗂️ StoredModel<br/>(统一存储模型)"]
        Readers["🔍 Reader 层<br/>TraceReader / LogReader<br/>MetricReader"]
    end

    Grafana["📊 Grafana"]
    Admin["🖥️ Admin Extension"]

    Admin -->|"Loki API"| Readers
    Admin -->|"Tempo API"| Readers
    Admin -->|"Prometheus API"| Readers
    Grafana -->|"Loki Data Source"| Admin
    Grafana -->|"Tempo Data Source"| Admin
    Grafana -->|"Prometheus Data Source"| Admin
    Provider --> ES[("Elasticsearch")]
    Provider --> PG[("PostgreSQL")]
    Lifecycle -->|"Index Lifecycle"| ES
```

**核心能力**：

| 能力 | 说明 |
|------|------|
| **多后端** | Elasticsearch + PostgreSQL 双后端适配 |
| **写入路径** | Collector pipeline → ObsStorage Exporter → Provider → ES/PG |
| **读取路径** | Admin → Provider (ES/PG Reader) → Grafana |
| **Loki API** | `/loki/api/v1/query`, `/loki/api/v1/query_range`, `/loki/api/v1/labels`, `/loki/api/v1/series`, `/loki/api/v1/index/volume`, `/loki/api/v1/detected_fields`, `/loki/api/v1/detected_labels`, `/loki/api/v1/index/stats` |
| **Tempo API** | `/api/traces/{traceId}`, `/api/v2/search/traces`, `/api/v2/search/tags`, `/api/v2/search/tag/{tagName}/values` 等完整 TraceQL 查询 |
| **Prometheus API** | `/api/v1/query`, `/api/v1/query_range`, `/api/v1/labels`, `/api/v1/label/{name}/values` |
| **索引生命周期** | 自动 Purge (删除过期索引)、Archive (归档)、基于 Leader Election 的分布式调度 |
| **Retention 策略** | 按最大索引数、最大天数、最大磁盘使用量自动清理 |

---

### 2.1 🔍 LogQL 查询引擎

> 自研 LogQL Parser + Evaluator，完整支持 Loki 日志查询语法。

**已支持的 LogQL 特性：**

| 特性 | 语法 | 说明 |
|------|------|------|
| 流选择器 | `{app="foo", env=~"prod.*"}` | 完整支持 `=` / `!=` / `=~` / `!~` |
| 行过滤器 | `\|= "error"`, `\|~ "timeout"`, `!=` , `!~` | 内容/正则匹配与排除 |
| 管道解析 | `\| json`, `\| logfmt`, `\| unpack` | 结构化日志字段提取 |
| 管道过滤 | `\| json \| level="error"` | 按解析后的字段过滤 |
| 管道格式化 | `\| line_format "{{.level}}: {{.msg}}"` | 自定义输出格式 |
| OR 表达式 | `{app="foo"} \| level="error" OR level="warn"` | 多分支查询 (Sprint 1-2) |
| Metric 查询 | `sum by (level) (count_over_time({}[5m]))` | Histogram 聚合 (Logs Volume) |
| Metric OR | `sum by (level) (count_over_time({app="foo"} \|= "err" OR \|= "warn"[5m]))` | Metric + OR 组合 |

**数据流 (Log Query)**：
```
Grafana → /loki/api/v1/query_range
  → LogQL Parser → LogQLExpression (含 OR 分解)
  → Evaluator → LogQuery (ES 查询结构)
  → ES LogReader → ES Search → 结果
  → Pipeline 处理器 (json/logfmt/line_format)
  → writeLokiStreamsResponse → Grafana
```

**数据流 (Metric Query)**：
```
Grafana → /loki/api/v1/query_range?query=sum by(level)(count_over_time({}[5m]))
  → IsMetricQuery? → ParseMetric → MetricExpr
  → Evaluator → LogMetricQuery
  → ES nested terms aggregation + date_histogram
  → parseMetricAggResult → writeLokiMatrixResponse → Grafana
```

---

### 2.2 🔍 TraceQL 查询引擎

> 完整实现 Tempo TraceQL 查询引擎，支持 Grafana Tempo 数据源。

**已支持的 TraceQL 特性：**

| 特性 | 说明 |
|------|------|
| **Intrinsic 字段** | `name`, `duration`, `kind`, `status`, `traceDuration`, `traceRootService`, `traceRootName` |
| **Attribute 过滤** | `resource.service.name`, `http.method`, `span.http.status_code` 等任意属性 |
| **嵌套 Set 字段** | `resource.service.namespace`, `resource.k8s.pod.name` 等嵌套字段 |
| **Structural 查询** | `{ span.a >> span.b }` 结构算子 (descendant/child/sibling) |
| **OR 表达式** | 括号化 OR: `{ kind=server && (http.method="GET" \|\| http.method="POST") }` |
| **Tag Keys/Values** | `/api/v2/search/tags`, `/api/v2/search/tag/{name}/values` (含 scope 分组) |
| **Duration Unit** | ns/ms/s/m 自动转换 |

---

### 2.3 📊 Prometheus 兼容 API

> 对 Metric 数据提供 PromQL 风格的查询接口。

| 端点 | 功能 |
|------|------|
| `/api/v1/query` | Instant query |
| `/api/v1/query_range` | Range query |
| `/api/v1/labels` | 获取所有 label 名 |
| `/api/v1/label/{name}/values` | 获取 label 值列表 |

> **Grafana 兼容性**：兼容 Grafana Prometheus 数据源的完整使用场景，包括模板变量
> （`label_values(metric, label)` 发送裸指标名）和多选下拉（`service=~"(svc-a|svc-b)"` 括号 regex 形式）。

---

### 3. 🧠 ControlPlane Extension — 整个系统的"大脑"

> **角色**：核心业务中枢。Agent 的生老病死、任务的分发调度、配置的下发管理，全归它管。

| 子组件 | 功能 | 存储后端 |
|--------|------|---------|
| **AgentRegistry** | Agent 注册/心跳/在线状态检测/层级索引 (App→Service→Instance) | memory / redis |
| **TaskManager** | 任务生命周期 (PENDING→RUNNING→SUCCESS/FAILED/TIMEOUT)，含 StaleTaskReaper | memory / redis |
| **ConfigManager** | 配置存储与下发，on_demand 模式按需从 Nacos 加载 | memory / nacos / on_demand |
| **TokenManager** | App 创建、Token 生成与验证 | memory / redis |
| **ChunkManager** | 大文件分片上传后合并 | - |
| **ArtifactManager** | 性能剖析数据等产物的持久化与查询 | BlobStore |
| **Notification** | 任务完成后通知外部分析服务（如 perf-analysis） | - |

---

### 4. 🔧 Arthas Tunnel Extension — Java 诊断的"远程手臂"

> **角色**：实现 Arthas Tunnel Server 协议，让你坐在办公室就能远程"把脉"线上 JVM。

```mermaid
sequenceDiagram
    participant Admin as 🖥️ Admin / 🤖 AI
    participant Tunnel as 🔧 Arthas Tunnel
    participant AgentWS as ☕ Arthas Agent (JVM)

    Note over AgentWS: 1️⃣ Arthas 启动后注册
    AgentWS->>Tunnel: WebSocket: agentRegister(agent_id)
    Tunnel-->>AgentWS: ✅ 注册成功，保持长连接
    Tunnel->>Tunnel: 周期性 Ping/Pong 保活

    Note over Admin: 2️⃣ 用户/AI 请求连接
    Admin->>Tunnel: connectArthas(agent_id)
    Tunnel->>Tunnel: 注册 Pending Connection
    Tunnel->>AgentWS: 控制连接: startTunnel 指令

    Note over AgentWS: 3️⃣ Agent 建立数据隧道
    AgentWS->>Tunnel: WebSocket: openTunnel(新连接)
    Tunnel->>Tunnel: Pending 匹配 ✅

    Note over Admin,AgentWS: 4️⃣ 双向透传开始 🎉
    Admin->>Tunnel: Arthas 命令 (trace/watch/jad...)
    Tunnel->>AgentWS: relay →
    AgentWS->>Tunnel: ← 诊断结果
    Tunnel->>Admin: ← 返回结果
```

> 分布式模式下，Agent 连 Node-A，用户连 Node-B 也无妨 —— Redis 索引 + 内部代理自动搞定。

---

### 5. 🖥️ Admin Extension — 给人类的"仪表盘"

> **角色**：REST API + 嵌入式 WebUI。运维人员通过浏览器就能管理一切。同时承载 Loki/Tempo/Prometheus Grafana 兼容 API 供 Grafana Dashboard 消费。

**核心 API 一览：**

| 资源 | 端点 | 能力 |
|------|------|------|
| **应用** | `/api/v2/apps` | CRUD 应用、生成/重置 Token |
| **实例** | `/api/v2/instances` | 列表（支持排序/过滤）、详情、踢下线、统计 |
| **服务** | `/api/v2/services` | 全局服务视图 |
| **配置** | `/api/v2/apps/{id}/config/services/{name}` | 按服务级别读写配置 |
| **任务** | `/api/v2/tasks` | 创建/查看/取消/批量操作、下载产物 |
| **Arthas** | `/api/v2/arthas/agents` | 已连接 Agent 列表 |
| **Arthas WS** | `/api/v2/arthas/ws` | 浏览器 WebSocket 终端（需 WS Token） |
| **通知** | `/api/v2/notifications` | 分析通知记录、重试 |
| **仪表盘** | `/api/v2/dashboard/overview` | 总览统计 |
| **Loki API** | `/loki/*` | Loki 兼容查询 API（用于 Grafana Loki 数据源） |
| **Tempo API** | `/api/traces/*`, `/api/v2/search/*` | Tempo 兼容查询 API（用于 Grafana Tempo 数据源） |
| **Prometheus API** | `/api/v1/*` | Prometheus 兼容查询 API（用于 Grafana Prometheus 数据源） |

---

### 6. 🤖 MCP Extension — 给 AI 的"操作手柄"

> **角色**：让 AI Agent 拥有"双手"——通过 [MCP 协议](https://modelcontextprotocol.io/) 直接操作 Arthas，不再纸上谈兵。

```mermaid
sequenceDiagram
    participant You as 👤 你
    participant AI as 🤖 AI Agent
    participant MCP as MCP Server
    participant CP as 🧠 ControlPlane
    participant JVM as ☕ Java Agent / Arthas

    You->>AI: "订单服务响应很慢，帮我查一下"

    AI->>MCP: list_agents()
    MCP->>CP: GetOnlineAgents()
    CP-->>MCP: [order-service-pod-1, pod-2, pod-3]
    MCP-->>AI: 找到 3 个实例

    AI->>MCP: arthas_exec("version")  %% 轻量探测，任务自带 auto_attach
    MCP->>CP: SubmitTaskForAgent(arthas_exec_sync)
    CP->>JVM: Agent long-poll 领取任务
    Note over JVM: 若需要则本地 auto attach，结构化命令桥执行
    JVM-->>CP: ReportTaskResult(RUNNING)
    CP-->>MCP: 结构化结果
    MCP-->>AI: Runtime 就绪 ✅

    AI->>MCP: arthas_trace("com.example.OrderService", "createOrder")
    MCP->>CP: SubmitTaskForAgent(arthas_exec_sync)
    CP->>JVM: 下发命令并回传结果
    JVM-->>CP: DB 查询耗时 2.3s 🐌
    CP-->>MCP: 结构化结果
    MCP-->>AI: 方法追踪结果

    Note over MCP,JVM: 命令链路不依赖 ArthasTunnel；Tunnel 仅用于交互式 Web Terminal

    AI->>You: 📋 "发现 createOrder 中 DB 查询耗时 2.3s，<br/>疑似 N+1 问题，建议使用 JOIN 优化"
```

**已支持的 MCP Tools：**

| 工具 | 类型 | 功能 | AI 怎么用 |
|------|------|------|----------|
| `list_agents` | 📋 查询 | 列出所有在线 Agent | "有哪些服务在线？" |
| `agent_info` | 📋 查询 | Agent 详细信息 | "这个实例的 JVM 参数？" |
| `arthas_status` | 📋 查询 | Agent 在线 / Runtime / Tunnel 注册三个正交状态 | "Tunnel 注册了吗？Runtime 在跑吗？" |
| `arthas_attach` | 🔄 生命周期 | 预热 Runtime 或建立交互式 Tunnel 会话（非命令前置条件） | "帮我预热 / 打开 Web Terminal" |
| `arthas_detach` | 🔄 生命周期 | 停止 Arthas | "诊断完了，断开吧" |
| `arthas_exec` | ⚡ 命令 | 通用命令执行 | "执行 dashboard 命令" |
| `arthas_trace` | ⚡ 命令 | 方法调用追踪 | "trace createOrder 方法" |
| `arthas_watch` | ⚡ 命令 | 方法监控 | "watch 入参和返回值" |
| `arthas_jad` | ⚡ 命令 | 反编译 | "看看这个类的源码" |
| `arthas_sc` | ⚡ 命令 | 搜索已加载类 | "这个类加载了吗？" |
| `arthas_thread` | ⚡ 命令 | 线程分析 | "有没有死锁？" |
| `arthas_stack` | ⚡ 命令 | 调用栈 | "谁调用了这个方法？" |
| `arthas_session_open` | ⏳ 异步会话 | 创建异步会话 | "trace 需要等流量命中" |
| `arthas_session_exec` | ⏳ 异步会话 | 在会话中启动命令 | "开始异步 trace" |
| `arthas_session_pull` | ⏳ 异步会话 | 多轮拉取增量结果 | "有新结果吗？" |
| `arthas_session_interrupt` | ⏳ 异步会话 | 中断会话内命令 | "停掉这个 trace" |
| `arthas_session_close` | ⏳ 异步会话 | 关闭会话并释放资源 | "诊断结束，关会话" |

> 全部 17 个工具的命令执行都走 ControlPlane 任务链路，任务自带 `auto_attach`、不要求 Tunnel 注册；
> `arthas_status` 中的 `tunnel_not_registered` 只表示没有交互式 Web Terminal 会话。
> 默认支持所有 Arthas 命令，`ognl` / `vmtool` 等高能力命令由 MCP api_key 作为边界。

**可观测性查询工具（可选，只读）**：`mcp.observability.enabled=true` 并按 `signals.metric/trace/log` 分别开启时，额外注册 `metric_query` / `metric_query_range` / `metric_list_names` / `metric_label_values`、`trace_search` / `trace_get` / `trace_services`、`log_search` / `log_context`。这组工具复用 `observability_storage` 的共享 Reader（metric → VictoriaMetrics，trace/log → Elasticsearch），不是直连外部 Prometheus / Tempo / Loki 服务；只接受结构化参数，不接受裸 PromQL / LogQL / TraceQL；租户由服务端依认证身份强制绑定，`tk_` key 还需 `metric:read` / `trace:read` / `log:read` scope。代码默认关闭，需在配置中显式启用。6 个查询限额（`query_timeout` / `max_time_range` / `metric_series` / `traces` / `logs` / `log_context_lines`）是部署级默认值，可在运营端「租户」页面按租户覆盖（支持放大或收紧、逐字段继承、整体清除）；限额按调用者租户生效，全局 key 使用部署默认。

**动态插桩工具（可选）**：`mcp.instrumentation.enabled=true` 时额外注册 `instrument_rule_list` / `instrument_rule_get` / `instrument_rule_snapshot`；`allow_write=true` 时再注册 `instrument_rule_create` / `instrument_rule_pause` / `instrument_rule_resume` / `instrument_rule_delete`。这组工具复用 `adminext` 持有的唯一 `InstrumentationManager`，与 WebUI 工作台共用同一份规则数据；作用域固定为 service 下的实例，目标数由 `max_targets`（默认 100）限制，默认禁止 JDK 类插桩与参数/返回值采集，并只允许管理 MCP 自己创建的规则。

---

### 6.1 🔧 MCP 配置指南

#### Collector 侧配置

在 `config.yaml` 的 `extensions` 中添加 `mcp` 配置段：

```yaml
extensions:
  mcp:
    endpoint: "0.0.0.0:8686"
    auth:
      type: api_key
      api_keys:
        - "sk-your-secret-key-1"
    max_concurrent_sessions: 10
    tool_timeout: 30

service:
  extensions:
    - storage
    - controlplane
    - arthas_tunnel
    - admin
    - mcp
```

#### AI 客户端接入

**Claude Desktop** — `claude_desktop_config.json`：

```json
{
  "mcpServers": {
    "otel-collector": {
      "url": "http://your-collector-host:8686/mcp",
      "headers": {
        "Authorization": "Bearer sk-your-secret-key-1"
      }
    }
  }
}
```

**Cursor** — `.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "otel-collector": {
      "url": "http://your-collector-host:8686/mcp",
      "headers": {
        "Authorization": "Bearer sk-your-secret-key-1"
      }
    }
  }
}
```

> 💡 **健康检查**：`GET http://your-collector-host:8686/health` → `{"status":"ok"}`

---

### 7. 🚪 AgentGateway Receiver — 统一的"大门"

> **角色**：一个 Receiver 扛起三份工作——OTLP 数据收集、控制面 API、Arthas WebSocket。Java Agent 只需要知道一个地址。

**统一长轮询（UnifiedPoll）**—— 一次请求，同时等配置和任务：

```mermaid
sequenceDiagram
    participant Agent as ☕ Java Agent
    participant Poll as ⏳ UnifiedPoll
    participant Config as ConfigHandler
    participant Task as TaskHandler
    participant Nacos as Nacos
    participant Redis as Redis

    Agent->>Poll: POST /v1/control/poll<br/>(config_version + agent_id)

    par 并行等待
        Poll->>Config: 检查配置变更
        Config->>Nacos: 版本比对 / Watch
        Note over Config,Nacos: 阻塞等待 Nacos 推送...
        Poll->>Task: 检查待处理任务
        Task->>Redis: LRANGE pending:{agentID}
        alt 有任务
            Redis-->>Task: 任务列表
            Task-->>Poll: ✅ 有任务！
            Poll-->>Agent: 🎉 Early Return (任务)
        else 无任务
            Task->>Redis: SUBSCRIBE events:task:submitted
            Note over Task,Redis: 阻塞等待 Pub/Sub...
        end
    end

    Note over Poll: 任一 Handler 有变更 → 立即取消其他 → 返回
```

---

### 8. 🔗 MetricGen Connector — Traces 变 Metrics

> **角色**：在 Pipeline 中消费 Traces，自动生成 RED Metrics (Rate/Error/Duration) 和 Service Graph，供 Prometheus API 查询。

```mermaid
graph LR
    Traces["📊 Traces<br/>(Pipeline)"]
    MetricGen["🔗 MetricGen<br/>Connector"]
    RED["📈 RED 指标<br/>(请求数/错误率/延迟)"]
    ServiceGraph["🕸️ Service Graph<br/>(服务依赖拓扑)"]
    Flusher["⏰ 定时 Flusher<br/>(15s 默认)"]
    Metrics["📉 Metrics<br/>(Pipeline)"]

    Traces --> MetricGen
    MetricGen --> RED
    MetricGen --> ServiceGraph
    RED --> Flusher
    ServiceGraph --> Flusher
    Flusher --> Metrics
```

| 特性 | 说明 |
|------|------|
| **RED 指标** | Rate (count)、Error (status_code≥400)、Duration (histogram) |
| **Service Graph** | 服务调用拓扑 + latency histogram + message size histogram |
| **Cardinality Limit** | 默认 2000，可配置降维 |
| **可配置维度** | `http.method`, `http.status_code`, `http.route`, `rpc.method`, `peer.service` 等 |
| **Histogram Buckets** | RED: 2ms~10s 自定义；Service Graph: 5ms~10s 默认 |

---

### 9. 🔐 TokenAuth Processor — Pipeline 里的"安检员"

> **角色**：在 OTel Pipeline 中验证数据合法性。Token 不对？整批数据直接扔掉。

```mermaid
graph LR
    Receiver["🚪 Receiver<br/>(注入 Token 到<br/>Resource Attributes)"]
    TokenAuth["🔐 TokenAuth<br/>Processor"]
    Cache["💾 TTL 缓存<br/>valid: 5min<br/>invalid: 30s"]
    CP["🧠 ControlPlane<br/>ValidateToken()"]
    Next["✅ 下一个 Processor<br/>/ Exporter"]
    Drop["❌ 丢弃"]

    Receiver --> TokenAuth
    TokenAuth -->|"1. 提取 Token"| TokenAuth
    TokenAuth -->|"2. 查缓存"| Cache
    Cache -->|"缓存未命中"| CP
    CP -->|"验证结果"| Cache
    TokenAuth -->|"✅ 合法 + 移除 Token 属性"| Next
    TokenAuth -->|"❌ 非法"| Drop
```

---

### 10. 🔄 TaskEngine — 统一任务引擎

> **角色**：统一的任务调度引擎，替代旧的 `controlplane/taskmanager` 和 `lifecycle/coordinator`，提供统一模型、状态机、队列、存储和路由。

```mermaid
graph TB
    subgraph TaskEngine["🔄 TaskEngine"]
        StateMachine["状态机<br/>Pending→Running→Success/Failed/Timeout/Skipped/Cancelled"]
        Router["路由器<br/>Direct / Capability / Broadcast"]
        Store["存储层<br/>memory / Redis"]
        CircuitBreaker["熔断器<br/>失败重试 + 退避"]
    end

    Producers["📤 Producers<br/>(Admin / MCP / Lifecycle)"]
    Consumers["📥 Consumers<br/>(Collector Nodes / Java Agents)"]

    Producers -->|"Submit / Cancel"| TaskEngine
    TaskEngine -->|"Claim / Report"| Consumers
    StateMachine --> Store
    Store --> Router
```

**核心设计：**

| 特性 | 说明 |
|------|------|
| **统一模型** | 单一 `Task` 类型取代多个旧模型，含 Payload、Routing、Retry 等 |
| **三种路由策略** | Direct（指定节点）、Capability（按能力匹配）、Broadcast（任意消费者） |
| **多后端存储** | Memory（开发） / Redis（生产） |
| **事件订阅** | Pub/Sub 实时通知 + 轮询回退 |
| **熔断器** | 自动重试 + 指数退避 |
| **消费者描述符** | Role + Capability 驱动队列匹配 |

**已定义 Task 类型：**

| 域 | TaskType | 说明 |
|------|----------|------|
| Lifecycle | `lifecycle:purge_index` | 删除过期索引 |
| Arthas | `arthas:attach` / `arthas:detach` / `arthas:exec_sync` | Arthas 诊断 |
| Arthas Session | `arthas:session_open` / `arthas:session_exec` / `arthas:session_pull` / `arthas:session_close` | AI 会话 |

---

### 11. 🔌 ObservabilityStorage Exporter — Pipeline 到存储的"桥梁"

> **角色**：OTel Exporter 接口实现，将 Pipeline 中的 Traces/Metrics/Logs 批量写入 ObsStorage Extension，最终持久化到 ES/PostgreSQL。

```mermaid
graph LR
    Pipeline["⚙️ Pipeline<br/>(Traces/Metrics/Logs)"]
    Exporter["🔌 ObsStorage<br/>Exporter"]
    Extension["📊 ObsStorage<br/>Extension"]
    ES[("Elasticsearch")]
    PG[("PostgreSQL")]

    Pipeline -->|"ConsumeTraces/Metrics/Logs"| Exporter
    Exporter -->|"WriteTraces/Metrics/Logs"| Extension
    Extension --> ES
    Extension --> PG
```

---

## 🔄 Java Agent 完整生命周期

> 一个 Java Agent 从出生到干活，经历了什么？

```mermaid
stateDiagram-v2
    [*] --> Registering: Agent 启动

    state "1️⃣ 注册" as Registering {
        [*] --> StatusReport: POST /v1/control/status
        StatusReport --> Registered: RegisterOrHeartbeat (Upsert)
    }

    Registered --> Polling: 开始轮询

    state "2️⃣ 轮询循环" as Polling {
        [*] --> UnifiedPoll: POST /v1/control/poll
        UnifiedPoll --> CheckConfig: 并行检查配置
        UnifiedPoll --> CheckTask: 并行检查任务

        state configResult <<choice>>
        CheckConfig --> configResult
        configResult --> ApplyConfig: 有更新
        configResult --> WaitConfig: 无更新 (阻塞)
        ApplyConfig --> UnifiedPoll

        state taskResult <<choice>>
        CheckTask --> taskResult
        taskResult --> ExecuteTask: 有任务
        taskResult --> WaitTask: 无更新 (阻塞 Pub/Sub)
        ExecuteTask --> ReportResult
    }

    state "3️⃣ 执行任务" as ExecuteTask {
        [*] --> Claimed: Claim-on-Dispatch (RUNNING)
        Claimed --> Working: 执行中
        Working --> Success: 成功
        Working --> Failed: 失败
        Working --> Timeout: 超时 (StaleTaskReaper)
    }

    state "4️⃣ 上报结果" as ReportResult {
        [*] --> SmallResult: POST /v1/control/tasks/result
        [*] --> LargeResult: POST /v1/control/upload-chunk
        LargeResult --> ChunkMerge: 分片合并
        ChunkMerge --> BlobStore: 持久化到 BlobStore
        BlobStore --> Notify: 通知分析服务
    }

    ReportResult --> Polling: 继续轮询

    state "5️⃣ 遥测数据" as Telemetry {
        [*] --> OTLP: POST /v1/traces|metrics|logs
        OTLP --> TokenValidation: Token 验证
        TokenValidation --> Export: 导出/存储到后端
    }

    Registered --> Telemetry: 持续上报
```

---

## 📂 项目结构

```
custom-opentelemetry-collector/
│
├── 🚀 cmd/                         # 启动入口（6 个独立二进制，同一镜像）
│   ├── customcol/                  #   all-in-one（原有入口，collector.local）
│   ├── collector/                  #   组件化：业务写入逻辑 → Kafka
│   ├── writer/                     #   组件化：通用写入层 → ES/VM
│   ├── query-api/                  #   组件化：通用查询层 + 存储路由
│   ├── controller/                 #   组件化：上层业务查询逻辑 + MCP
│   └── console/                    #   组件化：静态 WebUI + 反向代理
│
├── 🧱 internal/
│   ├── components/                 #   唯一 factory 注册点（所有角色共享）
│   └── querybridge/                #   中性查询契约（controller ↔ query-api）
│
├── ⚙️ config/template/            # 配置模板（仅占位符，不含凭据）
│   ├── config.yaml                 #   all-in-one 完整配置
│   └── components/                 #   collector / writer / query-api / controller 角色模板
│
├── 🚢 deploy/components/           # 组件化 K8s 清单 + Kafka + Ingress + 验收脚本
│   ├── apply.sh / render-configmaps.sh
│   └── verify.sh                   #   可复现拓扑验收（40 项）
│
├── 🧠 controlplane/               # 控制面领域层
│   ├── model/                     #   统一领域模型
│   └── conv/probeconv/            #   Proto ↔ Model 转换器
│
├── 🆔 identity/                   # 节点身份解析
│
├── 📡 proto/controlplane/v1/      # Protobuf 定义 (Agent ↔ Collector 通信协议)
│
├── 🔌 extension/                  # ★ 核心扩展模块 (200+ 文件)
│   ├── storageext/                #   📦 存储抽象层 (Redis/Nacos/BlobStore)
│   ├── observabilitystorageext/   #   📊 可观测数据存储扩展 (ES/PG 读写)
│   │   ├── storedmodel/           #     统一存储模型 + Key Sanitization
│   │   ├── lifecycle/             #     索引生命周期 (Purge/Archive/分布式调度)
│   │   └── provider/              #     多后端 Provider 接口
│   ├── observabilitystorageexporter/ # 🔌 Pipeline → Storage 导出器
│   ├── controlplaneext/           #   🧠 控制面核心
│   │   ├── agentregistry/         #     Agent 注册中心 (memory/redis)
│   │   ├── taskmanager/           #     任务管理
│   │   ├── configmanager/         #     配置管理 (memory/nacos/on_demand)
│   │   ├── tokenmanager/          #     Token & 应用管理
│   │   ├── chunk_manager/         #     分片上传
│   │   ├── artifact_manager/      #     产物管理
│   │   └── notification/          #     分析通知
│   ├── arthastunnelext/           #   🔧 Arthas WebSocket Tunnel
│   ├── adminext/                  #   🖥️ Admin API + WebUI
│   │   ├── logql/                 #     LogQL Parser / Evaluator / Pipeline
│   │   └── webui-react/           #     React 19 + Vite + Tailwind 单页前端（编译产物被 go:embed）
│   └── mcpext/                    #   🤖 MCP Server (AI 接口)
│
├── 📥 receiver/
│   └── agentgatewayreceiver/      #   🚪 统一网关 (OTLP + 控制面 + Arthas WS)
│       └── longpoll/              #     ⏳ 长轮询 (Config + Task)
│
├── 🔗 connector/
│   └── metricgenconnector/        #   🧩 Traces → RED Metrics + Service Graph
│
├── 🔄 taskengine/                 #   🔧 统一任务引擎
│   ├── engine.go                  #     Engine 接口 + 状态机
│   ├── model.go                   #     统一 Task/TaskResult 模型
│   ├── router.go                  #     路由策略 (Direct/Capability/Broadcast)
│   ├── store.go                   #     存储接口
│   ├── store_memory.go            #     Memory 存储实现
│   ├── store_redis.go             #     Redis 存储实现
│   ├── state_machine.go           #     状态机
│   ├── circuit_breaker.go         #     熔断器
│   └── node/                      #     节点抽象 (Role/Capability/Registry)
│
├── 🔐 processor/
│   └── tokenauthprocessor/        #   Token 认证 + TTL 缓存
│
├── prototype/                     #   原型代码
├── k8s-manifests/                 #   Kubernetes 部署清单
└── 📚 docs/                       # 设计文档 (40+ 篇，按日期归档)
```

---

## 🔌 端口一览

| 端口 | 协议 | 用途 | 面向 |
|------|------|------|------|
| `4317` | gRPC | OTLP + ControlPlane gRPC | ☕ Java Agent |
| `4318` | HTTP/WS | OTLP + 控制面 REST + Arthas WS | ☕ Java Agent / 🔧 Arthas |
| `8088` | HTTP/WS | Admin API + WebUI + Grafana 兼容 API；组件化下 controller / query-api 各自持有 | 🧑‍💻 运维人员 / 📊 Grafana |
| `8686` | HTTP | MCP Server (Streamable HTTP, JSON-RPC 2.0) | 🤖 AI Agent |
| `8080` | HTTP | console 静态 WebUI + 反向代理（组件化） | 🧑‍💻 运维人员 |
| `8090` | HTTP | query-api 查询桥 `/internal/v1/*` | controller |
| `9092` / `9093` | TCP | Kafka plaintext / KRaft controller（组件化） | collector ↔ writer |
| `6831` | UDP | Jaeger Agent 兼容 | Legacy 客户端 |
| `8888` | HTTP | Prometheus 自身 Metrics | 📊 监控系统 |
| `55679` | HTTP | zPages 调试页面 | 🛠️ 开发者 |

两个 Ingress 入口：`collector.local` 保持 all-in-one 原链路不变，`split.local` 指向组件化拓扑（`/v1/` → collector、`/mcp` 与 `/internal/` → controller、`/` 与 `/ui/` → console）。

---

## 🚀 快速开始

### 构建

```bash
# 静态检查与构建（6 个二进制全部编译）
go build ./... && go test ./...

# 单编 all-in-one（静态链接，适合容器部署）
CGO_ENABLED=0 go build -ldflags="-s -w" -o bin/custom-otlp-collector ./cmd/customcol

# 前端产物（被 adminext 以 go:embed 打进二进制）
cd extension/adminext/webui-react && npm run build && npx tsc --noEmit

# 一次构建含 6 个二进制的镜像（minikube 场景）
eval $(minikube docker-env) && make MINIKUBE=1 docker-build
```

### 运行（all-in-one）

```bash
# config/template/config.yaml 是含占位符的模板，需先渲染成 gitignored 的
# config/build/config.yaml（模板渲染器/部署脚本会做这一步），再启动：
./bin/custom-otlp-collector --config config/build/config.yaml
```

### Docker Compose

```bash
# 一键启动（含 Redis / Elasticsearch 等依赖；compose.yaml 由 svcgen 生成）
docker compose up -d
```

### K8s 部署

```bash
# all-in-one：Makefile 一键部署（含镜像构建与清单转换）
make cicd-deploy

# 组件化拓扑：ConfigMap → Kafka/topic Job → 6 个组件 → split.local Ingress
bash deploy/components/apply.sh
bash deploy/components/verify.sh   # 可复现拓扑验收（40 项）
```

### 验证

```bash
# 真实浏览器全量回归（当前 319 用例，无需 port-forward）
VERIFY_BASE_URL=http://collector.local VERIFY_API_KEY=<运行时注入> npm run test:e2e
```

### Grafana 数据源配置

三个兼容 API 都挂在 `/api/v2` 下，Grafana 会自动补各数据源的固定后缀：

| 数据源类型 | URL | 说明 |
|-----------|-----|------|
| Loki | `http://<host>/api/v2/loki` | 日志查询（Grafana 追加 `/loki/api/v1/*`） |
| Tempo | `http://<host>/api/v2/tempo` | Trace 查询（`/api/search`、`/api/v2/search`） |
| Prometheus | `http://<host>/api/v2/prometheus` | 指标查询（`/api/v1/query(_range)`） |

`<host>` 用 `collector.local`（all-in-one）或 `split.local`（组件化，经 console 反代）；两种形态的兼容端点响应语义一致。

---

## 🛠️ 技术栈

| 组件 | 技术选型 |
|------|---------|
| 语言 | Go 1.25 |
| 核心框架 | OpenTelemetry Collector v0.120.0 |
| gRPC | google.golang.org/grpc v1.74 |
| HTTP Router | go-chi/chi/v5 v5.2 |
| WebSocket | gorilla/websocket v1.5 |
| 缓存/存储 | go-redis/v9 v9.17 |
| 服务发现/配置 | nacos-sdk-go/v2 v2.3 |
| 可观测存储 | Elasticsearch（traces/logs/admin）/ VictoriaMetrics（metrics）/ PostgreSQL |
| 组件化消息 | 官方 contrib `kafkaexporter` / `kafkareceiver` v0.120.0（KRaft Kafka） |
| LogQL 解析 | 自研递归下降 Parser + participle/v2 |
| InfluxQL 解析 | influxdata/influxql (用于 PromQL 兼容) |
| AI 协议 | MCP (mark3labs/mcp-go v0.45) |
| 对象存储 | 腾讯云 COS |
| 前端 | React 19 + TypeScript 5.7 + Vite 6 + Tailwind CSS 3 + ECharts 6（产物 `go:embed`） |
| 前端验证 | Playwright（真实 Ingress 浏览器回归，含自定义护栏） |
| 容器化 | Docker + Kubernetes（Ingress：minikube） |

---

## 🎯 设计亮点

### 1. 🎭 多后端策略 — 开发生产无缝切换

几乎每个核心组件都支持 **memory**（开发/测试）和 **redis**（生产）两种存储后端，零配置起步，一行改配置切生产：

```yaml
# 开发环境：轻量起步，零外部依赖
agent_registry:
  storage_mode: memory

# 生产环境：分布式、高可用
agent_registry:
  storage_mode: redis
```

### 2. 🏥 Claim-on-Dispatch — 任务不会被"抢"

任务分发采用"认领即锁定"模式：Agent 拿到任务的瞬间就标记为 RUNNING，配合 `StaleTaskReaper` 清理卡死的任务，杜绝重复下发。

### 3. 🚪 统一网关 — 一个 Receiver 统治它们

`AgentGatewayReceiver` 一个端口同时搞定 OTLP 数据上报 + 控制面 API + Arthas WebSocket，Java Agent 只需要记一个地址。

### 4. ⏳ 统一长轮询 — 一次请求等两样

UnifiedPoll 并行等待配置变更和新任务，任一有更新就 Early Return，既省带宽又降延迟。

### 5. 🤖 AI-Native 设计 — 不是"锦上添花"，是"原生能力"

MCP Extension 对 Arthas 输出做结构化解析，AI 能真正"理解"诊断结果，而不是面对一堆文本"一脸懵"。

### 6. 📊 All-in-One 可观测后端 — 告别多系统跳转

一个 Collector 同时提供 Loki + Tempo + Prometheus 兼容 API（挂在 `/api/v2` 下），Grafana 三个数据源指向同一入口；all-in-one 与组件化拓扑的响应语义一致，Traces/Metrics/Logs 无缝关联。

### 7. 🧩 自研查询引擎 — LogQL + TraceQL 全覆盖

从零构建的 LogQL Parser（递归下降）和 TraceQL Parser，不依赖 Loki/Tempo 二进制，轻量级内嵌在 Collector 进程中。

### 8. 🔄 写侧属性归一 + 映射冲突逐项修复 — 不再静默丢文档

`canonicalizeBulkDoc` 把 trace/log 未知属性统一转成字符串（registry 内的 numeric/bool 字段除外），并保持纳秒时间戳精度；遇到历史日索引里已锁死的动态映射（如 `attributes.error` 曾被建成 object），bulk 缓冲只对被 ES 拒绝的 item 剥离冲突字段后重发，span 本体与其余属性完整落盘（`repaired_items: 1 / dropped_items: 0`）。索引自动 Purge / 生命周期调度照常运行；**索引模板 Reconciler 仍在 Roadmap 中**，历史映射冲突本身会产生预期 warn 并自动修复，不是写入失败。

此外，metric label 的 boolean/numeric 值在写入时统一转为 string，确保 ES `.keyword` 子字段始终存在、terms 聚合（即 Grafana 的 GroupBy 维度）不会因原生类型缺少子字段而静默丢失。

---

## 🗺️ Roadmap

- [x] ✅ Phase 1 — 基础 MCP Tools (list_agents / agent_info / arthas_status)
- [x] ✅ Phase 2 — Arthas 诊断工具 (trace / watch / jad / thread / stack / sc)
- [x] ✅ Loki 兼容 API — LogQL Parser + Log Query + Metric Query + OR 表达式
- [x] ✅ Tempo 兼容 API — TraceQL Parser + Structural Query + OR 表达式
- [x] ✅ Prometheus 兼容 API — Instant/Range Query + Labels
- [x] ✅ MetricGen Connector — RED Metrics + Service Graph
- [x] ✅ TaskEngine — 统一任务调度引擎
- [x] ✅ ES 索引生命周期 — 自动 Purge + 分布式调度
- [x] ✅ ES Key Sanitization — Dotted key 防冲突
- [x] ✅ 组件化拆分 — 6 个独立二进制 + Kafka + `split.local`，all-in-one 零回归
- [x] ✅ 自监控全链路 W3C trace 串联 + query-api 存储路由/存储查询 Span
- [x] ✅ WebUI 精细打磨 — Span 列表命中口径、严格 `app_id`、Tags JSON 契约（319 个 Playwright 用例）
- [ ] 🚧 ES 索引模板 Reconciler — 自动检测 + 修复模板漂移
- [ ] 🚧 Phase 3 — 性能剖析工具 + 异步任务进度通知 + MCP Resources/Prompts
- [ ] 📋 Multi-tenancy 多租户架构
- [ ] 📋 WebUI 持续优化

---

## 📚 相关文档

| 文档 | 说明 |
|------|------|
| [四组件拆分设计](docs/2026-12-20/design-four-components.md) | 6 个二进制、Kafka、查询桥、Ingress 与完整验收记录 |
| [WebUI 与 API 契约优化记录](docs/2026-12-11/optimize-webui-and-api-contract.md) | 逐批次页面打磨、口径修复、真实浏览器与负向验证证据（159~172 批） |
| [Loki Metric Query 支持](docs/loki-metric-query-support.md) | LogQL Metric 查询完整实现记录 |
| [LogQL OR 表达式设计](docs/2026-07-23/logql-or-expression-design.md) | OR-branching 解析与合并方案 |
| [ES Attribute Key Sanitization 设计](docs/2026-07-23/es-attribute-key-sanitization-design.md) | Dotted key 导致的 mapping 冲突修复 |
| [ES 索引模板 Reconciler 设计](docs/2026-07-23/es-index-template-reconciler-design.md) | 自动校验与修复索引模板 |
| [TaskEngine Redis 优化实现](docs/2026-07-15/implementation-plan-taskengine-redis-optimization.md) | 统一任务引擎 Redis 存储优化 |
| [TaskEngine 最优架构设计](docs/2026-07-14/design-taskengine-redis-optimal-architecture.md) | TaskEngine 架构方案评审 |
| [Multi-tenancy 多租户设计](docs/2026-07-15/multi-tenancy-architecture-design.md) | 多租户隔离架构设计 |
| [Metric Generator 设计](docs/2026-07-14/metric-generator-design.md) | RED + Service Graph Connector 设计 |
| [TraceQL Engine 设计](docs/2026-07-13/traceql-engine-design.md) | Tempo 兼容查询引擎设计 |
| [Prometheus API 设计](docs/2026-07-10/prometheus-api-design.md) | PromQL 兼容 API 设计 |
| [Tempo API 设计](docs/2026-07-10/tempo-api-design.md) | Tempo API 兼容设计 |
| [MCP Extension 设计](docs/mcp-extension-design.md) | AI 诊断能力的完整设计方案 |
| [数据模型重构](docs/refeactor.md) | 从 Legacy JSON 到统一 Model 的重构之路 |
| [任务重复下发修复](docs/fix-task-duplicate-dispatch.md) | Claim-on-Dispatch + StaleTaskReaper |

---

## 📜 License

Internal Project — 仅限内部使用。

---

<p align="center">
  <em>"能收数据的 Collector 很多，能远程诊断 + AI 问诊 + 自建可观测后端的，这是独一份。"</em>
  <br/>
  <strong>Built with ❤️ and way too much ☕</strong>
</p>
