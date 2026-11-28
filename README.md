# 雾窗 · Fog Window

**在线体验 / Live: <https://fog.liko.page>**

一扇起雾的窗户。窗外是冬天傍晚的瑞士楚格广场，下着雪；用手指（或鼠标）在玻璃上画，擦开的地方会露出清晰的街景，水被推开后聚成水滴，攒够了就顺着玻璃滑下去；过一会儿雾又慢慢长回来，之前画过的痕迹会隐约重新浮现。全部是浏览器里的实时 WebGL2 渲染，没有视频。

A fogged window on a snowy evening. Draw on the glass with your finger or mouse: the fog clears, the water you push aside beads up and runs down the pane, and over time the fog grows back — with ghosts of what you drew. Everything is rendered in real time with WebGL2; no video, no build step.

## 玩法 / Controls

| | 桌面 Desktop | 手机 Phone |
|---|---|---|
| 画 Draw | 鼠标拖动 | 手指划（支持多指） |
| 呵气 Breathe | 按住空格 | 长按，或按住「呵气」按钮 |
| 重新起雾 Re-fog | `R`（保留油痕）/ `C`（全部清除） | — |
| 重力 Gravity | — | 倾斜手机（iOS 需授权，需 HTTPS） |

URL 参数：`?debug`（帧率、调试视图，按 0–9 切换）、`?mobile`（在桌面模拟手机画质）、`?half`（强制半精度纹理）。

## 本地运行 / Run locally

不需要构建，任何静态服务器都行（ES modules 不能用 `file://` 打开）：

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

部署（维护者）：`./deploy.sh` 会运行 `build.sh` 生成 `dist/`，再上传到 Cloudflare Pages。

## 怎么做的 / How it works

- **`src/shaders.js`** — 全部 GLSL。雾是 GPU 上的状态图（雾密度、微水珠大小/年龄、水膜、手指油痕），每帧按凝结、蒸发、水膜流动演化；合成时雾当作漫射体，对窗外画面做多级模糊 + 乳白散射，路灯透过雾形成柔和光晕。
- **`src/drops.js`** — CPU 上的水滴物理：接触角滞后（够重才滑）、走走停停、沿途收集雾气、身后留下小水珠、相互合并。
- **`src/snow.js`** — 远景雪、贴近玻璃的雪（越远越被雾模糊）、落在玻璃上的冰晶。
- **`bake/`** — 离线脚本（不会发到浏览器）：用 Gravner–Griffeath (2008) 雪晶生长模型烘焙冰晶图集；从原始照片生成不同尺寸、深度图、天空遮罩和灯光遮罩。详见 [`bake/README.md`](bake/README.md)。
- **`src/renderer.js`** — 渲染流程和参数，运行时可在控制台改 `__fog.renderer.params`。

## 贡献 / Contributing

欢迎各种贡献：效果改进、性能、手机/浏览器兼容性问题、新的窗外场景。

- 发现问题或有想法：[开一个 issue](https://github.com/Ralphbupt/fog-window/issues/new)，最好附上浏览器、设备和截图。
- 提交代码：fork 后发 PR。没有构建步骤和依赖，改完刷新就能看到；请在 PR 里附上前后对比截图，并说明在什么设备上测过帧率。
- 保持原则：**真实感优先**——如果一个效果看起来不像真的，宁可不加。

Issues and PRs welcome — bug reports with browser/device info, realism and performance improvements, new scenes. There is no build step: edit, refresh, and include before/after screenshots in your PR.

## 许可 / License

- 代码 / Code: [MIT](LICENSE)
- 窗外照片 / Background photo: Roy Egloff, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)，来源 [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:CH.ZG.Zug_Landsgemeindeplatz_Restaurant_Platzm%C3%BChle_16x9%2BR_8192x4608.jpg)。`assets/photo/` 下由它缩放、派生的图片（包括深度图和遮罩）同样以 CC BY-SA 4.0 发布，见 [`assets/photo/LICENSE.txt`](assets/photo/LICENSE.txt)。
