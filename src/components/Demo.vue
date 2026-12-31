<script setup>
import { onMounted, onUnmounted } from 'vue'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import {
  Cartesian3, PerspectiveFrustum, Viewer, Math as CMath,
  Transforms, Matrix4, Model, ShadowMode, Ion,
} from "cesium";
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

  terrain: Cesium.Terrain.fromWorldTerrain({
    requestWaterMask: true, // 添加水纹
    requestVertexNormals: true // 添加光照效果
  }),


  viewer.scene.light = new Cesium.SunLight({
    color: Cesium.Color.fromCssColorString('#FFE0A3'),
    intensity: 8.0
  })
  viewer.clock.shouldAnimate = true;
  viewer.scene.debugShowFramesPerSecond = false;
  viewer.scene.postProcessStages.fxaa.enabled = true;

  if (viewer.cesiumWidget?.creditContainer) {
    viewer.cesiumWidget.creditContainer.style.display = 'none'
  }


  cloudSystem = createVolumetricClouds(viewer)


  const modelLon = 139.7967;
  const modelLat = 35.7148;
  const modelHeight = 20;
  const position = Cartesian3.fromDegrees(modelLon, modelLat, modelHeight);
  // 人物驾驶状态
  let isDriving = false

  // 驾驶时的人物额外旋转角度
  const drivingRotation = Cesium.Math.toRadians(90)

  // 以摆放点为原点的本地 ENU 坐标系矩阵
  const modelMatrix = Transforms.eastNorthUpToFixedFrame(position, undefined, new Matrix4());
  const model = await Model.fromGltfAsync({
    url: `${import.meta.env.BASE_URL}glb/farm02.glb`,
    modelMatrix,
    shadows: ShadowMode.RECEIVE_ONLY,
    scale: 2,
  });
  viewer.scene.primitives.add(model);

  // 注意：Cartesian3 的三个参数是 ECEF 下的 x/y/z，第三个参数不是海拔高度。
  // 旧的 (-3959754.3178, 3346615.4376, 3902553.1217) 换算后约在
  // 经度 139.797°、纬度 37.152°、椭球高 118798m，而 farm 在纬度 35.7148°，
  // 所以人物一开始会出现在一百多公里高空。
  //
  // 和 Demo_for_json.vue 一样，以模型摆放点 position 为原点做本地 ENU 偏移（米）：
  //   East/North (-40, 159) 选在 farm 建筑旁的空地，避免出生在建筑里；
  //   33.5m 是 farm.glb 在 scale=2 时该处地面相对模型原点的高度（按当前模型实测）；
  //   110 * params.scale 是玩家胶囊中心到脚底的距离（库默认 180/40 换算），
  //   再留 1m 余量，出生后人物会自然落地。
  const farmEnu = Transforms.eastNorthUpToFixedFrame(
    position,
    undefined,
    new Matrix4()
  )
  const initPos = Matrix4.multiplyByPoint(
    farmEnu,
    new Cartesian3(
      -40,                            // East
      159,                            // North
      108.5 + 110 * params.scale + 1   // Up：地面 + 胶囊中心离地高度 + 余量
    ),
    new Cartesian3()
  )

  player = new playerController()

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
      drivingAnim: "driving", 


      gravity: -2400,     // 重力基准值，会按 scale 缩放
      jumpHeight: 600,    // 跳跃高度基准值，会按 scale 缩放
      speed: 300,         // 移动速度基准值，会按 scale 缩放
      flySpeed: 2100,     // 飞行速度基准值，会按 scale 缩放

      // 模型朝向校正（如果人物面朝的方向不对，调这两个值）
      rotateY: -Math.PI / 2,
      facingOffset: Math.PI / 2
    },

    staticCollider: [
      // glTF 模型碰撞
      {
        type: "gltf",
        url: `${import.meta.env.BASE_URL}glb/farm02.glb`,
        // 模型旋转（cesium加载glb时会默认将Y-up转换成Z-up，在这里额外加上旋转对齐cesium的默认转换）
        rotation: {
          heading: -90,
          pitch: 0,
          roll: 90,
        },
        position,
        scale: 2,
      },
      // 地形兜底
      {
        type: "streaming-terrain",
        level: 16,
        radius: 350,
        releaseRadius: 525,
        lookAheadSeconds: 1,
        fallbackDelayMs: 250,
        maxConcurrentRequests: 2,
        maxBuildsPerFrame: 1,
        maxActiveTiles: 48,
        maxCachedMeshes: 64,
        rebaseDistance: 10_000,
      },
    ],

    isShowMobileControls: true,    // 移动端是否显示虚拟控制 UI
    mobileControls: {              // 移动端按钮显隐与样式（默认全部显示）
      joystick: true,             // 是否显示摇杆，默认 true
      jump: {                     // true 显示；对象可自定义布局和图片
        icon: "./jump.svg",
        // brakeIcon: "/brake.svg",
        right: 24,
        bottom: 32,
        size: 64,
      },
      fly: true,                  // 是否显示飞行按钮，默认 true
      view: true,                 // 是否显示视角按钮，默认 true
      vehicle: true,
    },
  })

  const vehicleEnu = Transforms.eastNorthUpToFixedFrame(position, undefined, new Matrix4())
  const vehicleInitPos = Matrix4.multiplyByPoint(
    vehicleEnu,
    new Cartesian3(-170, 140, 105 + 2),
    new Cartesian3()
  )
  // 车辆控制
  await player.loadVehicleModel({
    url: "./glb/sedan.glb",
    position: Cartesian3.clone(vehicleInitPos),

    wheelsNames: ["Wheel_LF", "Wheel_RF", "Wheel_LR", "Wheel_RR"],

    // 驾驶位位置
    driverSeatPosition: new Cartesian3(-0.19, 0.8, 0.54),

    // 驾驶位水平旋转90度
    driverSeatRotation: Cesium.Math.toRadians(90),

    scale: 10,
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
