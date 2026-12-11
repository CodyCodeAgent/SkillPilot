import React, { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Bot, Loader2, X } from "lucide-react";

export type Obj = Record<string, any>;

export const toolNames: Obj = {
  read_file: "读取文件",
  list_directory: "查看目录",
  glob: "查找文件",
  grep: "搜索内容",
  exec_command: "执行 CLI / 脚本",
  read_skill: "加载 Skill",
  list_skills: "查看 Skill",
  webfetch: "访问网页",
  mcp_call: "调用 MCP",
  mcp_list_tools: "查看 MCP 工具",
};

export const short = (s: string) => s.slice(0, 8);

export function UiSelect({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={["ui-select", className].filter(Boolean).join(" ")} />;
}

export function UiCheckbox(props: Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">) {
  return <input {...props} type="checkbox" />;
}

export function UiSwitch({ checked, label, className, onChange }: {
  checked: boolean;
  label: string;
  className?: string;
  onChange: (checked: boolean) => void;
}) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label}
    className={`${className || "watch-rule-switch"}${checked ? " on" : ""}`}
    onClick={() => onChange(!checked)}><span /></button>;
}

export function UiBadge({ children, tone = "neutral", className }: {
  children: React.ReactNode;
  tone?: "neutral" | "success" | "attention" | "danger" | "info";
  className?: string;
}) {
  return <span className={`ui-badge ${tone}${className ? ` ${className}` : ""}`}>{children}</span>;
}

export function Button({ children, loading = false, ...props }: any) {
  return (
    <button {...props} disabled={props.disabled || loading}>
      {loading ? <Loader2 size={16} className="spin" /> : null}
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: any) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {React.isValidElement(children)
        ? React.cloneElement(children as React.ReactElement<any>, {
            id,
            "aria-describedby": hint ? id + "-hint" : undefined,
          })
        : children}
      {hint && <small id={id + "-hint"}>{hint}</small>}
    </div>
  );
}

export function Empty({ icon: Icon = Bot, title, children, action }: any) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon size={27} />
      </span>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function Modal({ title, children, onClose, wide = false, footer, className = "", overlayClassName = "", headerActions, portal = false }: any) {
  const root = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const f = (e: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs[dialogs.length - 1] !== root.current) return;
      if (e.key === "Escape") close.current();
      if (e.key === "Tab" && root.current) {
        const nodes = Array.from(
          root.current.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),select,textarea,a[href],summary",
          ),
        ).filter((x) => x.offsetParent !== null);
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", f);
    if (!root.current?.contains(document.activeElement))
      root.current?.querySelector<HTMLElement>("input,button")?.focus();
    return () => {
      document.removeEventListener("keydown", f);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  const content = (
    <div
      className={"overlay " + overlayClassName}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={root}
        className={"modal " + (wide ? "wide" : "") + " " + className}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          {headerActions ? <div className="modal-header-actions">{headerActions}</div> : <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>
            <X size={20} />
          </button>}
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </section>
    </div>
  );
  return portal ? createPortal(content, document.body) : content;
}
