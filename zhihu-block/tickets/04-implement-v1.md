# 任务：净室自研并安装 v1 油猴脚本

Label: `wayfinder:task`
Status: open（代码已交付，待用户安装验证后关闭）
Assignee: lead（已认领）
Blocked by: 02-decide-sync-mechanism, 03-prototype-ui

## Question

按已定方案实现脚本本体并在用户浏览器装好验证：

- 从零实现单文件 userscript：黑名单同步 + 本地名单 + MutationObserver 屏蔽 + 占位条/展开 + 卡片一键屏蔽按钮。现有脚本（知乎增强等）只作代码参考，不 fork、不继承其代码。
- 用户手动安装进 Tampermonkey，在真实知乎页面上验证：命中卡片变占位条、展开可用、一键屏蔽生效、无限滚动不漏卡不掉帧。

本图目的地「装上能用」即由本票关闭达成。实现属于本图 Notes 授权的执行内容。

## Answer

（关闭时填写）
