// ==UserScript==
// @name         Dark Mode Injector
// @name:zh-CN   暗黑模式注入
// @name:zh-TW   深色模式注入
// @namespace    saveit.browser.dark-mode-injector
// @version      1.2.0
// @description  Applies a reversible dark color filter to pages without a known native dark theme
// @description:zh-CN  为没有已知原生深色主题的网页应用可还原的深色滤镜
// @description:zh-TW  為沒有已知原生深色主題的網頁套用可還原的深色濾鏡
// @author       SaveIt Browser
// @match        *://*/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_log
// @grant        GM_addStyle
// @saveit-option {"type":"switch","key":"enabled","label":"Enable dark mode injection","description":"Apply dark styles to supported websites","default":true}
// @saveit-option {"type":"switch","key":"invert_images","label":"Preserve media colors","description":"Counter-invert images, videos, canvases, and embedded frames","default":true}
// @saveit-option {"type":"slider","key":"brightness","label":"Brightness (%)","description":"Overall brightness adjustment","default":100,"min":50,"max":150}
// @saveit-option {"type":"slider","key":"contrast","label":"Contrast (%)","description":"Overall contrast adjustment","default":100,"min":50,"max":150}
// ==/UserScript==

'use strict';

var STATE_KEY = '__saveitBuiltinDarkMode';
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
    preserveMedia: GM_getValue('invert_images', true),
    brightness: numberInRange(GM_getValue('brightness', 100), 100, 50, 150),
    contrast: numberInRange(GM_getValue('contrast', 100), 100, 50, 150)
};

var state = {
    style: null,
    observer: null,
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

var NATIVE_DARK_HOSTS = [
    'youtube.com',
    'twitter.com',
    'x.com',
    'github.com',
    'reddit.com',
    'stackoverflow.com',
    'bilibili.com'
];

function isHost(hostname, domain) {
    return hostname === domain || hostname.endsWith('.' + domain);
}

var preference = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function usesDarkScheme(value) {
    var tokens = (value || '').toLowerCase().trim().split(/\s+/);
    return tokens.indexOf('dark') !== -1 && (tokens.indexOf('light') === -1 || !!(preference && preference.matches));
}

function hasKnownNativeDarkMode() {
    var hostname = window.location.hostname.toLowerCase();
    for (var i = 0; i < NATIVE_DARK_HOSTS.length; i++) {
        if (isHost(hostname, NATIVE_DARK_HOSTS[i])) return true;
    }

    var theme = 'html.dark, body.dark, html.dark-mode, body.dark-mode, ' +
        'html[data-theme="dark"], body[data-theme="dark"], html[data-color-mode="dark"], body[data-color-mode="dark"]';
    if (document.querySelector(theme)) return true;
    var meta = document.querySelector('meta[name="color-scheme"]');
    return usesDarkScheme(meta && meta.content) || usesDarkScheme(getComputedStyle(document.documentElement).colorScheme);
}

function syncTheme() {
    if (state.destroyed || !CFG.enabled || !document.documentElement) return;
    if (hasKnownNativeDarkMode()) {
        if (state.style) state.style.remove();
        state.style = null;
        return;
    }
    if (state.style && state.style.parentNode) return;

    var mediaRule = CFG.preserveMedia
        ? 'img, video, canvas, iframe { filter: invert(1) hue-rotate(180deg) !important; }'
        : '';
    var darkModeCSS = '\
html {\
    background-color: #fff !important;\
    filter: invert(1) hue-rotate(180deg) brightness(' + (CFG.brightness / 100) + ') contrast(' + (CFG.contrast / 100) + ') !important;\
}\
' + mediaRule + '\
';

    state.style = GM_addStyle(darkModeCSS);
    GM_log('dark mode injected (brightness=' + CFG.brightness + '%, contrast=' + CFG.contrast + '%)');
}

function isMeta(node) {
    return node.nodeName === 'META';
}

function observeTheme() {
    if (state.destroyed || !CFG.enabled) return;
    syncTheme();
    if (window.MutationObserver) {
        state.observer = new MutationObserver(function(changes) {
            // Ignore our own style node. Some WebViews discard an unsupported stylesheet.
            for (var i = 0; i < changes.length; i++) {
                var change = changes[i];
                if (change.type === 'attributes' || Array.prototype.some.call(change.addedNodes, isMeta) ||
                    Array.prototype.some.call(change.removedNodes, isMeta)) return syncTheme();
            }
        });
        var attributes = { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-mode', 'style'] };
        if (document.documentElement) state.observer.observe(document.documentElement, attributes);
        if (document.body) state.observer.observe(document.body, attributes);
        if (document.head) state.observer.observe(document.head, {
            attributes: true, attributeFilter: ['content', 'name'], childList: true, subtree: true
        });
    }
    if (preference && preference.addListener) preference.addListener(syncTheme);
}

function onPageHide(event) {
    if (!event.persisted) destroy();
}

function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.observer) state.observer.disconnect();
    if (preference && preference.removeListener) preference.removeListener(syncTheme);
    if (state.style && state.style.parentNode) state.style.parentNode.removeChild(state.style);
    document.removeEventListener('DOMContentLoaded', observeTheme);
    window.removeEventListener('pagehide', onPageHide);
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
}

window.addEventListener('pagehide', onPageHide);
if (document.readyState === 'loading') {
    syncTheme();
    document.addEventListener('DOMContentLoaded', observeTheme, { once: true });
} else {
    observeTheme();
}
