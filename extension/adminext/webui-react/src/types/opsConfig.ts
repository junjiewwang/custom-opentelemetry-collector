/** Ops Config 页面的后端契约类型（原先内联在页面里）。 */

export interface SchemaEntry {
  key: string;
  description: string;
  value_type: string;
}

export interface OpsConfigView {
  revision: number;
  configs: Record<string, string>;
  schema: SchemaEntry[];
}

export interface AuditEntry {
  key: string;
  old_value?: string;
  new_value?: string;
  operator?: string;
  revision: number;
  timestamp: number;
}

import type { StatusTone } from '@/lib/statusTone';

/** 编辑态的语义化状态；样式由 statusToneBg 按 tone 映射，不把类名当数据传。 */
export type EntryStatus = {
  label: string;
  tone: StatusTone;
};
