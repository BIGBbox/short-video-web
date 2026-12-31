# video-downloader

线上地址：https://vd.dins.uk （旧域名 `short-video-download.dins.uk` 301 跳转至新域名）

将抖音、B站、快手的公开视频分享链接解析并下载为 MP4。前端是零构建的静态页面，后端是单个 Cloudflare Worker，文件不落盘、不在服务器保存。

- 自动识别整段分享文案中的链接（也支持抖音作品 ID、BV 号、av 号）
- 720P（默认）/ 1080P / 原画 三档可选并记住选择；快手使用分享页画质
- 抖音优先走无水印流（同参数 `playwm` → `play`，失败自动回退带水印流）；快手分享页流与 B 站无平台叠加水印，创作者烧录在画面里的字幕/logo 属于视频内容本身
- 抖音、快手由浏览器直连国内视频 CDN 下载（不经 Cloudflare 中转，国内速度更快）；B 站经 Cloudflare 中转
- 手机与电脑都在页面内显示下载进度，完成后由浏览器保存：iOS Safari 进度走完后立即尝试直接弹出系统保存面板（选「存储视频」存入相册）；若系统因手势过期拦截，会自动弹出保存弹窗，点一次「打开系统保存面板」即可。其他环境（电脑/安卓）自动保存到下载目录。支持暂停/继续、刷新后恢复断点与取消（IndexedDB，未完成分片保留 24 小时）
- 画质默认 720P 标准，手动切换后记住并在刷新时直接回显（`quality.js` 在首次绘制前恢复，不会先显示 720P 再跳）
- 最近 20 条下载记录（仅保存在本浏览器）、清空记录确认
- 移动端适配；同一浏览器多标签时只有一个标签持有下载锁，其他标签排队，原标签关闭后自动接管
- 每个 IP 每分钟 12 次请求限速、同源校验、上游域名白名单、CSP 等安全响应头、单文件上限可配置（`MAX_FILE_MB`，默认 512 MB）

## 目录

```
worker.js            Worker 入口：校验、限速、解析、流式中转下载
sources.js           抖音 / B站 / 快手解析与上游请求（含可选 B 站转发）
public/              静态页面（index.html、app.js、cache.js、share.js、style.css、图标等）
relay/relay.mjs      可选：在本机运行的 B站转发服务（零依赖）
test/                node:test 单元测试与 live.js 线上冒烟脚本
wrangler.jsonc       Worker 配置（Assets、限速绑定、BILI_RELAY 变量）
```

## 本地开发与部署

需要 Node.js 20+ 和 Cloudflare 账号。

```bash
npm install
npm run dev        # http://127.0.0.1:8787
npm test           # 单元测试
npm run deploy     # 首次前先执行 npx wrangler login
```

## B站转发代理（Cloudflare 线上需要）

B站 WAF 会对 Cloudflare 等机房出口的元数据接口（`api.bilibili.com`、`www.bilibili.com` 等）统一返回 HTTP 412，因此 Worker 直连只能解析抖音和快手，B站会提示“B站分享接口限制了本次访问”。

但实测视频 CDN（`*.bilivideo.com`）和短链（`b23.tv`）可以从 Cloudflare 出口直接访问，所以转发只承接很小的 JSON 接口请求（作品信息、播放地址），视频流仍由 Worker 直连 CDN；只有直连被拦截（403/412/429/451）时才会自动回退经转发。每次解析的转发流量只有几 KB，普通免费云函数额度即可长期承担。

转发程序可以跑在本机、云服务器或云函数的出口上，只要它能正常访问 B站接口。仓库内置两种形态：

### 方式 A：腾讯云开发 CloudBase 云函数（推荐，用免费体验版即可）

`relay/cloudbase/functions/bili-relay` 是一个零依赖云函数，经 CloudBase HTTP 网关暴露为 HTTPS 接口。

1. 在腾讯云开发控制台创建环境（需国内地域，如上海），记下环境 ID。
2. 复制配置并填写环境 ID 与至少 16 位随机令牌（`node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`）：

   ```bash
   cd relay/cloudbase
   cp cloudbaserc.example.json cloudbaserc.json   # 填入 envId 与 RELAY_TOKEN
   ```

   该体验环境要求函数内存取 `1024` MB 及以上，示例已按 `1024` 配置。

3. 登录并部署函数、创建访问路径：

   ```bash
   npx -p @cloudbase/cli tcb login
   npx -p @cloudbase/cli tcb function deploy bili-relay --force --yes
   npx -p @cloudbase/cli tcb gateway route add -e <envId> --path /bili-relay --target 'function:bili-relay:$LATEST'
   ```

   路由默认绑定环境默认域名（形如 `https://<envId>-<uin>.ap-shanghai.app.tcloudbase.com`），匿名访问默认开启。

4. 把 `https://<域名>/bili-relay` 与同一个 `RELAY_TOKEN` 写入 Worker 的加密变量并部署：

   ```bash
   npx wrangler secret put BILI_RELAY          # 粘贴网关地址（如 https://xxx.ap-shanghai.app.tcloudbase.com/bili-relay）
   npx wrangler secret put BILI_RELAY_TOKEN    # 粘贴同一个 RELAY_TOKEN
   npm run deploy
   ```

### 方式 B：本机/云服务器运行 `relay/relay.mjs`

1. 启动转发服务（默认监听 `127.0.0.1:8899`，可用 `PORT` / `HOST` 修改）：`$env:RELAY_TOKEN="<令牌>"; node relay/relay.mjs`
2. 暴露为 HTTPS（如 `cloudflared tunnel --url http://127.0.0.1:8899`，或自己的域名/反代）。
3. 同方式 A 第 4 步，把地址与令牌写入 `BILI_RELAY` / `BILI_RELAY_TOKEN` 两个 secret 后 `npm run deploy`。

配置后 B站的作品信息与播放地址走该转发；短链和视频流由 Cloudflare 直连（不占转发带宽），只有直连被拦才回退到转发。不配置 `BILI_RELAY` 时 Worker 直连 B站，行为与之前一致（线上会遇到 412）。

转发端点只接受带正确 `X-Relay-Token` 的 GET/HEAD 请求，且目标域名只能是 B站 API、短链和视频 CDN 域名，不转发 `Set-Cookie`。GitHub Pages / Actions 不能充当实时转发（静态托管、无入站 HTTP 服务）。

## 配置项

- `wrangler.jsonc` 的 `vars.MAX_FILE_MB`：单个文件大小上限，单位 MB，取 1–4096 的整数，默认 `512`；填入其他值时回退为默认。修改后重新 `npm run deploy` 生效，页面底部提示会通过 `/api/config` 自动同步显示。
- `BILI_RELAY`、`BILI_RELAY_TOKEN`：B站转发地址与令牌，见上文，用 `npx wrangler secret put` 加密保存。

## 限制

- 仅支持公开视频：不支持图文/图集、直播、付费内容、番剧等；B站仅免登录的单文件 MP4。
- 桌面版 v1.3.0 的 B站扫码登录未迁移（不保存任何账号凭据）。
- 下载由浏览器保存到默认下载目录，重名时浏览器自动追加序号；单个文件默认不超过 512 MB（由 `MAX_FILE_MB` 配置，见上）。
- 平台接口可能随时改版，如遇解析失败需要更新解析逻辑。
- 仅供保存本人或已获授权的公开视频。
