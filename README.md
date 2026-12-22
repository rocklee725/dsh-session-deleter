# dsh-session-deleter（DSH 会话删除助手）

独立的 **DeepSeek Harness** 插件，零第三方运行时依赖，为 DSH 补齐原生「彻底删除会话」能力。

## 功能

1. **会话右键 / `...` 菜单「彻底删除会话」**
   - 在左侧栏任意会话上右键（或点 `...`），出现红色 **「彻底删除会话」** 选项。
   - 弹出二次确认框；确认后先调用 DSH 官方 `archiveSession(id, { stopActivity: true })` 停止活跃任务并让侧边栏立刻消失，再彻底清理本地聊天记录与缓存文件。
2. **「会话清理」工作台**
   - 挂载在左侧导航栏 **「会话清理」** 及「插件 → 已安装 → dsh-session-deleter」设置页。
   - 展示全部会话 / 已归档会话 / 活跃会话数量与磁盘占用，支持按状态筛选、逐条彻底删除、**一键清空全部已归档会话**。

## 安装方式

- **方式一（直接添加 Git 仓库）**：在 DSH「插件 → 添加插件」中输入：
  `https://github.com/rocklee725/dsh-session-deleter`
- **方式二（添加插件源，方便后续在「发现」页一键更新）**：
  `https://raw.githubusercontent.com/rocklee725/dsh-session-deleter/main/index.json`

## 安全机制

- 本地 HTTP 服务仅监听 `127.0.0.1:4319`，仅允许访问本地。
- 严格校验 `sessionId`（拦截 `..`、斜杠、空值等越界路径），删除前再次断言目标路径位于 `~/.dsh/sessions` 或 `~/.dsh/storages/session_projcache/sessions` 内。
- 不直接修改运行中的 `workspace.json`，避免与 DSH 桌面端产生写入冲突。
- 卸载插件时优雅关闭 HTTP 服务并释放 `4319` 端口。
