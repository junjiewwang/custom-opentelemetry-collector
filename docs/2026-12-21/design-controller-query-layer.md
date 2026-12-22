# 查询分层：通用查询层 query-api + 业务控制层 controller

### 起因

`docs/2026-12-20/design-four-components.md` 的 4 组件拓扑虽然进程分开了，
但 `config/template/components/query-api.yaml` 仍把 `controlplane`、
`arthas_tunnel`、`admin`、`mcp` 全部装配到 query-api 内：
它既是"屏蔽底层存储的通用查询层"，又是 Tempo/Prometheus/Loki 兼容层、
管理 API、租户/控制面与 MCP 的宿主；`collector` 反而只做接收与 Kafka 生产。
这与预期不符——预期是：

| 组件 | 职责 |
| --- | --- |
| `query-api` | 屏蔽底层存储的**通用查询层**，只暴露中性查询契约 |
| `writer` | 屏蔽底层存储的**通用写入层**（Kafka → ES/VM） |
| `controller` | **上层业务查询逻辑**（admin API / 兼容层 / MCP / 控制面） |
| `collector` | **业务写入逻辑**（接收、token 校验、控制面配置写入、Kafka 生产） |
| `console` | 内嵌 WebUI 静态资源 + 反代到 controller |

实测确认了旧拓扑的不符（全部是集群内真实 HTTP 探测，未用 port-forward）：
`otel-collector:8088/api/v2/apps` 200、`/api/v2/ops/configs` 200、
`/api/v2/observability/metrics/names` 404；query-api 同一组端点全部 200。

### 改动

1. **中性查询契约 `internal/querybridge/`**：`POST /internal/v1/query`
   （`{iface,method,args}` → `{result,error}`）用反射调用 query-api 本地
   storage readers；`GET /internal/v1/capabilities` 做能力握手并把
   `UsesDottedMetricNames` / `UsesAccountScoping` 这类同步 bool 探针
   materialize 成布尔值；`/healthz` 探活。反射方法名白名单由
   `*Client` 的导出方法集生成，`Start`/`Shutdown`/setter 一律 501，
   可选 `X-Query-Bridge-Key` 鉴权（`/healthz` 豁免）。
   `client_gen.go` 按 `observabilitystorageext` 的 reader/admin/provider
   接口生成 49 个方法，客户端与 in-process readers 实现同一组接口。
   生成器已入库 `internal/querybridge/cmd/genbridge`（`go generate
   ./internal/querybridge` 可复现，输出经 `go/format` 且 sha256 不变）。
2. **租户语义跨进程保留**：`X-Tenant-Id` / `X-Tenant-Impersonating`
   注入 `tenantctx`；controller 侧 `queryclientext` 从 controlplane 的
   `MultiTenantManager` 取 `ResolveAccountID`，把结果作为不透明
   `X-Tenant-Account-Id` 头传给通用查询层；VM reader 在无 in-process
   resolver 时从 ctx 读 accountID（`tenantctx.WithAccountID` /
   `AccountIDFromContext`，`victoriametrics/account.go` 回退路径）。
   因此 `account_scope=true` 的 vm-cluster 部署也不会因分层丢失租户隔离。
3. **适配扩展**：`queryapiext`（query-api 侧，监听 `0.0.0.0:8090`，
   `extensioncapabilities.Dependent` 依赖 storage 扩展）与
   `queryclientext`（controller 侧，启动时能力握手 + 30×2s 重试，
   提供 `GetTraceReader/GetMetricReader/GetLogReader/GetStorageAdmin/
   GetStorageAccess`）。`adminext` 新增 `StorageAccess` 小接口与
   `observabilityReadersProvider` 能力，`initObservability` 先认能力再回退
   具体类型；`mcpext` 同样按 getter 能力发现读者。all-in-one 的
   `inProcessStorageAccess` 保持原有 `GetProvider().GetDailyStorage` 语义。
4. **角色配置**：`query-api.yaml` 瘦身为 `storage + observability_storage
   + queryapi + memory_limiter + zpages`（`nop → debug` 保活），
   `scheduler.controlplane_extension: ""` 让通用查询层不装配控制面、
   改用 storage 扩展自建 Redis engine 继续做分布式清理/rollup；
   新增 `controller.yaml`（`storage/controlplane/arthas_tunnel/admin/mcp/
   queryclient`，`admin.observability.storage_extension=queryclient`，
   `mcp.observability.extension=queryclient`）。
   `cmd/controller`、`service.yaml`、`build.sh`（6 个二进制）随行。
5. **部署清单**：新增 `deploy/components/controller.yaml`（:8088 业务
   API、:8686 MCP）；`query-api.yaml` 只留 :8090 与 `/healthz`；
   `console` 的 `CONSOLE_UPSTREAM` 改指 `controller:8088`；
   Ingress `/mcp`、`/internal/` 改指 controller；
   `render-configmaps.sh`/`apply.sh`/`verify.sh` 纳入 controller 角色，
   verify.sh 增加 10 项"查询分层"断言（Service 端口、ConfigMap 扩展、
   console 上游、8090 不经 Ingress 暴露）。

### 验证证据

代码层：`go test ./...`（45 个含测试包全绿，新增 `querybridge` 往返/
能力握手/租户头/生命周期方法白名单/app-scoped 接口漂移/错误与鉴权用例，
以及两个扩展的工厂用例、VM account 上下文回退用例）、`go build ./...`、`npx tsc --noEmit`、`npm run build`
（`✓ built`）、`git diff --check`、禁用前端关键字 0 命中、
`template-render` 后 4 个角色 `validate` 均 exit=0。

镜像与部署：`eval $(minikube docker-env) && make MINIKUBE=1 docker-build`
（`Built`），镜像内 `/bin` 含 6 个二进制；host / minikube 两个 docker
daemon 各执行 `image prune -f` + `builder prune -f`（minikube builder
回收 4.482GB）。`deploy/components/apply.sh` 后 6 个组件 + Kafka 全部
1/1 Ready；query-api 日志 `Query API contract server started`、
`Distributed purge using local engine instance`；controller 日志
`Tenant account resolver wired into query bridge`、
`Observability readers initialized from query bridge`。

可复现验收（真实 Ingress，无 route mock、无 port-forward）：

| 验证 | 结果 |
| --- | --- |
| `deploy/components/verify.sh` | `VERIFY_SUMMARY pass=24 fail=0`（含 3 topic × 3 分区、消费组、真实 OTLP marker 经 Tempo 查到、16 个静态资源与本地 dist sha256 相等、`/ui/` 入口相等、WebSocket 101、无 key 401） |
| 10 个 Tempo/Prometheus/Loki/管理 API 在 `collector.local` vs `split.local` | 状态码一致且 `jq -S` 规范化响应 sha256 一致（含 `admin/health`、`admin/status`、`admin/disk-usage`、`admin/disk-usage/daily` 这 4 个查询桥端点） |
| `/tmp/b166-verify-real.mjs` 真实浏览器 | `50/50`；`collector.local` 与 `split.local` 各 5 个页面 × 2 视口，全部无 pageerror、API 全 2xx、页面正文导航与真实 API 集合一致；截图 `/tmp/grafana-shots/b166-split-metrics.png` 可见真实指标曲线 |
| `/tmp/b166-bridge-probe.sh` 集群内契约探测 | `17/17`；query-api 不监听 8088/8686、controller 不监听 8090、capabilities 暴露 6 个读者方法且不暴露生命周期方法、未知租户 0 指标 / admin 租户 65 指标 / 全局 184 指标 |
| `/tmp/b166-role-probe.sh` 角色边界 | `9/9`；`/mcp` 无 key 401、admin key 403（Ingress 与 controller 直连一致）、`/internal/v1/capabilities` 经 Ingress 404、collector 保留控制面 API 但不承载查询 API |
| `/tmp/b166-appscope.sh` 应用隔离 | `6/6`；按 app_id 的 metrics names/labels/label values 两端规范化一致，capabilities 含 `ListMetricNamesForApp` 等 3 个 app-scoped 方法 |
| `/tmp/b166-tempo-fixed.sh` 稳定历史窗口 | `4/4`；真实 Tempo search（12.7KB 响应）、按 tag 过滤、traces、logs 两端语义规范化（属性数组按内容排序）后一致 |
| MCP 真实调用（`/tmp/b166-mcp*.sh`） | Ingress `/mcp` initialize 200，`tools/list` 33 个工具（含 10 个 observability 工具），`metric_list_names` 经查询桥返回 `count=50, total=184` 的真实指标名 |
| all-in-one 全量 `npm run test:e2e` | 首轮 `307 passed / 1 failed` 暴露 158 批遗留的测试夹具缺口（见工具自查）；夹具修正后定向 3/3 绿，最终干净全量 **`308 passed (19.4m)`**，零回归 |

### 负向验证

`/tmp/b166-negative.sh` 正向 17/17：停 query-api → console `/ui/` 与
controller 自有 Tempo echo 仍 200，而读者型
`/api/v2/observability/metrics/names`、`admin/health` 诚实 500，
`collector.local` 不受影响，恢复后 3 项全 200；停 controller →
console 静态 `/ui/` 仍 200、根路径本地 301 到 `/ui/`、业务 API 502、
`collector.local` 仍 200、query-api `/healthz` 仍 200，恢复后 200；
停 writer → OTLP 接收仍 200 但真实 marker 不可查，恢复后经
`controller → query-api` 链路可查。恢复后再次跑完整正向链：
`verify.sh` 24/24、契约探测 17/17、角色边界 9/9、真实浏览器 50/50，
确认负向验证没有留下残留状态。

### 如实记录的工具自查

- 首次 `apply.sh` 失败：query-api 新 pod 报
  `unable to find extension controlplane on which extension observability_storage depends`。
  原因是从 query-api 移除 `controlplane` 扩展后，`observability_storage`
  的 `scheduler.controlplane_extension` 仍在 `Dependencies()` 里引用它。
  改为 `""` 并保留 `distributed: true` + `storage_extension: storage`，
  让通用查询层用本地 Redis engine 而非控制面共享 engine；重启后
  query-api、controller 依次 rolled out。
- controller 在 query-api 崩溃期间重启 3 次，日志为
  `queryclient: query-api capabilities unavailable ... connection refused`，
  是预期的跨 pod 启动顺序依赖；加入 30×2s 握手重试后不再瞬间失败。
- `/tmp/b166-verify-real.mjs` 首轮 39/45、次轮 45/50：storage 页面确实没有
  `app-filter-select`（独立 App 筛选），traces 页默认 service 由真实数据
  动态决定。护栏改为"页面必含的 data-slot + 导航前缀 + 归一化 service 段
  后的 API 集合"，不把动态数据写成产品缺陷。
- `/tmp/b166-bridge-probe.sh` 首轮 14/15：用不存在的租户 `tenant-x`
  断言"返回 >0 指标名"，实际返回 `{"result":[]}`——正是租户隔离生效。
  改为同时断言 admin 租户有数据、未知租户为空、全局有数据；
  `curl` 连接拒绝时的 `exit code 7` 是探针预期输出，非产品错误。
- 后台等待脚本 `until ! pgrep -f 'playwright test'` 自匹配自身命令行而不会
  退出；发现后停掉 12 个历史 batch 的悬挂等待任务，负向验证改为直接前台执行。
  这不改变验证结果，但如实记录以免复现同样的空转。
- 全量 e2e 首轮 `307 passed / 1 failed`：「Metrics Breakdown 分组取值搜索与排序」
  在第二个视口期望名称序，实际是 `name-desc` 序。定位为 **158 批引入的
  遗留夹具缺口**，与本批分层改造无关：158 批把默认排序改成 Outlying series
  并把偏好写入 localStorage，而这条旧用例在同一 context 内循环 4 个视口，
  上一轮 `selectOption('name-desc')` 的偏好会带到下一轮。用独立 Playwright
  脚本复现干净态（`stored:null, sort:outlying`，值为名称序）确认产品行为正确，
  定向用例连续 3 次均稳定红；随后按 158 批自己的用例口径，在每个视口开头
  `localStorage.removeItem('otel_admin_breakdown_sort')` + `reload()`，
  定向 3/3 绿。改的是测试夹具，不是产品代码或断言口径。
- 负向脚本首轮 15/16、次轮 16/17：停 controller 时 console 静态 `/ui/`
  仍 200（WebUI 内嵌在 console，与业务层解耦），根路径 `/` 由 console 本地
  301 到 `/ui/`，只有 `/api/*` 才走反代并诚实 502。按真实架构修正断言，
  并保留"业务 API 502、query-api 仍存活"的链路证明。
- `/tmp/b166-compat.sh` 首轮 6/7：把不存在的
  `/api/v2/observability/admin/storage/health` 计入对照，两端 404 且
  `request_id` 随机。改为真实路由 `/api/v2/observability/admin/health`。
- `/tmp/b166-realdata.sh` 与 `/tmp/b166-tempo-fixed.sh` 首轮各有 1 项红：
  实时窗口的 Tempo search 在两次顺序请求之间持续写入新 span
  （`inspectedTraces` 与 top-5 都变），历史窗口里 ES 聚合出的
  `attributes` 数组顺序在两端也不确定。改用固定历史窗口并把对象数组按
  内容排序后，12.7KB 的真实响应逐字段一致（4/4）。这属于探针口径修正，
  不是把差异掩盖成通过；两次差异都用 Python 逐字段打印核对过。
- `/tmp/b166-role-probe.sh` 首轮 6/8：MCP 对 admin key 的真实响应是 403
  （直连 controller 同为 403），无 key 才是 401；query-api 的契约 server
  对 `/api/v2/apps` 返回 404 而非连接拒绝。按真实口径修正后 9/9。

### 运维落实

- 部署入口仍是 `bash deploy/components/apply.sh`（渲染 ConfigMap →
  Kafka/topic → 6 个组件 → Ingress），验收入口
  `bash deploy/components/verify.sh`；controller 的 ConfigMap 名为
  `otel-controller-config`，Service 端口 8088/8686。
- query-api 的 8090 只在集群内 Service 暴露，Ingress 不引用；
  如跨命名空间访问需要启用 `queryapi.auth_key` 与
  `queryclient.auth_key`（模板中留了字段，本批未写任何凭据值）。
- 每次镜像构建后两个 docker daemon 的 `image prune -f` /
  `builder prune -f` 已执行；`dist` 与镜像内嵌前端字节一致。
- `service.yaml` 加一行 controller 构建命令后重新 `svcgen generate`，
  生成的 `build.sh` sha256 前后相同（`84a98e3a…`），6 个二进制可复现。

### 本批边界（如实记录）

- ~~`adminext.SetAppRetentionProvider` 只在 all-in-one 进程内装配~~
  **已补齐**：见下方「追加：按 App 保留策略跨层同步」，分层拓扑的 purger
  现在也消费 controller 的按 App 覆盖；all-in-one 仍走原进程内装配。
- all-in-one 与 query-api 同时运行 lifecycle scheduler / rollup，靠 Redis
  分布式协调；正式上线仍应只保留一个属主（沿用 159 批遗留记录）。
- Kafka 仍是单副本 KRaft + `emptyDir`，仅用于组件化验证。
- collector 仍装配 `admin`（`webui.enabled=false`、
  `observability.storage_extension=""`），承载 agent 配置/注册等控制面
  写入类 API 与 Arthas 跨节点 `/internal/v1/arthas` 代理；它没有读者型
  业务查询 API。`/internal/` Ingress 指向 controller，跨节点代理走 Pod IP。

---

## 追加：按 App 保留策略跨层同步（继续严苛）

### 起因

分层交付后「本批边界」如实记录了 `adminext.SetAppRetentionProvider` 只在
all-in-one 进程内装配：query-api 的 purger 用的是
`appRetentionStoreAdapter`，但没有 controlplane / AppService 可注入，
`GetForApp` / `ListAppOverrides` 恒为空，分层拓扑下由业务层在 Tenants /
Applications 页面配置的按 App 保留策略覆盖**不会影响清理行为**。
这是分层后的真实功能缺口，不是风格问题，所以本轮直接补齐。

### 改动

1. `observabilitystorageext` 的 `scheduler.retention_store` 新增
   `in_process`（默认，all-in-one / controller 行为不变）与 `remote` 两种模式；
   `remote` 时 purger 的消费端换成可写的
   `lifecycle.InMemoryRetentionStore`。`Config.Validate` 拒绝未知模式。
2. `querybridge.Server` 把 `GetRetentionStore()` 挂成 `retention` 中性接口；
   生成器新增 `lifecycle/interfaces.go` 的 `RetentionStore` 来源，
   `client_gen.go` 从 49 → 53 个方法，新增 `GetForApp` / `SetForApp` /
   `DeleteForApp` / `ListAppOverrides`；反射白名单仍由 Client 方法集决定。
3. `queryclientext` 从 controlplane 取 `TokenManager`（同时是
   `AppManager` + `AppRetentionProvider`），每 30s 做一次
   desired-vs-current 差量对账，只发变化项；`Shutdown` 取消同步 goroutine。
   业务配置读取留在 controller，query-api 只保存不透明的策略数值。
4. query-api 模板 `scheduler.retention_store: remote`；controller 模板
   `retention_sync_enabled: true` / `retention_sync_interval: 30s`；
   `verify.sh` 增加 3 项分层断言（27/27）。

### 验证证据

- 代码：`go test ./...`（含 config 模式、bridge retention 往返、
  sync 差量幂等/错误、工厂配置用例）、`go build ./...`、
  `template-render` + 4 角色 `validate` exit=0、`go generate` 幂等。
- 镜像 / 部署：一次 `make MINIKUBE=1 docker-build`（`Built`），
  host 与 minikube 两个 docker daemon 的 `image prune -f` /
  `builder prune -f`（minikube builder 回收 4.121GB）；
  `apply.sh` + 5 个角色 `rollout restart`，全部 1/1 Ready。
- 启动日志：controller `Per-app retention sync started {"interval":30}`，
  首次同步 `set:4`；capabilities 出现
  `retention.DeleteForApp/GetForApp/ListAppOverrides/SetForApp`。
- 真链路 `/tmp/b167-retention-verify.sh` **7/7**：经 `split.local` 的
  controller API 设 72h 覆盖 → `collector.local` 读到同一 Redis 配置 →
  60s 内 query-api purger store 出现 `259200000000000` ns → 删除后同步清理
  并回落 `source=platform`。
- 回归：`verify.sh` **27/27**、契约探测 17/17、角色边界 9/9、
  10 个兼容/管理端点规范化一致 10/10、真实浏览器 50/50；
  all-in-one 干净全量 e2e **`308 passed (19.4m)`**，零回归。
- 负向 `/tmp/b167-negative.sh` **8/8**：停 query-api 时 controller 业务
  API 与 console `/ui/` 仍 200，同步失败被诚实记录；恢复后内存 store
  重建并在 60s 内自动回填（含既有 3 个条目）；停 controller 时 purger
  仍持有最后快照；恢复后清理测试覆盖并收敛。

### 如实记录的工具自查

- 首次轮转时 controller 的能力握手打在**尚未终止的旧 query-api pod** 上，
  首个同步周期报 `unknown interface retention`（404），30s 后对新 pod
  `set:4` 成功。这是滚动更新时序，不是产品缺陷；保留日志原样记录。
- 探测脚本 `has()` 把函数内 `$1` 当成信号名，实际 `$1` 是 appID、
  `$2` 才是信号，导致前两轮 6/8、5/7 假红；同时首轮 app 选择取到已有
  trace 覆盖的应用，基线断言不成立。改为按远端 store 选出「无 trace 覆盖」
  的应用、用 `$2`、并在开头等待残留同步收敛后，7/7 全绿；
  用 `bash -x` 风格的逐轮打印核对过远端 JSON 与日志时间戳。
- 负向脚本首轮 7/8：停 query-api 后只等 4s，没跨过 30s 同步周期，
  所以看不到失败日志。改为最长 45s 轮询后 8/8；没有降低断言门槛。

### 边界更新

- `remote` store 是**内存态**：query-api 重启后会短暂使用平台默认，
  由 controller 在下一个同步周期（≤30s）回填；负向验证已覆盖。
  若要求零窗口，需要把策略同步做成持久化而不是快照对账。
- all-in-one 与 query-api 双 scheduler 属主、Kafka 单副本、
  collector 保留 admin 控制面 API 等边界不变。

---

## 追加：remote retention store 持久化，消除 query-api 重启窗口（继续严苛）

### 起因与改动

上一节「边界更新」记录了 `remote` store 内存态、query-api 重启后 ≤30s
回落平台默认。本轮把 `remote` 模式的可写 store 从
`lifecycle.InMemoryRetentionStore` 换成
`lifecycle.RedisRetentionStore`（共享 Redis hash
`otel:lifecycle:retention:app_overrides`），沿用既有
`scheduler.storage_extension` / `redis_name` 取 Redis client；
Redis 不可用时告警并保留内存快照作退路。`in_process` 模式、all-in-one、
中性查询契约的 53 个方法与能力握手都不变。

### 验证证据

- `go test ./...`、`go build ./...`、`go generate` 零 diff、
  4 角色模板渲染、`git diff --check`；6 个 miniredis 新单测覆盖
  set/get/delete、分组、重启后仍在、坏数据容错、非法写入与 Redis 故障。
- 真链路 `/tmp/b172-retention-restart.sh` **9/9**：设置 72h 覆盖 →
  controller 缩到 0 副本 → 重启 query-api → **立即**读到同一覆盖
  （没有 30s 窗口），启动日志明确使用持久化 store；恢复后删除覆盖、
  同步清理并回落平台默认。
- `VERIFY_SUMMARY pass=28 fail=0`（新增持久化启动日志断言）、
  b167 链路 7/7、静态资源 34/34、干净全量 e2e
  `312 passed (19.5m)` 零回归。
- 负向：精确退回 `observabilitystorageext/extension.go` 后重启探针
  7/9（覆盖消失 + 无持久化声明）、verify 27/28；恢复后全部转绿。
  本批不改前端，负向/正向 HTML 同为 `9a4ff429…`，不伪造前端哈希差异。

### 边界更新

- ~~`remote` store 是内存态，重启后 ≤30s 使用平台默认~~ **已补齐**：
  Redis 可用时持久化，controller 停机 + query-api 重启也零窗口；
  Redis 完全不可用时仍显式退回内存快照（如实记录该退路）。
- all-in-one 与 query-api 双 scheduler 属主（靠 Redis 分布式协调）、
  Kafka 单副本 KRaft + `emptyDir`、collector 保留 admin 控制面 API
  等边界不变；正式上线仍应只保留一个 scheduler 属主。

---

## 追加：W3C 传播贯通自监控全链路 trace（继续严苛）

### 起因

分层之后 5 个角色都通过 `service.telemetry.{logs,metrics,traces}.processors`
把自身 span 导出到 collector 的 4318，再走 Kafka→writer→ES，但真实数据里
**100 条 trace 全部是单服务**：`collector`/`customcol` 只有进程内 2 段父子链，
`controller` 的 `/api/v2/*` 是孤立单 span root，`writer` 只有 kafka receiver
单 span，`query-api` 与 `console` 一条自监控 trace 都没有。根因链：

1. core `service@v0.120.0/telemetry/tracer.go` 用
   `textMapPropagatorFromConfig(cfg.Traces.Propagators)` 设置全局 propagator；
   5 份配置全没有 `propagators:`，空 composite 让 adminext
   `NewTracingMiddleware()` 的 `Extract` 变成 no-op（注释却写着 W3C）。
2. `querybridge.Client` 用裸 `http.Client`，只写租户/账号/bridge key 头，
   没有 `traceparent` 注入，也没有 client span。
3. query-api 不装配 `admin` 扩展（业务 API 留在 controller），因此没人调
   `otel.SetTracerProvider`；`Server.Handler()` 是裸 mux，没有服务端插桩。

### 改动

- 5 份 tracked 模板（all-in-one + 4 角色）在 `service.telemetry.traces`
  下加 `propagators: [tracecontext]`，`template-render` → `config/build/*` →
  5 个线上 ConfigMap 全量生效。
- `internal/querybridge/bridge.go`：`call` 起一个 `SPAN_KIND_CLIENT` span
  （`POST /internal/v1/query`，带 `query.bridge.iface`/`method`、
  `server.address`、响应码与错误状态），所有出站请求用
  `otel.GetTextMapPropagator().Inject` 写 W3C 头；`Server.Handler()` 用
  `otelhttp.NewHandler` 包住 mux 与 auth wrapper，span 名与 adminext 一致。
- `queryapiext.Start` / `queryclientext.Start` 发布 collector SDK 的
  TracerProvider（queryclient 先于 adminext 启动，保证握手/RPC 有 span），
  adminext 注释改成如实描述全局 propagator 由配置决定。
- 新增 2 个单测：client/server 跨进程父子链、空 propagator 时不注入且
  配好后注入同一 traceID；`deploy/components/verify.sh` 新增 4 条
  propagator 检查 + 1 条「真实请求带 traceparent → 一条 trace 同时含
  controller/query-api 且带父子链」检查，并把原先按行号取自监控 token
  的脆弱写法改成锚定缩进的正则。

### 验证证据

- 真实注入唯一 `traceparent` 走 `split.local` 的 3 个桥查询 API 与
  `collector.local` 的 1 个 API：WebUI 自己用的
  `/api/v2/observability/traces/{id}` 由 **0 条**变成一条
  `8 spans / 3 services` 的 trace（`controller` 5、`query-api` 2、
  `customcol` 1），链路为
  `ingress → controller SERVER → controller CLIENT → query-api SERVER`；
  Tempo 兼容端点与 Grafana `Collector-Traces` 只读代理同样按该 traceID
  返回多个 `resourceSpans`。
- 真实浏览器（`/tmp/b177-ui.mjs`，1458 浅/深 + 390 窄屏共 31/31）
  打开 `?traceID=` 深链：头部 span/service 数、service 图例、瀑布行、
  桥 RPC 与跨组件 service 名、无横向溢出/无异常/API 全 2xx；截图
  `grafana-shots/b177-trace-stitched.png` 可见三层缩进与 3 色 service。
- `go test ./...`（45 包全绿）、`go build ./...`、`npm run build`、
  `npx tsc --noEmit`、`git diff --check`、静态资源 34/34、
  `VERIFY_SUMMARY pass=34 fail=0`、干净全量 e2e `315 passed (20.4m)` 零回归。
- 负向：精确退回 10 个产品文件并严格重建部署后，护栏 3/9、
  `VERIFY_SUMMARY pass=29 fail=5`、UI 护栏 0/3；恢复后 9/9、
  34/34、31/31 全部转绿（详见优化文档同批「负向验证」节）。

### 边界更新

- ~~分层后自监控 trace 完全不串联~~ **已补齐 HTTP 请求链**：
  console 反代默认透传 `traceparent`，controller 提取、查询桥注入、
  query-api 提取并生成服务端 span；业务 trace 数据本身仍是完整单服务
  父子链，Tempo/Prometheus/Loki 兼容端点与响应语义未改。
- **仍存在的真实边界**：官方 contrib `kafkaexporter@v0.120.0` 只发
  `otlp_proto` 消息体、没有 Kafka header 传播能力，`kafkareceiver` 的
  `header_extraction` 无从提取 `traceparent`，因此 collector 的
  `exporter/kafka/traces/traces` 与 writer 的
  `receiver/kafka/traces/TraceDataReceived` 仍是各自单服务 root span；
  护栏里如实断言「未伪造串联」。console 是纯 `net/http` 反代，没有
  SDK/导出器，不产生自身 span；自定义 processor 与
  `observabilitystorageexporter` 写入 ES/VM 也未插桩。要让遥测写链
  也串起来，需要给 Kafka 消息加 W3C carrier 并用 Span Links 关联，
  属于上游 exporter 级改造，不在本批内假造父子关系。

---

## 追加复验：ingest 链路与业务数据口径（继续严苛）

- 真实 OTLP 请求带 `traceparent` 打到 `split.local/v1/traces` 后，业务
  span 与 collector 的 `/v1/traces` SERVER、`receiver/agent_gateway/
  TraceDataReceived` 在同一 trace（2 services / 3 spans），业务 span 的
  spanId/parent 未变；不带 traceparent 的对照请求仍是单 service 1 span。
  `deploy/components/verify.sh` 已把该口径固化为 2 条检查（36/36），
  并把 retention 启动日志检查改成读当前 Pod 全量日志（原来只有
  `--since=30m` 窗口），消除「Pod 跑久后误报红」的时间依赖。
- 新状态复验：护栏 9/9、UI 护栏 31/31、静态资源 34/34、
  `VERIFY_SUMMARY 36/36`；全量 e2e 首轮暴露一处用例动画竞态
  （314 passed / 1 failed），修用例后干净全量 `315 passed (20.2m)` 零回归；
  query-api 15min 采样里 `/healthz` 探针 span 69 条均为无父 root，
  状态码全 200，五个组件无导出失败/覆盖告警/panic。
- 边界不变：Kafka exporter 无 header 传播，`collector
  exporter/kafka/traces/traces` 与 `writer receiver/kafka/traces/
  TraceDataReceived` 仍是各自孤立 root span；console 与存储 exporter
  未插桩。要覆盖遥测写链仍需 Kafka carrier + Span Links 级改造。

### 追加复验：跨组件 trace 的页面口径（继续严苛）

真实浏览器对 8 spans / 3 services 的注入 trace 检查 Trace 详情
Timeline / Graph / Statistics：24/24，Graph 正确显示
`controller → query-api` 一条依赖、`customcol` 孤立节点与 3 色图例；
并新增确定性 e2e 用例固化该口径（浅/深 × 390/1600）。
产品代码未改，Kafka 遥测写链边界不变。
新增用例后干净全量 e2e `316 passed (20.2m)` 零回归。

### 追加复验：运行日志噪声归因（继续严苛）

用户贴出的 `WebSocket missing method parameter` warn 已归因：
`deploy/components/verify.sh` 的裸 Upgrade 探针先拿到 101、
再由 `arthastunnelext` 按缺 `method` 关闭（close 2000），
时间戳与探针运行一一对应；真实终端带 `method=connectArthas`
时日志是 `WebSocket connection established`。审计 6 个组件
近 3h 告警后，ES 映射冲突 314 次全部 `dropped_items: 0`
（159 批 item 级修复生效），其余为客户端断开/外部依赖既有噪声。
只在探针前补注释说明预期噪声，产品行为未改。

---

## 追加：query-api 暴露真实存储路由与存储查询 span（继续严苛）

### 起因

168 批把 HTTP 请求链串起来后，query-api 的 SERVER span 仍把底层
ES / VictoriaMetrics 查询包成黑盒：真实 trace 的属性只有 HTTP 语义字段，
没有 `db.*`、index、后端名，也没有存储层 span；Graph 只到 query-api。
用户明确要求「通用查询层的 query-api 要能看到查询的存储路由，以及
存储的查询 Span，全链路 trace 覆盖」。

### 改动

- `observabilitystorageext.StorageRoutes()` 从 hybrid provider 的
  `TraceBackend/MetricBackend/LogBackend/AdminBackend` 读**真实路由**
  （不按接口名猜），按中性契约的 7 个 iface 输出；`retention` 按
  scheduler 模式标 `redis` / `in_process`。
- `querybridge.Server` 持有 routes，新增只读
  `/internal/v1/routing`（沿用 bridge key 鉴权）；`handleQuery` 在
  `otelhttp` SERVER span 之下、反射调用之外起一个 INTERNAL
  「storage route `<iface>.<method> → <backend>`」span，打
  `storage.route.iface/method/backend`、`db.system`、`db.operation`、
  `peer.service`；SERVER span 也补 `storage.route.backend`/`db.system`
  便于按属性检索。错误路径统一 `RecordError` + `codes.Error`。
- 新增 `observabilitystorageext/storagetrace` 共享插桩缝：ES
  `Search` / `MultiSearch`、VM `promGet`（覆盖 query/query_range/
  labels/series/metadata）起 CLIENT span，带 `db.system`、
  `db.operation`、`db.namespace`(ES index)、`url.path`、响应码、
  请求体/查询参数数量，并用全局 propagator 把 `traceparent` 注入
  对 ES/VM 的 HTTP 请求；ES `Client.doRequest` 同样注入。
  ctx 本来就从 `handleQuery` 的 `r.Context()` 一路传下来，因此存储
  span 自动成为路由 span 的子节点，不改中性契约 53 个方法与响应语义。
- 新增单测：路由 span/父子链/路由端点、ES 与 VM CLIENT span 属性与
  traceparent 注入；`verify.sh` 新增 4 条真实链路检查（路由端点 2 条、
  ES/VM span 与父子链 2 条），`VERIFY_SUMMARY` 变 40/40。

### 验证证据

- 真实注入 traceparent 走 5 个查询（trace services、trace search、
  metric names、metric query_range、all-in-one services）后，一条 trace
  **21 spans / 2 services** 呈 5 层：
  `controller SERVER → controller CLIENT → query-api SERVER →
  storage route … → elasticsearch.search / victoriametrics.query`。
  路由端点返回 `trace/log/admin/provider/storage=elasticsearch`、
  `metric=victoriametrics`、`retention=redis`。
- WebUI 真实页面：瀑布逐层缩进可见，点开路由 span 的键值明细显示
  `db.operation=GetServices`、`db.system=elasticsearch`、
  `storage.route_backend=elasticsearch`、`peer.service` 与 Parent；
  截图 `grafana-shots/b181-storage-route.png` / `b181-guard-storage.png`。
- `/tmp/b181-verify.sh` **8/8**、`/tmp/b181-ui.mjs` **36/36**
  （浅/深/窄屏）、168 批护栏 9/9、Graph 探针 24/24、
  静态资源 34/34、`go test ./...` 45 包全绿、`go build ./...`、
  `npm run build`、`git diff --check`、禁用关键字扫描 0 命中。

### 负向验证与全量回归（继续严苛）

精确退回 6 个产品文件并严格重建部署后，护栏 3/8、
`VERIFY_SUMMARY pass=37 fail=3`、UI 护栏 14/28、新增单测失败；
恢复后 8/8、40/40、36/36、`go test ./...` 45 包全绿。
干净全量 e2e `316 passed (20.6m)` 零回归，详见优化文档同批节。

### 追加：远端父 span 的根口径统一（继续严苛）

169 批的探针 trace 暴露列表 `unknown :: unknown` 与详情
`controller / GET ...` 不一致：父 span 在本后端之外时，search/detail
的 `buildTraceFromStoredSpans` 与前端 `traceToListItem` 都不认这种根。
本批把后端与列表的根定义统一成详情页 `buildSpanTree` 的规则
（父为空或父不在本 trace 内，取最早），新增纳秒精确比较、
3 个 Go 单测、1 个确定性 e2e 与真实浏览器护栏 23/23；
169 批全部链路护栏与 `VERIFY_SUMMARY 40/40` 无回归。

负向验证：退回 2 个产品文件并严格重建部署后，列表回到
`unknown :: unknown`（护栏 16/23）、新增 Go 单测编译失败、
定向 e2e 1 failed；恢复后 23/23、`go test ./...` 45 包全绿、
`VERIFY_SUMMARY 40/40`、干净全量 e2e `317 passed (20.8m)`。
