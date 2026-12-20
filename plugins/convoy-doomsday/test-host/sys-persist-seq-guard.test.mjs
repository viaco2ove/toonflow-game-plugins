/**
 * sys-persist-seq-guard.test.mjs —— persistSys 单调序号守门 + 用途标签（v0.7.29，2026-12-20）
 * =====================================================================================
 * 背景（用户实测）：副本物件面板生成「零食推车」（sp_181）成功落库后 10 分钟，
 *   DB sys_state 里这条图库条目**凭空消失**，只剩 7 条旧的入侵种 fresh 图。
 * 真因（宿主侧）：SessionMemoryWorker 在 LLM 窗口期把**旧 stateJson 整行写回**故事行并
 *   bump updateTime → tick 影子缓存判定「外部写入」→ 从过期行重建 → 内存权威态被回滚 →
 *   后续 persistSys 用过期图库把 sys_state 镜像洗掉。
 * 修复两层：
 *   ① 宿主 SessionMemoryWorker 只合并 memoryWorker 字段 + updateTime 守门（宿主仓另测）；
 *   ② 插件 persistSys 单调 _sysSeq 守门：DB 镜像比内存新 → 拒写（本文件覆盖）。
 * 覆盖：
 *   ① 正常落库带 _sysSeq（首次写）
 *   ② 内存被回滚成旧快照（无 _sysSeq/无新条目）→ persistSys 拒写，DB 镜像保住新条目
 *   ③ restoreSys（start）对齐序号与图库后 → 写入恢复，镜像同时含旧条目与新条目
 *   ④ sys_sprite_generate 透传 use=dungeon 落库
 *   ⑤ ai_fresh_sprite（程序生成）产物 use=invasion
 *
 * 运行：node test-host/sys-persist-seq-guard.test.mjs
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/** 有状态的 pluginData 桩：persistSys 读回 prev / fresh 链写回包键都要真存真取 */
const store = new Map();
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 16, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: {
      get: async (k) => store.get(String(k)),
      set: async (k, v) => { store.set(String(k), v); },
    },
    agent: { run: async () => ({ ok: false, error: "no agent" }) },
  },
};

function mirror() {
  return store.get("sys_state") || null;
}

/** 受理型动作：等 pendingOps 出终态（persistSys 在 inner 内 await，done 前必已落库） */
async function runAccepted(st, action, params, timeoutMs = 8000) {
  const r = await handle_action(action, params, st, context);
  const opId = String((r.data && r.data.opId) || "");
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const rec = (st.pendingOps || {})[opId];
    if (rec && rec.status && rec.status !== "running") return { r, rec };
    await new Promise((res) => setTimeout(res, 40));
  }
  return { r, rec: (st.pendingOps || {})[opId] || null };
}

async function gen(st, extra = {}) {
  return runAccepted(st, "sys_sprite_generate", { prompt: "广告贴纸", programmatic: true, ...extra });
}

/* ══════════════════════════════════════════════════════════════
   ① 首次生成 → 镜像带 _sysSeq 与新条目
   ══════════════════════════════════════════════════════════════ */
section("① 正常落库带 _sysSeq");
const boot = await handle_action("init", {}, {}, context);
const liveSt = boot.state;
liveSt.phase = "playing";
liveSt.tick = 11;
const staleSt = JSON.parse(JSON.stringify(liveSt));   // 回滚快照：在生成**前**留档
{
  const a = await gen(liveSt, { source: "npc_ai" });
  ok(a.rec && a.rec.status === "done", "生成受理完成：" + JSON.stringify(a.rec && a.rec.status));
  const m = mirror();
  ok(!!m && Array.isArray(m.spriteGallery) && m.spriteGallery.length === 1, "镜像图库 1 条：" + JSON.stringify(m && m.spriteGallery && m.spriteGallery.length));
  ok(Number(m && m._sysSeq) === 1, "镜像 _sysSeq=1：" + JSON.stringify(m && m._sysSeq));
  ok(m.spriteGallery[0].source === "npc_ai", "条目 source=npc_ai：" + JSON.stringify(m.spriteGallery[0].source));
}

/* ══════════════════════════════════════════════════════════════
   ② 内存被回滚成旧快照 → persistSys 拒写（核心回归）
   ══════════════════════════════════════════════════════════════ */
section("② 回滚内存后 persistSys 拒写");
{
  const b = await gen(staleSt, { source: "npc_ai" });
  ok(b.rec && b.rec.status === "done", "回滚态上生成仍受理完成（内存照常）：" + JSON.stringify(b.rec && b.rec.status));
  const m = mirror();
  ok(Array.isArray(m.spriteGallery) && m.spriteGallery.length === 1, "镜像仍是 1 条（没被过期图库洗掉）：" + JSON.stringify(m.spriteGallery.length));
  ok(String(m.spriteGallery[0].id) === String(mirror().spriteGallery[0].id), "镜像条目还是第一张（零食推车类）：" + String(m.spriteGallery[0].id).slice(0, 18));
  ok(Number(m._sysSeq) === 1, "镜像 _sysSeq 仍为 1（拒写不递增）：" + JSON.stringify(m._sysSeq));
  ok(!Array.isArray(staleSt.spriteGallery) || staleSt.spriteGallery.length === 1, "（内存侧生成照常，不影响玩法）回滚态内存图库=1：" + JSON.stringify(staleSt.spriteGallery && staleSt.spriteGallery.length));
}

/* ══════════════════════════════════════════════════════════════
   ③ restoreSys（start）对齐后 → 写入恢复、镜像合并新旧条目
   ══════════════════════════════════════════════════════════════ */
section("③ restoreSys 对齐后写入恢复");
{
  await handle_action("start", { participants: [] }, staleSt, context);
  // ★ start 内部有一次 void persistSys 异步落地，settle 后再取序号基准（不硬编码绝对值）
  await new Promise((res) => setTimeout(res, 300));
  ok(Array.isArray(staleSt.spriteGallery) && staleSt.spriteGallery.length === 1, "restoreSys 把镜像图库灌回内存：" + JSON.stringify(staleSt.spriteGallery.length));
  // ★ 序号对齐的判据是**相对单调**：内存 ≥ 镜像（start 自身也会 persistSys 递增，不硬编码绝对值）
  ok(Number(staleSt._sysSeq) >= Number(mirror()._sysSeq || 0), "restoreSys 对齐后内存序号 ≥ 镜像：" + JSON.stringify(staleSt._sysSeq) + "/" + JSON.stringify(mirror()._sysSeq));
  const seqBefore = Number(mirror()._sysSeq || 0);
  const c = await gen(staleSt, { source: "npc_ai", use: "dungeon" });
  ok(c.rec && c.rec.status === "done", "对齐后再生成受理完成：" + JSON.stringify(c.rec && c.rec.status));
  const m = mirror();
  ok(Array.isArray(m.spriteGallery) && m.spriteGallery.length === 2, "镜像 2 条（旧条目没丢 + 新条目进来）：" + JSON.stringify(m.spriteGallery.length));
  ok(Number(m._sysSeq) === seqBefore + 1, "镜像 _sysSeq 严格 +1：" + JSON.stringify(m._sysSeq) + "（前=" + seqBefore + "）");
  ok(String(m.spriteGallery[0].use) === "dungeon", "新条目 use=dungeon：" + JSON.stringify(m.spriteGallery[0].use));
}

/* ══════════════════════════════════════════════════════════════
   ④ ai_fresh_sprite（程序生成）产物 use=invasion
   ══════════════════════════════════════════════════════════════ */
section("④ fresh 链产物 use=invasion");
{
  const reqId = "fresh_test_seq_1";
  const { rec } = await runAccepted(liveSt, "ai_fresh_sprite", {
    reqId, target: "mob_test", prompt: "末世废土风格敌意活物「测试锥」：锥形", programmatic: true,
  });
  // fresh 链结果走 pluginData 回包键（state 镜像只是副本）
  const t0 = Date.now();
  let done = null;
  while (Date.now() - t0 < 8000 && !done) {
    done = store.get(`convoy_fresh_sprite_status:${reqId}`) || null;
    if (!done || done.status === "pending") { done = null; await new Promise((res) => setTimeout(res, 40)); }
  }
  ok(!!done && done.status === "done", "fresh 程序生成完成：" + JSON.stringify(done && done.status));
  ok(rec && rec.status === "done", "受理终态 done：" + JSON.stringify(rec && rec.status));
  const g0 = (liveSt.spriteGallery || [])[0] || null;
  ok(!!g0 && String(g0.id).startsWith("sp_fresh_"), "图库头条目是 fresh 链产物：" + String(g0 && g0.id).slice(0, 20));
  ok(!!g0 && String(g0.use) === "invasion", "fresh 产物 use=invasion：" + JSON.stringify(g0 && g0.use));
  ok(!!g0 && String(g0.source) === "npc_program", "fresh 程序生成 source=npc_program：" + JSON.stringify(g0 && g0.source));
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(60)}\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\n失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
