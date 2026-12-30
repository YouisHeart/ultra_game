# ultra_game

基于 Vue 3、Vite 与 CesiumJS 的可交互三维场景项目。项目把地球尺度场景、第三人称角色控制、glTF / 3D Tiles 资源、基于光线步进的体积云后处理，以及一套 GPU 实例化怪物群构建工具整合在同一个前端工程中。

![第三人称角色、农场建筑与体积云](public/docs/images/Snipaste_2026-12-30_17-42-01.png)

> 当前版本定位为**场景演示与技术验证**：重点在渲染、角色控制与资源管线，尚未实现战斗、任务、存档等完整游戏系统。主入口展示农场场景与角色，其他能力可以按需切换或接入。

## 功能概览

| 模块 | 说明 | 主要位置 |
| --- | --- | --- |
| 主场景 | 地球环境、农场 glTF 模型、`Tiga` 角色、光照与阴影 | `src/components/Demo.vue` |
| 角色控制 | 第三人称移动、跳跃、飞行、第一/第三人称切换、动画状态切换与碰撞 | `cesium-player-controller` |
| 体积云 | 可交互调节的 raymarching 体积云后处理，带 4 个预设 | `src/clouds/` |
| 3D Tiles 备选场景 | 加载本地 3D Tiles，并使用流式地形碰撞 | `src/components/Demo_for_json.vue` |
| 怪物群工具链 | 将源怪物模型抽稀、合并并生成 400 实例的 GPU 实例化 GLB | `scripts/`、`src/monsters/` |

## 快速开始

### 环境要求

- Node.js `^20.19.0` 或 `>=22.12.0`（由 Vite 8 的运行要求决定）
- npm（项目使用 `package-lock.json` 锁定依赖）

本仓库开发环境验证版本：Node.js 22.17.1、npm 10.9.2。

### 安装与运行

```bash
cd ultra_game
npm install
npm run dev
```

打开终端中 Vite 输出的地址，默认是 <http://localhost:5173/>。

常用命令：

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动 Vite 开发服务器 |
| `npm run build` | 构建生产包到 `dist/` |
| `npm run preview` | 本地预览生产构建 |
| `npm run build:monster-swarm` | 重新生成 400 只怪物的实例化资源 |
| `npm run build:monster-single` | 生成单只怪物资源，并覆盖怪物群输出文件 |

> 首次进入场景需要加载约 21 MB 的角色模型和约 43 MB 的农场模型，浏览器缓存建立前加载会稍慢。体积云和怪物群也会占用较多显存与 GPU 时间，建议在具备独立显卡或较强集成显卡的设备上运行。

## 效果预览

| 建筑近景 | 高空俯瞰 |
| --- | --- |
| ![角色站在农场建筑旁](public/docs/images/Snipaste_2026-12-30_17-39-11.png) | ![从高处俯瞰角色、建筑与周围场景](public/docs/images/Snipaste_2026-12-30_17-40-32.png) |

## 操作说明

角色由 `cesium-player-controller` 驱动，默认键位如下：

| 操作 | 按键 / 输入 | 说明 |
| --- | --- | --- |
| 前进 / 后退 | `W` / `S` 或 `↑` / `↓` | 相对角色当前朝向移动 |
| 左移 / 右移 | `A` / `D` 或 `←` / `→` | 水平移动 |
| 冲刺 | `Shift` | 提高移动速度 |
| 跳跃 | `Space` | 地面跳跃；飞行模式下用于上升 |
| 切换飞行 | `F` | 在步行与飞行移动方式之间切换 |
| 切换视角 | `V` | 第一人称 / 第三人称；第一人称时隐藏角色模型 |
| 控制视角 | 鼠标移动 / 拖拽 | 改变观察方向 |
| 上下车 | `E` | 控制器预留的能力；当前主场景没有加载车辆，因此不会生效 |

当前配置中 `enableZoom: false`，鼠标滚轮不会缩放镜头。角色动画状态变化会输出到浏览器控制台，便于排查动画名称和状态切换问题。

## 主场景说明

`src/App.vue` 默认挂载 `Demo.vue`。初始化流程位于 `Demo.vue` 的 `initCesium()`：

1. 创建 Cesium `Viewer`，关闭时间轴、动画、搜索、图层选择等默认控件，并设置 90° 的透视视场角。
2. 加载农场模型 `public/glb/farm02.glb`，放在经度 `139.7967°`、纬度 `35.7148°`、高度 `20 m` 的位置，缩放倍率为 `2`。
3. 以农场建筑为参照，在局部 ENU 坐标系中寻找出生点，避免角色出生在建筑内部。
4. 初始化 `playerController`，为角色配置 `Tiga.glb`、胶囊碰撞体、动画映射和方向校正。
5. 添加静态碰撞源：农场模型本身，以及覆盖农场周围约 `±0.01°` 范围的地形碰撞矩形。
6. 设置玩家速度、重力、跳跃高度、飞行速度与时间缩放。
7. 注册 `viewer.scene.preUpdate` 回调，每帧调用 `player.update()`。
8. 通过 `viewer.scene.preUpdate` 同步体积云的风场与太阳方向。

主场景同时启用了 `SunLight` 太阳光、FXAA 抗锯齿，以及自定义星空天空盒。代码中没有显式配置远程影像服务；`public/Assets`、`public/Workers`、`public/Widgets`、`public/ThirdParty` 为 Cesium 运行时资源目录。

### 常用场景参数

参数集中定义在 `Demo.vue` 的 `params` 对象中：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `mouseSensitivity` | `5` | 鼠标灵敏度 |
| `scale` | `0.1` | 角色模型缩放，同时会影响胶囊体和镜头距离 |
| `gravity` | `-2400` | 重力基准值，会随角色缩放 |
| `jumpHeight` | `900` | 跳跃高度基准值 |
| `playerSpeed` | `300` | 步行速度基准值 |
| `flySpeed` | `2100` | 飞行速度基准值 |
| `minCamDistance` / `maxCamDistance` | `50` / `300` | 第三人称镜头距离范围 |
| `timeScale` | `1` | 模拟时间速度 |
| `debug` | `false` | 显示碰撞体等调试信息 |

调整出生点时，优先修改 `Matrix4.multiplyByPoint(farmEnu, new Cartesian3(East, North, Up))` 中的三个偏移值。`Up` 还叠加了角色胶囊中心到脚底的距离，改动角色缩放后需要重新校准。

## 体积云系统

体积云由 `src/clouds/volumetricClouds.js` 与 `volumetricClouds.glsl` 实现，是一套叠加在 Cesium 场景上的 `PostProcessStage`：

- 启动时程序化生成 `64 × 64 × 64` 的 RGBA 3D 噪声纹理，四个通道分别使用周期 4 / 8 / 16 / 32 的三线性值噪声，在 shader 中组合成 fbm。
- 在片元着色器中沿视线进行主光线步进，采样云层密度；命中云层后向太阳方向做光照步进，近似直接光、多次散射与相位函数。
- 使用深度纹理把云限制在地形和建筑之后，并对远距离云层做淡出，避免步长过大产生条纹。
- 支持风场平移、云层演化、抖动去噪、太阳方位与高度角调节。
- 使用 `PostProcessStage` 的低分辨率纹理渲染（默认 `resolutionScale: 0.75`）换取性能。

主要默认参数：

| 参数 | 默认值 | 含义 |
| --- | --- | --- |
| `coverage` | `0.45` | 云量覆盖比例 |
| `density` | `0.008` | 云层密度 |
| `baseHeight` | `1300` | 云底高度（米） |
| `thickness` | `3600` | 云层厚度（米） |
| `scale` | `8500` | 云团尺度（米） |
| `detailStrength` / `detailScale` | `0.4` / `1600` | 细节侵蚀强度与尺度 |
| `viewDistance` | `80000` | 最远渲染距离（米） |
| `primarySteps` / `lightSteps` | `48` / `4` | 主采样与光照采样步数 |
| `windSpeed` / `windAngle` | `96` / `35` | 风速与风向 |
| `sunIntensity` | `1.2` | 太阳光强度 |
| `sunElevation` / `sunAzimuth` | `35` / `135` | 太阳高度角与方位角 |
| `resolutionScale` | `0.75` | 云层渲染分辨率比例 |

运行时会在页面右上角创建一个 `lil-gui` 面板，包含“云层形态”“采样与性能”“光照与散射”“风与时间”“预设”等分组，以及薄云、积云（默认）、厚云、高空云四个预设。

![体积云调试面板](public/docs/images/Snipaste_2026-12-30_17-40-00.png)

性能不足时，优先降低 `resolutionScale`、`primarySteps` 和 `viewDistance`；如果只需要观察场景，可以在面板中关闭“启用体积云”。

## 3D Tiles 备选场景

`src/components/Demo_for_json.vue` 是另一套场景实现，但**当前没有被 `App.vue` 引用**。它展示的是 3D Tiles 与角色的组合：

1. 读取 `public/local-assets.json`（文件不存在或内容不是 JSON 时会自动回退到空配置）。
2. 从 `tilesetUrl` 字段加载 3D Tiles，未配置时使用 `public/3dtiles/2/tileset.json`。
3. 将 tileset 整体下移 `15 m`，让建筑底部与地面更贴合。
4. 在 tileset 包围球中心附近放置玩家出生点。
5. 使用 `streaming-terrain` 类型的静态碰撞源，按需加载玩家周围的地形瓦片，并为角色生成流式碰撞体。

`public/local-assets.json` 当前内容：

```json
{
  "imageryUrl": "",
  "maximumLevel": 18,
  "terrainUrl": "",
  "tilesetUrl": ""
}
```

需要说明的是，当前组件只实际读取 `tilesetUrl`，其余字段为后续接入自定义影像、地形和层级限制预留。

如需体验，把 `src/App.vue` 的引入改为：

```js
import Demo from './components/Demo_for_json.vue'
```

`Demo_for_json.vue` 与 `Demo.vue` 都使用 `#cesiumContainer`，同一时间只应挂载其中一个。

## 怪物群工具链

项目附带了一套把单个高面数怪物转换成 GPU 实例化群体资源的构建脚本。源资源 `public/glb/monster.glb` 每只约 4.3 万三角面、携带蒙皮和 Idle 动画；直接加载 400 个独立 Cesium 模型的开销过高，因此脚本会：

1. 移除场景中不需要的静态道具；
2. 按材质合并蒙皮 primitive；
3. 使用 `meshoptimizer` 抽稀网格，同时保留蒙皮权重；
4. 复制骨架并生成多组相位错开的动画片段，让实例之间呈现不同的动作相位；
5. 通过 `EXT_mesh_gpu_instancing` 写入实例平移、旋转与缩放；
6. 输出 `public/glb/monster-swarm.glb` 与 `public/glb/monster-swarm.json`。

当前清单记录的默认结果是：400 个实例、8 个动画组（每组 50 个）、单实例约 6448 个三角面（源模型约 43006 个），目标高度 2 米，实例按 20 × 20 网格排列，默认间距 2.5 米。

```bash
# 生成 400 只怪物的实例化资源
npm run build:monster-swarm

# 只生成 1 只，输出会覆盖 monster-swarm.glb
npm run build:monster-single

# 自定义实例数和抽稀比例
MONSTER_INSTANCE_COUNT=200 SIMPLIFY_RATIO=0.2 npm run build:monster-swarm
```

在 Windows PowerShell 中，环境变量写法需要改为：

```powershell
$env:MONSTER_INSTANCE_COUNT = "200"
$env:SIMPLIFY_RATIO = "0.2"
npm run build:monster-swarm
```

可用的构建变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MONSTER_INSTANCE_COUNT` | `400` | 实例总数 |
| `MONSTER_PHASE_GROUPS` | `8` | 骨架 / 动画相位组数，不会超过实例总数 |
| `SIMPLIFY_RATIO` | `0.15` | 抽稀比例，取值 `(0, 1]` |
| `SIMPLIFY_TARGET_ERROR` | `0.02` | `meshoptimizer` 的目标误差 |

构建完成后，`src/monsters/randomEarthInstances.js` 中的 `prepareMonsterModel()` 可以在运行时进一步处理资源：

- `mode: 'earth'`：为每个实例随机生成地球表面点位（纬度按等面积分布），将实例朝向对齐到当地 ENU 坐标系并随机偏航。
- 以距离 `referencePoint` 最近的实例为模型原点，保证预览目标拥有完整的局部精度。
- 返回可用的 Blob URL、实例数量、原点坐标和 `revoke()` 清理函数。
- `mode: 'local'`：保留构建时写好的网格布局，按 `scale` 同时缩放实例位置和个体大小。

> 当前主场景 `Demo.vue` 尚未引用 `prepareMonsterModel()`，因此默认页面不会渲染怪物群。要启用它，需要把生成的 GLB 作为 Cesium 模型或自定义 primitive 加入场景，并处理实例更新与资源释放。

## 项目结构

```text
ultra_game/
├─ public/
│  ├─ Assets/                # Cesium 与场景静态贴图
│  ├─ Workers/               # Cesium Web Worker 脚本
│  ├─ Widgets/               # Cesium 控件样式与图片
│  ├─ ThirdParty/            # Draco、basis 等第三方运行时
│  ├─ glb/                   # Tiga、农场、怪物及怪物群清单
│  ├─ 3dtiles/2/             # 备选 3D Tiles 场景
│  ├─ docs/images/           # README 配图
│  └─ local-assets.json      # 3D Tiles 场景配置
├─ scripts/
│  ├─ build-monster-swarm.mjs
│  └─ build-monster-single.mjs
├─ src/
│  ├─ components/
│  │  ├─ Demo.vue            # 当前主场景
│  │  └─ Demo_for_json.vue   # 3D Tiles 备选场景
│  ├─ clouds/
│  │  ├─ volumetricClouds.js
│  │  └─ volumetricClouds.glsl
│  ├─ monsters/
│  │  └─ randomEarthInstances.js
│  ├─ App.vue
│  ├─ main.js
│  └─ style.css
├─ index.html
├─ package.json
├─ vite.config.js
└─ README.md
```

## 技术栈

| 技术 | 版本 | 用途 |
| --- | --- | --- |
| Vue | `^3.5.48` | 组件与生命周期管理 |
| Vite | `^8.4.5` | 开发服务器与生产构建 |
| CesiumJS | `^1.148.1` | 地球渲染、场景、模型、后处理 |
| cesium-player-controller | `^0.2.1` | 角色胶囊体、相机、动画与输入 |
| Rapier 3D（compat） | `^0.14.0` | 角色控制器使用的物理引擎 |
| lil-gui | `^0.21.0` | 体积云运行时调试面板 |
| meshoptimizer | `^1.3.0` | 怪物网格抽稀 |

`package.json` 中还包含 Element Plus、Pinia、Vue Router、`@vueuse/core` 等依赖，当前入口尚未使用，可视为后续 UI、状态管理和多场景路由的预留。

## 开发与部署注意事项

- 不要直接用 `file://` 打开 `index.html`。请通过 Vite 开发服务器或任意静态 HTTP 服务器访问，否则模型请求、Web Worker 与 module 脚本会失败。
- Cesium 运行时资源通过 `window.CESIUM_BASE_URL = '/'` 指向站点根目录；角色与场景模型则使用 `import.meta.env.BASE_URL` 拼接。若要部署到子路径，需要同时调整 `CESIUM_BASE_URL`、静态资源目录和服务器 rewrite。
- `public/glb/farm02.glb`、`Tiga.glb` 和 3D Tiles 资源体积较大，正式部署时建议开启 gzip / brotli，并配置长期缓存。
- 体积云面板与视图绑定在 Cesium Viewer 上。`Demo.vue` 卸载时会移除 `preUpdate` 监听并销毁 Viewer，但当前没有调用 `cloudSystem.destroy()`；如果频繁挂载 / 卸载组件或使用热更新，建议补上该调用，以销毁 GUI 与噪声纹理。
- 主场景的碰撞范围只覆盖农场模型和周边矩形地形。如果需要大范围自由探索，应改用 `Demo_for_json.vue` 中的 `streaming-terrain`，或为更大范围提供碰撞体。
- 角色动画名称必须与 GLB 中的剪辑名完全一致。当前 `Tiga.glb` 使用了 `idel`（原模型拼写）、`running`、`jump`、`flying` 等名称；如果替换模型后出现动画找不到的报错，请同步修改 `playerModelConfig`。代码注释中列出的可用动画不包含 `jump`，若实际资源缺少该剪辑，可将 `jumpAnim` 暂时改为 `flying`。

## 常见问题

**页面空白或模型 404**

打开浏览器控制台和 Network 面板，确认 `public/glb`、`public/Assets`、`public/Workers` 等目录可访问，并确认开发服务器从项目根目录启动。生产部署时检查 `CESIUM_BASE_URL` 与模型 URL 前缀。

**角色出生在高空、地下或建筑中**

检查 `Demo.vue` 中的 `initPos` 计算。农场模型缩放、模型原点和胶囊体离地高度都会影响出生点。打开 `params.debug = true` 可以观察碰撞体和角色胶囊位置。

**画面帧率偏低**

体积云是主要的 GPU 开销。尝试降低 `resolutionScale`、`primarySteps`、`lightSteps` 和 `viewDistance`，或在调试面板关闭体积云。模型加载完成后如果仍卡顿，检查是否误加载了 400 只怪物资源。

**看不到怪物群**

当前主场景没有接入怪物群。先运行 `npm run build:monster-swarm` 生成 `public/glb/monster-swarm.glb`，再在代码中加载并调用 `prepareMonsterModel()`。另外，`build:monster-single` 会覆盖同一个输出文件。

**3D Tiles 场景没有加载**

确认 `App.vue` 引入的是 `Demo_for_json.vue`，检查 `public/3dtiles/2/tileset.json` 是否存在，以及 `local-assets.json` 中的 `tilesetUrl` 是否为空或拼写正确。数据量较大时，给浏览器留出足够的加载时间。

**体积云面板在热更新后重复出现**

这通常是组件卸载时没有清理 GUI 导致的。按“开发与部署注意事项”在 `onUnmounted` 中调用 `cloudSystem.destroy()`，然后刷新页面。

## 已知限制

- 当前没有完整的游戏循环、交互事件、战斗、任务、背包或存档系统。
- 主场景加载的是本地 glTF 场景；没有内置在线地图影像或地形服务配置。
- 体积云依赖浮点纹理与较高的 GPU 性能，低端设备体验会明显下降。
- `Demo.vue` 与 `Demo_for_json.vue` 共享大量初始化逻辑，后续多场景扩展时适合抽成公共组合式函数。
- 怪物群构建脚本生成的是带骨骼动画的实例化 GLB，但尚未接入场景驱动、实例更新和销毁流程。

## 第三方资源与许可

仓库中的 `Tiga.glb`、`farm.glb`、`farm02.glb`、`monster.glb`、`public/3dtiles/` 以及各类贴图属于第三方素材，其版权与使用许可由各自原作者或提供方决定，不因本仓库的代码许可证而自动获得授权。对外分发、商用或二次修改前，请分别确认这些模型、贴图和 3D Tiles 的许可条款。

如果项目中使用了 Cesium ion、在线影像、地形或其他数据服务，请同时遵守 CesiumJS 与对应数据提供方的署名和使用要求；主场景为了保持界面简洁隐藏了默认 Cesium 控件，正式发布前应补全必要的版权信息。

## License

Copyright (c) 2026 高晨建

This project is licensed under the PolyForm Noncommercial License 1.0.0.

允许：
- 个人学习和研究
- 非商业性质的使用
- 非商业性质的修改和二次开发

禁止：
- 未经授权的商业使用
- 未经授权的商业部署
- 将本项目或其衍生作品用于收费销售
- 未经授权将本项目集成到商业产品中

For commercial licensing, please contact the copyright owner.

See the [LICENSE](./LICENSE) file for details.

