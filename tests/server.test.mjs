import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { validatedPng, validatedGif, normalizeGifFrame, makeGifBlock, parseManaged, splitCss, makeBlock, registerRoutes } from '../server.mjs';
import { dataUrl } from './png-helper.mjs';
import { makeFrame, moveFrame, zoomFrame, frameRect } from '../crop.js';
import { inspectGif, isGif, MAX_GIF_BYTES } from '../gif.js';
import { gifData, gifBytes } from './gif-helper.mjs';

const image = dataUrl();
function createRouter() {
    const routes = new Map();
    return {
        get(route, ...handlers) { routes.set('GET ' + route, handlers); },
        post(route, ...handlers) { routes.set('POST ' + route, handlers); },
        async request(method, route, body, admin = true, headers = {}) {
            const req = { user: { profile: { admin } }, body, headers };
            const result = { status: 200, body: null, headers: {} };
            const res = {
                status(code) { result.status = code; return res; },
                setHeader(key, value) { result.headers[key] = value; },
                json(value) { result.body = value; return res; },
            };
            const handlers = routes.get(method + ' ' + route);
            let i = 0;
            const next = () => handlers[i++]?.(req, res, next);
            await next();
            return result;
        },
    };
}
async function fixture(t) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'splash-studio-'));
    const dataRoot = path.join(root, 'data'), publicRoot = path.join(root, 'public');
    const userCss = path.join(dataRoot, '_css', 'user.css');
    const fallback = path.join(publicRoot, 'css', 'user.css');
    await mkdir(path.dirname(fallback), { recursive: true });
    await writeFile(fallback, '/* original */\nbody { color: red; }\n');
    t.after(() => rm(root, { recursive: true, force: true }));
    const router = createRouter();
    await registerRoutes(router, { dataRoot, publicRoot });
    return { router, dataRoot, publicRoot, userCss, fallback };
}
test('PNG validation permits correct images and rejects non-image, invalid size, and malformed scanlines', () => {
    assert.equal(validatedPng(image), image);
    assert.throws(() => validatedPng('data:image/svg+xml;base64,aaaa'));
    assert.throws(() => validatedPng(image + '"; body{color:red}'));
    assert.throws(() => validatedPng(dataUrl({ width: 511 })));
    assert.throws(() => validatedPng(dataUrl({ invalid: true })));
});
test('CSS marker removal restores outside bytes and detects malformed or duplicate markers', () => {
    const original = '/* other CSS */\r\nbody {color:red;}\r\n';
    const text = original + '\n' + makeBlock(image, 180) + '\n';
    assert.equal(splitCss(text).outside, original);
    assert.throws(() => splitCss('/* ST SPLASH STUDIO BEGIN */'));
    assert.throws(() => splitCss(text + '\n' + makeBlock(image, 150)));
});
test('save, persistence, second save, restore: untouched original CSS', async t => {
    const { router, dataRoot, publicRoot, userCss, fallback } = await fixture(t);
    const original = await readFile(fallback, 'utf8');
    assert.equal((await router.request('GET', '/state')).body.enabled, false);
    const saved = await router.request('POST', '/save', { image, size: 194 });
    assert.equal(saved.status, 200); assert.equal(saved.body.size, 194);
    assert.equal((await router.request('GET', '/state')).body.image, image);
    const restart = createRouter(); await registerRoutes(restart, { dataRoot, publicRoot });
    assert.equal((await restart.request('GET', '/state')).body.size, 194);
    assert.equal((await restart.request('POST', '/save', { image, size: 222 })).status, 200);
    const css = await readFile(userCss, 'utf8');
    assert.equal(css.match(/ST SPLASH STUDIO BEGIN/g).length, 1);
    assert.equal(splitCss(css).outside, original);
    assert.equal((await restart.request('POST', '/reset', {})).status, 200);
    assert.equal(await readFile(userCss, 'utf8'), original);
});
test('rejects non-admin, cross-site, malformed size and image', async t => {
    const { router, userCss } = await fixture(t);
    assert.equal((await router.request('POST', '/save', { image, size: 128 }, false)).status, 403);
    assert.equal((await router.request('GET', '/state', {}, false)).status, 403);
    assert.equal((await router.request('POST', '/save', { image, size: 128 }, true, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await router.request('POST', '/save', { image, size: 999 })).status, 400);
    assert.equal((await router.request('POST', '/save', { image: 'https://example.com/test.svg', size: 128 })).status, 400);
    await assert.rejects(readFile(userCss), { code: 'ENOENT' });
});
test('concurrent saves produce exactly one complete managed block', async t => {
    const { router, userCss } = await fixture(t);
    const results = await Promise.all([100, 180, 210].map(size => router.request('POST', '/save', { image, size })));
    assert.ok(results.every(x => x.status === 200));
    const css = await readFile(userCss, 'utf8');
    assert.equal(css.match(/ST SPLASH STUDIO BEGIN/g).length, 1);
    assert.equal((await router.request('GET', '/state')).body.size, 210);
});
test('refuses to overwrite malformed block or follow symlink', async t => {
    const { router, userCss, fallback } = await fixture(t);
    await mkdir(path.dirname(userCss), { recursive: true });
    const malformed = '/* ST SPLASH STUDIO BEGIN */';
    await writeFile(userCss, malformed);
    assert.equal((await router.request('POST', '/save', { image, size: 150 })).status, 400);
    assert.equal(await readFile(userCss, 'utf8'), malformed);
    await rm(userCss); await symlink(fallback, userCss);
    assert.equal((await router.request('POST', '/save', { image, size: 150 })).status, 400);
});
test('crop math centers and scales without losing entire image', () => {
    const contain = makeFrame(1024, 256); assert.equal(contain.ratio, .5);
    const cover = makeFrame(1024, 256, 'cover'); assert.equal(cover.ratio, 2);
    zoomFrame(contain, 99); assert.equal(contain.zoom, 6);
    moveFrame(contain, 99999, -99999);
    assert.ok(contain.x < 99999 && contain.y > -99999);
    zoomFrame(contain, .0001); assert.equal(contain.zoom, .15);
});

test('GIF parser keeps two frames byte-for-byte, rejects malformed, oversized, and unsafe payloads', () => {
    assert.equal(isGif(gifBytes()), true);
    assert.deepEqual(inspectGif(gifBytes()), { width: 8, height: 4, frames: 2 });
    assert.equal(validatedGif(gifData).image, gifData);
    assert.throws(() => validatedGif(gifData + '";body{display:none}'));
    assert.throws(() => inspectGif(gifBytes().subarray(0, gifBytes().length - 1)));
    assert.throws(() => inspectGif(new Uint8Array(MAX_GIF_BYTES + 1)));
    const oversized = gifBytes(); oversized.writeUInt16LE(4096, 6);
    assert.throws(() => inspectGif(oversized));
    const offscreen = gifBytes(); const descriptor = offscreen.indexOf(0x2c); offscreen.writeUInt16LE(10, descriptor+1);
    assert.throws(() => inspectGif(offscreen));
});
test('GIF crop CSS applies equivalent position on differently sized screens, preserves metadata', () => {
    const gif = validatedGif(gifData);
    const frame = normalizeGifFrame({ mode: 'contain', zoom: 1, x: 32, y: -16 }, gif);
    assert.deepEqual(frameRect(frame), { width: 512, height: 256, left: 32, top: 112 });
    const block = makeGifBlock(gif, 192, frame);
    assert.match(block, /background-size: 100% 50%/);
    assert.match(block, /background-position: calc\(0.0625 \* var\(--stss-logo-size\)\) calc\(0.21875 \* var\(--stss-logo-size\)\)/);
    const state = parseManaged(block);
    assert.equal(state.format, 'gif'); assert.equal(state.image, gifData); assert.equal(state.size, 192);
    assert.deepEqual(state.frame, frame);
    assert.throws(() => normalizeGifFrame({ mode: 'contain', zoom: 999, x: 0, y: 0 }, gif));
    assert.throws(() => normalizeGifFrame({ mode: 'contain', zoom: 1, x: '0);', y: 0 }, gif));
    assert.throws(() => normalizeGifFrame({ mode: 'contain', zoom: 1, x: 99999, y: 0 }, gif));
});
test('GIF save, reload, crop adjustment, PNG switch and restore preserve user CSS', async t => {
    const { router, dataRoot, publicRoot, userCss, fallback } = await fixture(t);
    const original = await readFile(fallback, 'utf8');
    const frame = { mode: 'cover', zoom: 1.5, x: 25, y: -35 };
    const save = await router.request('POST', '/save', { image: gifData, size: 240, frame });
    assert.equal(save.status, 200); assert.equal(save.body.format, 'gif');
    let css = await readFile(userCss, 'utf8');
    assert.ok(css.includes(gifData)); assert.equal(splitCss(css).outside, original);
    const restart = createRouter(); await registerRoutes(restart, { dataRoot, publicRoot });
    const loaded = (await restart.request('GET', '/state')).body;
    assert.equal(loaded.version, '0.2.0'); assert.equal(loaded.image, gifData);
    assert.equal(loaded.frame.mode, 'cover'); assert.equal(loaded.frame.zoom, 1.5); assert.equal(loaded.frame.x, 25);
    assert.equal((await restart.request('POST', '/save', { image: gifData, size: 140, frame: { ...frame, x: -12 } })).status, 200);
    assert.equal((await restart.request('GET', '/state')).body.frame.x, -12);
    assert.equal((await restart.request('POST', '/save', { image, size: 150 })).status, 200);
    css = await readFile(userCss, 'utf8');
    assert.ok(!css.includes(gifData)); assert.equal(splitCss(css).outside, original);
    assert.equal((await restart.request('GET', '/state')).body.image, image);
    assert.equal((await restart.request('POST', '/save', { image: gifData, size: 150, frame })).status, 200);
    assert.equal((await restart.request('POST', '/reset', {})).status, 200);
    assert.equal(await readFile(userCss, 'utf8'), original);
});
test('GIF save rejects non-admin, invalid crop and malformed bytes without touching CSS', async t => {
    const { router, userCss } = await fixture(t);
    const frame = { mode: 'contain', zoom: 1, x: 0, y: 0 };
    assert.equal((await router.request('POST', '/save', { image: gifData, size: 150, frame }, false)).status, 403);
    assert.equal((await router.request('POST', '/save', { image: gifData, size: 150 })).status, 400);
    assert.equal((await router.request('POST', '/save', { image: gifData, size: 150, frame: { ...frame, x: 'injection' } })).status, 400);
    assert.equal((await router.request('POST', '/save', { image: gifData.replace(/7$/, '0'), size: 150, frame })).status, 400);
    await assert.rejects(readFile(userCss), { code: 'ENOENT' });
});
