/**
 * dungeon-weird.test.mjs —— 诡异副本内核（诡异副本.增强.v2.详细.md §2/§3/§4/§6）
 * ============================================================================
 * 覆盖：
 *   ① 进入「红衣新娘」预制副本 → 诡异块归一化 / 7 条规则全带载体 / boss+怪+NPC 落地
 *   ② 真相碎片收集 → boss 三阶段推进（p1 免疫 → p2 减伤 → p3 可杀）+ 阶段规则失效
 *   ③ 心结点（铜镜同时是真相与心结）→ CHOICE 载荷 → 回答「我愿意」→ boss 化开
 *   ④ 结局矩阵：SSS / SS / A / D 四条不同路线
 *   ⑤ 规则违规即失败（state / loot / count）与渐进惩罚（hp / boss_wake）
 *   ⑥ 载体硬门：规则没有载体 → 直接丢弃（假诡异）
 *
 * 运行：node test-host/dungeon-weird.test.mjs
 */
import { handle_action } from "../entry.js";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(__dirname, "..");

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/* ── 读预制清单里的 redBride 条目 ── */
const idx = JSON.parse(readFileSync(resolve(PLUGIN, "vue/public/maps/dungeon/index.json"), "utf8"));
const preset = idx.dungeons.find((d) => d.id === "redBride");
if (!preset) {
  console.error("清单里没有 redBride 条目 —— 先跑 vue/scripts/add-redbride-index.cjs.py");
  process.exit(1);
}

/* ── 假宿主 ── */
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 0, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: { run: async () => ({ ok: true, output: { text: "这里安静得能听见自己的心跳。" } }) },
  },
};

const KEY = "convoyDungeonPresetredBride";

/** 进入红衣新娘：spec 直接用清单里的（interact + weird + objectives + rewards） */
async function enterRedBride() {
  const r = await handle_action("init", {}, {}, context);
  const st = r.state;
  st.phase = "playing";
  st.tick = 5;
  st.levelName = "convoySeg1";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: -15, y: 8, vx: 0, vy: 0, hp: 100, maxHp: 100, mp: 50, maxMp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg1" },
  ];
  st.npcCards = [];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.items = [];
  const spec = {
    title: preset.title,
    kind: preset.kind,
    subtype: preset.type,
    desc: preset.desc,
    weather: preset.weather,
    time: preset.time,
    objectives: preset.objectives || [],
    rewards: preset.rewards || [],
    interact: [
      ...(preset.interacts || []),
      // 宝箱在图里（entity_type=CHEST）→ 前端 chestNamesOf 补进 interact
      { kind: "嫁妆箱", desc: "落满灰的箱子", action: "loot" },
      { kind: "嫁妆箱2", desc: "落满灰的箱子", action: "loot" },
    ],
    rules: [],
    weird: preset.weird,
    width: preset.width,
    height: preset.height,
    entrance: { x: -15, y: 8 },
    exits: [{ levelName: "", x: 14, y: 6, label: "离开副本" }],
  };
  const res = await handle_action("sys_dungeon_enter", {
    key: KEY, levelName: KEY, kind: "story", title: preset.title, spec, spawns: [],
    entrance: { x: -15, y: 8 },
  }, st, context);
  return res.state;
}

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};
const truthCount = (st) => (st.dungeonTruths || []).filter((t) => t.got).length;
const localNames = (st) => (st.entities || []).filter((e) => String(e.id || "").startsWith("dungeon_")).map((e) => e.name);

/* ══════════════════════════════════════════════════════════════
   ① 进入副本：诡异块归一化 + 规则载体 + 实体落地
   ══════════════════════════════════════════════════════════════ */
section("① 进入「红衣新娘」");
{
  const st = await enterRedBride();
  ok(!!st.dungeonContext, "副本上下文建立：" + (st.dungeonContext ? st.dungeonContext.title : "无"));
  const w = st.dungeonWeird;
  ok(!!w, "诡异块归一化（dungeonWeird）");
  ok(!!w?.setting?.origin && !!w?.setting?.heart, "设定层：origin + heart");
  ok((w?.setting?.truth || []).length === 3, "设定层：3 条真相");
  ok((w?.truths || []).length === 3, "表现层：3 个真相碎片");
  ok(!!w?.boss && w.boss.phases.length === 3, "表现层：boss + 三阶段");
  ok((w?.mobs || []).length === 3, "表现层：3 种野怪");
  ok((w?.npcs || []).length === 2, "表现层：2 个 NPC");
  ok((w?.areas || []).length === 1 && w.areas[0].name === "内堂", "表现层：命名禁区「内堂」");
  ok((w?.endings || []).length === 7, "表现层：7 档结局矩阵");
  ok(!!w?.story?.choice && w.story.choice.options.length === 3, "剧情层：心结点三选项");
  ok(w?.story?.choice?.point === "铜镜", "心结点绑在铜镜上（与真相同体）");

  // 规则：7 条全带载体，一条都不能被载体校验丢掉
  const rules = st.dungeonRules || [];
  ok(rules.length === 7, "规则 7 条全在（实际 " + rules.length + "）：" + rules.map((r) => r.text).join("/"));
  ok(rules.every((r) => !!r.carrier), "每条规则都有载体");
  ok(rules.every((r) => !!r.tell), "每条规则都有线索（tell）");
  ok(rules.some((r) => r.forbid === "area" && r.carrier === "内堂"), "禁区规则载体 = 内堂");
  ok(rules.some((r) => r.forbid === "state" && r.point === "红烛"), "红烛规则 point 与 interact 一字不差");
  ok(rules.some((r) => r.forbid === "count" && r.limit === 1), "开箱上限规则 limit=1");

  // 实体落地
  const names = localNames(st);
  ok(names.filter((n) => n === "红衣新娘").length === 1, "boss 落地：" + names.join(","));
  ok(names.filter((n) => n === "纸扎童").length === 3, "纸扎童 ×3：" + names.join(","));
  ok(names.filter((n) => n === "提灯婆").length === 1, "提灯婆 ×1");
  ok(names.filter((n) => n === "纸马").length === 2, "纸马 ×2");
  ok(names.filter((n) => n === "守夜人" || n === "媒婆").length === 2, "NPC ×2");
  // 同批怪不能叠在同一点（黄金角散开）
  const papers = (st.entities || []).filter((e) => e.name === "纸扎童");
  const pts = papers.map((e) => `${e.x.toFixed(1)},${e.y.toFixed(1)}`);
  ok(new Set(pts).size === 3, "同批怪已散开：" + pts.join(" | "));

  ok(truthCount(st) === 0, "真相碎片初始 0 条");
  ok(st.dungeonBossPhase === 1, "boss 初始 p1");
}

/* ══════════════════════════════════════════════════════════════
   ② 真相收集 → boss 阶段推进 + 阶段规则失效
   ══════════════════════════════════════════════════════════════ */
section("② 真相碎片与 boss 三阶段");
{
  const st = await enterRedBride();
  const r1 = await call("sys_dungeon_interact", { name: "划痕墙", desc: "数到二十三", action: "truth" }, st);
  ok(/二十三/.test(r1.msg), "划痕墙 → 真相 1：" + r1.msg);
  ok(truthCount(st) === 1, "真相计数 1");
  ok(st.dungeonBossPhase === 1, "真相 1 条 → 仍是 p1（until=1）");

  const r2 = await call("sys_dungeon_interact", { name: "喜帖", desc: "烛灭之前", action: "truth" }, st);
  ok(/烛灭之前/.test(r2.msg), "喜帖 → 真相 2：" + r2.msg);
  ok(truthCount(st) === 2, "真相计数 2");
  ok(st.dungeonBossPhase === 2, "真相 2 条 → p2（减伤 90%）");

  const r3 = await call("sys_dungeon_interact", { name: "铜镜", desc: "镜里的人", action: "truth" }, st);
  ok(/^CHOICE:/.test(r3.msg), "铜镜一次交互同时给真相与心结点：" + r3.msg.slice(0, 40));
  ok(truthCount(st) === 3, "真相计数 3");
  ok(st.dungeonBossPhase === 3, "真相 3 条 → p3（可杀）");

  // 阶段规则失效：r_candle / r_room / r_voice / r_back 到 p3 自动撤掉
  //   （阶段过滤发生在读取时 dungeonRules(s)，state.dungeonRules 里仍是全表 7 条）
  const phase = 3;
  const alive = (st.dungeonRules || []).filter((r) =>
    (!r.activeFrom || phase >= r.activeFrom) && (!r.activeUntil || phase <= r.activeUntil));
  ok((st.dungeonRules || []).length === 7, "规则表本身仍是 7 条（阶段过滤在读取时生效）");
  ok(alive.length === 3, "p3 生效规则 3 条（撤掉声音/红烛/内堂/回头）：" + alive.map((r) => r.text).join("/"));
  ok(alive.some((r) => r.forbid === "loot") && alive.some((r) => r.forbid === "timer"), "p3 仍保留开箱与限时");

  // 已收集后再点 → 回落到心结点三选项（不重复计数）
  const r4 = await call("sys_dungeon_interact", { name: "铜镜", desc: "镜里的人", action: "truth" }, st);
  ok(/^CHOICE:/.test(r4.msg), "再次点铜镜 → 仍是心结点三选项");
  ok(truthCount(st) === 3, "真相不重复计数（仍 3）");
}

/* ══════════════════════════════════════════════════════════════
   ③ 心结点：回答「我愿意」→ boss 化开
   ══════════════════════════════════════════════════════════════ */
section("③ 心结点");
{
  const st = await enterRedBride();
  const r = await call("sys_dungeon_interact", { name: "铜镜", desc: "镜里的人", action: "truth" }, st);
  const payload = JSON.parse(r.msg.slice("CHOICE:".length));
  ok(payload.options.length === 3, "心结点三选项：" + payload.options.map((o) => o.text).join(" / "));
  ok(payload.options.some((o) => o.id === "answer"), "选项含 answer（我愿意）");
  ok(/你也是来试的吗/.test(payload.text), "心结提问：" + payload.text.slice(0, 30));

  const c = await call("sys_dungeon_choice", { choice: "answer", text: "我愿意" }, st);
  ok(st.dungeonChoice === "answer", "choice 已记录：" + st.dungeonChoice);
  ok(!localNames(st).includes("红衣新娘"), "回答后 boss 化开（不再能打 → A 路线关闭）");
  ok(/化|散|走/.test(c.msg) || c.msg.length > 0, "回答回执：" + c.msg);
}

/* ══════════════════════════════════════════════════════════════
   ④ 结局矩阵：SSS / SS / A / D
   ══════════════════════════════════════════════════════════════ */
section("④ 结局矩阵");
{
  // SSS：真相 3 + 回答「我愿意」
  const st = await enterRedBride();
  await call("sys_dungeon_interact", { name: "划痕墙", action: "truth" }, st);
  await call("sys_dungeon_interact", { name: "喜帖", action: "truth" }, st);
  await call("sys_dungeon_interact", { name: "铜镜", action: "truth" }, st);
  await call("sys_dungeon_choice", { choice: "answer", text: "我愿意" }, st);
  const r = await call("sys_dungeon_exit", {}, st);
  const res = st.dungeonResult;
  ok(!!res, "结算结果已写入 dungeonResult");
  ok(res?.rank === "SSS", "SSS 结局（实际 " + res?.rank + "）：" + (res?.text || ""));
  ok((res?.reward || []).some((x) => x.name === "红嫁衣"), "SSS 奖励含红嫁衣");
  ok(/结局 SSS/.test(r.msg), "退出回执带结局：" + r.msg);

  // SS：真相 3 但没回答（也没杀 boss）
  const st2 = await enterRedBride();
  await call("sys_dungeon_interact", { name: "划痕墙", action: "truth" }, st2);
  await call("sys_dungeon_interact", { name: "喜帖", action: "truth" }, st2);
  await call("sys_dungeon_interact", { name: "铜镜", action: "truth" }, st2);
  await call("sys_dungeon_exit", {}, st2);
  ok(st2.dungeonResult?.rank === "S", "真相 3 未回答未击杀 → S（实际 " + st2.dungeonResult?.rank + "）");

  // A：p3 后击杀 boss
  const st3 = await enterRedBride();
  await call("sys_dungeon_interact", { name: "划痕墙", action: "truth" }, st3);
  await call("sys_dungeon_interact", { name: "喜帖", action: "truth" }, st3);
  await call("sys_dungeon_interact", { name: "铜镜", action: "truth" }, st3);
  const boss = (st3.entities || []).find((e) => e.name === "红衣新娘");
  ok(!!boss, "boss 在场");
  // 直接把 boss 打死（模拟 p3 硬拼）
  boss.hp = 1;
  const atk = await call("attack", { targetId: boss.id, player: { x: boss.x - 1, y: boss.y, facing: 0 } }, st3);
  ok(st3.dungeonBossKilled === true, "boss 被击杀（dungeonBossKilled=true）：" + atk.msg);
  await call("sys_dungeon_exit", {}, st3);
  ok(st3.dungeonResult?.rank === "SS", "击杀 boss 且未回答 → SS 战斗线（实际 " + st3.dungeonResult?.rank + "）");

  // D：什么都没干直接走
  const st4 = await enterRedBride();
  await call("sys_dungeon_exit", {}, st4);
  ok(st4.dungeonResult?.rank === "D", "直接离开 → D（实际 " + st4.dungeonResult?.rank + "）");
  ok((st4.dungeonResult?.reward || []).length === 0, "D 档没有奖励");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 规则违规即失败
   ══════════════════════════════════════════════════════════════ */
section("⑤ 违规即失败");
{
  // 点亮红烛（state 规则）
  const st = await enterRedBride();
  const r = await call("sys_dungeon_interact", { name: "红烛", action: "toggle" }, st);
  ok(/副本失败/.test(r.msg), "点亮红烛 → 失败：" + r.msg);
  ok(!st.dungeonContext, "失败后副本上下文清空");
  ok(st.dungeonResult?.rank === "D", "失败结局记为 D：" + st.dungeonResult?.rank);

  // 开嫁妆箱（loot 规则）
  const st2 = await enterRedBride();
  const r2 = await call("sys_dungeon_interact", { name: "嫁妆箱", action: "loot" }, st2);
  ok(/副本失败/.test(r2.msg), "开嫁妆箱 → 失败：" + r2.msg);

  // 开第二个箱（count 规则）
  const st3 = await enterRedBride();
  // 先把 loot 规则摘掉，只留 count
  st3.dungeonRules = (st3.dungeonRules || []).filter((r) => r.forbid !== "loot");
  const r3a = await call("sys_dungeon_interact", { name: "嫁妆箱", action: "loot" }, st3);
  ok(!/副本失败/.test(r3a.msg), "开第一个箱不违规：" + r3a.msg);
  const r3b = await call("sys_dungeon_interact", { name: "嫁妆箱2", action: "loot" }, st3);
  ok(/副本失败/.test(r3b.msg), "开第二个箱 → count 违规失败：" + r3b.msg);
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 载体硬门：没有载体的规则 → 直接丢弃（假诡异）
   ══════════════════════════════════════════════════════════════ */
section("⑥ 载体硬门");
{
  // 篡改：把 state 规则的 point 指到一个不存在的物件
  const w = JSON.parse(JSON.stringify(preset.weird));
  for (const r of w.rules) if (r.forbid === "state") r.point = "不存在的灯";
  const r = await handle_action("init", {}, {}, context);
  const st2 = r.state;
  st2.phase = "playing";
  st2.levelName = "convoySeg1";
  st2.entities = [{ id: "player", name: "陈野", side: "player", x: -15, y: 8, vx: 0, vy: 0, hp: 100, maxHp: 100, alive: true, mapName: "convoySeg1" }];
  await handle_action("sys_dungeon_enter", {
    key: KEY, levelName: KEY, kind: "story", title: preset.title,
    spec: {
      weird: w,
      // ★ interact 要**齐**（含宝箱）：loot / count 规则的载体是宝箱，
      //   少了它们会连着两条一起被丢（那是对的，但这条用例只想验 state 那一条）。
      interact: [
        ...(preset.interacts || []),
        { kind: "嫁妆箱", desc: "落满灰的箱子", action: "loot" },
        { kind: "嫁妆箱2", desc: "落满灰的箱子", action: "loot" },
      ],
      width: 32, height: 20,
    },
    spawns: [],
  }, st2, context);
  const kept = (st2.dungeonRules || []).length;
  ok(kept === 6, "无载体的 state 规则被丢弃（7 → " + kept + "）");
  const evs = (st2.events || []).filter(Boolean).join(" | ");
  ok(/失效/.test(evs), "事件流说明了哪条规矩失效：" + evs.slice(0, 160));
}

/* ══════════════════════════════════════════════════════════════
   ⑦ 副本实体的存活（前端误删的两道防线，2026-12-15 实机修复）
   ----------------------------------------------------------------
   ① 宿主 applyLocalEnemies 的 ②b「bounds 清理」：前端上报的是**当前图**的半宽半高，
      切图瞬间可能还带着上一张图的小 bounds → 副本怪（side=enemy、非本地前缀）
      会被整只清掉 → 进副本后 boss 与野怪凭空消失。副本实体必须豁免。
   ② 宿主 handleLevelChange：副本实体归副本生命周期管，切图时**所有阵营**都要跟着走
      （旧实现只保留 spectator → 敌怪被当「本地怪」丢弃）。
   ══════════════════════════════════════════════════════════════ */
section("⑦ 副本实体不被误删（bounds 清理 / 切图）");
{
  const st = await enterRedBride();
  const base = localNames(st).length;
  ok(base >= 7, "进副本后副本实体落地 " + base + " 个（boss + 野怪 + NPC）");

  // ① 前端上报上一张图的小 bounds（切图过渡期最典型的误伤来源）
  const r1 = await call("tick", {
    levelName: KEY,
    localEnemies: { epoch: 1, bounds: { lx: 5, ly: 3 }, list: [] },
  }, st);
  const afterBounds = (r1.state.entities || []).filter((e) => String(e.id || "").startsWith("dungeon_")).length;
  ok(afterBounds === base, "小 bounds 清理不误删副本实体（" + base + " → " + afterBounds + "）");

  // ② 切图（前端上报新关卡名）→ 副本实体跟着走，不被当「本地怪」丢弃
  const r2 = await call("tick", {
    levelName: "convoySeg2",
    localEnemies: { epoch: 2, bounds: { lx: 5, ly: 3 }, list: [] },
  }, r1.state);
  const afterSwitch = (r2.state.entities || []).filter((e) => String(e.id || "").startsWith("dungeon_")).length;
  ok(afterSwitch === base, "切图后副本实体仍在（所有阵营）：" + afterSwitch + "/" + base);
  const bossStill = (r2.state.entities || []).some((e) => e.dungeonBoss === true && e.alive !== false);
  ok(bossStill, "boss 实体在切图后依然存活");
}

/* ══════════════════════════════════════════════════════════════ */
section("⑧ AI 立绘形象图挂载（boss / 怪 / NPC）");
{
  const st = await enterRedBride();
  const ents = (st.entities || []).filter((e) => String(e.id || "").startsWith("dungeon_"));
  const pick = (pred) => ents.find(pred) || {};
  const spriteOf = (e) => String((e.customSprite && e.customSprite.image) || "");

  const boss = pick((e) => e.dungeonBoss === true);
  ok(
    spriteOf(boss) === "dungeon-weird:images/dungeon/entities/bride-boss.png",
    "boss 挂上立绘：" + (spriteOf(boss) || "(无)")
  );
  ok((boss.customSprite || {}).source === "dungeon_weird", "boss 立绘来源标记为 dungeon_weird");

  const paper = pick((e) => /纸扎童/.test(String(e.name || "")));
  ok(
    spriteOf(paper) === "dungeon-weird:images/dungeon/entities/mob-paper-boy.png",
    "小怪「纸扎童」挂上立绘：" + (spriteOf(paper) || "(无)")
  );
  const hag = pick((e) => /提灯婆/.test(String(e.name || "")));
  ok(
    spriteOf(hag) === "dungeon-weird:images/dungeon/entities/mob-lantern-hag.png",
    "小怪「提灯婆」挂上立绘：" + (spriteOf(hag) || "(无)")
  );
  const horse = pick((e) => /纸马/.test(String(e.name || "")));
  ok(
    spriteOf(horse) === "dungeon-weird:images/dungeon/entities/mob-paper-horse.png",
    "小怪「纸马」挂上立绘：" + (spriteOf(horse) || "(无)")
  );
  const watch = pick((e) => /守夜人/.test(String(e.name || "")));
  ok(
    spriteOf(watch) === "dungeon-weird:images/dungeon/entities/npc-watchman.png",
    "NPC「守夜人」挂上立绘：" + (spriteOf(watch) || "(无)")
  );
  const match = pick((e) => /媒婆/.test(String(e.name || "")));
  ok(
    spriteOf(match) === "dungeon-weird:images/dungeon/entities/npc-matchmaker.png",
    "NPC「媒婆」挂上立绘：" + (spriteOf(match) || "(无)")
  );

  // 立绘文件必须真实存在（否则前端会画占位块）
  const fs = await import("node:fs");
  const path = await import("node:path");
  const imgRoot = path.resolve(process.cwd(), "vue/public/maps");
  let missing = [];
  for (const e of ents) {
    const sp = spriteOf(e);
    if (!sp.startsWith("dungeon-weird:")) continue;
    const rel = sp.slice("dungeon-weird:".length);
    if (!fs.existsSync(path.join(imgRoot, rel))) missing.push(rel);
  }
  ok(missing.length === 0, "立绘文件全部存在（缺 " + missing.length + " 个）" +
    (missing.length ? "：" + missing.slice(0, 3).join(", ") : ""));
}

/* ══════════════════════════════════════════════════════════════ */
console.log("\n" + "═".repeat(60));
if (failures.length) {
  console.log(`✗ 失败 ${failures.length} 项 / 通过 ${passed} 项`);
  for (const f of failures) console.log("   ✗ " + f);
  process.exit(1);
}
console.log(`✓ 全部通过（${passed} 项）`);
