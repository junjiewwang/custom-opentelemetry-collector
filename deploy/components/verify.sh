#!/usr/bin/env bash
# 六组件拓扑可复现验收：分区、消费组、真实 OTLP 链路、查询分层、API 口径、静态资源字节、WebSocket
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
KEY=$(python3 -I -c "import re;print(re.search(r'keys:\s*\[\s*\"([^\"]+)\"',open('config/build/config.yaml').read()).group(1))")
TOK=$(python3 -I -c "import re;print(re.search(r'^      token: \"([^\"]+)\"',open('config/build/config.yaml').read(),re.M).group(1))")
PASS=0; FAIL=0
ck(){ if [ "$1" = "$2" ]; then echo "PASS $3"; PASS=$((PASS+1)); else echo "FAIL $3 got=$1 want=$2"; FAIL=$((FAIL+1)); fi; }
KT="/opt/kafka/bin/kafka-topics.sh"
KC="/opt/kafka/bin/kafka-consumer-groups.sh"

echo "=== pod / ingress ==="
BAD=$(kubectl get pods -l app.kubernetes.io/part-of=otel-four-components --no-headers 2>/dev/null | awk '$2!="1/1" && $3!="Completed" {print $1}')
ck "$BAD" "" "六组件与 Kafka pod 全部 Ready"
ck "$(kubectl get ingress otel-four-components -o jsonpath='{.spec.rules[0].host}')" "split.local" "Ingress host"

echo "=== 查询分层 ==="
ck "$(kubectl get svc query-api -o jsonpath='{.spec.ports[*].port}')" "8090" "query-api 只暴露中性查询契约 8090"
ck "$(kubectl get svc controller -o jsonpath='{.spec.ports[*].port}')" "8088 8686" "controller 暴露业务 API 与 MCP"
ck "$(kubectl get ingress otel-four-components -o json | grep -c '8090')" 0 "中性查询契约不经 Ingress 暴露"
QA_CFG=$(kubectl get configmap otel-query-api-config -o jsonpath='{.data.config\.yaml}')
CT_CFG=$(kubectl get configmap otel-controller-config -o jsonpath='{.data.config\.yaml}')
ck "$(printf '%s' "$QA_CFG" | grep -c '^  queryapi:')" 1 "query-api 装配 queryapi 扩展"
ck "$(printf '%s' "$QA_CFG" | grep -c '^  \(admin\|mcp\|controlplane\):')" 0 "query-api 不装配业务扩展"
ck "$(printf '%s' "$CT_CFG" | grep -c '^  queryclient:')" 1 "controller 装配 queryclient 适配器"
ck "$(printf '%s' "$CT_CFG" | grep -c '^  observability_storage:')" 0 "controller 不直连底层存储"
ck "$(printf '%s' "$CT_CFG" | grep -c 'storage_extension: "queryclient"')" 1 "controller 业务 API 走查询桥"
ck "$(kubectl get deploy console -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CONSOLE_UPSTREAM")].value}')" "http://controller:8088" "console 反代到 controller"
ck "$(printf '%s' "$QA_CFG" | grep -c 'retention_store: remote')" 1 "query-api 使用可写远程 retention store"
ck "$(printf '%s' "$CT_CFG" | grep -c 'retention_sync_enabled: true')" 1 "controller 启用按 App 保留策略同步"
ck "$(kubectl exec deploy/controller -- curl -s --max-time 8 http://query-api:8090/internal/v1/capabilities | grep -c '"retention.SetForApp":true')" 1 "中性契约暴露 retention.SetForApp"
# 当前 Pod 的全量启动日志：不依赖「恰好最近 N 分钟内有重启」。
# kubectl logs deploy/ 只看当前 Pod，重启后旧日志自然消失，因此读到
# 持久化声明就等于当前进程用了 Redis store，没有时间窗口误报。
QA_PERSIST=$(kubectl logs deploy/query-api 2>/dev/null | grep -c 'Remote retention store persisted in Redis' | awk '{print ($1>0)?1:0}')
ck "${QA_PERSIST:-0}" 1 "query-api 远程 retention store 持久化到 Redis"

echo "=== topic 分区 ==="
for t in otel-traces otel-metrics otel-logs; do
  P=$(kubectl exec deploy/kafka -- $KT --bootstrap-server localhost:9092 --describe --topic "$t" 2>/dev/null | grep -c 'Partition:')
  ck "$P" 3 "topic $t 为 3 分区"
done
MEMBERS=$(kubectl exec deploy/kafka -- $KC --bootstrap-server localhost:9092 --describe --group otel-writer 2>/dev/null | awk 'NR>1 && $5!="" {n++} END{print n+0}')
[ "$MEMBERS" -ge 3 ] && ck 1 1 "otel-writer 消费组至少覆盖 3 个分区（成员行=$MEMBERS）" || ck 0 1 "otel-writer 消费组至少覆盖 3 个分区（成员行=$MEMBERS）"

echo "=== 静态资源与 API 口径 ==="
DIST="$ROOT/extension/adminext/webui-react/dist"
EQUAL=1
for f in $(ls "$DIST/assets"); do
  A=$(sha256sum "$DIST/assets/$f" | cut -d' ' -f1)
  B=$(curl -s "http://split.local/ui/assets/$f" | sha256sum | cut -d' ' -f1)
  [ "$A" = "$B" ] || EQUAL=0
done
ck "$EQUAL" 1 "16 个静态资源经 console 与本地 dist 字节相等"
ck "$(curl -s http://split.local/ui/ | sha256sum | cut -d' ' -f1)" "$(sha256sum "$DIST/index.html" | cut -d' ' -f1)" "/ui/ 入口字节相等"
for p in "/health" "/api/v2/tempo/api/echo" "/api/v2/auth/me"; do
  A=$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $KEY" "http://collector.local$p")
  B=$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $KEY" "http://split.local$p")
  ck "$B" "$A" "API 口径一致 $p"
done
ck "$(curl -s -o /dev/null -w '%{http_code}' http://split.local/api/v2/auth/me)" 401 "无 key 仍 401"

echo "=== 真实 OTLP → Kafka → writer → query-api ==="
M="split-verify-$(date +%s)"
python3 -I - "$M" <<'PY'
import json,sys,time
m=sys.argv[1]; ns=int(time.time()*1e9); res=[{"key":"service.name","value":{"stringValue":m}}]
traces={"resourceSpans":[{"resource":{"attributes":res},"scopeSpans":[{"spans":[{"traceId":"0123456789abcdef0123456789abcdef","spanId":"0123456789abcdef","name":"verify-span","kind":1,"startTimeUnixNano":str(ns-1000000000),"endTimeUnixNano":str(ns)}]}]}]}
for k,v in [('traces',traces)]: open('/tmp/b162-verify-'+k+'.json','w').write(json.dumps(v))
PY
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H "Authorization: Bearer $TOK" --data-binary @/tmp/b162-verify-traces.json http://split.local/v1/traces)
ck "$C" 200 "OTLP /v1/traces 返回 200"
HIT=0
for i in $(seq 1 10); do
  NOW=$(date +%s); START=$((NOW-3600))
  curl -s -H "X-API-Key: $KEY" "http://split.local/api/v2/tempo/api/search?tags=service.name%3D$M&start=$START&end=$NOW&limit=5" | grep -q "$M" && { HIT=1; break; }
  sleep 3
done
ck "$HIT" 1 "Tempo 兼容 API 查到真实 marker"

echo "=== 自监控全链路 trace 串联 ==="
for cm in otel-collector-config otel-controller-config otel-query-api-config otel-writer-config; do
  ck "$(kubectl get configmap "$cm" -o jsonpath='{.data.config\.yaml}' | grep -c 'propagators: \[tracecontext\]')" 1 "$cm 启用 W3C propagator"
done
TID=$(python3 -I -c 'import secrets;print(secrets.token_hex(16))')
SID=$(python3 -I -c 'import secrets;print(secrets.token_hex(8))')
ck "$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $KEY" -H "traceparent: 00-$TID-$SID-01" http://split.local/api/v2/observability/traces/services)" 200 "带 traceparent 的走查询桥业务 API 200"
LINK=0
for i in $(seq 1 10); do
  D=$(curl -s -H "X-API-Key: $KEY" "http://collector.local/api/v2/observability/traces/$TID")
  LINK=$(python3 -I -c '
import json,sys
try: d=json.load(sys.stdin)
except Exception: print(0); raise SystemExit
sp=d.get("spans") or []
svc={x.get("serviceName") for x in sp}
print(1 if d.get("traceId")==sys.argv[1] and {"controller","query-api"} <= svc and any(x.get("parentSpanId") for x in sp) else 0)
' "$TID" <<< "$D")
  [ "$LINK" = 1 ] && break
  sleep 3
done
ck "$LINK" 1 "一条 trace 串联 controller 与 query-api 且带父子链"

ck "$(kubectl exec deploy/controller -- curl -s --max-time 8 http://query-api:8090/internal/v1/routing | grep -c '\"metric\":\"victoriametrics\"')" 1 "中性契约暴露真实 metric 存储路由"
ck "$(kubectl exec deploy/controller -- curl -s --max-time 8 http://query-api:8090/internal/v1/routing | grep -c '\"trace\":\"elasticsearch\"')" 1 "中性契约暴露真实 trace 存储路由"

echo "=== 存储路由与存储查询 Span ==="
RTID=$(python3 -I -c 'import secrets;print(secrets.token_hex(16))')
RSID=$(python3 -I -c 'import secrets;print(secrets.token_hex(8))')
NOW=$(date +%s)
RBAD=0
for U in 'http://split.local/api/v2/observability/traces/services' "http://split.local/api/v2/observability/metrics/names?start=$((NOW-3600))&end=$NOW"; do
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $KEY" -H "traceparent: 00-$RTID-$RSID-01" "$U")" = 200 ] || RBAD=1
done
ck "$RBAD" 0 "trace/metric 两条真实查询均 200"
ROK=0
for i in $(seq 1 15); do
  sleep 3
  curl -s -H "X-API-Key: $KEY" "http://collector.local/api/v2/observability/traces/$RTID" > /tmp/b181-verify-routing.json
  ROK=$(python3 -I -c '
import json,sys
try: d=json.load(sys.stdin)
except Exception: print(0); raise SystemExit
sp=d.get("spans") or []
ids={s.get("spanId") for s in sp}
def attrs(s): return {a["key"]:str(list(a["value"].values())[0]) for a in (s.get("attributes") or [])}
routes=[s for s in sp if s.get("name","").startswith("storage route") and attrs(s).get("storage.route_backend") in ("elasticsearch","victoriametrics")]
es=[s for s in sp if s.get("name")=="elasticsearch.search" and s.get("kind")=="SPAN_KIND_CLIENT"]
vm=[s for s in sp if s.get("name")=="victoriametrics.query" and s.get("kind")=="SPAN_KIND_CLIENT"]
linked=all(s.get("parentSpanId") in ids for s in routes+es+vm)
print(1 if d.get("traceId")==sys.argv[1] and routes and es and vm and linked else 0)
' "$RTID" < /tmp/b181-verify-routing.json)
  [ "$ROK" = 1 ] && break
done
ck "$ROK" 1 "一条 trace 含 ES/VM 路由 span 与两类存储 CLIENT span（父子链完整）"

echo "=== W3C 传播贯通 OTLP ingest 且业务数据口径不变 ==="
ITID=$(python3 -I -c 'import secrets;print(secrets.token_hex(16))')
IROOT=$(python3 -I -c 'import secrets;print(secrets.token_hex(8))')
ISID=$(python3 -I -c 'import secrets;print(secrets.token_hex(8))')
IM="ingest-verify-$(date +%s)"
python3 -I - "$ITID" "$IROOT" "$ISID" "$IM" <<'PY'
import json,sys,time
tid,root,sid,m=sys.argv[1:5]; ns=int(time.time()*1e9)
res=[{"key":"service.name","value":{"stringValue":m}}]
traces={"resourceSpans":[{"resource":{"attributes":res},"scopeSpans":[{"spans":[{"traceId":tid,"spanId":sid,"parentSpanId":root,"name":"verify-ingest-span","kind":1,"startTimeUnixNano":str(ns-1000000000),"endTimeUnixNano":str(ns)}]}]}]}
open('/tmp/b178-verify-ingest.json','w').write(json.dumps(traces))
PY
ck "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H "Authorization: Bearer $TOK" -H "traceparent: 00-$ITID-$IROOT-01" --data-binary @/tmp/b178-verify-ingest.json http://split.local/v1/traces)" 200 "带 traceparent 的 OTLP /v1/traces 返回 200"
IHIT=0
for i in $(seq 1 15); do
  sleep 3
  curl -s -H "X-API-Key: $KEY" "http://collector.local/api/v2/observability/traces/$ITID" > /tmp/b178-verify-ingest-detail.json
  IHIT=$(python3 -I -c '
import json,sys
try: d=json.load(sys.stdin)
except Exception: print(0); raise SystemExit
tid,root,sid,m=sys.argv[1:5]
sp=d.get("spans") or []
biz=[s for s in sp if s.get("serviceName")==m]
coll=[s for s in sp if s.get("serviceName")=="collector" and s.get("parentSpanId")==root]
print(1 if d.get("traceId")==tid and biz and biz[0].get("spanId")==sid and biz[0].get("parentSpanId")==root and coll else 0)
' "$ITID" "$IROOT" "$ISID" "$IM" < /tmp/b178-verify-ingest-detail.json)
  [ "$IHIT" = 1 ] && break
  sleep 3
done
ck "$IHIT" 1 "业务 span 与 collector ingest span 同一 trace，业务 spanId/parent 不变"

echo "=== WebSocket 反代 ==="
# 只验证 console→controller 的 Upgrade 101，不发完整终端协议参数：
# 不带 method 的握手会由 arthas_tunnel 在 Upgrade 成功后先打
# "WebSocket missing method parameter" warn、再以 close 2000 关闭。
# 这是本探针的预期噪声，不是鉴权/连接故障；真实终端会带
# method=connectArthas&id=...，日志是 "WebSocket connection established"。
WST=$(curl -s -X POST -H "X-API-Key: $KEY" -H 'Content-Type: application/json' -d '{"purpose":"arthas_terminal"}' http://split.local/api/v2/auth/ws-token | python3 -I -c 'import json,sys;print(json.load(sys.stdin).get("token",""))')
WS=$(curl -s -o /dev/null -w '%{http_code}' --include --max-time 8 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "http://split.local/api/v2/arthas/ws?token=$WST")
ck "$WS" 101 "console 反代 WebSocket 101"
echo "VERIFY_SUMMARY pass=$PASS fail=$FAIL"
[ "$FAIL" -eq 0 ]
