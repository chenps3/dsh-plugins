// ==UserScript==
// @name         知乎黑名单屏蔽增强
// @namespace    zhihu-blocklist-enhanced
// @version      1.0.1
// @description  同步知乎官方黑名单 + 本地自定义名单，命中黑名单的回答卡片显示为可展开的占位条；卡片上一键屏蔽（双写官方+本地）。
// @author       chenps3
// @match        https://www.zhihu.com/*
// @exclude      https://www.zhihu.com/signin*
// @exclude      https://www.zhihu.com/signup*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

/*
 * 已知约束（来自地图决策）：
 * - 官方名单仅手动同步：脚本菜单「同步知乎黑名单」；失败沿用缓存并 toast 提示。
 * - 生效名单 = 官方 ∪ 本地（并集，本地优先）；本地是永久名单，移除需在占位条上手动操作。
 * - 一键屏蔽双写：POST /api/v4/members/{token}/actions/block + 写本地名单。
 * - 存储 GM_setValue；url_token 为主键，显示名做兜底。
 * - 若 Tampermonkey v5 下接口请求被 CSP 拦截：Tampermonkey 设置→安全→「修改 CSP 头」选「全部移除」，
 *   或开启浏览器扩展开发者模式。
 */
(function () {
  'use strict';

  // ---------------- 存储 ----------------
  const STORE_OFFICIAL = 'zb_official';   // { token: name } 来自知乎官方黑名单
  const STORE_LOCAL    = 'zb_local';      // { token: name } 本地永久名单

  let official = GM_getValue(STORE_OFFICIAL, {});
  let local    = GM_getValue(STORE_LOCAL, {});

  const saveOfficial = () => GM_setValue(STORE_OFFICIAL, official);
  const saveLocal    = () => GM_setValue(STORE_LOCAL, local);

  const isBlocked = (token) => token && (token in local || token in official);

  // ---------------- toast ----------------
  let toastEl, toastTimer;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      Object.assign(toastEl.style, {
        position: 'fixed', bottom: '32px', left: '50%',
        transform: 'translateX(-50%)', background: 'rgba(18,18,18,.9)',
        color: '#fff', padding: '10px 20px', borderRadius: '6px',
        fontSize: '14px', zIndex: 99999, opacity: '0',
        transition: 'opacity .2s', pointerEvents: 'none',
      });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.style.opacity = '0'), 2200);
  }

  // ---------------- 官方黑名单同步（仅手动） ----------------
  async function syncOfficial() {
    const result = {};
    let offset = 0;
    const limit = 20;
    try {
      for (;;) {
        const res = await fetch(
          `https://www.zhihu.com/api/v3/settings/blocked_users?offset=${offset}&limit=${limit}`,
          { credentials: 'include', headers: { Accept: 'application/json' } }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        for (const u of data.data || []) {
          if (u.url_token) result[u.url_token] = u.name || u.url_token;
        }
        if (data.paging?.is_end) break;
        offset += limit;
        if (offset > 2000) break; // 保险丝
      }
      official = result;
      saveOfficial();
      scanAll();
      toast(`同步完成：知乎官方黑名单共 ${Object.keys(official).length} 人`);
    } catch (e) {
      toast(`同步失败（${e.message}），沿用上次缓存 ${Object.keys(official).length} 人` +
            '。若反复失败，请检查 Tampermonkey CSP 设置');
    }
  }

  // ---------------- 双写：拉黑 ----------------
  async function blockUser(token, name) {
    local[token] = name;
    saveLocal();
    let okOfficial = false;
    try {
      const res = await fetch(
        `https://www.zhihu.com/api/v4/members/${encodeURIComponent(token)}/actions/block`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: '',
        }
      );
      if (res.ok) {
        official[token] = name;
        saveOfficial();
        okOfficial = true;
      }
    } catch (_) { /* 走本地兜底 */ }
    scanAll();
    toast(okOfficial
      ? `已屏蔽 ${name}（已写入知乎黑名单 + 本地名单）`
      : `已在本地名单屏蔽 ${name}（写入知乎黑名单失败，可稍后在菜单重试同步）`);
  }

  // ---------------- DOM：识别卡片作者 ----------------
  const CARD_SELECTOR = [
    '.TopstoryItem',            // 首页推荐
    '.List-item',               // 关注页 / 问题页回答列表
    '.SearchResult-Card',       // 搜索结果（本期划出范围，但顺带处理无妨）
    '.CollectionDetailPageItem' // 收藏页
  ].join(',');

  // 从卡片里取 { token, name }
  function extractAuthor(card) {
    // 1) 作者链接 /people/{url_token}
    const link = card.querySelector('a[href*="/people/"]');
    if (link) {
      const m = link.getAttribute('href').match(/\/people\/([^/?#]+)/);
      if (m) {
        const nameEl = card.querySelector('.AuthorInfo-name') ||
                       card.querySelector('meta[itemprop="name"]');
        const name = (nameEl && (nameEl.textContent || nameEl.content)) || m[1];
        return { token: decodeURIComponent(m[1]), name: name.trim() };
      }
    }
    // 2) data-zop（部分卡片自带作者信息）
    const zop = card.closest('[data-zop]') || card.querySelector('[data-zop]');
    if (zop) {
      try {
        const d = JSON.parse(zop.getAttribute('data-zop'));
        if (d.authorName) return { token: '', name: d.authorName }; // 无 token，仅名字兜底
      } catch (_) {}
    }
    return null;
  }

  // ---------------- DOM：占位条 ----------------
  const STYLE_ID = 'zb-style';
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.zb-wrap { background: transparent; }
.zb-bar {
  background: #f7f8fa; border-radius: 4px; padding: 10px 16px;
  display: flex; align-items: center; gap: 10px; font-size: 13.5px;
  color: #646464; cursor: pointer; user-select: none;
  box-shadow: 0 1px 3px rgba(18,18,18,.06);
}
.zb-bar:hover { background: #f0f1f2; }
.zb-bar .zb-name { color: #1a1a1a; font-weight: 500; }
.zb-bar .zb-arrow { margin-left: auto; color: #b4b9bf; font-size: 12px; }
.zb-bar .zb-unblock { color: #056de8; cursor: pointer; margin-left: 8px; }
.zb-bar .zb-unblock:hover { text-decoration: underline; }
.zb-hidden {
  display: grid; grid-template-rows: 0fr;
  transition: grid-template-rows .28s cubic-bezier(.4,0,.2,1);
}
.zb-hidden > * {
  overflow: hidden; min-height: 0; opacity: 0;
  transform: translateY(-8px);
  transition: opacity .22s ease .05s, transform .28s cubic-bezier(.4,0,.2,1);
}
.zb-wrap.zb-open .zb-hidden { grid-template-rows: 1fr; margin-top: 10px; }
.zb-wrap.zb-open .zb-hidden > * { opacity: 1; transform: translateY(0); }
.zb-wrap.zb-open .zb-bar { border-radius: 4px 4px 0 0; }
.zb-btn {
  position: absolute; top: 12px; right: 16px; z-index: 3;
  font-size: 12px; color: #9aa0a6; background: none; border: none;
  cursor: pointer; padding: 4px 8px; border-radius: 4px;
}
.zb-btn:hover { color: #d4304b; background: #fff0f2; }
`;
    document.head.appendChild(style);
  }

  function makeBlockButton(card) {
    const btn = document.createElement('button');
    btn.className = 'zb-btn';
    btn.type = 'button';
    btn.textContent = '屏蔽此人';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const info = extractAuthor(card);
      if (!info || !info.token) { toast('未能识别该卡片作者，跳过'); return; }
      blockUser(info.token, info.name);
    });
    return btn;
  }

  // 把已屏蔽卡片包进 占位条+可展开容器
  function wrapBlocked(card, token, name) {
    ensureStyle();
    const wrap = document.createElement('div');
    wrap.className = 'zb-wrap';
    wrap.dataset.zbToken = token;

    const inOfficial = token in official;
    const bar = document.createElement('div');
    bar.className = 'zb-bar';
    bar.innerHTML =
      `<span>🚫 已屏蔽 <span class="zb-name"></span> 的回答` +
      `<span style="color:#b4b9bf">${inOfficial ? '（知乎黑名单）' : '（本地名单）'}</span></span>` +
      `<span class="zb-unblock">移出本地名单</span><span class="zb-arrow">展开 ▾</span>`;
    bar.querySelector('.zb-name').textContent = name || token;

    const hidden = document.createElement('div');
    hidden.className = 'zb-hidden';

    // 包装：wrap → [bar, hidden → [card]]
    card.parentNode.insertBefore(wrap, card);
    hidden.appendChild(card);
    wrap.appendChild(bar);
    wrap.appendChild(hidden);

    bar.addEventListener('click', (e) => {
      if (e.target.classList.contains('zb-unblock')) return;
      const opening = !wrap.classList.contains('zb-open');
      wrap.classList.toggle('zb-open', opening);
      bar.querySelector('.zb-arrow').textContent = opening ? '收起 ▴' : '展开 ▾';
    });

    bar.querySelector('.zb-unblock').addEventListener('click', () => {
      if (token in official) {
        toast('此人在知乎官方黑名单中，请先到知乎设置里取消拉黑');
        return;
      }
      delete local[token];
      saveLocal();
      unwrap(wrap);
      toast(`已将 ${name || token} 移出本地名单`);
    });
  }

  // 还原被包住的卡片
  function unwrap(wrap) {
    const card = wrap.querySelector('.zb-hidden > *') || wrap.querySelector('.zb-hidden').firstElementChild;
    if (card) wrap.parentNode.insertBefore(card, wrap);
    wrap.remove();
  }

  // ---------------- 扫描 ----------------
  function scanCard(card) {
    // 已被包在占位条里的卡片跳过
    if (card.parentElement && card.parentElement.closest('.zb-wrap')) return;

    const info = extractAuthor(card);
    if (!info) return;

    if (info.token && isBlocked(info.token)) {
      // 已扫过但此前未屏蔽的卡片（如刚点了屏蔽/同步），就地包占位条
      if (card.dataset.zbDone) {
        const btn = card.querySelector(':scope > .zb-btn');
        if (btn) btn.remove();
        wrapBlocked(card, info.token, info.name);
      } else {
        card.dataset.zbDone = '1'; // 先标记，防重复进入
        const positioned = getComputedStyle(card).position === 'static';
        if (positioned) card.style.position = 'relative';
        card.appendChild(makeBlockButton(card));
        wrapBlocked(card, info.token, info.name);
      }
      return;
    }

    if (card.dataset.zbDone) return; // 已处理且未命中名单，无需重复
    card.dataset.zbDone = '1';
    const positioned = getComputedStyle(card).position === 'static';
    if (positioned) card.style.position = 'relative';
    card.appendChild(makeBlockButton(card));
  }

  function scanAll() {
    document.querySelectorAll(CARD_SELECTOR).forEach(scanCard);
  }

  // SPA + 无限滚动：MutationObserver 全局监听，按卡片过滤去重
  const mo = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.closest && node.closest('.zb-wrap')) continue; // 我们自己的节点
        if (node.matches && node.matches(CARD_SELECTOR)) scanCard(node);
        if (node.querySelectorAll) {
          node.querySelectorAll(CARD_SELECTOR).forEach(scanCard);
        }
      }
    }
  });

  // ---------------- 启动 ----------------
  function main() {
    ensureStyle();
    scanAll();
    mo.observe(document.body, { childList: true, subtree: true });

    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand(`同步知乎黑名单（当前缓存 ${Object.keys(official).length} 人）`, syncOfficial);
      GM_registerMenuCommand(`本地名单：${Object.keys(local).length} 人`, () => {
        const names = Object.entries(local).map(([t, n]) => `${n}(${t})`).join('\n') || '（空）';
        alert('本地屏蔽名单：\n' + names);
      });
    }
  }

  main();
})();
