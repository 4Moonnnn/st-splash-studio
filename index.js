import { OUTPUT, clamp, makeFrame, moveFrame, zoomFrame, drawFrame, frameRect } from './crop.js';
import { isGif, inspectGif, MAX_GIF_BYTES } from './gif.js';

const API = '/api/plugins/st-splash-studio';
const DEFAULT_LOGO = '/img/logo.png';
const MAX_SOURCE = 16 * 1024 * 1024;
const MAX_PIXELS = 32_000_000;
const template = `
<div class="stss-panel inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>开屏工坊 · Splash Studio</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content stss-body" style="display:none">
        <p class="stss-status" role="status" aria-live="polite">正在连接服务端…</p>
        <input type="file" class="stss-file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif" aria-label="选择图片">
        <div class="stss-row">
            <button type="button" class="menu_button stss-upload"><i class="fa-solid fa-image"></i> 选择图片</button>
        </div>
        <div class="stss-stage">
            <figure>
                <figcaption>裁剪画布 · 512 × 512</figcaption>
                <div class="stss-crop">
                    <canvas class="stss-canvas" width="512" height="512" tabindex="0" aria-label="拖动图片调整位置，也可用方向键移动"></canvas>
                    <div class="stss-gif-layer stss-motion-frame" hidden><img alt="" draggable="false"></div>
                    <div class="stss-empty">选择一张图片</div>
                </div>
            </figure>
            <figure>
                <figcaption>启动屏预览（比例示意）</figcaption>
                <div class="stss-preview">
                    <div class="stss-preview-screen">
                        <img class="stss-preview-logo" alt="默认 Logo 预览" src="/img/logo.png">
                        <canvas class="stss-preview-canvas stss-preview-logo" width="512" height="512" aria-label="自定义 Logo 预览" hidden></canvas>
                        <div class="stss-gif-preview stss-preview-logo stss-motion-frame" aria-label="GIF 动图预览" hidden><img alt="" draggable="false"></div>
                        <i class="fa-solid fa-gear" aria-hidden="true"></i>
                        <span class="stss-preview-text">Initializing…</span>
                    </div>
                </div>
            </figure>
        </div>
        <div class="stss-row">
            <button type="button" class="menu_button stss-contain" data-edit>完整适应</button>
            <button type="button" class="menu_button stss-cover" data-edit>填满画布</button>
            <button type="button" class="menu_button stss-center" data-edit>居中</button>
        </div>
        <div class="stss-controls">
            <label class="stss-label" for="stss-zoom">缩放 <output class="stss-zoom-val">100%</output></label>
            <input id="stss-zoom" type="range" min="15" max="600" step="1" value="100" data-edit>
            <label class="stss-label" for="stss-size">显示宽度 <output class="stss-size-val">150 px</output></label>
            <input id="stss-size" type="range" min="64" max="320" step="1" value="150">
        </div>
        <p class="stss-note">拖动调整位置，滚轮或滑块调整缩放。透明背景会保留；GIF 保留原始动画及裁剪参数（最大 3 MiB）。</p>
        <div class="stss-row stss-actions">
            <button type="button" class="menu_button stss-test">全屏预览</button>
            <button type="button" class="menu_button stss-save stss-primary">保存开屏</button>
            <button type="button" class="menu_button stss-reset">恢复默认</button>
        </div>
        <p class="stss-note">保存后刷新页面查看实际开屏；该设置对当前酒馆实例的所有用户生效。</p>
    </div>
</div>`;

async function api(path, method = 'GET', body) {
    const context = globalThis.SillyTavern?.getContext?.();
    if (!context?.getRequestHeaders) throw new Error('无法获取酒馆请求头，请更新酒馆。');
    const response = await fetch(API + path, {
        method, headers: context.getRequestHeaders(), credentials: 'same-origin', cache: 'no-store',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 404) throw new Error('未检测到服务端插件。请按照 README 安装并重启酒馆。');
    let result;
    try { result = await response.json(); }
    catch { throw new Error('服务端返回了非预期响应，请检查插件是否已启用。'); }
    if (!response.ok) throw new Error(result.error || '操作失败（' + response.status + '）');
    return result;
}
function loadImage(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('无法解码图片，请使用有效的 PNG、JPEG、WebP 或 GIF。'));
        image.src = url;
    });
}
function gifDataUrl(bytes) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('读取 GIF 失败。'));
        reader.readAsDataURL(new Blob([bytes], { type: 'image/gif' }));
    });
}
function updateGifLayer(layer, dataUrl, frame) {
    const img = layer.querySelector('img');
    if (!dataUrl || !frame) {
        layer.hidden = true;
        img.removeAttribute('src');
        return;
    }
    const rect = frameRect(frame);
    const percent = value => value / OUTPUT * 100 + '%';
    if (img.getAttribute('src') !== dataUrl) img.src = dataUrl;
    Object.assign(img.style, {
        position: 'absolute',
        width: percent(rect.width), height: percent(rect.height),
        left: percent(rect.left), top: percent(rect.top),
        maxWidth: 'none', maxHeight: 'none', objectFit: 'fill',
    });
    layer.hidden = false;
}
function sourceSize(width, height) {
    if (!width || !height || width * height > MAX_PIXELS) throw new Error('图片分辨率过大，请先将其缩小至 3200 万像素以内。');
}
function downsample(image) {
    const width = image.naturalWidth, height = image.naturalHeight;
    sourceSize(width, height);
    const scale = Math.min(1, 2048 / Math.max(width, height));
    if (scale === 1) return image;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
}
function install() {
    const host = document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings');
    if (!host || document.querySelector('.stss-panel')) return;
    host.insertAdjacentHTML('beforeend', template);
    const root = host.querySelector('.stss-panel');
    const $ = (selector) => root.querySelector(selector);
    const canvas = $('.stss-canvas');
    const ctx = canvas.getContext('2d');
    const preview = $('.stss-preview-logo');
    const previewCanvas = $('.stss-preview-canvas');
    const previewCtx = previewCanvas.getContext('2d');
    const gifLayer = $('.stss-gif-layer'), gifPreview = $('.stss-gif-preview');
    const zoom = $('#stss-zoom'), size = $('#stss-size'), file = $('.stss-file');
    let source = null, gif = null, frame = null, backendVersion = '', backendReady = false, busy = false, edited = false, currentEnabled = false;
    let drag = null, renderPending = false, sourceGeneration = 0;
    function status(message, error = false) {
        const target = $('.stss-status');
        target.textContent = message;
        target.dataset.error = String(error);
    }
    function supportsGif() {
        const [major, minor] = backendVersion.split('.').map(Number);
        return major > 0 || (major === 0 && minor >= 2);
    }
    function refreshControls() {
        for (const elem of root.querySelectorAll('[data-edit]')) elem.disabled = busy || !source;
        $('.stss-upload').disabled = busy;
        size.disabled = busy || !source;
        $('.stss-save').disabled = busy || !source || !backendReady || !edited || (Boolean(gif) && !supportsGif());
        $('.stss-reset').disabled = busy || !backendReady || (!currentEnabled && !source);
        $('.stss-test').disabled = busy;
        $('.stss-empty').hidden = Boolean(source);
    }
    function renderNow() {
        renderPending = false;
        drawFrame(ctx, gif ? null : source, frame);
        preview.hidden = Boolean(source);
        previewCanvas.hidden = !source || Boolean(gif);
        previewCtx.clearRect(0, 0, OUTPUT, OUTPUT);
        if (source && !gif) previewCtx.drawImage(canvas, 0, 0);
        updateGifLayer(gifLayer, gif, frame);
        updateGifLayer(gifPreview, gif, frame);
        const previewWidth = Math.min(50, Number(size.value) / 6) + '%';
        preview.style.width = previewWidth;
        previewCanvas.style.width = previewWidth;
        gifPreview.style.width = previewWidth;
        zoom.value = String(Math.round((frame?.zoom ?? 1) * 100));
        $('.stss-zoom-val').textContent = zoom.value + '%';
        $('.stss-size-val').textContent = size.value + ' px';
        refreshControls();
    }
    function render() {
        if (!renderPending) {
            renderPending = true;
            requestAnimationFrame(renderNow);
        }
    }
    function edit() {
        edited = true;
        if (backendReady) {
            if (gif && !supportsGif()) status('GIF 可预览，但保存前请更新服务端插件至 0.2.0。', true);
            else status('有未保存的修改');
        }
        render();
    }
    function useSource(next, animated = null, savedFrame = null) {
        source = next;
        gif = animated;
        frame = savedFrame || makeFrame(next.naturalWidth || next.width, next.naturalHeight || next.height);
        render();
    }
    async function refreshState() {
        if (busy || backendReady) return;
        busy = true; refreshControls();
        try {
            const result = await api('/state');
            backendVersion = String(result.version || '');
            backendReady = true;
            currentEnabled = result.enabled === true;
            if (currentEnabled && result.image) {
                const image = await loadImage(result.image);
                const animated = result.format === 'gif' && result.image.startsWith('data:image/gif;base64,');
                useSource(image, animated ? result.image : null, animated ? result.frame : null);
                size.value = String(result.size);
            }
            edited = false;
            status(currentEnabled ? '已启用自定义开屏' : '当前使用酒馆默认图标');
        } catch (error) {
            status(error.message, true);
        } finally {
            busy = false; render();
        }
    }
    // Defer the request and image decoding until the editor is opened.
    $('.inline-drawer-toggle').addEventListener('click', () => { if (!backendReady) void refreshState(); });
    $('.stss-upload').addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
        const selected = file.files?.[0];
        file.value = '';
        if (!selected || busy) return;
        if (selected.size > MAX_SOURCE) return status('图片超过 16 MB，请先压缩。', true);
        const generation = ++sourceGeneration;
        const url = URL.createObjectURL(selected);
        busy = true; refreshControls();
        try {
            const head = new Uint8Array(await selected.slice(0, 6).arrayBuffer());
            const animated = isGif(head) || selected.type === 'image/gif';
            if (animated) {
                if (selected.size > MAX_GIF_BYTES) throw new Error('GIF 超过 3 MiB，请先压缩。');
                const bytes = new Uint8Array(await selected.arrayBuffer());
                const info = inspectGif(bytes);
                const data = await gifDataUrl(bytes);
                const img = await loadImage(data);
                if (img.naturalWidth !== info.width || img.naturalHeight !== info.height) throw new Error('GIF 尺寸与文件头不一致。');
                if (generation !== sourceGeneration) return;
                useSource(img, data);
            } else {
                const img = await loadImage(url);
                if (generation !== sourceGeneration) return;
                useSource(downsample(img));
            }
            edit();
        } catch (error) { status(error.message, true); }
        finally { URL.revokeObjectURL(url); busy = false; render(); }
    });
    $('.stss-contain').addEventListener('click', () => {
        if (!source || busy) return;
        frame = makeFrame(frame.width, frame.height, 'contain'); edit();
    });
    $('.stss-cover').addEventListener('click', () => {
        if (!source || busy) return;
        frame = makeFrame(frame.width, frame.height, 'cover'); edit();
    });
    $('.stss-center').addEventListener('click', () => {
        if (!frame || busy) return;
        moveFrame(frame, 0, 0); edit();
    });
    zoom.addEventListener('input', () => { if (frame && !busy) { zoomFrame(frame, +zoom.value / 100); edit(); } });
    size.addEventListener('input', () => { if (!busy && source) edit(); });
    function localPoint(event) {
        const rect = canvas.getBoundingClientRect();
        return { x: (event.clientX - rect.left) / rect.width * OUTPUT, y: (event.clientY - rect.top) / rect.height * OUTPUT };
    }
    canvas.addEventListener('pointerdown', event => {
        if (!frame || busy || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
        const point = localPoint(event);
        canvas.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, x: point.x - frame.x, y: point.y - frame.y };
    });
    canvas.addEventListener('pointermove', event => {
        if (!drag || !frame || busy || drag.id !== event.pointerId) return;
        const p = localPoint(event);
        moveFrame(frame, p.x - drag.x, p.y - drag.y); edit();
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, event => {
        if (drag?.id === event.pointerId) drag = null;
    });
    canvas.addEventListener('wheel', event => {
        if (!frame || busy) return;
        event.preventDefault();
        const p = localPoint(event);
        zoomFrame(frame, frame.zoom * Math.exp(-clamp(event.deltaY, -120, 120) * 0.004), p.x, p.y); edit();
    }, { passive: false });
    canvas.addEventListener('keydown', event => {
        if (!frame || busy) return;
        const step = event.shiftKey ? 16 : 4;
        const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
        if (!delta) return;
        event.preventDefault(); moveFrame(frame, frame.x + delta[0], frame.y + delta[1]); edit();
    });
    $('.stss-test').addEventListener('click', () => {
        renderNow();
        // Independent preview; never create/close SillyTavern's real loader.
        const dialog = document.createElement('dialog');
        dialog.className = 'stss-full-dialog';
        Object.assign(dialog.style, { position: 'fixed', inset: '0', width: '100vw', height: '100dvh', maxWidth: 'none', maxHeight: 'none', padding: '0', margin: '0', border: '0', background: '#242425', color: '#eee' });
        const body = document.createElement('div');
        Object.assign(body.style, { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: '4rem' });
        let image;
        if (gif) {
            image = document.createElement('div');
            image.className = 'stss-full-gif stss-motion-frame';
            image.setAttribute('aria-label', '当前开屏 GIF');
            const motion = document.createElement('img');
            motion.alt = '';
            image.append(motion);
            Object.assign(image.style, { position: 'relative', overflow: 'hidden', width: 'min(' + Number(size.value) + 'px, 50vw)', aspectRatio: '1', filter: 'drop-shadow(0 4px 8px rgba(0,0,0,.3))' });
            updateGifLayer(image, gif, frame);
        } else {
            image = document.createElement('img');
            image.src = source ? canvas.toDataURL('image/png') : DEFAULT_LOGO;
            image.alt = '当前开屏 Logo';
            Object.assign(image.style, { width: 'min(' + (source ? Number(size.value) : 150) + 'px, 50%)', height: 'auto', filter: 'drop-shadow(0 4px 8px rgba(0,0,0,.3))' });
        }
        const gear = document.createElement('i');
        gear.className = 'fa-solid fa-gear fa-spin fa-3x';
        const heading = document.createElement('h2'); heading.textContent = 'Initializing…';
        heading.style.cssText = 'margin:0;font-size:1.25rem;font-weight:500;opacity:.9;';
        const close = document.createElement('button');
        close.type = 'button'; close.className = 'menu_button'; close.textContent = '退出预览';
        close.style.cssText = 'position:absolute;top:16px;right:16px;width:auto;';
        close.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => dialog.remove(), { once: true });
        body.append(image, gear, heading); dialog.append(body, close); document.body.append(dialog);
        dialog.showModal();
    });
    $('.stss-save').addEventListener('click', async () => {
        if (busy || !source || !backendReady || !edited || (gif && !supportsGif())) return;
        busy = true; refreshControls(); status('正在保存…');
        try {
            renderNow();
            await api('/save', 'POST', { image: gif || canvas.toDataURL('image/png'), size: Number(size.value), ...(gif ? { frame: { mode: frame.mode, zoom: frame.zoom, x: frame.x, y: frame.y } } : {}) });
            currentEnabled = true; edited = false;
            status('已保存。刷新酒馆即可看到新图标。');
        } catch (error) { status(error.message, true); }
        finally { busy = false; refreshControls(); }
    });
    $('.stss-reset').addEventListener('click', async () => {
        if (busy || !backendReady) return;
        if (!window.confirm('恢复酒馆默认图标？当前裁剪稿也会清除。')) return;
        busy = true; refreshControls();
        try {
            await api('/reset', 'POST', {});
            source = null; gif = null; frame = null; currentEnabled = false; edited = false; size.value = '150';
            status('已恢复默认。刷新页面后生效。'); render();
        } catch (error) { status(error.message, true); }
        finally { busy = false; refreshControls(); }
    });
    render();
}

// ST inserts the extension settings container in its initial HTML.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
else install();
