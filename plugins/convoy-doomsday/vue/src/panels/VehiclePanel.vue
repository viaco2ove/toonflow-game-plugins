<script setup lang="ts">
/** ★ 系统面板-载具仓库：编队载具列表（燃料/耐久/载重/状态） */
import { computed } from "vue";

const props = defineProps<{
  /** 载具编队（db.fleet：{id,name,kind,fuel,durability,cargoCap}） */
  fleet?: any[];
  /** 当前主车 id（缺省取第一辆） */
  activeId?: string;
}>();

const list = computed(() => {
  const arr = Array.isArray(props.fleet) ? props.fleet : [];
  return arr.map((v, i) => {
    const fuel = Math.max(0, Math.round(Number(v?.fuel || 0)));
    const dur = Math.max(0, Math.round(Number(v?.durability || 0)));
    const state = dur <= 0 || fuel <= 0 ? "瘫痪" : dur < 30 ? "受损" : "行驶中";
    const stateColor = state === "瘫痪" ? "#ff7a7a" : state === "受损" ? "#ffd76a" : "#7ed07e";
    const active = (props.activeId || arr[0]?.id) === v?.id;
    return { ...v, fuel, dur, state, stateColor, active, idx: i + 1 };
  });
});
</script>

<template>
  <div class="vhp">
    <div v-if="!list.length" class="vhp__empty">车队尚未集结（暂无载具）</div>
    <div v-for="v in list" :key="v.id" class="vhp__card" :class="{ 'vhp__card--on': v.active }">
      <div class="vhp__head">
        <span class="vhp__name">{{ v.active ? "🚗" : "🚙" }} {{ v.name }}</span>
        <span v-if="v.active" class="vhp__tag">使用中</span>
        <span class="vhp__state" :style="{ color: v.stateColor }">{{ v.state }}</span>
      </div>
      <div class="vhp__row"><span class="vhp__k">类型</span><span>{{ v.kind || "载具" }}</span></div>
      <div class="vhp__row">
        <span class="vhp__k">燃料</span>
        <div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: v.fuel + '%', background: v.fuel < 25 ? '#ff7a7a' : '#5a9bff' }"></div></div>
        <span class="vhp__num">{{ v.fuel }}%</span>
      </div>
      <div class="vhp__row">
        <span class="vhp__k">耐久</span>
        <div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: v.dur + '%', background: v.dur < 30 ? '#ffd76a' : '#7ed07e' }"></div></div>
        <span class="vhp__num">{{ v.dur }}%</span>
      </div>
      <div class="vhp__row"><span class="vhp__k">载重上限</span><span>{{ v.cargoCap ?? "—" }}</span></div>
    </div>
  </div>
</template>

<style scoped>
.vhp { display: flex; flex-direction: column; gap: 8px; }
.vhp__empty { color: #93a2b3; font-size: 12px; padding: 12px 4px; }
.vhp__card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 5px; }
.vhp__card--on { border-color: #5a9bff; background: rgba(47,111,208,0.12); }
.vhp__head { display: flex; align-items: center; gap: 8px; }
.vhp__name { font-weight: 600; color: #e8eef5; font-size: 13px; }
.vhp__tag { background: #2f6fd0; color: #fff; font-size: 10px; padding: 1px 7px; border-radius: 8px; }
.vhp__state { margin-left: auto; font-size: 12px; }
.vhp__row { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #cfd8e3; }
.vhp__k { flex: 0 0 60px; color: #93a2b3; }
.vhp__bar { flex: 1 1 auto; height: 8px; background: rgba(255,255,255,0.1); border-radius: 4px; overflow: hidden; }
.vhp__bar-in { height: 100%; border-radius: 4px; transition: width 0.3s; }
.vhp__num { flex: 0 0 38px; text-align: right; color: #e8eef5; }
</style>
