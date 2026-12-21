#!/usr/bin/env bash
# 组件化拓扑部署入口：ConfigMap → Kafka/topic → 6 个组件 → Ingress
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bash "$HERE/render-configmaps.sh"
kubectl apply -f "$HERE/kafka.yaml"
kubectl rollout status deployment/kafka --timeout=180s
kubectl delete job kafka-topics --ignore-not-found=true --wait=true
kubectl apply -f "$HERE/kafka-topics.yaml"
# topic 必须先按预期分区数建好，再启动组件；否则 exporter 会抢先自动建 1 分区 topic。
kubectl wait --for=condition=complete job/kafka-topics --timeout=180s
for f in collector writer query-api controller console ingress; do
  kubectl apply -f "$HERE/$f.yaml"
done
for d in otel-collector otel-writer query-api controller console; do
  kubectl rollout status "deployment/$d" --timeout=180s
done
kubectl get ingress otel-four-components -o wide
