import * as Cesium from 'cesium'

const GLB_MAGIC = 0x46546c67
const GLB_VERSION = 2
const JSON_CHUNK_TYPE = 0x4e4f534a
const BIN_CHUNK_TYPE = 0x004e4942
const FLOAT_COMPONENT = 5126

// Cesium's glTF Y-up -> Z-up conversion: (x, y, z) -> (x, -z, y).
const AXIS_Y_TO_Z = Cesium.Matrix3.fromRotationX(Cesium.Math.PI / 2)
const AXIS_Z_TO_Y = Cesium.Matrix3.transpose(AXIS_Y_TO_Z, new Cesium.Matrix3())

function parseGlb(arrayBuffer) {
  const view = new DataView(arrayBuffer)
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('怪物群资源不是 GLB')
  }
  if (view.getUint32(4, true) !== GLB_VERSION) {
    throw new Error('只支持 glTF 2.0 的 GLB')
  }

  const jsonLength = view.getUint32(12, true)
  if (view.getUint32(16, true) !== JSON_CHUNK_TYPE) {
    throw new Error('GLB 缺少 JSON 块')
  }
  const gltf = JSON.parse(
    new TextDecoder('utf-8').decode(new Uint8Array(arrayBuffer, 20, jsonLength)).trim()
  )

  const binHeader = 20 + jsonLength
  if (binHeader + 8 > arrayBuffer.byteLength) {
    throw new Error('GLB 缺少 BIN 块')
  }
  const binLength = view.getUint32(binHeader, true)
  if (view.getUint32(binHeader + 4, true) !== BIN_CHUNK_TYPE) {
    throw new Error('GLB 的 BIN 块类型不正确')
  }
  const binOffset = binHeader + 8
  if (binOffset + binLength > arrayBuffer.byteLength) {
    throw new Error('GLB 的 BIN 块不完整')
  }

  return { gltf, binOffset }
}

function accessorInfo(gltf, binOffset, accessorIndex, expectedType, expectedComponents) {
  const accessor = gltf.accessors?.[accessorIndex]
  const bufferView = accessor && gltf.bufferViews?.[accessor.bufferView]
  if (!accessor || !bufferView) {
    throw new Error('怪物群实例 accessor 不存在')
  }
  if (accessor.componentType !== FLOAT_COMPONENT || accessor.type !== expectedType) {
    throw new Error(`怪物群实例 accessor 格式不支持: ${accessor.type}/${accessor.componentType}`)
  }
  return {
    count: accessor.count,
    components: expectedComponents,
    stride: bufferView.byteStride ?? expectedComponents * 4,
    byteOffset: binOffset + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  }
}

function instanceAccessorSpecs(gltf, binOffset) {
  const specs = []
  let totalCount = 0
  for (const node of gltf.nodes ?? []) {
    const attributes = node.extensions?.EXT_mesh_gpu_instancing?.attributes
    if (!attributes || attributes.TRANSLATION === undefined) continue

    const translation = accessorInfo(gltf, binOffset, attributes.TRANSLATION, 'VEC3', 3)
    const rotation = accessorInfo(gltf, binOffset, attributes.ROTATION, 'VEC4', 4)
    const scale =
      attributes.SCALE === undefined
        ? null
        : accessorInfo(gltf, binOffset, attributes.SCALE, 'VEC3', 3)

    if (translation.count !== rotation.count || (scale && scale.count !== translation.count)) {
      throw new Error('怪物群实例属性数量不一致')
    }
    specs.push({ translation, rotation, scale, count: translation.count })
    totalCount += translation.count
  }
  if (totalCount === 0) {
    throw new Error('怪物群资源里没有实例化节点')
  }
  return { specs, totalCount }
}

function randomEarthPoint() {
  // Equal-area latitude distribution, random longitude.
  const latitude = Math.asin(2 * Math.random() - 1)
  const longitude = (2 * Math.random() - 1) * Math.PI
  return Cesium.Cartesian3.fromRadians(longitude, latitude, 0, Cesium.Ellipsoid.WGS84)
}

function writeVec3(view, base, stride, index, vector) {
  const offset = base + index * stride
  view.setFloat32(offset, vector.x, true)
  view.setFloat32(offset + 4, vector.y, true)
  view.setFloat32(offset + 8, vector.z, true)
}

function writeQuaternion(view, base, stride, index, quaternion) {
  const offset = base + index * stride
  view.setFloat32(offset, quaternion.x, true)
  view.setFloat32(offset + 4, quaternion.y, true)
  view.setFloat32(offset + 8, quaternion.z, true)
  view.setFloat32(offset + 12, quaternion.w, true)
}

/**
 * Prepare a Model URL with runtime instance data.
 *
 * mode = 'earth':
 *   Every instance gets an independent random point on the ellipsoid. The model
 *   origin is placed at the random point nearest referencePoint, so at least
 *   that monster is rendered with full local precision and can be used as the
 *   preview target.
 *
 * mode = 'local':
 *   Keep the positions written by the build script; scale both monster size and
 *   the local grid spacing (legacy debug layout).
 *
 * In earth mode scale only multiplies the SCALE accessor, not global positions.
 */
export async function prepareMonsterModel({
  modelUrl,
  mode,
  referencePoint,
  scale = 1,
  expectedCount
}) {
  if (mode !== 'earth' && scale === 1) {
    return { url: modelUrl, originEcef: null, instanceCount: undefined, revoke: () => {} }
  }

  const response = await fetch(modelUrl)
  if (!response.ok) {
    throw new Error(`怪物群模型加载失败: ${response.status}`)
  }
  const arrayBuffer = await response.arrayBuffer()
  const view = new DataView(arrayBuffer)
  const { gltf, binOffset } = parseGlb(arrayBuffer)
  const { specs, totalCount } = instanceAccessorSpecs(gltf, binOffset)

  if (expectedCount !== undefined && totalCount !== expectedCount) {
    throw new Error(`怪物群实例数量不一致: 资源 ${totalCount}, 清单 ${expectedCount}`)
  }

  if (mode === 'earth') {
    const targets = Array.from({ length: totalCount }, () => randomEarthPoint())

    let originIndex = 0
    let originEcef = targets[0]
    if (referencePoint) {
      let shortest = Number.POSITIVE_INFINITY
      for (let i = 0; i < targets.length; i++) {
        const distance = Cesium.Cartesian3.distanceSquared(referencePoint, targets[i])
        if (distance < shortest) {
          shortest = distance
          originIndex = i
          originEcef = targets[i]
        }
      }
    }

    const originFrame = Cesium.Transforms.eastNorthUpToFixedFrame(originEcef)
    const originInverse = Cesium.Matrix4.inverseTransformation(
      originFrame,
      new Cesium.Matrix4()
    )

    let targetIndex = 0
    for (const spec of specs) {
      for (let instance = 0; instance < spec.count; instance++) {
        const target = targets[targetIndex++]
        const targetFrame = Cesium.Transforms.eastNorthUpToFixedFrame(target)
        const relativeFrame = Cesium.Matrix4.multiply(
          originInverse,
          targetFrame,
          new Cesium.Matrix4()
        )
        const targetRotation = Cesium.Matrix4.getMatrix3(relativeFrame, new Cesium.Matrix3())
        const yaw = Math.random() * Math.PI * 2
        const yawRotation = Cesium.Matrix3.fromRotationY(yaw)

        // The monster's glTF up axis is Y. Convert the target ENU orientation
        // into glTF space, then apply a random yaw around the local up axis.
        const rotation = Cesium.Matrix3.multiply(
          AXIS_Z_TO_Y,
          Cesium.Matrix3.multiply(
            targetRotation,
            Cesium.Matrix3.multiply(AXIS_Y_TO_Z, yawRotation, new Cesium.Matrix3()),
            new Cesium.Matrix3()
          ),
          new Cesium.Matrix3()
        )
        const quaternion = Cesium.Quaternion.fromRotationMatrix(rotation, new Cesium.Quaternion())

        const displacement = Cesium.Matrix4.multiplyByPoint(
          originInverse,
          target,
          new Cesium.Cartesian3()
        )
        const translation = Cesium.Matrix3.multiplyByVector(
          AXIS_Z_TO_Y,
          displacement,
          new Cesium.Cartesian3()
        )

        writeVec3(
          view,
          spec.translation.byteOffset,
          spec.translation.stride,
          instance,
          translation
        )
        writeQuaternion(
          view,
          spec.rotation.byteOffset,
          spec.rotation.stride,
          instance,
          quaternion
        )

        if (spec.scale && scale !== 1) {
          const offset = spec.scale.byteOffset + instance * spec.scale.stride
          for (let axis = 0; axis < 3; axis++) {
            const current = view.getFloat32(offset + axis * 4, true)
            view.setFloat32(offset + axis * 4, current * scale, true)
          }
        }
      }
    }

    const blobUrl = URL.createObjectURL(
      new Blob([arrayBuffer], { type: 'model/gltf-binary' })
    )
    return {
      url: blobUrl,
      originEcef,
      originIndex,
      instanceCount: totalCount,
      revoke: () => URL.revokeObjectURL(blobUrl)
    }
  }

  // Local debug layout: scale both monster size and grid spacing, matching the
  // old behaviour so a large modelScale does not make a 2.5m grid overlap.
  if (scale !== 1) {
    for (const spec of specs) {
      for (let instance = 0; instance < spec.count; instance++) {
        for (let axis = 0; axis < 3; axis++) {
          const translationOffset =
            spec.translation.byteOffset + instance * spec.translation.stride + axis * 4
          view.setFloat32(
            translationOffset,
            view.getFloat32(translationOffset, true) * scale,
            true
          )
        }
        if (!spec.scale) continue
        const offset = spec.scale.byteOffset + instance * spec.scale.stride
        for (let axis = 0; axis < 3; axis++) {
          const current = view.getFloat32(offset + axis * 4, true)
          view.setFloat32(offset + axis * 4, current * scale, true)
        }
      }
    }
  }

  const blobUrl = URL.createObjectURL(new Blob([arrayBuffer], { type: 'model/gltf-binary' }))
  return {
    url: blobUrl,
    originEcef: null,
    instanceCount: totalCount,
    revoke: () => URL.revokeObjectURL(blobUrl)
  }
}