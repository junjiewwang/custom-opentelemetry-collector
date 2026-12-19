/**
 * 实例 PID 的唯一读取口径。
 *
 * 后端 `controlplaneext/agentregistry.AgentInfo` 没有 pid 字段；网关把
 * 身份里的 `GetProcessId()` 写成 metadata 的 `process.pid`
 * （receiver/agentgatewayreceiver/controlplane_convert.go）。
 * 两处实例界面都走这里，避免一张卡片显示 `-`、另一张显示 `?`。
 * 若将来后端补上显式 pid 字段，优先用显式字段，其余仍回退 metadata。
 */

export interface InstancePid {
  value: string;
  source: 'field' | 'metadata' | 'none';
}

export function resolveInstancePid(instance: {
  pid?: number | null;
  labels?: Record<string, string> | null;
}): InstancePid {
  const direct = instance.pid;
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
    return { value: String(direct), source: 'field' };
  }
  const fromLabel = instance.labels?.['process.pid']?.trim() ?? '';
  if (/^\d+$/.test(fromLabel) && Number(fromLabel) > 0) {
    return { value: fromLabel, source: 'metadata' };
  }
  return { value: '', source: 'none' };
}
