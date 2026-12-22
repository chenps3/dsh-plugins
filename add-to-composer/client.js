/**
 * Client half of @local/add-to-composer.
 *
 * Adds one "Add to composer" action to every file context menu (the sidebar
 * file tree, search results, preview paths, file chips, tool rows, ...). The
 * action inserts the clicked file as one atomic @ reference into that
 * Session's composer draft, exactly as the `@` menu and a Desktop file drop
 * do, and never sends.
 *
 * Running this bundle only registers a factory. Everything that touches the
 * application happens in apply(ctx) and is released through ctx.effect.
 */
window.__ModuleLoader__.load({
  id: '@local/add-to-composer',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this plugin. */
    const NS = 'add-to-composer'
    /** Keyed glyph this plugin registers under the shared `contextMenu.icon` slot. */
    const ICON_KEY = 'add-to-composer.file'
    /** Contribution id; unique inside the `file` target family. */
    const CONTRIBUTION_ID = 'add-to-composer.file'
    /**
     * Before the shipped file contributions (`open-in-app.file` 100,
     * `file-actions.file` 200), so the action is the menu's first row.
     */
    const ORDER = 50
    /**
     * The owning source name of the shipped `@` reference chips. Its codec
     * turns the chip back into `clipboardText` when the message is sent.
     */
    const REFERENCE_SOURCE = 'reference'
    /** Input phases during which the editor and attachments are read-only. */
    const FROZEN_PHASES = new Set(['adjudicating', 'submitting', 'sending'])

    /** Simplified Chinese dictionary (the key-set source of truth). */
    const zh = {
      'menu.add': '添加到输入框',
      'notice.added': '已添加到输入框',
      'notice.busy': '输入框正在发送消息，请等它完成后再试。',
      'notice.unavailable': '输入框现在不可用，请稍后再试。',
      'notice.pathUnsupported': '这个文件名没法写成引用。',
    }

    /** English dictionary, key-identical to the Chinese source of truth. */
    const en = {
      'menu.add': 'Add to composer',
      'notice.added': 'Added to the composer',
      'notice.busy': 'The composer is sending a message. Try again after it finishes.',
      'notice.unavailable': 'The composer is unavailable right now. Try again.',
      'notice.pathUnsupported': 'This file name cannot be written as a reference.',
    }

    /**
     * Whether a path is spelled with a Windows drive or UNC prefix.
     * @param value - Path to classify.
     * @returns `true` for a Windows-style path.
     */
    function isWindowsStyle(value) {
      return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
    }

    /**
     * Spell a path with `/` separators. Backslashes are separators only for a
     * Windows-style path or workspace root; elsewhere they are name characters.
     * @param path - Path as the menu target carries it.
     * @param cwd - Session workspace root, when known.
     * @returns The path with `/` separators.
     */
    function withSlashes(path, cwd) {
      return isWindowsStyle(path) || (cwd !== undefined && isWindowsStyle(cwd)) ? path.replace(/\\/g, '/') : path
    }

    /**
     * Strip the workspace root from an absolute path inside it, as the shipped
     * `relativizeToCwd` does. A path outside the root, or already relative,
     * is returned unchanged and becomes an absolute or relative mention.
     * @param text - Path with `/` separators.
     * @param cwd - Session workspace root with `/` separators, when known.
     * @returns The workspace-relative path, or the input.
     */
    function relativizeToCwd(text, cwd) {
      if (cwd === undefined || cwd === '') return text
      const root = cwd.replace(/\/+$/, '')
      return text.startsWith(`${root}/`) ? text.slice(root.length + 1) : text
    }

    /**
     * Format a path as prompt text with the shared `@path` grammar: whitespace
     * takes the quoted `@"path"` form; a quote or control character cannot be
     * written safely.
     * @param path - Path to mention.
     * @returns The mention, or `undefined` for a path the grammar cannot represent.
     */
    function formatFileMention(path) {
      if (path === '' || /[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return undefined
      return /\s/u.test(path) ? `@"${path}"` : `@${path}`
    }

    /**
     * The final non-empty segment of a `/`-separated path, for the chip label.
     * @param path - Path with `/` separators.
     * @returns The file name.
     */
    function nameOf(path) {
      const trimmed = path.replace(/\/+$/, '')
      return trimmed.slice(trimmed.lastIndexOf('/') + 1)
    }

    /**
     * The reference chip for one menu-target path. Inside the Session's
     * workspace the mention is workspace-relative, as the `@` menu spells it;
     * outside it, the path is mentioned as given. A line number on the target
     * is ignored: a reference names the file.
     * @param sessions - The sessions service.
     * @param sessionId - Session whose composer receives the reference.
     * @param targetPath - Path as the menu target carries it.
     * @returns The reference, or `undefined` for a path the grammar cannot write.
     */
    function referenceOf(sessions, sessionId, targetPath) {
      if (typeof targetPath !== 'string') return undefined
      const cwd = sessions.list.getSnapshot().byId[sessionId]?.cwd
      const root = cwd === undefined ? undefined : withSlashes(cwd, cwd)
      const path = relativizeToCwd(withSlashes(targetPath, cwd), root).replace(/^(?:\.\/)+/, '')
      const mention = formatFileMention(path)
      if (mention === undefined) return undefined
      const name = nameOf(path)
      return {
        source: REFERENCE_SOURCE, ref: mention, label: name === '' ? mention : name,
        appearance: 'file', clipboardText: mention,
      }
    }

    /**
     * Resolve the composer of one retained Session.
     *
     * `conversation` is looked up from the Session's own scope, the way other
     * feature packages do, so this plugin never waits on it at activation.
     * `addFiles` is the shell method behind the composer's file drop: it
     * inserts after the live selection without deleting it, adds the
     * separating spaces, and refuses while a submission is in flight.
     * @param sessions - The sessions service.
     * @param sessionId - Session whose composer receives the reference.
     * @returns The input shell, or `undefined` when there is none to take it.
     */
    function composerOf(sessions, sessionId) {
      const scope = sessions.scope(sessionId)
      const conversation = scope?.get('conversation')
      if (scope === undefined || conversation === undefined) return undefined
      const input = conversation.input.for(scope)
      return typeof input?.addFiles === 'function' ? input : undefined
    }

    /**
     * Plan one insertion against the state right now.
     * @param sessions - The sessions service.
     * @param sessionId - Session whose composer receives the reference.
     * @param targetPath - Path as the menu target carries it.
     * @returns The composer and the reference chip, or the reason they are missing.
     */
    function plan(sessions, sessionId, targetPath) {
      try {
        const reference = referenceOf(sessions, sessionId, targetPath)
        if (reference === undefined) return { reason: 'pathUnsupported' }
        const input = composerOf(sessions, sessionId)
        if (input === undefined) return { reason: 'unavailable' }
        if (FROZEN_PHASES.has(input.state.getSnapshot().phase)) return { reason: 'busy' }
        return { input, reference }
      } catch {
        // An unresolvable Session scope or composer leaves no composer to add to.
        return { reason: 'unavailable' }
      }
    }

    /** The menu-row glyph: an outline at-sign, the shape of the inserted reference. */
    function FileIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', 'data-icon': ICON_KEY,
      }, h('circle', { cx: 8, cy: 8, r: 2.6 }),
      h('path', { d: 'M10.6 5.3V8.7A2 2 0 0 0 14.6 8.7V8A6.6 6.6 0 1 0 11.1 13.83' }))
    }

    return {
      inject: ['contextMenus', 'sessions', 'locale', 'slots'],
      /**
       * Register the dictionary, the icon, and the file-menu contribution.
       * @param ctx - plugin-owned Client context.
       */
      apply(ctx) {
        // Every built-in locale is registered; languages without their own
        // dictionary read the English text.
        ctx.effect(() => ctx.locale.register(NS, { zh, en, ja: en, es: en, fr: en, de: en, ru: en, pt: en }),
          'add-to-composer: locale')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('contextMenu.icon', function* () {
          yield ctx.slots.register({ name: 'contextMenu.icon', key: ICON_KEY }, FileIcon)
        })
        ctx.effect(() => ctx.contextMenus.register({
          id: CONTRIBUTION_ID,
          target: 'file',
          order: ORDER,
          /**
           * Re-resolve while the menu is open, so the row is usable again as
           * soon as a send finishes. The input store publishes only when the
           * draft content or the phase changes.
           * @param target - The clicked file.
           * @returns That Session's input state, when it has a composer.
           */
          observe(target) {
            try {
              const input = composerOf(ctx.sessions, target.sessionId)
              return input === undefined ? [] : [input.state]
            } catch {
              return []
            }
          },
          /**
           * One action per file. Only a busy composer greys the row; every
           * other failure explains itself when clicked. `run` plans again,
           * because the state may have changed since the menu opened.
           * @param target - The clicked file.
           * @returns The action.
           */
          resolve(target) {
            const ready = plan(ctx.sessions, target.sessionId, target.path)
            return [{
              id: 'add',
              icon: { key: ICON_KEY },
              label: t('menu.add'),
              disabled: ready.reason === 'busy',
              failureLabel: t('notice.unavailable'),
              run: () => {
                const now = plan(ctx.sessions, target.sessionId, target.path)
                if (now.input !== undefined && now.input.addFiles([now.reference], []) === true) {
                  ctx.contextMenus.notify(t('notice.added'), true)
                  return
                }
                // An editor that refuses an editable composer is as unexplained as a missing one.
                ctx.contextMenus.notify(t(now.input === undefined ? `notice.${now.reason}` : 'notice.unavailable'), false)
              },
            }]
          },
        }), 'add-to-composer: file menu')
      },
    }
  },
})
