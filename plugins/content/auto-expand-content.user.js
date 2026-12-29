// ==UserScript==
// @name         Auto Expand Content
// @name:zh-CN   自动展开内容
// @name:zh-TW   自動展開內容
// @namespace    saveit.browser.auto-expand-content
// @version      1.2.0
// @description  Automatically expands collapsed comments, descriptions, and "read more" sections
// @description:zh-CN  自动展开折叠的评论、描述和“阅读更多”部分
// @description:zh-TW  自動展開折疊的評論、描述和「閱讀更多」部分
// @author       SaveIt Browser
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_log
// @saveit-option {"type":"switch","key":"expand_youtube","label":"Expand video descriptions","description":"Auto-expand descriptions on supported video pages","default":true}
// @saveit-option {"type":"switch","key":"expand_twitter","label":"Expand social posts","description":"Auto-expand long posts and threads on supported social pages","default":true}
// @saveit-option {"type":"switch","key":"expand_reddit","label":"Expand discussion comments","description":"Auto-expand collapsed comments on supported discussion pages","default":true}
// @saveit-option {"type":"switch","key":"expand_generic","label":"Expand generic content","description":"Auto-click clearly labelled read-more controls on other sites","default":true}
// ==/UserScript==

'use strict';

var STATE_KEY = '__saveitBuiltinAutoExpand';
var previousState = window[STATE_KEY];
if (previousState && typeof previousState.destroy === 'function') {
    previousState.destroy();
}

var CFG = {
    expandVideo: GM_getValue('expand_youtube', true),
    expandSocial: GM_getValue('expand_twitter', true),
    expandDiscussion: GM_getValue('expand_reddit', true),
    expandGeneric: GM_getValue('expand_generic', true)
};

var state = {
    observer: null,
    scanTimer: null,
    expandedCount: 0,
    handled: new WeakSet(),
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

function isHost(hostname, domain) {
    return hostname === domain || hostname.endsWith('.' + domain);
}

function isVisible(element) {
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
    var style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' &&
        parseFloat(style.opacity || '1') > 0 && element.getClientRects().length > 0;
}

function normalizedLabel(element) {
    return (element.getAttribute('aria-label') || element.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function isSafeControl(element) {
    if (!element.isConnected || state.handled.has(element) || element.isContentEditable ||
        element.getAttribute('aria-expanded') === 'true' || !isVisible(element)) return false;
    if (element.closest('nav, header, form, dialog, [role="dialog"], [role="menu"], [role="menubar"], ' +
        '[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], [aria-haspopup]')) return false;
    if (element.form || element.hasAttribute('formaction') || element.hasAttribute('download')) return false;
    var link = element.closest('a[href]');
    if (link && link.getAttribute('href').trim().charAt(0) !== '#') return false;
    return typeof element.click === 'function';
}

function clickElements(elements, groupName, labelMatcher, controlMatcher) {
    var clicked = 0;
    Array.prototype.forEach.call(elements, function(element) {
        if (labelMatcher && !labelMatcher(normalizedLabel(element))) return;
        if (!isSafeControl(element)) return;
        if (controlMatcher && !controlMatcher(element)) return;
        state.handled.add(element);
        element.click();
        clicked++;
    });

    if (clicked > 0) {
        state.expandedCount += clicked;
        GM_log('expanded ' + clicked + ' ' + groupName + ' controls (total: ' + state.expandedCount + ')');
    }
}

function queryAll(selectors) {
    return document.querySelectorAll(selectors.join(','));
}

function expandVideoContent() {
    if (!CFG.expandVideo) return;
    clickElements(queryAll([
        'ytd-text-inline-expander #expand',
        'ytd-expander #more',
        'tp-yt-paper-button#expand',
        'ytm-expandable-video-description-body-renderer [aria-expanded="false"]',
        '#description-inline-expander [role="button"]'
    ]), 'video description', function(label) {
        return /^(?:[.…]+\s*)?(more|show more|expand|展开|展開|更多|显示更多|顯示更多|もっと見る|더보기|mehr anzeigen|mostrar más)$/i.test(label);
    });
}

function expandSocialContent() {
    if (!CFG.expandSocial) return;
    clickElements(queryAll([
        '[data-testid="tweet-text-show-more-link"]',
        'article [role="button"][aria-label]',
        'article a[role="link"]'
    ]), 'social post', function(label) {
        return /^(show more|read more|展开|展開|显示更多|顯示更多|もっと見る|더 보기|mehr anzeigen|mostrar más)$/i.test(label);
    });
}

function expandDiscussionContent() {
    if (!CFG.expandDiscussion) return;
    clickElements(queryAll([
        'button[aria-label="Show more"]',
        'button[aria-label="More replies"]',
        '.read-more-button',
        '[data-testid="comment"] button[aria-expanded="false"]'
    ]), 'discussion', function(label) {
        return /show more|more repl|read more|展开|展開|更多/i.test(label);
    });
}

function expandGenericContent() {
    if (!CFG.expandGeneric) return;
    var exactLabels = [
        'read more', 'show more', 'see more', 'view more', 'lire la suite', 'afficher plus',
        'leer más', 'mostrar más', 'ler mais', 'ver más', 'weiterlesen', 'mehr anzeigen', 'leggi di più',
        '続きを読む', 'もっと見る', '더 보기', '더보기', 'читать далее', 'показать ещё', 'عرض المزيد',
        '展开', '展開', '展开全文', '展開全文', '查看更多', '檢視更多',
        '阅读全文', '閱讀全文', '显示更多', '顯示更多'
    ];
    clickElements(document.querySelectorAll('button, [role="button"], a[href^="#"]'), 'generic', function(label) {
        return exactLabels.indexOf(label) !== -1;
    }, function(element) {
        var hasDisclosureSemantics = element.getAttribute('aria-expanded') === 'false' ||
            element.hasAttribute('aria-controls') || element.hasAttribute('data-target') ||
            element.hasAttribute('data-bs-target');
        if (element.tagName === 'A') {
            var href = (element.getAttribute('href') || '').trim();
            if (href && href.charAt(0) !== '#') return false;
            return hasDisclosureSemantics || element.getAttribute('role') === 'button' || href.length > 1;
        }
        return hasDisclosureSemantics || element.type === 'button';
    });
}

function expandAll() {
    if (state.destroyed || !document.body || document.hidden) return;
    var hostname = window.location.hostname.toLowerCase();

    if (isHost(hostname, 'youtube.com') || isHost(hostname, 'youtu.be')) {
        expandVideoContent();
        return;
    } else if (isHost(hostname, 'twitter.com') || isHost(hostname, 'x.com')) {
        expandSocialContent();
        return;
    } else if (isHost(hostname, 'reddit.com')) {
        expandDiscussionContent();
        return;
    }

    expandGenericContent();
}

function scheduleScan() {
    if (state.destroyed) return;
    if (state.scanTimer !== null) return;
    state.scanTimer = window.setTimeout(function() {
        state.scanTimer = null;
        expandAll();
    }, 350);
}

function startMonitoring() {
    if (state.destroyed || state.observer || !document.body) return;
    expandAll();
    state.observer = new MutationObserver(function(mutations) {
        for (var i = 0; i < mutations.length; i++) {
            if (mutations[i].addedNodes.length > 0 || mutations[i].type === 'attributes') {
                scheduleScan();
                return;
            }
        }
    });
    state.observer.observe(document.body, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'aria-controls', 'hidden']
    });
    document.addEventListener('visibilitychange', scheduleScan);
    GM_log('started monitoring for collapsible content');
}

function onPageHide(event) {
    if (!event.persisted) destroy();
}

function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.scanTimer !== null) window.clearTimeout(state.scanTimer);
    if (state.observer) state.observer.disconnect();
    document.removeEventListener('DOMContentLoaded', startMonitoring);
    document.removeEventListener('visibilitychange', scheduleScan);
    window.removeEventListener('pagehide', onPageHide);
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
}

window.addEventListener('pagehide', onPageHide);
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startMonitoring, { once: true });
} else {
    startMonitoring();
}
