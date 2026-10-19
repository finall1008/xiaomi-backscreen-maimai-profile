# 舞萌背屏

[背屏卡片桥](https://github.com/finall1008/rear-card-bridge) API 2 应用卡模块，不再是独立 Android App。模块包含背屏 QuickJS / Canvas 卡片、主屏 WebUI 和后台刷新入口。设置页通过 WebView 的 `fetch` 直接联网；背屏手动刷新和后台刷新通过 `bridge.net` 联网；三端通过卡片桥共享配置、缓存和快照。

## 安装与使用

需要支持[后台刷新与共享快照的新版卡片桥](https://github.com/finall1008/rear-card-bridge)。背屏脚本编译后依赖其异步运行时。设置页不依赖原生网络后端，也不回退到 `bridge.net`。

1. 在桥中选择「安装 ZIP 模块」，导入 Release 的 `MaimaiRearProfile-v版本号.zip`；也可输入本 Git 仓库地址安装。
2. 在桥中选择扫描出的本地卡片作为载体，完成绑定后，到系统背屏设置移除旧卡并重新应用。不硬编码替换目标。
3. 打开模块设置，填写 AWMCNET 公开账号 QQ，保存；可点击「刷新公开资料」立即取数。自动刷新需在桥的「设置与关于」开启后台刷新，间隔在桥的模块详情调整（默认 60 分钟，最短 5 分钟）。旧版模块内的自动刷新开关与间隔不再生效。
4. 可选保存 AWMC 网关 `gw_` 长期令牌。在主屏点击「每日签到」领取服务端额度；已签到显示「今日已签到」。
5. 需要头像、姓名框、背景、称号、段位和阶级时，在主屏点击「更新完整资料 · 2 Token」，填写本次二维码内容、图片链接或网页地址并确认。
6. 背屏右侧可视区域左右滑动，或点击底部圆点，在「壁纸 / 资料 / 单曲成绩」三页间切换。每次翻页立即更新页码快照并持久保存，下次开屏直接恢复该页。每次开屏从缓存的 B35 与 B15 合并池中等概率选一条成绩，本次展示期间切页不重抽。
7. **下拉达到阈值后松手**，立即免费刷新。短拖动、横向滑动、取消手势不触发请求；刷新中不能重复触发，但仍可翻页。背屏不设菜单、付费按钮或签到按钮。

升级后在主屏点击一次「刷新公开资料」或「重试图片素材」，准备曲绘、歌曲信息与玻璃纹理。新增游戏状态图标属于包内静态资源，需更新载体并在系统背屏设置移除旧卡、重新应用。

没有宿主 bridge 时，页面显示“未连接卡片桥”，操作按钮禁用。

## 刷新、计费与缓存

- 免费资料：`GET https://net.wmc.pub/api/player/{QQ}`，读取 AWMCNET 最近同步的昵称、Rating、游玩次数及顶层 `b35` / `b15` 成绩数组，不访问官方游戏服务器拉取新成绩。账号需允许公开访问。
- 完整资料：`POST https://api.wmc.pub/v1/user/data`，只在主屏确认后调用，成功消耗 2 Token。保留已验证的官方图片链接转换，其余非空二维码输入交上游校验。
- 签到：`POST https://api.wmc.pub/checkin`，只在主屏手动调用，奖励以服务端结果为准。
- 设置页的公开资料、完整查询、签到及图片下载都直接使用 WebView `fetch`。完整查询通过 `AbortController` 设置 180 秒客户端总等待时间（包括响应体读取），其余请求默认 15 秒；不代理到原生 `ModuleBackend`。
- 付费请求不自动重试，也不作为免费接口失败的兜底。请求超时或连接中断时结果可能未知，请先核对服务端状态，避免重复扣费。服务端返回的 HTTP 504 不会因改用 `fetch` 而保证消失。
- 免费刷新更新昵称、Rating、游玩次数、B35/B15 成绩和公开更新时间，不覆盖完整资料缓存中的装饰字段。切换 QQ 后不沿用旧账号资料。
- 数据失败保留已有缓存。完整资料查询成功但素材下载失败会单独提示；可以重新准备素材，不重复调用付费查询。
- 卡片初始化时抽选一次成绩；宿主保留运行实例时，收到原生 `visibilitychange` 的显示通知时重新抽选（不依赖息屏通知送达），不靠定时器判断亮屏。卡片启动、恢复展示、配置变化和刷新通知只读取缓存，不自动发起网络请求，也不设置刷新轮询。设置页打开或保存设置同样不自动请求公开资料。背屏下拉与设置页按钮仍可手动免费刷新。
- 桥独立调度 `background/main.js` 的 `refresh()`：只查询免费公开资料，保留装饰字段及最近页码，读取已缓存的头像、背景、姓名框、玻璃纹理与曲绘图集，并等待 `{ profile, images, page }` 快照保存完成。不下载素材，不调用付费接口或签到；失败保留缓存与快照，不立即重试。
- **背屏休眠期间卡片 JS 不运行**，桥的后台任务可独立更新缓存和共享快照，卡片下次展示时同步读取快照。后台执行可能被系统省电延后，不保证准点；不会主动唤醒背屏。关闭桥的后台刷新不影响手动下拉刷新。
- 主屏保存的数据通过 `bridge.card.requestRefresh()` 通知卡片重读缓存。保存成功不等于背屏已执行，休眠时显示可能延后。

## 图片与绘制

沿用 912×596 设计坐标、左侧镜头避让与固定姓名框位置。第一、三页将头像、ID、Rating 和称号收进顶部；第二页展开资料，保留段位和阶级。切页使用 680 ms 缓动及同一份资料元素移动、缩放。只有公开资料时，不假造头像、姓名框、背景或段位；没有 B35/B15 时第三页显示空成绩提示。

- 卡片是 QuickJS / Canvas，不是完整网页。首屏、图片回调、手势动画和数据变化都从 `requestAnimationFrame` 发布画面；静止时没有永久 RAF 循环。
- 触摸仅使用 `pointerdown/move/up/cancel` 等指针事件，绘制与手势共用坐标；滑动取消不会当成点击。
- Rating 底板、数字、称号底板随模块预先缩放。主屏 WebUI 下载动态图片，用 Canvas 保持比例缩放且不放大原图：背景 WebP 质量 90，其余透明素材 PNG。
- 第二、三页玻璃仍由背屏 Canvas 绘制圆角、渐变与高光。主屏只预处理两块与背景对应的模糊、折射纹理，按背景 ID 缓存；背屏不依赖 `filter`、像素读写或离屏 Canvas。
- 主屏准备素材时用免费 `/api/music_data` 取得作者和各谱面 DX 满分，下载 B35/B15 的曲绘，逐张缓存为 128 px WebP，显示准备进度；已有缓存直接复用。曲绘再合成为 96 px 图集，随头像（PNG）、背景（WebP）、姓名框（WebP）和玻璃纹理一起进入共享快照，AOD 恢复时首帧即可绘制。快照总量按 512K 上限控制：图集放不下时依次降到 80 / 64 px，仍放不下才省略曲绘并提示。后台与背屏不下载曲绘，缺少缓存时不冒用其他歌曲图片。
- 动态图片逐张以 Data URL 文本缓存在 `bridge.files`，较大文件顺序读取；背屏读取缓存，不合成整张卡片 PNG、不在每帧下载或解码图片。文字不必等待全部图片加载。
- 配置、业务数据和动态图片改变不需要重新应用。**包内静态资源改变**需在桥中更新载体，再到系统移除旧卡并重新应用；脚本更新可热加载。

## 数据与隐私

模块 ID 固定为 `dev.finall.maiprofile`，`apiVersion` 为 2，声明 `network`、`storage`、`files` 三项能力。

- `bridge.config`：公开 QQ。后台刷新开关与间隔由桥管理。
- `bridge.storage`：网关令牌、账号对应的资料、B35/B15 成绩与更新时间、`cardPage` 页码；背屏免费刷新代码不读取令牌。
- `bridge.files`：按素材类型及 ID 保存处理后的动态图片。
- 二维码仅用于本次查询，不存入配置、缓存、日志或发布包。
- 令牌只保存在桥的模块私有数据中，不进入发布 ZIP 或日志；这里没有额外的加密保险箱。
- 同模块 ID 更新保留配置与业务数据，`versionCode` 必须严格递增。卸载模块会删除该模块的数据。

设置页第一个脚本引用 `bridge-shim.js`，由宿主提供，不随模块固定旧版本。它只负责配置、存储、文件和卡片联动，不承担设置页网络请求。主屏与卡片共用绘制源码，三端共用资料服务；构建时复制各自需要的静态资源。

## 开发与发布

需要 Node.js 22.18+、Python 3（仅打 ZIP，使用标准库）。构建依赖只有 Babel 的 async-to-generator 插件，不需要 Android SDK、Gradle 或签名密钥。

```sh
npm ci
npm test
npm run build
npm run build:check
npm run pack
```

构建输出为 [card](<card/>)、[webroot](<webroot/>) 与 [background](<background/>)，需要随源码提交，保证桥可从 Git 仓库直接安装。背屏宿主不执行原生 Promise 任务，构建会把 `card/main.js` 的 async/await 编译成生成器，交给桥运行时驱动；设置页和后台入口运行在 WebView，保留原生 async/await，不编译。发布包位于 `dist/MaimaiRearProfile-v<版本>.zip`；ZIP 根目录直接包含模块清单，不多套文件夹。

- [模块清单](<module.json>)：模块 ID、版本和能力声明。
- [共享资料服务](<src/shared/profile.js>)：资料解析、接口与缓存。
- [共享绘制](<src/shared/render.js>)：主屏预览与背屏画面。
- [下拉手势](<src/shared/pull-refresh.js>)、[背屏入口](<src/card.js>)、[后台入口](<src/background.js>)。
- [设置页入口](<src/webui.js>)、[直接网络请求](<src/webui-network.js>)、[设置页 HTML](<webroot/index.html>)、[样式](<webroot/styles.css>)。
- [构建脚本](<scripts/build.mjs>)、[打包脚本](<scripts/pack.py>)。

修改源码后执行 `npm run build`。发布时同时更新模块清单及 npm 包版本，递增 `versionCode`；Git tag 使用 `v` 加版本号。CI 执行业务测试、检查已提交产物并发布模块 ZIP，不再生成 APK，也不读取签名 secrets。

### 验证范围

Node 测试覆盖资料合并、账号切换、二维码转换、计费请求边界、手势判定、卡片展示不联网、后台快照保存及 RAF 绘制时机。浏览器预览只能验证布局和普通网页交互，不能证明 QuickJS 宿主的画面发布、触摸及休眠恢复行为。真机安装、系统重新应用及付费查询需另行授权验证。

## 致谢与数据来源

感谢 [AWMC NET.](https://net.wmc.pub/) 提供公开玩家资料，以及 [AWMC API](https://api.wmc.pub/) 提供完整资料查询、签到与额度服务。本项目为第三方展示工具，接口使用与计费以服务方说明为准。

素材来源：

- [落雪公开资源文档](https://maimai.lxns.net/docs/api/maimai#游戏资源)：头像、姓名框、背景及称号元数据。
- [maimaiDX](https://github.com/Yuri-YuzuChaN/maimaiDX)：PRiSM PLUS Rating 背景和 CN1.56 数字资源。
- [官方 NET](https://maimaidx.jp/maimai-mobile/img/trophy_normal.png)：普通称号底板与 `music_icon_*.png` 评价、FC/AP/FS/FDX 状态图标。
- [AWMCNET 曲目数据](https://net.wmc.pub/api/music_data)及其 `/covers/{id}.png`：作者、谱面物量和曲绘。
- [LeonardSEO/liquid-glass-react](https://github.com/LeonardSEO/liquid-glass-react) 与 [ybouane/liquidglass](https://github.com/ybouane/liquidglass)：玻璃背景采样、高光和缓存思路参考；未引入其框架或依赖。

原始游戏素材版权归相应权利人所有。
