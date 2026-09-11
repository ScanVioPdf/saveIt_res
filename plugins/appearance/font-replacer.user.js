// ==UserScript==
// @name         Font Replacer
// @name:zh-CN   字体替换
// @name:zh-TW   字型替換
// @namespace    saveit.browser.font-replacer
// @version      1.1.0
// @description  Replaces common text fonts while preserving code and icon glyphs
// @description:zh-CN  替换常见文本字体，同时保留代码和图标字形
// @description:zh-TW  取代常見文字字型，同時保留程式碼和圖示字形
// @author       SaveIt Browser
// @match        *://*/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_log
// @grant        GM_addStyle
// @saveit-option {"type":"switch","key":"enabled","label":"Enable font replacement","description":"Replace fonts used by common text elements","default":false}
// @saveit-option {"type":"switch","key":"use_system_font","label":"Use system font","description":"Use the system default font stack","default":true}
// @saveit-option {"type":"switch","key":"improve_readability","label":"Improve readability","description":"Increase line height for paragraphs, lists, and quotations","default":true}
// ==/UserScript==

'use strict';

var STATE_KEY = '__saveitBuiltinFontReplacer';
var previousState = window[STATE_KEY];
if (previousState && typeof previousState.destroy === 'function') {
    previousState.destroy();
}

var CFG = {
    enabled: GM_getValue('enabled', false),
    useSystemFont: GM_getValue('use_system_font', true),
    improveReadability: GM_getValue('improve_readability', true)
};

var state = {
    style: null,
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

function injectFontStyles() {
    if (!CFG.enabled) {
        GM_log('font replacement disabled');
        return;
    }

    var fontFamily = CFG.useSystemFont
        ? '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"'
        : 'Arial, "Helvetica Neue", Helvetica, sans-serif';
    var readabilityRule = CFG.improveReadability
        ? 'p, li, blockquote, dd { line-height: 1.6 !important; }'
        : '';

    var fontCSS = '\
html, body, p, li, dt, dd, td, th, label, legend, caption, blockquote,\
h1, h2, h3, h4, h5, h6, input, select, textarea {\
    font-family: ' + fontFamily + ' !important;\
}\
' + readabilityRule + '\
code, pre, kbd, samp, tt, var {\
    font-family: "SF Mono", Monaco, "Cascadia Code", "Roboto Mono", Consolas, "Courier New", monospace !important;\
}\
';

    state.style = GM_addStyle(fontCSS);
    GM_log('font replacement applied (system font: ' + CFG.useSystemFont + ', readability: ' + CFG.improveReadability + ')');
}

function onPageHide(event) {
    if (!event.persisted) destroy();
}

function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.style && state.style.parentNode) state.style.parentNode.removeChild(state.style);
    window.removeEventListener('pagehide', onPageHide);
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
}

window.addEventListener('pagehide', onPageHide);
injectFontStyles();
