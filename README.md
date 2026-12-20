# 开屏工坊 · ST Splash Studio

在 SillyTavern 的「扩展」菜单里编辑启动屏 Logo，不必为每次换图片手动修改容器文件。

> **v0.2.0 · 预览版**：最低 SillyTavern **1.18.0**。已对照 1.18.0 / 1.19.0 / 1.19.1 release 源码中的启动屏及持久化 user.css 机制；尚未完成真实酒馆实机验证。1.17.0 已有启动 Logo，但没有将 `data/_css/user.css` 提前载入的中间件，本项目暂不支持。安装需要前端扩展和服务端插件两部分。

## 功能

- 本地选择 PNG / JPEG / WebP / GIF 等浏览器可解码的图片
- 512 × 512 透明裁剪画布：拖拽定位、滚轮与滑块缩放、完整适应、填满、居中
- 自定义开屏显示宽度（64–320 px，移动端最大为屏幕宽度的 50%）
- 实时小预览、独立全屏预览
- GIF 保留原始动画帧、帧间隔、透明背景与循环设置，支持同样的裁剪和缩放，可再次编辑原始动图
- 保存、刷新生效、一键恢复默认
- 不覆盖酒馆原始 Logo，不依赖外部 CDN、不增加启动脚本或持续动画
- 仅管理员可保存；同一实例的所有用户使用同一开屏图标

静态图片保存为裁剪后的 PNG，不是原始大图；重新找回被裁掉的内容时，请重新导入原图。静态原图上限 16 MB，分辨率上限 3200 万像素。GIF 则保存原始动画与裁剪参数，不会丢失被裁掉的区域，其他动画格式仍按静态图片处理。为避免影响启动性能，GIF 上限 **3 MiB、最长边 2048 像素、总像素 200 万、300 帧、逻辑画布总解码像素 1.2 亿**；超出限制请先压缩。GIF 依然可能比静态图慢，建议使用体积小的短循环动图。

## 为什么包含服务端插件？

启动 Logo 在酒馆的普通 UI 扩展执行前就已经创建。仅在扩展运行后替换 DOM 无法改掉真正的首次加载屏。

服务端插件使用受限接口，把一段仅针对 `#loader.splash-screen .splash-logo` 的 CSS 保存在酒馆数据目录的 `_css/user.css`。酒馆在页面头部加载此样式，随后创建启动 Logo 时，浏览器即可应用该规则。静态图片以受限 PNG data URL 保存；GIF 使用原始 GIF data URL 作为裁剪过的 CSS 背景，保留动画，不需额外图片服务。

插件不会覆盖 `public/img/logo.png`，也不会写入角色、聊天、配置或 API 密钥。CSS 文件的其他内容会保留。此方案只改启动屏 Logo，不改变登录页、网站 favicon 和欢迎页。

## 安装

### 1. 安装服务端组件（一次性）

**Docker / VPS**

在你的 SillyTavern Docker Compose 文件所在目录操作。先检查该服务是否已经把宿主机插件目录映射至 `/home/node/app/plugins`，并确保数据目录已有持久化挂载。若尚未映射，在现有的 `volumes` 中加入对应行（保留现有映射，不要覆盖其他设置）：

```yaml
volumes:
  - "./config:/home/node/app/config"
  - "./data:/home/node/app/data"
  - "./plugins:/home/node/app/plugins"
```

下列命令假设插件的宿主机目录确实为当前 Compose 目录中的 `./plugins`，若你用不同的路径，请换成实际目录：

```bash
mkdir -p plugins
git clone https://github.com/4Moonnnn/st-splash-studio.git plugins/st-splash-studio
```

备份现有 `config.yaml` 后，将其中已有的 `enableServerPlugins` 设为：

```yaml
enableServerPlugins: true
```

建议同时将 `enableServerPluginsAutoUpdate: false`，避免服务端插件在未经检查时自动更新（这是全局设置，会影响其他服务端插件，请按需要选择）。

若新增了挂载，需要 `docker compose up -d` 让 Compose 应用新配置。若挂载早已存在，只需 `docker compose restart sillytavern`；服务名不是 sillytavern 时请替换成你的实际服务名。用 `docker compose logs --tail=100 sillytavern` 查看是否出现：

```text
[Splash Studio] Server component ready.
```

非 root 容器需要对数据目录具有写权限。不要为了安装插件而关闭认证、CSRF 或防火墙。

**本地部署**

进入酒馆根目录，执行：

```bash
git clone https://github.com/4Moonnnn/st-splash-studio.git plugins/st-splash-studio
```

备份配置，将 `enableServerPlugins: true` 设置到实际使用的 `config.yaml`，重启 SillyTavern。无需运行 npm install。

> 服务端插件是可执行代码，不在浏览器沙箱内运行；安装之前请阅读 `server.mjs`，只启用你信任的插件，并确保服务端有健全的账号认证。

### 2. 在酒馆安装前端组件

打开 **扩展 → 安装扩展**，输入同一个仓库地址：

```
https://github.com/4Moonnnn/st-splash-studio.git
```

刷新页面，在扩展设置中找到 **开屏工坊 · Splash Studio**。单用户默认管理员即可使用；多人部署必须由管理员进行保存。

## 从 0.1.x 更新到 0.2.0

请同时更新前端扩展和服务端插件。只更新前端仍可预览 GIF，但旧服务端无法保存动图。

- 前端：在酒馆扩展管理器中更新开屏工坊。
- 服务端：进入原本克隆的 `plugins/st-splash-studio` 目录并执行 `git pull --ff-only`，再重启酒馆。
- 不需要重新安装任何依赖；原有 PNG 设置会继续生效。

## 使用

1. 展开开屏工坊并确认服务端连接成功。
2. 选择图片；拖动、滚轮或缩放滑块修改构图。使用「完整适应」保留整张图、「填满画布」去掉留边。
3. 调整显示宽度，使用全屏预览检查大小。
4. 保存开屏，刷新酒馆。GIF 会以原有速度和循环设置播放。若浏览器或反代缓存仍显示旧样式，强制刷新并检查 `/css/user.css` 是否包含最新设置。
5. 想还原就点击「恢复默认」，然后刷新。

## 卸载 / 故障恢复

建议先在编辑器点击「恢复默认」，再通过酒馆扩展管理器卸载前端，停止并移除宿主机 `plugins/st-splash-studio`，最后重启。

如果前端无法进入，先备份数据目录中的 `_css/user.css`，再手动删除以下两行标记之间的整个块（包含标记）。**不要删除整份 CSS 文件**，里面可能还有其他美化：

```css
/* ST SPLASH STUDIO BEGIN */
/* ... */
/* ST SPLASH STUDIO END */
```

仅安装前端时，允许预览和裁剪，但不能持久化保存。若连接失败，检查服务端插件是否启用、Docker 挂载、版本、权限及服务器日志。若其他自定义 CSS 已有针对启动 Logo 的强制规则，可能需要排除冲突。

## 开发与验证

- `manifest.json` / `index.js` / `style.css` / `crop.js`：前端扩展（原生 JS、Canvas 与 GIF 动态预览）
- `server.mjs`：服务端插件（Node.js 内置模块）
- `gif.js`：浏览器与服务器共用的 GIF 结构、尺寸与帧数检查
- `tests/`：PNG 校验、裁剪数学、权限、读写、恢复和浏览器冒烟测试

```bash
npm test
```

浏览器测试需要可用的 Chromium 和 Playwright（只用于开发测试，不是扩展运行依赖）：

```bash
npm install --no-save playwright
npx playwright install chromium
CHROMIUM_PATH=/path/to/chrome node tests/browser-smoke.mjs
```

v0.2.0 已通过 11 项 Node.js 自动测试（含 GIF 帧流保留、几何裁剪、持久化、PNG 互换、还原和拒绝非法输入）。浏览器冒烟测试包含实际 GIF 播放验证；当前开发环境缺少可执行的 Chromium，未能完成浏览器验证；还需在真实 SillyTavern 1.18.0 / 1.19.1 及 Docker 环境确认首次启动画面及不同浏览器兼容性。因此该版本标为预览版。

## 参考

- [SillyTavern UI Extensions](https://docs.sillytavern.app/for-contributors/writing-extensions/)
- [SillyTavern Server Plugins](https://docs.sillytavern.app/for-contributors/server-plugins/)
- [SillyTavern Docker Installation](https://docs.sillytavern.app/installation/docker/)
- [release：启动屏源代码](https://github.com/SillyTavern/SillyTavern/blob/release/public/script.js)
- [release：user.css 中间件](https://github.com/SillyTavern/SillyTavern/blob/release/src/middleware/userCss.js)

MIT License。
