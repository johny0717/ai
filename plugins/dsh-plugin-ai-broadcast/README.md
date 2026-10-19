# dsh-plugin-ai-broadcast

把**同一个问题**广播给多个「免费 AI 聊天网页」，收集各模型各自的回答。

- 走 DSH 应用内**隔离 WebView**（壳侧 `browser*` 控制 op）：不碰真实屏幕、不需要无障碍 / ADB
- **不需要任何 API key**：直接操作聊天网页，用的是各站点的免费额度
- 站点适配器放在 `sites.json`，**改适配器不用重启 DSH**
- 逐站串行执行，失败分类明确（`login-required` / `blocked` / `no-input` / `timeout` / `error`）

## 工具

| 工具 | 作用 |
| --- | --- |
| `ai_sites` | 列出 `sites.json` 里的站点清单与「是否需登录」标记 |
| `ai_broadcast` | 广播问题，返回每站状态 + 回答原文 |

### `ai_broadcast` 参数

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `question` | string | 要广播的问题（必填） |
| `sites` | string[] | 站点 id 列表；缺省 = 全部启用站点 |
| `timeoutSec` | number | 单站超时，默认 90，范围 10~300 |
| `keepTabs` | boolean | 保留页签供人工查看，默认 false（自动关闭省内存） |

## 工作流

```
ai_broadcast
  └─ 对每个站点
       browserOpen(url) → 新页签
       browserState 轮询到 loadState=complete
       探针：登录墙 / 验证码 / 生成中
       browserJs{snapshot} 取语义节点 → 找 textbox 的 ref
       browserInput{kind:text} 输入问题
       点发送按钮（sendNames 匹配）或回车
       轮询正文直到稳定 3 次 → 抽取回答
       关闭页签
```

## 站点适配器（sites.json）

```json
{
  "id": "duck",
  "name": "Duck.ai",
  "url": "https://duck.ai/",
  "loginRequired": false,
  "sendNames": ["问", "Send"],
  "answerSelector": ".prose",
  "inputName": "输入",
  "preActions": [{ "selector": "button.accept" }]
}
```

| 字段 | 作用 |
| --- | --- |
| `sendNames` | 发送按钮的可访问名候选（按顺序匹配） |
| `answerSelector` | 回答容器的 CSS 选择器；给了就只读最后一个匹配元素 |
| `inputName` | 输入框可访问名提示（用于在多个 textbox 中挑选） |
| `preActions` | 页面加载后先点的选择器（同意条款、关弹窗） |
| `enabled` | false 时 `ai_broadcast` 默认跳过 |

## 已知限制

- **登录墙**：ChatGPT / Claude / Gemini / DeepSeek / Kimi 等需要账号，工具会返回 `login-required`，不会尝试绕过
- **验证码 / 风控**：Cloudflare 人机验证会返回 `blocked`
- **单 WebView**：逐站串行，站点越多总耗时越长
- **页面改版**：选择器会失效，改 `sites.json` 即可，不必重启
- **合规**：自动化访问可能违反站点条款；仅用于个人正常提问，不要批量抓取

## 安装

```bash
dsh plugin --profile web add /path/to/dsh-plugin-ai-broadcast
# 重启 DSH
```

## 测试

```bash
node --test --test-isolation=none tests/*.test.mjs
```
