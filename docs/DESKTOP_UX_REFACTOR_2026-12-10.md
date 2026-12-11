# SkillPilot 桌面交互与排版重构验收（2026-12-10）

本轮完成 P0、P1、P2 的工作区实现，沿用 B 方案紫白工作室。三步任务编辑统一成全页工作台，关注配置和历史预演衔接，任务列表、运行记录与卡片设计形成往返路径。**施工验收阶段未部署；用户随后授权重启，已于 2026-12-10 19:37（北京时间）部署 8770。未提交或推送。** 部署证据见文末。

分支仍为 `feat/standalone-core`，HEAD 保持 `f49269ab75e0c14e52935d6823d9f223efa3d41d`。施工前已有未提交和未跟踪的任务管理、关注提醒等实现；本轮在其上增量修改，未回退或清理这些工作。

## 实现与逐项验收

| 优先级 / 要求 | 实现 | 验收证据 |
| --- | --- | --- |
| P0 · 统一任务容器 | `TaskEditor.tsx` 从 `main.tsx` 拆出；三步共用 max-width 1180px 全页、吸顶返回/名称/步骤/启用/保存条。去掉任务弹窗的全屏覆写，运行详情的全页布局独立保留 | 三步保存按钮坐标一致；已有任务第一步和第三步直接保存读回；新建/复制按步骤前进，未来步骤不可跳过 |
| P0 · 表单层次 | 前两步表单 760px；业务参数和补充指令在前，运行环境默认收起；计划输入实时显示中文说明、时区和后续三次时间 | 环境展开/收起；自定义 `0 22 * * *` 显示每天 22:00 与今天/明天/后天；只读接口不改任务、运行、冷却或 Outbox |
| P0 · 通知页重排 | 680px 左表单 + 右侧配置；工作目录折叠；群与 Bot 在独立弹窗选择，不在表单内展开。启用关注规则时，原通知时机变为只读解释并直达关注页 | 弹出选群前后主表单高度不变；通知时机接管、直达及草稿保存读回通过 |
| P0 · 自动预演与人员说明 | 进入关注页自动选历史结果并执行确定性预演，变更规则后自动更新；默认关注人为空时列出单独指定规则数与去重人数 | 自动预演前后业务 Run、模型作业、Outbox、冷却计数无变化；语义开关只作用于主动试跑 |
| P0 · 规则弹窗 | 名称与白话上下通栏；任务 CLI/API 默认复用，设置次级展开；高级条件、人员覆盖和冷却默认收起；解释下方提供单条历史只读试算 | 1440×900 普通规则弹窗正文无需滚动、底部按钮在视口内；高级区展开可内部滚动，首条条件与应用操作可达 |
| P0 · 卡片顶部规则名 | 原生卡片与 CardKit 的关注变量均附实际产生提醒的规则名；前两个名称 + 总数，过滤停用及已被冷却的规则，去重和清洗文本 | 单元测试与合成投递卡片断言；保留最多 20 人、29000 字节上限；已有历史卡片保持不变 |
| P1 · 高频任务管理 | 编辑主操作；“试跑（不发群）”；正式运行进入更多菜单并保留确认；关键词、Skill、目标群筛选；复制预填且停用 | 启停及确认、三类筛选、取消正式运行后无新增 Run、复制停用、新建引导与任务历史入口均通过 |
| P1 · 运行状态 | 增加“通知与提醒”微标，直接显示投递、@ 人数、无法判断、静默、试跑和失败；主动取消用中性文案 | 列表显示紫色已发群/@、琥珀无法判断、试跑未发送等；分页筛选及旧历史快照功能保留 |
| P1 · 卡片往返与减栏 | 任务草稿通过 sessionStorage 暂存后新标签页进入卡片设计，提供带任务名的返回入口；CardKit 模板列表改顶部选择器，内容为两栏 | 新标签页实际返回未保存任务名与第三步；CardKit 顶部选择器、两栏布局与原生卡片调整回归通过 |
| P2 · 视觉收口 | Skill 卡片最多两个能力标签、浅紫创建按钮；统一画布/紫色/琥珀语义，长路径与长名称不挤压表单 | 两组脚本及独立视觉检查在 1440×900 无页面横向溢出或脚本异常 |

常见 Cron 显示中文日程；复杂表达式保留原式与准确计算的后续三次时刻，避免误译。间隔计划展示保存前的时间预演，实际调度仍由原调度器负责。

## 交互与技术边界

- **试跑、预演、正式运行分开。** 试跑会执行 Agent，但平台不发通知；历史规则预演只判定已有结果，默认不调用语义模型；正式运行继续需要确认。任务停用不妨碍显式手动试跑，列表就近说明这一点。
- **保存边界保留。** 规则应用到任务草稿后仍须保存修订；切换 Bot/群后旧关注人失效仍拦截保存。卡片候选与任务草稿各自显式保存；离开未保存任务继续有保护。会话草稿仅保留 24 小时，卡片页的返回链接不绕过已有修订冲突检查。
- **运行摘要有来源。** 新 `/workbench/schedule-preview` 仅计算时间；`GET /runs` 新增 `notification_summary`，采用该次 Run 保存的关注判定与其 Outbox 当前投递状态，不读取当前任务规则来改写历史，不返回完整上下文或人员 ID。旧 `mention_evaluations` 兼容保留 @ 计数。
- **卡片没有伪造渲染。** 原生卡片为客户端近似预览；CardKit 页面提供变量解析和发送负载，官方组件排版仍需在官方设计器及真实客户端核对。没有在页面中伪装运行官方 CardKit 画布。
- **后端增量受限。** 新增 `desktop.py` 只读投影；修改 `notification_rules.py` / `delivery.py` 的展示名称注入及 `api.py` 对应只读字段。未改本轮基线的任务完成、失败、冷却、去重或语义引擎算法。

## 全量检查

| 命令 / 验收 | 最终结果 |
| --- | --- |
| `.venv/bin/ruff check backend/src tests scripts/workbench_ui_fixture.py` | 通过，All checks passed |
| `.venv/bin/pytest -q` | **198 passed in 56.04s**，保留原 189 项并新增 9 项桌面投影/通知名称边界用例 |
| `npm --prefix frontend run build` | TypeScript 与 Vite 构建通过 |
| `scripts/workbench_browser_smoke.mjs` | **10 组通过** |
| `scripts/notification_rules_browser_smoke.mjs` | **14 组通过** |
| `git diff --check` | 通过 |

工作台 10 组包含：手动/定时启停；57 条历史分页与筛选；606 条增量日志及中断恢复；草稿离开保护与 Skill 版本比较；三步同容器/自由保存/未来三次时间/独立选群/卡片草稿返回；复制与新建引导；筛选与正式运行确认；旧版只读导入并停用；卡片前后比较与受控自然语言调整；CardKit 减栏、Skill 标签减噪与断网保护。

关注提醒 14 组保留原首期 12 组能力回归：缺字段及缺基线严格 uncertain、静默门控、四种 delta、失败/超时/主动取消、冷却、白话编译和取消、成员分页权限、无工具语义与非法输出降级、Bot/群切换拦截、CardKit 变量能力限制、旧快照不可变及通用 Skill 事件；另补自动只读预演和本轮细节验收。语义超时由受控程序实际等待至时间上限后降级，**不是真实模型调用**。

最终夹具为 `.runtime/ux-refactor-20261210/final-fixture/`，仅监听 `127.0.0.1:8784`，受控 Agent 只读合成样例，通知使用假飞书 CLI。两组脚本均记录 **真实模型调用 0、真实飞书消息 0、pageerror 0**。界面看到的合成发送回执不代表真实飞书接收、阅读或实际 @ 到人。

验收结束后已关闭本轮创建的 8784 夹具，保留其私有数据与证据；最终进程、源码及发布资源复核见 `final-safety.json`。

## 独立检查及修正

按 oil-ui 的存量界面润色流程完成两份独立记录，**不打分**，也不把独立观察等同真实用户统计。

| 独立执行者 | 实际检查与发现 | 主执行者修正与复验 |
| --- | --- | --- |
| `/root/desktop_visual_review` | 核对当前页面尺寸、吸顶、路径收起、普通弹窗及自动预演；无阻断问题。指出 CardKit 勾选蓝色、历史选择器时间被任务名挤掉、长任务名换行居中 | 勾选改紫色；时间/方式/状态前置，完整任务名仍在来源与 title；名称左对齐。最终构建后以真实浏览器补核 |
| `/root/desktop_ux_walkthrough` | 未读源码、需求或预期路径，从页面自主完成新建手动任务 → 试跑 → 阅读报告。对“已停用但仍能试跑”有犹豫 | 保存区改为“保存后启用任务”，停用手动任务旁显示“仍可手动试跑”；最终工作台脚本验证可见说明与原启停行为 |

独立 UX 的“下载报告”在旧 Chromium 中未收到下载事件，记录为工具环境下未确认，没有据此断言产品下载故障。本轮未修改下载实现；页面内查看报告已走通。独立操作只修改自己的合成任务，未改变其他测试任务；两位执行者均已关闭浏览器。

独立记录：`.runtime/ux-refactor-20261210/independent-visual/review.md`、`independent-ux/ux-walkthrough.md`。最终三处视觉修正的量化补核在 `final-polish/result.json`。

## 1440×900 最终页面截图

以下全部来自最终前端构建、8784 合成夹具与实际浏览器。截图不含真实凭据、真实群数据或模型结果。

| 页面 | 截图 |
| --- | --- |
| 编辑第一步 · 窄表单与环境摘要 | [Step 1](assets/desktop-ux-step-1.png) |
| 编辑第二步 · 中文计划与未来三次 | [Step 2](assets/desktop-ux-step-2.png) |
| 编辑第三步 · 主表单与右摘要 | [Step 3](assets/desktop-ux-step-3.png) |
| 关注主屏 · 自动预演与单独关注人摘要 | [自动预演](assets/desktop-ux-watch.png) |
| 普通规则弹窗 · 一屏与即时试算 | [规则弹窗](assets/desktop-ux-rule.png) |
| 运行记录 · 通知提醒微标 | [运行记录](assets/desktop-ux-history.png) |
| CardKit · 顶部选择器与两栏 | [CardKit](assets/desktop-ux-cardkit.png) |
| 任务列表 · 筛选、主次动作与长名 | [任务列表](assets/desktop-ux-tasks.png) |
| 独立飞书群与机器人选择 | [选择弹窗](assets/desktop-ux-target-picker.png) |

## 安全核对与证据位置

施工前记录源码、原处理函数、静态文件与 PID 基线；以下为用户授权部署前的施工验收比对：

- `workbench.py`、`LegacyImport.tsx`、`tests/test_workbench.py`、`automations.py`、`workspace.css` 与本轮开始时哈希相同。
- 原 `task_enabled`、`configuration_check`、`preview_legacy`、`import_legacy_task`、`legacy_runs` 五个 API 处理函数逐字相同。按最新要求修改 `TaskWorkbench.tsx`、`RunHistory.tsx` 和两份浏览器脚本，以增加体验并回归原能力。
- 8770 发布目录的 **10 个静态文件哈希相同**；`.runtime/service.pid` 保持原值 `2391055`，该原进程仍存在。本轮没有访问 8770 网页或 API，没有重启、替换服务或覆盖发布资源。
- 未打开真实数据库，未改真实数据目录，未触发真实任务或消息，未执行提交、推送、切换或恢复分支命令。

所有过程数据、夹具和原始日志仅保留在本机 `.runtime/ux-refactor-20261210/`：`baseline.json`、`preservation.json`、`ruff-final.log`、`pytest-final.log`、`build-final.log`、`workbench-final.log`、`watch-final.log`、`final-workbench-evidence/result.json`、`final-watch-evidence/result.json`、独立检查及 `final-polish/`。最终截图的 SHA256、尺寸和来源索引见 `final-artifacts.json`。

本机旧沙箱的 TestClient 运行受环境限制；在宿主受控环境以同一 `.venv` 完成全量检查。旧 Chromium 的标准 API 差异只在浏览器测试上下文补兼容，不向产品注入测试结果。关注脚本的最终输出最初写到其默认证据目录，已按其 `result.json` 声明清单原样复制到本轮 `final-watch-evidence/`；来源记录见 `capture-origin.json`，未为整理证据额外运行任务。

复现时先启动一个全新的私有夹具目录，保持 8784；不要复用已有导入数据的夹具重跑“首次导入”验收，也不要指向真实站点：

```sh
PYTHONPATH=backend/src WORKBENCH_FIXTURE_PORT=8784 WORKBENCH_FIXTURE_DIR=.runtime/desktop-ux-new-fixture .venv/bin/python scripts/workbench_ui_fixture.py
```

在另一终端依次执行：

```sh
WORKBENCH_FIXTURE_PORT=8784 WORKBENCH_FIXTURE_DIR=.runtime/desktop-ux-new-fixture WORKBENCH_EVIDENCE_DIR=.runtime/desktop-ux-new-workbench node scripts/workbench_browser_smoke.mjs
WORKBENCH_FIXTURE_PORT=8784 WORKBENCH_FIXTURE_DIR=.runtime/desktop-ux-new-fixture WATCH_EVIDENCE_DIR=.runtime/desktop-ux-new-watch node scripts/notification_rules_browser_smoke.mjs
```

验证后只关闭自己启动的夹具进程。真实模型与飞书客户端验收、Git 提交/推送未执行；用户后续授权的部署记录如下。

## 用户后续授权部署（19:37）

用户要求“重启一下，我看看吧”后，已部署并正常重启 8770，访问地址 [SkillPilot](http://10.37.250.125:8770/)，构建为 `f49269a+desktop-ux-41d970a01c`。原进程 `2391055` 正常停止，新进程 `3233993`；LAN 转发进程 `3283176` 保持运行。

部署前核对无活动 Run、投递或模型作业，下一次自动计划距维护窗口约两小时；没有调整计划。保留启动参数、环境、数据与密钥路径，备份 SQLite、原静态资源及对应上一版后端代码后再替换。保留旧哈希资源，供已打开的页面继续加载。

本机和 LAN 的 live/ready 均返回 200，两种入口各 6 个新构建资源哈希一致。登录后的只读 API 确认实际构建、运行通知摘要及计划预演；真实页面只读检查任务筛选、三步同容器与保存位置、自动确定性关注预演、运行提醒微标、CardKit 顶部选择器和两栏布局，1440×900 无 pageerror、横向溢出或被拦截的副作用请求。未保存任务、调用语义模型、触发真实运行或发送消息。

部署及浏览器检查前后，原业务/配置表内容摘要一致（登录会话与审计除外）：**2 个任务、9 条 Run、5 条 Outbox**；投递尝试增量为 0，密钥元数据不变。没有提交或推送。

部署目录：`.runtime/deployments/20261210T113723Z-desktop-ux/`。其中 `platform.sqlite3` 为停服后一致性备份，`previous-static/` 与 `rollback-source/` 保留上一版本；`result.json`、`after-browser.json`、`browser-readonly/result.json` 和私有页面截图记录实际核验。备份目录仅本机私有，不随源码分发。
