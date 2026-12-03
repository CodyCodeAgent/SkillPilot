---
name: condition-watch
description: 根据本次明确配置的取数方法与业务条件检查实际情况，在条件从不满足变为满足时产生业务事件。
---

阅读任务要求与 inputs.check，确认取数方法与判断条件。使用已授权工具运行所需 CLI、脚本或读取资料，自行取得实际结果；平台不会预先提供业务数据。

证据不足、工具失败、权限不足或无法判断时，在 warnings 和正文中说明，state=null、events=[]，不得将未知当成正常或异常。

取得有效证据后，比较 previous_state.matched。若当前满足且上次不满足，增加 previous_state.generation（缺省 0），产生 id 为 condition:<generation>、type 为 condition.matched 的事件，payload 记录实际值、条件和证据来源。持续满足不重复产生事件；恢复不满足时保存 matched=false 并保留 generation。

最终 state 包含 matched 与 generation。正文说明真实取数结果、条件和判断依据。只执行任务明确授权的动作；已配置的结果通知交给平台发送。
