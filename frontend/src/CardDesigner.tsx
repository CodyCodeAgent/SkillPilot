import React, { useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  LayoutGrid,
  ListTree,
  Minus,
  Settings2,
  MessageSquare,
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  Copy,
  Download,
  Layers3,
  Loader2,
  Plus,
  Save,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { destinationLabel } from "./FeishuChannel";
import { CardRefinement } from "./CardRefinement";
import { CardTemplateStudio } from "./CardTemplateStudio";
import { applyCardToTaskDraft, checkTaskCard, currentCardTaskDraft, TaskReturnLink } from "./taskDrafts";
import { UiSelect, UiCheckbox, Modal } from "./ui";

type Obj = Record<string, any>;
type Request = (
  path: string,
  method?: string,
  body?: any,
  headers?: Obj,
) => Promise<any>;
function canonicalSpec(value: Obj) {
  return JSON.stringify(value, (_, entry) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(
        Object.keys(entry)
          .sort()
          .map((key) => [key, entry[key]]),
      )
      : entry,
  );
}
const themes: Obj = {
  auto: "按业务状态",
  blue: "蓝色",
  turquoise: "青绿",
  purple: "紫色",
  green: "绿色",
  orange: "橙色",
  red: "红色",
  grey: "灰色",
};
const kinds: Obj = {
  text: "摘要文本",
  facts: "信息分组",
  table: "数据表格",
  bar: "条形图",
  line: "趋势图",
  funnel: "阶段漏斗",
};
const tones: Obj = {
  blue: "蓝色",
  neutral: "中性",
  warning: "提醒",
  danger: "异常",
  success: "正常",
};

function Field({ label, hint, children }: any) {
  const id = useId();
  return (
    <div className="card-control">
      <label htmlFor={id}>{label}</label>
      {React.Children.map(children, (child) =>
        React.isValidElement(child) &&
          ["input", "select", "textarea"].includes(String(child.type))
          ? React.cloneElement(child as React.ReactElement<any>, {
            id,
            "aria-label": label,
          })
          : child,
      )}
      {hint && <small>{hint}</small>}
    </div>
  );
}

function ChartPreview({ block }: { block: Obj }) {
  const points: Obj[] = block.points || [];
  if (!points.length) return null;
  if (block.kind === "bar") {
    const minimum = Math.min(0, ...points.map((p) => p.value));
    const maximum = Math.max(0, ...points.map((p) => p.value));
    const range = maximum - minimum || 1;
    return (
      <div className="card-bars">
        {points.map((point, index) => (
          <div key={index}>
            <span>{point.label}</span>
            <div style={{ position: "relative" }}>
              <b
                className="card-bar-zero"
                style={{ left: `${(-minimum / range) * 100}%` }}
              />
              <i
                style={{
                  position: "absolute",
                  left: `${((Math.min(point.value, 0) - minimum) / range) * 100}%`,
                  width: `${(Math.abs(point.value) / range) * 100}%`,
                }}
              />
            </div>
            <strong>
              {point.value}
              {block.unit}
            </strong>
          </div>
        ))}
      </div>
    );
  }
  if (block.kind === "funnel") {
    const maximum = Math.max(...points.map((p) => p.value), 1);
    return (
      <div className="card-funnel">
        {points.map((point, index) => (
          <div key={index}>
            <span>{point.label}</span>
            <i
              style={{
                width: `${Math.max(4, (point.value / maximum) * 100)}%`,
              }}
            >
              <strong>
                {point.value}
                {block.unit}
              </strong>
            </i>
          </div>
        ))}
      </div>
    );
  }
  const min = Math.min(0, ...points.map((p) => p.value)),
    max = Math.max(...points.map((p) => p.value), min + 1);
  const xy = points.map((point, index) => [
    30 + (index * 500) / Math.max(1, points.length - 1),
    160 - ((point.value - min) / (max - min)) * 130,
  ]);
  return (
    <svg
      className="card-line"
      viewBox="0 0 560 205"
      role="img"
      aria-label={block.title || "趋势图"}
    >
      <line x1="30" y1="165" x2="535" y2="165" stroke="#dce3ee" />
      <polyline
        points={xy.map((p) => p.join(",")).join(" ")}
        fill="none"
        stroke="#4166e8"
        strokeWidth="3"
      />
      {xy.map((point, index) => (
        <g key={index}>
          <circle cx={point[0]} cy={point[1]} r="4" fill="#4166e8" />
          <text
            x={point[0]}
            y={Math.max(15, point[1] - 10)}
            textAnchor="middle"
          >
            {points[index].value}
          </text>
          {(index === 0 ||
            index === points.length - 1 ||
            points.length < 6) && (
              <text x={point[0]} y="190" textAnchor="middle">
                {String(points[index].label).slice(0, 12)}
              </text>
            )}
        </g>
      ))}
    </svg>
  );
}

export function CardPreview({
  view,
  compact = false,
}: {
  view: Obj;
  compact?: boolean;
}) {
  if (!view) return null;
  function content(block: Obj) {
    if (block.notice)
      return <p className="card-preview-notice">{block.notice}</p>;
    if (block.kind === "text")
      return (
        <div className="card-preview-markdown">
          <ReactMarkdown>{block.text || "暂无内容"}</ReactMarkdown>
        </div>
      );
    if (block.kind === "facts")
      return (
        <dl className="card-facts">
          {(block.facts || []).map((fact: Obj, index: number) => (
            <div key={index}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      );
    if (block.kind === "table")
      return (
        <div className="card-table-scroll">
          <table>
            <thead>
              <tr>
                {(block.columns || []).map((col: Obj) => (
                  <th key={col.key}>{col.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(block.rows || []).map((row: Obj, index: number) => (
                <tr key={index}>
                  {(block.columns || []).map((col: Obj) => (
                    <td key={col.key}>{row[col.key]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    return <ChartPreview block={block} />;
  }
  return (
    <article
      className={`feishu-preview theme-${view.theme} ${compact ? "compact" : ""}`}
      aria-label="飞书卡片预览"
    >
      <header>
        <div>
          <strong>{view.title}</strong>
          <span className={`card-business-state ${view.severity}`}>
            {
              (
                {
                  warning: "需关注",
                  danger: "异常",
                  success: "正常",
                  info: "简报",
                  neutral: "简报",
                } as Obj
              )[view.severity]
            }
          </span>
        </div>
        {view.subtitle && <p>数据截至 {view.subtitle}</p>}
      </header>
      <div className="feishu-preview-body">
        {!!view.metrics?.length && (
          <div
            className="card-kpis"
            style={{
              gridTemplateColumns: `repeat(${view.columns},minmax(0,1fr))`,
            }}
          >
            {view.metrics.map((metric: Obj, index: number) => (
              <div
                className={`card-kpi tone-${metric.tone} ${metric.missing ? "missing" : ""}`}
                key={index}
              >
                <strong>
                  {metric.value}
                  <small>{!metric.missing && metric.unit}</small>
                </strong>
                <span>{metric.label}</span>
                {metric.scope && <p>{metric.scope}</p>}
              </div>
            ))}
          </div>
        )}
        {(view.blocks || []).map((block: Obj) =>
          block.collapsed ? (
            <details className="card-preview-block" key={block.id}>
              <summary>{block.title || "详情"}</summary>
              {content(block)}
              {block.scope && <p className="card-scope">{block.scope}</p>}
            </details>
          ) : (
            <section className="card-preview-block" key={block.id}>
              {block.title && <h3>{block.title}</h3>}
              {content(block)}
              {block.scope && <p className="card-scope">{block.scope}</p>}
            </section>
          ),
        )}
        {!!(view.warnings?.length || view.notices?.length) && (
          <details className="card-data-notes" open>
            <summary>数据与口径提示</summary>
            <ul>
              {[...(view.warnings || []), ...(view.notices || [])].map(
                (text: string, index: number) => (
                  <li key={index}>{text}</li>
                ),
              )}
            </ul>
          </details>
        )}
        {!!view.buttons?.length && (
          <div className="card-preview-buttons">
            {view.buttons.map((button: Obj, index: number) => (
              <a href={button.url} key={index} target="_blank" rel="noreferrer">
                {button.label}
              </a>
            ))}
          </div>
        )}
        <footer>
          {view.task_name && <span>任务：{view.task_name}</span>}
          <span>
            {view.status === "completed" ? "Agent 执行完成" : "设计预览"}
          </span>
          {view.run_id && <span>运行编号：{view.run_id}</span>}
        </footer>
      </div>
    </article>
  );
}

export function CardDesigner({
  request,
  skills,
  targets,
  tasks = [],
  onSaved,
}: {
  request: Request;
  skills: Obj[];
  targets: Obj[];
  tasks?: Obj[];
  onSaved?: () => void;
}) {
  const [mode, setMode] = useState<"local" | "template">(() =>
    new URLSearchParams(window.location.hash.split("?")[1] || "").get("mode") === "template" ? "template" : "local",
  );
  const [skillName, setSkillName] = useState("");
  const [designs, setDesigns] = useState<Obj[]>([]);
  const [sources, setSources] = useState<Obj[]>([]);
  const [source, setSource] = useState("");
  const [sample, setSample] = useState(
    '{"title":"卡片示例","body":"","data":{}}',
  );
  const [design, setDesign] = useState<Obj | null>(null);
  const [spec, setSpec] = useState<Obj | null>(null);
  const [name, setName] = useState("");
  const [asDefault, setAsDefault] = useState(true);
  const [preview, setPreview] = useState<Obj | null>(null);
  const [tab, setTab] = useState("outline");
  const [busy, setBusy] = useState("");
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeKind, setNoticeKind] = useState("success");
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState("");
  const [jsonPending, setJsonPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [comparisonSpec, setComparisonSpec] = useState<Obj | null>(null);
  const [comparisonBefore, setComparisonBefore] = useState<Obj | null>(null);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [comparisonBusy, setComparisonBusy] = useState(false);
  const [comparisonError, setComparisonError] = useState("");
  const [impactOpen, setImpactOpen] = useState(false);
  const [refineUndo, setRefineUndo] = useState<Obj[]>([]);
  const [testTarget, setTestTarget] = useState("");
  const [testFeedback, setTestFeedback] = useState<Obj | null>(null);
  const [confirmTest, setConfirmTest] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [zoom, setZoom] = useState(100);
  const previewScroll = useRef<HTMLDivElement>(null);
  const [previewPosition, setPreviewPosition] = useState({ overflow: false, percent: 0 });
  function syncPreviewPosition() {
    const node = previewScroll.current;
    if (!node) return;
    const distance = node.scrollHeight - node.clientHeight;
    const value = { overflow: distance > 3, percent: distance > 3 ? Math.round(node.scrollTop / distance * 100) : 0 };
    setPreviewPosition((previous) => previous.overflow === value.overflow && previous.percent === value.percent ? previous : value);
  }
  useEffect(() => {
    const node = previewScroll.current;
    if (!node) return;
    syncPreviewPosition();
    const observer = new ResizeObserver(syncPreviewPosition);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [preview?.view, zoom]);
  const initialized = useRef(false);
  const loading = useRef(0);
  const sending = useRef(false);
  const jsonGeneration = useRef(0);
  const jsonTimer = useRef<ReturnType<typeof setTimeout>>();
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirmTest && confirmation.current) {
      confirmation.current.scrollIntoView({
        block: "nearest",
        behavior: "auto",
      });
      confirmation.current
        .querySelector("button")
        ?.focus({ preventScroll: true });
    }
  }, [confirmTest]);

  function cancelJSON() {
    jsonGeneration.current++;
    clearTimeout(jsonTimer.current);
    setJsonPending(false);
  }
  useEffect(
    () => () => {
      jsonGeneration.current++;
      clearTimeout(jsonTimer.current);
    },
    [],
  );

  function sourcePayload(currentSource = source, currentSample = sample) {
    if (currentSource === "sample")
      return { sample_result: JSON.parse(currentSample) };
    return currentSource ? { source_run_id: currentSource } : {};
  }
  function changeSpec(value: Obj, keepUndo = false) {
    if (!dirty && spec) setComparisonSpec(spec);
    setTestFeedback(null);
    if (!keepUndo) setRefineUndo([]);
    cancelJSON();
    setSpec(value);
    setJsonText(JSON.stringify(value, null, 2));
    setJsonError("");
    setDirty(true);
    setNotice("");
  }
  function set(key: string, value: any) {
    if (spec) changeSpec({ ...spec, [key]: value });
  }
  async function loadDesign(id: string, revision?: number) {
    setTestFeedback(null);
    setRefineUndo([]);
    cancelJSON();
    setBusy("load");
    setError("");
    try {
      const value = await request("/cards/designs/" + id + (revision ? `?revision=${revision}` : ""));
      setDesign(value);
      setName(value.name);
      setSpec(value.spec);
      setComparisonSpec(value.spec);
      setJsonText(JSON.stringify(value.spec, null, 2));
      setSample(JSON.stringify(value.sample_result, null, 2));
      setSource(value.source_run_id || "sample");
      setAsDefault(!!value.is_default);
      setJsonError("");
      setDirty(false);
      setNotice("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  async function chooseSkill(value: string, initialDesigns?: Obj[]) {
    setTestFeedback(null);
    setRefineUndo([]);
    cancelJSON();
    const token = ++loading.current;
    setSkillName(value);
    setBusy("load");
    setError("");
    setNotice("");
    setPreview(null);
    setDesign(null);
    setSpec(null);
    setComparisonSpec(null);
    setTab("outline");
    setConfirmTest(false);
    try {
      const available = initialDesigns || designs;
      const data = await request(
        "/cards/sources?skill_name=" + encodeURIComponent(value),
      );
      if (token !== loading.current) return;
      setSources(data.items);
      const task = currentCardTaskDraft();
      const pinned = task?.definition.skill_name === value && task.definition.actions.find((item: Obj) => item.target_id && item.card_mode === "design")?.card_design_ref;
      if (pinned?.id) {
        await loadDesign(pinned.id, pinned.revision);
        return;
      }
      const saved =
        available.find((d) => d.skill_name === value && d.is_default) ||
        available.find((d) => d.skill_name === value);
      if (saved) {
        await loadDesign(saved.id);
        return;
      }
      const selected = data.items[0]?.id || "";
      setSource(selected);
      const generated = await request("/cards/suggest", "POST", {
        skill_name: value,
        ...(selected ? { source_run_id: selected } : {}),
      });
      if (token !== loading.current) return;
      setSpec(generated.spec);
      setComparisonSpec(generated.spec);
      setJsonText(JSON.stringify(generated.spec, null, 2));
      setPreview(generated);
      setName(
        (skills.find((s) => s.name === value)?.manifest.display_name || value) +
        " · 通知卡片",
      );
      setAsDefault(true);
      setDirty(true);
    } catch (e: any) {
      if (token === loading.current) setError(e.message);
    } finally {
      if (token === loading.current) setBusy("");
    }
  }
  useEffect(() => {
    if (initialized.current || !skills.length) return;
    initialized.current = true;
    (async () => {
      try {
        const [saved, allSources] = await Promise.all([
          request("/cards/designs"),
          request("/cards/sources"),
        ]);
        setDesigns(saved.items);
        const requested = new URLSearchParams(
          window.location.hash.split("?")[1] || "",
        ).get("skill");
        const selected =
          (requested && skills.some((s) => s.name === requested)
            ? requested
            : null) ||
          saved.items[0]?.skill_name ||
          allSources.items[0]?.skill_name ||
          skills[0].name;
        await chooseSkill(selected, saved.items);
      } catch (e: any) {
        setError(e.message);
      }
    })();
  }, [skills]);
  useEffect(() => {
    if (!spec || !skillName || busy === "load" || jsonError) {
      setUpdating(false);
      return;
    }
    let active = true;
    setUpdating(true);
    const timer = setTimeout(async () => {
      try {
        const value = await request("/cards/preview", "POST", {
          skill_name: skillName,
          spec,
          ...sourcePayload(),
        });
        if (active) {
          setPreview(value);
          setError("");
        }
      } catch (e: any) {
        if (active)
          setError(
            e instanceof SyntaxError
              ? "样例数据需要有效的结果 JSON。"
              : e.message,
          );
      } finally {
        if (active) setUpdating(false);
      }
    }, 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [spec, skillName, source, sample, busy, jsonError]);
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
  async function suggest() {
    setBusy("suggest");
    setError("");
    try {
      const value = await request("/cards/suggest", "POST", {
        skill_name: skillName,
        ...sourcePayload(),
      });
      changeSpec({
        ...value.spec,
        report_base_url: spec?.report_base_url || "",
      });
      setNoticeKind("success");
      setNotice("已根据 Skill 展示建议和实际结果重新设计，可继续调整。");
    } catch (e: any) {
      setError(e instanceof SyntaxError ? "样例 JSON 无效" : e.message);
    } finally {
      setBusy("");
    }
  }
  async function save(copy = false, apply = false) {
    if (!name.trim()) {
      setError("请填写样式名称");
      return;
    }
    setBusy("save");
    setError("");
    try {
      if (apply) {
        checkTaskCard(skillName, "design");
        if (design && !dirty) {
          applyCardToTaskDraft("design", design);
          return;
        }
      }
      const id = copy || apply ? null : design?.id;
      const makeDefault = !copy && !apply && asDefault;
      const value = await request(
        "/cards/designs" + (id ? "/" + id : ""),
        id ? "PUT" : "POST",
        {
          skill_name: skillName,
          name: copy ? name.slice(0, 96) + " 副本" : apply && design ? name.slice(0, 90) + " · 任务副本" : name,
          spec,
          ...sourcePayload(),
          expected_revision: id ? design?.revision : null,
          set_default: makeDefault,
        },
      );
      setDesign(value);
      setName(value.name);
      setAsDefault(!!value.is_default);
      setDirty(false);
      setNoticeKind("success");
      setComparisonSpec(spec);
      if (apply) {
        applyCardToTaskDraft("design", value);
        return;
      }
      setNotice(
        copy
          ? `已另存为 ${value.name}，未更改 Skill 默认样式。`
          : `已保存修订 ${value.revision}${makeDefault ? "，后续自动卡片将使用此 Skill 的默认样式" : ""}。`,
      );
      setDesigns((await request("/cards/designs")).items);
      onSaved?.();
    } catch (e: any) {
      setError(e instanceof SyntaxError ? "样例 JSON 无效" : e.message);
    } finally {
      setBusy("");
    }
  }
  function move(array: string, index: number, direction: number) {
    const values = [...(spec?.[array] || [])],
      to = index + direction;
    if (to < 0 || to >= values.length) return;
    [values[index], values[to]] = [values[to], values[index]];
    set(array, values);
  }
  function update(array: string, index: number, key: string, value: any) {
    set(
      array,
      spec?.[array].map((item: Obj, i: number) =>
        i === index ? { ...item, [key]: value } : item,
      ),
    );
  }
  function editJSON(text: string) {
    cancelJSON();
    const generation = jsonGeneration.current;
    setJsonText(text);
    setDirty(true);
    setNotice("");
    let parsed: Obj;
    try {
      parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error();
    } catch {
      setJsonError("样式 JSON 无效，右侧保留上一次有效预览，不能保存。");
      return;
    }
    setJsonError("");
    setJsonPending(true);
    jsonTimer.current = setTimeout(async () => {
      try {
        const value = await request("/cards/preview", "POST", {
          skill_name: skillName,
          spec: parsed,
          ...sourcePayload(),
        });
        if (generation !== jsonGeneration.current) return;
        setSpec(value.spec);
        setPreview(value);
        setJsonError("");
      } catch (e: any) {
        if (generation === jsonGeneration.current)
          setJsonError("样式校验未通过，保留上次有效预览：" + e.message);
      } finally {
        if (generation === jsonGeneration.current) setJsonPending(false);
      }
    }, 350);
  }
  function exportJSON() {
    if (!preview) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(preview.feishu_card, null, 2)], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "skillpilot-feishu-card.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const fields: Obj[] = preview?.fields || [];
  function options(types?: string[]) {
    return fields
      .filter((f) => !types || types.includes(f.type))
      .map((f) => (
        <option key={f.path} value={f.path}>
          {f.path}
          {f.example ? " · " + f.example.slice(0, 28) : ""}
        </option>
      ));
  }
  const selectedDesigns = designs.filter((d) => d.skill_name === skillName);
  const selectedSource = sources.find((s) => s.id === source);
  const sourceCreated =
    preview?.source?.created_at ?? selectedSource?.created_at;
  const sourceDate = sourceCreated ? new Date(sourceCreated) : null;
  const sourceAgeDays = sourceDate && Number.isFinite(sourceDate.getTime()) ? Math.floor((Date.now() - sourceDate.getTime()) / 86400000) : 0;
  const autoTasks = tasks.filter(t => t.definition.skill_name === skillName && t.definition.actions.some((a: Obj) => a.target_id && (a.card_mode || "auto") === "auto"));
  const fixedTasks = tasks.filter(t => t.definition.skill_name === skillName && t.definition.actions.some((a: Obj) => a.card_mode === "design" && a.card_design_ref?.id === design?.id));
  if (mode === "template") {
    return (
      <CardTemplateStudio
        request={request}
        skills={skills}
        targets={targets}
        initialSkill={skillName}
        mode={mode}
        onModeChange={setMode}
        onSaved={onSaved || (() => {})}
      />
    );
  }
  const taskDraft = currentCardTaskDraft();
  return (
    <div className="card-designer">
      <TaskReturnLink dirty={dirty} />
      <header className="card-designer-toolbar studio-heading">
        <div className="studio-heading-main">
          <div className="studio-heading-title">
            <h1>{skills.find((item) => item.name === skillName)?.manifest.display_name || "卡片设计"}</h1>
            <div className="studio-mode-switch" role="tablist" aria-label="卡片设计模式">
              <button type="button" role="tab" aria-selected={true} className="active" onClick={() => setMode("local")}>本地原生卡片</button>
              <button type="button" role="tab" aria-selected={false} onClick={() => setMode("template")}>CardKit 官方模板</button>
            </div>
          </div>
          <div className="studio-design-state"><span>{design?.name || name || "新卡片设计"}</span><span>{design ? `r${design.revision}` : "草稿"}</span>
            <span className={dirty ? "card-unsaved" : "card-saved"}>{dirty ? "尚未保存" : "已保存"}</span></div>
        </div>
        <div className="row-actions">
          <button disabled={!spec || !!busy} onClick={suggest}>
            <Sparkles size={16} />按 Skill 自动设计
          </button>
          <button
            disabled={!spec || (!!busy && busy !== "refine")}
            onClick={() => document.getElementById("card-design-instruction")?.focus()}
            aria-label="自然语言调整"
            title="聚焦自然语言输入"
          >
            {busy === "refine" ? (
              <Loader2 size={16} className="spin" />
            ) : (
              <MessageSquare size={16} />
            )}
          </button>
          <button
            disabled={!spec || !!busy || !!jsonError || jsonPending}
            onClick={() => save(true)}
          >
            <Copy size={15} />
            另存为
          </button>
          <button
            className={taskDraft ? undefined : "primary"}
            disabled={!spec || !!busy || !!jsonError || jsonPending}
            onClick={() => save()}
          >
            {busy === "save" ? (
              <Loader2 className="spin" size={16} />
            ) : (
              <Save size={16} />
            )}
            保存样式
          </button>
          {taskDraft && <button className="primary" type="button"
            disabled={!spec || !!busy || !!jsonError || jsonPending || skillName !== taskDraft.definition.skill_name}
            onClick={() => save(false, true)}>
            保存并用于当前任务
          </button>}
        </div>
      </header>
      {(error || jsonError) && (
        <div className="banner error" role="alert">
          {jsonError || error}
        </div>
      )}
      {notice && (
        <p className={`card-designer-notice ${noticeKind}`} role="status">
          {noticeKind === "warning" ? (
            <CircleAlert size={16} />
          ) : (
            <Check size={16} />
          )}
          {notice}
        </p>
      )}
      {!spec ? (
        <div className="studio-initial-empty">
          <Field label="选择 Skill"><UiSelect value={skillName} onChange={(e) => chooseSkill(e.target.value)}>{skills.map((item) => <option key={item.name} value={item.name}>{item.manifest.display_name}</option>)}</UiSelect></Field>
          <div className="inline-empty"><Loader2 size={20} className="spin" />{error ? "卡片准备未完成，请更换 Skill 或重新加载。" : "正在准备卡片设计…"}</div>
          {error && <button onClick={() => chooseSkill(skillName)}>重新加载</button>}
        </div>
      ) : (
        <div className="card-builder-grid">
          <section className="card-properties" aria-label="卡片样式编辑">
            <div className="studio-outline-heading">
              {tab === "outline" ? <strong>卡片内容</strong> : <button onClick={() => setTab("outline")}><ArrowLeft size={14} />卡片内容</button>}
              <span>{spec.metrics.length} 个指标</span>
            </div>
            {tab === "outline" && <div className="studio-outline-view">
              <nav className="studio-outline" aria-label="卡片内容结构">
                <button onClick={() => setTab("basic")}><Settings2 size={16} />标题与基础样式</button>
                <button onClick={() => setTab("metrics")}><LayoutGrid size={16} />关键指标<span>{spec.metrics.length}</span></button>
                {spec.blocks.map((block: Obj) => <button key={block.id} onClick={() => {
                  setTab("blocks"); window.setTimeout(() => document.getElementById("card-edit-" + block.id)?.scrollIntoView({ block: "nearest" }), 0);
                }}><ListTree size={16} /><span className="studio-block-name">{block.title || kinds[block.kind] || "内容区块"}</span></button>)}
                <button onClick={() => setTab("json")}><BookOpen size={16} />JSON 与字段绑定</button>
              </nav>
              <div className="studio-context-label">设计上下文</div>
              <div className="card-source-controls">
                <Field label="选择 Skill">
                  <UiSelect
                    disabled={busy === "refine"}
                    value={skillName}
                    onChange={(e) => chooseSkill(e.target.value)}
                  >
                    {skills.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.manifest.display_name}
                      </option>
                    ))}
                  </UiSelect>
                </Field>
                <Field label="预览数据">
                  <UiSelect
                    disabled={busy === "refine"}
                    value={source}
                    onChange={(e) => {
                      cancelJSON();
                      setSource(e.target.value);
                      setDirty(true);
                    }}
                  >
                    <option value="">暂无数据 · 展示字段占位</option>
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {new Date(s.created_at).toLocaleString("zh-CN", {
                          hourCycle: "h23",
                        })}{" "}
                        · {s.task_name} · {s.title}
                      </option>
                    ))}
                    <option value="sample">粘贴样例结果 JSON</option>
                  </UiSelect>
                </Field>
                <Field label="已保存样式">
                  <UiSelect
                    disabled={busy === "refine"}
                    value={design?.id || ""}
                    onChange={(e) =>
                      e.target.value
                        ? loadDesign(e.target.value)
                        : (setDesign(null), setDirty(true))
                    }
                  >
                    <option value="">当前新设计</option>
                    {selectedDesigns.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} · r{d.revision}
                        {d.is_default ? " · Skill 默认" : ""}
                      </option>
                    ))}
                  </UiSelect>
                </Field>
              </div>
              {source === "sample" && (
                <details className="card-sample-editor" open>
                  <summary>样例结果 JSON · 仅用于设计预览</summary>
                  <textarea
                    aria-label="样例结果 JSON"
                    disabled={busy === "refine"}
                    value={sample}
                    spellCheck={false}
                    onChange={(e) => {
                      setSample(e.target.value);
                      setDirty(true);
                    }}
                  />
                </details>
              )}

              <div className="studio-target-context"><span>测试通知目标</span><strong>{testTarget ? destinationLabel(targets.find((item) => item.id === testTarget)) : "尚未选择"}</strong><button className="text-button" onClick={() => setTestOpen(true)}>选择通知目标</button></div>
            </div>}
            <div className="studio-property-editor" hidden={tab === "outline"}>

              <div className="card-editor-tabs" role="tablist">
                {[
                  ["basic", "基础样式"],
                  ["metrics", "指标"],
                  ["blocks", "内容区块"],
                  ["json", "JSON"],
                ].map(([id, label]) => (
                  <button
                    role="tab"
                    aria-selected={tab === id}
                    key={id}
                    onClick={() => setTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <fieldset
                className="card-property-content"
                disabled={busy === "refine"}
              >
                {tab === "basic" && (
                  <>
                    <Field label="样式名称">
                      <input
                        value={name}
                        maxLength={100}
                        onChange={(e) => {
                          setName(e.target.value);
                          setDirty(true);
                        }}
                      />
                    </Field>
                    <Field label="标题主题">
                      <UiSelect
                        value={spec.theme}
                        onChange={(e) => set("theme", e.target.value)}
                      >
                        {Object.entries(themes).map(([value, label]) => (
                          <option key={value} value={value}>
                            {String(label)}
                          </option>
                        ))}
                      </UiSelect>
                    </Field>
                    <Field
                      label="固定标题（可选）"
                      hint="留空使用每次运行的标题；动态指标通过字段绑定。"
                    >
                      <input
                        value={spec.title_text || ""}
                        maxLength={160}
                        onChange={(e) => set("title_text", e.target.value)}
                      />
                    </Field>
                    <Field label="每行指标数量">
                      <UiSelect
                        value={spec.columns}
                        onChange={(e) => set("columns", Number(e.target.value))}
                      >
                        {[2, 3, 4].map((n) => (
                          <option key={n} value={n}>
                            {n} 列
                          </option>
                        ))}
                      </UiSelect>
                    </Field>
                    <Field label="副标题字段">
                      <UiSelect
                        value={spec.subtitle_path || ""}
                        onChange={(e) => set("subtitle_path", e.target.value)}
                      >
                        <option value="">不显示</option>
                        {options(["string", "number"])}
                      </UiSelect>
                    </Field>
                    <Field
                      label="报告站点地址"
                      hint="保存后，发送的卡片可跳转到报告与运行详情；请使用接收者能访问的地址。"
                    >
                      <input
                        type="url"
                        placeholder={window.location.origin}
                        value={spec.report_base_url || ""}
                        onChange={(e) => set("report_base_url", e.target.value)}
                      />
                      <button
                        type="button"
                        className="text-button"
                        onClick={() =>
                          set("report_base_url", window.location.origin)
                        }
                      >
                        使用当前站点地址
                      </button>
                    </Field>
                    <label className="check-row">
                      <UiCheckbox
                        checked={asDefault}
                        onChange={(e) => {
                          setAsDefault(e.target.checked);
                          setDirty(true);
                        }}
                      />
                      {taskDraft ? "仅「保存样式」时设为 Skill 默认" : "作为此 Skill 的默认样式"}
                    </label>
                    <label className="check-row">
                      <UiCheckbox
                        checked={spec.show_warnings}
                        onChange={(e) => set("show_warnings", e.target.checked)}
                      />
                      显示数据与口径提示
                    </label>
                    <label className="check-row">
                      <UiCheckbox
                        checked={spec.show_report}
                        onChange={(e) => set("show_report", e.target.checked)}
                      />
                      附加可折叠的报告节选
                    </label>
                  </>
                )}
                {tab === "metrics" && (
                  <>
                    <details className="card-quick-order" open>
                      <summary>快速调整指标顺序</summary>
                      {(spec.metrics || []).map((metric: Obj, index: number) => (
                        <div key={index}>
                          <span>
                            {index + 1}. {metric.label}
                          </span>
                          <button
                            aria-label={`快速上移指标 ${index + 1}`}
                            disabled={index === 0}
                            onClick={() => move("metrics", index, -1)}
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            aria-label={`快速下移指标 ${index + 1}`}
                            disabled={index === spec.metrics.length - 1}
                            onClick={() => move("metrics", index, 1)}
                          >
                            <ArrowDown size={14} />
                          </button>
                        </div>
                      ))}
                    </details>
                    <p className="card-control-help">
                      指标直接绑定结果字段；缺失值显示“未提供”。口径与单位沿用
                      Skill，可在这里调整展示。
                    </p>
                    {(spec.metrics || []).map((metric: Obj, index: number) => (
                      <div className="card-item-editor" key={index}>
                        <div className="card-item-head">
                          <strong>指标 {index + 1}</strong>
                          <div>
                            <button
                              aria-label={`上移指标 ${index + 1}`}
                              disabled={index === 0}
                              onClick={() => move("metrics", index, -1)}
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              aria-label={`下移指标 ${index + 1}`}
                              disabled={index === (spec.metrics || []).length - 1}
                              onClick={() => move("metrics", index, 1)}
                            >
                              <ArrowDown size={14} />
                            </button>
                            <button
                              aria-label={`删除指标 ${index + 1}`}
                              onClick={() =>
                                set(
                                  "metrics",
                                  spec.metrics.filter(
                                    (_: Obj, i: number) => i !== index,
                                  ),
                                )
                              }
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                        <Field label={`指标 ${index + 1} 名称`}>
                          <input
                            value={metric.label}
                            onChange={(e) =>
                              update("metrics", index, "label", e.target.value)
                            }
                          />
                        </Field>
                        <Field label={`指标 ${index + 1} 数据字段`}>
                          <UiSelect
                            value={metric.path}
                            onChange={(e) =>
                              update("metrics", index, "path", e.target.value)
                            }
                          >
                            {!fields.some((f) => f.path === metric.path) && (
                              <option value={metric.path}>
                                {metric.path} · 本次未提供
                              </option>
                            )}
                            {options(["number", "string", "boolean", "null"])}
                          </UiSelect>
                        </Field>
                        <div className="card-small-grid">
                          <Field label={`指标 ${index + 1} 单位`}>
                            <input
                              value={metric.unit || ""}
                              onChange={(e) =>
                                update("metrics", index, "unit", e.target.value)
                              }
                            />
                          </Field>
                          <Field label={`指标 ${index + 1} 色彩`}>
                            <UiSelect
                              value={metric.tone}
                              onChange={(e) =>
                                update("metrics", index, "tone", e.target.value)
                              }
                            >
                              {Object.entries(tones).map(([key, value]) => (
                                <option value={key} key={key}>
                                  {String(value)}
                                </option>
                              ))}
                            </UiSelect>
                          </Field>
                        </div>
                        <Field label={`指标 ${index + 1} 统计口径`}>
                          <input
                            value={metric.scope || ""}
                            onChange={(e) =>
                              update("metrics", index, "scope", e.target.value)
                            }
                          />
                        </Field>
                      </div>
                    ))}
                    <button
                      disabled={(spec.metrics || []).length >= 12}
                      onClick={() =>
                        set("metrics", [
                          ...(spec.metrics || []),
                          {
                            path:
                              fields.find((f) => f.type === "number")?.path ||
                              "data.count",
                            label: "新指标",
                            unit: "",
                            scope: "",
                            tone: "blue",
                            precision: null,
                          },
                        ])
                      }
                    >
                      <Plus size={15} />
                      添加指标
                    </button>
                  </>
                )}
                {tab === "blocks" && (
                  <>
                    <p className="card-control-help">
                      表格和图表使用结构化数组。漏斗需要明确同一统计口径与阶段包含关系。
                    </p>
                    {(spec.blocks || []).map((block: Obj, index: number) => (
                      <div className="card-item-editor" id={"card-edit-" + block.id} key={block.id}>
                        <div className="card-item-head">
                          <strong>区块 {index + 1}</strong>
                          <div>
                            <button
                              aria-label={`上移区块 ${index + 1}`}
                              disabled={index === 0}
                              onClick={() => move("blocks", index, -1)}
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              aria-label={`下移区块 ${index + 1}`}
                              disabled={index === (spec.blocks || []).length - 1}
                              onClick={() => move("blocks", index, 1)}
                            >
                              <ArrowDown size={14} />
                            </button>
                            <button
                              aria-label={`删除区块 ${index + 1}`}
                              onClick={() =>
                                set(
                                  "blocks",
                                  spec.blocks.filter(
                                    (_: Obj, i: number) => i !== index,
                                  ),
                                )
                              }
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                        <Field label={`区块 ${index + 1} 类型`}>
                          <UiSelect
                            value={block.kind}
                            onChange={(e) =>
                              update("blocks", index, "kind", e.target.value)
                            }
                          >
                            {Object.entries(kinds).map(([key, value]) => (
                              <option key={key} value={key}>
                                {String(value)}
                              </option>
                            ))}
                          </UiSelect>
                        </Field>
                        <Field label={`区块 ${index + 1} 标题`}>
                          <input
                            value={block.title}
                            onChange={(e) =>
                              update("blocks", index, "title", e.target.value)
                            }
                          />
                        </Field>
                        <Field label={`区块 ${index + 1} 数据字段`}>
                          <UiSelect
                            value={block.path}
                            onChange={(e) =>
                              update("blocks", index, "path", e.target.value)
                            }
                          >
                            {!fields.some((f) => f.path === block.path) && (
                              <option value={block.path}>
                                {block.path} · 本次未提供
                              </option>
                            )}
                            {options()}
                          </UiSelect>
                        </Field>
                        {["bar", "line", "funnel"].includes(block.kind) && (
                          <div className="card-small-grid">
                            <Field label={`区块 ${index + 1} 分类字段`}>
                              <input
                                value={block.label_key}
                                onChange={(e) =>
                                  update(
                                    "blocks",
                                    index,
                                    "label_key",
                                    e.target.value,
                                  )
                                }
                              />
                            </Field>
                            <Field label={`区块 ${index + 1} 数值字段`}>
                              <input
                                value={block.value_key}
                                onChange={(e) =>
                                  update(
                                    "blocks",
                                    index,
                                    "value_key",
                                    e.target.value,
                                  )
                                }
                              />
                            </Field>
                          </div>
                        )}
                        <Field label={`区块 ${index + 1} 口径说明`}>
                          <input
                            value={block.scope || ""}
                            onChange={(e) =>
                              update("blocks", index, "scope", e.target.value)
                            }
                          />
                        </Field>
                        <label className="check-row">
                          <UiCheckbox
                            checked={block.collapsed}
                            onChange={(e) =>
                              update(
                                "blocks",
                                index,
                                "collapsed",
                                e.target.checked,
                              )
                            }
                          />
                          默认折叠此区块
                        </label>
                      </div>
                    ))}
                    <button
                      disabled={(spec.blocks || []).length >= 10}
                      onClick={() =>
                        set("blocks", [
                          ...(spec.blocks || []),
                          {
                            id: "block_" + Date.now().toString(36),
                            kind: "text",
                            title: "新内容区块",
                            path: "body",
                            label_key: "name",
                            value_key: "value",
                            columns: [],
                            scope: "",
                            unit: "",
                            collapsed: false,
                            limit: 8,
                          },
                        ])
                      }
                    >
                      <Plus size={15} />
                      添加区块
                    </button>
                  </>
                )}
                {tab === "json" && (
                  <>
                    <p className="card-control-help">
                      编辑通用样式
                      JSON。字段必须绑定真实结果；支持的组件会转换为飞书原生卡片。
                    </p>
                    <textarea
                      aria-label="卡片样式 JSON"
                      className="card-json-editor"
                      spellCheck={false}
                      value={jsonText}
                      onChange={(e) => editJSON(e.target.value)}
                    />
                    <details>
                      <summary>查看预览结果数据</summary>
                      <pre>{JSON.stringify(preview?.fields || [], null, 2)}</pre>
                    </details>
                  </>
                )}
              </fieldset>
            </div>
          </section>
          <section className="card-preview-column" aria-label="卡片预览区域">
            <div className="card-preview-toolbar">
              <div>
                <strong>卡片预览</strong>
                <span>
                  {preview?.source?.kind === "run"
                    ? "真实结果 · Agent 执行完成"
                    : preview?.source?.kind === "sample"
                      ? "样例数据"
                      : !preview
                        ? "正在加载"
                        : "字段占位"}
                </span>
                {(updating || jsonPending) && (
                  <Loader2 size={14} className="spin" />
                )}
              </div>
              <button disabled={!comparisonSpec || !spec || !!busy || updating || canonicalSpec(comparisonSpec) === canonicalSpec(spec)} onClick={async () => { setComparisonOpen(true); setComparisonBusy(true); setComparisonError(""); setComparisonBefore(null); try { setComparisonBefore(await request("/cards/preview", "POST", { skill_name: skillName, spec: comparisonSpec, ...sourcePayload() })); } catch (e: any) { setComparisonError(e.message); } finally { setComparisonBusy(false); } }}>对比调整</button>
              <button
                disabled={
                  !preview || updating || jsonPending || !!jsonError || !!error
                }
                onClick={exportJSON}
              >
                <Download size={15} />
                导出飞书 JSON
              </button>
            </div>
            <p className="card-preview-caption">
              飞书客户端的字体和间距可能略有不同。
            </p>
            {preview?.source?.kind === "run" && (
              <p
                className="card-preview-source"
                title={sources.find((s) => s.id === source)?.title}
              >
                来源：
                {preview.source.task_name ||
                  selectedSource?.task_name ||
                  "已完成运行"}{" "}
                ·{" "}
                {sourceDate && Number.isFinite(sourceDate.getTime())
                  ? sourceDate.toLocaleString("zh-CN", { hourCycle: "h23" })
                  : "时间未提供"}{" "}
                · {String(preview.source.run_id).slice(-8)}
              </p>
            )}
            {preview?.source?.kind === "run" && sourceAgeDays >= 1 && <p className="historical-data-note">历史结果 · {sourceAgeDays} 天前。仅用于设计预览，未重新取数。</p>}
            <div className="card-preview-scroll" ref={previewScroll} onScroll={syncPreviewPosition} tabIndex={0} aria-label="完整卡片，可上下滚动">
              {preview?.view ? (
                <div className="studio-preview-paper" style={{ zoom: zoom / 100 }}><CardPreview view={preview.view} /></div>
              ) : (
                <div className="inline-empty">正在生成预览…</div>
              )}
            </div>
            <div className="studio-canvas-tools"><div className="studio-zoom"><button aria-label="缩小预览" disabled={zoom <= 75} onClick={() => setZoom(Math.max(75, zoom - 10))}><Minus size={13} /></button><button onClick={() => setZoom(100)} aria-label="还原预览大小">{zoom}%</button><button aria-label="放大预览" disabled={zoom >= 125} onClick={() => setZoom(Math.min(125, zoom + 10))}><Plus size={13} /></button></div>
              {previewPosition.overflow && <button className="studio-scroll-hint" onClick={() => previewScroll.current?.scrollTo({ top: previewPosition.percent >= 99 ? 0 : previewScroll.current.scrollHeight, behavior: "auto" })}>{previewPosition.percent >= 99 ? "已到卡片底部 · 返回顶部 ↑" : "向下查看完整卡片 ↓"}<span>{previewPosition.percent}%</span></button>}
              <button className="studio-test-toggle" onClick={() => setTestOpen(!testOpen)} aria-expanded={testOpen}><Send size={14} />测试通知</button></div>
            <div className="studio-test-panel" hidden={!testOpen}>
              <div className="studio-test-heading"><strong>测试通知</strong><button aria-label="关闭测试通知" onClick={() => setTestOpen(false)}><X size={15} /></button></div>
              <div className="card-test-send">
                <Field label="测试发送到">
                  <UiSelect
                    value={testTarget}
                    onChange={(e) => {
                      setTestTarget(e.target.value);
                      setTestFeedback(null);
                      setConfirmTest(false);
                    }}
                  >
                    <option value="">选择飞书通知目标</option>
                    {targets
                      .filter((t) =>
                        ["feishu_app", "feishu_webhook"].includes(t.kind),
                      )
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {destinationLabel(t)}
                        </option>
                      ))}
                  </UiSelect>
                </Field>
                <button
                  disabled={
                    !testTarget ||
                    !!busy ||
                    updating ||
                    jsonPending ||
                    !!jsonError ||
                    !!error
                  }
                  onClick={() => setConfirmTest(true)}
                >
                  <Send size={15} />
                  发送测试卡片
                </button>
              </div>
              {testFeedback && (
                <p
                  className={`card-test-feedback ${testFeedback.kind}`}
                  role="status"
                >
                  {testFeedback.text}
                </p>
              )}
              {confirmTest && (
                <div
                  ref={confirmation}
                  className="card-test-confirm"
                  role="group"
                  aria-label="确认发送设计卡片"
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && !busy) setConfirmTest(false);
                  }}
                >
                  <strong>将立即向所选目标发送一张测试卡片</strong>
                  <p>
                    {destinationLabel(targets.find((t) => t.id === testTarget))}
                  </p>
                  <div className="row-actions">
                    <button onClick={() => setConfirmTest(false)}>取消</button>
                    <button
                      className="primary"
                      disabled={!!busy}
                      onClick={async () => {
                        if (sending.current) return;
                        sending.current = true;
                        setBusy("send");
                        setError("");
                        setTestFeedback(null);
                        try {
                          const value = await request("/cards/test", "POST", {
                            skill_name: skillName,
                            spec,
                            ...sourcePayload(),
                            target_id: testTarget,
                          });
                          setNoticeKind(
                            value.status === "sent" ? "success" : "warning",
                          );
                          setNotice("");
                          setTestFeedback({
                            kind: value.status === "sent" ? "success" : "warning",
                            text:
                              value.status === "sent"
                                ? "测试卡片已确认接收；回执已记录。"
                                : value.message ||
                                "接收状态待核实，请先核对目标群。",
                          });
                          setConfirmTest(false);
                        } catch (e: any) {
                          setError(e.message);
                          setTestFeedback({ kind: "warning", text: e.message });
                        } finally {
                          sending.current = false;
                          setBusy("");
                        }
                      }}
                    >
                      确认发送测试卡片
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
          <aside className="studio-assistant" aria-label="自然语言设计助手">
            <div className="studio-assistant-heading"><Sparkles size={17} /><h2>自然语言调整</h2></div>
            <CardRefinement
              key={skillName + ":" + source}
              request={request}
              skillName={skillName}
              sourceKey={source}
              sourcePayload={sourcePayload}
              spec={spec}
              connections={targets}
              preferred={preview?.source}
              onBusy={(active) => {
                if (active) setNotice("");
                setBusy((current) =>
                  active ? "refine" : current === "refine" ? "" : current,
                );
              }}
              onFeedback={(message) => {
                setNoticeKind("warning");
                setNotice("调整未完成，当前草稿保留：" + message);
              }}
              canUndo={refineUndo.length > 0}
              onUndo={() => {
                const previous = refineUndo[refineUndo.length - 1];
                if (previous) {
                  setRefineUndo(refineUndo.slice(0, -1));
                  changeSpec(previous, true);
                  setNotice("已撤回上次布局调整，尚未保存。");
                }
              }}
              onApply={(value) => {
                if (canonicalSpec(spec) === canonicalSpec(value.spec)) {
                  setNoticeKind("warning");
                  setNotice(
                    "本轮没有改变当前布局，可以继续描述想改的地方。",
                  );
                  return;
                }
                setRefineUndo((previous) => [...previous.slice(-9), spec]);
                setComparisonSpec(spec);
                changeSpec(value.spec, true);
                setPreview(value);
                setNoticeKind("success");
                setNotice("模型调整已加入预览，点击保存后生效。");
              }}
            />

          </aside>
        </div>
      )}
      <footer className="studio-statusbar"><span className={dirty ? "card-unsaved" : "card-saved"}><i />{dirty ? "有未保存的调整" : "当前样式已保存"}</span><button className="text-button" onClick={() => setImpactOpen(true)}>保存影响范围 · {autoTasks.length + fixedTasks.length} 个任务</button><span>{spec?.metrics.length || 0} 个指标 · {spec?.blocks.length || 0} 个内容区块</span></footer>
      {comparisonOpen && <Modal title="卡片调整前后对比" wide onClose={() => setComparisonOpen(false)} footer={<button onClick={() => setComparisonOpen(false)}>返回继续调整</button>}><p className="muted">两侧使用同一份预览数据，仅对比样式；不执行任务，不发送通知。</p>{comparisonError && <p className="form-error">{comparisonError}</p>}{comparisonBusy ? <p><Loader2 size={15} className="spin" />正在渲染调整前样式</p> : <div className="card-comparison"><section><h3>调整前</h3>{comparisonBefore?.view && <CardPreview view={comparisonBefore.view} />}</section><section><h3>当前预览 · 尚未保存</h3>{preview?.view && <CardPreview view={preview.view} />}</section></div>}</Modal>}
      {impactOpen && <Modal title="保存样式后的影响范围" onClose={() => setImpactOpen(false)} footer={<button onClick={() => setImpactOpen(false)}>知道了</button>}><p>{asDefault ? "当前勾选了设为 Skill 默认样式。以下采用自动卡片的通知任务，会在后续新运行中使用保存后的默认样式：" : "当前未设为默认。保存会创建新修订；以下自动通知任务仍沿用其 Skill 默认样式："}</p>{autoTasks.length ? autoTasks.map(t => <p key={t.id}>{t.definition.name}<small>{t.enabled ? "已启用" : "已停用"}</small></p>) : <p className="muted">没有采用自动通知卡片的任务。</p>}<h3>固定样式修订的任务（{fixedTasks.length}）</h3>{fixedTasks.map(t => <p key={t.id}>{t.definition.name}</p>)}<p>固定修订不会自动升级，需要编辑任务后显式选择新版。已有运行和已经生成的通知保持原快照，不重新发送。</p></Modal>}
    </div>
  );
}
