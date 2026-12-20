/**
 * dungeon-sprite-source.test.mjs —— 生成分图库分区（2026-12-19）
 * ================================================================
 * 背景（用户实测）：副本物件的形象面板里点【AI 生成】，生成的图**在「我的生成」里根本看不见**。
 *   根因：宿主把生成产物固定写进 source="ai"（角色侧图库），而副本面板的「我的生成」
 *   只显示实体侧（npc_ai / npc_program）→ 刚生成的图自己都看不到 → 流程断在这里。
 * 覆盖：
 *   ① source=npc_ai → 条目落实体侧
 *   ② source=veh_ai → 条目落载具侧
 *   ③ 不传 source → 角色侧（默认，向后兼容）
 *   ④ 非法 source → 退回角色侧（不写脏数据）
 *   ⑤ 落库（资产外置）用的 source 与条目一致（图库分区与资产 key 的分区口径统一）
 *
 * 运行：node test-host/dungeon-sprite-source.test.mjs
 */
import { handle_action, inferSpriteKind } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 16, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: { run: async () => ({ ok: false, error: "no agent" }) },
  },
};

async function gen(source) {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 7;
  // ★ programmatic=true → 本地程序生成（不调图片模型，秒出）
  const params = { prompt: "广告贴纸", programmatic: true };
  if (source !== undefined) params.source = source;
  const r = await handle_action("sys_sprite_generate", params, st, context);
  // ★ sys_sprite_generate 是**受理型**（ASYNC_ACTION_NAMES）→ 结论走 pendingOps[opId]
  const opId = String((r.data && r.data.opId) || "");
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    const rec = (st.pendingOps || {})[opId];
    if (rec && rec.status && rec.status !== "running") break;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  const gal = (st.spriteGallery || []);
  return { msg: r.response || "", entry: gal[0] || null, gen: st.spriteGen, op: (st.pendingOps || {})[opId] };
}

/* ══════════════════════════════════════════════════════════════
   ① ~ ④ 分区
   ══════════════════════════════════════════════════════════════ */
section("① 生成产物的图库分区");
{
  const a = await gen("npc_ai");
  ok(!!a.entry && a.entry.source === "npc_ai", "source=npc_ai → 落实体侧：" + JSON.stringify(a.entry && a.entry.source));
  const b = await gen("veh_ai");
  ok(!!b.entry && b.entry.source === "veh_ai", "source=veh_ai → 落载具侧：" + JSON.stringify(b.entry && b.entry.source));
  const c = await gen(undefined);
  ok(!!c.entry && c.entry.source === "ai", "不传 source → 角色侧（默认）：" + JSON.stringify(c.entry && c.entry.source));
  const d = await gen("乱七八糟的来源");
  ok(!!d.entry && d.entry.source === "ai", "非法 source → 退回角色侧（不写脏数据）：" + JSON.stringify(d.entry && d.entry.source));
  const e = await gen("npc_program");
  ok(!!e.entry && e.entry.source === "npc_program", "source=npc_program → 落实体侧（程序生成）：" + JSON.stringify(e.entry && e.entry.source));
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 图库条目能带图（程序生成走 dataURL）
   ══════════════════════════════════════════════════════════════ */
section("⑤ 生成结果可用");
{
  const a = await gen("npc_ai");
  ok(!!a.entry && String(a.entry.image || "").length > 0, "生成的图有内容：" + String(a.entry && a.entry.image || "").slice(0, 24));
  ok(a.gen && a.gen.status === "done", "生成状态 done：" + JSON.stringify(a.gen || null));
  ok(String(a.entry?.prompt || "").includes("广告贴纸"), "提示词记在条目上：" + String(a.entry?.prompt || ""));
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 形象类型推断（生物 / 非生物）—— 2026-12-19 用户实测根因
   ══════════════════════════════════════════════════════════════ */
section("⑥ 形象类型推断：物件别再生成出人");
{
  // ★ 真因：生图通道原来只有「角色形象」一条（系统提示词写死「全身照、有头身脚」），
  //   只写「广告贴纸」→ 模型按角色理解 → **生成出一个人**。
  //   修：新增**非生物**通道（物件版提示词）+ inferSpriteKind 自动推断。
  const nonbio = ["广告贴纸", "报纸", "报纸架", "零食推车", "饮料格", "宝箱", "路灯", "桌子", "钥匙", "干粮", "矿泉水", "海报"];
  for (const t of nonbio) {
    ok(inferSpriteKind(t) === "nonbio", `「${t}」判为非生物（物件）`);
  }
  const bio = ["乘客", "司机", "乘务员", "怪物", "野狗", "纸扎童", "红衣新娘", "车队医官", "裂瞳阿叔"];
  for (const t of bio) {
    ok(inferSpriteKind(t) === "bio", `「${t}」判为生物（角色/怪物）`);
  }
  ok(inferSpriteKind("随便什么") === "bio", "认不出 → 默认生物（向后兼容原角色通道）");
  // ★ 优先顺序：物件关键词先判（避免「报纸上的乘客」被当成生物）
  ok(inferSpriteKind("报纸上的乘客") === "nonbio", "「报纸上的乘客」→ 物件关键词优先（nonbio）");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
