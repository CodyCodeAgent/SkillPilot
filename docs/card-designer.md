# 通用卡片设计

卡片是运行结果的展示层。Agent 按 Skill 取数、分析并返回 `title/body/data/warnings`；卡片设计只绑定这些字段，不查询业务系统、不重算业务指标。界面面向桌面 Web。

## 使用方式

1. 打开“卡片设计”，选择 Skill 和已完成的运行结果；没有结果时使用字段占位，或粘贴样例结果 JSON。
2. 点击“按 Skill 自动设计”。优先采用结果内 Agent 提供的 `presentation`，再采用 Skill 清单的 `presentation`；没有合法建议时，根据实际数值和对象数组生成指标与表格。
3. 在基础样式、指标、内容区块中修改主题、标题、列数、数据字段、单位、口径和顺序。JSON 页可编辑完整的通用样式，包括表格列与图表分类字段。
4. 右侧根据所选数据实时预览。保存时可设为此 Skill 的默认样式；“另存为”创建独立样式。导出得到可发送的飞书原生 JSON 2.0。
5. 在任务“结果与通知”选择“自动”、已保存样式或简版文本。“自动”使用接纳运行时的 Skill 默认样式，否则按结果与 Skill 生成布局；指定样式固定到所选修订。

预览布局不会运行 Agent 或创建平台通知。任务预览仍会运行 Agent，其工具权限规则不变。“发送测试卡片”需选择已配置的飞书目标并确认，会实际发送一张卡片；发送身份、目标校验与正式投递相同。

## 组件与数据约束

| 组件 | 数据要求 | 展示方式 |
| --- | --- | --- |
| 指标 | 结果中的单值 | 2/3/4 列，名称、数值、单位与口径 |
| 文本 | 结果字段 | 有界摘要，可折叠；完整报告留在工作台 |
| 信息分组 | 对象 | 按选定字段显示名称和值 |
| 表格 | 对象数组，或现有正文中的 Markdown 表格 | 原生 table，最多 6 列、10 行；不重新计算 |
| 条形图 | 分类字段与有限数值组成的对象数组 | 原生 VChart，保留源数据顺序 |
| 趋势图 | Skill 提供的真实历史序列 | 原生 VChart，不从单次汇总编造历史 |
| 漏斗 | 明确同一统计口径，非负且逐阶段不增加的数据 | 需要 Skill/操作者确认阶段包含关系；不满足时展示原因 |
| 链接 | HTTP(S) 地址 | 报告与运行详情深链，或结果中的已校验地址 |

绑定路径只允许 `title/body/data/warnings/run_id/task_name/run_url` 及其子字段，不支持表达式、任意脚本、HTML/CSS 注入或外部模板执行。自定义是对通用组件和主题的配置。缺失、null 与数值 0 分开显示；不能用当前快照和窗口累计混合推导漏斗。Agent 执行完成不代表业务健康，卡片颜色由业务严重性、关注字段和数据提示决定。

## Skill 与 Agent 协议

Skill 清单的可选 `presentation` 与运行结果的可选 `presentation` 都采用同一份 `CardSpec`。核心定义在 `backend/src/codyautomation/card_models.py`，校验拒绝未知字段。

```json
{
  "theme": "auto",
  "columns": 2,
  "attention_paths": ["data.alert_count"],
  "metrics": [
    {"path": "data.hosts", "label": "巡检节点", "unit": "个", "scope": "本次巡检"},
    {"path": "data.alert_count", "label": "待处理告警", "unit": "项", "tone": "warning"}
  ],
  "blocks": [
    {"id": "history", "kind": "line", "title": "CPU 趋势", "path": "data.history", "label_key": "time", "value_key": "value", "scope": "同一节点等间隔采样"},
    {"id": "alerts", "kind": "table", "title": "告警明细", "path": "data.alerts", "columns": [{"key": "name", "label": "节点"}, {"key": "message", "label": "现象"}]}
  ],
  "report_base_url": "https://your-workbench.example"
}
```

业务数据例如 `{"hosts":12,"alert_count":2,"history":[{"time":"09:00","value":23},{"time":"10:00","value":31}],"alerts":[{"name":"node-a","message":"负载升高"}]}`，仍由 Agent 的工具按 Skill 获取。

Codex/Gemini/Trae CLI 适配器使用 `presentation_json` 字符串承载该可选对象；Cody SDK 与自定义 Agent 可返回 `skill_result.presentation` 对象。展示建议无效时回退基础布局，不把错误展示建议当作业务结论。自动设计页面复用已有建议和结果，不额外调用模型。

## 持久化与通知

`card_designs` 保存名称、Skill 和当前修订；`card_design_versions` 保存不可变样式、设计用数据与来源；`card_defaults` 指向 Skill 默认修订。更新带 `expected_revision`，冲突返回 409，避免覆盖他人的修改。

运行接纳事务固定默认样式和指定样式快照。完成时将通用布局解析为预览数据和飞书原生卡片，保存到 Run 上下文；正式通知将卡片快照写入 Outbox。重试原 Delivery 使用原快照，后续修改样式不改变排队/执行中运行及已产生的通知，也不重置业务状态代次。卡片无法编译时保留业务报告，通知明确失败，不把它改记为业务失败。

表格保持在飞书 JSON 2.0 body 根层，按钮使用 `open_url` 行为，不包含业务写操作回调。单卡最多 12 个指标、10 个区块、3 个图表；按 UTF-8 28KB 保守限制编译后的内容，过大时要求减少区块/行数。浏览器近似展示同一份组件和字段值，实际字体、间距与客户端版本相关。

## 管理接口

所有接口复用工作台会话和写操作 CSRF 校验。

| 方法与路径（`/api/v1`） | 作用 |
| --- | --- |
| GET `/cards/sources?skill_name=…` | 当前 Skill 已完成的运行来源 |
| POST `/cards/suggest` | 按 Skill/结果生成布局和预览 |
| POST `/cards/preview` | 校验样式，返回通用预览和原生 JSON |
| GET `/cards/designs` | 已保存样式与默认标记 |
| GET `/cards/designs/{id}?revision=…` | 读取指定或当前修订 |
| POST `/cards/designs` | 新建样式，可设置 Skill 默认 |
| PUT `/cards/designs/{id}` | 带修订校验更新样式 |
| POST `/cards/test` | 明确确认后的单次测试发送，保存审计回执 |

飞书结构参考：[JSON 2.0 组件](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/component-json-v2-overview)、[富文本与字体枚举](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/rich-text)、[颜色枚举](https://open.feishu.cn/document/feishu-cards/enumerations-for-fields-related-to-color)。

升级已使用的实例时，安装器保留已有内置 Skill。需要新的展示建议时，可以为该 Skill 发布含 presentation 的新版本，再保存为默认卡片；已有任务仍使用原 Skill 版本。卡片设计页读取最新展示建议，接纳运行时使用已保存的默认卡片。
