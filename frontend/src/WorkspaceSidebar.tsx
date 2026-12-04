import React, { useEffect, useRef } from "react";
import {
  Activity,
  Bell,
  ChevronDown,
  Code2,
  Compass,
  FileText,
  Layers,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

type Obj = Record<string, any>;

const navGroups: Array<{
  label: string;
  items: Array<[string, string]>;
}> = [
  {
    label: "开始",
    items: [["system", "系统说明"]],
  },
  {
    label: "工作台",
    items: [
      ["tasks", "自动化任务"],
      ["runs", "运行记录"],
    ],
  },
  {
    label: "资产与编排",
    items: [
      ["skills", "Skill 库"],
      ["cards", "卡片设计"],
    ],
  },
  {
    label: "连接与环境",
    items: [
      ["targets", "通知渠道"],
      ["settings", "工作区与引擎"],
    ],
  },
];

const pageIcons: Obj = {
  system: Compass,
  tasks: Activity,
  runs: FileText,
  skills: Layers,
  cards: Code2,
  targets: Bell,
  settings: Settings,
};

export function WorkspaceSidebar({
  page,
  username,
  settings,
  collapsed,
  onToggleCollapse,
  onNavigate,
  onLogout,
}: {
  page: string;
  username: string;
  settings: Obj;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}) {
  const account = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (account.current?.open && !account.current.contains(event.target as Node)) {
        account.current.open = false;
      }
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
    <aside
      className={"workspace-sidebar" + (collapsed ? " collapsed" : "")}
      aria-label="主侧边栏"
    >
      <div className="sidebar-top">
        <button
          className="workspace-brand"
          onClick={() => navigate("tasks")}
          aria-label="SkillPilot 自动化任务"
          title="SkillPilot 自动化任务"
        >
          <span className="workspace-brand-mark">
            <Sparkles size={19} />
          </span>
          {!collapsed && <span>SkillPilot</span>}
        </button>
        <button
          className="sidebar-collapse-btn"
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
          title={collapsed ? "展开侧边栏" : "收起侧边栏"}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </div>

      <nav className="workspace-navigation" aria-label="工作台导航">
        {navGroups.map((group) => (
          <div className="sidebar-group" key={group.label}>
            {!collapsed && <div className="sidebar-group-label">{group.label}</div>}
            {group.items.map(([id, label]) => {
              const Icon = pageIcons[id];
              return (
                <button
                  key={id}
                  className={page === id ? "active" : ""}
                  aria-current={page === id ? "page" : undefined}
                  aria-label={label}
                  title={label}
                  onClick={() => navigate(id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  {!collapsed && <span>{label}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar-footer">
        <details className="workspace-account" ref={account}>
          <summary
            aria-label={`当前登录账号：${username || "—"}`}
            title={username || "—"}
          >
            <span className="workspace-avatar">
              {(username || "?").slice(0, 2).toUpperCase()}
            </span>
            {!collapsed && (
              <>
                <span className="workspace-account-name">{username || "—"}</span>
                <ChevronDown size={13} />
              </>
            )}
          </summary>
          <div className="workspace-account-menu">
            <div className="workspace-account-identity">
              <ShieldCheck size={15} />
              <span>
                工作台账号<strong>{username || "—"}</strong>
              </span>
            </div>
            <div className="workspace-service">
              <span
                className={"service-dot " + (settings.runtime?.ready ? "on" : "")}
              />
              {settings.runtime?.ready ? "服务运行中" : "正在检查服务"}
              <small>v{settings.version || "0.1.0"}</small>
            </div>
            <button onClick={onLogout}>
              <LogOut size={15} />
              退出登录
            </button>
          </div>
        </details>
      </div>
    </aside>
  );
}
