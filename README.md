# 拾帧

从原站恢复的新版界面，以及独立运行的媒体解析和下载服务。

## 运行

使用 Node.js 24.5 或更新版本。

```sh
npm ci
npm start
```

默认监听 `127.0.0.1:3000`。容器或托管平台可用 `HOST=0.0.0.0` 和 `PORT` 指定监听地址。服务出站需要能通过 DNS 和 HTTPS 访问媒体来源。在仅提供出站代理的环境里，可通过 `SHIZHEN_HTTPS_PROXY` 为源码中列出的固定来源启用代理。其他来源使用直接连接。

## 前端和测试

首页、预览、相册和正文界面分别由 `public/index.html`、`public/style.css`、`public/app.js` 管理。背景是 `public/lake.webp`，示例短片是 `public/demo.mp4`。玻璃折射由 `public/glass.js` 调用 Liquid Glass 引擎绘制，浏览器缺少 WebGL2 时使用 CSS 玻璃效果。

用 `npm test` 构建并执行离线回归测试，覆盖文件大小、图片直链、Catbox 分段读取和备用路径。上线前还应在浏览器中测试实际媒体来源。手机「存到相册」需要浏览器支持系统文件分享，准备完成后再点「打开分享菜单」选择保存。

## 使用旧站兼容模式

```sh
SHIZHEN_USE_ORIGINAL_API=1 npm start
```

兼容模式使用同一套新版界面，服务端将解析、媒体下载和图片打包请求转发到仍在线的原站 API。提交的作品链接和图片选择会传给旧站。这个模式沿用旧站的支持范围，旧站或其上游接口断开时，对应功能也会受影响。去掉开关即可使用独立模式。

在仅能通过代理出站的环境里，兼容模式也接受 `SHIZHEN_HTTPS_PROXY`。兼容模式已经通过 Telegram 视频解析、浏览器文件下载和两张图片 ZIP 打包实测。

## 独立模式的功能和接口

- `GET /api/extract?url=…` 解析公开 HTTPS 媒体直链。也提供 Telegram 公开帖子、Wikimedia Commons 文件页、Bluesky 图片、Internet Archive、指定 PeerTube 实例、X 解析入口，以及 YouTube 和哔哩哔哩在线播放入口。
- `GET /api/download?url=…` 支持媒体预览和文件下载，转发 Range 请求。`HEAD` 可查询文件信息。
- `POST /api/download-images` 接受表单字段 `image` 和可选的 `live`，返回 ZIP。每次最多 100 张图，打包内容最多 64 MiB。
- 单媒体文件最多 500 MiB。出站连接只接收公开 HTTPS 目标，重定向也要满足同样条件。

## 平台迁移状态

抖音、Instagram、TikTok、快手、Facebook、Pinterest、Reddit 的作品级适配仍依赖兼容模式。独立模式已用真实链接验证 Telegram 视频、Wikimedia Commons 图片和 Internet Archive 条目解析，其余适配仍需用真实作品回归验证。原版后端源码仍未恢复。

## 部署与接手

当前公开站点部署在 [新版拾帧](https://shizhen-media.talentedsesame9.chatgpt.site)。Sites 版本由 `node build-site.mjs` 构建，入口为 `dist/server/index.js`，线上使用旧站兼容接口。Catbox 视频由单独的路径处理。如果站点无法读取，浏览器会尝试直接连接 files.catbox.moe。仓库内的 `.openai/hosting.json` 对应当前 Sites 项目。在其他账号创建新 Sites 项目时，应使用新项目 ID。

迁移到通用 Node.js 托管时，使用 `npm ci` 安装依赖，使用 `npm start` 启动服务。将 `HOST` 设为 `0.0.0.0`，`PORT` 使用托管服务分配的端口。默认启动独立模式。部署后检查首页、示例视频、公开媒体直链和各目标平台，再切换域名。应用本身无需访客登录。

Git 仓库保存源码、依赖锁定和部署配置。站点网址由托管服务管理。若希望以后更换托管时沿用同一网址，请将自有域名指向当前部署，迁移完成后更新域名解析。
