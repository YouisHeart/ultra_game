import * as Cesium from 'cesium'
import { GUI } from 'lil-gui'
import fragmentShader from './volumetricClouds.glsl?raw'

const NOISE_SIZE = 64

/**
 * 生成一张可平铺的 3D 噪声纹理。
 * R/G/B/A 四个通道分别是周期 4/8/16/32 的三线性值噪声，
 * shader 里按 0.5/0.25/0.125/0.0625 混合就是 fbm。
 */
function buildNoiseVolume(size = NOISE_SIZE) {
  const channels = [
    { period: 4, seed: 1337 },
    { period: 8, seed: 4242 },
    { period: 16, seed: 9001 },
    { period: 32, seed: 27182 }
  ]
  const data = new Uint8Array(size * size * size * 4)
  const smooth = (t) => t * t * (3 - 2 * t)

  for (let c = 0; c < channels.length; c++) {
    const { period, seed } = channels[c]
    const lattice = new Float32Array(period * period * period)
    let s = seed >>> 0
    for (let i = 0; i < lattice.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0
      lattice[i] = s / 4294967296
    }

    const at = (x, y, z) => {
      const xx = ((x % period) + period) % period
      const yy = ((y % period) + period) % period
      const zz = ((z % period) + period) % period
      return lattice[(zz * period + yy) * period + xx]
    }

    for (let z = 0; z < size; z++) {
      const fz = (z / size) * period
      const z0 = Math.floor(fz)
      const tz = smooth(fz - z0)

      for (let y = 0; y < size; y++) {
        const fy = (y / size) * period
        const y0 = Math.floor(fy)
        const ty = smooth(fy - y0)

        for (let x = 0; x < size; x++) {
          const fx = (x / size) * period
          const x0 = Math.floor(fx)
          const tx = smooth(fx - x0)
          const x1 = x0 + 1
          const y1 = y0 + 1
          const z1 = z0 + 1

          const c000 = at(x0, y0, z0)
          const c100 = at(x1, y0, z0)
          const c010 = at(x0, y1, z0)
          const c110 = at(x1, y1, z0)
          const c001 = at(x0, y0, z1)
          const c101 = at(x1, y0, z1)
          const c011 = at(x0, y1, z1)
          const c111 = at(x1, y1, z1)

          const nx00 = c000 + (c100 - c000) * tx
          const nx10 = c010 + (c110 - c010) * tx
          const nx01 = c001 + (c101 - c001) * tx
          const nx11 = c011 + (c111 - c011) * tx
          const ny0 = nx00 + (nx10 - nx00) * ty
          const ny1 = nx01 + (nx11 - nx01) * ty
          const value = ny0 + (ny1 - ny0) * tz

          const index = ((z * size + y) * size + x) * 4 + c
          data[index] = Math.round(value * 255)
        }
      }
    }
  }

  return data
}

function createNoiseTexture(viewer) {
  const size = NOISE_SIZE
  const data = buildNoiseVolume(size)

  return new Cesium.Texture3D({
    context: viewer.scene.context,
    width: size,
    height: size,
    depth: size,
    source: {
      width: size,
      height: size,
      depth: size,
      arrayBufferView: data
    },
    pixelFormat: Cesium.PixelFormat.RGBA,
    pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
    flipY: false,
    skipColorSpaceConversion: true,
    sampler: new Cesium.Sampler({
      wrapS: Cesium.TextureWrap.REPEAT,
      wrapT: Cesium.TextureWrap.REPEAT,
      wrapR: Cesium.TextureWrap.REPEAT,
      minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
      magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
    })
  })
}

const DEFAULTS = {
  enabled: true,

  // 默认薄云
  coverage: 0.34,
  density: 0.006,
  baseHeight: 1600,
  thickness: 2200,
  scale: 12000,
  detailStrength: 0.28,
  detailScale: 1800,

  windSpeed: 96,
  windAngle: 35,
  evolutionSpeed: 1.0,
  viewDistance: 80000,
  primarySteps: 48,
  lightSteps: 4,
  absorption: 0.15,
  sunIntensity: 1.2,
  ambient: 0.35,
  phaseG: 0.65,
  phaseStrength: 0.35,
  sunElevation: 35,
  sunAzimuth: 135,
  jitter: 1.0,
  resolutionScale: 0.75,
  sunColor: '#fff1dc',
  skyColor: '#fff',
  debug: false
}

const PRESETS = {
  thin: {
    coverage: 0.34,
    density: 0.006,
    baseHeight: 1600,
    thickness: 2200,
    scale: 12000,
    detailStrength: 0.28,
    detailScale: 1800
  },
  cumulus: {
    coverage: 0.45,
    density: 0.008,
    baseHeight: 1300,
    thickness: 3600,
    scale: 8500,
    detailStrength: 0.4,
    detailScale: 1600
  },
  thick: {
    coverage: 0.72,
    density: 0.012,
    baseHeight: 1100,
    thickness: 5200,
    scale: 9000,
    detailStrength: 0.35,
    detailScale: 1800
  },
  high: {
    coverage: 0.42,
    density: 0.006,
    baseHeight: 4500,
    thickness: 2500,
    scale: 16000,
    detailStrength: 0.45,
    detailScale: 1200
  }
}
function setVec3FromHex(target, hex) {
  const c = Cesium.Color.fromCssColorString(hex)
  target.x = c.red
  target.y = c.green
  target.z = c.blue
}

export function createVolumetricClouds(viewer) {
  const state = { ...DEFAULTS }
  const noiseTexture = createNoiseTexture(viewer)

  const windOffset = new Cesium.Cartesian3(0, 0, 0)
  const sunDirection = new Cesium.Cartesian3(0, 0, 1)
  const sunColor = new Cesium.Cartesian3()
  const skyColor = new Cesium.Cartesian3()
  setVec3FromHex(sunColor, state.sunColor)
  setVec3FromHex(skyColor, state.skyColor)

  let time = 0
  let lastFrameTime = performance.now()

  const enuMatrix = new Cesium.Matrix3()
  const enuMatrix4 = new Cesium.Matrix4()
  const localSun = new Cesium.Cartesian3()

  function updateSunDirection() {
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(
      viewer.camera.positionWC,
      undefined,
      enuMatrix4
    )
    Cesium.Matrix4.getMatrix3(enu, enuMatrix)

    const elevation = Cesium.Math.toRadians(state.sunElevation)
    const azimuth = Cesium.Math.toRadians(state.sunAzimuth)
    const cosElevation = Math.cos(elevation)
    localSun.x = cosElevation * Math.sin(azimuth)
    localSun.y = cosElevation * Math.cos(azimuth)
    localSun.z = Math.sin(elevation)

    Cesium.Matrix3.multiplyByVector(enuMatrix, localSun, sunDirection)
    Cesium.Cartesian3.normalize(sunDirection, sunDirection)
  }

  updateSunDirection()

  const createUniforms = () => ({
    uNoiseTexture: () => noiseTexture,
    uTime: () => time,
    uWindOffset: () => windOffset,
    uCoverage: () => state.coverage,
    uDensity: () => state.density,
    uBaseHeight: () => state.baseHeight,
    uThickness: () => state.thickness,
    uScale: () => state.scale,
    uDetailStrength: () => state.detailStrength,
    uDetailScale: () => state.detailScale,
    uAbsorption: () => state.absorption,
    uSunIntensity: () => state.sunIntensity,
    uAmbient: () => state.ambient,
    uPhaseG: () => state.phaseG,
    uPhaseStrength: () => state.phaseStrength,
    uJitter: () => state.jitter,
    uSunColor: () => sunColor,
    uSkyColor: () => skyColor,
    uSunDir: () => sunDirection,
    uViewDistance: () => state.viewDistance,
    uPrimarySteps: () => state.primarySteps,
    uLightSteps: () => state.lightSteps,
    uDebug: () => state.debug
  })

  function createStage() {
    const stage = new Cesium.PostProcessStage({
      name: 'volumetric-clouds',
      fragmentShader,
      uniforms: createUniforms(),
      textureScale: state.resolutionScale,
      sampleMode: Cesium.PostProcessStageSampleMode.LINEAR
    })
    stage.enabled = state.enabled
    return stage
  }

  let stage = createStage()
  viewer.scene.postProcessStages.add(stage)

  function rebuildStage() {
    if (stage) {
      viewer.scene.postProcessStages.remove(stage)
    }
    stage = createStage()
    viewer.scene.postProcessStages.add(stage)
  }

  const onPreUpdate = () => {
    const now = performance.now()
    const dt = Math.min((now - lastFrameTime) / 1000, 0.1)
    lastFrameTime = now

    time += dt * state.evolutionSpeed

    const angle = Cesium.Math.toRadians(state.windAngle)
    windOffset.x += Math.cos(angle) * state.windSpeed * dt
    windOffset.y += Math.sin(angle) * state.windSpeed * dt

    updateSunDirection()
  }
  viewer.scene.preUpdate.addEventListener(onPreUpdate)

  const gui = new GUI({ title: '体积云调试', width: 320 })
  gui.domElement.style.zIndex = '10000'
  // 避免在 GUI 里输入/按键时触发玩家控制器移动
  gui.domElement.addEventListener('keydown', (e) => e.stopPropagation())
  gui.domElement.addEventListener('keyup', (e) => e.stopPropagation())

  gui.add(state, 'enabled').name('启用体积云').onChange((value) => {
    stage.enabled = value
  })

  const shapeFolder = gui.addFolder('云层形态')
  shapeFolder.add(state, 'coverage', 0, 1, 0.01).name('云量 coverage')
  shapeFolder.add(state, 'density', 0.001, 0.05, 0.001).name('密度 density')
  shapeFolder.add(state, 'baseHeight', 100, 8000, 10).name('云底高度 (m)')
  shapeFolder.add(state, 'thickness', 300, 8000, 50).name('云层厚度 (m)')
  shapeFolder.add(state, 'scale', 3000, 30000, 100).name('云团尺度 (m)')
  shapeFolder.add(state, 'detailStrength', 0, 1, 0.01).name('细节侵蚀')
  shapeFolder.add(state, 'detailScale', 500, 6000, 50).name('细节尺度 (m)')

  const qualityFolder = gui.addFolder('采样与性能')
  qualityFolder.add(state, 'viewDistance', 5000, 150000, 1000).name('视距 (m)')
  qualityFolder.add(state, 'primarySteps', 8, 96, 1).name('主采样步数')
  qualityFolder.add(state, 'lightSteps', 1, 6, 1).name('光照采样步数')
  qualityFolder.add(state, 'jitter', 0, 1, 0.05).name('抖动去噪')
  qualityFolder.add(state, 'resolutionScale', 0.25, 1, 0.05)
    .name('渲染分辨率')
    .onFinishChange(rebuildStage)
  qualityFolder.add(state, 'debug').name('调试视图（只显示云）')

  const lightFolder = gui.addFolder('光照与散射')
  lightFolder.add(state, 'sunIntensity', 0, 20, 0.1).name('太阳强度')
  lightFolder.add(state, 'sunElevation', 0, 80, 1).name('太阳高度角 (°)')
  lightFolder.add(state, 'sunAzimuth', 0, 360, 1).name('太阳方位角 (°)')
  lightFolder.add(state, 'absorption', 0.005, 1, 0.005).name('光吸收')
  lightFolder.add(state, 'phaseG', 0, 0.95, 0.01).name('前向散射 g')
  lightFolder.add(state, 'phaseStrength', 0, 1, 0.01).name('散射各向异性')
  lightFolder.add(state, 'ambient', 0, 2, 0.05).name('环境光强度')
  lightFolder.addColor(state, 'sunColor').name('太阳颜色').onChange((value) => {
    setVec3FromHex(sunColor, value)
  })
  lightFolder.addColor(state, 'skyColor').name('天空环境色').onChange((value) => {
    setVec3FromHex(skyColor, value)
  })

  const windFolder = gui.addFolder('风与时间')
  windFolder.add(state, 'windSpeed', 0, 200, 1).name('风速')
  windFolder.add(state, 'windAngle', 0, 360, 1).name('风向 (°)')
  windFolder.add(state, 'evolutionSpeed', 0, 3, 0.05).name('演化速度')

  function applyPreset(patch) {
    Object.assign(state, patch)
    setVec3FromHex(sunColor, state.sunColor)
    setVec3FromHex(skyColor, state.skyColor)
    gui.controllersRecursive().forEach((controller) => controller.updateDisplay())
    stage.enabled = state.enabled
  }

  const presetFolder = gui.addFolder('预设')
  presetFolder.add({ apply: () => applyPreset(PRESETS.thin) }, 'apply').name('薄云')
  presetFolder.add({ apply: () => applyPreset(PRESETS.cumulus) }, 'apply').name('积云（默认）')
  presetFolder.add({ apply: () => applyPreset(PRESETS.thick) }, 'apply').name('厚云')
  presetFolder.add({ apply: () => applyPreset(PRESETS.high) }, 'apply').name('高空云')
  presetFolder.add({ reset: () => applyPreset({ ...DEFAULTS }) }, 'reset').name('恢复默认')

  qualityFolder.close()
  lightFolder.close()
  windFolder.close()
  presetFolder.close()
  gui.close()

  function destroy() {
    viewer.scene.preUpdate.removeEventListener(onPreUpdate)
    if (gui) {
      gui.destroy()
    }
    if (stage) {
      viewer.scene.postProcessStages.remove(stage)
      stage = null
    }
    noiseTexture.destroy()
  }

  return {
    state,
    gui,
    getStage: () => stage,
    destroy
  }
}
