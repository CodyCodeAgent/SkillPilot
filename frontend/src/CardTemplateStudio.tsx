import React, { useEffect, useId, useState } from "react";
import {
  Check,
  CircleAlert,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { destinationLabel } from "./FeishuChannel";

type Obj = Record<string, any>;
type Request = (path: string, method?: string, body?: any) => Promise<any>;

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

const DEFAULT_TEMPLATE_SPEC: Obj = {
  schema_version: 1,
  provider: "feishu_cardkit",
  template_id: "",
  template_version_name: "1.0.0",
  editor_url: "https://open.larkoffice.com/cardkit",
  variables: [
    {
      name: "title",
      kind: "string",
      required: true,
      path: "title",
      default: null,
      description: "卡片标题",
    },
    {
      name: "summary",
      kind: "string",
      required: false,
      path: "body",
      default: "",
      description: "正文摘要",
    },
  ],
};

export function CardTemplateStudio({
  request,
  skills,
  targets,
  initialSkill,
  mode,
  onModeChange,
  onSaved,
}: {
  request: Request;
  skills: Obj[];
  targets: Obj[];
  initialSkill?: string;
  mode: "local" | "template";
  onModeChange: (mode: "local" | "template") => void;
  onSaved: () => void;
}) {
  const [skillName, setSkillName] = useState(
    initialSkill || skills[0]?.name || "",
  );
  const [templates, setTemplates] = useState<Obj[]>([]);
  const [sources, setSources] = useState<Obj[]>([]);
  const [source, setSource] = useState("");
  const [sample, setSample] = useState(
    '{\n  "title": "样例标题",\n  "body": "样例正文",\n  "data": {}\n}',
  );
  const [selectedId, setSelectedId] = useState("");
  const [loaded, setLoaded] = useState<Obj | null>(null);
  const [name, setName] = useState("");
  const [spec, setSpec] = useState<Obj>(
    JSON.parse(JSON.stringify(DEFAULT_TEMPLATE_SPEC)),
  );
  const [preview, setPreview] = useState<Obj | null>(null);
  const [dirty, setDirty] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [testTarget, setTestTarget] = useState("");
  const [testOpen, setTestOpen] = useState(false);
  const [confirmTest, setConfirmTest] = useState(false);
  const [testFeedback, setTestFeedback] = useState<Obj | null>(null);

  const feishuTargets = targets.filter((t) =>
    ["feishu_app", "feishu_webhook"].includes(t.kind),
  );

  function sourcePayload() {
    if (source && source !== "sample") return { source_run_id: source };
    if (source === "sample") {
      return { sample_result: JSON.parse(sample) };
    }
    return {};
  }

  async function refreshPreview(nextSpec: Obj, nextSource?: string) {
    if (!skillName || !nextSpec.template_id?.trim() || !nextSpec.template_version_name?.trim()) {
      setPreview(null);
      return;
    }
    try {
      const payload =
        nextSource === undefined
          ? sourcePayload()
          : nextSource && nextSource !== "sample"
            ? { source_run_id: nextSource }
            : nextSource === "sample"
              ? { sample_result: JSON.parse(sample) }
              : {};
      const res = await request("/card-templates/preview", "POST", {
        skill_name: skillName,
        spec: nextSpec,
        ...payload,
      });
      setPreview(res);
      setError("");
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function loadContext(nextSkill: string, preferredId?: string) {
    if (!nextSkill) return;
    setBusy("load");
    setError("");
    try {
      const [listRes, srcRes] = await Promise.all([
        request("/card-templates"),
        request("/cards/sources?skill_name=" + encodeURIComponent(nextSkill)),
      ]);
      setTemplates(listRes.items || []);
      setSources(srcRes.items || []);
      const skillTemplates = (listRes.items || []).filter(
        (t: Obj) => t.skill_name === nextSkill,
      );
      const targetId = preferredId || skillTemplates[0]?.id || "";
      if (targetId) {
        const item = await request("/card-templates/" + targetId);
        setSelectedId(item.id);
        setLoaded(item);
        setName(item.name);
        setSpec(item.spec);
        setSource(item.source_run_id || "sample");
        if (item.sample_result) {
          setSample(JSON.stringify(item.sample_result, null, 2));
        }
        setDirty(false);
        await refreshPreview(item.spec, item.source_run_id || "sample");
      } else {
        setSelectedId("");
        setLoaded(null);
        const disp =
          skills.find((s) => s.name === nextSkill)?.manifest.display_name ||
          nextSkill;
        setName(disp + " · CardKit 模板");
        const initialSpec = JSON.parse(JSON.stringify(DEFAULT_TEMPLATE_SPEC));
        setSpec(initialSpec);
        setSource(srcRes.items?.[0]?.id || "");
        setPreview(null);
        setDirty(true);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  useEffect(() => {
    if (skillName) loadContext(skillName);
  }, [skillName]);

  useEffect(() => {
    if (!testTarget && feishuTargets[0]) setTestTarget(feishuTargets[0].id);
  }, [targets.length]);

  async function loadSavedTemplate(id: string) {
    if (!id) {
      setSelectedId("");
      setLoaded(null);
      setSpec(JSON.parse(JSON.stringify(DEFAULT_TEMPLATE_SPEC)));
      setDirty(true);
      setPreview(null);
      return;
    }
    setBusy("load");
    try {
      const item = await request("/card-templates/" + id);
      setSelectedId(item.id);
      setLoaded(item);
      setName(item.name);
      setSpec(item.spec);
      setSource(item.source_run_id || "sample");
      if (item.sample_result) {
        setSample(JSON.stringify(item.sample_result, null, 2));
      }
      setDirty(false);
      await refreshPreview(item.spec, item.source_run_id || "sample");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  function updateSpec(next: Obj) {
    setSpec(next);
    setDirty(true);
    setNotice("");
  }

  async function save(asNew = false) {
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const body = {
        skill_name: skillName,
        name: (name || "CardKit 模板").trim(),
        spec,
        ...sourcePayload(),
        ...(loaded && !asNew ? { expected_revision: loaded.revision } : {}),
      };
      const saved =
        loaded && !asNew
          ? await request("/card-templates/" + loaded.id, "PUT", body)
          : await request("/card-templates", "POST", body);
      setLoaded(saved);
      setSelectedId(saved.id);
      setDirty(false);
      setNotice(`CardKit 模板绑定「${saved.name}」r${saved.revision} 已保存。`);
      const listRes = await request("/card-templates");
      setTemplates(listRes.items || []);
      await refreshPreview(saved.spec);
      onSaved();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  async function sendTest() {
    if (!testTarget) return;
    setBusy("test");
    setError("");
    setTestFeedback(null);
    try {
      const res = await request("/card-templates/test", "POST", {
        skill_name: skillName,
        spec,
        target_id: testTarget,
        ...sourcePayload(),
      });
      setTestFeedback(res);
      setConfirmTest(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  const skillTemplates = templates.filter((t) => t.skill_name === skillName);
  const fields: Obj[] = preview?.fields || [];
  const editorHref =
    spec.editor_url?.trim() || "https://open.larkoffice.com/cardkit";

  return (
    <div className="card-designer">
      <header className="card-designer-toolbar studio-heading">
        <div className="studio-heading-main">
          <div className="studio-heading-title">
            <h1>
              {skills.find((item) => item.name === skillName)?.manifest
                .display_name || "CardKit 官方模板"}
            </h1>
            <div
              className="studio-mode-switch"
              role="tablist"
              aria-label="卡片设计模式"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === "local"}
                onClick={() => onModeChange("local")}
              >
                本地原生卡片
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "template"}
                className="active"
                onClick={() => onModeChange("template")}
              >
                CardKit 官方模板
              </button>
            </div>
          </div>
          <div className="studio-design-state">
            <span>{loaded?.name || name || "新 CardKit 模板绑定"}</span>
            <span>{loaded ? `r${loaded.revision}` : "草稿"}</span>
            <span className={dirty ? "card-unsaved" : "card-saved"}>
              {dirty ? "尚未保存" : "已保存"}
            </span>
          </div>
        </div>
        <div className="row-actions">
          <a
            className="button-link"
            href={editorHref}
            target="_blank"
            rel="noreferrer"
          >
            打开 CardKit 设计器
            <ExternalLink size={14} />
          </a>
          <button
            disabled={!!busy || !spec.template_id?.trim()}
            onClick={() => refreshPreview(spec)}
          >
            校验变量绑定
          </button>
          <button
            disabled={!!busy || !spec.template_id?.trim()}
            onClick={() => save(true)}
          >
            <Copy size={15} />
            另存为
          </button>
          <button
            className="primary"
            disabled={!!busy || !spec.template_id?.trim()}
            onClick={() => save(false)}
          >
            {busy === "save" ? (
              <Loader2 className="spin" size={16} />
            ) : (
              <Save size={16} />
            )}
            保存模板绑定
          </button>
        </div>
      </header>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <p className="card-designer-notice success" role="status">
          <Check size={16} />
          {notice}
        </p>
      )}

      <div className="card-builder-grid template-builder-grid">
        <section className="card-properties" aria-label="模板上下文">
          <div className="studio-outline-heading">
            <strong>设计上下文</strong>
            <span>CardKit</span>
          </div>
          <div className="studio-outline-view">
            <div className="card-source-controls">
              <Field label="选择 Skill">
                <select
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                >
                  {skills.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.manifest.display_name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="已保存模板绑定">
                <select
                  value={selectedId}
                  onChange={(e) => loadSavedTemplate(e.target.value)}
                >
                  <option value="">新建模板绑定</option>
                  {skillTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · r{t.revision}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="预览数据来源">
                <select
                  value={source}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSource(next);
                    refreshPreview(spec, next);
                  }}
                >
                  <option value="">Skill 空白占位</option>
                  {sources.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.task_name} · {item.title}
                    </option>
                  ))}
                  <option value="sample">手工样例 JSON</option>
                </select>
              </Field>

              {source === "sample" && (
                <Field label="样例结果 JSON">
                  <textarea
                    className="code"
                    rows={8}
                    value={sample}
                    onChange={(e) => setSample(e.target.value)}
                  />
                </Field>
              )}
            </div>

            <div className="studio-target-context">
              <span>测试通知目标</span>
              <strong>
                {testTarget
                  ? destinationLabel(
                      feishuTargets.find((item) => item.id === testTarget),
                    )
                  : "尚未选择"}
              </strong>
              <button
                className="text-button"
                onClick={() => setTestOpen((x) => !x)}
              >
                {testOpen ? "收起测试发送" : "选择通知目标并测试"}
              </button>
            </div>
          </div>
        </section>

        <section className="template-editor-pane" aria-label="官方模板参数与变量映射">
          <div className="template-boundary-banner">
            <CircleAlert size={16} />
            <span>
              本页面提供<strong>变量数据与负载预览</strong>，不渲染 CardKit
              官方版式组件；请在官方设计器发布明确版本并添加发送应用权限后，在客户端核对最终排版。
            </span>
          </div>

          <div className="template-meta-card">
            <div className="form-grid">
              <Field label="平台绑定名称">
                <input
                  value={name}
                  placeholder="例如：预审监控告警 · 官方模板"
                  onChange={(e) => {
                    setName(e.target.value);
                    setDirty(true);
                  }}
                />
              </Field>
              <Field
                label="CardKit 模板 ID (template_id)"
                hint="在飞书 CardKit 搭建工具中复制模板 ID，例如 AAqigYkzabcef"
              >
                <input
                  value={spec.template_id}
                  placeholder="AAq..."
                  onChange={(e) =>
                    updateSpec({ ...spec, template_id: e.target.value })
                  }
                />
              </Field>
            </div>
            <div className="form-grid">
              <Field
                label="固定模板版本 (template_version_name)"
                hint="强制填写明确版本号，避免运行中随云端最新草稿漂移"
              >
                <input
                  value={spec.template_version_name}
                  placeholder="1.0.0"
                  onChange={(e) =>
                    updateSpec({
                      ...spec,
                      template_version_name: e.target.value,
                    })
                  }
                />
              </Field>
              <Field label="官方设计器链接 (editor_url)">
                <input
                  value={spec.editor_url || ""}
                  placeholder="https://open.larkoffice.com/cardkit"
                  onChange={(e) =>
                    updateSpec({ ...spec, editor_url: e.target.value })
                  }
                />
              </Field>
            </div>
          </div>

          <div className="template-vars-header">
            <h3>模板变量映射（{spec.variables.length}）</h3>
            <button
              type="button"
              onClick={() =>
                updateSpec({
                  ...spec,
                  variables: [
                    ...spec.variables,
                    {
                      name: `var_${spec.variables.length + 1}`,
                      kind: "string",
                      required: false,
                      path: "title",
                      default: null,
                      description: "",
                    },
                  ],
                })
              }
            >
              <Plus size={14} />
              添加模板变量
            </button>
          </div>

          <div className="template-var-list">
            {spec.variables.map((v: Obj, idx: number) => (
              <div className="template-var-row" key={idx}>
                <div className="template-var-grid">
                  <Field label="模板变量名">
                    <input
                      value={v.name}
                      onChange={(e) => {
                        const vars = [...spec.variables];
                        vars[idx] = { ...v, name: e.target.value };
                        updateSpec({ ...spec, variables: vars });
                      }}
                    />
                  </Field>
                  <Field label="类型">
                    <select
                      value={v.kind}
                      onChange={(e) => {
                        const vars = [...spec.variables];
                        vars[idx] = { ...v, kind: e.target.value };
                        updateSpec({ ...spec, variables: vars });
                      }}
                    >
                      <option value="string">string · 文本</option>
                      <option value="number">number · 数值</option>
                      <option value="boolean">boolean · 布尔</option>
                      <option value="object">object · 对象</option>
                      <option value="array">array · 对象数组</option>
                    </select>
                  </Field>
                  <Field label="绑定结果字段路径">
                    <input
                      list={`tpl-fields-${idx}`}
                      value={v.path || ""}
                      placeholder="例如 data.totals.count"
                      onChange={(e) => {
                        const vars = [...spec.variables];
                        vars[idx] = { ...v, path: e.target.value };
                        updateSpec({ ...spec, variables: vars });
                      }}
                    />
                    <datalist id={`tpl-fields-${idx}`}>
                      {fields.map((f) => (
                        <option key={f.path} value={f.path}>
                          {f.type}
                        </option>
                      ))}
                    </datalist>
                  </Field>
                </div>
                <div className="template-var-subrow">
                  <label className="template-req-check">
                    <input
                      type="checkbox"
                      checked={!!v.required}
                      onChange={(e) => {
                        const vars = [...spec.variables];
                        vars[idx] = { ...v, required: e.target.checked };
                        updateSpec({ ...spec, variables: vars });
                      }}
                    />
                    必填变量
                  </label>
                  <input
                    className="template-desc-input"
                    placeholder="变量说明（可选）"
                    value={v.description || ""}
                    onChange={(e) => {
                      const vars = [...spec.variables];
                      vars[idx] = { ...v, description: e.target.value };
                      updateSpec({ ...spec, variables: vars });
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="删除变量"
                    onClick={() =>
                      updateSpec({
                        ...spec,
                        variables: spec.variables.filter(
                          (_: Obj, j: number) => j !== idx,
                        ),
                      })
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {testOpen && (
            <div className="studio-test-panel template-test-box">
              <div className="studio-test-heading">
                <strong>测试发送 CardKit 模板到飞书</strong>
                <button
                  type="button"
                  aria-label="关闭测试发送"
                  onClick={() => setTestOpen(false)}
                >
                  <X size={15} />
                </button>
              </div>
              <div className="card-test-send">
                <Field label="发送目标（需已在 CardKit 后台授予模板使用权限）">
                  <select
                    value={testTarget}
                    onChange={(e) => setTestTarget(e.target.value)}
                  >
                    <option value="">请选择</option>
                    {feishuTargets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {destinationLabel(t)}
                      </option>
                    ))}
                  </select>
                </Field>
                <button
                  type="button"
                  disabled={!testTarget || !spec.template_id?.trim() || !!busy}
                  onClick={() => setConfirmTest(true)}
                >
                  <Send size={14} />
                  准备测试发送
                </button>
              </div>
              {confirmTest && (
                <div className="card-test-confirm">
                  <p>
                    将向目标群发送一次真实 CardKit 模板消息（模板{" "}
                    <code>{spec.template_id}</code> · 版本{" "}
                    <code>{spec.template_version_name}</code>）。
                  </p>
                  <div className="row-actions">
                    <button onClick={() => setConfirmTest(false)}>取消</button>
                    <button
                      className="primary"
                      disabled={busy === "test"}
                      onClick={sendTest}
                    >
                      确认发送
                    </button>
                  </div>
                </div>
              )}
              {testFeedback && (
                <p className="card-test-feedback">
                  发送状态：{testFeedback.status}
                  {testFeedback.receipt?.message_id
                    ? ` · message_id: ${testFeedback.receipt.message_id}`
                    : ""}
                  {testFeedback.message ? ` · ${testFeedback.message}` : ""}
                </p>
              )}
            </div>
          )}
        </section>

        <aside className="studio-assistant" aria-label="变量结果与发送负载预览">
          <div className="studio-assistant-heading">
            <h2>变量解析与发送负载</h2>
            <span>{preview ? `${preview.payload_bytes} B` : "未校验"}</span>
          </div>
          <div className="template-preview-pane">
            {!preview ? (
              <p className="muted">
                填写模板 ID 与明确版本号后，点击“校验变量绑定”即可预览解析结果与发送 JSON。
              </p>
            ) : (
              <>
                {preview.errors?.length > 0 && (
                  <div className="local-warnings">
                    {preview.errors.map((err: string, i: number) => (
                      <p key={i}>{err}</p>
                    ))}
                  </div>
                )}
                {preview.warnings?.length > 0 && (
                  <div className="local-warnings">
                    {preview.warnings.map((w: string, i: number) => (
                      <p key={i}>{w}</p>
                    ))}
                  </div>
                )}
                <div className="template-diag-list">
                  {(preview.variables || []).map((item: Obj) => (
                    <div className={`template-diag-item ${item.status}`} key={item.name}>
                      <div>
                        <strong>{item.name}</strong>
                        <small>{item.kind}</small>
                      </div>
                      <span className="template-diag-status">
                        {item.status === "ok"
                          ? "已绑定"
                          : item.status === "default"
                            ? "默认值"
                            : item.status === "missing"
                              ? "缺失"
                              : "类型不匹配"}
                      </span>
                      <code>
                        {item.value !== null && item.value !== undefined
                          ? JSON.stringify(item.value)
                          : item.message || "null"}
                      </code>
                    </div>
                  ))}
                </div>
                <div className="template-json-box">
                  <strong>飞书发送负载（type = template）</strong>
                  <pre>
                    <code>{JSON.stringify(preview.feishu_card, null, 2)}</code>
                  </pre>
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
