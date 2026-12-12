/** 状态语义；数据层只描述状态，样式映射集中在本文件。 */
export type StatusTone = 'neutral' | 'blue' | 'amber' | 'green';

/** 语义状态 → 背景色类名，供状态轨道、统计色点等复用。 */
export const statusToneBg: Record<StatusTone, string> = {
  neutral: 'bg-line-strong',
  blue: 'bg-primary-600',
  amber: 'bg-warning-500',
  green: 'bg-success-500',
};
