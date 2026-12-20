import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { validatedPng, splitCss, makeBlock, registerRoutes } from '../server.mjs';
import { dataUrl } from './png-helper.mjs';
import { makeFrame, moveFrame, zoomFrame } from '../crop.js';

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
