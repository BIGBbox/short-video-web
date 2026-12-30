# 短视频下载器 Web 版

将抖音、B站、快手的公开视频分享链接解析并下载为 MP4。前端是零构建的静态页面，后端是单个 Cloudflare Worker，文件不落盘、不在服务器保存。

- 自动识别整段分享文案中的链接（也支持抖音作品 ID、BV 号、av 号）
- 720P / 1080P / 原画三档；快手使用分享页画质
- 暂停 / 继续、刷新或重开后恢复断点、取消并清理分片（IndexedDB，未完成分片保留 24 小时）
- 最近 20 条下载记录（仅保存在本浏览器）、清空记录确认
- 移动端适配；同一浏览器多标签时只有一个标签持有下载锁，其他标签排队，原标签关闭后自动接管
- 每个 IP 每分钟 12 次请求限速、同源校验、上游域名白名单、CSP 等安全响应头、单文件上限 512 MB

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

但实测视频 CDN（`*.bilivideo.com`）可以从 Cloudflare 出口直接访问，所以转发只承接很小的 JSON 接口请求（作品信息、播放地址、短链），视频流仍由 Worker 直连 CDN；只有直连被拦截（403/412/429/451）时才会自动回退经转发。每次解析的转发流量只有几 KB，普通免费云函数额度即可长期承担。

转发程序 `relay/relay.mjs` 可以跑在本机、云服务器或云函数的出口上，只要它能正常访问 B站接口：

1. 生成一个至少 16 位的随机令牌，例如 `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`。
2. 在本机启动转发服务（默认只监听 `127.0.0.1:8899`，可用 `PORT` / `HOST` 环境变量修改）：

   ```powershell
   $env:RELAY_TOKEN="<你的令牌>"; node relay/relay.mjs
   ```

3. 用任意方式把它暴露为 HTTPS 地址，例如 Cloudflare Tunnel：

   ```powershell
   cloudflared tunnel --url http://127.0.0.1:8899
   ```

   临时隧道会给一个 `https://xxxx.trycloudflare.com` 地址（每次重启会变）；也可以用命名隧道绑定自己的域名保持地址稳定。任何带 HTTPS 的反向代理或公网服务器同理。
4. 配置 Worker 并重新部署：
   - `wrangler.jsonc` 中把 `vars.BILI_RELAY` 改为转发地址（如 `https://bili-relay.example.com/`）；
   - `npx wrangler secret put BILI_RELAY_TOKEN` 写入同一个令牌；
   - `npm run deploy`。

配置后 B站的作品信息、播放地址和短链解析走该转发；视频流默认由 Cloudflare 直连 CDN，不占转发带宽，直连被拦时才回退到转发（此时下载速度受转发节点带宽限制）。不配置 `BILI_RELAY` 时 Worker 直连 B站，行为与之前一致（线上会遇到 412）。

转发服务自身只接受带正确 `X-Relay-Token` 的 GET/HEAD 请求，且目标域名只能是 B站 API、短链和视频 CDN 域名，不转发 `Set-Cookie`。GitHub Pages / Actions 不能充当实时转发（静态托管、无入站 HTTP 服务）。

## 限制

- 仅支持公开视频：不支持图文/图集、直播、付费内容、番剧等；B站仅免登录的单文件 MP4。
- 桌面版 v1.3.0 的 B站扫码登录未迁移（不保存任何账号凭据）。
- 下载由浏览器保存到默认下载目录，重名时浏览器自动追加序号；单个文件不超过 512 MB。
- 平台接口可能随时改版，如遇解析失败需要更新解析逻辑。
- 仅供保存本人或已获授权的公开视频。
