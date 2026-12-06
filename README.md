# 妖精 ZWC

把秘密藏进 B 站视频简介的零宽字符加解密站。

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
│  ├─ cipher.js       零宽字符编解码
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
| 字母表 | `U+200B` `U+200C` `U+200D` `U+2060`，每符号 2 bit |
| 帧结构 | `MAGIC(0xA7)` + `VERSION(1)` + 长度高字节 + 长度低字节 + UTF-8 数据 + CRC-8 |
| 外观 | 首尾各一个普通空格 ` ` |
| 识别 | 文本里凡是出现连续零宽字符的地方都会尝试解码，帧校验通过才算命中；带空格包围的优先 |

因为带长度与校验，普通文本里偶然出现的零宽字符不会误判；复制时被吃掉一两个符号也能在前 3 个符号内自动对齐重试。

**解密接受任意文本**：完整视频简介、聊天记录、一句话里夹着的密文，甚至只剩一段孤立零宽字符（两侧空格被编辑器吃掉）都能还原。

## 使用

进入页面默认是**解密**模式，顶部滑块可切到加密。

1. **加密**：切到「加密」，输入框里可以填两样东西——
   - **任意文字**：直接点「确认」，立即得到该文字的零宽密文（不联网）；
   - **视频链接 / `BV…` / `av…`**（大小写随意）：点「确认」后取回封面与标题，并加密标题。
2. 结果区自上而下给出封面、标题（文本模式不显示这两项）、密文，点「复制」。
3. 把复制到的整段内容粘进任意视频简介的任意位置。
4. **解密**：切到「解密」，把**任何含密文的文本**粘进输入框——完整简介、聊天记录、一句话都行，粘贴时就会自动出结果；也可以只填视频链接，由站点去拉简介。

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

### 绑定自定义域名

Workers：Dashboard → Workers & Pages → `zwc` → **Settings** → **Domains & Routes** → **Add custom domain**。
Pages：项目 → **Custom domains** → **Set up a custom domain**。

## 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/video?bvid=BV1GJ411x7h7` | 取视频信息 |
| `GET /api/video?aid=80433022` | 同上，用 AV 号 |
| `GET /api/video?url=<bilibili / b23 链接>` | 同上，自动跟随短链 |
| `GET /api/cover?u=<i0.hdslb.com 图片地址>` | 补 `Referer` 后回源封面（B 站图床会拦站外直连） |

返回结构：

```json
{ "ok": true, "data": { "bvid": "BV1GJ411x7h7", "aid": 80433022, "title": "…", "desc": "…", "pic": "https://…", "owner": "…" } }
```

失败时 `{ "ok": false, "message": "…" }`，并带对应的 HTTP 状态码。`/api/cover` 只允许 `*.hdslb.com` / `*.bilibili.com` / `*.bilivideo.com` 之类的域名，避免被当成开放代理。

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
