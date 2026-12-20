// Run separately with Playwright installed and Chromium available.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { registerRoutes } from '../server.mjs';
import { png } from './png-helper.mjs';
import { gifBytes, gifData } from './gif-helper.mjs';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const tmp = await mkdtemp(path.join(os.tmpdir(), 'stss-browser-'));
const dataRoot = path.join(tmp, 'data'), publicRoot = path.join(tmp, 'public');
const cssFile = path.join(dataRoot, '_css/user.css');
await mkdir(path.join(publicRoot, 'css'), { recursive: true });
const original = 'body { background: #242425; color: #f6f6f6; font: 16px system-ui; }\n';
await writeFile(path.join(publicRoot, 'css/user.css'), original);
const routes = new Map();
const router = { get(p,...h){routes.set('GET '+p,h);}, post(p,...h){routes.set('POST '+p,h);} };
await registerRoutes(router,{dataRoot,publicRoot});
const html = `<!doctype html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><link rel=stylesheet href="/css/user.css"><link rel=stylesheet href="/style.css"><style>
body{margin:20px} #extensions_settings{width:min(650px,100%)} .inline-drawer-toggle{cursor:pointer;padding:12px;border-bottom:1px solid #777} .menu_button{padding:7px;background:#333;border:1px solid #777;color:white;border-radius:5px} #loader.splash-screen{display:flex;align-items:center;flex-direction:column;width:100%;gap:4rem}.splash-logo{width:min(150px,50%);height:auto}
</style></head><body><div id=extensions_settings></div><div id="loader" class="splash-screen"><img class="splash-logo" src="/img/logo.png" alt="Startup"></div><script>window.SillyTavern={getContext:()=>({getRequestHeaders:()=>({'Content-Type':'application/json','x-csrf-token':'test'})})};document.addEventListener('click',e=>{const toggle=e.target.closest('.inline-drawer-toggle'); if(toggle){const content=toggle.nextElementSibling;content.style.display=content.style.display==='none'?'grid':'none'}});</script><script type=module src="/index.js"></script></body></html>`;
const server = http.createServer(async (req,res) => {
    try {
        if (req.url.startsWith('/api/plugins/st-splash-studio/')) {
            const chunks = [];
            for await (const c of req) chunks.push(c);
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
            const route = req.url.slice('/api/plugins/st-splash-studio'.length);
            const hs = routes.get(req.method+' '+route);
            const request = { body, headers:req.headers, user:{profile:{admin:true}} };
            const response = { status(code){res.statusCode=code;return response;}, setHeader(k,v){res.setHeader(k,v);},json(v){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(v));} };
            let index=0; const next=()=>hs[index++]?.(request,response,next);
            await next();return;
        }
        if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end(html);return;}
        if(req.url==='/img/logo.png'){res.setHeader('Content-Type','image/png');res.end(png({color:[34,115,220,255]}));return;}
        if(req.url==='/css/user.css'){res.setHeader('Content-Type','text/css');res.setHeader('Cache-Control','no-store');res.end(await readFile(cssFile).catch(()=>Buffer.from(original)));return;}
        if(['/index.js','/crop.js','/gif.js','/style.css'].includes(req.url)){res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':'text/css');res.end(await readFile(path.join(root,req.url.slice(1))));return;}
        res.statusCode=404;res.end();
    }catch(error){res.statusCode=500;res.end(String(error));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));

let browser;
try {
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:920,height:1200}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const url='http://127.0.0.1:'+server.address().port;
    await page.goto(url);
    await page.getByText('开屏工坊 · Splash Studio',{exact:true}).click();
    await page.getByText('当前使用酒馆默认图标',{exact:true}).waitFor();
    await page.locator('.stss-file').setInputFiles({name:'test.png',mimeType:'image/png',buffer:png({width:720,height:400,color:[230,50,120,255]})});
    await page.getByText('有未保存的修改',{exact:true}).waitFor();
    await page.getByRole('button',{name:'填满画布'}).click();
    await page.locator('#stss-zoom').fill('145');
    const crop=page.locator('.stss-canvas'), rect=await crop.boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2); await page.mouse.down(); await page.mouse.move(rect.x+rect.width/2+30,rect.y+rect.height/2-12,{steps:5}); await page.mouse.up();
    await page.locator('#stss-size').fill('220');
    await page.getByRole('button',{name:'全屏预览'}).click();
    await page.locator('dialog[open]').waitFor();
    const width=await page.locator('dialog img').evaluate(img=>getComputedStyle(img).width);
    assert.equal(width,'220px');
    await page.getByRole('button',{name:'退出预览'}).click();
    await page.getByRole('button',{name:'保存开屏'}).click();
    await page.getByText('已保存。刷新酒馆即可看到新图标。',{exact:true}).waitFor();
    await page.reload();
    // This is an initial HTML startup logo; the editor hasn't been opened.
    const replacement=await page.locator('#loader .splash-logo').evaluate(img=>({content:getComputedStyle(img).content,width:getComputedStyle(img).width}));
    assert.match(replacement.content,/data:image\/png;base64/); assert.equal(replacement.width,'220px');
    await page.getByText('开屏工坊 · Splash Studio',{exact:true}).click();
    await page.getByText('已启用自定义开屏',{exact:true}).waitFor();
    assert.equal(await page.locator('#stss-size').inputValue(),'220');
    if (process.env.STSS_SCREENSHOT) await page.screenshot({path:process.env.STSS_SCREENSHOT,fullPage:true});
    page.on('dialog',d=>d.accept());
    await page.getByRole('button',{name:'恢复默认'}).click();
    await page.getByText('已恢复默认。刷新页面后生效。',{exact:true}).waitFor();
    await page.reload();
    assert.equal(await page.locator('#loader .splash-logo').evaluate(img=>getComputedStyle(img).content),'normal');
    assert.equal(await readFile(cssFile,'utf8'),original);
    // Check actual animation after save/reload, not just the CSS URL type.
    await page.getByText('开屏工坊 · Splash Studio',{exact:true}).click();
    await page.getByText('当前使用酒馆默认图标',{exact:true}).waitFor();
    await page.locator('.stss-file').setInputFiles({name:'animation.gif',mimeType:'image/gif',buffer:gifBytes()});
    await page.getByText('有未保存的修改',{exact:true}).waitFor();
    await page.locator('.stss-gif-layer img').waitFor();
    assert.equal(await page.locator('.stss-gif-layer img').getAttribute('src'),gifData);
    await page.getByRole('button',{name:'填满画布'}).click();
    await page.locator('#stss-zoom').fill('150');
    await page.locator('#stss-size').fill('180');
    await page.getByRole('button',{name:'全屏预览'}).click();
    await page.locator('dialog .stss-full-gif img').waitFor();
    assert.equal(await page.locator('dialog .stss-full-gif img').getAttribute('src'),gifData);
    await page.getByRole('button',{name:'退出预览'}).click();
    await page.getByRole('button',{name:'保存开屏'}).click();
    await page.getByText('已保存。刷新酒馆即可看到新图标。',{exact:true}).waitFor();
    await page.reload();
    const startup = page.locator('#loader .splash-logo');
    const gifStyle=await startup.evaluate(img=>({background:getComputedStyle(img).backgroundImage,width:getComputedStyle(img).width,height:getComputedStyle(img).height}));
    assert.ok(gifStyle.background.includes(gifData));
    assert.equal(gifStyle.width,'180px'); assert.equal(gifStyle.height,'180px');
    await page.waitForTimeout(300);
    const distinctFrames = new Set();
    for (let i=0;i<8;i++) {
        distinctFrames.add((await startup.screenshot()).toString('base64'));
        await page.waitForTimeout(70);
    }
    assert.ok(distinctFrames.size > 1, 'Startup GIF should visually change frames');
    await page.getByText('开屏工坊 · Splash Studio',{exact:true}).click();
    await page.getByText('已启用自定义开屏',{exact:true}).waitFor();
    assert.equal(await page.locator('#stss-zoom').inputValue(),'150');
    assert.equal(await page.locator('#stss-size').inputValue(),'180');
    await page.getByRole('button',{name:'恢复默认'}).click();
    await page.getByText('已恢复默认。刷新页面后生效。',{exact:true}).waitFor();
    assert.equal(await readFile(cssFile,'utf8'),original);
    assert.deepEqual(errors,[]);
    console.log('PASS: animated GIF retains frames, crop, preview, reload, and restore.');
    console.log('PASS: upload, cover, zoom, drag, full-screen preview, save, initial startup CSS after reload, persistent state, restore.');
    // Narrow-screen layout does not overflow.
    const mobile=await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
    await mobile.goto(url);await mobile.getByText('开屏工坊 · Splash Studio',{exact:true}).click();
    assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    console.log('PASS: mobile layout.');
}finally{
    if(browser)await browser.close();
    await new Promise(resolve=>server.close(resolve));
    await rm(tmp,{force:true,recursive:true});
}
