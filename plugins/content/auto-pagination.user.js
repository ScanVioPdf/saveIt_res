// ==UserScript==
// @name         Auto Pagination
// @name:zh-CN   自动翻页
// @name:zh-TW   自動翻頁
// @namespace    saveit.browser.auto-pagination
// @version      1.2.1
// @description  Automatically loads the next same-site page when scrolling near the bottom
// @description:zh-CN  滚动接近底部时自动加载同一站点的下一页
// @description:zh-TW  捲動接近底部時自動載入同一網站的下一頁
// @author       SaveIt Browser
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_log
// @grant        GM_addStyle
// @saveit-option {"type":"switch","key":"enabled","label":"Enable auto pagination","description":"Automatically load next-page content on supported pages","default":true}
// @saveit-option {"type":"slider","key":"threshold","label":"Trigger distance (px)","description":"Load the next page within this distance from the bottom","default":500,"min":100,"max":2000}
// @saveit-option {"type":"switch","key":"show_separator","label":"Show page separators","description":"Display a divider between loaded pages","default":true}
// ==/UserScript==

'use strict';

var STATE_KEY = '__saveitBuiltinAutoPagination';
var previousState = window[STATE_KEY];
if (previousState && typeof previousState.destroy === 'function') {
    previousState.destroy();
}

function numberInRange(value, fallback, minimum, maximum) {
    var parsed = Number(value);
    return Number.isFinite(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

var CFG = {
    enabled: GM_getValue('enabled', true),
    threshold: numberInRange(GM_getValue('threshold', 500), 500, 100, 2000),
    showSeparator: GM_getValue('show_separator', true)
};

var state = {
    isLoading: false,
    currentPage: 1,
    totalLoaded: 0,
    nextPageUrl: null,
    documentUrl: currentDocumentUrl(),
    origin: window.location.origin,
    visited: Object.create(null),
    appendedNodes: [],
    scrollTimer: null,
    abortController: null,
    timeout: null,
    observer: null,
    loadId: 0,
    lastNextScanAt: 0,
    retryAfter: 0,
    style: null,
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

var NEXT_PAGE_SELECTORS = [
    'a[rel~="next"]',
    'link[rel~="next"]',
    '.pagination .next a[href]',
    '.pager .next a[href]',
    'a.next',
    'a.next-page',
    '.pagination a[aria-label]',
    '.pager a[aria-label]'
];

var NEXT_LABELS = [
    'next', 'next page', 'older', 'older posts', 'suivant', 'page suivante', 'siguiente', 'página siguiente',
    'nächste seite', 'weiter', 'próxima página', 'successiva', '次へ', '次のページ', '다음', '다음 페이지', 'следующая', 'التالي',
    '下一页', '下一頁', '下页', '下頁', '后一页', '後一頁',
    '›', '»', '→'
];

function canonicalUrl(value, baseUrl) {
    try {
        var url = new URL(value, baseUrl);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
        url.hash = '';
        return url.href;
    } catch (_) {
        return null;
    }
}

function currentDocumentUrl() {
    try {
        var url = new URL(window.location.href);
        if (!/^#(?:!|\/)/.test(url.hash)) url.hash = '';
        return url.href;
    } catch (_) {
        return window.location.href;
    }
}

function resolvedDocumentBase(sourceDocument, responseUrl) {
    var base = sourceDocument.querySelector('base[href]');
    return base ? (canonicalUrl(base.getAttribute('href'), responseUrl) || responseUrl) : responseUrl;
}

function isUsableNextLink(link, baseUrl) {
    if (!link || link.hasAttribute('download') || link.closest('[aria-disabled="true"], [disabled], .disabled, [hidden]')) return null;
    var rawHref = (link.getAttribute('href') || '').trim();
    if (!rawHref || rawHref.charAt(0) === '#') return null;
    var resolved = canonicalUrl(rawHref, baseUrl);
    if (!resolved || new URL(resolved).origin !== state.origin || state.visited[resolved]) return null;
    return resolved;
}

function normalizedLinkLabel(link) {
    return (link.getAttribute('aria-label') || link.getAttribute('title') || link.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function isRecognizedNextLink(link) {
    var relTokens = (link.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    return relTokens.indexOf('next') !== -1 || link.classList.contains('next') ||
        link.classList.contains('next-page') || !!link.closest('.pagination .next, .pager .next') ||
        NEXT_LABELS.indexOf(normalizedLinkLabel(link)) !== -1;
}

function findNextPageUrl(root, baseUrl) {
    for (var i = 0; i < NEXT_PAGE_SELECTORS.length; i++) {
        var candidates = root.querySelectorAll(NEXT_PAGE_SELECTORS[i]);
        for (var j = 0; j < candidates.length; j++) {
            var candidate = candidates[j];
            var selectorUrl = isUsableNextLink(candidate, baseUrl);
            if (!selectorUrl) continue;
            if (isRecognizedNextLink(candidate)) return selectorUrl;
        }
    }

    var links = root.querySelectorAll('a[href]');
    for (var k = 0; k < links.length; k++) {
        var label = normalizedLinkLabel(links[k]);
        if (NEXT_LABELS.indexOf(label) === -1) continue;
        if (label.length === 1 && !links[k].closest('.pagination, .pager, nav, [role="navigation"]')) continue;
        var textUrl = isUsableNextLink(links[k], baseUrl);
        if (textUrl) return textUrl;
    }
    return null;
}

function findContentPair(sourceDocument) {
    var selectors = ['main', '[role="main"]', '#content', '#main', '.content', '.main'];
    for (var i = 0; i < selectors.length; i++) {
        var source = sourceDocument.querySelector(selectors[i]);
        var target = document.querySelector(selectors[i]);
        if (source && target) return { source: source, target: target };
    }

    var sourceArticle = sourceDocument.querySelector('article');
    var targetArticle = document.querySelector('article');
    if (sourceArticle && sourceArticle.parentElement && targetArticle && targetArticle.parentElement) {
        // A product grid can put each article in its own list item. Append all
        // matching rows to the list instead of nesting one article in the first card.
        var sourceRow = sourceArticle.parentElement;
        var targetRow = targetArticle.parentElement;
        if (sourceRow.tagName === 'LI' || targetRow.tagName === 'LI') {
            var sourceList = sourceRow.parentElement;
            var targetList = targetRow.parentElement;
            if (sourceRow.tagName !== 'LI' || targetRow.tagName !== 'LI' || !sourceList || !targetList ||
                !/^(UL|OL)$/.test(sourceList.tagName) || sourceList.tagName !== targetList.tagName) return null;
            var rows = Array.prototype.filter.call(sourceList.children, function(row) {
                return row.tagName === 'LI' && Array.prototype.some.call(row.children, function(child) {
                    return child.tagName === 'ARTICLE';
                });
            });
            return { sourceNodes: rows, target: targetList };
        }
        var sourceArticles = Array.prototype.filter.call(sourceArticle.parentElement.children, function(child) {
            return child.tagName === 'ARTICLE';
        });
        return { sourceNodes: sourceArticles, target: targetArticle.parentElement };
    }
    // A login, error or unrelated page often lacks the original content structure.
    if (document.querySelector('main, [role="main"], #content, #main, .content, .main, article')) return null;
    return sourceDocument.body && document.body ? { source: sourceDocument.body, target: document.body } : null;
}

function normalizeAttribute(element, attribute, baseUrl) {
    var value = element.getAttribute(attribute);
    if (!value) return;
    var trimmedValue = value.trim();
    if (/^(javascript|vbscript):/i.test(trimmedValue)) {
        element.removeAttribute(attribute);
        return;
    }
    if (trimmedValue.charAt(0) === '#' || /^(data|blob|mailto|tel):/i.test(trimmedValue)) return;
    try {
        var resolvedUrl = new URL(trimmedValue, baseUrl);
        if (resolvedUrl.protocol === 'javascript:' || resolvedUrl.protocol === 'vbscript:') {
            element.removeAttribute(attribute);
            return;
        }
        element.setAttribute(attribute, resolvedUrl.href);
    } catch (_) {
        // Keep malformed site-provided values unchanged.
    }
}

function normalizeSrcset(element, baseUrl) {
    var value = element.getAttribute('srcset');
    if (!value || /data:/i.test(value)) return;
    var normalized = value.split(',').map(function(candidate) {
        var parts = candidate.trim().split(/\s+/);
        if (!parts[0]) return '';
        try {
            parts[0] = new URL(parts[0], baseUrl).href;
        } catch (_) {
            // Keep malformed site-provided values unchanged.
        }
        return parts.join(' ');
    }).filter(Boolean);
    element.setAttribute('srcset', normalized.join(', '));
}

function prepareClone(node, baseUrl) {
    var clone = node.cloneNode(true);
    var elements = [clone];
    if (clone.querySelectorAll) {
        Array.prototype.push.apply(elements, clone.querySelectorAll('*'));
    }
    elements.forEach(function(element) {
        Array.prototype.slice.call(element.attributes || []).forEach(function(attribute) {
            if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
        });
        normalizeAttribute(element, 'href', baseUrl);
        normalizeAttribute(element, 'src', baseUrl);
        normalizeAttribute(element, 'poster', baseUrl);
        normalizeAttribute(element, 'action', baseUrl);
        normalizeAttribute(element, 'formaction', baseUrl);
        normalizeAttribute(element, 'xlink:href', baseUrl);
        normalizeAttribute(element, 'data-src', baseUrl);
        normalizeAttribute(element, 'data-original', baseUrl);
        if (element.tagName === 'OBJECT') normalizeAttribute(element, 'data', baseUrl);
        if (element.tagName === 'IFRAME') element.removeAttribute('srcdoc');
        normalizeSrcset(element, baseUrl);
    });
    Array.prototype.forEach.call(clone.querySelectorAll ? clone.querySelectorAll('script, base, meta, style, link, iframe, object, embed, form') : [], function(element) {
        element.remove();
    });
    return clone;
}

function createPageSeparator(pageNumber, target) {
    var separator = document.createElement(/^(UL|OL)$/.test(target.tagName) ? 'li' : 'div');
    separator.className = 'saveit-page-separator';
    separator.setAttribute('role', 'separator');
    separator.textContent = '\u2500\u2500\u2500 ' + pageNumber + ' \u2500\u2500\u2500';
    return separator;
}

function appendPage(sourceDocument, baseUrl) {
    var pair = findContentPair(sourceDocument);
    if (!pair) return 0;
    var sourceChildren = pair.sourceNodes || Array.prototype.slice.call(pair.source.children);
    if (sourceChildren.length === 0) return 0;

    var clones = sourceChildren.filter(function(child) {
        if (pair.source === sourceDocument.body && /^(HEADER|FOOTER)$/i.test(child.tagName)) return false;
        return !/^(SCRIPT|BASE|META|STYLE|LINK|IFRAME|OBJECT|EMBED|FORM|NAV)$/i.test(child.tagName);
    }).map(function(child) {
        return prepareClone(child, baseUrl);
    });
    if (clones.length === 0) return 0;

    state.currentPage++;
    if (CFG.showSeparator) {
        var separator = createPageSeparator(state.currentPage, pair.target);
        pair.target.appendChild(separator);
        state.appendedNodes.push(separator);
    }
    clones.forEach(function(clone) {
        pair.target.appendChild(clone);
        state.appendedNodes.push(clone);
    });
    return clones.length;
}

function cancelLoad() {
    state.loadId++;
    if (state.abortController) state.abortController.abort();
    if (state.timeout !== null) window.clearTimeout(state.timeout);
    state.timeout = null;
    state.abortController = null;
    state.isLoading = false;
}

function finishLoad(loadId) {
    if (loadId !== state.loadId) return;
    if (state.timeout !== null) window.clearTimeout(state.timeout);
    state.timeout = null;
    state.isLoading = false;
    state.abortController = null;
}

function loadNextPage() {
    if (!CFG.enabled || state.destroyed || state.isLoading || !state.nextPageUrl) return;

    var requestedUrl = state.nextPageUrl;
    var loadId = ++state.loadId;
    state.visited[requestedUrl] = true;
    state.isLoading = true;
    state.abortController = typeof AbortController === 'function' ? new AbortController() : null;
    state.timeout = window.setTimeout(function() {
        if (loadId !== state.loadId) return;
        cancelLoad();
        delete state.visited[requestedUrl];
        state.retryAfter = Date.now() + 3000;
    }, 15000);

    var fetchOptions = { mode: 'same-origin', credentials: 'same-origin' };
    if (state.abortController) fetchOptions.signal = state.abortController.signal;

    fetch(requestedUrl, fetchOptions)
        .then(function(response) {
            if (state.destroyed || loadId !== state.loadId) return;
            if (!response.ok) throw new Error('HTTP ' + response.status);
            var contentType = response.headers.get('content-type');
            if (contentType && !/^text\/html(?:;|$)/i.test(contentType)) throw new Error('Expected HTML');
            if (Number(response.headers.get('content-length')) > 2 * 1024 * 1024) throw new Error('Page too large');
            var responseUrl = canonicalUrl(response.url || requestedUrl, requestedUrl) || requestedUrl;
            if (new URL(responseUrl).origin !== state.origin) throw new Error('cross-origin redirect blocked');
            if (responseUrl !== requestedUrl && state.visited[responseUrl]) throw new Error('Already visited');
            return response.text().then(function(html) {
                return { html: html, responseUrl: responseUrl };
            });
        })
        .then(function(result) {
            if (state.destroyed || loadId !== state.loadId) return;
            if (currentDocumentUrl() !== state.documentUrl) {
                resetForNavigation();
                state.nextPageUrl = null;
                state.lastNextScanAt = 0;
                scheduleScrollCheck(350);
                return;
            }
            if (result.html.length > 2 * 1024 * 1024) throw new Error('Page too large');
            state.visited[result.responseUrl] = true;
            var sourceDocument = new DOMParser().parseFromString(result.html, 'text/html');
            var contentBaseUrl = resolvedDocumentBase(sourceDocument, result.responseUrl);
            var followingUrl = findNextPageUrl(sourceDocument, contentBaseUrl);
            var addedCount = appendPage(sourceDocument, contentBaseUrl);
            state.totalLoaded += addedCount;
            state.nextPageUrl = addedCount > 0 ? followingUrl : null;
            state.retryAfter = 0;
            GM_log('loaded ' + addedCount + ' elements from page ' + state.currentPage + ' (total: ' + state.totalLoaded + ')');
            finishLoad(loadId);
            // Stop automatic chains on short pages. Another scroll still loads the next page.
            if (state.nextPageUrl && state.currentPage < 4) scheduleScrollCheck(100);
        })
        .catch(function(error) {
            if (loadId !== state.loadId) return;
            if (!state.destroyed && error.name !== 'AbortError') {
                GM_log('could not load the next page');
                delete state.visited[requestedUrl];
                state.retryAfter = Date.now() + 3000;
            }
            finishLoad(loadId);
        });
}

function clearAppendedPages() {
    state.appendedNodes.forEach(function(node) {
        if (node.parentNode) node.parentNode.removeChild(node);
    });
    state.appendedNodes = [];
}

function resetForNavigation() {
    cancelLoad();
    clearAppendedPages();
    state.documentUrl = currentDocumentUrl();
    state.origin = window.location.origin;
    state.visited = Object.create(null);
    state.visited[state.documentUrl] = true;
    state.visited[canonicalUrl(state.documentUrl, state.documentUrl) || state.documentUrl] = true;
    state.currentPage = 1;
    state.totalLoaded = 0;
    state.isLoading = false;
    state.nextPageUrl = findNextPageUrl(document, document.baseURI || state.documentUrl);
    state.lastNextScanAt = Date.now();
    state.retryAfter = 0;
}

function checkScrollPosition() {
    if (!CFG.enabled || state.destroyed || !window.fetch || !window.DOMParser) return;
    if (currentDocumentUrl() !== state.documentUrl) return onHistoryNavigation();
    if (document.hidden || state.isLoading || Date.now() < state.retryAfter) return;
    if (!state.nextPageUrl && Date.now() - state.lastNextScanAt >= 2000) {
        state.nextPageUrl = findNextPageUrl(document, document.baseURI || state.documentUrl);
        state.lastNextScanAt = Date.now();
    }
    if (!state.nextPageUrl) return;

    var scrollTop = window.pageYOffset || document.documentElement.scrollTop || 0;
    var viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    var documentHeight = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (documentHeight - (scrollTop + viewportHeight) <= CFG.threshold) loadNextPage();
}

function scheduleScrollCheck(delay) {
    if (state.destroyed) return;
    if (state.scrollTimer !== null) window.clearTimeout(state.scrollTimer);
    state.scrollTimer = window.setTimeout(function() {
        state.scrollTimer = null;
        checkScrollPosition();
    }, delay);
}

function onScroll() {
    scheduleScrollCheck(160);
}

function onHistoryNavigation() {
    if (currentDocumentUrl() === state.documentUrl) return;
    resetForNavigation();
    state.nextPageUrl = null;
    state.lastNextScanAt = 0;
    scheduleScrollCheck(350);
}

function startMonitoring() {
    if (!CFG.enabled || state.destroyed || !document.body || !window.fetch || !window.DOMParser) return;
    resetForNavigation();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    window.addEventListener('pageshow', onScroll);
    document.addEventListener('visibilitychange', onScroll);
    if (window.MutationObserver) {
        state.observer = new MutationObserver(function(changes) {
            if (currentDocumentUrl() !== state.documentUrl) return onHistoryNavigation();
            if (state.isLoading || state.nextPageUrl || state.currentPage > 1) return;
            for (var i = 0; i < changes.length; i++) {
                if (changes[i].type === 'attributes' || Array.prototype.some.call(changes[i].addedNodes, function(node) {
                    return node.nodeType === 1 && (node.matches('a[href]') || node.querySelector('a[href]'));
                })) {
                    state.lastNextScanAt = 0;
                    if (state.scrollTimer === null) scheduleScrollCheck(350);
                    return;
                }
            }
        });
        state.observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
    }
    if (!state.nextPageUrl) {
        GM_log('auto pagination: no next-page link found');
        return;
    }
    scheduleScrollCheck(600);
    GM_log('auto pagination started (threshold=' + CFG.threshold + 'px)');
}

function onPageHide(event) {
    if (!event.persisted) destroy();
}

function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    cancelLoad();
    if (state.observer) state.observer.disconnect();
    if (state.scrollTimer !== null) window.clearTimeout(state.scrollTimer);
    clearAppendedPages();
    if (state.style && state.style.parentNode) state.style.parentNode.removeChild(state.style);
    document.removeEventListener('DOMContentLoaded', startMonitoring);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    window.removeEventListener('pageshow', onScroll);
    document.removeEventListener('visibilitychange', onScroll);
    window.removeEventListener('popstate', onHistoryNavigation);
    window.removeEventListener('hashchange', onHistoryNavigation);
    window.removeEventListener('pagehide', onPageHide);
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
}

if (CFG.enabled && CFG.showSeparator) state.style = GM_addStyle('\
.saveit-page-separator {\
    list-style: none !important;\
    counter-increment: none !important;\
    grid-column: 1 / -1 !important;\
    box-sizing: border-box !important;\
    clear: both !important;\
    width: 100% !important;\
    margin: 24px 0 !important;\
    padding: 12px !important;\
    text-align: center !important;\
    color: #666 !important;\
    font: 600 14px/1.2 sans-serif !important;\
    user-select: none !important;\
    pointer-events: none !important;\
}\
');

state.visited[state.documentUrl] = true;
state.visited[canonicalUrl(state.documentUrl, state.documentUrl) || state.documentUrl] = true;
window.addEventListener('pagehide', onPageHide);
if (CFG.enabled) window.addEventListener('popstate', onHistoryNavigation);
if (CFG.enabled) window.addEventListener('hashchange', onHistoryNavigation);
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startMonitoring, { once: true });
} else {
    startMonitoring();
}
