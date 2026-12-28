# ultra_game

Vue 3 + Cesium 场景。

## 怪物群批量化（400 只 Idle）

`public/glb/monster.glb` 通过离线脚本预处理为 GPU 实例化资源：

```bash
npm run build:monster-swarm
```

脚本会：

- 去掉两个静态道具，合并 5 个蒙皮网格为 2 个材质 primitive；
- 用 meshoptimizer 减面（默认 `SIMPLIFY_RATIO=0.15`，约 6448 三角形/只）；
- 复制 8 套骨架，写入 `EXT_mesh_gpu_instancing`，每套 50 个实例，共 400 个；
- 输出 `public/glb/monster-swarm.glb` 和 `monster-swarm.json`。

## 改成 1 只，或修改数量

只保留 1 只怪物：

```bash
npm run build:monster-single
```

脚本会自动把骨架/动画组数降到 1（`Idle_0`），不需要再单独设置组数。它会覆盖
`public/glb/monster-swarm.glb` 和 `monster-swarm.json`；恢复 400 只就再运行一次
`npm run build:monster-swarm`。

任意数量可以用环境变量控制（PowerShell 示例）：

```powershell
$env:MONSTER_INSTANCE_COUNT = '50'
npm run build:monster-swarm
```

`MONSTER_PHASE_GROUPS` 默认是 8，但实际会取 `min(8, MONSTER_INSTANCE_COUNT)`，所以
1 只时自动是 1 组；实例数不足 8 也不会报错。

`src/components/Demo.vue` 加载生成的模型，并让动画从不同相位循环播放。

### 随机分布在地球上（默认）

`MONSTER_SWARM_CONFIG.spawnMode` 默认是 `'earth'`。**每次刷新页面**时，浏览器会给每个 GPU
实例重新生成独立的随机经纬度（WGS84 椭球面），所以 400 只的位置每次都不一样；模型仍然只有一个
`Cesium.Model` 和原来的 8 组骨架，没有拆成 400 个模型。

- 正常模式下，随机位置分布在整个地球，玩家所在城市附近大概率一只都没有。
- `http://localhost:5173/?monsterPreview=1` 会暂停玩家并飞到离 3D Tiles 最近的那只怪物。
- `http://localhost:5173/?monsterPreview=1&monsterSpawn=local` 可以回到旧的本地 400 只网格布局查看。
- 随机经纬度使用椭球面高度 0；之后启用真实地形时需要按地形高度采样，否则可能埋在地下。

全局位置的实例变换在浏览器里通过改写 GLB 的 `TRANSLATION`/`ROTATION` accessor 实现；实例位置相对
“离 3D Tiles 最近的那只”存储，因此那一只和预览点有最好的本地精度，远处实例会受 float32 精度限制。

缩放相关的入口：

- 怪物自身缩放：`Demo.vue` 里的 `MONSTER_SWARM_CONFIG.modelScale`（当前是 `10`）。在默认的
  earth 模式下它只乘实例的 `SCALE`，不会移动地球上的随机位置；`monsterSpawn=local` 调试模式会
  同时缩放本地网格间距（旧行为）。
- 每只怪物的基础高度：改 `scripts/build-monster-swarm.mjs` 里的 `TARGET_HEIGHT`（当前 `2` 米），
  实际高度还要再乘 `modelScale`。
- 玩家 Tiga 的缩放：`Demo.vue` 里的 `params.scale`（当前 `0.1`），同时会影响玩家胶囊和镜头距离。

注意：源模型根节点带 `0.01` 缩放；若保留该缩放，Cesium 1.148 对该蒙皮模型的渲染结果不可见。
批量版移除了根缩放，大小由实例的 `SCALE` 控制。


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

