# 调研：油猴脚本在知乎的技术可行性

Label: `wayfinder:research`
Status: closed
Assignee: lead（已认领）
Blocked by: 无

## Question

在 Chrome/Edge + Tampermonkey 环境下，用油猴脚本实现「同步知乎官方黑名单 + 隐藏回答卡片」需要摸清哪些事实：

1. 2025-2026 当前知乎页面（首页推荐 / 关注页 / 问题页）回答卡片的 DOM 结构与稳定选择器；作者名/作者链接（url token）在卡片里如何取到。
2. 知乎官方黑名单能否从脚本侧读到：`/api/v4/members/{user}/blocklist` 或相关接口的可用性、认证方式（脚本同域带 cookie 请求是否可行）、返回结构。
3. SPA + 无限滚动的监听策略：MutationObserver 挂哪、如何去重防抖，避免性能问题。
4. 现成方案盘点（重点）：Greasy Fork / GitHub / OpenUserCSS 等渠道上已有的知乎屏蔽类脚本（如「知乎增强」「Zhihu Blocker」类），逐一列出：名称与链接、维护状态（最后更新时间、是否还能用）、功能覆盖（官方黑名单同步？本地名单？占位条？）、安装方式。给出结论：**有直接可用的就推荐直接用，差距小就 fork 改造，差距大才值得自研**——并把判断依据写清楚。

产出：本目录下 `research/feasibility.md` 摘要，回答以上 5 点并给出方案建议（含现成方案 vs 自研的取舍结论）。

## Answer

技术可行，无障碍。要点：

1. **DOM**：卡片/作者选择器多年稳定（`.TopstoryItem`、`.AuthorInfo-name`、`/people/{url_token}`）；注意新版评论区改用 32 位哈希 id，需双 ID 匹配。
2. **官方黑名单 API**：`GET /api/v3/settings/blocked_users` 同域带 cookie 可访问，`data[]` + `paging` 分页；拉黑动作为 `POST /api/v4/members/{token}/actions/block`。Tampermonkey v5 需调 CSP/开发者模式。
3. **SPA**：MutationObserver 挂 body + 路由切换重扫，通行方案成熟。
4. **现成方案**：知乎增强（活跃）最接近但缺"自动全量同步官方黑名单"和"占位条可展开"；各子方案均有脚本分别验证过。
5. **结论**：推荐 **fork 知乎增强改造**（加 v3 黑名单同步、占位条、双 ID 匹配）；直接用现成脚本体验不完整；纯自研仅在需要更多功能时才值得。

详见 [research/feasibility.md](../research/feasibility.md)。
