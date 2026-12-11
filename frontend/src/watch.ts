import { Obj } from './ui';
export const watchKinds: Obj = { run_status: '运行异常', structured: '结果字段与变化', skill_event: 'Skill 事件', semantic: '语义理解' };
export const watchOps: Obj = { gt: '大于', gte: '大于或等于', lt: '小于', lte: '小于或等于', eq: '等于', ne: '不等于', contains: '包含', exists: '字段存在', not_exists: '字段不存在', increased: '较上次上升', decreased: '较上次下降', changed: '较上次变化', new_items: '较上次新增条目' };
export const deltaOps = ['increased', 'decreased', 'changed', 'new_items'];
export const newWatchId = () => 'watch_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const watchDate = (n?: number) => n ? new Date(n).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—';
export function watchReminderLabel(evaluation: Obj) {
  const names: string[] = evaluation.card_mention_preview?.rule_names || [...new Set<string>((evaluation.rules || []).filter((rule: Obj) => rule.notified_keys?.length && rule.resolved_watchers?.length).map((rule: Obj) => rule.name))];
  const shown = names.slice(0, 2).map(name => name.replace(/[<>\[\]()*_`\r\n&]/g, '').slice(0, 32));
  return '关注提醒' + (shown.length ? '（' + shown.join('、') + (names.length > 2 ? ` 等 ${names.length} 项` : '') + '）' : '');
}
export function watchFromAction(action: Obj = {}) {
  const legacy = action.mention_rules || [];
  const legacyRules = legacy.map((r: Obj) => ({ ...r, kind: 'structured', watcher_mode: 'override', watchers: r.people, cooldown_minutes: 0, explanation: '由旧版条件提醒转换' }));
  const legacyPeople = [...new Map<string, Obj>(legacy.flatMap((r: Obj) => r.people).map((p: Obj) => [p.open_id, p])).values()];
  return JSON.parse(JSON.stringify({ watchers: action.watchers?.length ? action.watchers : legacyPeople,
    watch_rules: action.watch_rules?.length ? action.watch_rules : legacyRules, delivery_mode: action.delivery_mode || 'always_mention_on_hit',
    watch_policy: action.watch_policy || { on_uncertain: 'record_only', default_cooldown_minutes: 60 } }));
}
export function ruleIssue(r: Obj) {
  if (!r.name?.trim()) return '请填写规则名称';
  if (r.kind === 'structured' && (!r.conditions?.length || r.conditions.some((c: Obj) => !/^data(?:\.[\p{L}\p{N}_-]+){1,12}$/u.test(c.path) || ['gt','gte','lt','lte'].includes(c.op) && (typeof c.value !== 'number' || !Number.isFinite(c.value))))) return '请核对结果字段和比较条件';
  if (r.kind === 'run_status' && !r.run_statuses?.length) return '至少选择一个运行状态';
  if (r.kind === 'skill_event' && !r.event_types?.length) return '请指定 Skill 事件类型';
  if (r.kind === 'semantic' && !(r.semantic_criteria || r.nl_prompt || '').trim()) return '请描述语义判断条件';
  if (r.watcher_mode === 'override' && !r.watchers?.length) return '请为此规则选择关注人';
  if (!Number.isInteger(r.cooldown_minutes) || r.cooldown_minutes < 0 || r.cooldown_minutes > 10080) return '冷却时长应为 0 至 10080 分钟';
  return '';
}
export function watchIssue(value: Obj) {
  if ((value.watch_rules || []).length > 12) return '最多配置 12 条关注规则';
  for (const rule of value.watch_rules || []) { const problem = ruleIssue(rule); if (problem) return `${rule.name || '关注规则'}：${problem}`; }
  if (value.watch_rules?.some((r: Obj) => r.enabled && r.watcher_mode === 'inherit') && !value.watchers?.length) return '请先选择任务默认关注人';
  const people = [...(value.watchers || []), ...(value.watch_rules || []).flatMap((r: Obj) => r.watchers || [])];
  if (new Set(people.map((p: Obj) => p.open_id)).size > 20) return '同一通知最多选择 20 位关注人';
  return '';
}
export function explainRule(r: Obj) {
  if (r.kind === 'run_status') return '运行状态为 ' + (r.run_statuses || []).map((s: string) => ({ failed: '失败', timeout: '超时', cancelled: '取消' } as Obj)[s]).join(' 或 ') + (r.run_statuses?.includes('cancelled') ? '' : '；手动取消默认不提醒');
  if (r.kind === 'skill_event') return 'Skill 产生事件：' + (r.event_types || []).join('、');
  if (r.kind === 'semantic') return r.semantic_criteria || r.nl_prompt || '基于结果文本进行语义判断';
  return (r.conditions || []).map((c: Obj) => `${c.path} ${watchOps[c.op] || c.op}${deltaOps.includes(c.op) ? '（自动对比正式基线）' : ['exists','not_exists'].includes(c.op) ? '' : ' ' + JSON.stringify(c.value)}`).join(r.match === 'any' ? ' 或 ' : ' 且 ');
}
