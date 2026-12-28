// 生成只含 1 只怪物的资源，输出会覆盖 public/glb/monster-swarm.glb。
// 重新生成 400 只：npm run build:monster-swarm
process.env.MONSTER_INSTANCE_COUNT = '1'
process.env.MONSTER_PHASE_GROUPS = '1'

await import('./build-monster-swarm.mjs')