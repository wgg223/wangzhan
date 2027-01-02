# AI 聊天沙箱扩展机制 RFC（多租户安全架构）

- **状态**：部分落地（v2027.01.02-4 已实现零 `allow-same-origin` 沙盒 iframe 通用虚拟宿主桥、`frameToken` 校验 `postMessage` 总线与伴生表 `<dw_lore>` 同步；第三方插件市场审核流程仍为 Draft）
- **目标**：在不引入任意本地 JS 执行（避免多租户 XSS 与提权）的前提下，为 `this web` 的 AI 聊天模块提供受控、可审核、可撤销的插件与 UI 扩展能力。

## 1. 安全红线

1. **严禁任意 JS 执行**：扩展不得在宿主主页面上下文或 Node 主进程内运行未签名第三方 JS。
2. **严格 iframe 沙箱**：UI 扩展必须运行于 `sandbox="allow-scripts allow-forms"`（**严禁** `allow-same-origin`），通过 `postMessage` + 每帧随机 `frameToken` 通信。
3. **显式权限声明**：所有扩展必须提供 `manifest.json`，用户启用与后台审批时逐项展示所需权限。

## 2. Manifest 规范

```json
{
  "id": "example.dice-tracker",
  "name": "跑团骰子追踪器",
  "version": "1.0.0",
  "author": "community",
  "permissions": ["chat.read_current", "vars.read", "vars.write", "slash.register"],
  "hooks": ["onAfterReply", "onBeforeContext"],
  "ui": {
    "entry": "ui/panel.html",
    "slot": "right_panel_tab",
    "title": "骰子面板"
  }
}
```

## 3. 服务端 Hook 白名单生命周期

仅允许声明式 JSON 规则或受限沙箱工作流挂载以下白名单钩子（超时 ≤500ms、单次内存限额 ≤16MB）：

| Hook | 触发时机 | 可读数据 | 可写能力 |
| --- | --- | --- | --- |
| `onBeforeContext` | 上下文组装前 | 当前消息摘录、会话变量 | 注入只读提示块（受 Token 预算限制） |
| `onAfterReply` | AI 回复完成后 | 回复正文、角色元信息 | 更新会话变量 `ai_conv_vars` / 触发 UI 快照 |
| `onSlashCommand` | 执行自定义斜杠指令 | 命令参数 | 返还显示提示或追加待发消息 |

## 4. 审核与治理

- 上传扩展包默认进入「待审核」状态，由持有 `aichat.manage` 权限的管理员审阅 `manifest.json` 权限与静态规则后方可全站上架。
- 所有扩展调用记录写入活动审计日志，支持一键禁用与按会话回滚。
