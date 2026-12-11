import React, { useEffect, useState } from "react";
import {
  ArrowRight,
  BookmarkPlus,
  BookOpen,
  Folder,
  FolderOpen,
  Plus,
  RefreshCw,
  Search,
  Upload,
  X,
} from "lucide-react";
import { Button, Field, Modal, Obj, short, toolNames } from "./ui";

const IGNORED_DIRS = new Set([
  ".git",
  "__pycache__",
  "node_modules",
  ".venv",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
]);

function normalizeSlug(raw: string) {
  let slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug || !/^[a-z]/.test(slug)) slug = "s-" + slug.replace(/^-+/, "");
  slug = slug.slice(0, 64).replace(/-+$/, "");
  if (slug.length < 2) slug = (slug + "-skill").slice(0, 64).replace(/-+$/, "");
  return slug;
}

function parseClientSkillMd(raw: string, folderName: string) {
  const normalized = raw.replace(/\r\n/g, "\n");
  let name = "";
  let description = "";
  let body = normalized;
  if (normalized.startsWith("---\n")) {
    const end = normalized.indexOf("\n---\n", 4);
    if (end !== -1) {
      const fm = normalized.slice(4, end);
      body = normalized.slice(end + 5).replace(/^\n+/, "");
      for (const line of fm.split("\n")) {
        const idx = line.indexOf(":");
        if (idx === -1) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
        if (k === "name") name = v;
        if (k === "description") description = v;
      }
    }
  }
  const slug = normalizeSlug(name || folderName);
  const firstLine =
    body
      .split("\n")
      .map((x) => x.trim().replace(/^#+\s*/, ""))
      .find(Boolean) || slug;
  const finalDesc = (description || firstLine).slice(0, 1000);
  const instructions = `---\nname: ${slug}\ndescription: ${JSON.stringify(finalDesc)}\n---\n\n${body || "## 说明\n请按 Skill 完成任务。"}`;
  return {
    slug,
    displayName: (name || folderName || slug).slice(0, 80),
    description: finalDesc,
    instructions,
  };
}

export function SkillLibrary({
  skills,
  request,
  onCreateTask,
  onEditSkill,
  onSynced,
  onError,
}: {
  skills: Obj[];
  request: (path: string, method?: string, body?: any) => Promise<any>;
  onCreateTask: (skill: Obj) => void;
  onEditSkill: (skillVersion: Obj) => void;
  onSynced: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [syncing, setSyncing] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  async function openEditor(s: Obj) {
    setOpening(s.name);
    try {
      const v = await request(`/skills/${s.name}/versions/${s.version}`);
      onEditSkill({ ...v, _existing: true });
    } catch (e: any) {
      onError(e.message);
    } finally {
      setOpening(null);
    }
  }

  async function syncSkill(s: Obj) {
    setSyncing(s.name);
    try {
      await request(`/skills/${s.name}/sync-local`, "POST", {});
      onSynced(`已从本机目录同步 Skill「${s.manifest.display_name}」`);
    } catch (e: any) {
      onError(e.message);
    } finally {
      setSyncing(null);
    }
  }

  return (
    <div className="skill-grid">
      {skills.map((s) => (
        <article className="skill-card" key={s.name}>
          <span className="skill-icon">
            <BookOpen size={23} />
          </span>
          <div>
            <h2>{s.manifest.display_name}</h2>
            <p>{s.manifest.description}</p>
            <div className="skill-meta">
              <span>{s.name}</span>
              <span>版本 {short(s.version)}</span>
            </div>
            {s.source_path && (
              <div className="skill-source-tag" title={s.source_path}>
                <Folder size={13} />
                <span>{s.source_path}</span>
              </div>
            )}
            <div className="tool-pills">
              {s.manifest.allowed_tools.slice(0, 2).map((t: string) => (
                <span key={t}>{toolNames[t] || t}</span>
              ))}
            </div>
            <div className="card-actions">
              <Button className="skill-create-task" onClick={() => onCreateTask(s)}>
                用此 Skill 创建任务
                <ArrowRight size={14} />
              </Button>
              <Button
                className="text-button"
                loading={opening === s.name}
                onClick={() => openEditor(s)}
              >
                查看 / 编辑
              </Button>
              {s.source_path && (
                <Button
                  className="text-button"
                  loading={syncing === s.name}
                  onClick={() => syncSkill(s)}
                >
                  <RefreshCw size={13} />
                  从本机同步
                </Button>
              )}
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

export function SkillEditor({ value, saving, onSave, onClose }: any) {
  const m = value.manifest || {};
  const existing = !!value._existing;
  const [name, setName] = useState(m.name || "");
  const [display, setDisplay] = useState(m.display_name || "");
  const [description, setDescription] = useState(m.description || "");
  const [instructions, setInstructions] = useState(
    value.instructions ||
      "## 适用场景\n说明这个 Skill 要解决什么问题。\n\n## 执行方法\n说明 Agent 应使用哪些 CLI、脚本或 MCP 工具获取资料，以及如何判断和处理。\n\n## 输出要求\n用中文给出结果、依据与需要关注的事项。取数失败时明确说明，不能编造。",
  );
  const [files, setFiles] = useState<Obj[]>(
    Object.entries(value.files || {}).map(([name, content]) => ({
      name,
      content,
    })),
  );
  const [tools, setTools] = useState<string[]>(m.allowed_tools || []);
  const [error, setError] = useState("");
  return (
    <Modal
      wide
      title={existing ? "编辑 Skill · 发布新版本" : "新建 / 导入 Skill"}
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            已有任务继续使用原版本，升级需显式选择。
          </span>
          <button onClick={onClose}>取消</button>
          <Button className="primary" loading={saving} form="skill-form">
            校验并发布
          </Button>
        </>
      }
    >
      <form
        id="skill-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            files.some((f) => !f.name.trim()) ||
            new Set(files.map((f) => f.name)).size !== files.length
          ) {
            setError("附加文件名需要非空且唯一");
            return;
          }
          onSave({
            manifest: {
              ...m,
              name,
              display_name: display,
              description,
              allowed_tools: tools,
            },
            instructions,
            files: Object.fromEntries(files.map((f) => [f.name, f.content])),
          });
        }}
      >
        <div className="form-grid">
          <Field label="Skill 名称（英文 ID）">
            <input
              value={name}
              disabled={existing}
              pattern="[a-z][a-z0-9-]{1,63}"
              placeholder="例如 daily-brief"
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>
          <Field label="中文名称">
            <input
              value={display}
              onChange={(e) => setDisplay(e.target.value)}
              required
            />
          </Field>
        </div>
        <Field label="用途说明">
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
          />
        </Field>
        <Field
          label="SKILL.md · 给 Agent 的执行说明"
          hint="将取数方法、判断规则和处理步骤写在这里；支持引用包内 scripts/、references/ 等文件。"
        >
          <textarea
            className="code skill-text"
            rows={15}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            required
          />
        </Field>
        <details>
          <summary>Cody SDK 工具范围与附加文件</summary>
          <p className="muted">
            不勾选时使用运行环境授予的工具；勾选后进一步缩小范围。
          </p>
          <div className="tool-checks">
            {Object.entries(toolNames).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={tools.includes(key)}
                  onChange={(e) =>
                    setTools(
                      e.target.checked
                        ? [...tools, key]
                        : tools.filter((t) => t !== key),
                    )
                  }
                />
                {label}
              </label>
            ))}
          </div>
          {files.map((f, i) => (
            <div className="file-editor" key={i}>
              <div>
                <input
                  aria-label="附加文件路径"
                  value={f.name}
                  placeholder="scripts/collect.py"
                  onChange={(e) =>
                    setFiles(
                      files.map((x, j) =>
                        j === i ? { ...x, name: e.target.value } : x,
                      ),
                    )
                  }
                />
                <button
                  type="button"
                  aria-label="移除附加文件"
                  onClick={() => setFiles(files.filter((_, j) => j !== i))}
                >
                  <X size={15} />
                </button>
              </div>
              <textarea
                className="code"
                rows={8}
                aria-label="附加文件内容"
                value={f.content}
                onChange={(e) =>
                  setFiles(
                    files.map((x, j) =>
                      j === i ? { ...x, content: e.target.value } : x,
                    ),
                  )
                }
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() => setFiles([...files, { name: "", content: "" }])}
          >
            <Plus size={15} />
            添加脚本或参考文件
          </button>
        </details>
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  );
}

export function LocalSkillImportModal({
  request,
  onClose,
  onImported,
  onOpenEditor,
}: {
  request: (path: string, method?: string, body?: any) => Promise<any>;
  onClose: () => void;
  onImported: (result: Obj) => void;
  onOpenEditor: (draft: Obj) => void;
}) {
  const [tab, setTab] = useState<"host" | "upload">("host");
  const [customPath, setCustomPath] = useState("");
  const [includeHidden, setIncludeHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [roots, setRoots] = useState<string[]>([]);
  const [customRoots, setCustomRoots] = useState<string[]>([]);
  const [items, setItems] = useState<Obj[]>([]);
  const [scanning, setScanning] = useState(false);
  const [savingRoots, setSavingRoots] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState<Obj | null>(null);
  const [detail, setDetail] = useState<Obj | null>(null);
  const [excludePaths, setExcludePaths] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");

  const [uploadDraft, setUploadDraft] = useState<Obj | null>(null);
  const [uploadSkipped, setUploadSkipped] = useState<string[]>([]);

  async function scan(pathArg?: string, hiddenArg = includeHidden) {
    setScanning(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (pathArg && pathArg.trim()) params.set("path", pathArg.trim());
      if (hiddenArg) params.set("include_hidden", "true");
      const qs = params.toString() ? "?" + params.toString() : "";
      const res = await request("/skills/local" + qs);
      setRoots(res.roots || []);
      if (res.custom_roots) setCustomRoots(res.custom_roots);
      setItems(res.items || []);
      if (!res.items?.length) {
        setSelected(null);
        setDetail(null);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setScanning(false);
    }
  }

  useEffect(() => {
    scan("", false);
  }, []);

  async function saveCustomRoot() {
    if (!customPath.trim()) return;
    setSavingRoots(true);
    setError("");
    try {
      const res = await request("/skills/local/roots", "PUT", {
        roots: [...customRoots, customPath.trim()],
      });
      setCustomRoots(res.roots || []);
      setCustomPath("");
      await scan("", includeHidden);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingRoots(false);
    }
  }

  async function removeCustomRoot(target: string) {
    setSavingRoots(true);
    setError("");
    try {
      const res = await request("/skills/local/roots", "PUT", {
        roots: customRoots.filter((r) => r !== target),
      });
      setCustomRoots(res.roots || []);
      await scan(customPath, includeHidden);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingRoots(false);
    }
  }

  async function inspectItem(item: Obj, nextExcludes?: string[]) {
    setSelected(item);
    const excludes = nextExcludes ?? item.exclude_paths ?? [];
    setExcludePaths(excludes);
    if (nextExcludes === undefined) setDetail(null);
    setInspecting(true);
    setError("");
    try {
      const res = await request("/skills/local/inspect", "POST", {
        source_path: item.source_path,
        exclude_paths: excludes,
      });
      setDetail(res);
      if (nextExcludes === undefined) {
        setName(res.manifest.name);
        setDisplayName(res.manifest.display_name);
        setDescription(res.manifest.description);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setInspecting(false);
    }
  }

  function toggleExclude(pathValue: string) {
    if (!selected) return;
    const exists = excludePaths.includes(pathValue);
    const next = exists
      ? excludePaths.filter((p) => p !== pathValue)
      : [...excludePaths, pathValue];
    inspectItem(selected, next);
  }

  async function importHostSkill() {
    if (!detail) return;
    setImporting(true);
    setError("");
    try {
      const res = await request("/skills/local/import", "POST", {
        source_path: detail.source_path,
        name: name.trim(),
        display_name: displayName.trim(),
        description: description.trim(),
        allowed_tools: detail.manifest.allowed_tools || [],
        exclude_paths: excludePaths,
      });
      onImported(res);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setImporting(false);
    }
  }

  async function handleFolderSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = Array.from(e.target.files || []);
    setError("");
    setUploadDraft(null);
    setUploadSkipped([]);
    if (!fileList.length) return;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const skipped: string[] = [];
    const parsedFiles: Record<string, string> = {};
    let skillMdText = "";
    let folderName = "local-skill";
    let totalBytes = 0;

    for (const f of fileList) {
      const relRaw = (f as any).webkitRelativePath || f.name;
      const parts = relRaw.split("/").filter(Boolean);
      if (parts.length >= 2) folderName = parts[0];
      const rel = parts.length >= 2 ? parts.slice(1).join("/") : parts[0];
      if (!rel || parts.slice(1, -1).some((p: string) => IGNORED_DIRS.has(p))) continue;
      if (f.name === ".DS_Store" || f.name.endsWith(".pyc") || rel === "skill.json") continue;
      try {
        const buf = await f.arrayBuffer();
        const text = decoder.decode(buf);
        if (rel === "SKILL.md" || rel === "skill.md") {
          skillMdText = text;
          totalBytes += buf.byteLength;
        } else {
          parsedFiles[rel] = text;
          totalBytes += buf.byteLength;
        }
      } catch {
        skipped.push(rel);
      }
    }
    if (!skillMdText) {
      setError("所选文件夹根目录缺少 SKILL.md 文件");
      return;
    }
    const parsed = parseClientSkillMd(skillMdText, folderName);
    setUploadSkipped(skipped);
    setUploadDraft({
      manifest: {
        name: parsed.slug,
        display_name: parsed.displayName,
        description: parsed.description,
        allowed_tools: [],
      },
      instructions: parsed.instructions,
      files: parsedFiles,
      totalBytes,
    });
  }

  async function publishUploadDraft() {
    if (!uploadDraft) return;
    setImporting(true);
    setError("");
    try {
      const res = await request(
        `/skills/${uploadDraft.manifest.name}/versions`,
        "POST",
        {
          manifest: uploadDraft.manifest,
          instructions: uploadDraft.instructions,
          files: uploadDraft.files,
        },
      );
      onImported(res);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setImporting(false);
    }
  }

  const filtered = items.filter((it) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      it.folder_name.toLowerCase().includes(q) ||
      it.suggested_name.toLowerCase().includes(q) ||
      it.display_name.toLowerCase().includes(q) ||
      it.description.toLowerCase().includes(q) ||
      (it.root_dir || "").toLowerCase().includes(q)
    );
  });

  return (
    <Modal
      wide
      title="从本机选择或导入 Skill"
      onClose={onClose}
      footer={
        tab === "host" ? (
          <>
            <span className="footer-note">
              支持 3 层递归扫描、自定义常用目录与勾选剔除无关大目录，同步时保留排除规则。
            </span>
            <button onClick={onClose}>取消</button>
            <Button
              disabled={!detail || inspecting}
              onClick={() =>
                onOpenEditor({
                  manifest: {
                    ...detail!.manifest,
                    name: name.trim(),
                    display_name: displayName.trim(),
                    description: description.trim(),
                  },
                  instructions: detail!.instructions,
                  files: detail!.files,
                })
              }
            >
              载入编辑器微调
            </Button>
            <Button
              className="primary"
              loading={importing}
              disabled={!detail || detail.over_limit || inspecting}
              onClick={importHostSkill}
            >
              一键导入并发布
            </Button>
          </>
        ) : (
          <>
            <span className="footer-note">
              直接从你电脑选择包含 SKILL.md 的目录（自动跳过二进制与缓存目录）。
            </span>
            <button onClick={onClose}>取消</button>
            <Button
              disabled={!uploadDraft}
              onClick={() => onOpenEditor(uploadDraft!)}
            >
              载入编辑器微调
            </Button>
            <Button
              className="primary"
              loading={importing}
              disabled={!uploadDraft}
              onClick={publishUploadDraft}
            >
              发布 Skill
            </Button>
          </>
        )
      }
    >
      <div className="step-tabs" role="tablist" aria-label="Skill 导入方式">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "host"}
          className={tab === "host" ? "current" : ""}
          onClick={() => setTab("host")}
        >
          <span>1</span>后台本机目录
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "upload"}
          className={tab === "upload" ? "current" : ""}
          onClick={() => setTab("upload")}
        >
          <span>2</span>浏览器选择文件夹
        </button>
      </div>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      {tab === "host" ? (
        <div className="local-skill-browser">
          <div className="local-scan-bar">
            <input
              aria-label="自定义本机 Skill 目录路径"
              placeholder="输入后台本机目录路径，例如 ~/aihub-alert-triage/skills（留空扫描默认与常用目录）"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
            />
            <Button loading={scanning} onClick={() => scan(customPath, includeHidden)}>
              <FolderOpen size={15} />
              扫描目录
            </Button>
            <Button
              loading={savingRoots}
              disabled={!customPath.trim()}
              onClick={saveCustomRoot}
              title="保存为常用扫描目录，下次打开自动扫描"
            >
              <BookmarkPlus size={15} />
              存为常用
            </Button>
          </div>
          <div className="local-scan-options">
            <label className="template-req-check">
              <input
                type="checkbox"
                checked={includeHidden}
                onChange={(e) => {
                  const next = e.target.checked;
                  setIncludeHidden(next);
                  scan(customPath, next);
                }}
              />
              包含隐藏目录（例如 <code>.system</code>）
            </label>
            {roots.length > 0 && (
              <span className="muted local-roots-note">
                已扫描：{roots.join(" · ")}
              </span>
            )}
          </div>
          {customRoots.length > 0 && (
            <div className="local-roots-chips">
              <small>已保存常用目录：</small>
              {customRoots.map((r) => (
                <span className="local-root-chip" key={r}>
                  {r}
                  <button
                    type="button"
                    aria-label={`移除常用目录 ${r}`}
                    onClick={() => removeCustomRoot(r)}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="local-filter-bar">
            <Search size={14} />
            <input
              aria-label="筛选扫描到的 Skill"
              placeholder={`筛选 ${items.length} 个本机 Skill…`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="local-skill-split">
            <div className="local-skill-list" role="listbox" aria-label="本机 Skill 列表">
              {filtered.length === 0 ? (
                <div className="inline-empty">
                  {scanning ? "正在递归扫描本机目录…" : "未在当前目录下发现包含 SKILL.md 的目录"}
                </div>
              ) : (
                filtered.map((item) => (
                  <button
                    type="button"
                    key={item.source_path}
                    className={
                      "local-skill-item" +
                      (selected?.source_path === item.source_path ? " active" : "")
                    }
                    onClick={() => inspectItem(item)}
                  >
                    <div>
                      <strong>{item.display_name}</strong>
                      {item.already_installed && (
                        <span className="local-installed-pill">已导入</span>
                      )}
                    </div>
                    <small>{item.relative_dir || item.folder_name} → {item.suggested_name}</small>
                    <p>{item.description}</p>
                  </button>
                ))
              )}
            </div>

            <div className="local-skill-detail">
              {!selected ? (
                <div className="inline-empty">
                  点击左侧任意本机 Skill，即可检查文件与准备导入。
                </div>
              ) : inspecting && !detail ? (
                <div className="inline-empty">正在解析 SKILL.md 与目录文件…</div>
              ) : detail ? (
                <div>
                  <div className="local-source-path">
                    <Folder size={14} />
                    <span>{detail.source_path}</span>
                  </div>
                  <div className="form-grid">
                    <Field label="平台英文 ID">
                      <input
                        value={name}
                        pattern="[a-z][a-z0-9-]{1,63}"
                        onChange={(e) => setName(e.target.value)}
                      />
                    </Field>
                    <Field label="中文名称">
                      <input
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                      />
                    </Field>
                  </div>
                  <Field label="用途说明">
                    <input
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </Field>
                  <p className="muted">
                    已选 SKILL.md 与 {detail.file_count} 个附加文本文件，共{" "}
                    {Math.max(1, Math.round(detail.total_bytes / 1024))} KiB
                    {excludePaths.length > 0 ? `（已排除 ${excludePaths.length} 项）` : ""}。
                  </p>
                  {detail.warnings?.length > 0 && (
                    <div className="local-warnings">
                      {detail.warnings.map((w: string, i: number) => (
                        <p key={i}>{w}</p>
                      ))}
                    </div>
                  )}
                  {detail.top_dirs?.length > 0 && (
                    <div className="local-exclude-dirs">
                      <small>按子目录快速排除/保留（适合剔除 workspace 等大目录）：</small>
                      <div>
                        {detail.top_dirs.map((d: Obj) => (
                          <button
                            key={d.dir}
                            type="button"
                            className={"local-dir-toggle" + (d.excluded ? " excluded" : "")}
                            onClick={() => toggleExclude(d.dir)}
                          >
                            {d.excluded ? "已排除 " : "包含 "}
                            {d.dir} ({d.file_count} 文件 · {Math.max(1, Math.round(d.total_bytes / 1024))} KiB)
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {detail.all_files?.length > 0 && (
                    <details open={detail.over_limit || detail.all_files.length <= 15}>
                      <summary>包含文件勾选（共 {detail.all_files.length} 个文本文件）</summary>
                      <div className="local-file-checks">
                        {detail.all_files.map((f: Obj) => (
                          <label key={f.path}>
                            <input
                              type="checkbox"
                              checked={!f.excluded}
                              onChange={() => toggleExclude(f.path)}
                            />
                            <span>{f.path}</span>
                            <small>{Math.max(1, Math.round(f.bytes / 1024))} KiB</small>
                          </label>
                        ))}
                      </div>
                    </details>
                  )}
                  {detail.skipped_files?.length > 0 && (
                    <details>
                      <summary>已跳过文件 ({detail.skipped_files.length})</summary>
                      <ul className="local-file-list">
                        {detail.skipped_files.map((s: Obj, i: number) => (
                          <li key={i}>
                            {s.path} · {s.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div className="local-upload-box">
          <label className="local-upload-drop">
            <Upload size={22} />
            <strong>选择包含 SKILL.md 的本地文件夹</strong>
            <span>支持读取 scripts/、references/ 等文本资源</span>
            <input
              type="file"
              aria-label="选择本地 Skill 文件夹"
              onChange={handleFolderSelect}
              {...({ webkitdirectory: "", directory: "", multiple: true } as any)}
            />
          </label>
          {uploadDraft && (
            <div className="local-upload-summary">
              <strong>
                {uploadDraft.manifest.display_name} ({uploadDraft.manifest.name})
              </strong>
              <p>{uploadDraft.manifest.description}</p>
              <small>
                附加文件 {Object.keys(uploadDraft.files).length} 个 · 总计约{" "}
                {Math.max(1, Math.round(uploadDraft.totalBytes / 1024))} KiB
                {uploadSkipped.length > 0
                  ? ` · 已跳过 ${uploadSkipped.length} 个非文本文件`
                  : ""}
              </small>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
