import { UiSelect, UiCheckbox } from "./ui";
import { applyCardToTaskDraft, checkTaskCard, currentCardTaskDraft, TaskReturnLink } from "./taskDrafts";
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
  function initialSelection() {
    const requested = new URLSearchParams(window.location.hash.split("?")[1] || "").get("skill");
    const selected = requested || initialSkill;
    return skills.some(skill => skill.name === selected) ? selected! : skills[0]?.name || "";
  }
  const [skillName, setSkillName] = useState(initialSelection);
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

  async function loadContext(nextSkill: string) {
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
      const task = currentCardTaskDraft();
      const pinned = task?.definition.skill_name === nextSkill && task.definition.actions.find((item: Obj) => item.target_id && item.card_mode === "template")?.card_template_ref;
      const targetId = pinned?.id || skillTemplates[0]?.id || "";
      if (targetId) {
        const item = await request("/card-templates/" + targetId + (pinned?.revision ? `?revision=${pinned.revision}` : ""));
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
    if (!skillName && skills.length) setSkillName(initialSelection());
  }, [skills, initialSkill, skillName]);

  useEffect(() => {
    if (!testTarget && feishuTargets[0]) setTestTarget(feishuTargets[0].id);
  }, [targets.length]);

  async function loadSavedTemplate(id: string) {
    if (!id) {
      setSelectedId("");
      setLoaded(null);
      setName((skills.find(s => s.name === skillName)?.manifest.display_name || skillName) + " · CardKit 模板");
      setSpec(JSON.parse(JSON.stringify(DEFAULT_TEMPLATE_SPEC)));
      setSource(sources[0]?.id || "");
      setDirty(true);
      setPreview(null);
      setError("");
      setNotice("");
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

  async function save(asNew = false, apply = false) {
    setBusy("save");
    setError("");
    setNotice("");
    try {
      if (apply) checkTaskCard(skillName, "template", !!spec.mention_var);
      const body = {
        skill_name: skillName,
        name: (name || "CardKit 模板").trim(),
        spec,
        ...sourcePayload(),
      };
      // 校验本次输入和选中的样例；不调用飞书、不发送测试消息。
      if (!loaded || apply) {
        const { name: _name, ...previewBody } = body;
        const checked = await request("/card-templates/preview", "POST", previewBody);
        setPreview(checked);
        if (checked.errors?.length) throw new Error("变量校验失败：" + checked.errors.join("；"));
      }
      if (apply && loaded && !dirty) {
        applyCardToTaskDraft("template", loaded);
        return;
      }
      const saved =
        loaded && !asNew && !apply
          ? await request("/card-templates/" + loaded.id, "PUT", { ...body, expected_revision: loaded.revision })
          : await request("/card-templates", "POST", { ...body, name: apply && loaded ? body.name.slice(0, 90) + " · 任务副本" : body.name });
      setLoaded(saved);
      setSelectedId(saved.id);
      setName(saved.name);
      setDirty(false);
      if (apply) {
        applyCardToTaskDraft("template", saved);
        return;
      }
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
  const taskDraft = currentCardTaskDraft();
  const canBind = !!spec.template_id?.trim() && !!spec.template_version_name?.trim();

  return (
    <div className="card-designer">
      <TaskReturnLink dirty={dirty && !!spec.template_id} />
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
            className={taskDraft ? undefined : "primary"}
            disabled={!!busy || !canBind}
            onClick={() => save(false)}
          >
            {busy === "save" ? (
              <Loader2 className="spin" size={16} />
            ) : (
              <Save size={16} />
            )}
            {loaded ? "保存模板绑定" : "绑定已发布模板"}
          </button>
          {taskDraft && <button className="primary" type="button"
            disabled={!!busy || !canBind || skillName !== taskDraft.definition.skill_name}
            onClick={() => save(false, true)}>
            绑定并用于当前任务
          </button>}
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

      <section className="template-context-toolbar" aria-label="模板设计上下文">
        <Field label="选择 Skill"><UiSelect value={skillName} onChange={event=>setSkillName(event.target.value)}>{skills.map(skill=><option key={skill.name} value={skill.name}>{skill.manifest.display_name}</option>)}</UiSelect></Field>
        <Field label="已保存模板绑定"><UiSelect aria-label="已保存模板绑定" value={selectedId} onChange={event=>loadSavedTemplate(event.target.value)}><option value="">绑定已发布模板</option>{skillTemplates.map(template=><option key={template.id} value={template.id}>{template.name} · r{template.revision}</option>)}</UiSelect></Field>
        <Field label="预览数据来源"><UiSelect value={source} onChange={event=>{setSource(event.target.value);refreshPreview(spec,event.target.value);}}><option value="">Skill 空白占位</option>{sources.map(item=><option key={item.id} value={item.id}>{item.task_name} · {item.title}</option>)}<option value="sample">手工样例 JSON</option></UiSelect></Field>
        <button type="button" className="text-button" onClick={()=>setTestOpen(!testOpen)}>{testOpen?"收起测试发送":"选择通知目标并测试"}</button>
        {source==="sample"&&<details className="template-sample-context"><summary>编辑样例 JSON</summary><textarea aria-label="模板样例结果 JSON" className="code" rows={5} value={sample} onChange={event=>setSample(event.target.value)} /></details>}
      </section>
      <div className="card-builder-grid template-builder-grid">
        <section className="template-editor-pane" aria-label="官方模板参数与变量映射">
          <div className="template-boundary-banner">
            <CircleAlert size={16} />
            <span>
              在 CardKit 发布模板并授权发送机器人 → 填写模板 ID 和版本 → 用历史结果校验变量并保存绑定。
              这里预览的是变量数据，最终版式请在飞书客户端核对。
            </span>
          </div>

          <div className="template-meta-card">
            <div className="form-grid">
              <Field label="平台绑定名称">
                <input
                  value={name}
                  maxLength={100}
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
            <Field
              label="关注提醒变量 (mention_var，可选)"
              hint="在官方模板顶部放置同名 Markdown 变量，平台将把「关注提醒 @关注人」写入此变量；未声明时不能用于关注规则。"
            >
              <input
                aria-label="CardKit 关注提醒变量"
                value={spec.mention_var || ""}
                maxLength={80}
                pattern="[A-Za-z_][A-Za-z0-9_]{0,79}"
                placeholder="例如 watch_mentions"
                onChange={(e) => updateSpec({ ...spec, mention_var: e.target.value || null })}
              />
            </Field>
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
                    <UiSelect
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
                    </UiSelect>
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
                    <UiCheckbox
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
                  <UiSelect
                    value={testTarget}
                    onChange={(e) => setTestTarget(e.target.value)}
                  >
                    <option value="">请选择</option>
                    {feishuTargets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {destinationLabel(t)}
                      </option>
                    ))}
                  </UiSelect>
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
