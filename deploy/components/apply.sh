#!/usr/bin/env bash
# 组件化拓扑部署入口：ConfigMap → Kafka/topic → 4 个组件 → Ingress
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bash "$HERE/render-configmaps.sh"
kubectl apply -f "$HERE/kafka.yaml"
kubectl rollout status deployment/kafka --timeout=180s
kubectl delete job kafka-topics --ignore-not-found=true --wait=true
kubectl apply -f "$HERE/kafka-topics.yaml"
for f in collector writer query-api console ingress; do
  kubectl apply -f "$HERE/$f.yaml"
done
for d in otel-collector otel-writer query-api console; do
  kubectl rollout status "deployment/$d" --timeout=180s
done
kubectl get ingress otel-four-components -o wide
