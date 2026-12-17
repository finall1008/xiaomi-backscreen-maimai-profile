# 舞萌背屏

[背屏卡片桥](https://github.com/finall1008/rear-card-bridge) API 2 应用卡模块，不再是独立 Android App。模块包含背屏 QuickJS / Canvas 卡片、主屏 WebUI 和后台刷新入口。账号绑定后可快速刷新成绩；完整资料更新需要重新扫码。三端通过卡片桥共享配置、缓存和快照。

## 安装与使用

需要支持[后台刷新与共享快照的新版卡片桥](https://github.com/finall1008/rear-card-bridge)。背屏脚本编译后依赖其异步运行时。设置页不依赖原生网络后端，也不回退到 `bridge.net`。

1. 在桥中选择「安装 ZIP 模块」，导入 Release 的 `MaimaiRearProfile-v版本号.zip`；也可输入本 Git 仓库地址安装。
2. 在桥中选择扫描出的本地卡片作为载体，完成绑定后，到系统背屏设置移除旧卡并重新应用。不硬编码替换目标。
3. 打开模块设置，粘贴一次性二维码或支持的官方图片地址并完成绑定。
4. 绑定后点击「快速刷新」即可更新成绩，不需要再次扫码。
5. 「更新完整资料」需要新的二维码，用于更新姓名、Rating、头像、姓名框、背景、称号、段位和阶级。
6. 背屏右侧可视区域左右滑动，或点击底部圆点，在「壁纸 / 资料 / 单曲成绩」三页间切换。每次翻页立即更新页码快照并持久保存，下次开屏直接恢复该页。每次开屏从缓存的 B35 与 B15 合并池中等概率选一条成绩，本次展示期间切页不重抽。
7. **下拉达到阈值后松手**快速刷新。未绑定不会请求。短拖动、横向滑动、取消手势不触发请求；刷新中不能重复触发，但仍可翻页。背屏不设菜单、付费按钮或签到按钮。

升级后先重新绑定账号，再点击一次「快速刷新」或「重试图片素材」，准备曲绘、歌曲信息与玻璃纹理。新增游戏状态图标属于包内静态资源，需更新载体并在系统背屏设置移除旧卡、重新应用。

没有宿主 bridge 时，页面显示“未连接卡片桥”，操作按钮禁用。

## 刷新与缓存

- 首次使用先扫码绑定；之后可快速刷新成绩，定期用新二维码更新完整资料。
- 快速刷新更新 B35/B15、Rating 和更新时间；完整资料更新会同步更新姓名、装饰、称号、段位和阶级。
- 请求失败时保留已有资料和缓存，不会自动重试。凭据失效时提示重新绑定。
- 快速刷新不会自动补曲绘；需要时点「重试图片素材」。头像、姓名框、背景、曲绘和玻璃纹理会缓存在本机。
- 卡片启动、恢复展示和翻页只读取本机缓存，不会自动联网；只有用户下拉或点按钮才会刷新。
- 背屏休眠期间卡片不运行，后台任务可能被系统省电延后；后台刷新不保证准点。
- 主屏保存后通过卡片桥通知背屏读取缓存，保存成功不等于背屏已立即更新。

## 图片与绘制

沿用 912×596 设计坐标、左侧镜头避让与固定姓名框位置。第一、三页将头像、ID、Rating 和称号收进顶部；第二页展开资料，保留段位和阶级。切页使用 680 ms 缓动及同一份资料元素移动、缩放。只有快速刷新资料、还没有完整资料时，不假造头像、姓名框、背景或段位；没有 B35/B15 时第三页显示空成绩提示。

- 卡片是 QuickJS / Canvas，不是完整网页。首屏、图片回调、手势动画和数据变化都从 `requestAnimationFrame` 发布画面；静止时没有永久 RAF 循环。
- 触摸仅使用 `pointerdown/move/up/cancel` 等指针事件，绘制与手势共用坐标；滑动取消不会当成点击。
- Rating 底板、数字、称号底板随模块预先缩放。主屏 WebUI 下载动态图片，用 Canvas 保持比例缩放且不放大原图：背景 WebP 质量 90，其余透明素材 PNG。
- 第二、三页玻璃仍由背屏 Canvas 绘制圆角、渐变与高光。主屏只预处理两块与背景对应的模糊、折射纹理，按背景 ID 缓存；背屏不依赖 `filter`、像素读写或离屏 Canvas。
- 主屏准备素材时会下载并缓存头像、姓名框、背景、曲绘和玻璃纹理，显示准备进度；已有缓存直接复用。素材失败时保留已成功的部分，可点「重试图片素材」继续。
- 动态图片逐张以 Data URL 文本缓存在 `bridge.files`，较大文件顺序读取；背屏读取缓存，不合成整张卡片 PNG、不在每帧下载或解码图片。文字不必等待全部图片加载。
- 配置、业务数据和动态图片改变不需要重新应用。**包内静态资源改变**需在桥中更新载体，再到系统移除旧卡并重新应用；脚本更新可热加载。

## 数据与隐私

模块 ID 固定为 `dev.finall.maiprofile`，`apiVersion` 为 2，声明 `network`、`storage`、`files` 三项能力。

- 二维码只用于当次绑定或完整资料更新，不写入配置、缓存、日志或发布包。
- 账号绑定标识、服务凭据和缓存资料只保存在本机模块私有存储；卸载模块会删除该模块的数据。
- 游戏 UserID 不由模块保存。
- 同模块 ID 更新保留配置与业务数据，`versionCode` 必须严格递增。

设置页第一个脚本引用 `bridge-shim.js`，由宿主提供，不随模块固定旧版本。它只负责配置、存储、文件和卡片联动。主屏与卡片共用绘制源码。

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
- [共享资料服务](<src/shared/profile.js>)：资料解析与缓存。
- [共享绘制](<src/shared/render.js>)：主屏预览与背屏画面。
- [下拉手势](<src/shared/pull-refresh.js>)、[背屏入口](<src/card.js>)、[后台入口](<src/background.js>)。
- [设置页入口](<src/webui.js>)、[直接网络请求](<src/webui-network.js>)、[设置页 HTML](<webroot/index.html>)、[样式](<webroot/styles.css>)。
- [构建脚本](<scripts/build.mjs>)、[打包脚本](<scripts/pack.py>)。

修改源码后执行 `npm run build`。发布时同时更新模块清单及 npm 包版本，递增 `versionCode`；Git tag 使用 `v` 加版本号。CI 执行业务测试、检查已提交产物并发布模块 ZIP，不再生成 APK，也不读取签名 secrets。

### 验证范围

Node 测试覆盖资料映射、账号切换、二维码转换、手势判定、卡片展示不联网、后台快照保存及 RAF 绘制时机。浏览器预览只能验证布局和普通网页交互，不能证明 QuickJS 宿主的画面发布、触摸及休眠恢复行为。真机安装、系统重新应用及实际网络环境需另行验证。

## 致谢与数据来源

玩家资料和 rating 由服务提供。曲目信息与曲绘来自 [DXRating](https://dxrating.net/)，数据许可为 CC BY-NC 4.0。

素材来源：

- [落雪公开资源文档](https://maimai.lxns.net/docs/api/maimai#游戏资源)：头像、姓名框、背景及称号元数据。
- [ChiffonMai](https://github.com/ChiffonMai-Labs/ChiffonMai)：舞萌 DX 2027（CiRCLE）Rating 底板（含 16000+ 虹极框）与 14000+ 星级徽章素材。
- [maimaiDX](https://github.com/Yuri-YuzuChaN/maimaiDX)：CN1.56 数字资源与版本规则参考。
- [官方 NET](https://maimaidx.jp/maimai-mobile/img/trophy_normal.png)：普通称号底板与 `music_icon_*.png` 评价、FC/AP/FS/FDX 状态图标。
- [DXRating](https://dxrating.net/)：曲目、谱面定数、作者和曲绘（CC BY-NC 4.0，仅限非商业使用；与本模块禁止商用的条款一致）。
- [LeonardSEO/liquid-glass-react](https://github.com/LeonardSEO/liquid-glass-react) 与 [ybouane/liquidglass](https://github.com/ybouane/liquidglass)：玻璃背景采样、高光和缓存思路参考；未引入其框架或依赖。

原始游戏素材版权归相应权利人所有。
