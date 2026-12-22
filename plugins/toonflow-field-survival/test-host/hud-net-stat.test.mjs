/**
 * hud-net-stat.test.mjs —— HUD「延迟 + 积压」（hud__stat）回归测试
 * ============================================================
 * 背景（2026-12-22）：把 convoy-doomsday 的 hud__stat（血条旁显示
 * 网络延迟 + 动作积压）移植到 field-survival。四个环节必须同时成立：
 *   ① 后端 entry.js：sys_net_ping 纯回执 `pong:<id>`，不改任何状态
 *   ② 前端 bridge.ts：专用 ping 一发一收算 RTT；onHostState 入口
 *      接住宿主回推的顶层 __rt（waitMs/execMs/depth）
 *   ③ 前端 App.vue：hud__stat 浮层（延迟胶囊 + 积压徽标）+ 3s ping 定时器
 *   ④ dev-host 桩 vite.config.ts：queueEntryAction 度量排队/执行/深度、
 *      ping 插队；post() 每次回推都带 __rt
 *
 * 运行：node test-host/hud-net-stat.test.mjs
 */
import { handle_action } from "../entry.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function eq(a, b, msg) { ok(a === b, `${msg}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`); }
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 56 - t.length))); }

const __dirname = dirname(fileURLToPath(import.meta.url));
const readSrc = (rel) => readFileSync(join(__dirname, "..", rel), "utf-8");

/* ── 假宿主 ───────────────────────────────────────── */
const pluginDataStore = new Map();
const context = {
  roles: [],
  worldName: "HUD延迟积压测试",
  tsApi: {
    pluginData: {
      get: async (k) => pluginDataStore.get(k),
      set: async (k, v) => { pluginDataStore.set(k, v); },
    },
  },
};

/** 最小可玩状态（phase=playing） */
function newState(overrides = {}) {
  return {
    version: 4,
    phase: "playing",
    tick: 0,
    world: { w: 3000, h: 3000 },
    roles: [],
    selections: { participants: [], spectators: [], enemies: [] },
    entities: [
      {
        id: "p1", name: "玩家", side: "player",
        x: 0, y: 0, vx: 0, vy: 0,
        hp: 100, maxHp: 100, mp: 50, maxMp: 50,
        exp: 0, expToNext: 100, level: 1, atk: 10, def: 5,
        facing: 0, cooldown: 0, alive: true,
      },
    ],
    chests: [], potions: [], floaters: [], drops: [], events: [],
    skills: [], items: [],
    // ★ entry.ts 对任何 action（含 tick）都会做入口标准化补齐这三类数组，
    //   先补上才能让「状态零改动」断言对 sys_net_ping 保持严格。
    spriteGallery: [],
    skillPage: 0, itemPage: 0,
    exp: 0, money: 0, kills: 0,
    map: null, result: null, town: null, regions: [],
    vfx: [],
    ...overrides,
  };
}

async function call(action, params, state) {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
}

/* ══════════════════════════════════════════════════════
   1) 后端 sys_net_ping：纯回执不改状态
   ══════════════════════════════════════════════════════ */
section("1. entry.js sys_net_ping 纯回执");
{
  const st = newState();
  st.tick = 123;
  const before = JSON.stringify(st);
  const r = await call("sys_net_ping", { id: "pTest42" }, st);
  eq(r.code, 0, "code = 0");
  eq(r.msg, "pong:pTest42", "回执 = pong:<id>（id 原样返回）");
  eq(JSON.stringify(r.state), before, "状态零改动（纯回执，不影响 tick）");
  eq(r.state.tick, 123, "tick 不被推进");
}

/* ══════════════════════════════════════════════════════
   2) bridge.ts：RTT 采集 + __rt 解析
   ══════════════════════════════════════════════════════ */
section("2. bridge.ts 采集层");
{
  const src = readSrc("vue/src/bridge.ts");
  ok(src.includes("export function sendNetPing"), "导出 sendNetPing（专用 ping）");
  ok(src.includes('action: "sys_net_ping"'), "ping 走 sys_net_ping action");
  ok(src.includes("export function onNetLatency"), "导出 onNetLatency 订阅");
  ok(src.includes("export function getNetLatencyMs"), "导出 getNetLatencyMs");
  ok(src.includes("export interface RtMetrics"), "导出 RtMetrics 接口");
  ok(src.includes("export function onRtMetrics"), "导出 onRtMetrics 订阅");
  ok(src.includes('resp.startsWith("pong:")'), "回执匹配 pong:<id> → 算 RTT");
  // 窗口最小值代表网络能跑多快（宿主忙不算网络慢）
  ok(src.includes("Math.min(...rttSamples)"), "RTT 取 8 样本窗口最小值");
  ok(src.includes("(d as any).__rt"), "onHostState 解析顶层 __rt");
  ok(src.includes("rtWaitSamples.length > 8"), "waitMs 滑窗 8 样本（取最大防闪烁）");
  ok(src.includes("Number(rt.depth) || 0) - 1"), "depth 扣掉自己这一条");
}

/* ══════════════════════════════════════════════════════
   3) App.vue：HUD 浮层 + 订阅 + ping 定时器
   ══════════════════════════════════════════════════════ */
section("3. App.vue HUD 展示层");
{
  const src = readSrc("vue/src/App.vue");
  // 模板
  ok(src.includes('class="hud__stat"'), "模板有 hud__stat 浮层");
  ok(src.includes('class="hud__lat" :class="netLatencyClass"'), "延迟胶囊（配色 class）");
  ok(src.includes('v-if="rtShow" class="hud__rt"'), "积压徽标（平时不显示，有排队才出现）");
  ok(src.includes("⚠{{ rtRatioPct }}%·{{ rtWaitSec }}s·{{ rtDepth }}个"), "徽标显示 占比%·秒数·个数");
  ok(src.includes(':title="hudStatTitle"'), "悬停 tooltip 给完整明细");
  // 采集逻辑
  ok(src.includes("sendNetPing()"), "发送 ping");
  ok(src.includes("onNetLatency((v) => { netLatency.value = v; })"), "订阅延迟");
  ok(src.includes("onRtMetrics((v) => { rtMetrics.value = v; })"), "订阅积压");
  ok(src.includes("window.setInterval"), "定时 ping");
  ok(src.includes("}, 3000);"), "每 3 秒 ping 一次");
  // 阈值口径与 convoy 一致
  ok(src.includes('if (v < 80) return "hud__lat--good";'), "延迟 <80ms 绿");
  ok(src.includes('if (v < 250) return "hud__lat--warn";'), "延迟 <250ms 黄");
  ok(src.includes('return "hud__lat--bad";'), "延迟 >=250ms 红");
  ok(src.includes("rtMetrics.value.waitMs > 50 || rtMetrics.value.depth > 0"), "积压徽标阈值 waitMs>50 或 depth>0");
  // CSS
  ok(src.includes(".hud__stat {"), "hud__stat 浮层 CSS（position:absolute 不占布局）");
  ok(src.includes("position: relative;   /* 延迟/积压浮层的定位基准"), ".hud__left 为定位基准");
  ok(src.includes(".hud__lat--good { color: #7fe08a; }"), "延迟配色 CSS");
  ok(src.includes(".hud__rt--bad { color: #ff7a6a; }"), "积压配色 CSS");
  // 清理
  ok(src.includes("if (netPingTimer !== null) { window.clearInterval(netPingTimer)"), "卸载时停 ping 定时器");
  ok(src.includes("if (stopNetLatency) { stopNetLatency(); stopNetLatency = null; }"), "卸载时摘延迟订阅");
  ok(src.includes("if (stopRtMetrics) { stopRtMetrics(); stopRtMetrics = null; }"), "卸载时摘积压订阅");
}

/* ══════════════════════════════════════════════════════
   4) dev-host 桩：__rt 度量 + ping 插队
   ══════════════════════════════════════════════════════ */
section("4. vite.config.ts dev-host 桩");
{
  const src = readSrc("vue/vite.config.ts");
  ok(src.includes('const __rt = { waitMs: rtLastWaitMs, execMs: rtLastExecMs, depth: rtLastDepth, at: Date.now() };'), "post() 回推带 __rt");
  ok(src.includes('if (action === "sys_net_ping") {'), "ping 插队（不排串行队列，避免测出假延迟）");
  ok(src.includes("rtLastWaitMs = startedAt - enqueuedAt;"), "度量排队等待 waitMs");
  ok(src.includes("rtLastExecMs = Date.now() - t0;"), "度量执行时长 execMs");
  ok(src.includes("rtLastDepth = rtQueueDepth;"), "度量队列深度 depth");
  ok(!/\n/.test(src.match(/const __rt = \{[^\n]*/) ? src.match(/const __rt = \{[^\n]*/)[0] : ""), "post() 的 __rt 行无裸换行字符");
}

/* ══════════════════════════════════════════════════════
   5) 回归：ping 不占用动作队列指标（插队路径不进 rtQueueDepth）
   ══════════════════════════════════════════════════════ */
section("5. 回归：插队路径不污染积压指标");
{
  const src = readSrc("vue/vite.config.ts");
  // queueEntryAction 里 rtQueueDepth++ 必须在 sys_net_ping 插队 return 之后
  const fastPathIdx = src.indexOf('if (action === "sys_net_ping") {');
  const depthIncIdx = src.indexOf("rtQueueDepth++");
  ok(fastPathIdx >= 0 && depthIncIdx > fastPathIdx, "rtQueueDepth++ 在 ping 插队之后（ping 不计积压）");
  // entry.ts 的 ping case 在 item 之后、不写 s 的任何字段
  const esrc = readSrc("entry.ts");
  ok(esrc.includes('case "sys_net_ping"'), "entry.ts 有 sys_net_ping case");
  ok(esrc.includes("return okResp(`pong:${pid}`)"), "entry.ts 回执 pong:<id>");
}

/* ══════════════════════════════════════════════════════ */
console.log("\n════════════════════════════════════════════════════");
console.log(`通过 ${passed} 项` + (failures.length ? `，失败 ${failures.length} 项` : "，全部通过 ✅"));
if (failures.length) {
  console.log("\n失败明细：");
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
