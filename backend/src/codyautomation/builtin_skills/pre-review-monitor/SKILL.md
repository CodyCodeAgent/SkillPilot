---
name: pre-review-monitor
description: 需要从已有 AI 预审监控后台的本机快照形成运行简报时使用，由 Agent 调用包内脚本取数，不触发生产采集或原告警。
---

## 执行方法

先读取此 Skill。然后用 exec_command 调用本包 scripts/collect.py，传入平台提供的 context_file：

使用提示上下文中的 python_executable 与 skill_directory 拼成命令：
python_executable "skill_directory/scripts/collect.py" --context "context_file"

所有路径作为独立带引号参数使用，不能把业务输入拼成任意 Shell 片段。collect.py 会从 context.inputs 读取快照路径和统计窗口，只读 SQLite 并返回实际统计。调度平台不会提前给出这些数据。

## 判断口径

- 按 Task 送审轮次统计，不将轮次当成项目数。
- task_status=5 且 overall_result 属于 1、2、3 为已有有效业务结论；红灯属于业务结论，不能当技术失败。
- task_status=6 为技术失败。
- 当前未完成范围为当前轮、主状态 AI 在审且未有有效结论。超时阈值来自快照原有配置。
- 比较 source_time 与 read_time，按 stale_after_minutes 判断是否过期。过期时标题明确标注“历史快照”，warnings 说明不能据此判断当前正常，state=null。
- 脚本失败或字段缺失时明确说明失败，不用零值或示例数据补齐，不调用生产数据库刷新。

## 输出

Agent 根据真实工具结果组织中文 Markdown：数据状态与截至时间、统计窗口、送审轮次、有效结论、技术失败、当前未完成、超时和通知队列。所有时间换算为北京时间。源未提供的事件数据标记“未提供”。

只输出聚合统计，不读取或发送业务材料正文。不确认、删除或重试原监控告警。报告和目标通知由平台在本次 Agent 成功返回后处理。
