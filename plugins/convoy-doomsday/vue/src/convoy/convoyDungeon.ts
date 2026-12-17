/**
 * convoyDungeon.ts —— 末日车队 · 副本储存位（数据层 / M0）
 * ============================================================
 * 设计文档：md/curr_design/convoy-doomsday/副本/副本设计.详细.md
 *
 * 口径（与「路段储存位」同构但**完全独立**，见文档 §3）：
 *   · 10 个储存位名额（convoy_settings.dungeonCacheMax，1~30 可配，默认 10）
 *       → 管「面板上排队显示多少个生成型副本」
 *   · 100 份存档总量（convoy_settings.dungeonArchiveMax，默认 100）
 *       → 管数据库里 convoy_dungeon_map:* 的总条目数（**含空间副本**）
 *   · 「$ 位置 / # 数据」：$0..$9 是槽位（不是身份），#dataNo 是数据编号（永远 +1 永不复用）
 *   · 空间副本：**不占名额**（kind="space"），但**照样存数据库**、**参与总量淘汰**
 *   · 淘汰顺序：名额位淘汰「生成型未锁定里最久未访问的」；
 *              总量淘汰「先生成型未锁定 → 再空间副本」，全锁定则不淘汰并拒绝新生成
 *
 * 与路段储存位的对应关系（文档 §3.1）：
 *   convoy_segmap:<key>          →  convoy_dungeon_map:<key>
 *   convoy_segmap_index          →  convoy_dungeon_index
 *   convoy_settings.dataNoSeq    →  convoy_settings.dungeonDataNoSeq
 *   withSegIndexLock             →  withIndexLock（本文件）
 *   regenAt 过期档                →  regenAt（本文件，副本重生成时用）
 *
 * ★ 本文件**不 import 任何浏览器模块**（不碰 window / toonflowJsApi），
 *   存储通道由调用方注入 → 可以在 Node 里直接打包做单测（test-host/dungeon-storage.test.mjs）。
 */

/** 副本存档 key 前缀 */
export const DUNGEON_SAVE_PREFIX = "convoy_dungeon_map:";
/** 副本索引（= 储存位顺序，也是总量计数的依据） */
export const DUNGEON_INDEX_KEY = "convoy_dungeon_index";
/** 空间副本映射表（spaceId → 关卡名 / 归属载具 / 交互点） */
export const DUNGEON_SPACES_KEY = "convoy_spaces";
/** 设置项与路段共用同一个 key（读写必须合并，见 patchSettings） */
export const DUNGEON_SETTINGS_KEY = "convoy_settings";

/** 存档格式版本（非 2 视为坏档丢弃） */
export const DUNGEON_SAVE_VER = 2;

/** 名额位上限默认值（面板可调 1~30） */
export const DUNGEON_SLOT_MAX_DEFAULT = 10;
export const DUNGEON_SLOT_MAX_MIN = 1;
export const DUNGEON_SLOT_MAX_MAX = 30;
/** 存档总量上限默认值（含空间副本） */
export const DUNGEON_ARCHIVE_MAX_DEFAULT = 100;
export const DUNGEON_ARCHIVE_MAX_MIN = 10;
export const DUNGEON_ARCHIVE_MAX_MAX = 500;

/** 读档超时（ms）：超时**不等于没档**，调用方不得据此判定「无档」去重新生成 */
export const DUNGEON_READ_TIMEOUT_MS = 2500;

/** 存储通道（由调用方注入：前端注入 toonflowJsApi.pluginData，单测注入内存 Map） */
export interface DungeonStorage {
  get(key: string): Promise<any>;
  set(key: string, value: any): Promise<void>;
  remove(key: string): Promise<void>;
}

export type DungeonKind = "story" | "space";
export type DungeonSource = "preset" | "sample" | "agent" | "mixed" | "fallback";

/** 副本生成模式（文档 §2.4） */
export type DungeonGenMode = "auto" | "agent" | "preset" | "sample" | "fallback";
export type DungeonContentMode = "auto" | "agent" | "preset";
export type DungeonCountMode = "auto" | "fixed";

const GEN_MODES: DungeonGenMode[] = ["auto", "agent", "preset", "sample", "fallback"];
const CONTENT_MODES: DungeonContentMode[] = ["auto", "agent", "preset"];
const COUNT_MODES: DungeonCountMode[] = ["auto", "fixed"];

/** 索引条目（「系统-副本」面板直接读它渲染） */
export interface DungeonIndexEntry {
  key: string;              // 副本身份：convoyDungeon<dataNo> / convoySpace<spaceId>
  dungeonDataNo: number;    // ★ 数据编号：永远 +1 永不复用
  kind: DungeonKind;        // story 生成型 / space 空间副本
  subtype: string;          // quest|pure_story|weird|cockpit|cargo|...
  source: DungeonSource;    // preset|sample|agent|mixed|fallback
  title: string;            // 副本名
  presetId?: string;        // ★ 预制副本 id（面板「进入」要用它重新解析地图集清单）
  savedAt: number;          // 存档生成/更新时间
  lastVisitAt: number;      // ★ 最近一次进入时间（淘汰判据，不能用 savedAt）
  visitedCount: number;     // 进入次数
  locked: boolean;          // 玩家手动锁定 → 永不淘汰
  /** ★ 生成状态（2026-12-16）：AI 生成走「先占位 → 生成中 → 完成/失败」，面板实时显示 */
  genState?: "generating" | "failed";
  /** 生成失败的原因（面板直接显示） */
  genError?: string;
  /** ★ 生成进度文案（2026-12-17）：正在出设计单 / 正在生原型插画 / 正在切图… */
  genProgress?: string;
  /** 生成参数快照（失败后「重新生成」要用） */
  genParams?: Record<string, any>;
}

/** 副本存档（两层：地图本体 + spec + 内容清单，见文档 §4.1） */
export interface DungeonSave {
  ver: number;
  key: string;
  kind?: DungeonKind;
  subtype?: string;
  source: DungeonSource;
  title?: string;
  presetId?: string;        // 预制副本 id（来源是 preset 时有）
  savedAt: number;
  tiled: any;               // Tiled JSON
  spec: any;                // 副本信息快照（随图存）
  spawns?: any[];           // 内容清单：敌人 / NPC / 宝箱 / 交互点
}

/** 空间副本映射条目 */
export interface SpaceEntry {
  spaceId: string;
  levelName: string;        // convoySpace<spaceId>
  kind: string;             // cockpit|cargo|passenger|activity|camp|base|...
  vehicleId?: string;       // 归属载具（载具卖出/报废 → 一并删除）
  title: string;
  desc?: string;
  mapKey: string;           // convoy_dungeon_map:<levelName>
  savedAt?: number;
  interactPoints?: any[];
}

/** 保存结果 */
export interface SaveResult {
  ok: boolean;
  reason?: string;          // invalid（结构不完整） | archive_full（满了且无可淘汰）
  blocked?: boolean;        // 满了且无可淘汰 → 调用方应提示玩家
  entry?: DungeonIndexEntry;
  evicted?: string[];       // 被淘汰的 key（存档已删）
}

/** 读档结果：区分「没有档」与「没读完」（文档 §8 第 3 条的教训） */
export type LoadResult =
  | { status: "ok"; save: DungeonSave }
  | { status: "missing" }
  | { status: "timeout" }
  | { status: "invalid" };

function num(v: any, def = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function str(v: any, def = ""): string {
  return v == null ? def : String(v);
}

function clone<T>(v: T): T {
  if (v == null) return v;
  try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
}

/** 存档结构校验：没有 tilelayer / 没宽高 / ver 不对 → 坏档，不顶掉好档 */
export function isValidDungeonSave(v: any): boolean {
  if (!v || typeof v !== "object") return false;
  if (num(v.ver) !== DUNGEON_SAVE_VER) return false;
  if (typeof v.key !== "string" || !v.key) return false;
  const t = v.tiled;
  if (!t || typeof t !== "object") return false;
  if (num(t.width) <= 0 || num(t.height) <= 0) return false;
  const layers = Array.isArray(t.layers) ? t.layers : [];
  if (!layers.some((l: any) => l?.type === "tilelayer" && Array.isArray(l.data))) return false;
  return true;
}

function normalizeEntry(raw: any): DungeonIndexEntry {
  const key = str(raw?.key);
  const kind: DungeonKind = raw?.kind === "space" ? "space" : "story";
  const now = Date.now();
  return {
    key,
    dungeonDataNo: num(raw?.dungeonDataNo, 0),
    kind,
    subtype: str(raw?.subtype),
    source: (str(raw?.source) || "mixed") as DungeonSource,
    title: str(raw?.title) || key,
    presetId: raw?.presetId ? String(raw.presetId) : undefined,
    savedAt: num(raw?.savedAt, now),
    lastVisitAt: num(raw?.lastVisitAt, num(raw?.savedAt, now)),
    visitedCount: num(raw?.visitedCount, 0),
    locked: !!raw?.locked,
    // ★ 生成状态（2026-12-16）：白名单重建不能剥掉 —— 面板「生成中/失败」全靠它
    genState: raw?.genState === "generating" || raw?.genState === "failed" ? raw.genState : undefined,
    genError: raw?.genError ? String(raw.genError).slice(0, 80) : undefined,
    genProgress: raw?.genProgress ? String(raw.genProgress).slice(0, 40) : undefined,
    genParams: (raw?.genParams && typeof raw.genParams === "object") ? raw.genParams : undefined,
  };
}

/**
 * 副本储存位（M0 数据层）
 * ------------------------------------------------------------
 * 与路段储存位同构、但**完全独立**：独立的 key、独立的编号计数器、
 * 独立的淘汰方向（只有末尾增加 / LRU 淘汰），互不影响。
 */
export class DungeonStore {
  private storage: DungeonStorage;
  /** 索引写串行链：多副本连续落档时各自快照索引再整体写回，后写的会覆盖先写的 */
  private indexChain: Promise<unknown> = Promise.resolve();
  /** ★ 重生成时刻表：本次重新生成之前落下的存档一律视为过期档（删档不可靠时的兜底） */
  private regenAt = new Map<string, number>();

  constructor(storage: DungeonStorage) {
    this.storage = storage;
  }

  // ---------- 基础 ----------

  private saveKey(key: string): string {
    return DUNGEON_SAVE_PREFIX + key;
  }

  /** 索引「读→改→写」必须串行（否则新副本凭空消失） */
  private withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.indexChain.then(fn, fn);
    this.indexChain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 设置读-改-写**合并**（不能整对象覆盖，否则会抹掉路段的 sampleRate/segCacheMax 等） */
  private async patchSettings(patch: Record<string, any>): Promise<void> {
    try {
      const cur = (await this.storage.get(DUNGEON_SETTINGS_KEY)) || {};
      await this.storage.set(DUNGEON_SETTINGS_KEY, { ...cur, ...patch });
    } catch { /* 静默 */ }
  }

  private async readSettings(): Promise<Record<string, any>> {
    try {
      return ((await this.storage.get(DUNGEON_SETTINGS_KEY)) || {}) as Record<string, any>;
    } catch {
      return {};
    }
  }

  // ---------- 设置项 ----------

  /** 名额位上限（1~30，默认 10） */
  async getSlotMax(): Promise<number> {
    const v = num((await this.readSettings()).dungeonCacheMax, 0);
    if (v >= DUNGEON_SLOT_MAX_MIN && v <= DUNGEON_SLOT_MAX_MAX) return Math.round(v);
    return DUNGEON_SLOT_MAX_DEFAULT;
  }

  async setSlotMax(n: number): Promise<void> {
    const v = Math.round(num(n, DUNGEON_SLOT_MAX_DEFAULT));
    const clamped = Math.min(DUNGEON_SLOT_MAX_MAX, Math.max(DUNGEON_SLOT_MAX_MIN, v));
    await this.patchSettings({ dungeonCacheMax: clamped });
  }

  /** 存档总量上限（10~500，默认 100） */
  async getArchiveMax(): Promise<number> {
    const v = num((await this.readSettings()).dungeonArchiveMax, 0);
    if (v >= DUNGEON_ARCHIVE_MAX_MIN && v <= DUNGEON_ARCHIVE_MAX_MAX) return Math.round(v);
    return DUNGEON_ARCHIVE_MAX_DEFAULT;
  }

  async setArchiveMax(n: number): Promise<void> {
    const v = Math.round(num(n, DUNGEON_ARCHIVE_MAX_DEFAULT));
    const clamped = Math.min(DUNGEON_ARCHIVE_MAX_MAX, Math.max(DUNGEON_ARCHIVE_MAX_MIN, v));
    await this.patchSettings({ dungeonArchiveMax: clamped });
  }

  /** 生成模式（auto 概率 / agent / preset / sample / fallback） */
  async getGenMode(): Promise<DungeonGenMode> {
    const m = str((await this.readSettings()).dungeonMode) as DungeonGenMode;
    return GEN_MODES.includes(m) ? m : "auto";
  }
  async setGenMode(m: DungeonGenMode): Promise<void> {
    if (!GEN_MODES.includes(m)) return;
    await this.patchSettings({ dungeonMode: m });
  }

  /** 内容模式（auto 混合 / agent / preset） */
  async getContentMode(): Promise<DungeonContentMode> {
    const m = str((await this.readSettings()).dungeonContentMode) as DungeonContentMode;
    return CONTENT_MODES.includes(m) ? m : "auto";
  }
  async setContentMode(m: DungeonContentMode): Promise<void> {
    if (!CONTENT_MODES.includes(m)) return;
    await this.patchSettings({ dungeonContentMode: m });
  }

  /** 感应圈数量模式（auto 程序掷骰 0~3 / fixed 读 dungeonCount） */
  async getCountMode(): Promise<DungeonCountMode> {
    const m = str((await this.readSettings()).dungeonCountMode) as DungeonCountMode;
    return COUNT_MODES.includes(m) ? m : "auto";
  }
  async setCountMode(m: DungeonCountMode): Promise<void> {
    if (!COUNT_MODES.includes(m)) return;
    await this.patchSettings({ dungeonCountMode: m });
  }
  async getFixedCount(): Promise<number> {
    const v = num((await this.readSettings()).dungeonCount, 0);
    return Math.min(3, Math.max(0, Math.round(v)));
  }
  async setFixedCount(n: number): Promise<void> {
    await this.patchSettings({ dungeonCount: Math.min(3, Math.max(0, Math.round(num(n, 0)))) });
  }

  // ---------- 编号（#dataNo：永远 +1 永不复用） ----------

  /** 取下一个副本数据编号（单调递增，永不复用；删档也不回收） */
  private async nextDataNo(): Promise<number> {
    const cur = num((await this.readSettings()).dungeonDataNoSeq, 0);
    const n = Math.max(0, Math.floor(cur)) + 1;
    await this.patchSettings({ dungeonDataNoSeq: n });
    return n;
  }

  // ---------- 索引 ----------

  /** 读索引（坏条目过滤 + 字段补默认） */
  async loadIndex(): Promise<DungeonIndexEntry[]> {
    let v: any = null;
    try { v = await this.storage.get(DUNGEON_INDEX_KEY); } catch { return []; }
    const list = Array.isArray(v) ? v.filter((x: any) => x && typeof x.key === "string") : [];
    return list.map(normalizeEntry);
  }

  /** 生成型副本（占名额的那些） */
  async listSlots(): Promise<DungeonIndexEntry[]> {
    return (await this.loadIndex()).filter((e) => e.kind !== "space");
  }

  /** 全部条目（含空间副本） */
  async listAll(): Promise<DungeonIndexEntry[]> {
    return this.loadIndex();
  }

  async getEntry(key: string): Promise<DungeonIndexEntry | null> {
    const list = await this.loadIndex();
    return list.find((e) => e.key === key) || null;
  }

  // ---------- 存档读写 ----------

  /**
   * 读副本存档。
   * ★ 「超时」与「没有档」必须区分：超时返回 status="timeout"，
   *   调用方**不得**据此判定无档去重新生成（那会覆盖掉好档）——这是路段踩过的坑。
   */
  async loadDungeon(key: string, timeoutMs = DUNGEON_READ_TIMEOUT_MS): Promise<LoadResult> {
    let done = false;
    let raw: any = null;
    try {
      const p = this.storage.get(this.saveKey(key)).then(
        (v) => { done = true; raw = v; },
        () => { done = true; raw = null; },
      );
      await Promise.race([p, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
    } catch { /* 读取异常按无档处理 */ }
    if (!done) return { status: "timeout" };
    if (raw == null) return { status: "missing" };
    if (!isValidDungeonSave(raw)) return { status: "invalid" };
    if (raw.key !== key) return { status: "invalid" };
    // ★ 过期档忽略：本次重新生成之前落下的存档不算数（删档不可靠时防旧档复活覆盖新图）
    const regenT = this.regenAt.get(key);
    if (regenT != null && num(raw.savedAt) < regenT) {
      this.regenAt.delete(key);
      return { status: "invalid" };
    }
    // ★ 索引自愈：存档在但索引缺条目 → 补回（否则面板上永远看不到它）
    void this.ensureIndexEntry(raw);
    return { status: "ok", save: raw as DungeonSave };
  }

  /**
   * 落档（写 payload + 更新索引 + 执行两级淘汰）。
   * · 已存在的 key → **就地更新**（位置不变、数据编号不变）
   * · 新 key → 追加到**末尾**（push），数据编号取新号
   */
  async saveDungeon(save: DungeonSave): Promise<SaveResult> {
    if (!isValidDungeonSave(save)) return { ok: false, reason: "invalid" };
    return this.withIndexLock(async () => {
      const list = await this.loadIndex();
      const at = list.findIndex((e) => e.key === save.key);
      const isNew = at < 0;
      const evicted: string[] = [];

      // ① 容量预检（仅新条目）：总量已满且**没有可淘汰对象** → 拒绝生成
      if (isNew) {
        const archiveMax = await this.getArchiveMax();
        if (list.length >= archiveMax && !this.pickEvictable(list, true)) {
          return { ok: false, reason: "archive_full", blocked: true };
        }
      }

      // ② 写存档 payload
      try {
        await this.storage.set(this.saveKey(save.key), clone(save));
      } catch {
        return { ok: false, reason: "write_failed" };
      }
      // 新档已落库 → 过期判定窗口关闭
      this.regenAt.delete(save.key);

      // ③ upsert 索引
      const now = Date.now();
      let entry: DungeonIndexEntry;
      if (at >= 0) {
        const cur = list[at];
        entry = {
          ...cur,
          source: save.source ?? cur.source,
          title: str(save.title) || cur.title,
          subtype: str(save.subtype) || cur.subtype,
          presetId: save.presetId ?? cur.presetId,
          savedAt: now,
          lastVisitAt: now,
        };
        list[at] = entry;
      } else {
        entry = {
          key: save.key,
          dungeonDataNo: await this.nextDataNo(),
          kind: save.kind === "space" ? "space" : "story",
          subtype: str(save.subtype),
          source: (save.source || "mixed") as DungeonSource,
          title: str(save.title) || save.key,
          presetId: save.presetId,
          savedAt: now,
          lastVisitAt: now,
          visitedCount: 0,
          locked: false,
        };
        list.push(entry);              // ★ 末尾增加（只有这一种方向）
      }

      // ④ 名额位上限：生成型条目数 ≤ slotMax（空间副本不占名额）
      const slotMax = await this.getSlotMax();
      let genCount = list.filter((e) => e.kind !== "space").length;
      while (genCount > slotMax) {
        const victim = this.pickEvictable(list, false);
        if (!victim) break;
        list.splice(list.indexOf(victim), 1);
        evicted.push(victim.key);
        genCount--;
      }

      // ⑤ 总量上限：全部条目数 ≤ archiveMax（含空间副本）
      const archiveMax = await this.getArchiveMax();
      while (list.length > archiveMax) {
        const victim = this.pickEvictable(list, true);
        if (!victim) break;
        list.splice(list.indexOf(victim), 1);
        evicted.push(victim.key);
      }

      // ⑥ 删被淘汰的存档 + 写索引
      for (const k of evicted) {
        try { await this.storage.remove(this.saveKey(k)); } catch { /* 单条失败不阻塞 */ }
      }
      try { await this.storage.set(DUNGEON_INDEX_KEY, list); } catch { /* 索引失败不影响存档 */ }

      return { ok: true, entry, evicted };
    });
  }

  /**
   * 记录一次进入：刷新 lastVisitAt（淘汰判据）+ visitedCount。
   * ★ 不改位置、不改数据编号。
   */
  async touchDungeon(key: string): Promise<void> {
    await this.withIndexLock(async () => {
      const list = await this.loadIndex();
      const at = list.findIndex((e) => e.key === key);
      if (at < 0) return;
      list[at] = { ...list[at], lastVisitAt: Date.now(), visitedCount: num(list[at].visitedCount) + 1 };
      try { await this.storage.set(DUNGEON_INDEX_KEY, list); } catch { /* 静默 */ }
    });
  }

  /** 锁定 / 解锁（锁定后永不淘汰） */
  async setLocked(key: string, locked: boolean): Promise<boolean> {
    return this.withIndexLock(async () => {
      const list = await this.loadIndex();
      const at = list.findIndex((e) => e.key === key);
      if (at < 0) return false;
      list[at] = { ...list[at], locked: !!locked };
      try { await this.storage.set(DUNGEON_INDEX_KEY, list); } catch { /* 静默 */ }
      return true;
    });
  }

  /** 删除副本（存档 + 索引条目 + 空间副本映射） */
  async deleteDungeon(key: string): Promise<void> {
    await this.withIndexLock(async () => {
      try { await this.storage.remove(this.saveKey(key)); } catch { /* 单条失败不阻塞 */ }
      await this.removeSpaceMapping(key);
      const list = (await this.loadIndex()).filter((e) => e.key !== key);
      try { await this.storage.set(DUNGEON_INDEX_KEY, list); } catch { /* 静默 */ }
    });
    this.regenAt.delete(key);
  }

  /** 标记「本次要重新生成」：此后更早的存档一律视为过期档 */
  markRegen(key: string): void {
    this.regenAt.set(key, Date.now());
  }

  /**
   * 索引自愈：存档在、索引缺条目 → 补一条（末尾增加）。
   * （路段在读档命中时调 ensureIndexEntry，副本同款）
   */
  /**
   * ★ AI 生成的占位条目（2026-12-16）：点「开始生成」就先在储存位落一条「生成中」，
   *   面板实时可见；完成转正（saveDungeon 同 key 更新）、失败标 failed + 原因。
   *   占位条目没有存档 payload，loadDungeon 会 miss —— 面板行按 genState 渲染。
   */
  async startGenEntry(info: {
    key: string; title: string; kind: DungeonKind; subtype: string;
    genParams?: Record<string, any>;
  }): Promise<DungeonIndexEntry> {
    return this.withIndexLock(async () => {
      const list = await this.loadIndex();
      const now = Date.now();
      const existing = list.find((e) => e.key === info.key);
      if (existing) {
        existing.genState = "generating";
        existing.genError = "";
        existing.genParams = info.genParams;
        existing.title = info.title;
        await this.storage.set(DUNGEON_INDEX_KEY, list);
        return existing;
      }
      const entry: DungeonIndexEntry = {
        key: info.key,
        dungeonDataNo: await this.nextDataNo(),
        kind: info.kind === "space" ? "space" : "story",
        subtype: info.subtype,
        source: "agent",
        title: info.title,
        savedAt: now,
        lastVisitAt: now,
        visitedCount: 0,
        locked: false,
        genState: "generating",
        genParams: info.genParams,
      };
      list.push(entry);
      await this.storage.set(DUNGEON_INDEX_KEY, list);
      return entry;
    });
  }

  /** 标记生成结果：failed（带原因）/ ok（转正）/ 更新进度文案 */
  async markGenState(key: string, genState: "generating" | "failed" | "ok", genError = "", genProgress = ""): Promise<void> {
    await this.withIndexLock(async () => {
      const list = await this.loadIndex();
      const e = list.find((x) => x.key === key);
      if (!e) return;
      if (genState === "ok") {
        delete e.genState;
        delete e.genError;
        delete e.genProgress;
      } else {
        e.genState = genState;
        e.genError = genError.slice(0, 80);
        if (genProgress) e.genProgress = genProgress.slice(0, 40);
        else if (genState === "failed") delete e.genProgress;
      }
      await this.storage.set(DUNGEON_INDEX_KEY, list);
    });
  }

  async ensureIndexEntry(save: DungeonSave): Promise<void> {
    await this.withIndexLock(async () => {
      const list = await this.loadIndex();
      if (list.some((e) => e.key === save.key)) return;
      const now = Date.now();
      list.push({
        key: save.key,
        dungeonDataNo: await this.nextDataNo(),
        kind: save.kind === "space" ? "space" : "story",
        subtype: str(save.subtype),
        source: (save.source || "mixed") as DungeonSource,
        title: str(save.title) || save.key,
        presetId: save.presetId,
        savedAt: num(save.savedAt, now),
        lastVisitAt: now,
        visitedCount: 0,
        locked: false,
      });
      const slotMax = await this.getSlotMax();
      const archiveMax = await this.getArchiveMax();
      while (list.filter((e) => e.kind !== "space").length > slotMax) {
        const victim = this.pickEvictable(list, false);
        if (!victim) break;
        list.splice(list.indexOf(victim), 1);
        try { await this.storage.remove(this.saveKey(victim.key)); } catch { /* 静默 */ }
      }
      while (list.length > archiveMax) {
        const victim = this.pickEvictable(list, true);
        if (!victim) break;
        list.splice(list.indexOf(victim), 1);
        try { await this.storage.remove(this.saveKey(victim.key)); } catch { /* 静默 */ }
      }
      try { await this.storage.set(DUNGEON_INDEX_KEY, list); } catch { /* 静默 */ }
    });
  }

  // ---------- 空间副本 ----------

  /** 空间副本映射表 */
  async listSpaces(): Promise<SpaceEntry[]> {
    let v: any = null;
    try { v = await this.storage.get(DUNGEON_SPACES_KEY); } catch { return []; }
    const list = Array.isArray(v) ? v : [];
    return list.filter((x: any) => x && typeof x.spaceId === "string");
  }

  /** 登记 / 更新一个空间副本（映射表 + 存档） */
  async registerSpace(space: SpaceEntry, save?: DungeonSave): Promise<SaveResult> {
    const spaces = await this.listSpaces();
    const at = spaces.findIndex((x) => x.spaceId === space.spaceId);
    const entry: SpaceEntry = { ...space, savedAt: space.savedAt ?? Date.now() };
    if (at >= 0) spaces[at] = { ...spaces[at], ...entry };
    else spaces.push(entry);
    try {
      await this.storage.set(DUNGEON_SPACES_KEY, spaces);
    } catch { /* 映射失败不阻断存档 */ }
    if (!save) return { ok: true };
    // 空间副本内容同样落数据库（不占名额，但参与总量淘汰）
    return this.saveDungeon({ ...save, key: space.levelName, kind: "space", subtype: space.kind });
  }

  /** 删空间副本（映射 + 存档 + 索引条目） */
  async removeSpace(spaceId: string): Promise<void> {
    const spaces = await this.listSpaces();
    const sp = spaces.find((x) => x.spaceId === spaceId);
    if (sp) await this.removeSpaceMapping(sp.levelName);
    const rest = spaces.filter((x) => x.spaceId !== spaceId);
    try { await this.storage.set(DUNGEON_SPACES_KEY, rest); } catch { /* 静默 */ }
    if (sp) await this.deleteDungeon(sp.levelName);
  }

  /**
   * 载具卖出 / 报废 → 其空间副本**一并删除**（否则留下无主的孤儿副本，还占着总量名额）。
   * 返回被删的 spaceId 列表。
   */
  async removeSpacesByVehicle(vehicleId: string): Promise<string[]> {
    if (!vehicleId) return [];
    const spaces = await this.listSpaces();
    const hit = spaces.filter((x) => x.vehicleId === vehicleId);
    for (const sp of hit) await this.removeSpace(sp.spaceId);
    return hit.map((x) => x.spaceId);
  }

  private async removeSpaceMapping(levelName: string): Promise<void> {
    try {
      const spaces = await this.listSpaces();
      await this.storage.set(DUNGEON_SPACES_KEY, spaces.filter((x) => x.levelName !== levelName));
    } catch { /* 静默 */ }
  }

  // ---------- 淘汰 ----------

  /**
   * 启动自愈（M0）：读索引 → 执行两级上限淘汰（清理超限的残留档）→ 返回统计。
   * 为什么需要：`pluginData.remove` 不可靠时旧档会残留并越积越多，
   * 上限是**兜底**（正常淘汰发生在每次落档时）。
   */
  async init(): Promise<{
    slots: number; spaces: number; total: number;
    evicted: string[]; slotMax: number; archiveMax: number;
  }> {
    return this.withIndexLock(async () => {
      const list = await this.loadIndex();
      const evicted: string[] = [];
      const slotMax = await this.getSlotMax();
      const archiveMax = await this.getArchiveMax();

      while (list.filter((e) => e.kind !== "space").length > slotMax) {
        const victim = this.pickEvictable(list, false);
        if (!victim) break;
        list.splice(list.indexOf(victim), 1);
        evicted.push(victim.key);
      }
      while (list.length > archiveMax) {
        const victim = this.pickEvictable(list, true);
        if (!victim) break;
        list.splice(list.indexOf(victim), 1);
        evicted.push(victim.key);
      }

      if (evicted.length) {
        for (const k of evicted) {
          try { await this.storage.remove(this.saveKey(k)); } catch { /* 单条失败不阻塞 */ }
        }
        try { await this.storage.set(DUNGEON_INDEX_KEY, list); } catch { /* 静默 */ }
      }
      return {
        slots: list.filter((e) => e.kind !== "space").length,
        spaces: list.filter((e) => e.kind === "space").length,
        total: list.length,
        evicted,
        slotMax,
        archiveMax,
      };
    });
  }

  /**
   * 挑一个可淘汰对象。
   * · forArchive=false（名额位淘汰）：只考虑**生成型**且未锁定的
   * · forArchive=true（总量淘汰）：优先生成型未锁定；没有再退到空间副本（空间副本可重建）
   * 判据：lastVisitAt 最小者（最久未访问）
   */
  private pickEvictable(list: DungeonIndexEntry[], forArchive: boolean): DungeonIndexEntry | null {
    // ★ 生成中的条目绝不淘汰（2026-12-16）：它还没有存档，淘汰了就永远停在「生成中」
    const unlocked = list.filter((e) => !e.locked && e.genState !== "generating");
    const pool = forArchive
      ? (() => {
        const story = unlocked.filter((e) => e.kind !== "space");
        return story.length ? story : unlocked.filter((e) => e.kind === "space");
      })()
      : unlocked.filter((e) => e.kind !== "space");
    if (!pool.length) return null;
    let oldest = pool[0];
    for (const e of pool) if (num(e.lastVisitAt) < num(oldest.lastVisitAt)) oldest = e;
    return oldest;
  }
}

/** 工厂：注入存储通道（单测注入内存 Map，前端注入 toonflowJsApi.pluginData） */
export function createDungeonStore(storage: DungeonStorage): DungeonStore {
  return new DungeonStore(storage);
}
