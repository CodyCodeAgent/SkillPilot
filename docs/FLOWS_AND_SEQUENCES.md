# CodyAutomation 运行流程与时序

日期：2026-12-03。状态：设计草案。对象与协议以 [详细设计](DETAILED_DESIGN.md) 为准。

## 1. 从安装到首次业务运行

```mermaid
flowchart TD
    INSTALL["安装并启动"] --> INIT["初始化数据、主密钥与管理员"]
    INIT --> LOGIN["登录工作台"]
    LOGIN --> DEMO["预览内置示例：明确标记示例数据"]
    DEMO --> REPORT["查看真实执行生成的本地报告"]
    REPORT --> SOURCE["配置实际数据源"]
    SOURCE --> MODE{"是否使用 AI Skill"}
    MODE -->|是| MODEL["配置模型服务、Key 与模型"]
    MODE -->|否| SKILL["选择或发布确定版本 Skill"]
    MODEL --> SKILL
    SKILL --> TASK["填写参数并预览"]
    TASK --> CHECK{"报告与源时间是否正确"}
    CHECK -->|否| TASK
    CHECK -->|是| CHANNEL["配置目标并显式发送测试卡片"]
    CHANNEL --> SCHEDULE["选择日程与结果动作，启用任务"]
    SCHEDULE --> RUN["按计划正式运行，查看回执"]
```

示例报告验证平台能运行，不代表真实业务接入已经完成。连接测试区分只读连通检查与会产生外发动作的卡片测试。

## 2. 触发与执行流程

```mermaid
flowchart TD
    IN["手动 / 定时 / Webhook"] --> AUTH["认证、参数与体积检查"]
    AUTH --> DUP{"触发标识是否已存在"}
    DUP -->|是| OLD["返回原 Run ID"]
    DUP -->|否| ADMIT["检查启用状态、占用与容量"]
    ADMIT --> SNAP["同一事务：排队 Run、快照、占用与定时推进"]
    SNAP --> CLAIM["工作器领取并记录执行 token"]
    CLAIM --> EXEC["按固定版本执行 Skill"]
    EXEC --> VALID{"执行与结果校验是否成功"}
    VALID -->|否| FAIL["保存失败，释放占用，保留业务状态"]
    VALID -->|是| PREVIEW{"是否预览"}
    PREVIEW -->|是| PREVIEWOUT["只保存该次预览报告与运行结果"]
    PREVIEW -->|否| POLICY["检查源新鲜度与动作条件"]
    POLICY --> TX["同一事务保存报告、状态、事件消费、投递与终态"]
    TX --> DISPATCH["独立投递循环处理外部动作"]
    DISPATCH --> RECEIPT["保存动作回执或待核实状态"]
```

图中“检查”拒绝的请求返回明确错误，不创建半条 Run。执行失败不触发成功动作；预览不消费业务事件，不推进游标。用户取消与进程恢复路径见下方状态机。

## 3. Run 状态机

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: 领取任务
    queued --> cancelled: 用户取消或停用任务
    running --> completed: 成功提交输出事务
    running --> failed: 执行或校验失败
    running --> cancelling: 用户取消
    cancelling --> cancelled: 资源回收完成
    running --> interrupted: 服务中断后恢复
    cancelling --> cancelled: 恢复时收敛
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
    interrupted --> [*]
```

预览也使用这组状态，mode 用独立字段区分。重新执行创建新 Run，并记录来源引用；旧 Run 不从终态偷偷回到 running。completed 只表示本次平台执行阶段完成，投递仍有独立状态。

## 4. Delivery 状态机

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> sending: 领取到期投递
    sending --> sent: 适配器确认有效回执
    sending --> pending: 明确可安全重试并退避
    sending --> failed: 明确拒绝或重试耗尽
    sending --> unknown: 超时或缺失可信回执
    sending --> unknown: 进程中断后恢复
    failed --> pending: 管理员重试
    unknown --> pending: 已核实未收到并确认重试
    sent --> [*]
```

sent 不代表成员已读。重试始终复用同一投递 ID 和幂等键，不创建新的 Skill 执行。

## 5. 一次定时运行的时序

```mermaid
sequenceDiagram
    participant S as 调度循环
    participant DB as 平台数据库
    participant W as 执行工作器
    participant E as 执行器
    participant D as 投递工作器
    participant F as 飞书或业务接口
    S->>DB: 查找到期计划
    S->>DB: 事务接纳 Run 并推进日程
    DB-->>S: queued Run ID
    W->>DB: 原子领取任务与执行 token
    W->>E: 输入快照、Skill 版本与预算
    E-->>W: SkillResult
    W->>W: 校验输出与新鲜度
    W->>DB: 事务保存报告、状态、消费、Outbox 与 completed
    DB-->>W: 提交成功
    D->>DB: 领取 pending 投递
    D->>F: 按目标修订发送并携带稳定标识
    F-->>D: 接收结果
    D->>DB: 保存回执或 unknown
```

外部网络不占结果事务。执行和投递的循环独立，不因一次消息请求等待而停止计划扫描。

## 6. Webhook 与重复事件的时序

```mermaid
sequenceDiagram
    participant U as 上游系统
    participant API as Webhook 接口
    participant DB as 平台数据库
    participant W as 执行工作器
    U->>API: 事件、独立 token、Idempotency-Key
    API->>API: 鉴权、体积限制与任务检查
    API->>DB: 幂等查找与原子接纳
    DB-->>API: 新 Run ID
    API-->>U: 202 已接纳
    U->>API: 因网络重试同一事件标识
    API->>DB: 查询同一触发键
    DB-->>API: 原 Run ID
    API-->>U: 202 duplicate=true
    W->>DB: 只领取一次执行
```

鉴权失败不暴露任务配置。停用、忙碌和容量不足返回不同错误，上游按回执处理，不能换事件 ID 来绕过去重。

## 7. AI 与工具调用的时序

```mermaid
sequenceDiagram
    participant W as 平台工作器
    participant E as AI 执行器适配层
    participant M as 大模型
    participant T as 获准工具
    participant S as 已配置数据源
    W->>E: Skill 指令、输入、状态、预算与工具范围
    E->>M: 请求模型处理任务
    loop 在调用与时间预算内
        M-->>E: 请求工具和参数
        E->>E: 检查工具白名单与参数
        E->>T: 执行工具调用
        T->>S: 使用服务端连接读取
        S-->>T: 数据、源时间或错误
        T-->>E: 数据与来源记录
        E->>M: 返回工具结果
    end
    M-->>E: 返回结构化结果
    E->>E: 校验，必要时一次格式修正
    E-->>W: 结果与实际工具事件
```

API Key 只参与模型认证。数据凭据和消息发送目标不因模型提出请求而自动开放。调用范围不满足权限时返回工具错误，不能执行提示词中临时指定的命令或目标。

## 8. 服务中断与恢复时序

```mermaid
sequenceDiagram
    participant P as 新服务进程
    participant L as 数据目录锁
    participant DB as 平台数据库
    participant W as 后台循环
    P->>L: 申请单实例锁
    L-->>P: 旧进程不再持有锁
    P->>DB: 检查迁移与必需配置
    P->>DB: 保留 queued；将 running 标记 interrupted
    P->>DB: 将 cancelling 收敛为 cancelled
    P->>DB: 将 sending 投递标记 unknown
    P->>W: 启动调度、执行与投递循环
    P-->>P: 就绪检查成功
```

running 不自动重放，避免外部副作用结果不明。数据库已有加密连接但主密钥缺失时，不得生成新密钥覆盖；启动应明确失败并引导恢复正确密钥。

## 9. 数据过期处理

```mermaid
flowchart TD
    READ["读取数据与源时间"] --> FRESH{"新鲜度是否符合要求"}
    FRESH -->|是| NORMAL["正常生成结果与业务事件"]
    FRESH -->|否| POLICY{"任务的新鲜度策略"}
    POLICY -->|严格| FAIL["运行失败，不推进业务状态"]
    POLICY -->|警告| HISTORY["报告标记历史快照，保留成功游标"]
    HISTORY --> ACTION["仅执行允许的报告通知，阻止依赖新鲜数据的业务动作"]
```

数据缺失与数据为零是不同情况。真实监控插件必须保留原口径，不能用示例数据或空结果掩盖采集故障。

## 10. 图与实现的核对点

- 接纳与输出的两组本地事务均要有失败回滚测试。
- 所有终态均释放对应占用；迟到输出不能覆盖取消或中断结果。
- 消息回执不改变原业务执行状态；业务执行完成不伪装为消息已送达。
- 所有重试都要明确是重试触发、重建 Run，还是重试 Delivery。
- 代码接口与状态改变时，同步更新本文件和 [验收方案](DELIVERY_AND_ACCEPTANCE.md)。
