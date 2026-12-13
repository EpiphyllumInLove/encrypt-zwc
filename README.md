# 妖精 ZWC

把秘密藏进 B 站视频简介的隐形字符加解密站。

输入视频链接、短链、BV 号或 AV 号，取回封面、标题，并把标题编码成一段**只由 U+200B / U+200C / U+200D / U+2060 组成、首尾各带一个空格**的密文；把它粘到任意视频简介里，另一端粘贴简介即可还原。

- 作者：**花林妖精**
- 许可：[CC BY-SA 4.0](LICENSE)
- 仓库：<https://github.com/EpiphyllumInLove/encrypt-zwc>

## 目录

```
web/                  可直接部署的站点根目录
├─ index.html
├─ _worker.js         Pages Function（同时兼容 Workers）
├─ css/style.css
├─ js/
│  ├─ cipher.js       隐形字符编解码
│  ├─ bilibili.js     BV/AV/短链解析与取数
│  └─ app.js          交互层
├─ assets/            背景、图标
└─ fonts/             子集字体
scripts/              打包、自检、本地预览
wrangler.jsonc        Workers 部署配置（命令行）
dist/zwc-pages.zip    控制台拖拽用的压缩包（由 npm run pack 生成）
```

## 编码方式

| 项目 | 取值 |
| --- | --- |
| 字母表 | Unicode Tags 区 `U+E0020`–`U+E0023`，每符号 2 bit |
| 帧结构 | `MAGIC(0xA7)` + `VERSION(2)` + 长度高字节 + 长度低字节 + UTF-8 数据 + CRC-8 |
| 外观 | 首尾各一个普通空格 ` ` |
| 定位 | 文本里凡是出现连续符号的地方都会尝试解码，帧校验通过才算命中；带空格包围的优先 |

**为什么不用 `U+200B` 那一组**：B 站会把它们从简介里清掉。改用 Unicode Tags 区（`U+E0000`–`U+E007F`，就是 emoji 国旗序列用的那组隐形字符）后能存活下来。这里只取其中四个已分配、且不会挑起 emoji 标志序列的码位。

帧里的 `VERSION` 升到 `2`，旧版（`U+200B` 那套）的密文不再兼容，需要重新生成。

因为带帧校验，普通文本里偶然出现的符号不会误判；复制时被吃掉一两个符号也能自动对齐重试。

> 注意：Tags 区的字符在 UTF-16 里是代理对，代码里所有遍历、截取都按码点处理（`Array.from`），不能直接用字符串下标。

## 使用

页面没有模式开关，靠地址栏 hash 区分两个页面：

| 地址 | 页面 |
| --- | --- |
| `/` 或 `/#decrypt` | **解密**（默认） |
| `/#encrypt` | **加密** |

也可以点右上角的「加密 / 解密」在两个页面间切换。直接分享带 hash 的链接，对方打开就是对应页面。

1. **加密**（`/#encrypt`）：输入需要加密的文本，点「确认」得到密文。
   只有**整段输入正好是一个 B 站标识**（`BV…` / `AV…` / 单独一条 bilibili、b23 链接）时，才会先取回封面与标题、再加密标题；其余情况一律按原文加密——所以文本里夹着网址也照常能加密。
2. 结果区自上而下给出封面、标题、密文，点「复制」。
3. 把复制到的整段内容粘进任意视频简介的任意位置。
4. **解密**（`/#decrypt`）：输入视频链接 / `AV…` / `BV…`，点「确认」，站点取回简介并还原。

> 界面上只提示输入视频链接或 AV/BV 号。直接粘贴一段含密文的文本（例如测试时把复制到的内容原样贴回去）同样能解，属于便捷路径，不作提示。

## 本地开发

需要 Node.js 18+。

```bash
npm install
npm run preview     # http://127.0.0.1:8787，纯 Node 预览，免装 wrangler 也能跑
npm run dev         # wrangler dev，http://127.0.0.1:8787
npm run check       # 资源、接口、加解密自检
npm run pack        # 生成 dist/zwc-pages.zip
```

> `npm run preview` 只是本地预览服务器，Cloudflare 上不需要它。

## 部署到 Cloudflare

站点是纯静态资源 + 两个接口（`/api/video`、`/api/cover`），接口写在 `web/_worker.js` 里。下面两条路，任选其一。

### 方式一：命令行（wrangler）

**A. 部署成 Workers（推荐，静态资源 + 接口同一个 Worker）**

```bash
npm install
npx wrangler login          # 或设置 CLOUDFLARE_API_TOKEN 环境变量
npx wrangler deploy
```

配置已写在 `wrangler.jsonc`：`main` 指向 `web/_worker.js`，`assets.directory` 指向 `web`，绑定名 `ASSETS`。首次部署会创建名为 `zwc` 的 Worker，域名是 `zwc.<你的子域>.workers.dev`。

想换名字就改 `wrangler.jsonc` 里的 `name`。

**B. 部署成 Pages（用 Pages 的 `_worker.js` 覆盖全站请求）**

```bash
npm install
npx wrangler login
npx wrangler pages project create          # 项目名填 zwc
npx wrangler pages deploy web --project-name=zwc
```

域名是 `zwc.pages.dev`。后续每次改完代码重跑最后一行即可。

### 方式二：网页控制台（无需命令行）

1. 打开 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create application**。
2. 选 **Drag and drop your files**（Pages 直传）。
3. 项目名填 `zwc`。
4. 把仓库里的 **`dist/zwc-pages.zip` 直接拖进去**（也可以拖 `web` 文件夹本身）。
5. 点 **Deploy site**，等十几秒，访问 `zwc.pages.dev`。

> `dist/zwc-pages.zip` 是打包产物，已随仓库提供。如果你改过 `web/` 里的文件，重新执行 `npm run pack` 生成新包再拖一次。
>
> 控制台拖拽走的是 Pages「Direct Upload」，**支持 `_worker.js`**，所以 `/api/video`、`/api/cover` 这两个接口能正常工作。

### 更新部署后怎么确认生效

每次 `npm run pack` 都会生成一个构建号（形如 `20261212T2227`），写进 `index.html` 的 `<meta name="build">`、静态资源的 `?v=` 以及 `_worker.js`。

更新后打开：

```
https://你的域名/api/health
```

返回里的 `build` 就是线上正在运行的构建号，和打包输出的一比对就知道有没有更新成功：

```json
{ "ok": true, "build": "20261212T2227", "cookie": true, "steps": { ... } }
```

同时 `web/_headers` 把 HTML / JS / CSS 设成 `max-age=0, must-revalidate`，`?v=` 又会给脚本换新地址，正常情况下刷新即生效。若仍看到旧页面，强制刷新一次（Ctrl / ⌘ + Shift + R）。

### 绑定自定义域名

Workers：Dashboard → Workers & Pages → `zwc` → **Settings** → **Domains & Routes** → **Add custom domain**。
Pages：项目 → **Custom domains** → **Set up a custom domain**。

## 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/video?bvid=BV1GJ411x7h7` | 取视频信息（服务端链路，备用） |
| `GET /api/video?aid=80433022` | 同上，用 AV 号 |
| `GET /api/video?url=<bilibili / b23 链接>` | 同上，自动跟随短链 |
| `GET /api/short?url=<b23 短链>` | 只把短链换成 `{ bvid }` / `{ aid }`，不访问 bilibili.com |
| `GET /api/cover?u=<i0.hdslb.com 图片地址>` | 补 `Referer` 后回源封面（直连失败时的兜底） |
| `GET /api/health` | 自检：首页 / 接口 / 视频页的可达性 |

## 取数为什么走浏览器

`api.bilibili.com` 对 **Cloudflare Workers 的机房 IP 是整段封禁的**（返回 `-412`，换 UA、Referer、换接口都无效）。所以默认取数不在 Worker 里做，而是：

1. 页面用 `<script>` 发 **JSONP** 请求 `api.bilibili.com/x/web-interface/view?jsonp=jsonp&callback=…`，走的是**访客自己浏览器的 IP**，不受机房封禁影响，`<script>` 也不触发 CORS；
2. 短链（`b23.tv`）交给 Worker 的 `/api/short` 只解析跳转、取出 BV 号——这一步不碰 `bilibili.com`，机房可访问；
3. 封面直接 `<img referrerpolicy="no-referrer">` 指向图床（`i*.hdslb.com` 只拦外站 Referer，不拦无 Referer），失败再退到 `/api/cover` 代理；
4. 以上都失败时才退到 `/api/video`（本地开发或部署在非 Cloudflare 环境时可用）。

> Worker 的业务失败统一返回 `200 + { ok: false }`。Cloudflare 会用自己的错误页替换 5xx，导致前端拿不到失败原因。

返回结构：

```json
{ "ok": true, "data": { "bvid": "BV1GJ411x7h7", "aid": 80433022, "title": "…", "desc": "…", "pic": "https://…", "owner": "…" } }
```

失败时 `{ "ok": false, "message": "…", "detail": "…" }`。`/api/cover` 只允许 `*.hdslb.com` / `*.bilibili.com` / `*.bilivideo.com` 之类的域名，避免被当成开放代理。

## 素材与授权

| 文件 | 说明 | 授权 |
| --- | --- | --- |
| `background.png` → `web/assets/background.webp` | 背景插画 | **已获授权使用**，版权归 **Arden** 所有 |
| `ico.png` → `web/assets/icon-*.png` | 站徽，去白底后透明化 | 随项目 CC BY-SA 4.0 |
| `lolita.ttf` → `web/fonts/lolita-*.woff2` | 站点字体，已按 GB2312 一级字与常用符号做子集裁剪 | 随项目 CC BY-SA 4.0 |

**关于背景图**：已在授权范围内用于本站，**不随本项目的 CC BY-SA 4.0 许可一并授权**。他人的二次使用、分发或再部署，需自行向版权所有者 **Arden** 申请许可，本项目与作者 **花林妖精** 不转授该权利。

若你要 fork 本项目并公开部署，请先移除或替换 `web/assets/background.webp`，或取得 Arden 的授权。

## 许可

本项目（除上述背景图外）以 [CC BY-SA 4.0](LICENSE) 授权，署名 **花林妖精**。
转载、修改、二次分发请保留署名与相同方式共享。

---

© 花林妖精 · CC BY-SA 4.0
