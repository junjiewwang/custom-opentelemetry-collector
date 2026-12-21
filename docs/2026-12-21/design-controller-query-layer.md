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

- `adminext.SetAppRetentionProvider`（按 App 的保留策略覆盖）仍是
  all-in-one 进程内装配；controller 无法把 `RetentionProvider` 跨进程
  注入 query-api 的 purger，因此分层拓扑下按 App 的保留策略覆盖不生效
  （全局策略、清理/rollup 仍生效）。补齐需要扩展中性契约的写入面。
- all-in-one 与 query-api 同时运行 lifecycle scheduler / rollup，靠 Redis
  分布式协调；正式上线仍应只保留一个属主（沿用 159 批遗留记录）。
- Kafka 仍是单副本 KRaft + `emptyDir`，仅用于组件化验证。
- collector 仍装配 `admin`（`webui.enabled=false`、
  `observability.storage_extension=""`），承载 agent 配置/注册等控制面
  写入类 API 与 Arthas 跨节点 `/internal/v1/arthas` 代理；它没有读者型
  业务查询 API。`/internal/` Ingress 指向 controller，跨节点代理走 Pod IP。
