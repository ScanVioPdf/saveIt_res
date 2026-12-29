// ==UserScript==
// @name         Batch Image Downloader
// @name:zh-CN   批量图片下载器
// @name:zh-TW   批次圖片下載器
// @namespace    saveit.browser.batch-image-downloader
// @version      1.2.0
// @description  Adds non-invasive download controls to large webpage images
// @description:zh-CN  为网页中的大图添加不改变页面布局的下载按钮
// @description:zh-TW  為網頁中的大圖新增不改變頁面版面的下載按鈕
// @author       SaveIt Browser
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_log
// @grant        GM_addStyle
// @grant        GM_download
// @grant        GM_info
// @saveit-option {"type":"switch","key":"enabled","label":"Enable download buttons","description":"Show download controls on large images","default":true}
// @saveit-option {"type":"slider","key":"min_size","label":"Minimum image size (px)","description":"Only show controls when both image dimensions meet this size","default":200,"min":50,"max":1000}
// @saveit-option {"type":"switch","key":"show_size","label":"Show image dimensions","description":"Show image dimensions in the button tooltip","default":true}
// ==/UserScript==

'use strict';

var STATE_KEY = '__saveitBuiltinImageDownloader';
var scriptInfo = typeof GM_info !== 'undefined' && GM_info.script || {};
var MAX_LOCAL_IMAGE_BYTES = 20 * 1024 * 1024;
var MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;
var IMAGE_EXTENSIONS = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
    webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp',
    tif: 'image/tiff', tiff: 'image/tiff', ico: 'image/x-icon', heic: 'image/heic', heif: 'image/heif'
};
var previousState = window[STATE_KEY];
if (previousState && typeof previousState.destroy === 'function') {
    previousState.destroy();
}

function numberInRange(value, fallback, minimum, maximum) {
    var parsed = Number(value);
    return Number.isFinite(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

var CFG = {
    enabled: GM_getValue('enabled', true) && typeof GM_download === 'function' && scriptInfo.imageDownloadAvailable !== false,
    minSize: numberInRange(GM_getValue('min_size', 200), 200, 50, 1000),
    showSize: GM_getValue('show_size', true)
};

var state = {
    records: new Map(),
    dataInfoCache: new WeakMap(),
    observer: null,
    resizeObserver: null,
    geometryTimer: null,
    routeTimer: null,
    lastUrl: window.location.href,
    style: null,
    pendingDownloads: new Set(),
    downloadCount: 0,
    destroyed: false,
    destroy: destroy
};
window[STATE_KEY] = state;

function localizedDownloadLabel() {
    if (scriptInfo.imageDownloadLabel) return scriptInfo.imageDownloadLabel;
    var language = (navigator.language || document.documentElement.lang || '').toLowerCase();
    if (language.indexOf('zh') === 0) return language.indexOf('tw') !== -1 || language.indexOf('hk') !== -1 || language.indexOf('hant') !== -1 ? '下載圖片' : '下载图片';
    return 'Download image';
}

function isLargeEnough(image) {
    return image.naturalWidth >= CFG.minSize && image.naturalHeight >= CFG.minSize;
}

function isRenderable(image) {
    if (!image.isConnected || !image.complete || !isLargeEnough(image) || !getDownloadSource(image)) return false;
    var rect = image.getBoundingClientRect();
    var style = window.getComputedStyle(image);
    var visibleWidth = Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
    var visibleHeight = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
    if (image.checkVisibility && !image.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return false;
    return visibleWidth >= 52 && visibleHeight >= 52 && style.display !== 'none' &&
        style.visibility !== 'hidden' && parseFloat(style.opacity) > 0;
}

function getDownloadSource(image) {
    var source = image.currentSrc || image.getAttribute('src') || image.getAttribute('data-src') || image.getAttribute('data-original');
    if (!source) return null;
    if (/^data:/i.test(source)) return getDataImageInfo(image, source) ? source : null;
    try {
        var url = new URL(source, image.baseURI || window.location.href);
        return /^(https?|blob):$/i.test(url.protocol) ? url.href : null;
    } catch (_) {
        return null;
    }
}

function normalizeMimeType(value) {
    var mime = String(value || '').split(';')[0].trim().toLowerCase();
    return /^image\/[a-z0-9.+-]+$/i.test(mime) ? mime : '';
}

function extensionForMime(mimeType) {
    var normalized = normalizeMimeType(mimeType);
    var match = Object.keys(IMAGE_EXTENSIONS).find(function(extension) {
        return IMAGE_EXTENSIONS[extension] === normalized && extension !== 'jpeg' && extension !== 'tif';
    });
    return match || '';
}

function mimeTypeFromSource(source) {
    var dataInfo = dataImageInfo(source);
    if (dataInfo) return dataInfo.mimeType;
    try {
        var pathname = new URL(source, window.location.href).pathname.toLowerCase();
        var extension = pathname.substring(pathname.lastIndexOf('.') + 1);
        return IMAGE_EXTENSIONS[extension] || '';
    } catch (_) {
        return '';
    }
}

function dataImageInfo(source) {
    if (!/^data:/i.test(source)) return null;
    if (source.length > MAX_INLINE_IMAGE_BYTES * 4 / 3 + 1024) return null;
    var comma = source.indexOf(',');
    if (comma < 6 || comma > 512) return null;
    var metadata = source.substring(5, comma).split(';');
    var mimeType = normalizeMimeType(metadata[0]);
    if (!mimeType) return null;
    var payload = source.substring(comma + 1);
    var isBase64 = metadata.slice(1).some(function(part) { return part.toLowerCase() === 'base64'; });
    var size = 0;
    if (isBase64) {
        var usefulLength = payload.replace(/\s/g, '').length;
        var padding = /==$/.test(payload) ? 2 : (/=$/.test(payload) ? 1 : 0);
        if (!usefulLength || usefulLength % 4 !== 0) return null;
        size = usefulLength / 4 * 3 - padding;
    } else {
        for (var index = 0; index < payload.length;) {
            if (payload.charAt(index) === '%') {
                if (index + 2 >= payload.length || !/^[0-9a-f]{2}$/i.test(payload.substr(index + 1, 2))) return null;
                size++;
                index += 3;
            } else {
                var codePoint = payload.codePointAt(index);
                size += codePoint <= 0x7f ? 1 : (codePoint <= 0x7ff ? 2 : (codePoint <= 0xffff ? 3 : 4));
                index += codePoint > 0xffff ? 2 : 1;
            }
            if (size > MAX_INLINE_IMAGE_BYTES) return null;
        }
    }
    return size > 0 && size <= MAX_INLINE_IMAGE_BYTES ? { mimeType: mimeType, size: size } : null;
}

function getDataImageInfo(image, source) {
    var cached = state.dataInfoCache.get(image);
    if (cached && cached.source === source) return cached.info;
    var info = dataImageInfo(source);
    state.dataInfoCache.set(image, { source: source, info: info });
    return info;
}

function filenameFromUrl(source, mimeType) {
    var extension = extensionForMime(mimeType);
    var filename = 'image' + (extension ? '.' + extension : '.jpg');
    if (/^https?:/i.test(source)) {
        try {
            var pathname = new URL(source, window.location.href).pathname;
            var candidate = pathname.substring(pathname.lastIndexOf('/') + 1);
            if (candidate) {
                try { filename = decodeURIComponent(candidate); }
                catch (_) { filename = candidate; }
            }
        } catch (_) {
            // Use the fallback filename.
        }
    }
    filename = filename.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
    var currentExtension = filename.substring(filename.lastIndexOf('.') + 1).toLowerCase();
    if (extension && !IMAGE_EXTENSIONS[currentExtension]) filename += '.' + extension;
    else if (filename.indexOf('.') === -1) filename += '.jpg';
    return filename;
}

function requestNativeDownload(source, mimeType, size) {
    if (typeof GM_download !== 'function') {
        GM_log('cannot download image: native download API is unavailable');
        return false;
    }
    var accepted = GM_download({
        url: source,
        name: filenameFromUrl(source, mimeType),
        mime: mimeType || undefined,
        size: typeof size === 'number' ? size : undefined
    });
    if (!accepted) GM_log('cannot download image: native download request was rejected');
    return accepted;
}

function downloadImage(image) {
    var source = getDownloadSource(image);
    if (!source) {
        GM_log('cannot download image: unsupported source');
        return;
    }

    var dataInfo = /^data:/i.test(source) ? getDataImageInfo(image, source) : null;
    if (dataInfo) {
        if (requestNativeDownload(source, dataInfo.mimeType, dataInfo.size)) state.downloadCount++;
        return;
    }

    if (/^blob:/i.test(source)) {
        if (typeof fetch !== 'function') return;
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        if (controller) state.pendingDownloads.add(controller);
        fetch(source, controller ? { signal: controller.signal } : undefined)
            .then(function(response) {
                if (!response.ok || Number(response.headers.get('content-length')) > MAX_LOCAL_IMAGE_BYTES) {
                    throw new Error('Image unavailable');
                }
                return response.blob();
            })
            .then(function(blob) {
                if (state.destroyed || !image.isConnected || getDownloadSource(image) !== source) return;
                if (!blob || blob.size <= 0 || blob.size > MAX_LOCAL_IMAGE_BYTES) {
                    GM_log('cannot download image: local image is empty or too large');
                    return;
                }
                var declaredType = String(blob.type || '');
                var mimeType = normalizeMimeType(declaredType) || mimeTypeFromSource(source);
                if (declaredType && !mimeType) {
                    GM_log('cannot download image: local URL does not contain image data');
                    return;
                }
                if (requestNativeDownload(source, mimeType, blob.size)) state.downloadCount++;
            })
            .catch(function(error) {
                if (!error || error.name !== 'AbortError') GM_log('cannot inspect local image before download');
            })
            .then(function() {
                if (controller) state.pendingDownloads.delete(controller);
            });
        return;
    }

    if (requestNativeDownload(source, mimeTypeFromSource(source), undefined)) state.downloadCount++;
}

function updateRecord(record) {
    if (state.destroyed) return;
    var image = record.image;
    var button = record.button;
    if (!button.isConnected && document.body) document.body.appendChild(button);
    if (!isRenderable(image)) {
        button.hidden = true;
        return;
    }

    var rect = image.getBoundingClientRect();
    var buttonSize = 44;
    button.hidden = false;
    var rtl = getComputedStyle(document.documentElement).direction === 'rtl';
    var left = rtl ? rect.left + 6 : rect.right - buttonSize - 6;
    button.style.left = Math.max(4, Math.min(window.innerWidth - buttonSize - 4, left)) + 'px';
    button.style.top = Math.max(4, Math.min(window.innerHeight - buttonSize - 4, rect.top + 6)) + 'px';
    button.title = CFG.showSize
        ? localizedDownloadLabel() + ' (' + image.naturalWidth + ' × ' + image.naturalHeight + ' px)'
        : localizedDownloadLabel();
    button.setAttribute('aria-label', button.title);
}

function removeRecord(image) {
    var record = state.records.get(image);
    if (!record) return;
    image.removeEventListener('mouseenter', record.show);
    image.removeEventListener('mouseleave', record.hideSoon);
    record.button.removeEventListener('mouseenter', record.show);
    record.button.removeEventListener('mouseleave', record.hideSoon);
    record.button.removeEventListener('focus', record.show);
    record.button.removeEventListener('blur', record.hideSoon);
    if (record.hideTimer !== null) window.clearTimeout(record.hideTimer);
    if (state.resizeObserver) state.resizeObserver.unobserve(image);
    record.button.remove();
    state.records.delete(image);
}

function applyButtonBaseStyle(button) {
    var declarations = {
        position: 'fixed', boxSizing: 'border-box', width: '44px', height: '44px',
        margin: '0', padding: '0', border: '1px solid rgba(255, 255, 255, .35)',
        borderRadius: '4px', background: 'rgba(20, 20, 20, .82)', color: '#fff',
        font: '700 24px/42px sans-serif', textAlign: 'center', pointerEvents: 'auto',
        transition: 'opacity .15s ease', zIndex: '2147483646'
    };
    Object.keys(declarations).forEach(function(property) {
        button.style.setProperty(property.replace(/[A-Z]/g, function(letter) {
            return '-' + letter.toLowerCase();
        }), declarations[property], 'important');
    });
    var alwaysVisible = !window.matchMedia || window.matchMedia('(hover: none), (pointer: coarse)').matches;
    button.style.setProperty('opacity', alwaysVisible ? '.92' : '0', 'important');
    button.style.setProperty('pointer-events', alwaysVisible ? 'auto' : 'none', 'important');
}

function createButton(image) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'saveit-image-download-button';
    button.textContent = '↓';
    button.setAttribute('aria-label', localizedDownloadLabel());
    applyButtonBaseStyle(button);

    var record = { image: image, button: button, hideTimer: null };
    record.show = function() {
        if (record.hideTimer !== null) window.clearTimeout(record.hideTimer);
        button.classList.add('saveit-image-download-button-visible');
        button.style.setProperty('opacity', '.92', 'important');
        button.style.setProperty('pointer-events', 'auto', 'important');
    };
    record.hideSoon = function() {
        if (record.hideTimer !== null) window.clearTimeout(record.hideTimer);
        record.hideTimer = window.setTimeout(function() {
            button.classList.remove('saveit-image-download-button-visible');
            var alwaysVisible = !window.matchMedia || window.matchMedia('(hover: none), (pointer: coarse)').matches;
            button.style.setProperty('opacity', alwaysVisible ? '.92' : '0', 'important');
            button.style.setProperty('pointer-events', alwaysVisible ? 'auto' : 'none', 'important');
            record.hideTimer = null;
        }, 180);
    };

    button.addEventListener('click', function(event) {
        event.preventDefault();
        event.stopPropagation();
        if (event.isTrusted && !state.destroyed && !button.hidden && isRenderable(image)) downloadImage(image);
    });
    image.addEventListener('mouseenter', record.show);
    image.addEventListener('mouseleave', record.hideSoon);
    button.addEventListener('mouseenter', record.show);
    button.addEventListener('mouseleave', record.hideSoon);
    button.addEventListener('focus', record.show);
    button.addEventListener('blur', record.hideSoon);

    state.records.set(image, record);
    if (state.resizeObserver) state.resizeObserver.observe(image);
    document.body.appendChild(button);
    updateRecord(record);
}

function processImage(image) {
    if (!image || image.tagName !== 'IMG' || !image.isConnected) return;
    if (!image.complete || image.naturalWidth <= 0) {
        var loadingRecord = state.records.get(image);
        if (loadingRecord) loadingRecord.button.hidden = true;
        return;
    }
    if (!isLargeEnough(image) || !getDownloadSource(image)) return removeRecord(image);
    var record = state.records.get(image);
    if (record) updateRecord(record);
    else createButton(image);
}

function cleanupImage(image) {
    removeRecord(image);
    state.dataInfoCache.delete(image);
}

function cleanupTree(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.isConnected) return;
    if (root.tagName === 'IMG') cleanupImage(root);
    if (root.querySelectorAll) {
        Array.prototype.forEach.call(root.querySelectorAll('img'), cleanupImage);
    }
}

function processTree(root) {
    if (root.nodeType !== 1) return;
    if (root.tagName === 'IMG') processImage(root);
    if (root.querySelectorAll) {
        Array.prototype.forEach.call(root.querySelectorAll('img'), processImage);
    }
}

function updateAllGeometry() {
    if (state.destroyed) return;
    state.geometryTimer = null;
    state.records.forEach(function(record, image) {
        if (!image.isConnected) removeRecord(image);
        else updateRecord(record);
    });
}

function scheduleGeometryUpdate() {
    if (state.destroyed || state.geometryTimer !== null) return;
    state.geometryTimer = window.setTimeout(updateAllGeometry, 50);
}

function onResize() {
    scheduleGeometryUpdate();
}

function onRouteChange() {
    state.lastUrl = window.location.href;
    if (document.body) processTree(document.body);
    scheduleGeometryUpdate();
    if (state.routeTimer !== null) window.clearTimeout(state.routeTimer);
    state.routeTimer = window.setTimeout(function() {
        state.routeTimer = null;
        if (document.body) processTree(document.body);
        scheduleGeometryUpdate();
    }, 300);
}

function onImageEvent(event) {
    var image = event.target;
    if (!image || image.tagName !== 'IMG' || state.destroyed) return;
    if (event.type === 'error') cleanupImage(image);
    else processImage(image);
    scheduleGeometryUpdate();
}

function onMutations(mutations) {
    if (state.destroyed) return;
    if (window.location.href !== state.lastUrl) onRouteChange();
    mutations.forEach(function(mutation) {
        if (mutation.type === 'attributes') {
            processImage(mutation.target);
            return;
        }
        Array.prototype.forEach.call(mutation.addedNodes, processTree);
        Array.prototype.forEach.call(mutation.removedNodes, cleanupTree);
    });
    scheduleGeometryUpdate();
}

function startMonitoring() {
    if (!CFG.enabled || state.destroyed || state.observer || !document.body) return;
    if (typeof ResizeObserver === 'function') {
        state.resizeObserver = new ResizeObserver(scheduleGeometryUpdate);
    }
    processTree(document.body);
    state.observer = new MutationObserver(onMutations);
    state.observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'srcset', 'data-src', 'data-original']
    });
    // Picture media queries can change currentSrc without mutating the img element.
    document.addEventListener('load', onImageEvent, true);
    document.addEventListener('error', onImageEvent, true);
    document.addEventListener('scroll', scheduleGeometryUpdate, true);
    document.addEventListener('transitionend', scheduleGeometryUpdate, true);
    document.addEventListener('animationend', scheduleGeometryUpdate, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('load', onRouteChange);
    window.addEventListener('pageshow', onRouteChange);
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', onRouteChange);
    GM_log('image download controls started (minimum size: ' + CFG.minSize + 'px)');
}

function onPageHide(event) {
    if (!event.persisted) destroy();
}

function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.observer) state.observer.disconnect();
    if (state.resizeObserver) state.resizeObserver.disconnect();
    if (state.geometryTimer !== null) window.clearTimeout(state.geometryTimer);
    if (state.routeTimer !== null) window.clearTimeout(state.routeTimer);
    state.pendingDownloads.forEach(function(controller) { controller.abort(); });
    state.pendingDownloads.clear();
    Array.from(state.records.keys()).forEach(removeRecord);
    if (state.style && state.style.parentNode) state.style.parentNode.removeChild(state.style);
    document.removeEventListener('DOMContentLoaded', startMonitoring);
    document.removeEventListener('load', onImageEvent, true);
    document.removeEventListener('error', onImageEvent, true);
    document.removeEventListener('scroll', scheduleGeometryUpdate, true);
    document.removeEventListener('transitionend', scheduleGeometryUpdate, true);
    document.removeEventListener('animationend', scheduleGeometryUpdate, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('load', onRouteChange);
    window.removeEventListener('pageshow', onRouteChange);
    window.removeEventListener('popstate', onRouteChange);
    window.removeEventListener('hashchange', onRouteChange);
    window.removeEventListener('pagehide', onPageHide);
    if (window[STATE_KEY] === state) delete window[STATE_KEY];
}

if (CFG.enabled) state.style = GM_addStyle('\
.saveit-image-download-button[hidden] { display:none !important; }\
.saveit-image-download-button {\
    position: fixed !important;\
    box-sizing: border-box !important;\
    width: 44px !important;\
    height: 44px !important;\
    margin: 0 !important;\
    padding: 0 !important;\
    border: 1px solid rgba(255, 255, 255, .35) !important;\
    border-radius: 4px !important;\
    background: rgba(20, 20, 20, .82) !important;\
    color: #fff !important;\
    font: 700 24px/42px sans-serif !important;\
    text-align: center !important;\
    opacity: 0 !important;\
    pointer-events: auto !important;\
    transition: opacity .15s ease !important;\
    z-index: 2147483646 !important;\
}\
.saveit-image-download-button-visible,\
.saveit-image-download-button:focus-visible {\
    opacity: .92 !important;\
}\
@media (hover: none), (pointer: coarse) {\
    .saveit-image-download-button { opacity: .92 !important; }\
}\
');

window.addEventListener('pagehide', onPageHide);
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startMonitoring, { once: true });
} else {
    startMonitoring();
}
