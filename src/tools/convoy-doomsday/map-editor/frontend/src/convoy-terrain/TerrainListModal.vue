<template>
  <div class="modal-overlay" @click.self="$emit('close')">
    <div class="modal tl-modal">
      <h3>📜 路段地形清单 <span class="tl-dim">maps/terrain-list.json</span></h3>
      <p class="tl-purpose">{{ list?.purpose || '（清单缺少 purpose 说明）' }}</p>

      <div class="tl-cols">
        <div class="tl-col">
          <div class="tl-sub">画布行带<span v-if="list?.canvas?.orientation"> · {{ list.canvas.orientation }}</span></div>
          <table class="tl-table">
            <tbody>
              <tr v-for="(text, key) in list?.canvas?.rows || {}" :key="key">
                <td class="tl-key">行 {{ key }}</td>
                <td>{{ text }}</td>
              </tr>
            </tbody>
          </table>
          <div class="tl-kv"><span>宽度</span><span>{{ list?.canvas?.widthCells }}</span></div>
          <div class="tl-kv"><span>高度</span><span>{{ list?.canvas?.heightRows }} 行</span></div>
          <template v-if="list?.canvas?.fixedObjects">
            <div class="tl-sub">固定对象</div>
            <div class="tl-kv" v-for="(text, key) in list.canvas.fixedObjects" :key="key">
              <span>{{ key }}</span><span>{{ text }}</span>
            </div>
          </template>
        </div>

        <div class="tl-col">
          <div class="tl-sub">地形与命中规则<span v-if="list?.selection"> · {{ list.selection }}</span></div>
          <table class="tl-table tl-terrains">
            <thead>
              <tr><th>地形</th><th>命中条件</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr v-for="t in terrains" :key="t.id" @click="$emit('pick', t.id)" title="点开查看">
                <td class="tl-name">{{ t.name }}<span class="tl-dim"> {{ t.id }}</span></td>
                <td>{{ matchText(t.match) }}</td>
                <td class="tl-dim">{{ t.blurb }}</td>
              </tr>
            </tbody>
          </table>
          <div class="tl-kv"><span>图集</span><span>{{ list?.tileset }}</span></div>
          <div class="tl-kv" v-if="list?.version"><span>版本 / 更新</span><span>v{{ list.version }} · {{ list.updated }}</span></div>
        </div>
      </div>

      <div class="tl-foot">
        清单在这里是只读的；要改命中规则或行带定义，直接编辑上面的 json 文件，刷新后生效。
      </div>
      <div class="modal-btns">
        <button class="btn active" @click="$emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * TerrainListModal —— 只读查看 terrain-list.json
 * 地图集 maps/ 里的 terrain-list.json 不是地图：它是给地形 agent 的「行带划分 + 命中规则」。
 * 点某个地形行 = 在画布上打开它（emit('pick')）。
 */
defineProps({
  list: { type: Object, default: null },        // 清单的说明部分（purpose / canvas / selection / tileset）
  terrains: { type: Array, default: () => [] },  // 清单里的地形
})
defineEmits(['close', 'pick'])

function matchText(match) {
  const parts = []
  if (Array.isArray(match?.typesAny)) parts.push(`场景含 ${match.typesAny.join(' / ')}`)
  if (Array.isArray(match?.weatherAny)) parts.push(`天气含 ${match.weatherAny.join(' / ')}`)
  if (Array.isArray(match?.riskAny)) parts.push(`风险 ${match.riskAny.join(' / ')}`)
  return parts.length ? parts.join('；') : '无（兜底地形）'
}
</script>

<style scoped>
.tl-modal { width: 860px; max-width: 94vw; max-height: 88vh; overflow-y: auto; }
.tl-dim { color: var(--dim); font-weight: normal; font-size: 11px; }
.tl-purpose { font-size: 11px; line-height: 1.6; color: #bbb; margin-bottom: 10px; }
.tl-cols { display: flex; gap: 16px; align-items: flex-start; }
.tl-col { flex: 1; min-width: 0; }
.tl-sub { font-size: 11px; color: var(--accent); margin: 6px 0 4px; }
.tl-table { width: 100%; border-collapse: collapse; font-size: 11px; line-height: 1.5; }
.tl-table td, .tl-table th { border: 1px solid var(--border); padding: 4px 6px; text-align: left; vertical-align: top; }
.tl-table th { color: var(--dim); font-weight: normal; background: #181818; }
.tl-key { color: var(--accent); white-space: nowrap; width: 84px; }
.tl-terrains tbody tr { cursor: pointer; }
.tl-terrains tbody tr:hover td { background: var(--hover); }
.tl-name { white-space: nowrap; color: var(--text); }
.tl-kv { display: flex; gap: 8px; font-size: 11px; line-height: 1.6; margin-top: 4px; }
.tl-kv span:first-child { color: var(--dim); flex-shrink: 0; }
.tl-foot { font-size: 10px; color: #777; margin-top: 10px; }
</style>
