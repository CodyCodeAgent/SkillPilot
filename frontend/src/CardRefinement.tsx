import { UiSelect } from "./ui";
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Loader2,
  RotateCcw,
  Square,
  WandSparkles,
} from "lucide-react";

type Obj = Record<string, any>;
type Request = (
  path: string,
  method?: string,
  body?: any,
  headers?: Obj,
) => Promise<any>;
const active = (job: Obj | null) =>
  job && ["queued", "running"].includes(job.status);

export function CardRefinement({
  request,
  skillName,
  sourceKey,
  sourcePayload,
  spec,
  connections,
  onApply,
  onBusy,
  onUndo,
  canUndo,
  onFeedback,
  preferred,
}: {
  request: Request;
  skillName: string;
  sourceKey: string;
  sourcePayload: () => Obj;
  spec: Obj;
  connections: Obj[];
  onApply: (value: Obj) => void;
  onBusy: (busy: boolean) => void;
  onUndo: () => void;
  canUndo: boolean;
  onFeedback?: (message: string) => void;
  preferred?: Obj;
}) {
  const providers = connections.filter((c) =>
    ["engine", "model"].includes(c.kind),
  );
  const [provider, setProvider] = useState(
    providers.find((c) => c.kind === "engine")?.id || "default",
  );
  const selectionTouched = useRef(false);
  useEffect(() => {
    if (selectionTouched.current) return;
    const id = preferred?.engine_ref?.id || preferred?.model_ref?.id;
    if (id && providers.some((c) => c.id === id)) setProvider(id);
    else if (preferred?.executor === "codex") setProvider("default");
  }, [
    preferred?.executor,
    preferred?.engine_ref?.id,
    preferred?.model_ref?.id,
  ]);
  const [instruction, setInstruction] = useState("");
  const [submittedInstruction, setSubmittedInstruction] = useState("");
  const [job, setJob] = useState<Obj | null>(null);
  const [recent, setRecent] = useState<Obj[]>([]);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [previous, setPrevious] = useState<string | null>(null);
  const callbacks = useRef({ onApply, onBusy, onFeedback });
  callbacks.current = { onApply, onBusy, onFeedback };
  const launchedHere = useRef(false);
  const submitGuard = useRef(false);
  const attempt = useRef({ signature: "", key: "" });
  const isBusy = submitting || !!active(job);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    callbacks.current.onBusy(isBusy);
  }, [isBusy]);

  async function refresh() {
    const data = await request(
      "/cards/refinements?skill_name=" + encodeURIComponent(skillName),
    );
    let run: string | null = null;
    try {
      run = sourcePayload().source_run_id || null;
    } catch {
      return [];
    }
    const items = data.items.filter((item: Obj) => item.source_run_id === run);
    if (mounted.current) setRecent(items);
    return items;
  }
  useEffect(() => {
    refresh()
      .then((items) => {
        const pending = items.find((item: Obj) => active(item));
        if (pending && mounted.current) {
          launchedHere.current = false;
          setJob(pending);
        }
      })
      .catch(() => { });
  }, [skillName, sourceKey]);

  useEffect(() => {
    if (!active(job)) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const updated = await request("/cards/refinements/" + job!.id);
        if (!alive) return;
        setJob(updated);
        setError("");
        if (!active(updated)) {
          attempt.current = { signature: "", key: "" };
          if (updated.status === "completed") {
            if (launchedHere.current) {
              callbacks.current.onApply(updated.result);
              setPrevious(updated.id);
              setInstruction("");
            }
          } else {
            const message =
              updated.error?.message || "本次生成未完成，当前样式保留。";
            setError(message);
            callbacks.current.onFeedback?.(message);
          }
          await refresh();
          return;
        }
      } catch (e: any) {
        if (alive) setError("连接暂时中断，正在重新获取设计状态。" + e.message);
      }
      if (alive) timer = setTimeout(poll, 800);
    }
    timer = setTimeout(poll, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [job?.id, job?.status]);

  async function generate() {
    if (submitGuard.current || !instruction.trim()) return;
    submitGuard.current = true;
    setSubmittedInstruction(instruction.trim());
    setJob(null);
    setSubmitting(true);
    setError("");
    try {
      const selected = providers.find((c) => c.id === provider);
      if (provider !== "default" && !selected)
        throw new Error("所选引擎已不可用，请重新选择。");
      const body = {
        skill_name: skillName,
        ...sourcePayload(),
        spec,
        instruction: instruction.trim(),
        previous_job_id: previous,
        ...(selected
          ? {
            [selected.kind === "model" ? "model_ref" : "engine_ref"]: {
              id: selected.id,
              revision: selected.revision,
            },
          }
          : {}),
      };
      const signature = JSON.stringify(body);
      if (attempt.current.signature !== signature)
        attempt.current = {
          signature,
          key:
            "card-design-" +
            Date.now() +
            "-" +
            Math.random().toString(36).slice(2),
        };
      const value = await request("/cards/refinements", "POST", body, {
        "Idempotency-Key": attempt.current.key,
      });
      if (!mounted.current) return;
      launchedHere.current = true;
      setJob(value);
      if (value.status === "completed") {
        callbacks.current.onApply(value.result);
        setPrevious(value.id);
        setInstruction("");
      } else if (!active(value))
        setError(value.error?.message || "请修改描述后重新生成。");
      if (!active(value)) attempt.current = { signature: "", key: "" };
    } catch (e: any) {
      if (mounted.current) {
        setError(e.message);
        callbacks.current.onFeedback?.(e.message);
      }
    } finally {
      submitGuard.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }
  async function cancel() {
    if (!job || cancelling) return;
    setCancelling(true);
    launchedHere.current = false;
    try {
      const value = await request(
        "/cards/refinements/" + job.id + "/cancel",
        "POST",
      );
      setJob(value);
      attempt.current = { signature: "", key: "" };
      await refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCancelling(false);
    }
  }
  return (
    <div className="card-language-editor">
      <label className="card-control" htmlFor="card-design-provider">
        <span>设计引擎</span>
        <UiSelect
          id="card-design-provider"
          aria-label="设计引擎"
          value={provider}
          disabled={isBusy}
          onChange={(e) => {
            selectionTouched.current = true;
            setProvider(e.target.value);
          }}
        >
          <option value="default">默认 Codex CLI · 复用本机登录</option>
          {providers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.kind === "model"
                ? "API 模型"
                : (
                  {
                    codex: "Codex",
                    gemini: "Gemini",
                    trae: "Trae",
                    custom: "自定义 Agent",
                  } as Obj
                )[c.config.backend || "codex"]}{" "}
              · {c.name}
            </option>
          ))}
        </UiSelect>
      </label>

      <div className="card-language-thread">
        {!job && !isBusy && !error && !submittedInstruction && <div className="studio-assistant-welcome">
          <p>选择引擎，描述想改的布局、颜色或内容展示。数值继续绑定实际结果。</p>
          <div className="studio-prompts">{["把异常指标放在第一排", "标题用蓝色，指标保持两列", "明细默认折叠，突出关键结论"].map((prompt) => <button key={prompt} onClick={() => { setInstruction(prompt); document.getElementById("card-design-instruction")?.focus(); }}>{prompt}</button>)}</div>
        </div>}
        {(submittedInstruction || job?.instruction) && <p className="studio-user-request">{submittedInstruction || job?.instruction}</p>}
        {isBusy && (
          <div className="card-language-progress" role="status">
            <Loader2 size={15} className="spin" />
            <span>{job?.progress || "正在提交设计请求"}</span>
            <button disabled={!job || cancelling} onClick={cancel}>
              <Square size={12} />
              {cancelling ? "正在取消" : "取消生成"}
            </button>
          </div>
        )}
        {error && (
          <p className="banner error" role="alert">
            {error}
          </p>
        )}
        {job?.status === "cancelled" && (
          <p className="card-control-help" role="status">
            已取消生成，当前草稿保留。
          </p>
        )}
        {job?.status === "completed" && (
          <div className="card-language-result" role="status">
            <strong>
              <Check size={16} />
              {job.result.changed === false
                ? "本轮未改变布局"
                : launchedHere.current ? "调整已加入预览" : "调整已生成 · 可载入预览"}
            </strong>
            <p>{job.result.summary}</p>
            {job.result.model_summary && (
              <details className="card-model-summary">
                <summary>模型说明</summary>
                <p>{job.result.model_summary}</p>
              </details>
            )}
            {!launchedHere.current && (
              <button
                onClick={() => {
                  onApply(job.result);
                  setError("");
                  setPrevious(job.id);
                  launchedHere.current = true;
                }}
              >
                载入预览
                <ArrowUpRight size={14} />
              </button>
            )}
          </div>
        )}
        {!!recent.filter((item) => item.status === "completed").length && (
          <details className="card-language-history">
            <summary>最近的调整</summary>
            {recent
              .filter((item) => item.status === "completed")
              .slice(0, 3)
              .map((item) => (
                <div key={item.id}>
                  <p>{item.instruction}</p>
                  <small>
                    {item.provider.name} ·{" "}
                    {new Date(item.created_at).toLocaleTimeString("zh-CN", {
                      hourCycle: "h23",
                    })}
                  </small>
                  <button
                    disabled={isBusy}
                    onClick={() => {
                      setJob(item);
                      setSubmittedInstruction(item.instruction || "");
                      onApply(item.result);
                      setError("");
                      setPrevious(item.id);
                      launchedHere.current = true;
                    }}
                  >
                    载入预览
                  </button>
                </div>
              ))}
          </details>
        )}

      </div>
      <div className="studio-composer">
        <label className="card-control" htmlFor="card-design-instruction">
          <span>调整要求</span>
          <textarea
            id="card-design-instruction"
            aria-label="自然语言调整要求"
            rows={4}
            maxLength={3000}
            disabled={isBusy}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !isBusy && instruction.trim()) { e.preventDefault(); generate(); } }}
            placeholder="描述你想怎么改…"
          />
        </label>
        <p className="card-language-cost">
          Ctrl / ⌘ + Enter 生成 · 使用所选模型额度
        </p>
        <div className="card-language-actions">
          <button
            className="primary"
            disabled={isBusy || !instruction.trim()}
            onClick={generate}
          >
            {isBusy ? (
              <Loader2 className="spin" size={16} />
            ) : (
              <WandSparkles size={16} />
            )}{" "}
            {isBusy ? "正在生成" : "生成调整"}
          </button>
          <button
            disabled={isBusy || !canUndo}
            onClick={() => {
              setPrevious(null);
              launchedHere.current = false;
              onUndo();
            }}
          >
            <RotateCcw size={15} />
            撤回上次调整
          </button>
        </div>

      </div>
    </div>
  );
}
