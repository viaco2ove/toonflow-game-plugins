/**
 * dungeon-gen-entry.test.mjs —— AI 生成占位/进入链/AI 骰子（2026-12-16 用户反馈五条）
 * ================================================================
 *   ① 生成占位：startGenEntry 落「生成中」条目（genState/genParams/占号）
 *   ② 生成中不淘汰：占位条目最旧且未锁定 → pickEvictable 跳过它
 *   ③ markGenState：failed 带原因 / ok 转正
 *   ④ 生成不自动进入：generateDungeon（preset 分支）返回 key，不发 sys_dungeon_enter
 *   ⑤ enterSavedDungeon：没档说「还没生成完成」；有档 → 发 sys_dungeon_enter 带实时位姿
 *   ⑥ AI 骰子：agent 成功 → 表单归一化；agent 失败 → ok=false + 原因（前端本地骰兜底）
 *
 * 运行：node test-host/dungeon-gen-entry.test.mjs
 */
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync, readFileSync as io, writeFileSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(resolve(tmpdir(), "dgngen-"));

/* ── 打包 dungeonFlow.ts + storyMap.ts 到**同一个 bundle** ──
   （分开打包 → 两个模块实例 → 各自一份地图包注册表，测不到注册行为） */
const sentTicks = [];
// ★ pluginData 回声桩：tf_plugin_data → 立即回 tf_plugin_data_result（内存 map 承载数据）
const pdStore = new Map();
let pdSeq = 0;
const msgHandlers = [];
globalThis.window = {
  addEventListener: (_t, fn) => { msgHandlers.push(fn); },
  setInterval: (fn, ms) => globalThis.setInterval(fn, Math.min(ms || 200, 50)),
  clearInterval: (id) => globalThis.clearInterval(id),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
  parent: {
    postMessage(msg) {
      sentTicks.push(msg);
      try {
        if (msg && msg.type === "tf_plugin_data") {
          const reqId = msg.reqId;
          const key = String(msg.dataKey || "");
          if (msg.op === "set") pdStore.set(key, msg.value);
          const value = msg.op === "get" ? pdStore.get(key) : undefined;
          setTimeout(() => {
            globalThis.window.dispatchEvent({ type: "message", data: {
              type: "tf_plugin_data_result", reqId, ok: true, value, keys: msg.op === "keys" ? [...pdStore.keys()] : undefined,
            } });
          }, 5);
        }
      } catch { /* 桩内异常忽略 */ }
    },
  },
};
// dispatchEvent 直接分发给 toonflowJsApi 的监听（它 addEventListener("message", ...) 在 window 上）
globalThis.window.dispatchEvent = (ev) => {
  for (const fn of msgHandlers) { try { fn(ev); } catch { /* 桩内异常忽略 */ } }
};
globalThis.location = { search: "" };
const PUB = resolve(__dirname, "..", "vue", "public");
globalThis.fetch = async (url) => {
  const u = String(url || "");
  const m = u.match(/maps\/(dungeon\/[A-Za-z0-9_.-]+\.json)/) || u.match(/(index\.json)$/);
  if (!m) return { ok: false };
  const f = resolve(PUB, "maps", m[1]);
  try {
    const txt = io(f, "utf-8");   // io = readFileSync 别名
    return { ok: true, json: async () => JSON.parse(txt) };
  } catch (e) {
    return { ok: false };
  }
};

const flowFile = resolve(outDir, "dungeonFlow.mjs");
const entryFile = resolve(outDir, "combinedEntry.ts");
writeFileSync(entryFile, [
  `export * from ${JSON.stringify(resolve(__dirname, "..", "vue/src/storyMap.ts"))};`,
  `export * from ${JSON.stringify(resolve(__dirname, "..", "vue/src/convoy/dungeonFlow.ts"))};`,
].join("\n"), "utf-8");
execSync(
  `npx esbuild "${entryFile}" --bundle --format=esm --outfile="${flowFile}" ` +
  `--loader:.png=dataurl --loader:.json=json`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" },
);
const flow = await import(`file://${flowFile.replace(/\\/g, "/")}`);
const storyMap = { getStoryMapRaw: flow.getStoryMapRaw };

const storeFile = resolve(outDir, "convoyDungeon.mjs");
execSync(`npx esbuild vue/src/convoy/convoyDungeon.ts --bundle --format=esm --outfile="${storeFile}"`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" });
const { createDungeonStore, DUNGEON_SAVE_PREFIX, DUNGEON_INDEX_KEY } = await import(`file://${storeFile.replace(/\\/g, "/")}`);


let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/** ★ 与 dungeonFlow 的 dungeonRuntime 同源：直接挂在回声桩的 pdStore 上 */
function makeStorage() {
  return {
    get: async (k) => pdStore.get(k),
    set: async (k, v) => { pdStore.set(k, v); },
    remove: async (k) => { pdStore.delete(k); },
  };
}

function resetPd() { pdStore.clear(); sentTicks.length = 0; }

function makeSave(key, over = {}) {
  return {
    ver: 2, key, kind: "story", subtype: "quest", source: "agent",
    title: `副本 ${key}`, savedAt: Date.now(),
    tiled: { width: 20, height: 10, layers: [{ type: "tilelayer", data: new Array(200).fill(1) }] },
    spec: { title: `副本 ${key}`, objectives: [], rewards: [] },
    spawns: [], ...over,
  };
}

/* ══════════════════════════════════════════════════════════════
   ① 生成占位
   ══════════════════════════════════════════════════════════════ */
section("① startGenEntry 落「生成中」占位");
{
  resetPd();
  const st = makeStorage();
  const store = createDungeonStore(st);
  const entry = await store.startGenEntry({
    key: "convoyDungeonGen_t1",
    title: "无人超市",
    kind: "story",
    subtype: "weird",
    genParams: { title: "无人超市", subtype: "weird", genMode: "agent_img" },
  });
  ok(entry.genState === "generating", "占位条目 genState=generating");
  ok(entry.dungeonDataNo > 0, "占位条目已占数据编号：" + entry.dungeonDataNo);
  ok(entry.genParams && entry.genParams.genMode === "agent_img", "genParams 快照已存（重新生成要用）");
  const list = await store.listAll();
  ok(list.length === 1 && list[0].title === "无人超市", "索引里可见（面板能显示「生成中」）");
}

/* ══════════════════════════════════════════════════════════════
   ② 生成中不淘汰
   ══════════════════════════════════════════════════════════════ */
section("② 生成中的条目不被淘汰");
{
  resetPd();
  const st = makeStorage();
  const store = createDungeonStore(st);
  // 占位条目（最旧、未锁定）
  const gen = await store.startGenEntry({ key: "convoyDungeonGen_t2", title: "生成中副本", kind: "story", subtype: "quest" });
  // 9 个正常旧档（把名额占满，占位条目 lastVisitAt 最旧）
  for (let i = 0; i < 9; i++) {
    const save = makeSave(`convoyDungeon_t2_${i}`);
    save.savedAt = Date.now();
    await store.saveDungeon(save);
    const list = await store.listAll();
    const e = list.find((x) => x.key === save.key);
    if (e) e.lastVisitAt = Date.now() + i * 1000;   // 都比占位条目新
    await store.markGenState("__noop__", "ok");     // 触发一次索引写回无副作用
  }
  // 第 11 个新档（名额满 10）→ 应淘汰「最旧的正常档」而不是生成中的占位
  const mid = await store.listAll();
  await store.saveDungeon(makeSave("convoyDungeon_t2_new"));
  const after = await store.listAll();
  ok(after.some((e) => e.key === gen.key), "占位条目（最旧）没被淘汰");
  ok(!after.some((e) => e.key === "convoyDungeon_t2_0"), "被淘汰的是最旧的正常档");
}

/* ══════════════════════════════════════════════════════════════
   ③ markGenState
   ══════════════════════════════════════════════════════════════ */
section("③ markGenState 失败/转正");
{
  resetPd();
  const st = makeStorage();
  const store = createDungeonStore(st);
  const key = "convoyDungeonGen_t3";
  await store.startGenEntry({ key, title: "封死的教学楼", kind: "story", subtype: "weird" });
  await store.markGenState(key, "failed", "原型插画生成失败（402 欠费）");
  let list = await store.listAll();
  ok(list[0].genState === "failed" && list[0].genError.includes("402"), "失败带原因（面板显示 ✗ 生成失败（…））");
  // ★ 进度文案（2026-12-17）：生成中要能看到「正在生原型插画」这类阶段
  await store.markGenState(key, "generating", "", "正在生原型插画");
  list = await store.listAll();
  ok(list[0].genProgress === "正在生原型插画", "生成进度写入索引（面板显示阶段）：" + String(list[0].genProgress));
  await store.markGenState(key, "ok");
  list = await store.listAll();
  ok(!list[0].genState && !list[0].genError && !list[0].genProgress, "转正后 genState/genError/genProgress 全清掉");
}

/* ══════════════════════════════════════════════════════════════
   ④ 生成不自动进入
   ══════════════════════════════════════════════════════════════ */
section("④ generateDungeon 不再自动进入");
{
  resetPd();
  sentTicks.length = 0;
  const r = await flow.generateDungeon({ genMode: "preset", kind: "story", subtype: "quest", title: "测试副本" });
  ok(r.ok === true && !!r.key, "preset 分支落档成功返回 key");
  const enterTicks = sentTicks.filter((m) => (m.data || {}).action === "sys_dungeon_enter" || (m.action === "sys_dungeon_enter"));
  ok(enterTicks.length === 0, `没有发 sys_dungeon_enter（生成≠进入，${sentTicks.length} 个 tick 里 0 个 enter）`);
  ok(String(r.msg).includes("进入」"), "msg 提示去储存位进入：" + String(r.msg).slice(0, 40));
}

/* ══════════════════════════════════════════════════════════════
   ⑤ enterSavedDungeon
   ══════════════════════════════════════════════════════════════ */
section("⑤ enterSavedDungeon 生成型进入链");
{
  resetPd();
  const st = makeStorage();
  const store = createDungeonStore(st);
  const key = "convoyDungeonGen_t5";
  // 没档（还在生成中）→ 说清状态
  const r1 = await flow.enterSavedDungeon(key);
  ok(r1.ok === false && String(r1.msg).includes("还没有生成完成"), "没档 → 提示还没生成完成：" + String(r1.msg).slice(0, 40));
  // 落正式档 → 发 enter
  await store.saveDungeon(makeSave(key, { source: "agent", title: "封死的教学楼" }));
  sentTicks.length = 0;
  const r2 = await flow.enterSavedDungeon(key);
  ok(r2.ok === true, "有档 → 进入成功：" + r2.msg);
  const enterTick = sentTicks.find((m) => JSON.stringify(m).includes("sys_dungeon_enter"));
  ok(!!enterTick, "发了 sys_dungeon_enter");
  const body = JSON.stringify(enterTick || {});
  ok(body.includes("fromX"), "带实时位姿（fromX/fromY 回程锚点）");
  // ★ 2026-12-17：进入必须把地图注册进地图包 —— 否则宿主切图后 loadLevelByName
  //   找不到 → 「关卡 xxx 加载失败（地图文件缺失）」（用户实测）。
  const reg = storyMap.getStoryMapRaw(key);
  ok(!!reg, "进入时地图已注册进地图包（getStoryMapRaw 命中）");
}

/* ══════════════════════════════════════════════════════════════
   ⑥ AI 骰子
   ══════════════════════════════════════════════════════════════ */
section("⑤a2 提示词落档（spec.prompt / risk / 生成参数透传）");
{
  resetPd();
  sentTicks.length = 0;
  const r = await flow.generateDungeon({
    genMode: "fallback", kind: "story", subtype: "quest", dangerLv: 2,
    title: "测试猎场", desc: "这里曾有人打猎", props: "陷阱坑、兽箱", events: "破布条",
    prompt: "夜班规则：旧诊所只在灯亮时营业", risk: "danger",
  });
  ok(r.ok === true && !!r.key, "fallback 生成成功（零 LLM）：" + String(r.msg).slice(0, 30));
  const st = makeStorage();
  const store2 = createDungeonStore(st);
  const loaded = await store2.loadDungeon(r.key);
  ok(loaded.status === "ok", "生成档已落库");
  const sp = (loaded.save || {}).spec || {};
  ok(sp.prompt === "夜班规则：旧诊所只在灯亮时营业", "提示词落档 spec.prompt（修改弹窗可见可改）：" + String(sp.prompt).slice(0, 30));
  ok(sp.risk === "danger", "risk 落档（编辑弹窗回显高危）");
  ok(String(sp.title) === "测试猎场", "玩家起的名字不被兜底覆盖");
}

section("⑤c 生成链落档：spec 存 protoRef / design / genMode（重生成与回显的依赖）");
{
  resetPd();
  sentTicks.length = 0;
  const r = await flow.generateDungeon({
    genMode: "fallback", kind: "story", subtype: "weird", dangerLv: 2,
    title: "落档检查村", desc: "检查落档字段", prompt: "提示词在此",
  });
  ok(r.ok === true && !!r.key, "fallback 生成成功");
  const st = makeStorage();
  const store2 = createDungeonStore(st);
  const loaded = await store2.loadDungeon(r.key);
  ok(loaded.status === "ok", "档已落库");
  const sp = (loaded.save || {}).spec || {};
  ok(sp.genMode === "fallback", "spec.genMode 落档（修改面板回显生成方式）：" + sp.genMode);
  ok(!!sp.design && !!sp.design.room, "spec.design 落档（重新生成地图 json 的依据）");
  ok(typeof sp.seed === "number", "spec.seed 落档（重生成换 seed 重掷布局）");
  ok("protoRef" in sp, "spec.protoRef 字段存在（AI 原型图模式才有值）");
}

section("⑤d 副本实体形象写回（applyDungeonEntitySprite 纯函数）");
{
  const spec = { weird: {
    boss: { id: "b1", name: "千年柳妖", sprite: "" },
    mobs: [{ id: "m1", name: "柳丝人", sprite: "" }],
    npcs: [{ id: "n1", name: "守井老妪", sprite: "" }],
  } };
  ok(flow.applyDungeonEntitySprite(spec, "boss", "b1", "images/presets/x.png") === true, "写回 BOSS 形象");
  ok(spec.weird.boss.sprite === "images/presets/x.png", "BOSS.sprite 已写");
  ok(flow.applyDungeonEntitySprite(spec, "mob", "m1", "asset:sp_1") === true, "写回野怪形象");
  ok(spec.weird.mobs[0].sprite === "asset:sp_1", "mobs[0].sprite 已写");
  ok(flow.applyDungeonEntitySprite(spec, "npc", "n1", "asset:sp_2") === true, "写回 NPC 形象");
  ok(spec.weird.npcs[0].sprite === "asset:sp_2", "npcs[0].sprite 已写");
  ok(flow.applyDungeonEntitySprite(spec, "mob", "不存在", "x") === false, "不存在的实体 → 不命中（不误写）");
  // ★ 2026-12-20 语义：image 空串 = 清除形象（clearDungeonEntitySprite 走同一函数），命中实体返回 true
  ok(flow.applyDungeonEntitySprite(spec, "boss", "b1", "") === true, "空图片 → 清除形象（返回 true）");
  ok(spec.weird.boss.sprite === "", "空图片 → boss.sprite 已清空");
}

section("⑤b 防嵌套预检（在副本里点进入 → 明确提示先离开）");
{
  globalThis.window.__FS_DEBUG__ = { state: { dungeonContext: { title: "狩猎委托" } } };
  sentTicks.length = 0;   // 只统计拦截期间的发送
  const g1 = await flow.enterSavedDungeon("convoyDungeonGen_t5");
  ok(g1.ok === false && String(g1.msg).includes("狩猎委托"), "enterSavedDungeon 拦截并带当前副本名：" + String(g1.msg).slice(0, 44));
  ok(String(g1.msg).includes("离开副本"), "提示里说了「先离开副本」");
  const g2 = await flow.enterPresetDungeon("cafe");
  ok(g2.ok === false && String(g2.msg).includes("离开副本"), "enterPresetDungeon 同样拦截");
  const g3 = await flow.enterSpaceCabin("veh_1", "cockpit");
  ok(g3.ok === false && String(g3.msg).includes("离开副本"), "enterSpaceCabin 同样拦截");
  const ticksDuringGuard = sentTicks.filter((m) => JSON.stringify(m).includes("sys_dungeon_enter"));
  ok(ticksDuringGuard.length === 0, "拦截时不发 sys_dungeon_enter（不会出现「正在进入」假提示）");
  delete globalThis.window.__FS_DEBUG__;
}

section("⑤c 本地骰贴提示词（AI 失败兜底也要与提示词相关）");
{
  const typesFile = resolve(outDir, "dungeonTypes.mjs");
  execSync(`npx esbuild vue/src/convoy/dungeonTypes.ts --bundle --format=esm --outfile="${typesFile}"`,
    { cwd: resolve(__dirname, ".."), stdio: "pipe" });
  const types = await import(`file://${typesFile.replace(/\\/g, "/")}`);
  const rolled = types.rollDungeonForm({
    kind: "story", subtype: "weird", genMode: "preset", dangerLv: 2,
    title: "", desc: "", props: "", events: "", weather: "雾", time: "黄昏", risk: "safe",
    prompt: "幽灵村：夜里所有灯笼自己亮起来",
    weirdOrigin: "", weirdHeart: "", weirdTruthCount: 3, weirdRuleCount: 4,
    weirdHasBoss: true, weirdMobCount: 2, weirdNpcCount: 1, weirdSurviveSec: 60,
  }, 20260101);
  ok(String(rolled.title) === "幽灵村", "名字取提示词短名（不照抄整句）：" + rolled.title);
  ok(String(rolled.weirdOrigin).includes("幽灵村"), "诡异来源含提示词");
  ok(String(rolled.desc).startsWith("幽灵村"), "背景以短名开头");
  ok(!String(rolled.title).includes("，"), "副本名不含逗号断句（实测旧版把整句当名字）");
  const noHint = types.rollDungeonForm({
    kind: "story", subtype: "weird", genMode: "preset", dangerLv: 2,
    title: "", desc: "", props: "", events: "", weather: "雾", time: "黄昏", risk: "safe",
    prompt: "",
    weirdOrigin: "", weirdHeart: "", weirdTruthCount: 3, weirdRuleCount: 4,
    weirdHasBoss: true, weirdMobCount: 2, weirdNpcCount: 1, weirdSurviveSec: 60,
  }, 20260101);
  ok(!String(noHint.desc).startsWith("幽灵村"), "提示词为空 → 不注入（纯素材池）");
}

section("⑥ rollDungeonFormAI");
{
  resetPd();
  // 宿主不在（测试环境无 pendingOps 推回）→ awaitOpResult 走超时 → ok=false + 超时原因
  const r = await flow.rollDungeonFormAI({ kind: "story", subtype: "weird", dangerLv: 2 });
  ok(r.ok === false, "无宿主回执 → 失败（前端会 toast 原因并走本地骰兜底）");
  ok(String(r.msg).includes("AI 骰子失败"), "失败文案带「AI 骰子失败（原因）」：" + String(r.msg).slice(0, 40));
  // ★ 骰子请求必须带上玩家填的提示词（2026-12-17 实测：漏传 → AI 与提示词无关）
  sentTicks.length = 0;
  await flow.rollDungeonFormAI({ kind: "story", subtype: "weird", dangerLv: 2, prompt: "柳树村，boss是千年柳树精" });
  const diceTick = sentTicks.find((m) => JSON.stringify(m).includes("sys_dungeon_dice"));
  ok(!!diceTick, "发了 sys_dungeon_dice");
  ok(diceTick && JSON.stringify(diceTick).includes("柳树村，boss是千年柳树精"), "请求里带了玩家提示词");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
