# 妖精 ZWC

纯文本隐形字符加解密站：把一段文字编码成**只由 Unicode Tags 区隐形字符组成、首尾各带一个空格**的密文，粘贴到任何文本里，另一端粘回来即可还原。

- 作者：**花林妖精**
- 许可：[CC BY-SA 4.0](LICENSE)
- 仓库：<https://github.com/EpiphyllumInLove/encrypt-zwc>

## 目录

```
web/                  可直接部署的站点根目录（纯静态）
├─ index.html
├─ _headers           缓存策略
├─ css/style.css
├─ js/
│  ├─ cipher.js       隐形字符编解码
│  └─ app.js          交互层
├─ assets/            背景、图标
└─ fonts/             子集字体
scripts/              打包、自检、本地预览
wrangler.jsonc        Workers Static Assets 部署配置（命令行）
dist/zwc-pages.zip    控制台拖拽用的压缩包（由 npm run pack 生成）
```

站点没有任何后端与第三方请求，加解密全部在浏览器本地完成。

## 编码方式

| 项目 | 取值 |
| --- | --- |
| 字母表 | Unicode Tags 区 `U+E0020`–`U+E0023`，每符号 2 bit |
| 帧结构 | `MAGIC(0xA7)` + `VERSION(2)` + 长度高字节 + 长度低字节 + UTF-8 数据 + CRC-8 |
| 外观 | 首尾各一个普通空格 ` ` |
| 定位 | 文本里凡是出现连续符号的地方都会尝试解码，帧校验通过才算命中；带空格包围的优先 |

**为什么用 Tags 区**：早期的 `U+200B` / `U+200C` / `U+200D` / `U+2060` 会被不少平台过滤，改用 `U+E0000`–`U+E007F`（emoji 国旗序列用的那组隐形字符）承载。这里只取其中四个已分配、且不会挑起 emoji 标志序列的码位。

帧里的 `VERSION` 为 `2`，旧版（`U+200B` 那套）的密文不再兼容。

因为带帧校验，普通文本里偶然出现的符号不会误判；复制时被吃掉一两个符号也能自动对齐重试。

> 注意：Tags 区的字符在 UTF-16 里是代理对，代码里所有遍历、截取都按码点处理（`Array.from`），不能直接用字符串下标。

## 使用

页面没有模式开关，靠地址栏 hash 区分两个页面：

| 地址 | 页面 |
| --- | --- |
| `/` 或 `/#decrypt` | **解密**（默认） |
| `/#encrypt` | **加密** |

也可以点右上角的「加密 / 解密」在两个页面间切换。直接分享带 hash 的链接，对方打开就是对应页面。

1. **加密**（`/#encrypt`）：在输入框里填入需要加密的文本，点「确认」，下方给出隐形密文，点「复制」。
2. 把复制到的整段内容粘贴到任何文本里（任意位置均可）。
3. **解密**（`/#decrypt`）：把包含密文的文本整段粘贴进来，点「确认」即可还原；粘贴时会自动尝试解密。

加密对输入内容不做任何特殊判断：网址、数字、emoji、多行文本都按原文加密。

## 本地开发

需要 Node.js 18+。

```bash
npm install
npm run preview       # http://127.0.0.1:8787，纯静态预览
npm run preview:dist  # 解开 dist/zwc-pages.zip 再预览，验证实际产物
npm run check         # 资源、加解密往返、页面文案自检
npm run pack          # 生成 dist/zwc-pages.zip（带构建号）
```

## 部署到 Cloudflare

站点是纯静态资源，两条路任选其一。

### 方式一：命令行（wrangler）

**A. 部署成 Workers Static Assets**

```bash
npm install
npx wrangler login          # 或设置 CLOUDFLARE_API_TOKEN 环境变量
npx wrangler deploy
```

配置已写在 `wrangler.jsonc`：`assets.directory` 指向 `web`。首次部署会创建名为 `zwc` 的 Worker，域名是 `zwc.<你的子域>.workers.dev`。想换名字就改 `wrangler.jsonc` 里的 `name`。

**B. 部署成 Pages**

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

### 更新部署后怎么确认生效

每次 `npm run pack` 都会生成一个构建号（形如 `20261213T2039`），写进 `index.html` 的 `<meta name="build">`、静态资源的 `?v=`，并输出为包内的 `version.txt`。

更新后访问：

```
https://你的域名/version.txt
```

返回的就是线上正在运行的构建号，和打包输出的一比对就知道有没有更新成功。

同时 `web/_headers` 把 HTML / JS / CSS 设成 `max-age=0, must-revalidate`，`?v=` 又会给脚本换新地址，正常情况下刷新即生效。若仍看到旧页面，强制刷新一次（Ctrl / ⌘ + Shift + R）。

### 绑定自定义域名

Workers：Dashboard → Workers & Pages → `zwc` → **Settings** → **Domains & Routes** → **Add custom domain**。
Pages：项目 → **Custom domains** → **Set up a custom domain**。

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
