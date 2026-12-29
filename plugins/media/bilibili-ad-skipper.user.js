// ==UserScript==
// @name         Bilibili Ad Skipper
// @name:zh-CN   Bilibili 广告跳过
// @name:zh-TW   Bilibili 廣告跳過
// @namespace    saveit.browser.bilibili-ad-skipper
// @version      1.2.0
// @description  Skips supported video ad prompts and hides recognized promotional placements
// @description:zh-CN  跳过支持的视频广告提示，并隐藏已识别的推广位
// @description:zh-TW  略過支援的影片廣告提示，並隱藏已識別的推廣版位
// @author       SaveIt Browser
// @match        *://*.bilibili.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_log
// @grant        GM_addStyle
// @saveit-option {"type":"switch","key":"auto_skip","label":"Auto-skip video ads","description":"Click recognized video ad skip controls","default":true}
// @saveit-option {"type":"switch","key":"hide_banners","label":"Hide promotional placements","description":"Hide recognized promotional placements on supported pages","default":true}
// @saveit-option {"type":"slider","key":"check_interval","label":"Check interval (ms)","description":"How often to check for a supported skip control","default":500,"min":100,"max":2000}
// ==/UserScript==

'use strict';

var STATE_KEY = '__saveitBuiltinVideoAdSkipperB';
var previousState = window[STATE_KEY];
if (previousState && typeof previousState.destroy === 'function') {
    previousState.destroy();
}

function numberInRange(value, fallback, minimum, maximum) {
    var parsed = Number(value);
    return Number.isFinite(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

var CFG = {
    autoSkip: GM_getValue('auto_skip', true),
    hideBanners: GM_getValue('hide_banners', true),
    interval: numberInRange(GM_getValue('check_interval', 500), 500, 100, 2000)
};

var state = {
    timer: null,
    style: null,
    lastSkipButton: null,
    lastSkipAt: 0,
    skippedCount: 0,
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

function hidePromotionalPlacements() {
    if (!CFG.hideBanners) return;
    state.style = GM_addStyle('\
.ad-report,\
.ad-floor-exp,\
.ad-banner,\
.bili-video-card__info--ad,\
[class^="adcard"],\
[class*=" adcard"] {\
    display: none !important;\
}\
');
}

function isVisible(element) {
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true' ||
        element.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) return false;
    if (element.checkVisibility && !element.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return false;
    var style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' &&
        parseFloat(style.opacity || '1') > 0 && element.getClientRects().length > 0;
}

function findAdPlayer() {
    var players = document.querySelectorAll('#bilibili-player, .bpx-player-container, .bilibili-player');
    for (var i = 0; i < players.length; i++) {
        var player = players[i];
        if (!isVisible(player)) continue;
        if (player.classList.contains('bpx-state-ad') || player.getAttribute('data-ad') === 'true') return player;
        // A generic skip button may belong to an opening title or chapter, not an ad.
        var markers = player.querySelectorAll('.bpx-player-ads, .bilibili-player-ads, .bpx-player-ad-wrap, ' +
            '.bpx-player-adwrap, .bpx-player-ads-wrap, .bpx-player-ads-skip, .bpx-player-ad-skip');
        if (Array.prototype.some.call(markers, isVisible)) return player;
    }
    return null;
}

function clickSkipButton() {
    if (!CFG.autoSkip || state.destroyed) return false;
    var player = findAdPlayer();
    if (!player) return false;
    var selectors = [
        '.bpx-player-ads-skip',
        '.bpx-player-ad-skip',
        '.bpx-player-ads .skip-button',
        '.bpx-player-btn-skip',
        '.bilibili-player-video-btn-jump',
        '.bilibili-player-video-toast-bottom-skip',
        '.bpx-player-ad-wrap .skip-button'
    ];

    var buttons = player.querySelectorAll(selectors.join(','));
    for (var i = 0; i < buttons.length; i++) {
        var button = buttons[i];
        if (!isVisible(button)) continue;
        var now = Date.now();
        if (button === state.lastSkipButton && now - state.lastSkipAt < 1500) return false;
        state.lastSkipButton = button;
        state.lastSkipAt = now;
        button.click();
        state.skippedCount++;
        GM_log('clicked a video ad skip control (total: ' + state.skippedCount + ')');
        return true;
    }
    return false;
}

function startMonitoring() {
    if (state.destroyed || state.timer !== null) return;
    if (!state.style) hidePromotionalPlacements();
    if (CFG.autoSkip && !document.hidden) {
        clickSkipButton();
        state.timer = window.setInterval(clickSkipButton, CFG.interval);
    }
    GM_log('video ad helper started (interval=' + CFG.interval + 'ms)');
}

function onVisibilityChange() {
    if (!document.hidden) return startMonitoring();
    if (state.timer !== null) window.clearInterval(state.timer);
    state.timer = null;
}

function onPageHide(event) {
    if (!event.persisted) destroy();
}

function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.timer !== null) window.clearInterval(state.timer);
    if (state.style && state.style.parentNode) state.style.parentNode.removeChild(state.style);
    document.removeEventListener('DOMContentLoaded', startMonitoring);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
}

document.addEventListener('visibilitychange', onVisibilityChange);
window.addEventListener('pagehide', onPageHide);
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startMonitoring, { once: true });
} else {
    startMonitoring();
}
