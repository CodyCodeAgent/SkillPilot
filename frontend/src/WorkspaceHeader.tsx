import React, { useEffect, useRef } from "react";
import {
  Activity, Bell, BookOpen, ChevronDown, Code2, FileText, Folder,
  LogOut, Settings, ShieldCheck, Sparkles,
} from "lucide-react";

type Obj = Record<string, any>;
const navigation = [
  ["tasks", "自动化任务"], ["skills", "Skill 库"], ["runs", "运行记录"],
  ["targets", "通知渠道"], ["cards", "卡片设计"],
  ["settings", "工作区与引擎"], ["system", "系统说明"],
];
const pageIcons: Obj = {
  tasks: Activity, skills: BookOpen, runs: FileText,
  targets: Bell, cards: Code2, settings: Settings, system: BookOpen
};

export function WorkspaceHeader({ page, username, settings, onNavigate, onLogout }: {
  page: string; username: string; settings: Obj;
  onNavigate: (page: string) => void; onLogout: () => void;
}) {
  const account = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (account.current?.open && !account.current.contains(event.target as Node)) account.current.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && account.current?.open) {
        account.current.open = false;
        account.current.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  function navigate(value: string) {
    if (account.current) account.current.open = false;
    onNavigate(value);
  }
  return (
    <header className="workspace-header">
      <button className="workspace-brand" onClick={() => navigate("tasks")} aria-label="SkillPilot 自动化任务">
        <span className="workspace-brand-mark"><Sparkles size={19} /></span>
        <span>SkillPilot</span>
      </button>
      <button className="workspace-location" onClick={() => navigate("settings")}
        title={settings.default_workspace || "管理工作区"}>
        <Folder size={14} /><span>本机工作区</span>
      </button>
      <nav className="workspace-navigation" aria-label="工作台导航">
        {navigation.map(([id, label]) => {
          const Icon = pageIcons[id];
          return <button key={id} className={page === id ? "active" : ""}
            aria-current={page === id ? "page" : undefined} onClick={() => navigate(id)}>
            <Icon size={15} /><span>{label}</span>
          </button>;
        })}
      </nav>
      <details className="workspace-account" ref={account}>
        <summary aria-label={`当前登录账号：${username || "—"}`}>
          <span className="workspace-avatar">{(username || "?").slice(0, 2).toUpperCase()}</span>
          <span>{username || "—"}</span><ChevronDown size={13} />
        </summary>
        <div className="workspace-account-menu">
          <div className="workspace-account-identity"><ShieldCheck size={15} />
            <span>工作台账号<strong>{username || "—"}</strong></span>
          </div>
          <div className="workspace-service"><span className={"service-dot " + (settings.runtime?.ready ? "on" : "")} />
            {settings.runtime?.ready ? "服务运行中" : "正在检查服务"}<small>v{settings.version || "0.1.0"}</small>
          </div>
          <button onClick={onLogout}><LogOut size={15} />退出登录</button>
        </div>
      </details>
    </header>
  );
}
