# Gemini Skill 桌面界面更新与验收（2026-12-10）

按用户本轮纠正，将任务列表统一为「运行一次」：实际提交 `mode=execute`，Agent 正常执行，并遵循任务保存的通知目标、关注规则与通知门控。点击后展示真实目标供确认；停用任务也可运行一次，不恢复自动计划。旧版 `preview` 运行仍按历史事实标明「当时未发送」；关注规则的历史数据预演保持只读，不等同于执行任务。

安装并阅读了用户指定的 [google-gemini/demolab 的 gemini-frontend-design](https://github.com/google-gemini/demolab/tree/main/skills/gemini-frontend-design)。安装源为 `skills/gemini-frontend-design`，本机位置为 `~/.codex/skills/gemini-frontend-design/`。本轮使用该 Skill 的设计方法，没有调用 Gemini 模型或其他真实模型。

## 界面变化

- 保留现有紫白设计令牌，统一正文 13/14px 与分组标题 16px；页标题、品牌保留单独字号。侧栏收至 216px，并显示实际账号与连接状态。
- 任务状态、搜索和筛选合为一个列表工作区，表格收为五列：任务、触发计划、启停状态、最近执行与通知、操作。减少重复标签，长列表保留吸顶列头；「运行一次 / 编辑 / 更多」同排。
- 保留三步全页编辑和顶端保存操作，新建向导末步补齐底部「创建任务」。运行记录只保留一个有效刷新入口。
- 调整规则、卡片与配置表单字号和间距，修正 CardKit 输入框高度与对齐；修正 `#cards?skill=...&mode=template` 直达链接错误选中第一个 Skill 的问题。

在相同的 15 条合成任务、1440×900 视口下，对比截图的首屏完整任务由 4 条增加到 5 条，平均行高由 145px 降至 120px，首屏最小正文字号由 11px 提升至 13px。这是夹具中的布局测量，不代表真实业务效率指标。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| `.venv/bin/ruff check backend/src tests scripts/workbench_ui_fixture.py` | 通过 |
| `.venv/bin/pytest -q` | 198 passed in 57.77s |
| `npm --prefix frontend run build` | TypeScript / Vite 通过 |
| 8784 工作台浏览器验收 | 11 组通过，含正常执行、假飞书投递、停用任务不恢复计划、底部创建副本 |
| 8784 关注提醒浏览器验收 | 14 组通过，保留三态、语义超时、冷却、历史快照与 Bot 切换保护 |
| 最终桌面布局检查 | 1440×900、2560×1440；无页面异常，操作对齐、规则弹窗一屏、吸顶表头、CardKit 指定 Skill 与输入框对齐通过 |

独立视觉检查发现的 CardKit 对齐、运行记录重复刷新，以及独立 UX 走查发现的新建向导底部缺少提交按钮均已修正并复验。独立 UX 的合成报告业务内容质量与浏览器下载事件未获得完整验证，不据此宣称实际业务报告和下载交付已验收。真实模型、真实飞书客户端投递、官方 CardKit 客户端渲染不在本轮验证范围；仅验证现有协议和假 CLI 流程。按用户要求，本轮不增加手机端设计。

## 试用站点

2026-12-10 20:46（北京时间）已更新 [8770 试用站点](http://10.37.250.125:8770/#tasks)。采用先添加构建资源、再原子切换页面入口的方式，保留旧哈希资源供已打开的页面使用。后端进程 PID `3233993` 未重启，后端构建标识仍为 `f49269a+desktop-ux-41d970a01c`；新前端内容摘要为 `4248fecdd130e9152bbc4766a3ad2faafafddf1a73ed53d66a12ef080c795961`。

本机和 LAN 的 live/ready 均为 200，每个入口的 6 个新前端文件哈希均匹配。真实页面只读核对了任务列表、运行确认后取消、运行历史及 CardKit 直达链接，共 4 项。发布和浏览器核对前后业务/配置表摘要一致，保持 2 个任务、9 条运行、5 条 Outbox，新增运行和投递尝试均为 0。没有改任务配置、调用模型或发送真实消息；没有提交或推送。8784 专属夹具已停止，验收数据保留。

本轮开始时已有的工作区修改全部保留；29 个后端模块、旧版导入组件和原工作台测试相对本轮基线未变。不得将当前 Git 相对 HEAD 的所有改动归于本次前端更新。

## 桌面截图

以下图片均来自合成夹具，不含真实站点业务截图。

- [改造前任务列表](assets/gemini-ui-before-tasks.png) / [更新后任务列表](assets/gemini-ui-tasks.png)
- [任务编辑 Step 1](assets/gemini-ui-step-1.png) / [Step 2](assets/gemini-ui-step-2.png) / [Step 3](assets/gemini-ui-step-3.png)
- [关注预演](assets/gemini-ui-watch.png) / [规则弹窗](assets/gemini-ui-rule.png)
- [运行记录](assets/gemini-ui-history.png) / [CardKit 模板](assets/gemini-ui-cardkit.png)

## 本机证据

隔离验收保存在 `.runtime/gemini-redesign-20261210/`，包括 `ruff.log`、`pytest.log`、`build-final.log`、`final-workbench/result.json`、`final-watch/result.json`、`final-visual/result.json`、两份独立检查记录与 `final-cleanup.json`。

发布记录、资源备份、前后只读数据摘要和真实页面只读检查保存在 `.runtime/deployments/20261210T124623Z-gemini-frontend/`；汇总为 `.runtime/gemini-frontend-deployment-result.json`。这些私有运行证据不纳入源码交付。
