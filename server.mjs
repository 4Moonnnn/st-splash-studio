import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { inspectGif, MAX_GIF_BYTES } from './gif.js';
import { OUTPUT, makeFrame, bounds, moveFrame, frameRect } from './crop.js';

export const info = {
    id: 'st-splash-studio',
    name: 'Splash Studio',
    description: 'Set a persistent, cropped startup logo through a scoped user.css rule.',
};

const START = '/* ST SPLASH STUDIO BEGIN */';
const END = '/* ST SPLASH STUDIO END */';
const SELECTOR = '#loader.splash-screen .splash-logo';
const MAX_PNG = 1_200_000;
const MAX_CSS = 8_000_000;
// Transparent 1×1 PNG; replaces the original visible image while the GIF is
// painted as a cropped CSS background. The source GIF bytes are never rewritten.
const BLANK_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
const GIF_PREFIX = 'data:image/gif;base64,';
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
    let value = i;
    for (let j = 0; j < 8; j++) {
        value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    }
    return value >>> 0;
});
function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    return (crc ^ 0xffffffff) >>> 0;
}

// Validate the narrowly scoped format that HTML canvas produces. No filename,
// arbitrary CSS, remote URL, or executable markup is accepted by this plugin.
export function validatedPng(dataUrl) {
    if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_PNG / 3) * 4 + 22
        || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) {
        throw new Error('请上传有效的 512×512 PNG 图片。');
    }
    const encoded = dataUrl.substring('data:image/png;base64,'.length);
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded || bytes.length > MAX_PNG || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('PNG 数据无效或超出大小限制。');
    }
    let i = 8, header, end, channels = 0, hasIdat = false, finishedIdat = false;
    const idat = [], parts = [PNG_SIGNATURE];
    while (i + 12 <= bytes.length) {
        const length = bytes.readUInt32BE(i);
        const next = i + length + 12;
        if (next > bytes.length) throw new Error('PNG 数据不完整。');
        const type = bytes.toString('ascii', i + 4, i + 8);
        const body = bytes.subarray(i + 8, i + 8 + length);
        const chunk = bytes.subarray(i, next);
        if (!/^[A-Za-z]{4}$/.test(type) || crc32(bytes.subarray(i + 4, i + 8 + length)) !== bytes.readUInt32BE(next - 4)) {
            throw new Error('PNG 数据损坏。');
        }
        if (i === 8 && type !== 'IHDR') throw new Error('PNG 缺少文件头。');
        if (type === 'IHDR') {
            if (header || length !== 13 || body.readUInt32BE(0) !== 512 || body.readUInt32BE(4) !== 512
                || body[8] !== 8 || ![2, 6].includes(body[9]) || body[10] || body[11] || body[12]) {
                throw new Error('仅支持 512×512、8 位 RGB/RGBA 的非交错 PNG。');
            }
            header = chunk; channels = body[9] === 6 ? 4 : 3; parts.push(chunk);
        } else if (type === 'IDAT') {
            if (!header || finishedIdat) throw new Error('PNG 数据块次序无效。');
            hasIdat = true; idat.push(body); parts.push(chunk);
        } else if (type === 'IEND') {
            if (!hasIdat || length !== 0 || next !== bytes.length) throw new Error('PNG 结尾无效。');
            end = true; parts.push(chunk); break;
        } else {
            if (hasIdat) finishedIdat = true;
            // Do not preserve ancillary chunks (metadata, color profiles, etc).
            // RGB/RGBA images do not require PLTE.
            if (/^[A-Z]/.test(type) && type !== 'PLTE') throw new Error('不支持的 PNG 数据块。');
            if (type === 'tRNS') throw new Error('请将透明图片转换为 RGBA。');
        }
        i = next;
    }
    if (!header || !end) throw new Error('PNG 不完整。');
    const row = 1 + 512 * channels;
    let scanlines;
    try {
        scanlines = inflateSync(Buffer.concat(idat), { maxOutputLength: row * 512 });
    } catch {
        throw new Error('PNG 压缩数据损坏。');
    }
    if (scanlines.length !== row * 512) throw new Error('PNG 像素数据长度无效。');
    for (let y = 0; y < 512; y++) if (scanlines[y * row] > 4) throw new Error('PNG 像素滤波器无效。');
    return 'data:image/png;base64,' + Buffer.concat(parts).toString('base64');
}

export function validatedGif(dataUrl) {
    if (typeof dataUrl !== 'string' || dataUrl.length > GIF_PREFIX.length + Math.ceil(MAX_GIF_BYTES / 3) * 4
        || !/^data:image\/gif;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) {
        throw new Error('请上传有效的 GIF 动图（最大 3 MiB）。');
    }
    const encoded = dataUrl.slice(GIF_PREFIX.length);
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw new Error('GIF Base64 数据无效。');
    return { image: dataUrl, ...inspectGif(bytes) };
}

export function normalizeGifFrame(input, gif) {
    if (!input || !['contain', 'cover'].includes(input.mode)
        || ![input.zoom, input.x, input.y].every(Number.isFinite)
        || input.zoom < 0.15 || input.zoom > 6) throw new Error('GIF 裁剪参数无效。');
    const frame = makeFrame(gif.width, gif.height, input.mode);
    frame.zoom = input.zoom;
    const { maxX, maxY } = bounds(frame);
    if (Math.abs(input.x) > maxX + 1e-6 || Math.abs(input.y) > maxY + 1e-6)
        throw new Error('GIF 裁剪位置超出范围。');
    return moveFrame(frame, input.x, input.y);
}

export function makeGifBlock(gif, size, frame) {
    const rect = frameRect(frame);
    const n = value => Number(value.toFixed(8));
    const position = value => 'calc(' + n(value / OUTPUT) + ' * var(--stss-logo-size))';
    // Unlike background-position percentages, these lengths are relative to the
    // actual logo size even when the GIF and viewport are exactly the same size.
    const metadata = JSON.stringify({ size, frame: { mode: frame.mode, zoom: frame.zoom, x: frame.x, y: frame.y } });
    return START + '\n/* stss-gif: ' + metadata + ' */\n' + SELECTOR + ' {\n'
        + '    --stss-logo-size: min(' + size + 'px, 50vw);\n'
        + '    content: url("' + BLANK_PIXEL + '") !important;\n'
        + '    width: var(--stss-logo-size) !important;\n'
        + '    height: var(--stss-logo-size) !important;\n'
        + '    background-color: transparent !important;\n'
        + '    background-image: url("' + gif.image + '") !important;\n'
        + '    background-repeat: no-repeat !important;\n'
        + '    background-size: ' + n(rect.width / OUTPUT * 100) + '% ' + n(rect.height / OUTPUT * 100) + '% !important;\n'
        + '    background-position: ' + position(rect.left) + ' ' + position(rect.top) + ' !important;\n'
        + '}\n' + END;
}

export function splitCss(css) {
    const start = css.indexOf(START), end = css.indexOf(END);
    if (start === -1 && end === -1) return { outside: css, managed: null };
    if (start < 0 || end < start || css.indexOf(START, start + START.length) !== -1
        || css.indexOf(END, end + END.length) !== -1) {
        throw new Error('user.css 中开屏工坊的标记块不完整，请先修复；未修改原文件。');
    }
    const blockEnd = end + END.length;
    const tailEnd = css[blockEnd] === '\n' ? blockEnd + 1 : blockEnd;
    // Only remove the newline we add before the marker. Original CSS is otherwise untouched.
    const headEnd = start > 0 && css[start - 1] === '\n' ? start - 1 : start;
    return {
        outside: css.slice(0, headEnd) + css.slice(tailEnd),
        managed: css.slice(start, blockEnd),
    };
}
export function parseManaged(block) {
    if (!block) return { enabled: false, image: null, size: 150 };
    const animated = block.match(/\/\* stss-gif: (\{[^\n]*\}) \*\//)?.[1];
    if (animated) {
        let metadata;
        try { metadata = JSON.parse(animated); }
        catch { throw new Error('无法读取 GIF 裁剪设置。'); }
        const image = block.match(/background-image:\s*url\("(data:image\/gif;base64,[A-Za-z0-9+/=]+)"\)/)?.[1];
        if (!Number.isInteger(metadata.size) || metadata.size < 64 || metadata.size > 320)
            throw new Error('无法读取 GIF 显示尺寸。');
        const gif = validatedGif(image);
        return { enabled: true, image: gif.image, size: metadata.size, frame: normalizeGifFrame(metadata.frame, gif), format: 'gif' };
    }
    const image = block.match(/content:\s*url\("(data:image\/png;base64,[A-Za-z0-9+/=]+)"\)/)?.[1];
    const size = Number(block.match(/width:\s*min\((\d+)px,\s*50%\)/)?.[1]);
    if (!image || !Number.isInteger(size) || size < 64 || size > 320) {
        throw new Error('无法读取现有开屏设置；未修改原文件。');
    }
    return { enabled: true, image, size };
}
export function makeBlock(image, size) {
    return START + '\n' + SELECTOR + ' {\n'
        + '    content: url("' + image + '") !important;\n'
        + '    width: min(' + size + 'px, 50%) !important;\n'
        + '    height: auto !important;\n'
        + '}\n' + END;
}
async function readCss(filename) {
    try {
        const stat = await fs.lstat(filename);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('user.css 不是普通文件；为保护数据已停止。');
        if (stat.size > MAX_CSS) throw new Error('user.css 超出安全读取大小限制。');
        return { exists: true, text: await fs.readFile(filename, 'utf8'), mode: stat.mode & 0o777 };
    } catch (error) {
        if (error.code === 'ENOENT') return { exists: false, text: '', mode: 0o644 };
        throw error;
    }
}
async function atomicWrite(filename, text, mode) {
    await fs.mkdir(path.dirname(filename), { recursive: true });
    const temp = path.join(path.dirname(filename), '.splash-studio-' + randomUUID() + '.tmp');
    try {
        await fs.writeFile(temp, text, { encoding: 'utf8', mode, flag: 'wx' });
        await fs.rename(temp, filename);
    } finally {
        await fs.unlink(temp).catch(() => {});
    }
}

export async function registerRoutes(router, { dataRoot, publicRoot }) {
    const filename = path.resolve(dataRoot, '_css', 'user.css');
    const fallback = path.resolve(publicRoot, 'css', 'user.css');
    // Sequential writes prevent this plugin's requests from racing with each other.
    let queue = Promise.resolve();
    function serialized(fn) {
        const next = queue.then(fn, fn);
        queue = next.catch(() => {});
        return next;
    }
    async function current() {
        const active = await readCss(filename);
        return active.exists ? active : await readCss(fallback);
    }
    const admin = (request, response, next) => {
        if (request.user?.profile?.admin !== true) return response.status(403).json({ error: '仅酒馆管理员可以修改全站开屏。' });
        if (request.headers?.['sec-fetch-site'] === 'cross-site') return response.status(403).json({ error: '拒绝跨站请求。' });
        response.setHeader('Cache-Control', 'no-store');
        return next();
    };
    function handled(fn) {
        return async (request, response) => {
            try { await fn(request, response); }
            catch (error) {
                if (error.code) {
                    console.error('[Splash Studio]', error.code);
                    response.status(500).json({ error: '无法读写酒馆 user.css，请查看服务器日志及目录权限。' });
                } else {
                    response.status(400).json({ error: error.message || '操作失败。' });
                }
            }
        };
    }
    router.get('/state', admin, handled(async (_, res) => {
        const state = await serialized(async () => {
            const { managed } = splitCss((await current()).text);
            return parseManaged(managed);
        });
        res.json({ version: '0.2.0', ...state });
    }));
    router.post('/save', admin, handled(async (req, res) => {
        const size = req.body?.size;
        if (!Number.isInteger(size) || size < 64 || size > 320) throw new Error('显示尺寸须为 64–320 px 的整数。');
        const isAnimated = typeof req.body?.image === 'string' && req.body.image.startsWith(GIF_PREFIX);
        const gif = isAnimated ? validatedGif(req.body.image) : null;
        const frame = gif ? normalizeGifFrame(req.body.frame, gif) : null;
        const image = gif ? gif.image : validatedPng(req.body?.image);
        const block = gif ? makeGifBlock(gif, size, frame) : makeBlock(image, size);
        await serialized(async () => {
            const entry = await current();
            const { outside } = splitCss(entry.text);
            const text = outside + '\n' + block + '\n';
            if (Buffer.byteLength(text) > MAX_CSS) throw new Error('保存后 user.css 将超出安全大小限制。');
            await atomicWrite(filename, text, entry.mode);
        });
        res.json({ enabled: true, size, image, ...(gif ? { format: 'gif', frame } : {}) });
    }));
    router.post('/reset', admin, handled(async (_, res) => {
        await serialized(async () => {
            const entry = await current();
            const { outside, managed } = splitCss(entry.text);
            if (managed) await atomicWrite(filename, outside, entry.mode);
        });
        res.json({ enabled: false, image: null, size: 150 });
    }));
}

export async function init(router) {
    if (!globalThis.DATA_ROOT) throw new Error('Splash Studio requires SillyTavern DATA_ROOT.');
    await registerRoutes(router, { dataRoot: globalThis.DATA_ROOT, publicRoot: path.resolve(process.cwd(), 'public') });
    console.log('[Splash Studio] Server component ready.');
}
