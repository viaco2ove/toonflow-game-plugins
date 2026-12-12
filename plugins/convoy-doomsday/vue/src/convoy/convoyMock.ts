/**
 * convoyMock.ts - 末日车队 · standalone/mock 宿主的 convoy_* action 后端镜像
 *
 * 与 Python 侧 convoy_window/segment/vehicle/events/combat 保持同构：
 *   - 窗口：有符号段轴，current±1 就绪，最多 10 段，淘汰只清 imageUrl
 *   - 段拼装：按种子选模板/天气/时段/风险/敌人宝箱/遭遇类型
 *   - 载具/商店/NPC/分叉/遭遇战：与 Python action 同名同参
 * 状态存于 (state as any).__convoyDb，推送前把顶层键镜像进 mockState。
 */

type Seg = Record<string, any>;
interface ConvoyDb {
  convoy: { current: number; seedBase: string; window: Record<string, Seg>; visited: Record<string, Seg>; party?: Seg[]; segment?: Seg | null };
  fleet: Seg[];
  shop: Seg[];
  npc: Seg | null;
  fork: Seg[];
  money: number;
  battle: Seg | null;
  rewards: Seg | null;
  /** ★ convoy_init 注入的 tbg 设定包（故事专属模板/图鉴/风格前缀，空数组回落内置） */
  templates: Seg[];
  archetypes: Seg[];
  /** ★ npc_ex（2026-12-07）：故事专属路边 NPC 图鉴（含 sprite 形象），空回落内置 NPC_ARCH */
  npcArchetypes: Seg[];
  stylePrefix: string;
}

const TEMPLATES = [
  { id: "ruins_city", type: "废墟城市", weather: ["雾", "夜", "阴"], time: ["黄昏", "夜"], narration: "坍塌的楼宇压住断裂的街道。", danger: 0.6, loot: 2 },
  { id: "highway", type: "高速公路", weather: ["晴", "沙暴"], time: ["午", "昏"], narration: "开裂的柏油路伸向天际。", danger: 0.55, loot: 1 },
  { id: "gas_station", type: "加油站", weather: ["任意"], time: ["晨", "昏"], narration: "歪斜的加油棚还立在路边。", danger: 0.35, loot: 2 },
  { id: "bridge_collapse", type: "桥梁塌方", weather: ["雨夜"], time: ["夜", "昏"], narration: "断桥悬在黑水河上。", danger: 0.7, loot: 1 },
  { id: "farmland", type: "郊野农田", weather: ["昏", "晨"], time: ["晨", "昏"], narration: "荒草没过田埂。", danger: 0.3, loot: 1 },
  // —— 2026-12-07 新增 6 路段模板：type 词与 terrain-list match.typesAny 对齐（雪原/城镇/村落/诡异副本/地下室/异空间）——
  { id: "snow_march", type: "雪原行军", weather: ["暴雪", "任意"], time: ["晨", "昏"], narration: "冰原上只余车队碾出的雪辙，远处的冰峰被风雪抹成灰影。", danger: 0.5, loot: 1 },
  { id: "survivor_town", type: "城镇安全区", weather: ["任意"], time: ["晨", "昏"], narration: "夯土墙圈出灯火，铁门后是末世里罕见的人声。", danger: 0.25, loot: 3 },
  { id: "village_rest", type: "村庄补给", weather: ["任意"], time: ["晨", "昏"], narration: "村口的果树还挂着果，孩童躲在篱笆后打量车队。", danger: 0.2, loot: 2 },
  { id: "haunt_rift", type: "诡异副本", weather: ["夜", "雾"], time: ["夜", "昏"], narration: "血红的地毯铺进黑暗，白骨在两侧排成迎宾的仪仗。", danger: 0.8, loot: 3 },
  { id: "basement_cache", type: "地下室物资", weather: ["任意"], time: ["晨", "昏"], narration: "防空洞的铁门虚掩着，火把照亮墙上手写的物资清单。", danger: 0.3, loot: 3 },
  { id: "void_gap", type: "异空间裂隙", weather: ["任意"], time: ["夜", "昏"], narration: "奥术蓝光在路面上流淌，前车的尾灯消失在折角的尽头。", danger: 0.65, loot: 3 },
];
const ARCHS = [
  { id: "enemy_wanderer", name: "游荡变异体", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 } },
  { id: "enemy_raider", name: "路霸", lv: 2, hp: 55, atk: 9, def: 3, speed: 1.2, bounty: { exp: 16, money: 14 } },
];
const SHOP_POOL = [
  { id: "food", name: "干粮", price: 12, icon: "🍞" },
  { id: "medkit", name: "急救包", price: 28, icon: "🧰" },
  { id: "fuel_can", name: "油桶", price: 22, icon: "🛢" },
  { id: "parts", name: "修理零件", price: 18, icon: "🔧" },
  { id: "blade", name: "近战武器", price: 40, icon: "🗡" },
];
const NPC_ARCH = [
  { id: "trader", attitude: "trade", desc: "愿意用物资交换瓶盖或零件" },
  { id: "rescue", attitude: "rescue", desc: "请求搭车，入队后可担任队员" },
  { id: "refugee", attitude: "neutral", desc: "谨慎观望，可能分享消息" },
  { id: "raider", attitude: "hostile", desc: "索要买路财，不给就动手" },
];
const NPC_NAMES = ["阿岚", "老周", "麦琪", "石头", "妮娜", "大块头", "口哨", "哑叔"];
const FORKS = [
  { branch: "north", label: "北行 · 废墟城区", desc: "搜刮物资概率高，可能遭遇路霸伏击" },
  { branch: "south", label: "南行 · 郊野农田", desc: "路况平缓油耗低，可遇到搭车幸存者" },
];
const WEATHER_FUEL: Record<string, number> = { 雾: 1.1, 夜: 1.2, 沙暴: 1.4, 雨夜: 1.3 };

// ---------- 种子工具（与 Python derive_seed 口径一致：大整数种子） ----------
function seedOf(db: ConvoyDb, seg: number, sessionId = "mock"): number {
  let h = 5381;
  const s = `${db.convoy.seedBase}|${sessionId}|${seg}`;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h;
}
/** mulberry32：确定性伪随机，与 Python random.Random 语义近似（不要求逐位一致） */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 段拼装 ----------
function assemble(db: ConvoyDb, seg: number, neighbor?: Seg): Seg {
  const r = rng(seedOf(db, seg));
  // ★ 优先用 convoy_init 注入的故事专属模板/图鉴（tbg 设定包），空则回落内置兜底；
  //   tbg 字段 danger_bias/loot_tier 与内置 danger/loot 双口径兼容（同 Python SegmentAssembler）。
  const tplPool = db.templates.length ? db.templates : TEMPLATES;
  // ★ 2026-12-10 用户定调：「基础野怪照常刷，扩充野怪额外 50% 追加」——
  //   旧口径「有故事图鉴就 100% 顶替内置池」被否决（用户原话「100% 出扩充实体？
  //   啥意思 非扩充的就不出？？？？」）。基础组固定抽内置 ARCHS，
  //   故事图鉴（db.archetypes）走独立的 exEnemies 掷骰（见下）。
  const archPool = db.archetypes.length ? db.archetypes : ARCHS;
  const tpl = tplPool[Math.floor(r() * tplPool.length)];
  const weather = tpl.weather[Math.floor(r() * tpl.weather.length)];
  const time = tpl.time[Math.floor(r() * tpl.time.length)];
  const danger = Number(tpl.danger ?? tpl.danger_bias ?? 0.4);
  const loot = Number(tpl.loot ?? tpl.loot_tier ?? 1);
  const risk = r() < danger ? "danger" : "safe";
  const arch = ARCHS[Math.floor(r() * ARCHS.length)];
  const enemies: Seg[] = [];
  if (risk === "danger") {
    enemies.push({ ...arch, count: 2 + Math.floor(r() * 3), placement: "entry" });
  } else if (r() < 0.5) {
    enemies.push({ ...arch, count: 1, placement: "loot-ambush" });
  }
  // ★ 剧情.路段.发言.md「生成野怪时有 50% 的机率生成扩充的野怪 实体」（2026-12-10
  //   改为用户定的「额外追加」口径）：与基础组无关，独立掷骰 50% → 追加 1~2 只
  //   故事图鉴野怪（带图鉴名字与数值；拼装器按 spec.exEnemies 摆进对象层）。
  const exEnemies: Seg[] = [];
  if (archPool.length && archPool !== ARCHS && r() < 0.5) {
    const ex = archPool[Math.floor(r() * archPool.length)];
    exEnemies.push({ ...ex, count: 1 + Math.floor(r() * 2), placement: "entry" });
  }
  const chests: Seg[] = [];
  const chestCount = risk === "safe" ? 1 + Math.floor(r() * 2) : r() < 0.5 ? 1 : 0;
  for (let i = 0; i < chestCount; i++) {
    chests.push({ tier: loot, loot: { exp: 10 * loot, money: 8 * loot, item: "干粮" } });
  }
  const roll = r();
  const encounter = roll < 0.12 ? "fork" : roll < 0.28 ? "shop" : roll < 0.45 ? "npc" : "normal";
  // ★ 修正2（2026-12-06）：每段都带 1~3 条「前方岔路」骨架（seed 确定性）——
  //   之前只有 encounter=fork（12%）才有岔路信息，路段页签几乎见不到分叉路卡。
  //   数量 1 时前端单候选直走不弹窗；2~3 条走到右端弹岔路选择（forkPick 现有机制）。
  //   名字/描述由路段信息 agent 润色（convoy-doomsday-roadsection-info 的 forks 输出）。
  const FORK_DIRS = ["北行", "南行", "东行", "西行", "高架", "河底隧道", "旧国道", "林间小道", "河滩便道", "废弃匝道"];
  const FORK_DESTS = ["废墟城区", "塌方隧道", "河边渡口", "加油站废墟", "工业区", "农田保护区", "山口哨站", "水库大坝", "旧商场", "高架桥下"];
  const forkN = 1 + Math.floor(r() * 3);
  const usedDir = new Set<number>();
  const forks = Array.from({ length: forkN }, (_, i) => {
    let di = Math.floor(r() * FORK_DIRS.length);
    while (usedDir.has(di)) di = (di + 1) % FORK_DIRS.length;   // 同段方向不重复
    usedDir.add(di);
    return {
      branch: `f${i + 1}`,
      label: `${FORK_DIRS[di]} · ${FORK_DESTS[Math.floor(r() * FORK_DESTS.length)]}`,
      desc: "路况不明，谨慎前行。",
    };
  });
  // ★ 2026-12-10 用户定调（同上「额外再加」口径）：路边基础 NPC 恢复内置池
  //   （segmentMap 用内置 NPC_POOL 摆），故事图鉴 NPC 改为**额外追加**——
  //   50% 概率抽 1~2 条进 exNpcPool，拼装器把它们当额外对象摆进路段。
  //   旧口径「有图鉴 100% 顶替内置」被否决。两次抽取尽量不同条。
  const exNpcPool: Seg[] = [];
  if (db.npcArchetypes.length && r() < 0.5) {
    const first = db.npcArchetypes[Math.floor(r() * db.npcArchetypes.length)];
    exNpcPool.push(first);
    if (db.npcArchetypes.length > 1) {
      let second = db.npcArchetypes[Math.floor(r() * db.npcArchetypes.length)];
      for (let k = 0; k < 4 && String(second?.id) === String(first?.id); k++) {
        second = db.npcArchetypes[Math.floor(r() * db.npcArchetypes.length)];
      }
      if (String(second?.id) !== String(first?.id)) exNpcPool.push(second);
    }
  }
  return {
    seg, seed: seedOf(db, seg), templateId: tpl.id, type: tpl.type,
    weather, time, risk, encounter, narration: tpl.narration,
    enemies, exEnemies, chests, forks, exNpcPool,
    prompt: `${tpl.type}｜${weather}｜${time}。${tpl.narration}`,
    refImages: neighbor?.imageUrl ? [neighbor.imageUrl] : [], imageUrl: null,
  };
}

// ---------- 战斗（与 convoy_combat.py 同构） ----------
function damage(r: () => number, atk: number, def: number): { dmg: number; crit: boolean } {
  const base = Math.max(1, Math.round(atk * (0.85 + r() * 0.3)) - def);
  const crit = r() < 0.1;
  return { dmg: Math.max(1, Math.round(base * (crit ? 1.5 : 1))), crit };
}
function battleAuto(db: ConvoyDb, battle: Seg): { reports: Seg[]; rewards: Seg } {
  const r = rng(battle.seed);
  const reports: Seg[] = [];
  for (let round = 1; round <= 50; round++) {
    const log: string[] = [];
    const actors: Array<[string, Seg]> = [
      ...battle.enemies.filter((e: Seg) => e.hp > 0).map((e: Seg) => ["enemy", e] as [string, Seg]),
      ...battle.party.filter((a: Seg) => a.hp > 0).map((a: Seg) => ["ally", a] as [string, Seg]),
    ];
    actors.sort((x, y) => (y[1].speed || 1) - (x[1].speed || 1) || (x[0] === "enemy" ? -1 : 1));
    for (const [side, u] of actors) {
      if (u.hp <= 0) continue;
      const targets = (side === "ally" ? battle.enemies : battle.party).filter((t: Seg) => t.hp > 0);
      if (!targets.length) break;
      const tgt = targets[0];
      const hit = damage(r, u.atk, tgt.def);
      tgt.hp = Math.max(0, tgt.hp - hit.dmg);
      log.push(`${u.name} → ${tgt.name} -${hit.dmg}${hit.crit ? "（暴击）" : ""}`);
    }
    const outcome =
      battle.enemies.every((e: Seg) => e.hp <= 0) ? "victory"
        : battle.party.every((a: Seg) => a.hp <= 0) ? "defeat" : "ongoing";
    reports.push({ round, outcome, log });
    if (outcome !== "ongoing") break;
  }
  const victory = battle.enemies.every((e: Seg) => e.hp <= 0);
  const rewards: Seg = victory
    ? {
        victory: true,
        exp: battle.enemies.reduce((s: number, e: Seg) => s + (e.bounty?.exp || 10), 0),
        money: battle.enemies.reduce((s: number, e: Seg) => s + (e.bounty?.money || 8), 0),
        kills: battle.enemies.length,
        items: [],
      }
    : { victory: false, exp: 0, money: 0, items: [] };
  return { reports, rewards };
}

// ---------- 主入口 ----------
export function handleConvoyMock(action: string, params: Record<string, any>, state: any): void {
  const db: ConvoyDb = state.__convoyDb || (state.__convoyDb = {
    convoy: { current: 0, seedBase: "", window: {}, visited: {}, party: [], segment: null },
    fleet: [
      { id: "v1", name: "队长车", kind: "皮卡", fuel: 100, durability: 100, cargoCap: 6 },
      { id: "v2", name: "队友车", kind: "吉普", fuel: 100, durability: 100, cargoCap: 6 },
    ],
    shop: [], npc: null, fork: [], money: 128, battle: null, rewards: null,
    templates: [], archetypes: [], npcArchetypes: [], stylePrefix: "",
  });
  // 旧存档兼容：持久化 db 缺 tbg 注入字段时补默认值
  if (!Array.isArray(db.templates)) db.templates = [];
  if (!Array.isArray(db.archetypes)) db.archetypes = [];
  if (!Array.isArray(db.npcArchetypes)) db.npcArchetypes = [];
  if (typeof db.stylePrefix !== "string") db.stylePrefix = "";
  if (!Array.isArray(db.convoy.party)) db.convoy.party = [];
  const cv = db.convoy;
  const vehicleState = (v: Seg) =>
    v.durability <= 0 || v.fuel <= 0 ? "broken" : v.durability < 30 ? "damaged" : "running";

  switch (action) {
    case "convoy_init": {
      cv.seedBase = String(params.seedBase ?? cv.seedBase ?? "");
      // ★ 收编 entry start 写入的选人编队（state.convoy.party → 账本，镜像时带回前端 MemberPanel）
      if (state.convoy && Array.isArray(state.convoy.party) && state.convoy.party.length) {
        cv.party = state.convoy.party;
      }
      // ★ M5：接收 tbg 设定包（templates/archetypes/stylePrefix/vehicles），
      //   与 entry.py handle_convoy_init 同口径——vehicles 覆盖初始编队。
      if (Array.isArray(params.templates)) db.templates = params.templates.filter(Boolean);
      if (Array.isArray(params.archetypes)) db.archetypes = params.archetypes.filter(Boolean);
      if (Array.isArray(params.npcArchetypes)) db.npcArchetypes = params.npcArchetypes.filter(Boolean);
      if (typeof params.stylePrefix === "string" && params.stylePrefix) db.stylePrefix = params.stylePrefix;
      if (Array.isArray(params.vehicles) && params.vehicles.length) {
        db.fleet = params.vehicles.map((v: Seg, i: number) => ({
          id: String(v.id ?? `v${i + 1}`),
          name: String(v.name ?? `载具${i + 1}`),
          kind: String(v.kind ?? v.name ?? "载具"),
          fuel: Number(v.fuel ?? 100),
          durability: Number(v.durability ?? 100),
          cargoCap: Number(v.cargoCap ?? 6),
        }));
      }
      break;
    }
    case "convoy_drive": {
      const target = Number(params.target ?? 0);
      const pregen = params.pregen === true;   // ★ 预生成：只拼 window，不动 current/segment
      if (!pregen) {
        cv.visited[String(cv.current)] = { ...(cv.visited[String(cv.current)] || {}), lastVisited: cv.current };
        cv.current = target;
      }
      // 就绪邻段：缺则拼装登记（mock 同步生成，无 inflight）
      for (const seg of [target, target - 1, target + 1]) {
        const k = String(seg);
        if (!cv.window[k]) {
          const nb = cv.window[String(target)] || cv.window[String(seg - 1)] || cv.window[String(seg + 1)] || null;
          cv.window[k] = assemble(db, seg, nb);
        }
      }
      // ★ 分叉变体：convoy_drive 带 variant（1~3）→ 单独拼一份 fork 变体路段（种子偏移区分）
      const vno = Math.round(Number(params.variant || 0));
      if (vno > 0) {
        const k = `${target}#${vno}`;
        if (!cv.window[k]) {
          const nb = cv.window[String(target)] || null;
          const m = assemble(db, target, nb);
          cv.window[k] = { ...m, seed: Number(m.seed || 0) + vno * 1019, forkVariant: vno };
        }
      }
      // 淘汰：窗口 > 10 时清离 current 最远端（痕迹保留在 visited）
      const keys = Object.keys(cv.window).map(Number).sort((a, b) => a - b);
      while (keys.length > 10) {
        const drop = (cv.current - keys[0]) >= (keys[keys.length - 1] - cv.current) ? keys[0] : keys[keys.length - 1];
        const meta = cv.window[String(drop)];
        cv.visited[String(drop)] = { ...(cv.visited[String(drop)] || {}), ...meta, imageUrl: undefined };
        delete cv.window[String(drop)];
        keys.splice(keys.indexOf(drop), 1);
      }
      cv.visited[String(target)] = { ...(cv.visited[String(target)] || {}), seg: target, seed: seedOf(db, target) };
      // ★ 当前段 meta 上浮到 convoy.segment（ConvHud 的 segLabel / MemberPanel 路段遭遇数据源）
      if (!pregen) {
        cv.segment = cv.window[String(target)] || cv.visited[String(target)] || null;
        // ★ 修正2：岔路骨架跟「当前段」走——meta.forks 恒有（每段 1~3 条），
        //   镜像 db.fork → state.fork，前端岔路卡/候选直接可用（不再依赖 convoy_fork 先发）
        const curMeta = cv.window[String(target)];
        if (curMeta && Array.isArray(curMeta.forks) && curMeta.forks.length) {
          db.fork = JSON.parse(JSON.stringify(curMeta.forks));
        }
      }
      break;
    }
    case "convoy_register_segment": {
      const k = String(params.seg);
      cv.window[k] = { ...(cv.window[k] || {}), ...(params.meta || {}) };
      cv.visited[k] = { ...(cv.visited[k] || {}), ...cv.window[k], imageUrl: undefined };
      break;
    }
    case "convoy_assemble_segment": {
      const seg = Number(params.seg ?? cv.current + 1);
      const nb = cv.window[String(seg - 1)] || cv.window[String(seg + 1)] || null;
      const meta = assemble(db, seg, nb);
      cv.window[String(seg)] = meta;
      cv.visited[String(seg)] = { ...cv.visited[String(seg)], ...meta, imageUrl: undefined };
      break;
    }
    case "convoy_fleet": {
      const v = db.fleet.find((x) => x.id === params.vehicleId) || db.fleet[0];
      if (!v) break; // fleet 可能已被卖空（convoy_vehicle_fleet_remove），别在 undefined 上写属性
      if (params.op === "consume") v.fuel = Math.max(0, +(v.fuel - 6 * (WEATHER_FUEL[params.weather] || 1)).toFixed(1));
      else if (params.op === "damage") v.durability = Math.max(0, v.durability - Number(params.dmg || 5));
      else if (params.op === "repair" && Number(params.parts || 1) > 0) v.durability = Math.min(100, v.durability + Number(params.amount || 20));
      else if (params.op === "refuel" && Number(params.cans || 1) > 0) v.fuel = Math.min(100, v.fuel + Number(params.units || 30));
      break;
    }
    // ★ 载具功能（2026-12-07）：载具实体宿主侧_spawn/收回/乘坐态（战斗改判在 entry.ts step/damage）
    case "convoy_vehicle_summon": {
      const vid = String(params.vehicleId || "");
      state.entities = Array.isArray(state.entities) ? state.entities : [];
      if (!vid) break;
      const me0 = state.entities.find((e: any) => e.side === "player");
      // ★ V2（2026-12-08 用户要求）：召唤像角色一样出现在玩家角色旁——前端权威位姿随包传（滞后镜像只兜底）
      const px = Number(params.x ?? Number(me0?.x || 0) + 1.6);
      const py = Number(params.y ?? Number(me0?.y || 0) + 1.2);
      // ★ 2026-12-13 修「再次召唤召唤不出来，但提示在身旁」：旧幂等分支是**无声 break**
      //   ——宿主表里还有 veh_id（丢失/远处/旧段残留）时不重建，而前端 toast 照发
      //   「已召唤到身边」= 假成功，车永远不回到玩家身边。
      //   改为：已存在 → 把它**吸附回召唤点**（召唤的语义就是"车到我身边"），
      //   顺带清 vx/vy、复活、刷新形象字段。前端 onSysVehSummon 的 toast 因此变成真话。
      const exist = state.entities.find((e: any) => e.id === `veh_${vid}`);
      if (exist) {
        exist.x = px; exist.y = py;
        exist.vx = 0; exist.vy = 0;
        exist.alive = true;
        exist.side = "vehicle";
        if (params.name) exist.name = String(params.name);
        if (params.image) exist.customSprite = { image: String(params.image), source: "vehicle", createdAt: Date.now() };
        break;
      }
      state.entities.push({
        id: `veh_${vid}`, side: "vehicle", name: String(params.name || "载具"),
        x: px, y: py,
        // ★ 2026-12-10 修复「召唤后载具不出现」：**vx/vy 必须给数值**。
        //   entry.ts step() 的积分阶段对**每个**实体做 `e.x + e.vx * TICK_DT_S`，
        //   载具实体若缺 vx/vy → `undefined * dt = NaN` → 坐标变 NaN →
        //   实体既画不出来（drawX/drawY = NaN），走近扫描（Math.hypot）也恒为 NaN，
        //   于是「召唤后看不见、也走不近、点不出驾驶/乘坐」。
        vx: 0, vy: 0,
        hp: Number(params.hp || 100), maxHp: Number(params.hpMax || params.hp || 100),
        mp: Number(params.mp || 0), maxMp: Number(params.mpMax || params.mp || 0),
        atk: Number(params.atk || 15), def: Number(params.def || 10), level: Number(params.level || 1),
        alive: true, facing: 90,
        customSprite: { image: String(params.image || ""), source: "vehicle", createdAt: Date.now() },
      } as any);
      break;
    }
    case "convoy_vehicle_desummon": {
      const vid = String(params.vehicleId || "");
      state.entities = (state.entities || []).filter((e: any) => e.id !== `veh_${vid}`);
      if (state.vehicleRide?.vehicleId === vid) { state.vehicleRide = null; state.driverMoveTo = null; }
      break;
    }
    case "convoy_vehicle_fleet_remove": {
      // ★ 卖出 fleet 车同步删账本（2026-12-10）：只删车库不删 __convoyDb.fleet，
      //   推送镜像 state.fleet 后 watchFleetImport 下一拍把车当新赠车再导入=「卖了又回来」
      const fid = String(params.fleetId || "").replace(/^fleet_/, "");
      if (fid) db.fleet = db.fleet.filter((f: Seg) => String(f?.id || "") !== fid);
      break;
    }
    case "convoy_vehicle_board": {
      if (params.op === "off") { state.vehicleRide = null; state.driverMoveTo = null; break; }
      const vid = String(params.vehicleId || "");
      if (!vid) break;
      state.vehicleRide = {
        vehicleId: vid,
        mode: String(params.mode || "drive"),
        driverNpc: params.driverNpc ? String(params.driverNpc) : null,
      };
      state.driverMoveTo = null;
      break;
    }
    // ★ 车队招募（2026-12-07）：名单 + 实体化 + 入队。
    // ★ 2026-12-12 用户要求「招募进车队不要自动跟随用户」：
    //   之前招募即把 uid 塞进 partyIds → 宿主 ally AI 走「队伍 anchor」分支 →
    //   角色一路贴着玩家走（截图：林悦跟着林羽）。
    //   现在：仍在队伍名单（cv.recruited，队伍载具页签可管理/可指派驾驶乘车），
    //   但实体打 **noFollow=true** → 宿主 ally AI 对它「原地待命 + 自身感知索敌」，
    //   既不跟随阵位，也不做「跟随脱困 TP」。
    case "convoy_recruit": {
      const uid = String(params.uid || "");
      if (!uid) break;
      cv.recruited = Array.isArray(cv.recruited) ? cv.recruited : [];
      if (!cv.recruited.includes(uid)) cv.recruited.push(uid);
      state.entities = Array.isArray(state.entities) ? state.entities : [];
      const existing = state.entities.find((e: any) => String(e?.uid || e?.id || "") === uid);
      if (!existing) {
        const card = (state.npcs || []).find((n: any) => String(n?.uid || n?.id || "") === uid);
        const me1 = state.entities.find((e: any) => e.side === "player");
        state.entities.push({
          id: uid, uid, side: "ally", name: String(card?.name || params.name || uid),
          x: Number(me1?.x || 0) + 2, y: Number(me1?.y || 0) + 1.5,
          hp: Number(card?.hpCur || card?.hp || 60), maxHp: Number(card?.hpMax || 60),
          mp: Number(card?.mpCur || card?.mp || 20), maxMp: Number(card?.mpMax || 20),
          atk: Number(card?.atk || 10), def: Number(card?.def || 8), level: Number(card?.level || 1),
          alive: true, facing: 270,
          // ★ 招募 = 进队伍但不跟随
          noFollow: true,
        } as any);
      } else {
        // 场上已有该角色（多半是 mapnpc_*/npc_* 中立或友方角色）→ 只打跟随标记
        (existing as any).noFollow = true;
      }
      state.partyIds = Array.isArray(state.partyIds) ? state.partyIds : [];
      if (!state.partyIds.includes(uid)) state.partyIds.push(uid);
      break;
    }
    case "convoy_kick": {
      const uid = String(params.uid || "");
      cv.recruited = (cv.recruited || []).filter((x: string) => x !== uid);
      state.partyIds = (state.partyIds || []).filter((x: any) => String(x) !== uid);
      state.entities = (state.entities || []).filter(
        (e: any) => !(String(e?.uid || "") === uid && e.side === "ally"),
      );
      if (state.vehicleRide?.driverNpc === uid) state.vehicleRide = { ...state.vehicleRide, driverNpc: null };
      break;
    }
    case "convoy_shop":
      if (params.op === "open") {
        const r = rng(Number(params.seed || 0));
        const picks = SHOP_POOL.filter(() => r() < 0.7).slice(0, 4);
        db.shop = (picks.length >= 3 ? picks : SHOP_POOL.slice(0, 3)).map((g) => ({ ...g, stock: 1 + Math.floor(r() * 3) }));
      } else {
        const it = db.shop.find((x) => x.id === params.itemId);
        if (it && it.stock > 0 && db.money >= it.price) { it.stock--; db.money -= it.price; }
      }
      break;
    case "convoy_npc":
      if (params.op === "meet") {
        const r = rng(Number(params.seed || 0));
        // ★ npc_ex（2026-12-07）：故事专属 NPC 图鉴优先（带 name/desc/sprite），回落内置 NPC_ARCH
        const pool = db.npcArchetypes.length ? db.npcArchetypes : NPC_ARCH;
        const a = pool[Math.floor(r() * pool.length)];
        db.npc = {
          ...a,
          name: String(a.name || NPC_NAMES[Math.floor(r() * NPC_NAMES.length)]),
          attitude: String(a.attitude || "neutral"),
        };
      } else {
        const att = db.npc?.attitude;
        if (att === "rescue") {
          const joined = params.choice === "rescue";
          if (joined) state.__convoyDb.party = state.__convoyDb.party || [];
          db.npc = { ...db.npc, outcome: joined ? "rescue" : "neutral", joined };
          // id 唯一性：按数组长度编会撞已卖墓碑（卖出后 length 变短，新赠车顶掉旧 id 被墓碑误杀）；
          // 纯时间戳同毫秒也会撞 → 时间戳+随机位（Math.random 即可，id 是唯一性令牌不需要种子确定性），
          // 再对现存 fleet 查重兜底
          if (joined) {
            let gid = `v${Date.now().toString(36)}${Math.floor(Math.random() * 1679616).toString(36)}`;
            while (db.fleet.some((f: Seg) => String(f?.id || "") === gid)) {
              gid = `v${Date.now().toString(36)}${Math.floor(Math.random() * 1679616).toString(36)}`;
            }
            db.fleet.push({ id: gid, name: db.npc.name, kind: "随行", fuel: 80, durability: 80, cargoCap: 4 });
          }
        } else if (att === "hostile") {
          db.npc = { ...db.npc, outcome: params.choice === "fight" ? "fight" : "extorted", joined: false };
        } else {
          db.npc = { ...db.npc, outcome: params.choice === "trade" ? "trade" : "neutral", joined: false };
        }
      }
      break;
    case "convoy_fork": {
      // ★ 修正2：优先镜像当前段的 meta.forks（每段恒有）；旧兜底 FORKS 洗牌保留
      const curSeg = cv.window[String(cv.current)];
      if (curSeg && Array.isArray(curSeg.forks) && curSeg.forks.length) {
        db.fork = JSON.parse(JSON.stringify(curSeg.forks));
      } else {
        const r = rng(Number(params.seed || 0));
        db.fork = [...FORKS].sort(() => r() - 0.5);
      }
      break;
    }
    case "convoy_battle":
      if (params.op === "start") {
        const segMeta: Seg = params.segMeta || cv.window[String(cv.current)] || {};
        const enemies: Seg[] = [];
        let idx = 0;
        // ★ 2026-12-10「额外再加」口径：回合战斗同样打扩充野怪组（exEnemies 与基础组同场）
        const battleGroups: Seg[] = [
          ...(segMeta.enemies || []),
          ...(Array.isArray((segMeta as any).exEnemies) ? (segMeta as any).exEnemies : []),
        ];
        for (const g of battleGroups) {
          for (let i = 0; i < Number(g.count || 1); i++) {
            enemies.push({ id: `e${++idx}`, name: g.name, lv: g.lv, hp: g.hp, maxHp: g.hp, atk: g.atk, def: g.def, speed: g.speed, bounty: g.bounty, dropTable: g.dropTable });
          }
        }
        db.battle = enemies.length ? {
          seg: segMeta.seg, seed: Number(segMeta.seed || 0),
          party: [{ id: "p1", name: "队长", hp: 120, maxHp: 120, atk: 14, def: 5, speed: 1.5 }],
          enemies,
        } : null;
      } else if (params.op === "round" && db.battle) {
        // 单回合走 battleAuto 的首轮（简化：mock 逐回合推进共用同一路径）
        const one = battleAuto(db, JSON.parse(JSON.stringify(db.battle)));
        db.battle = null;
        db.rewards = one.rewards;
      } else if (params.op === "auto") {
        if (db.battle) {
          const { rewards } = battleAuto(db, db.battle);
          if (rewards.victory) {
            db.money += rewards.money;
            const k = String(db.battle.seg ?? cv.current);
            cv.visited[k] = { ...(cv.visited[k] || {}), battle: { kills: rewards.kills, exp: rewards.exp, money: rewards.money } };
          }
          db.battle = null;
          db.rewards = rewards;
        }
      }
      break;
    case "convoy_seg_enter": {
      // ★ 路段实体化（fs 横板化）：前端切进路段 N 时，把该段地图上生成的补给箱落到 state.chests
      //   （替换上一段的箱子）；安全段箱子带 ambush=1~2 → 开箱时刷野怪（entry.ts 宝箱结算处）
      const segN = Number(params.seg ?? cv.current);
      const prev = Array.isArray(state.chests) ? state.chests : [];
      state.chests = prev.filter((c: any) => !String(c?.id || "").startsWith("chest_seg_"));
      const ambushArch = (cv.segment?.enemies || []).find((g: Seg) => g.placement === "loot-ambush") || null;
      (Array.isArray(params.chests) ? params.chests : []).forEach((c: any, i: number) => {
        state.chests.push({
          id: `chest_seg_${segN}_${i}`, x: Number(c.x) || 0, y: Number(c.y) || 0, opened: false,
          tier: Number(c.tier || 1), loot: c.loot || { exp: 10, money: 8, item: "干粮" },
          ambush: Math.max(0, Number(c.ambush || 0)),
          ambushArch: ambushArch ? { name: ambushArch.name, lv: ambushArch.lv, hp: ambushArch.hp, atk: ambushArch.atk, def: ambushArch.def, bounty: ambushArch.bounty } : null,
          seg: segN,
        });
      });
      break;
    }
    default:
      return; // 非 convoy action 不动状态
  }

  // 镜像顶层键，push() 时前端 store 才能同步
  state.convoy = JSON.parse(JSON.stringify(cv));
  state.fleet = JSON.parse(JSON.stringify(db.fleet));
  state.shop = db.shop;
  state.npc = db.npc;
  state.fork = db.fork;
  state.money = db.money;
  state.battle = db.battle;
  state.rewards = db.rewards;
  // ★ 载具功能（2026-12-07）：招募名单镜像（前端队伍页/领队读取）
  state.recruited = JSON.parse(JSON.stringify(cv.recruited || []));
}
