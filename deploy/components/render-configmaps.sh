#!/usr/bin/env bash
# 把 gitignored 的渲染配置写入 ConfigMap；只打印文件名，不打印配置内容。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BUILD="$ROOT/config/build/components"
for role in collector writer query-api controller; do
  f="$BUILD/$role.yaml"
  if [[ ! -f "$f" ]]; then
    echo "缺少渲染配置: $role.yaml（先运行 template-render）" >&2
    exit 1
  fi
  if grep -qE '\[\[|\]\]|<no value>' "$f"; then
    echo "渲染不完整: $role.yaml" >&2
    exit 1
  fi
  python3 -I -c 'import sys,yaml; yaml.safe_load(open(sys.argv[1]))' "$f"
  kubectl create configmap "otel-$role-config" --from-file="config.yaml=$f" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  echo "configmap otel-$role-config ready ($role.yaml)"
done
