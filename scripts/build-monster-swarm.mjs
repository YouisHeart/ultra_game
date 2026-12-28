/**
 * Build the GPU-instanced monster swarm asset.
 *
 * Input : public/glb/monster.glb      (Sketchfab "Monster Concept", skin + Idle)
 * Output: public/glb/monster-swarm.glb + public/glb/monster-swarm.json
 *
 * The source monster is far too heavy for 400 independent Cesium models:
 *   - 5 skinned primitives share one 58-bone skeleton
 *   - 43k triangles / 400 = 17.2M triangles
 *   - 10 textures per model, 3 materials, 7 draw calls per model
 *
 * This script:
 *   1. drops the two static "Escenario" props,
 *   2. merges the skinned primitives by material (2 primitives),
 *   3. decimates them with meshoptimizer while keeping original skin weights,
 *   4. duplicates the skeleton K times and builds K phase-offset animation clips,
 *   5. adds EXT_mesh_gpu_instancing with 400 instance transforms per total,
 *      split into K groups (each group shares one skeleton pose at any instant).
 *
 * Cesium's shader order is skinning first, then instance transform, so a group
 * of instances can share a skeleton while each instance has its own placement.
 *
 * Usage: node scripts/build-monster-swarm.mjs
 * Optional: SIMPLIFY_RATIO=0.15 node scripts/build-monster-swarm.mjs
 * Optional: MONSTER_INSTANCE_COUNT=1 node scripts/build-monster-swarm.mjs
 *           (骨架/动画组数会自动降到 min(8, MONSTER_INSTANCE_COUNT))
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptSimplifier } from 'meshoptimizer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'public/glb/monster.glb');
const OUTPUT_GLB = path.join(ROOT, 'public/glb/monster-swarm.glb');
const OUTPUT_MANIFEST = path.join(ROOT, 'public/glb/monster-swarm.json');

const INSTANCE_COUNT = Number(process.env.MONSTER_INSTANCE_COUNT ?? 400);
const REQUESTED_PHASE_GROUPS = Number(process.env.MONSTER_PHASE_GROUPS ?? 8);
const SIMPLIFY_RATIO = Number(process.env.SIMPLIFY_RATIO ?? 0.15);
const SIMPLIFY_TARGET_ERROR = Number(process.env.SIMPLIFY_TARGET_ERROR ?? 0.02);

// Layout of the swarm, in metres, around the model matrix origin.
const GRID_COLUMNS = 20;
const GRID_SPACING = 2.5;
const GRID_JITTER = 0.35;
const GRID_ACTUAL_COLUMNS = Math.min(GRID_COLUMNS, INSTANCE_COUNT);
const GRID_ROWS = Math.ceil(INSTANCE_COUNT / GRID_ACTUAL_COLUMNS);
// 每只怪物的目标高度（米）。改完这里后重新运行 npm run build:monster-swarm。
const TARGET_HEIGHT = 2.0;

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

if (!Number.isFinite(SIMPLIFY_RATIO) || SIMPLIFY_RATIO <= 0 || SIMPLIFY_RATIO > 1) {
  throw new Error(`SIMPLIFY_RATIO must be in (0, 1], got ${SIMPLIFY_RATIO}`);
}
if (!Number.isInteger(INSTANCE_COUNT) || INSTANCE_COUNT <= 0) {
  throw new Error(`MONSTER_INSTANCE_COUNT must be a positive integer, got ${INSTANCE_COUNT}`);
}
if (!Number.isInteger(REQUESTED_PHASE_GROUPS) || REQUESTED_PHASE_GROUPS <= 0) {
  throw new Error(`MONSTER_PHASE_GROUPS must be a positive integer, got ${REQUESTED_PHASE_GROUPS}`);
}
// 实例数不足 8 时自动降低骨架/动画组数，例如 1 只怪物就是 1 组。
const PHASE_GROUPS = Math.min(REQUESTED_PHASE_GROUPS, INSTANCE_COUNT);

function readGlb(file) {
  const buffer = fs.readFileSync(file);
  if (buffer.length < 20 || buffer.readUInt32LE(0) !== 0x46546c67) {
    throw new Error(`${file} is not a GLB file`);
  }
  const version = buffer.readUInt32LE(4);
  if (version !== 2) throw new Error(`Unsupported GLB version ${version}`);

  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 0x4e4f534a) {
      json = JSON.parse(data.toString('utf8').replace(/\0+$/u, '').trim());
    } else if (type === 0x004e4942) {
      bin = data;
    }
    offset += 8 + length;
  }
  if (!json || !bin) throw new Error('GLB is missing its JSON or BIN chunk');
  return { json, bin, buffer };
}

function accessorLayout(gltf, accessorIndex) {
  const accessor = gltf.accessors[accessorIndex];
  if (!accessor) throw new Error(`Missing accessor ${accessorIndex}`);
  if (accessor.sparse) throw new Error(`Accessor ${accessorIndex} uses sparse storage, unsupported`);
  if (accessor.bufferView === undefined) throw new Error(`Accessor ${accessorIndex} has no bufferView`);
  const bufferView = gltf.bufferViews[accessor.bufferView];
  const components = COMPONENTS[accessor.type];
  const componentBytes = COMPONENT_BYTES[accessor.componentType];
  if (!components || !componentBytes) {
    throw new Error(`Unsupported accessor layout ${accessor.type}/${accessor.componentType}`);
  }
  const elementBytes = components * componentBytes;
  const stride = bufferView.byteStride ?? elementBytes;
  return {
    accessor,
    bufferView,
    components,
    componentBytes,
    elementBytes,
    stride,
    start: (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
  };
}

function readAccessorPacked(gltf, bin, accessorIndex) {
  const { accessor, elementBytes, stride, start } = accessorLayout(gltf, accessorIndex);
  const byteLength = accessor.count * elementBytes;
  if (stride === elementBytes) {
    const end = start + byteLength;
    if (start < 0 || end > bin.length) throw new Error(`Accessor ${accessorIndex} is outside the BIN chunk`);
    return Buffer.from(bin.subarray(start, end));
  }
  const out = Buffer.alloc(byteLength);
  for (let i = 0; i < accessor.count; i++) {
    const sourceStart = start + i * stride;
    if (sourceStart < 0 || sourceStart + elementBytes > bin.length) {
      throw new Error(`Accessor ${accessorIndex} is outside the BIN chunk`);
    }
    bin.copy(out, i * elementBytes, sourceStart, sourceStart + elementBytes);
  }
  return out;
}

function readIndices(gltf, bin, accessorIndex) {
  const { accessor, componentBytes } = accessorLayout(gltf, accessorIndex);
  const bytes = readAccessorPacked(gltf, bin, accessorIndex);
  const out = new Uint32Array(accessor.count);
  for (let i = 0; i < accessor.count; i++) {
    const o = i * componentBytes;
    if (accessor.componentType === 5121) out[i] = bytes.readUInt8(o);
    else if (accessor.componentType === 5123) out[i] = bytes.readUInt16LE(o);
    else if (accessor.componentType === 5125) out[i] = bytes.readUInt32LE(o);
    else throw new Error(`Unsupported index component type ${accessor.componentType}`);
  }
  return out;
}

function readPositions(gltf, bin, accessorIndex) {
  const { accessor } = accessorLayout(gltf, accessorIndex);
  if (accessor.componentType !== 5126 || accessor.type !== 'VEC3') {
    throw new Error('POSITION must be VEC3/FLOAT');
  }
  const bytes = readAccessorPacked(gltf, bin, accessorIndex);
  const out = new Float32Array(accessor.count * 3);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readFloatLE(i * 4);
  return out;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cloneNodeWithoutChildren(node) {
  const copy = structuredClone(node);
  delete copy.children;
  delete copy.mesh;
  delete copy.skin;
  return copy;
}

function remapMaterialTextures(material, textureRemap) {
  const copy = structuredClone(material);
  const pbr = copy.pbrMetallicRoughness;
  const refs = [
    pbr?.baseColorTexture,
    pbr?.metallicRoughnessTexture,
    copy.normalTexture,
    copy.emissiveTexture,
    copy.occlusionTexture,
  ];
  for (const ref of refs) {
    if (ref && ref.index !== undefined) {
      const mapped = textureRemap.get(ref.index);
      if (mapped === undefined) throw new Error(`Material references an unmapped texture ${ref.index}`);
      ref.index = mapped;
    }
  }
  return copy;
}

function getTextureRefs(material) {
  const pbr = material.pbrMetallicRoughness;
  return [
    pbr?.baseColorTexture,
    pbr?.metallicRoughnessTexture,
    material.normalTexture,
    material.emissiveTexture,
    material.occlusionTexture,
  ].filter((ref) => ref && ref.index !== undefined);
}

const original = readGlb(INPUT);
const gltf = original.json;
const bin = original.bin;

if (!gltf.animations || gltf.animations.length !== 1) {
  throw new Error(`Expected exactly one animation (Idle), found ${gltf.animations?.length ?? 0}`);
}
if (!gltf.skins || gltf.skins.length !== 1) {
  throw new Error(`Expected exactly one skin, found ${gltf.skins?.length ?? 0}`);
}
if (gltf.meshes.some((mesh) => mesh.primitives.some((primitive) => primitive.targets))) {
  throw new Error('Morph targets are not handled by this script');
}

await MeshoptSimplifier.ready;
if (!MeshoptSimplifier.supported) throw new Error('meshoptimizer simplifier is not supported in this Node runtime');

const originalSkin = gltf.skins[0];
const jointSet = new Set(originalSkin.joints);
const skeletonRoot = originalSkin.skeleton ?? originalSkin.joints[0];

// ---------------------------------------------------------------------------
// 1. New binary/accessor builders
// ---------------------------------------------------------------------------
const binaryChunks = [];
let binaryLength = 0;
const bufferViews = [];
const accessors = [];

function addBufferView(data, options = {}) {
  if (!Buffer.isBuffer(data)) data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data.length === 0) throw new Error('Refusing to create an empty bufferView');
  const padding = (4 - (binaryLength % 4)) % 4;
  if (padding > 0) {
    binaryChunks.push(Buffer.alloc(padding));
    binaryLength += padding;
  }
  const byteOffset = binaryLength;
  binaryChunks.push(data);
  binaryLength += data.length;
  bufferViews.push({ buffer: 0, byteOffset, byteLength: data.length, ...options });
  return bufferViews.length - 1;
}

function addAccessor(data, properties, bufferViewOptions = {}) {
  const bufferView = addBufferView(data, bufferViewOptions);
  accessors.push({ ...properties, bufferView, byteOffset: 0 });
  return accessors.length - 1;
}

const remappedAccessorCache = new Map();
function remapOriginalAccessor(oldIndex) {
  if (remappedAccessorCache.has(oldIndex)) return remappedAccessorCache.get(oldIndex);
  const source = gltf.accessors[oldIndex];
  const data = readAccessorPacked(gltf, bin, oldIndex);
  const properties = {
    type: source.type,
    componentType: source.componentType,
    count: source.count,
  };
  if (source.normalized) properties.normalized = true;
  if (source.name) properties.name = source.name;
  if (source.min) properties.min = source.min;
  if (source.max) properties.max = source.max;
  const newIndex = addAccessor(data, properties);
  remappedAccessorCache.set(oldIndex, newIndex);
  return newIndex;
}

// ---------------------------------------------------------------------------
// 2. Collect skinned primitives and merge by material
// ---------------------------------------------------------------------------
const skinnedNodes = gltf.nodes.filter((node) => node.mesh !== undefined && node.skin !== undefined);
if (skinnedNodes.length === 0) throw new Error('No skinned mesh nodes found');

const skinSet = new Set(skinnedNodes.map((node) => node.skin));
if (skinSet.size !== 1 || !skinSet.has(0)) {
  throw new Error('Expected all skinned meshes to use skin 0');
}
for (const node of skinnedNodes) {
  if (node.matrix || node.translation || node.rotation || node.scale) {
    throw new Error(`Skinned mesh node ${node.name} has a non-identity transform; bake it before merging`);
  }
}

const skinnedPrimitives = skinnedNodes.flatMap((node) => gltf.meshes[node.mesh].primitives);
if (skinnedPrimitives.length !== 5) {
  throw new Error(`Expected 5 skinned primitives, found ${skinnedPrimitives.length}`);
}

for (const primitive of skinnedPrimitives) {
  if (primitive.targets) throw new Error('Morph targets are not supported');
}

const sourceMaterialIndices = [...new Set(skinnedPrimitives.map((p) => p.material))].sort((a, b) => a - b);
const textureRemap = new Map();
const imageRemap = new Map();

// Materials/textures/images: only the character's materials and textures.
const usedTextureIndices = new Set();
for (const materialIndex of sourceMaterialIndices) {
  for (const ref of getTextureRefs(gltf.materials[materialIndex])) usedTextureIndices.add(ref.index);
}
const usedImageIndices = new Set();
for (const textureIndex of usedTextureIndices) {
  const texture = gltf.textures[textureIndex];
  if (texture.source === undefined) {
    throw new Error(`Texture ${textureIndex} has no image source (compressed-texture extensions are not handled)`);
  }
  usedImageIndices.add(texture.source);
}

const images = [];
for (const imageIndex of [...usedImageIndices].sort((a, b) => a - b)) {
  const image = gltf.images[imageIndex];
  if (image.bufferView === undefined) {
    throw new Error('External image URIs are not handled by this script');
  }
  const oldView = gltf.bufferViews[image.bufferView];
  const start = oldView.byteOffset ?? 0;
  const data = Buffer.from(bin.subarray(start, start + oldView.byteLength));
  const bufferView = addBufferView(data, oldView.name ? { name: oldView.name } : {});
  const next = structuredClone(image);
  next.bufferView = bufferView;
  delete next.uri;
  imageRemap.set(imageIndex, images.length);
  images.push(next);
}

const textures = [];
for (const textureIndex of [...usedTextureIndices].sort((a, b) => a - b)) {
  const texture = structuredClone(gltf.textures[textureIndex]);
  const mappedImage = imageRemap.get(texture.source);
  if (mappedImage === undefined) throw new Error(`Texture ${textureIndex} points at an unmapped image`);
  texture.source = mappedImage;
  textureRemap.set(textureIndex, textures.length);
  textures.push(texture);
}

const materials = sourceMaterialIndices.map((materialIndex) => {
  const material = remapMaterialTextures(gltf.materials[materialIndex], textureRemap);
  return material;
});
const materialRemap = new Map(sourceMaterialIndices.map((oldIndex, newIndex) => [oldIndex, newIndex]));

// ---------------------------------------------------------------------------
// 3. Merge + decimate primitives, keeping original skin weights
// ---------------------------------------------------------------------------
function compactAttributeData(attributePacked, oldVertexByNew, elementBytes) {
  const out = Buffer.alloc(oldVertexByNew.length * elementBytes);
  for (let i = 0; i < oldVertexByNew.length; i++) {
    const start = oldVertexByNew[i] * elementBytes;
    attributePacked.copy(out, i * elementBytes, start, start + elementBytes);
  }
  return out;
}

function mergePrimitiveGroup(primitives, material, simplifyRatio) {
  const attributeNames = Object.keys(primitives[0].attributes);
  for (const primitive of primitives) {
    const names = Object.keys(primitive.attributes);
    if (names.length !== attributeNames.length || names.some((name, index) => name !== attributeNames[index])) {
      throw new Error('Primitives in a merged group must have identical attribute layouts');
    }
  }

  const parts = [];
  for (const primitive of primitives) {
    const sourceVertexCount = gltf.accessors[primitive.attributes.POSITION].count;
    const positions = readPositions(gltf, bin, primitive.attributes.POSITION);
    const sourceIndices = readIndices(gltf, bin, primitive.indices);
    let indices = sourceIndices;
    let error = 0;

    if (simplifyRatio < 1 && sourceIndices.length > 120) {
      const targetIndexCount = Math.max(120, Math.floor((sourceIndices.length * simplifyRatio) / 3) * 3);
      [indices, error] = MeshoptSimplifier.simplify(
        sourceIndices,
        positions,
        3,
        targetIndexCount,
        SIMPLIFY_TARGET_ERROR,
        ['Prune', 'RegularizeLight'],
      );
    }

    const oldVertexToNew = new Int32Array(sourceVertexCount).fill(-1);
    const oldVertexByNew = [];
    const newIndices = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
      const oldVertex = indices[i];
      let newVertex = oldVertexToNew[oldVertex];
      if (newVertex === -1) {
        newVertex = oldVertexByNew.length;
        oldVertexToNew[oldVertex] = newVertex;
        oldVertexByNew.push(oldVertex);
      }
      newIndices[i] = newVertex;
    }

    const attributeData = {};
    for (const name of attributeNames) {
      const accessorIndex = primitive.attributes[name];
      const { elementBytes } = accessorLayout(gltf, accessorIndex);
      const packed = readAccessorPacked(gltf, bin, accessorIndex);
      attributeData[name] = compactAttributeData(packed, oldVertexByNew, elementBytes);
    }

    parts.push({
      material,
      attributeData,
      indices: newIndices,
      vertexCount: oldVertexByNew.length,
      error,
      sourceTriangleCount: sourceIndices.length / 3,
      triangleCount: newIndices.length / 3,
    });
  }

  const totalVertices = parts.reduce((sum, part) => sum + part.vertexCount, 0);
  const totalIndices = parts.reduce((sum, part) => sum + part.indices.length, 0);

  const attributes = {};
  for (const name of attributeNames) {
    const sourceAccessor = gltf.accessors[primitives[0].attributes[name]];
    const mergedData = Buffer.concat(parts.map((part) => part.attributeData[name]), totalVertices * accessorLayout(gltf, primitives[0].attributes[name]).elementBytes);
    const properties = {
      type: sourceAccessor.type,
      componentType: sourceAccessor.componentType,
      count: totalVertices,
    };
    if (sourceAccessor.normalized) properties.normalized = true;
    if (name === 'POSITION') {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < mergedData.length; i += 12) {
        for (let axis = 0; axis < 3; axis++) {
          const value = mergedData.readFloatLE(i + axis * 4);
          if (value < min[axis]) min[axis] = value;
          if (value > max[axis]) max[axis] = value;
        }
      }
      properties.min = min;
      properties.max = max;
    }
    attributes[name] = addAccessor(mergedData, properties, { target: ARRAY_BUFFER });
  }

  const useUint16 = totalVertices <= 65535;
  const indexBytes = Buffer.alloc(totalIndices * (useUint16 ? 2 : 4));
  let writeOffset = 0;
  let vertexOffset = 0;
  for (const part of parts) {
    for (let i = 0; i < part.indices.length; i++) {
      const index = part.indices[i] + vertexOffset;
      if (useUint16) {
        indexBytes.writeUInt16LE(index, writeOffset);
      } else {
        indexBytes.writeUInt32LE(index, writeOffset);
      }
      writeOffset += useUint16 ? 2 : 4;
    }
    vertexOffset += part.vertexCount;
  }

  const indices = addAccessor(
    indexBytes,
    { type: 'SCALAR', componentType: useUint16 ? 5123 : 5125, count: totalIndices },
    { target: ELEMENT_ARRAY_BUFFER },
  );

  const triangles = totalIndices / 3;
  console.log(
    `  material ${material}: ${parts.map((p) => `${p.sourceTriangleCount}->${p.triangleCount}`).join(', ')} triangles, ` +
      `${totalVertices} verts, max simplify error ${Math.max(...parts.map((p) => p.error)).toFixed(4)}`,
  );

  return {
    primitive: {
      attributes,
      indices,
      material: materialRemap.get(material),
      mode: 4,
    },
    triangles,
    vertices: totalVertices,
  };
}

const mergedPrimitives = [];
let mergedTriangles = 0;
let mergedVertices = 0;
console.log(`Merging ${skinnedPrimitives.length} skinned primitives with SIMPLIFY_RATIO=${SIMPLIFY_RATIO}`);
for (const materialIndex of sourceMaterialIndices) {
  const group = skinnedPrimitives.filter((primitive) => primitive.material === materialIndex);
  const merged = mergePrimitiveGroup(group, materialIndex, SIMPLIFY_RATIO);
  mergedPrimitives.push(merged.primitive);
  mergedTriangles += merged.triangles;
  mergedVertices += merged.vertices;
}

const meshes = [
  {
    name: 'MonsterSwarmMesh',
    primitives: mergedPrimitives,
  },
];

// Height of the merged character in geometry units. After the root-scale
// normalization below, one geometry unit is one metre.
let characterHeight = 0;
{
  let minY = Infinity;
  let maxY = -Infinity;
  for (const primitive of mergedPrimitives) {
    const position = accessors[primitive.attributes.POSITION];
    if (position.min && position.max) {
      minY = Math.min(minY, position.min[1]);
      maxY = Math.max(maxY, position.max[1]);
    }
  }
  characterHeight = maxY - minY;
  if (!(characterHeight > 0)) throw new Error('Could not determine character height');
  console.log(`Character height in mesh units: ${characterHeight.toFixed(3)}`);
}

// ---------------------------------------------------------------------------
// 4. Animation accessors (share the original keys across all phase groups)
// ---------------------------------------------------------------------------
const originalAnimation = gltf.animations[0];
const animationSamplers = originalAnimation.samplers.map((sampler) => ({
  ...sampler,
  input: remapOriginalAccessor(sampler.input),
  output: remapOriginalAccessor(sampler.output),
}));
const animationChannels = originalAnimation.channels.map((channel) => structuredClone(channel));
const inverseBindAccessor = originalSkin.inverseBindMatrices !== undefined ? remapOriginalAccessor(originalSkin.inverseBindMatrices) : undefined;

const idleDuration = Math.max(
  ...originalAnimation.samplers.map((sampler) => gltf.accessors[sampler.input].max?.[0] ?? 0),
);

// ---------------------------------------------------------------------------
// 5. Instances: deterministic jittered grid + random yaw/scale
// ---------------------------------------------------------------------------
const random = mulberry32(0x5eed1234);
const instances = [];
for (let i = 0; i < INSTANCE_COUNT; i++) {
  const column = i % GRID_ACTUAL_COLUMNS;
  const row = Math.floor(i / GRID_ACTUAL_COLUMNS);
  const x = (column - (GRID_ACTUAL_COLUMNS - 1) / 2) * GRID_SPACING + (random() - 0.5) * GRID_JITTER;
  const z = (row - (GRID_ROWS - 1) / 2) * GRID_SPACING + (random() - 0.5) * GRID_JITTER;
  const yaw = random() * Math.PI * 2;
  // The glTF root scale is normalized to 1 below, so mesh units are metres.
  const heightScale = TARGET_HEIGHT / characterHeight;
  const scale = heightScale * (0.9 + random() * 0.2);
  instances.push({
    translationMeters: [x, 0, z],
    rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
    scale,
  });
}

const instanceGroups = Array.from({ length: PHASE_GROUPS }, () => []);
instances.forEach((instance, index) => {
  instanceGroups[index % PHASE_GROUPS].push(instance);
});
const minGroupSize = Math.floor(INSTANCE_COUNT / PHASE_GROUPS);
const maxGroupSize = Math.ceil(INSTANCE_COUNT / PHASE_GROUPS);
for (const group of instanceGroups) {
  if (group.length < minGroupSize || group.length > maxGroupSize) {
    throw new Error('Instance group split is uneven');
  }
}

function createInstanceAccessors(group) {
  const translations = Buffer.alloc(group.length * 12);
  const rotations = Buffer.alloc(group.length * 16);
  const scales = Buffer.alloc(group.length * 12);
  group.forEach((instance, index) => {
    for (let axis = 0; axis < 3; axis++) {
      // Root scale is normalized to 1, so instance translations are in metres.
      translations.writeFloatLE(instance.translationMeters[axis], index * 12 + axis * 4);
    }
    for (let axis = 0; axis < 4; axis++) {
      rotations.writeFloatLE(instance.rotation[axis], index * 16 + axis * 4);
    }
    for (let axis = 0; axis < 3; axis++) {
      scales.writeFloatLE(instance.scale, index * 12 + axis * 4);
    }
  });
  return {
    TRANSLATION: addAccessor(translations, { type: 'VEC3', componentType: 5126, count: group.length }, { target: ARRAY_BUFFER }),
    ROTATION: addAccessor(rotations, { type: 'VEC4', componentType: 5126, count: group.length }, { target: ARRAY_BUFFER }),
    SCALE: addAccessor(scales, { type: 'VEC3', componentType: 5126, count: group.length }, { target: ARRAY_BUFFER }),
  };
}

// ---------------------------------------------------------------------------
// 6. Nodes + skeleton copies + instanced mesh nodes
// ---------------------------------------------------------------------------
const nodes = [];
const baseNodeIndices = [0, 1, 2, 3, 4];
for (let i = 0; i < baseNodeIndices.length; i++) {
  const source = gltf.nodes[baseNodeIndices[i]];
  const node = cloneNodeWithoutChildren(source);
  node.children = i < 4 ? [i + 1] : [];
  nodes.push(node);
}
const rigParentIndex = 4;

// Cesium 1.148 mis-renders skinned models whose root transform has a non-unit
// scale (the source monster has node0 * node1 = 0.01 * identity). Remove that
// uniform scale from the source's node 1; node0 * node1 then becomes identity.
// Character size is controlled by the per-instance SCALE below instead.
{
  const sourceRoot = nodes[1];
  if (!sourceRoot.matrix) throw new Error('Expected node 1 to use a matrix');
  const stripScale = Math.hypot(sourceRoot.matrix[0], sourceRoot.matrix[1], sourceRoot.matrix[2]);
  if (!(stripScale > 0)) throw new Error('Node 1 has a zero scale');
  for (const index of [0, 1, 2, 4, 5, 6, 8, 9, 10]) {
    sourceRoot.matrix[index] /= stripScale;
  }
  console.log(`Removed root node scale ${stripScale}`);
}

const skins = [];
const animations = [];
for (let groupIndex = 0; groupIndex < PHASE_GROUPS; groupIndex++) {
  // Clone the complete joint subtree. Original node 5 is the skeleton root and
  // is itself part of the 58 joints.
  const subtree = [];
  const visit = (nodeIndex) => {
    subtree.push(nodeIndex);
    const source = gltf.nodes[nodeIndex];
    for (const child of source.children ?? []) visit(child);
  };
  visit(skeletonRoot);
  for (const nodeIndex of subtree) {
    if (!jointSet.has(nodeIndex) && nodeIndex !== skeletonRoot) {
      throw new Error(`Skeleton subtree node ${nodeIndex} is not declared as a joint`);
    }
  }

  const jointMap = new Map();
  for (const nodeIndex of subtree) {
    const source = gltf.nodes[nodeIndex];
    const clone = cloneNodeWithoutChildren(source);
    clone.name = `${source.name ?? `joint_${nodeIndex}`}_g${groupIndex}`;
    clone.children = [];
    jointMap.set(nodeIndex, nodes.length);
    nodes.push(clone);
  }
  for (const nodeIndex of subtree) {
    const source = gltf.nodes[nodeIndex];
    const cloneIndex = jointMap.get(nodeIndex);
    for (const child of source.children ?? []) {
      const mappedChild = jointMap.get(child);
      if (mappedChild === undefined) throw new Error('Skeleton subtree child was not cloned');
      nodes[cloneIndex].children.push(mappedChild);
    }
  }

  nodes[rigParentIndex].children.push(jointMap.get(skeletonRoot));

  const instanceAccessors = createInstanceAccessors(instanceGroups[groupIndex]);
  const meshNodeIndex = nodes.length;
  nodes.push({
    name: `MonsterGroup_${groupIndex}`,
    mesh: 0,
    skin: groupIndex,
    extensions: {
      EXT_mesh_gpu_instancing: {
        attributes: {
          TRANSLATION: instanceAccessors.TRANSLATION,
          ROTATION: instanceAccessors.ROTATION,
          SCALE: instanceAccessors.SCALE,
        },
      },
    },
  });
  nodes[rigParentIndex].children.push(meshNodeIndex);

  const skin = {
    name: `${originalSkin.name ?? 'MonsterSkin'}_g${groupIndex}`,
    joints: originalSkin.joints.map((joint) => jointMap.get(joint)),
    skeleton: jointMap.get(skeletonRoot),
  };
  if (inverseBindAccessor !== undefined) skin.inverseBindMatrices = inverseBindAccessor;
  skins.push(skin);

  animations.push({
    name: `Idle_${groupIndex}`,
    channels: animationChannels.map((channel) => {
      const mappedNode = jointMap.get(channel.target.node);
      if (mappedNode === undefined) {
        throw new Error(`Animation targets non-joint node ${channel.target.node}`);
      }
      return { sampler: channel.sampler, target: { node: mappedNode, path: channel.target.path } };
    }),
    samplers: animationSamplers,
  });
}

// ---------------------------------------------------------------------------
// 7. Assemble JSON and GLB
// ---------------------------------------------------------------------------
const asset = structuredClone(gltf.asset);
asset.generator = 'ultra_game monster-swarm builder (meshoptimizer + EXT_mesh_gpu_instancing)';

const extensionsUsed = [...new Set([...(gltf.extensionsUsed ?? []), 'EXT_mesh_gpu_instancing'])];
const extensionsRequired = [...new Set([...(gltf.extensionsRequired ?? []), 'EXT_mesh_gpu_instancing'])];

const output = {
  asset,
  scene: 0,
  scenes: [{ name: gltf.scenes?.[0]?.name ?? 'Scene', nodes: [0] }],
  nodes,
  meshes,
  materials,
  textures,
  images,
  samplers: gltf.samplers ?? [],
  skins,
  animations,
  accessors,
  bufferViews,
  buffers: [],
  extensionsUsed,
  extensionsRequired,
};
if (gltf.extras) output.extras = gltf.extras;

// Finalize buffer alignment and JSON.
const bufferPadding = (4 - (binaryLength % 4)) % 4;
if (bufferPadding > 0) {
  binaryChunks.push(Buffer.alloc(bufferPadding));
  binaryLength += bufferPadding;
}
const binary = Buffer.concat(binaryChunks, binaryLength);
output.buffers = [{ byteLength: binary.length }];

const jsonBuffer = Buffer.from(JSON.stringify(output), 'utf8');
const jsonPadding = (4 - (jsonBuffer.length % 4)) % 4;
const jsonPadded = Buffer.concat([jsonBuffer, Buffer.alloc(jsonPadding, 0x20)]);
const totalLength = 12 + 8 + jsonPadded.length + 8 + binary.length;

const glb = Buffer.alloc(totalLength);
glb.writeUInt32LE(0x46546c67, 0); // glTF
glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(totalLength, 8);
glb.writeUInt32LE(jsonPadded.length, 12);
glb.writeUInt32LE(0x4e4f534a, 16); // JSON
jsonPadded.copy(glb, 20);
let cursor = 20 + jsonPadded.length;
glb.writeUInt32LE(binary.length, cursor);
glb.writeUInt32LE(0x004e4942, cursor + 4); // BIN
binary.copy(glb, cursor + 8);

fs.mkdirSync(path.dirname(OUTPUT_GLB), { recursive: true });
fs.writeFileSync(OUTPUT_GLB, glb);

const manifest = {
  model: path.basename(OUTPUT_GLB),
  instanceCount: INSTANCE_COUNT,
  phaseGroups: PHASE_GROUPS,
  instancesPerGroup: instanceGroups.map((group) => group.length),
  animations: animations.map((animation) => animation.name),
  idleDuration,
  simplifiedTrianglesPerInstance: mergedTriangles,
  sourceTrianglesPerInstance: skinnedPrimitives.reduce(
    (sum, primitive) => sum + gltf.accessors[primitive.indices].count / 3,
    0,
  ),
  simplifyRatio: SIMPLIFY_RATIO,
  targetHeightMeters: TARGET_HEIGHT,
  rootScaleNormalized: true,
  characterHeightLocalUnits: characterHeight,
  grid: { columns: GRID_ACTUAL_COLUMNS, rows: GRID_ROWS, spacing: GRID_SPACING },
};
fs.writeFileSync(OUTPUT_MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);

console.log('');
console.log(`Wrote ${path.relative(ROOT, OUTPUT_GLB)} (${(glb.length / 1024 / 1024).toFixed(2)} MB)`);
console.log(`Wrote ${path.relative(ROOT, OUTPUT_MANIFEST)}`);
console.log(`Instances: ${INSTANCE_COUNT} in ${PHASE_GROUPS} groups (${instanceGroups.map((group) => group.length).join('/')})`);
console.log(`Triangles per instance: ${mergedTriangles} (source ${manifest.sourceTrianglesPerInstance}), total visible ~${(mergedTriangles * INSTANCE_COUNT / 1e6).toFixed(2)}M`);
console.log(`Vertices per instance: ${mergedVertices}`);
console.log(`Idle duration: ${idleDuration}s; animations: ${animations.map((a) => a.name).join(', ')}`);