import React, { useEffect, useState } from "react";
import { Clock, Loader2 } from "lucide-react";
import { Obj } from "./ui";

function nextLabel(stamp: number, zone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  const day = (value: number) => {
    const parts = formatter.formatToParts(value), read = (type: string) => Number(parts.find(part => part.type === type)?.value);
    return Date.UTC(read("year"), read("month") - 1, read("day"));
  };
  const offset = (day(stamp) - day(Date.now())) / 86400000;
  const clock = new Date(stamp).toLocaleTimeString("zh-CN", { timeZone: zone, hour12: false, hour: "2-digit", minute: "2-digit" });
  return offset >= 0 && offset <= 2 ? ["今天", "明天", "后天"][offset] + " " + clock : new Date(stamp).toLocaleString("zh-CN", { timeZone: zone, hour12: false });
}
export function SchedulePreview({ trigger, request }: any) {
  const [value, setValue] = useState<Obj | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const fingerprint = JSON.stringify(trigger);
  useEffect(() => {
    const controller = new AbortController();
    setValue(null); setError(""); setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const value = await request("/workbench/schedule-preview", "POST", { trigger: JSON.parse(fingerprint) }, {}, controller.signal);
        if (!controller.signal.aborted) setValue(value);
      } catch (error: any) { if (!controller.signal.aborted) setError("计划暂不可用，请核对 Cron、间隔和时区。" + error.message); }
      finally { if (!controller.signal.aborted) setBusy(false); }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [fingerprint, request]);
  return <section className="schedule-preview" data-schedule-preview aria-live="polite">
    <strong><Clock size={16} />{busy ? "正在核对计划…" : value?.explanation || "请核对触发计划"}</strong>
    {error && <p className="form-error" role="alert">{error}</p>}
    {value && <><small>{value.timezone} · 仅计算后续时间，不会触发任务</small>{value.next_occurrences.length > 0 && <ol aria-label="未来三次触发时间">{value.next_occurrences.map((stamp: number) => <li key={stamp}><Clock size={13} />{nextLabel(stamp, value.timezone)}</li>)}</ol>}</>}
    {busy && <Loader2 size={14} className="spin" />}
  </section>;
}
