# 决策：黑名单数据的来源与同步机制

Label: `wayfinder:grilling`
Status: closed
Assignee: lead（已认领）
Blocked by: 01-research-feasibility

## Question

官方黑名单 + 本地自定义名单，具体怎么取、怎么存、怎么合并（当时约束为 fork 知乎增强，后路线改为净室自研——本题答案不受影响）：

- 官方名单：全量分页拉取的频率与缓存策略（存 GM_setValue）？API 不可用时的降级方案？
- 本地名单：存 GM_setValue 还是 localStorage？数据结构（url token 为主键？）。
- 两个名单如何合并去重；「一键屏蔽」按钮写入哪个名单。
- 匹配键敲定：url_token + 32 位哈希的双 ID 匹配在 fork 中如何落地。
- 用户删除/取消拉黑后的同步语义。

## Answer

- **一键屏蔽按钮双写**：同时调 `POST /api/v4/members/{url_token}/actions/block` 写入知乎官方黑名单，并写入本地名单，两边保持一致。
- **官方名单仅手动同步**：脚本菜单提供「同步知乎黑名单」按钮，点击后全量分页拉取 v3 接口；不做自动定时同步。
- **合并语义：并集，本地优先**。生效名单 = 官方 ∪ 本地。知乎取消拉黑后，若该人仍在本地名单则继续屏蔽；本地名单是用户的「永久名单」，移除需手动操作。
- **降级**：同步 API 失败时沿用上次 `GM_setValue` 缓存并弹提示（技术细节，未单独征询）。
- **存储与匹配键**（技术事实，按调研结论定）：全部存 `GM_setValue`；以 `url_token` 为主键，显示名做兜底展示，双 ID（url_token + 32 位哈希）匹配。
