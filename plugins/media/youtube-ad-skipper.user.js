// ==UserScript==
// @name         YouTube Ad Skipper
// @name:zh-CN   YouTube 广告跳过
// @name:zh-TW   YouTube 廣告跳過
// @namespace    saveit.browser.youtube-ad-skipper
// @version      1.1.0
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
// @saveit-option {"type":"number","key":"check_interval","label":"Check interval (ms)","description":"How often to check the active video player","default":500,"min":100,"max":2000}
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
    originalMuted: false,
    timer: null,
    lastSkipButton: null,
    lastSkipAt: 0,
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

function restoreVideoAudio() {
    if (state.video && state.mutedByScript) {
        state.video.muted = state.originalMuted;
    }
    state.mutedByScript = false;
}

function findActivePlayer() {
    var players = document.querySelectorAll('#movie_player, .html5-video-player');
    for (var i = 0; i < players.length; i++) {
        if (isVisible(players[i]) && players[i].querySelector('video.html5-main-video, video')) return players[i];
    }
    for (var j = 0; j < players.length; j++) {
        if (players[j].querySelector('video.html5-main-video, video')) return players[j];
    }
    return null;
}

function findVideo(player) {
    var current = player ? player.querySelector('video.html5-main-video, video') : null;
    if (current !== state.video) {
        restoreVideoAudio();
        state.video = current;
        state.lastSkipButton = null;
    }
    return state.video;
}

function isAdPlaying(player) {
    return !!(player && (
        player.classList.contains('ad-showing') ||
        player.classList.contains('ad-interrupting') ||
        isVisible(player.querySelector('.ytp-ad-skip-button-modern, .ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-player-overlay, .ytp-ad-text-overlay'))
    ));
}

function isVisible(element) {
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true' ||
        element.getAttribute('aria-hidden') === 'true') return false;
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

    for (var i = 0; i < selectors.length; i++) {
        var button = player.querySelector(selectors[i]);
        if (!isVisible(button)) continue;
        var now = Date.now();
        if (button === state.lastSkipButton && now - state.lastSkipAt < 1500) continue;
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

    if (isAdPlaying(player)) {
        clickSkipButton(player);
        if (CFG.muteAds && !state.mutedByScript && !video.muted) {
            state.originalMuted = video.muted;
            video.muted = true;
            state.mutedByScript = true;
            GM_log('temporarily muted a detected video ad');
        } else if (CFG.muteAds && state.mutedByScript && !video.muted) {
            video.muted = true;
        }
    } else {
        restoreVideoAudio();
    }
}

function startMonitoring() {
    if (state.destroyed || state.timer !== null) return;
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
    window.removeEventListener('pagehide', onPageHide);
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
}

window.addEventListener('pagehide', onPageHide);
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startMonitoring, { once: true });
} else {
    startMonitoring();
}
