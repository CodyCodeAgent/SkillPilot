# 另一台机器获取完整 SkillPilot 源码

2026-12-11，用户明确要求把旧机的完整工作树提交并推送，供其他 Agent 拉取。本次源码交付分支为 **`feat/standalone-core`**，仓库为公开的 **`CodyCodeAgent/SkillPilot`**；具体提交 SHA 以本次发布回报及远端分支核对为准。

## 为什么只拉 main 不够

本次交付前，远端 `main` 仍为 `f49269a`。后续任务工作台、关注与提醒 Phase 1 + Phase 2、桌面动线重构和 Gemini Skill 界面更新都存在于旧机尚未提交的工作树；若只复制新组件，或用 `f49269a` 的 `main.tsx` 补齐文件，会缺少新页面接线。

本次提交一并包含当前前后端、测试、锁文件和文字设计文档。按用户后续明确要求，**不发布图片**，原机的 `docs/assets/*.png` 保留在本地并被忽略；较早文档里的图片链接仅作原机本地参考，新机器可用隔离夹具重新截图。缺少这些文档图片不影响产品构建和工作流接线。

`frontend/src/main.tsx`、`frontend/src/style.css`、`frontend/package.json` 本身一直存在于旧机仓库，其中 package.json 原先已被 Git 跟踪；此前它们不完整是迁移副本/旧分支的问题。

运行数据、真实数据库、密钥、账号会话、`.runtime/`、虚拟环境、node_modules、构建输出与私有运行截图均不属于源码交付。新机器需要重新安装依赖、初始化自己的数据和配置。

## 推荐：新目录克隆，保留已有迁移副本

已有迁移目录含未提交优化或未跟踪文件时，不要直接 reset、clean 或强行覆盖。最稳妥的方式是克隆到新目录，再由接手 Agent 按需比较自己的改动：

```sh
git clone --branch feat/standalone-core --single-branch https://github.com/CodyCodeAgent/SkillPilot.git SkillPilot-full
cd SkillPilot-full
git rev-parse HEAD
git status -sb
```

这次只推送 `feat/standalone-core`，**没有更新 main**。默认克隆 main 或仅执行 `git pull origin main` 仍会拿到较早版本。公开仓库可通过 HTTPS 读取，无需验证旧机 SSH 主机密钥或访问旧机文件系统。

可以用以下文件确认拿到了完整版本：

```sh
git ls-tree -r --name-only HEAD -- frontend/src/main.tsx frontend/src/style.css frontend/package.json frontend/package-lock.json frontend/src/TaskEditor.tsx frontend/src/WatchRulesPanel.tsx frontend/src/WatchRuleModal.tsx frontend/src/WatchRunDetail.tsx backend/src/codyautomation/notification_rules.py backend/src/codyautomation/watch_drafts.py docs/AGENT_HANDOFF_2026-12-10.md
```

现有 Git 仓库若没有本地改动，也可先 `git fetch origin feat/standalone-core`，核对 `FETCH_HEAD` 与发布回报 SHA 后，再按自己的分支安排接入；不要在未检查工作区时自动合并或丢弃原修改。

## 本机安装与隔离预览

需要 Python 3.12+、适配锁文件的 Node/npm。示例中的 `python3` 必须实际满足版本要求：

```sh
python3 --version
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
npm --prefix frontend ci
npm --prefix frontend run build
```

Python 核心 CLI 功能不要求可选 AI SDK；API 引擎按已有安装说明配置。真实模型和飞书身份不随代码迁移，不能因为页面构建成功就宣称真实业务可运行。

验证界面优先使用仓库自带的 8784 夹具，它会生成受控 Agent、假飞书 CLI 和合成数据，不要求真实账号：

```sh
PYTHONPATH=backend/src WORKBENCH_FIXTURE_PORT=8784 WORKBENCH_FIXTURE_DIR="$PWD/.runtime/other-agent-fresh-001" .venv/bin/python scripts/workbench_ui_fixture.py
```

先确认端口空闲，并为本轮选择全新目录。浏览器访问 `http://127.0.0.1:8784/`，使用夹具生成的本地初始化方式登录；不把夹具凭据用于真实实例。浏览器验收脚本、截图要求和完整命令见交接文档。

## 接着做什么

1. 先读 [最新 Agent 交接](AGENT_HANDOFF_2026-12-10.md)、[设计基线](../DESIGN.md) 和 [最新 UI 验收](GEMINI_UI_REFRESH_2026-12-10.md)，以实际源码和本次提交为准。交接中“尚未提交”描述的是 12 月 10 日现场，已由本次完整源码提交解决。
2. 任务列表「运行一次」提交 `mode=execute` 并遵循保存的通知规则；关注规则历史预演、卡片预览保持只读。这些接线不要用旧版基础文件覆盖。
3. 另一会话提出的 `tokens.css`、风格 C、`design-taste-frontend` 的 2/2/7、1440×900 的 2× 截图，是接下来按用户要求继续优化的范围，**本次只同步当前代码，没有声称已经实现这些新设计要求**。
4. 本仓库不能补齐另一会话未提供的“第二至第四部分”消息。接手者以用户实际提供的截图和设计内容为准，不自行编造缺失要求。
5. 后续改动在新机/隔离实例验收；不要连到旧机 8770 触发任务、测试发群或修改真实配置。本次推送没有重新部署或重启旧站点。
