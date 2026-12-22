# 设计约定

这份文件记录 2026-12-11 与用户逐条确认过的一致，以及实现所依赖的事实。改动行为前先对照这里。

## 已确认的决定

| 决策项 | 结论 | 备选与否决理由 |
|---|---|---|
| 点击后的行为 | 插入 `@` 引用到输入框草稿，不发送 | 用户选择；与 `@` 菜单选中一致 |
| 目标范围 | 仅文件 | 用户选择。文件夹只多十来行，但没有需要 |
| 出现位置 | 所有文件右键菜单 | 用户选择。`file` 目标没有“来自哪个界面”的字段，限定文件树只能靠推断，会误中预览标题的路径 |
| 插入位置 | 光标处，不删选中文字，前后补空格 | 复用现成通道，无需决定 |
| 焦点 | 不动，留在文件树 | 用户选择；与拖拽一致，零代码 |
| 菜单文案 | 添加到输入框 / Add to composer | 用户选择。界面里「任务」指后台任务、定时任务、任务板，会话才叫「会话」 |
| 不可用时 | 输入框正忙则置灰，其他失败弹提示 | 用户选择 |
| 菜单位置 | 第一项（order 50） | 用户选择 |
| 源码位置 | `/Users/chenps3/Desktop/dsh-plugins/add-to-composer/` | 用户选择，不混进 sleep-app 仓库 |
| 包名 | `@local/add-to-composer` | 随源码位置一并确认 |

以下细节是实现时定的默认值，未单独向用户提问：同一文件重复添加会再插一个芯片；目标带行号时忽略行号；中英两种界面文案，其余语言读英文；不做详情预览图。

成功提示原先按“与拖拽一致”定为不提示，独立评审后改成了弹一条「已添加到输入框」。理由：点击发生在右侧栏，焦点又按约定留在文件树上，而芯片出现在主栏底部的输入框里，草稿长时插入点还可能被滚出可视区，没有提示就无法判断是否成功；同一个菜单里「复制文件路径」「下载」成功后也都弹提示。这一条用户还没有确认，不想要时删掉 `client.js` 里成功分支的那一行 `notify` 即可。

不在范围内：文件夹引用、引用其他会话、快捷键、拖拽、批量多选。

## 实现依赖的事实

以下均在 DSH 0.2.2-rc.5 桌面版的源码里核实过，路径相对 `app.asar/dsh/node_modules/@deepseek-ai/`。

- 右键菜单可由插件扩展：`ctx.contextMenus.register({ id, target, order, resolve })`，见 `dsh-client-ui-context-menu/src/client/types.ts`。
- `file` 目标的形状是 `{ sessionId, path, line?, paneId? }`，`path` 多为绝对路径，也可能是相对路径或 Windows 分隔符拼写。
- 现有的两个 `file` 贡献是 `open-in-app.file`（order 100）和 `file-actions.file`（order 200），所以 order 50 排在最前。
- `@` 菜单选中的文件会插入一个引用芯片：`{ source: 'reference', ref: mention, label, appearance: 'file', clipboardText: mention }`，`source` 的编解码器在发送时把芯片还原成 `mention` 文本，见 `dsh-client-ui-reference/src/client/index.ts`。
- 拖文件进输入框调用输入框外壳的 `addFiles(references, ids)`，见 `dsh-client-ui-conversation/src/client/apply.ts` 与 `src/client/input/facade.ts`。它把引用插到当前选区之后而不删除选区，按需补前导空格，每个芯片后补一个空格，在发送或提交期间返回 `false`，并通过 `publish()` 自动持久化草稿。
- `addFiles` 不在公开的 `SessionInput` 类型接口里，只存在于运行时的外壳对象上。这是本插件唯一依赖的非公开成员。
- 从会话作用域取输入框的方式与 `dsh-experimental-client-ui-forge` 相同：`ctx.sessions.scope(id)?.get('conversation')`，再 `conversation.input.for(scope)`。
- 菜单贡献的 `observe` 返回的源只需要 `subscribe`；注册表在每次发布时同步重算（`dsh-client-ui-context-menu/src/client/registry.ts`）。输入框的 `state` 是公开成员，用同一个工厂创建的快照仓库在别处也被直接 `subscribe`。
- `mention` 的写法沿用 `dsh-file-reference/src/grammar.ts` 的 `formatFileMention`，相对路径的计算沿用 `dsh-util-workspace-path/src/index.ts` 的 `relativizeToCwd`。这两个函数很小，插件内联了同等的实现，因为外部插件包的 `require` 只能解析平台基线模块。

## 验证记录（2026-12-11）

已做的验证：

- 语法与清单：`index.js`、`client.js` 通过 `node --check`；`package.json` 与两个 locale 文件可解析，`exports` 与 `files` 指向的文件都存在；`icon.svg` 是格式正确的 XML。
- 逻辑：在临时目录里用 Node 假上下文加载 `client.js`，评审修改后重跑，127 条断言全部通过，覆盖菜单位置与文案、各种路径写法、三种忙碌阶段置灰、菜单开着时随输入框状态重算、文件名写不成引用或输入框不可用时点击弹提示、成功时弹提示。假上下文是我按源码里的接口形状写的，它证明不了真实页面上的行为。
- 安装：`plugin_manager install_bundle` 返回 `application: applied`、无告警；Host 侧条目 `include:add-to-composer` 为 active；`list_bundles` 里该包为 `installed`、`enabled`、`removable`。评审修改 `client.js` 后，把该条目停用再启用了一次，让页面读到新的文件，两次都返回 `applied`。
- 持久化：读源码确认 `addFiles` 会调用 `publish()`，草稿变化时自动写回，不需要额外保存。

没有做的验证：

- 没有浏览器控制，本机 HTTP 探测返回 401，所以没有拿到任何页面证据。

## 评审记录（2026-12-11，独立子代理，只读）

评审认为方案与实现对得上逐条确认过的决定，没有会让功能不可用的硬伤。提出三条，处理如下：

1. 成功时只有“芯片出现”一个信号，而这条流程里视线和焦点都不在输入框。已改：成功后弹「已添加到输入框」。没有采用“给输入框做高亮脉冲并把芯片滚入可视区”，因为那要再依赖一个非公开成员 `editor`，而且无法在真实页面上验证。
2. 置灰没有解释，且 README 写的“置灰并提示”与实现不符：置灰的项点不了，不会有提示。已改：只在输入框正忙时置灰；文件名写不成引用、输入框不可用这两类情况改为可点，点了弹提示说明原因。这与用户选的“正忙置灰，其余失败弹提示”一致，原实现把所有情况都置灰是偏离。README 已改正。
3. 菜单开着时置灰状态不更新，发送结束后仍是灰的。已改：加了 `observe`，订阅该会话输入框的状态，状态变化时重算。

没有处理、留给真实页面确认的：菜单行图标的内容框占 14.6/16，留边 0.7px，与自带 sprite 图标相比是否偏大；自带图标的源码在这个安装里读不到，无法核对。

## 尚未在真实页面上验证

- 菜单项、图标和芯片的实际显示，以及浅色、深色主题下的观感。
- 输入框失焦后是否还记得上次光标位置，决定引用插在上次光标处还是末尾。
- 撤销是否为一步。
