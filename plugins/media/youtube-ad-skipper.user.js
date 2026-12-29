// ==UserScript==
// @name         YouTube Ad Skipper
// @name:zh-CN   YouTube 广告跳过
// @name:zh-TW   YouTube 廣告跳過
// @namespace    saveit.browser.youtube-ad-skipper
// @version      1.2.0
// @description  Skips supported video ads when possible and can temporarily mute other ads
// @description:zh-CN  在支持的视频页面尽可能跳过广告，并可临时静音其他广告
// @description:zh-TW  在支援的影片頁面盡可能略過廣告，並可暫時將其他廣告靜音
// @author       SaveIt Browser
// @match        *://*.youtube.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_log
// @saveit-option {"type":"switch","key":"auto_skip","label":"Auto-skip ads","description":"Click a supported skip control when it appears","default":true}
// @saveit-option {"type":"switch","key":"mute_ads","label":"Mute unskippable ads","description":"Temporarily mute the video during detected ads","default":true}
// @saveit-option {"type":"slider","key":"check_interval","label":"Check interval (ms)","description":"How often to check the active video player","default":500,"min":100,"max":2000}
// ==/UserScript==

'use strict';

var STATE_KEY = '__saveitBuiltinVideoAdSkipperA';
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
    muteAds: GM_getValue('mute_ads', true),
    interval: numberInRange(GM_getValue('check_interval', 500), 500, 100, 2000)
};

var state = {
    player: null,
    video: null,
    mutedByScript: false,
    adActive: false,
    timer: null,
    lastSkipButton: null,
    lastSkipAt: 0,
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

function restoreVideoAudio() {
    if (state.video && state.mutedByScript) {
        state.video.muted = false;
    }
    state.mutedByScript = false;
    state.adActive = false;
}

function findActivePlayer() {
    var players = document.querySelectorAll('#movie_player, .html5-video-player');
    var fallback = null;
    for (var i = 0; i < players.length; i++) {
        if (!isVisible(players[i])) continue;
        var video = mainVideo(players[i]);
        if (!video) continue;
        if (!video.paused && !video.ended) return players[i];
        if (!fallback) fallback = players[i];
    }
    return fallback;
}

function mainVideo(player) {
    return player && (player.querySelector('video.html5-main-video') || player.querySelector('video'));
}

function findVideo(player) {
    var current = mainVideo(player);
    if (current !== state.video) {
        restoreVideoAudio();
        state.video = current;
        state.lastSkipButton = null;
    }
    return state.video;
}

function isAdPlaying(player) {
    if (!player) return false;
    if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) return true;
    return Array.prototype.some.call(player.querySelectorAll(
        '.ytp-ad-skip-button-modern, .ytp-ad-skip-button, .ytp-skip-ad-button, ' +
        '.ytp-ad-skip-button-slot button, .ytp-ad-player-overlay, .ytp-ad-text-overlay'
    ), isVisible);
}

function isVisible(element) {
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true' ||
        element.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) return false;
    if (element.checkVisibility && !element.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return false;
    var style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' &&
        parseFloat(style.opacity || '1') > 0 && element.getClientRects().length > 0;
}

function clickSkipButton(player) {
    if (!CFG.autoSkip || !player) return false;
    var selectors = [
        '.ytp-ad-skip-button-modern',
        '.ytp-ad-skip-button',
        '.ytp-skip-ad-button',
        '.ytp-ad-skip-button-slot button',
        'button[id^="skip-button"]'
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
        GM_log('clicked a video ad skip control');
        return true;
    }
    return false;
}

function handleAdState() {
    if (state.destroyed) return;
    var player = findActivePlayer();
    state.player = player;
    var video = findVideo(player);
    if (!video) return;

    if (!isAdPlaying(player)) {
        restoreVideoAudio();
        return;
    }
    // A skip can synchronously return to the programme or replace the video.
    if (clickSkipButton(player) && (!player.isConnected || mainVideo(player) !== video || !isAdPlaying(player))) {
        restoreVideoAudio();
        return;
    }
    if (!state.adActive && CFG.muteAds && !video.muted) {
        video.muted = true;
        state.mutedByScript = true;
    } else if (state.mutedByScript && !video.muted) {
        // Respect a manual unmute for the rest of this ad.
        state.mutedByScript = false;
    }
    state.adActive = true;
}

function onVisibilityChange() {
    if (!document.hidden) return startMonitoring();
    if (state.timer !== null) window.clearInterval(state.timer);
    state.timer = null;
    restoreVideoAudio();
}

function startMonitoring() {
    if (state.destroyed || state.timer !== null || document.hidden || (!CFG.autoSkip && !CFG.muteAds)) return;
    handleAdState();
    state.timer = window.setInterval(handleAdState, CFG.interval);
    GM_log('video ad monitoring started (interval=' + CFG.interval + 'ms)');
}

function onPageHide(event) {
    if (!event.persisted) destroy();
}

function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.timer !== null) window.clearInterval(state.timer);
    restoreVideoAudio();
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
