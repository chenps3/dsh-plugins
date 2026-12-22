# 调研摘要：油猴脚本在知乎的技术可行性

> 来源票：[调研：油猴脚本在知乎的技术可行性](../tickets/01-research-feasibility.md)（已关闭）。由后台研究代理于 2026-12 检索整理。

## 1. DOM 结构现状（2025–2026 公开源码印证）

- 首页推荐卡片：`.Card.TopstoryItem.TopstoryItem-isRecommend`；关注页：`.List-item.TopicFeedItem`；搜索结果：`.Card.SearchResult-Card`。类名多年未大改（[知乎增强源码](https://greasyfork.org/zh-CN/scripts/419081)、[2021 博客](https://zhuanlan.zhihu.com/p/411651169) 一致）。
- 作者：`.AuthorInfo` / `.AuthorInfo-name` / `meta[itemprop="name"]`，作者链接 `/people/{url_token}`。
- ⚠️ 新版评论区用户链接改用 32 位哈希 id 而非 url_token，需**双 ID 匹配**（[知乎增强 v2.16 更新日志](https://greasyfork.org/en/scripts/589027)）。

## 2. 官方黑名单 API

- 拉取：`GET https://www.zhihu.com/api/v3/settings/blocked_users?offset=0&limit=6`，同域带 cookie XHR 可访问；返回 `data[]`（含 `url_token`、`name`）+ `paging{is_end, next, totals}` 分页。2018 年已验证（[博客](https://zhuanlan.zhihu.com/p/42821711)），2026 年批量工具仍在用同端点（[报告](https://lexotech.com/news/news-content?did=9e4be72be2dd7078cd144c67bddcfdae)）。
- 拉黑动作：`POST /api/v4/members/{url_token}/actions/block`（[tombkeeper](https://www.zhihu.com/question/387711193)）。
- 无 `/api/v4/members/{token}/blocklist` 公开接口，主流走 v3 blocked_users。
- ⚠️ Tampermonkey v5 需调 CSP 设置（"全部移除"）或开启开发者模式，否则请求被拦。

## 3. SPA + 无限滚动

通行做法：`MutationObserver` 挂 `document.body`，`{childList:true, subtree:true}`，对 `addedNodes` 按卡片类名过滤去重；配 `urlchange`/popstate 路由切换后重扫。桌面端类名未强混淆，稳定。

## 4. 现成方案盘点

| 名称 | 链接 | 维护 | 黑名单同步 | 本地名单 | 样式 |
|---|---|---|---|---|---|
| 知乎增强（XIU2） | [GF #419081](https://greasyfork.org/zh-CN/scripts/419081) / [GitHub](https://github.com/XIU2/UserScript) | 活跃 | 部分（点屏蔽写入原生黑名单） | ✅ `\|` 分隔名单 | 隐藏 |
| 知乎修改器 | [GF #423404](https://greasyfork.icu/en/scripts/423404) | 活跃（2026-03） | ✅ "同步黑名单"按钮 | ✅ | 过滤内容 |
| 知乎用户全面屏蔽 | [GF #581632](https://greasyfork.org/zh-CN/scripts/581632) | 小众、新 | ❌ | ✅ | 占位条可标记 |
| 知乎黑名单高亮标记 | [GF #603150](https://greasyfork.org/en/scripts/603150) | 2026-10 | ✅ 全量拉 API，双 ID | ✅ 导入导出 | 高亮（非隐藏） |
| ZhihuBlocking | [GitHub](https://github.com/i12cu2/ZhihuBlocking) | 2025-09 | ❌ | ✅ | 隐藏/可显示 |
| uBlock 订阅规则 | — | — | ❌ | 硬编码 | 静态隐藏 |

## 5. 结论与建议

- **直接用**：知乎增强 / 知乎修改器安装即用，但"自动全量同步官方黑名单"和"占位条可展开"两点都不完整。
- **fork 改造（推荐）**：以知乎增强为基础，加三件事——启动时经 v3 `blocked_users` 分页拉官方黑名单缓存进 `GM_setValue`；命中卡片改为占位条（参考 GF #581632）；双 ID 匹配。
- **自研**：仅当需要完整占位条交互 + 双向同步 + 标签体系时才值得。API 与 DOM 均已探明，无技术障碍。
