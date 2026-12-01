# 雾窗 · Fog Window

**在线体验 / Live: <https://fog.liko.page>**

一扇起雾的窗户。窗外是冬天傍晚的瑞士楚格广场，下着雪；用手指（或鼠标）在玻璃上画，擦开的地方会露出清晰的街景，水被推开后聚成水滴，攒够了就顺着玻璃滑下去；过一会儿雾又慢慢长回来，之前画过的痕迹会隐约重新浮现。全部是浏览器里的实时 WebGL2 渲染，没有视频。

壁炉就在你身后：雾窗和[壁炉](https://fog.liko.page/fire/)共用同一炉火。那边火烧得旺，这边的雾就被映得暖、擦开的玻璃上能看到壁炉的倒影、水珠上有跳动的暖色高光；火小了光就暗下去，炉子凉了窗户就只是窗户。（`?nofire` 关掉。）

A fogged window on a snowy evening. Draw on the glass with your finger or mouse: the fog clears, the water you push aside beads up and runs down the pane, and over time the fog grows back — with ghosts of what you drew. Everything is rendered in real time with WebGL2; no video, no build step.

## 玩法 / Controls

| | 桌面 Desktop | 手机 Phone |
|---|---|---|
| 画 Draw | 鼠标拖动 | 手指划（支持多指） |
| 呵气 Breathe | 按住空格 | 长按，或按住「呵气」按钮 |
| 重新起雾 Re-fog | 「复原」或 `R`：整块玻璃重新均匀起雾，画过的油痕、水痕和大水珠都清掉 | 「复原」 |
| 重力 Gravity | — | 倾斜手机（iOS 需授权，需 HTTPS） |
| 换景 Your view | 右上角「换景」，或把图片拖进窗口 | 「换景」选一张照片 |

右上角「换景」选窗外的景色：楚格广场（原景）和 Wikimedia Commons 上的 14 张夜景（舍金根、哥本哈根、塔林、银山温泉、阿姆斯特丹、林中小屋、白川乡、魁北克两张、卑尔根、里加、小樽、浅草雨夜、安纳西），或者你自己的照片（也可以直接把图片拖进窗口）。`?view=copenhagen` 直接指定。

窗外的天气跟着照片走：多数下雪，浅草下雨，安纳西不下。菜单底部「窗外 下雪 / 下雨 / 不下」可以改，每张照片各自记住；`?weather=rain` 直接指定。不下雪时玻璃上不再落雪花，窗台积雪也会消掉。

你自己的照片：照片只在你的浏览器里处理和保存（IndexedDB），不会上传到任何地方；页面会像离线烘焙原图那样，自动找出路灯、亮着的窗户、天空和远近，让灯光透过雾晕开、近处随视角移动得多一些。

你的窗户会留下来：画过的痕迹、雾、水珠和油痕，连同窗外的景色和天气，都存在你自己的浏览器里（IndexedDB，不上传），下次打开还是你离开时的样子。想在手机和电脑上用同一扇窗户，可以用 Google 登录（右上角「登录」）：登录后，窗户和你自己的照片（如果它是窗外的景色）会存到 fog-api（`server/`，作者自己的服务器），换设备登录还是同一扇。服务器只存这两样，不存名字和邮箱；「删除云端数据」会全部删掉。不登录的话，窗户仍只在你的浏览器里。页面会发一条匿名的访问计数（`src/hits.js`：开了多久、画了几笔、按了哪些按钮，不含画的内容、不带账号、不存 IP），用来知道有没有人在画；用 `?nohits` 打开一次，这个浏览器就不再计数。没画过的人每次打开都是一扇不一样的新窗户；`?new` 打开一扇新的（下次画过之后会替换旧的）。

界面有中文、English、日本語三种，按浏览器语言自动选，`?lang=zh|en|ja` 指定（会记住）。

URL 参数：`?new`（新窗户）、`?square`（忽略已换的照片，显示原景）、`?debug`（帧率、调试视图，按 0–9 切换）、`?mobile`（在桌面模拟手机画质）、`?half`（强制半精度纹理）。

## 本地运行 / Run locally

不需要构建，任何静态服务器都行（ES modules 不能用 `file://` 打开）：

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

部署（维护者）：`./deploy.sh` 会运行 `build.sh` 生成 `dist/`，再上传到 Cloudflare Pages。登录和云端窗户的后端在 `server/`（零依赖 Node），用 `server/deploy.sh` 发布到服务器（systemd 服务 fog-api，经 Cloudflare Tunnel 对外为 fog-api.liko.page）。本地测试：`FOG_DEV=1 FOG_SECRET=<32+ 字符> FOG_ORIGINS=http://localhost:8123 node server/index.js`，再在页面控制台里 `__devSignIn()`。

## 怎么做的 / How it works

- **`src/shaders.js`** — 全部 GLSL。雾是 GPU 上的状态图（雾密度、微水珠大小/年龄、水膜、手指油痕），每帧按凝结、蒸发、水膜流动演化；合成时雾当作漫射体，对窗外画面做多级模糊 + 乳白散射，路灯透过雾形成柔和光晕。
- **`src/drops.js`** — CPU 上的水滴物理：接触角滞后（够重才滑）、走走停停、沿途收集雾气、身后留下小水珠、相互合并。
- **`src/snow.js`** — 远景雪、贴近玻璃的雪（越远越被雾模糊）、落在玻璃上的冰晶。
- **`bake/`** — 离线脚本（不会发到浏览器）：用 Gravner–Griffeath (2008) 雪晶生长模型烘焙冰晶图集；从原始照片生成不同尺寸、深度图、天空遮罩和灯光遮罩。详见 [`bake/README.md`](bake/README.md)。
- **`src/photo.js`** — 换景：在浏览器里分析访客自己的照片（灯光、景深、天空遮罩、路灯位置），规则与 `bake/photo.py` 相同但更通用。
- **`src/renderer.js`** — 渲染流程和参数，运行时可在控制台改 `__fog.renderer.params`。

## 壁炉 / Fireplace

**<https://fog.liko.page/fire/>** · 源码在 [`fire/`](fire/)

客厅里的壁炉。滚轮或双指缩放，可以凑近看火，也可以退后看整个客厅（挂画就是雾窗外的那个广场）。添柴：拉远后从左下角的柴篮里拖一根出来，或点右上角 / 按 `L`，木柴会跟着鼠标（手指），移到火上点一下（松手）放下，`Esc` 取消；拖动拨火、按住（或按住空格）吹气；不管它的话，木柴会慢慢烧成炭，火变小，最后只剩余烬。火的状态会记住：关掉页面它也在继续烧，一根柴大约烧二十分钟，过几个小时回来就是冷炉膛，放上柴点「点火」（`K`）重新生起来。柴有三种，轮流从柴篮里出来：松木易燃、火大、噼啪多、烧得快；橡木难点着、烧得久、炭火旺；桦木一点就着。右上角「款式」换壁炉：经典（白漆木壁炉台、红砖炉膛）、石砌（叠石炉身、粗木横梁）、大理石（维多利亚式白大理石、墨绿墙）、现代（灰泥墙、细钢框、混凝土长台）；换款式时火照常烧，不会熄。`?style=stone` 直接指定。`?fresh` 从一炉旺火重新开始。`M` 或右上角开声音。URL 参数：`?speed=8`（烧得快 8 倍）、`?debug`、`?mobile`。

A fireplace in the same room. Add logs, poke the fire by dragging, hold to blow on it; left alone it burns down to embers. The flames are a fluid simulated live; nothing is video.

- **火焰** `fire/src/sim.js`, `fire/src/shaders.js` — 炉膛里前后排着几片竖直的二维燃烧流体（速度、热量、燃料），每片各自求解：半拉格朗日平流、浮力、涡度约束、由粗到细的压力投影。燃料只在和空气混合的地方燃烧（扩散火焰），所以火舌中间暗、边缘亮。压力方程带一个屏蔽项，模拟空气从正面流进每一片（否则二维盒子里会长出一个大环流把火吹歪）。
- **客厅和炉膛** `bake/fire/scene.py` — 用 Blender Cycles 离线渲染（材质和家具来自 Poly Haven 的 CC0 扫描资产）。同一个机位渲染远近两套嵌套的画面，缩放时无缝切换。火不在烘焙里：炉膛按 9 个光源位置各渲染一遍，页面按模拟出的火焰在各处的亮度实时加权混合，所以砖墙和地面上的光影是跟着真实火焰闪动的。
- **木柴** `fire/src/mesh.js`, `fire/src/logs.js` — 每根木柴现场生成（劈开的截面、扫描树皮的起伏），着火、炭化、龟裂发红、烧塌落进炭床都由状态驱动。
- **声音** `fire/src/audio.js` — 一段真实的柴火录音循环播放，音量和明亮度跟着火势走；和火星同步的爆裂声、落柴声、吹气声是合成的。

重新烘焙炉膛：`python3 bake/fire/fetch.py`（下载贴图和家具模型）→ `blender -b -P bake/fire/scene.py -- all --style=classic` → `python3 bake/fire/pack.py classic`（款式：classic / stone / marble / modern，每款在 M 系列 Mac 上约 10 分钟）。

## 贡献 / Contributing

欢迎各种贡献：效果改进、性能、手机/浏览器兼容性问题、新的窗外场景。

- 发现问题或有想法：[开一个 issue](https://github.com/Ralphbupt/fog-window/issues/new)，最好附上浏览器、设备和截图。
- 提交代码：fork 后发 PR。没有构建步骤和依赖，改完刷新就能看到；请在 PR 里附上前后对比截图，并说明在什么设备上测过帧率。
- 保持原则：**真实感优先**——如果一个效果看起来不像真的，宁可不加。

Issues and PRs welcome — bug reports with browser/device info, realism and performance improvements, new scenes. There is no build step: edit, refresh, and include before/after screenshots in your PR.

## 许可 / License

- 代码 / Code: [MIT](LICENSE)
- 窗外照片 / Background photo: Roy Egloff, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)，来源 [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:CH.ZG.Zug_Landsgemeindeplatz_Restaurant_Platzm%C3%BChle_16x9%2BR_8192x4608.jpg)。`assets/photo/` 下由它缩放、派生的图片（包括深度图和遮罩）同样以 CC BY-SA 4.0 发布，见 [`assets/photo/LICENSE.txt`](assets/photo/LICENSE.txt)。
- 其他窗景 / Other window views: 舍金根老街 Harke（CC BY-SA 3.0）、哥本哈根 Kristoffer Trolle（CC BY 2.0）、塔林 jonathan exon（CC BY-SA 3.0）、银山温泉 Eiji Kikuta（CC0）、阿姆斯特丹 Fons Heijnsbroek（CC0）、林中小屋 Lisa Hupp / USFWS（公有领域），均来自 Wikimedia Commons，详见 [`assets/views/LICENSE.txt`](assets/views/LICENSE.txt)。
- 壁炉贴图 / Fireplace textures: [Poly Haven](https://polyhaven.com)（CC0）：贴图 Medieval Red Brick、Slate Floor、Burned Ground 01、Pine Bark、Rusty Metal 04、Herringbone Parquet、Beige Wall 001、Stacked Stone Wall、Rough Wood、Wood Floor Worn、Marble 01、Dark Brick Wall、Grey Plaster、Brushed Concrete；模型 ArmChair 01、Ottoman 01、Side Table 01、Ceramic Vase 01、Potted Plant 02、Mantel Clock 01、Hanging Picture Frame 01、Wicker Basket 01。
- 壁炉声音 / Fire sound: “Campfire sound ambience” by Glaneur de sons, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)，来源 [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Campfire_sound_ambience.ogg)（原始出处 Freesound），剪成无缝循环并转码。
