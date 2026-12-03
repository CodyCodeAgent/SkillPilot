# 运行流程与时序

更新：2026-12-03。取数由 Agent 在执行 Skill 时发起。

## 1. 用户配置流程

```mermaid
flowchart LR
    I["安装并登录"] --> M["选择本机 Codex 登录或 API 模型"]
    M --> S["选择或编写 Skill"]
    S --> E["分别选择工作区与运行引擎"]
    E --> T["任务要求、时间与通知"]
    T --> P["运行 Agent 预览"]
    P --> V["检查结果与真实工具轨迹"]
    V --> ON["启用计划"]
```

无需把业务系统先注册到数据平台。模型认证、CLI/MCP 业务认证和通知认证分别准备。

## 2. 核心执行时序

```mermaid
sequenceDiagram
    participant S as 调度器
    participant DB as 平台存储
    participant W as 执行工作器
    participant A as Agent
    participant T as CLI脚本或MCP
    participant B as 业务系统
    participant D as 通知工作器
    S->>DB: 幂等接纳Run并推进日程
    W->>DB: 领取Run与确定版本
    W->>A: Skill、任务要求、工具与环境
    A->>A: 加载并理解Skill
    loop 按Skill需要且在预算内
        A->>T: 选择工具并调用
        T->>B: 获取资料或执行已授权操作
        B-->>T: 实际结果或错误
        T-->>A: 工具结果
        A->>A: 判断下一步或完成
    end
    A-->>W: 结构化结果与实际轨迹
    W->>DB: 事务保存报告、状态和Outbox
    D->>DB: 领取待投递结果
    D->>D: 调用配置的通知渠道
    D->>DB: 保存可信回执或unknown
```

这里没有工作器预取业务数据的步骤。特定业务查询属于工具与 Skill。

## 3. Run 状态机

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: 工作器领取
    queued --> cancelled: 取消或停用
    running --> completed: 结果事务提交
    running --> failed: 超时或执行失败
    running --> cancelling: 请求取消
    cancelling --> cancelled: 回收执行资源
    running --> interrupted: 中断恢复
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
    interrupted --> [*]
```

completed 表示 Agent 结果已提交，外部通知仍有独立状态。重新运行创建新 Run，不把旧终态改回执行中。

## 4. 通知状态机

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> sending: 领取
    sending --> sent: 取得有效回执
    sending --> pending: 明确可安全重试
    sending --> failed: 明确拒绝或重试耗尽
    sending --> unknown: 回执不明或中断
    failed --> pending: 人工重试
    unknown --> pending: 核实未接收并确认
    sent --> [*]
```

预览只保存自己的结果，不进入平台投递状态机。重试投递始终复用原投递，不重跑 Agent。
