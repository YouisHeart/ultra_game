<script setup>
import { onMounted, onUnmounted } from 'vue'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import { playerController } from 'cesium-player-controller'
import { createVolumetricClouds } from '../clouds/volumetricClouds'

// Cesium 静态资源路径（Workers/Assets/Widgets/ThirdParty 已放在 public 下）。
// index.html 已将其设为 './'；这里仅作组件被单独使用时的兜底。
window.CESIUM_BASE_URL = window.CESIUM_BASE_URL || import.meta.env.BASE_URL

let viewer = null
let player = null
let preUpdateHandler = null
let cloudSystem = null


const params = {
  mouseSensitivity: 5,
  scale: 0.1, // 玩家 Tiga 的模型缩放（同时影响玩家胶囊和镜头距离）
  gravity: -2400,
  jumpHeight: 900,
  playerSpeed: 300,
  flySpeed: 2100,
  playerAcceleration: 30,
  playerDeceleration: 30,
  timeScale: 1, // 模拟时间速度；模型缩放请改 scale 或 MONSTER_SWARM_CONFIG.modelScale
  minCamDistance: 50,
  maxCamDistance: 300,
  camLookAtHeightRatio: 0.7,
  enableSpringCamera: true,
  springCameraTime: 0.07,
  thirdMouseMode: 1,
  enableZoom: false,
  debug: false
}

// 离线数据配置（public/local-assets.json，可选）
async function loadLocalAssetsConfig() {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}local-assets.json`)
    if (!response.ok) {
      return {}
    }

    const text = await response.text()
    // Vite 开发服务器对不存在的路径会回退返回 index.html
    if (!text.trim().startsWith('{')) {
      return {}
    }

    return JSON.parse(text)
  } catch {
    return {}
  }
}



async function initCesium() {
  viewer = new Cesium.Viewer('cesiumContainer', {
    timeline: false,
    animation: false,
    infoBox: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    shouldAnimate: true,
    skyBox: false,

    skyBox: new Cesium.SkyBox({
      sources: {
        positiveX: "./Assets/Textures/starry/px.jpg",
        negativeX: "./Assets/Textures/starry/nx.jpg",
        positiveY: "./Assets/Textures/starry/ny.jpg",
        negativeY: "./Assets/Textures/starry/py.jpg",
        positiveZ: "./Assets/Textures/starry/nz.jpg",
        negativeZ: "./Assets/Textures/starry/pz.jpg",
      }
    }),
  })

  if (viewer.camera.frustum instanceof Cesium.PerspectiveFrustum) {
    viewer.camera.frustum.fov = Cesium.Math.toRadians(90)
  }

 

  viewer.clock.shouldAnimate = true
  viewer.scene.debugShowFramesPerSecond = true
  viewer.scene.postProcessStages.fxaa.enabled = true;

  if (viewer.cesiumWidget?.creditContainer) {
    viewer.cesiumWidget.creditContainer.style.display = 'none'
  }


  cloudSystem = createVolumetricClouds(viewer)

  const localConfig = await loadLocalAssetsConfig()

  const tilesetUrl =
    localConfig.tilesetUrl ||
    `${import.meta.env.BASE_URL}3dtiles/2/tileset.json`

  const tileset = await Cesium.Cesium3DTileset.fromUrl(tilesetUrl)
  tileset.shadows = Cesium.ShadowMode.RECEIVE_ONLY
  viewer.scene.primitives.add(tileset)

  const center = tileset.boundingSphere.center.clone()
  console.log('Tileset center:', center)

  // 整体往下挪一点，让建筑底部对齐
  const heightOffset = -15
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(
    center,
    undefined,
    new Cesium.Matrix4()
  )
  const newCenter = Cesium.Matrix4.multiplyByPoint(
    enu,
    new Cesium.Cartesian3(0, 0, heightOffset),
    new Cesium.Cartesian3()
  )
  const offset = Cesium.Cartesian3.subtract(
    newCenter,
    center,
    new Cesium.Cartesian3()
  )
  tileset.modelMatrix = Cesium.Matrix4.fromTranslation(
    offset,
    new Cesium.Matrix4()
  )

  // 玩家出生点：建筑旁边
  const playerEnu = Cesium.Transforms.eastNorthUpToFixedFrame(
    newCenter,
    undefined,
    new Cesium.Matrix4()
  )
  const initPos = Cesium.Matrix4.multiplyByPoint(
    playerEnu,
    new Cesium.Cartesian3(
      30, // East：向东 30 米
      0,  // North
      100 // Up
    ),
    new Cesium.Cartesian3()
  )

  await viewer.flyTo(tileset, { duration: 1 })

  player = new playerController()

  // 控制台查看动画状态切换，便于排查
  player.onAnimationChange = (name) => {
    console.log('当前动画状态:', name)
  }

  await player.init({
    viewer,
    initPos,
    mouseSensitivity: params.mouseSensitivity,
    minCamDistance: params.minCamDistance,
    maxCamDistance: params.maxCamDistance,
    camLookAtHeightRatio: params.camLookAtHeightRatio,
    thirdMouseMode: params.thirdMouseMode,
    enableZoom: params.enableZoom,
    enableOverShoulderView: false,
    enableSpringCamera: params.enableSpringCamera,
    springCameraTime: params.springCameraTime,
    timeScale: params.timeScale,

    playerModelConfig: {
      // 换成项目里实际存在的 Tiga.glb
      url: `${import.meta.env.BASE_URL}glb/Tiga.glb`,
      scale: params.scale,

      // 动画名必须和 Tiga.glb 里的完全一致（区分大小写）。
      // Tiga.glb 实际只有：dance_1 / dance_2 / flying / greeting / hit / idel / kick / running
      // 没有 walk、jump、flyIdle 等，先用已有动画代替：
      idleAnim: 'idel',          // 静止（模型里拼写就是 idel）
      walkAnim: 'running',       // 走路暂时用 running
      runAnim: 'running',        // 跑步
      jumpAnim: 'jump',        // 跳跃暂时用 flying
      flyAnim: 'flying',         // 飞行
      flyIdleAnim: 'flying',     // 悬停
      flyHoverForwardAnim: 'flying',
      flyHoverBackAnim: 'flying',
      flyHoverLeftAnim: 'flying',
      flyHoverRightAnim: 'flying',
      flyHoverUpAnim: 'flying',
      flyHoverDownAnim: 'flying',

      // 模型朝向校正（如果人物面朝的方向不对，调这两个值）
      rotateY: -Math.PI / 2,
      facingOffset: Math.PI / 2
    },

    staticCollider: [
      {
        type: 'streaming-terrain',
        level: 18,
        radius: 350,
        releaseRadius: 525,
        lookAheadSeconds: 1,
        fallbackDelayMs: 250,
        maxConcurrentRequests: 2,
        maxBuildsPerFrame: 1,
        maxActiveTiles: 48,
        maxCachedMeshes: 64,
        rebaseDistance: 10000
      }
    ]
  })

  player.setDebug(params.debug)
  player.setGravity(params.gravity)
  player.setJumpHeight(params.jumpHeight)
  player.setPlayerSpeed(params.playerSpeed)
  player.setPlayerFlySpeed(params.flySpeed)
  player.playerAcceleration = params.playerAcceleration
  player.playerDeceleration = params.playerDeceleration
  player.timeScale = params.timeScale

  // 第一人称时隐藏自己的人物模型
  player.onViewChange = (isFirstPerson) => {
    const model = player.getPlayerModel()
    if (model) {
      model.show = !isFirstPerson
    }
  }

  console.log('玩家模型当前动画状态:', player.getCurrentPlayerAnimationName())

  const cameraOffset = new Cesium.HeadingPitchRange(
    0,
    Cesium.Math.toRadians(-15),
    15
  )

  viewer.camera.flyToBoundingSphere(
    new Cesium.BoundingSphere(initPos, 1),
    {
      duration: 2,
      offset: cameraOffset
    }
  )

  preUpdateHandler = () => {
    player.update()
  }

  viewer.scene.preUpdate.addEventListener(preUpdateHandler)


}

onMounted(() => {
  initCesium().catch((error) => {
    console.error('Cesium 初始化失败:', error)
  })
})

onUnmounted(() => {
  if (viewer && preUpdateHandler) {
    viewer.scene.preUpdate.removeEventListener(preUpdateHandler)
    preUpdateHandler = null;
  }
  player = null
 
  if (viewer) {
    viewer.destroy()
    viewer = null
  }
})
</script>

<template>
  <div id="cesiumContainer"></div>
</template>

<style scoped>
#cesiumContainer {
  width: 100%;
  height: 100vh;
  overflow: hidden;
}
</style>
