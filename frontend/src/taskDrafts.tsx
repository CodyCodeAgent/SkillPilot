import React from "react";
import { ArrowLeft } from "lucide-react";
import { Obj } from "./ui";

const prefix = "skillpilot:task-draft:";
export function readTaskDraft(key?: string | null) {
  if (!key || !/^[a-zA-Z0-9_-]{1,100}$/.test(key)) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(prefix + key) || "null");
    if (!value?.task?.definition || Date.now() - value.savedAt > 86400000) return null;
    return { ...value.task, _draftKey: key, _step: value.step ?? 2 };
  } catch { return null; }
}
export function rememberTaskDraft(key: string, task: Obj, step: number) {
  sessionStorage.setItem(prefix + key, JSON.stringify({ task, step, savedAt: Date.now() }));
}
export function clearTaskDraft(key: string) {
  sessionStorage.removeItem(prefix + key);
}
export function currentCardTaskDraft() {
  const key = new URLSearchParams(window.location.hash.split("?")[1] || "").get("task_draft");
  return readTaskDraft(key);
}
export function checkTaskCard(skill: string, mode: "design" | "template", supportsMention = false) {
  const task = currentCardTaskDraft();
  const action = task?.definition.actions.find((item: Obj) => item.target_id);
  if (!action || task?.definition.skill_name !== skill) {
    throw new Error("任务草稿已失效、没有通知目标，或所选 Skill 与任务不一致。请返回任务检查配置。");
  }
  if (mode === "template" && action.watch_rules?.length && !supportsMention) {
    throw new Error("当前任务含关注规则。请先为模板配置提及变量，再用于任务。");
  }
  return { task: task!, action };
}
export function applyCardToTaskDraft(mode: "design" | "template", saved: Obj) {
  const { task, action } = checkTaskCard(saved.skill_name, mode, !!saved.spec?.mention_var);
  const ref = { id: saved.id, revision: saved.revision };
  const definition = {
    ...task.definition,
    actions: task.definition.actions.map((item: Obj) => item === action ? {
      ...item,
      card_mode: mode,
      card_design_ref: mode === "design" ? ref : null,
      card_template_ref: mode === "template" ? ref : null,
    } : item),
  };
  rememberTaskDraft(task._draftKey, { ...task, definition, _appliedCard: saved.name }, 2);
  window.location.hash = "tasks?task_draft=" + encodeURIComponent(task._draftKey);
}
export function TaskReturnLink({ dirty = false }: { dirty?: boolean }) {
  const key = new URLSearchParams(window.location.hash.split("?")[1] || "").get("task_draft");
  const task = readTaskDraft(key);
  if (!task) return null;
  return <a className="task-return-link" href={"/#tasks?task_draft=" + encodeURIComponent(key!)} onClick={event => {
    if (dirty && !window.confirm("卡片设计尚未保存，仍返回任务草稿？")) event.preventDefault();
  }}><ArrowLeft size={15} />返回编辑「{task.definition.name || "新任务"}」<span>任务草稿已保留</span></a>;
}
