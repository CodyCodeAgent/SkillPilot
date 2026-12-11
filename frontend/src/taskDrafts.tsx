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
export function TaskReturnLink({ dirty = false }: { dirty?: boolean }) {
  const key = new URLSearchParams(window.location.hash.split("?")[1] || "").get("task_draft");
  const task = readTaskDraft(key);
  if (!task) return null;
  return <a className="task-return-link" href={"/#tasks?task_draft=" + encodeURIComponent(key!)} onClick={event => {
    if (dirty && !window.confirm("卡片设计尚未保存，仍返回任务草稿？")) event.preventDefault();
  }}><ArrowLeft size={15} />返回编辑「{task.definition.name || "新任务"}」<span>任务草稿已保留</span></a>;
}
