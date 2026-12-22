# @local/glm-usage

在 DSH 里直接查看智谱 **GLM Coding Plan** 的额度，不用切浏览器。

- **左侧边栏底部（账号那排的上方）的「GLM额度」按钮**，不占对话区：小圆环按用量最多的窗口染色（≥50% 黄 / ≥80% 红），每 5 分钟自动刷新。点击弹出浮窗，样式对齐智谱用量页：三张卡片「5小时额度 / 周额度 / MCP每月额度」，大号百分比 + 已使用、进度条、重置时间；底部「最近刷新时间」和 ↻ 刷新按钮；点空白或 Esc 关闭。
- **`/glm-usage` 命令**：在会话里输出一份纯文本用量报告。
- **`glm_quota` 智能体工具**：直接问“GLM 额度还剩多少”即可。

## 工作方式

查询走智谱的用量监控接口 `GET /api/monitor/usage/quota/limit`，只读、不消耗套餐额度。Key 通过 DSH 的凭证层按 `apiKeyEnv` 解析（默认 `ZAI_CODING_CN_API_KEY`，即 `zai-coding-cn` 供应商在设置里填的那把 Key），保存的 Key 与启动环境变量都可以。

## 配置

`cordis.patch.yml` 里覆盖该行 `config`，全部可选：

| 字段 | 默认 | 说明 |
|---|---|---|
| `apiKeyEnv` | `ZAI_CODING_CN_API_KEY` | 凭证引用名（环境变量名） |
| `baseUrl` | `https://open.bigmodel.cn` | 海外版套餐改为 `https://api.z.ai` |
| `planType` | 不带 | 积分制套餐的 `?type=`：个人 `1`，团队 `2` |
| `organization` | 空 | 积分制套餐可能要求的 `bigmodel-organization` 请求头 |
| `project` | 空 | 积分制套餐可能要求的 `bigmodel-project` 请求头 |
| `cacheSeconds` | `60` | 一次读取结果的缓存时长 |

## 排错

- **未配置智谱 API Key**：到设置的模型页面给 `zai-coding-cn` 填 Key。
- **接口返回了空的额度数据**：你的是 2026-07-30 之后的积分制套餐，需要填 `planType` 以及 `organization`、`project`。获取方法：浏览器登录 https://bigmodel.cn/coding-plan/ ，在开发者工具 Network 里找到 `quota/limit` 请求，请求头 `bigmodel-organization`、`bigmodel-project` 与 URL 的 `type` 参数就是要填的值。
- **401/403**：这把 Key 不是 Coding Plan 的 Key。
