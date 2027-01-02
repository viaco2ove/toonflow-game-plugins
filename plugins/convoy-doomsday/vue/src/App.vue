<script setup lang="ts">
/** dev-host 桩 / 真实宿主注入的 agent 调用通道（插件侧直接调，不用绕 entry） */
declare global {
  interface Window {
    __agentRun?: (agentName: string, args: any) => Promise<{ ok: boolean; output?: { text: string }; error?: string }>;
  }
}
/**
 * 末日车队 —— 2.5D 动作生存（全屏）
 *
 * 阶段：select（选人）→ playing（全屏战斗）→ over（结算）
 * 实时推进通过宿主代发 /plugin/tick（见 bridge.sendTick）。
 *
 * 世界数据模型（与 25d_ai_game / map_config.json 一致）：
 *   - 整个游戏地图 3000×3000 米，origin (0,0)，X/Z 范围 ±1500
 *   - 单个土块 0.5 米；一个 chunk = 32 块 = 16 米
 *   - 默认 zoom = 20，相机看到 ±15 米（30×30 米窗口）
 *   - zoom ∈ [10, 30]：zoom 越大 → 视野越小（放大看脚下）
 */
import { ref, shallowRef, reactive, computed, onMounted, onBeforeUnmount, onUnmounted, watch } from "vue";
import { onHostState, sendToHost, sendTick, notifyLoaded, sendChat, toCloneable, isTurnBased, getHostResponseSeq, getLastHostResponse, findHostResponse, hostEchoesRespOp, getNetLatencyMs, onNetLatency, sendNetPing, onRtMetrics, type RtMetrics } from "./bridge";
// ★ 末日车队（fs 横板化）：路段重定向 / 路段地图生成 / 路段背景 / 预生成与就绪闸门
import { convoyRedirectLevel, prepareConvoySegment, getSegmentBackground, requestSegmentBackground, isSegmentLevel, getBuiltSegment,
  ensureBackPortalDoor,
  isSegmentReady, waitSegmentReady, pregenNextSegment, nextSegmentCandidates, parseSegmentLevel, segmentLevelName, nextSegmentLevel,
  segmentImageInfo, segmentBackgroundUrl, regenerateSegmentBackground, getSegMeta,
  regenerateSegmentMap, listSavedSegmentMaps, onSegmentAtlasMissing,
  regenerateFork, getForkPregenStatus, forkPregenRev,
  loadSegCacheMax, setSegCacheMax, getSegCacheMax,
  getRoadsectionInfo, segmentRev,
  // ★ 路段生成模式 / 背景模式（2026-12-12 路段.生成模式.md）
  loadSegmentMapMode, getSegmentMapMode, setSegmentMapMode,
  loadSegmentBgMode, getSegmentBgMode, setSegmentBgMode,
  // ★ 路段出生点安全区开关（2026-12-21）：默认关，设置-路段生成里勾选开启
  loadSegmentSafeZone, getSegmentSafeZone, setSegmentSafeZone,
  segmentSourceInfo, segSourceRev,
  // ★ 路段地图生成状态（2026-12-12）：失败必须有可见提示，不能静默
  segGenStateRev, getSegGenState,
  // ★ 取证探针（2026-12-12）：window.__convoyProbe + console 双写
  convoyProbe as probeLog } from "./convoy/convoySegment";
// ★ 副本储存位（M0 数据层，2026-12-14 副本设计.详细.md）：启动自愈 + 上限清理
//   （系统-副本面板与进/出副本在 M1 接；此处先让数据层真正跑起来，不做死代码）
import { dungeonStore } from "./convoy/dungeonRuntime";
// ★ 副本进入 / 退出流程（2026-12-14）：感应圈 → 副本门 → 宿主记回程锚点 → 切图
import { enterPresetDungeon, enterSavedDungeon, exitDungeon, parseDungeonPortal, listPresetDungeons, generateDungeon, rollDungeonFormAI,
  enterSpaceCabin, removeVehicleSpaces, reattachDungeonMap,
  discoverPlacesForSegment } from "./convoy/dungeonFlow";
// ★ 2026-12-19 补漏 import：上方 dungeonFlow 块里的 discoverPlacesForSegment —— 下方「切图后地点发现」的 watch 调了它却没导入 → 地点从来不会自动发现
import { interactVerb, normalizeInteract } from "./convoy/dungeonInteract";
import { setDungeonAiTargets, registerDungeonInteractHandler, DUNGEON_PT_PREFIX, type DungeonAiTarget } from "./ai/dungeonTargets";
import {
  DUNGEON_LEVEL_PREFIX, dungeonLevelName,
  regenerateDungeonProto, regenerateDungeonMap,
  applyDungeonEntitySprite,
  // ★ 2026-12-20：清除形象（宝箱 / 探查目标也走这条）
  clearDungeonEntitySprite,
  // ★ 2026-12-19：副本内容编辑（交互类型 / 物件形象 / 摆放）
  updateDungeonInteractType, updateDungeonInteractSprite,
  saveDungeonPlacement, loadDungeonEditData,
  restoreDungeonAtlas,
  type DungeonEditData,
} from "./convoy/dungeonFlow";
import DungeonPlaceEditor from "./panels/DungeonPlaceEditor.vue";
import DungeonNpcModal from "./panels/DungeonNpcModal.vue";
// ★ 副本生成弹窗（可拖动/可全屏）：选类型→子类型→生成方式→副本信息
import DungeonGenModal from "./panels/DungeonGenModal.vue";
// ★ 剧情副本弹窗（可拖动/可全屏，台词/历史双模式）
import DungeonStoryModal from "./panels/DungeonStoryModal.vue";
// ★ 诡异副本结算面板（2026-12-15）
import DungeonResultModal from "./panels/DungeonResultModal.vue";
import { DEFAULT_GEN_FORM, DEFAULT_VIEW_TYPE, interactDelta, dungeonTone, type DungeonGenForm } from "./convoy/dungeonTypes";
// ★ 兜底天空图（AI 生图未就绪/失败时用，按路段天气/时段挑）
import skyDayImg from "./convoy/assets/sky/sky-day.jpg";
import skyDuskImg from "./convoy/assets/sky/sky-dusk.jpg";
import skyNightImg from "./convoy/assets/sky/sky-night.jpg";
import skyWastelandImg from "./convoy/assets/sky/sky-wasteland.jpg";
// ── 兜底天空（2026-12-12 用户定调）──────────────────────────────────────────
//   优先级：① 地图集 images/sky（**任意数量**、任意文件名，装新图不用改代码）
//           ② 插件内置 assets/sky 四张（day/dusk/night/wasteland）
//           ③ 都没有 → 渐变色
const BUILTIN_SKY_URLS: Record<string, string> = { day: skyDayImg, dusk: skyDuskImg, night: skyNightImg, wasteland: skyWastelandImg };
const FALLBACK_SKIES: Record<string, HTMLImageElement> = {};
{
  for (const [k, u] of Object.entries(BUILTIN_SKY_URLS)) {
    const im = new Image();
    im.src = u;
    FALLBACK_SKIES[k] = im;
  }
}

/** 地图集 images/sky 候选（任意多个）；tag 从文件名/清单推断，用于按时段挑 */
const ATLAS_SKIES: Array<{ name: string; tag: string; img: HTMLImageElement }> = [];
let atlasSkyScanAt = 0;
let atlasSkyScanning = false;
/** 已完成过的扫描次数 / 是否已在「bundle 就绪」状态下扫过（防 404 请求风暴：最多扫两次） */
let atlasSkyScanned = false;
let atlasSkyBundleSeen = false;
/** ★ 手动切换兜底天空（点「重新生成背景图」）：每段一个偏移量，+1 = 下一张 */
const skySwitchIdx = new Map<string, number>();

/** 文件名 → 时段标签（day/dusk/night/wasteland；认不出的留空 = 通用候选） */
function skyTagOf(name: string): string {
  const n = String(name || "").toLowerCase();
  if (/night|夜|午夜/.test(n)) return "night";
  if (/dusk|昏|暮|晚|黄昏/.test(n)) return "dusk";
  if (/wasteland|废土|沙|暴|dust/.test(n)) return "wasteland";
  if (/day|昼|晨|清晨|白天/.test(n)) return "day";
  return "";
}

function addAtlasSky(name: string, src: string, tag?: string): void {
  if (ATLAS_SKIES.some((c) => c.name === name)) return;
  const img = new Image();
  img.src = src;
  ATLAS_SKIES.push({ name, tag: String(tag || skyTagOf(name)), img });
}

function skyMime(file: string): string {
  if (/png$/i.test(file)) return "image/png";
  if (/webp$/i.test(file)) return "image/webp";
  if (/gif$/i.test(file)) return "image/gif";
  return "image/jpeg";
}

/**
 * 扫地图集 images/sky（**不写死数量**）：
 *   ① bundle 全量 entries 枚举（安装态权威：zip 里 images/sky 或 maps/images/sky 下的所有图片）
 *   ② 清单退路 images/sky/index.json（dev-host / bundle 未含时）：["a.jpg"] 或 [{file, tag}]
 */
function scanAtlasSkies(): void {
  if (atlasSkyScanning) return;
  atlasSkyScanning = true;
  void (async () => {
    try {
      const files = ((getStoryMapBundle() as any)?.files || {}) as Record<string, any>;
      const re = /^(?:maps\/)?images\/sky\/(.+\.(?:png|jpe?g|webp|gif))$/i;
      let n = 0;
      for (const [k, v] of Object.entries(files)) {
        const m = re.exec(String(k));
        if (!m) continue;
        const e: any = v;
        if (e && typeof e === "object" && typeof e.byteLength === "number") {
          addAtlasSky(m[1], URL.createObjectURL(new Blob([e as BlobPart], { type: skyMime(m[1]) })));
          n++;
        }
      }
      if (n === 0) {
        const story = new URLSearchParams(location.search).get("story") || (window as any).__STORY__ || "";
        let list: any = [getStoryMapEntry("maps/images/sky/index.json"), getStoryMapEntry("images/sky/index.json")].find((x) => Array.isArray(x)) || null;
        if (!list) {
          const urls = [
            story ? `/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/maps/images/sky/index.json` : "",
            "/maps/images/sky/index.json",
          ].filter(Boolean);
          for (const u of urls) {
            try {
              const r = await fetch(u);
              if (!r.ok) continue;
              const j = await r.json();
              if (Array.isArray(j)) { list = j; break; }
            } catch { /* 换下一条 */ }
          }
        }
        if (Array.isArray(list)) {
          for (const it of list) {
            const file = typeof it === "string" ? it : String(it?.file || "");
            const tag = typeof it === "object" && it ? String(it.tag || "") : "";
            if (!file || !/\.(png|jpe?g|webp|gif)$/i.test(file)) continue;
            const e: any = getStoryMapEntry(`maps/images/sky/${file}`) || getStoryMapEntry(`images/sky/${file}`);
            if (e && typeof e === "object" && typeof e.byteLength === "number") {
              addAtlasSky(file, URL.createObjectURL(new Blob([e as BlobPart], { type: skyMime(file) })), tag);
              continue;
            }
            const urls = [
              story ? `/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/maps/images/sky/${file}` : "",
              `/maps/images/sky/${file}`,
            ].filter(Boolean);
            for (const u of urls) {
              try {
                const r = await fetch(u);
                if (!r.ok) continue;
                const b = await r.blob();
                // ★ 必须校验是真图片（SPA fallback 会把 404 变成 200 text/html）
                if (b && b.size > 0 && /^image\//.test(String(b.type || ""))) { addAtlasSky(file, URL.createObjectURL(b), tag); break; }
              } catch { /* 换下一条 */ }
            }
          }
        }
      }
    } catch { /* 静默：还有内置四张兜底 */ }
    finally { atlasSkyScanning = false; }
  })();
}

/** 触发扫描：最多两次（无 bundle 时一次、bundle 就绪后一次）——不再每 3 秒重试，避免清单 404 风暴 */
function maybeScanAtlasSkies(): void {
  if (ATLAS_SKIES.length || atlasSkyScanning) return;
  const hasBundle = !!getStoryMapBundle();
  const need = !atlasSkyScanned || (hasBundle && !atlasSkyBundleSeen);
  if (!need) return;
  atlasSkyScanned = true;
  if (hasBundle) atlasSkyBundleSeen = true;
  atlasSkyScanAt = Date.now();
  scanAtlasSkies();
}

/**
 * 兜底天空选图：地图集候选优先（时段匹配 > 通用；同段稳定哈希选），其次内置四张。
 * ★ 手动切换（skySwitchIdx>0）时忽略时段过滤、在**全部候选**里轮换，保证每点一次都换一张。
 */
function resolveFallbackSky(lv: string, want: string): { img: HTMLImageElement | null; name: string; from: string; idx: number; total: number } {
  maybeScanAtlasSkies();
  const off = skySwitchIdx.get(String(lv || "")) || 0;
  const ready = ATLAS_SKIES.filter((c) => c.img.complete && c.img.naturalWidth > 0);
  if (ready.length) {
    const hit = off === 0 ? ready.filter((c) => c.tag === want) : [];
    const pool = hit.length ? hit : ready;
    let h = 0;
    for (const ch of String(lv || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const idx = (h + off) % pool.length;
    return { img: pool[idx].img, name: pool[idx].name, from: "atlas", idx, total: pool.length };
  }
  const keys = Object.keys(FALLBACK_SKIES);
  const k = off === 0 ? want : keys[(Math.max(0, keys.indexOf(want)) + off) % keys.length];
  return { img: FALLBACK_SKIES[k] || null, name: `builtin:${k}`, from: "builtin", idx: Math.max(0, keys.indexOf(k)), total: keys.length };
}

/** 手动切到下一张兜底天空（点「重新生成背景图」时调用）；返回切换后的图信息 */
function cycleFallbackSky(lv: string): { name: string; from: string; idx: number; total: number } {
  const k = String(lv || "");
  skySwitchIdx.set(k, (skySwitchIdx.get(k) || 0) + 1);
  const seg = getBuiltSegment(lv)?.spec as any;
  const t = `${seg?.weather || ""}${seg?.time || ""}${seg?.name || ""}${seg?.title || ""}`;
  const want = /夜/.test(t) ? "night" : /昏|晚|暮/.test(t) ? "dusk" : /沙|废土|暴/.test(t) ? "wasteland" : "day";
  const r = resolveFallbackSky(lv, want);
  return { name: r.name, from: r.from, idx: r.idx, total: r.total };
}
import { startProactivePoller, stopProactivePoller } from "./sms/proactivePoller";
import { toonflowJsApi } from "./toonflowJsApi";
import { getStoryMapEntry } from "./storyMap";
// ★ 载具功能（2026-12-07，设计：载具功能设计.md）：车库/图纸/队伍/乘坐态数据层
import {
  garage, vehicleRev, rideState, ensureVehicleStore, seedGarageIfEmpty, watchFleetImport, watchVehicleAI, watchVehicleImgReq, markFleetSold,
  registerStoreToast, registerStoreGoldGain, registerStoreVehImgDone, imgBusyId, reforgeBusyId,
  getVehicle, updateVehicle, addVehicle, removeVehicle, makeCard, VEHICLE_PRESETS, VEHICLE_COST,
  VEHICLE_BP_SELL_PRICE,
  vehicleStateOf, upgradeQuality, rerollSkill, cargoStore, cargoTake, saveGarage,
  enterRide, exitRide, setSquadLeader, recruitUid, kickUid, addBlueprint, getBlueprint, removeBlueprint, upsertBlueprint,
  bpPool, bpPoolRev, loadBpPool, requestBpPool, bpStatusOf, regenBp, removeBpFromPool,
  consumeFuelForSegment,   // ★ 2026-12-19 补漏 import：下方「驾驶中进段油耗」的 watch 调了它却没导入 → 一进段就 ReferenceError（油耗从不扣）
} from "./convoy/vehicleStore";
// ★ 剧情·路段·发言（2026-12-07）：进段弹幕/剧情聊天框/boss 刷出
import { runBarrageChain, BARRAGE_ROLL_P, barrageRev, barrageLog } from "./convoy/barrageStore";
import { notifySegGroupResult } from "./convoy/segSpeech";
import { runPlotChain, continuePlotChat, PLOT_ROLL_P, plotBox, plotLog, plotRev, closePlotBox, openPlotBox, plotLineNow } from "./convoy/plotStore";
import { buildFullCast } from "./convoy/segCast";
import { runFreshChain, watchFreshSprite, FRESH_ROLL_P } from "./convoy/freshStore";
// ★ NPC 面板（2026-12-12 npc面板.md）：普通/扩充/入侵种三档管理
import { ensureNpcStore, requestNpcSprite, updateNpc, watchNpcSprite, freshOfSeg, loadEntityRoster, cutMagentaDataUrl, type NpcEntry } from "./convoy/npcStore";
import { loadConvoyPack, convoyPackSnapshot } from "./convoy/tbgPack";
// ★ 任务栏（2026-12-08 任务栏.md）：进段刷任务板 + 任务目标当场生成
import {
  rollSegmentBoard, spawnSegmentBoard, segmentHasBoard, forceSpawnBoard,
  registerClientEntity, mergeClientEntities, unregisterClientEntity,
} from "./convoy/questBoardSpawn";
import { ensureQuestTargetsInSegment, segTargetMark } from "./convoy/questTargetSpawn";
import BarrageOverlay from "./panels/BarrageOverlay.vue";
import PlotChatBox from "./panels/PlotChatBox.vue";

// ── 地图自带图集（插画切片样例：maps/terrain-sample/<id>.json 的 tilesets[0].image）──
// 样例路段的 Ground/Props gid 指向专属图集（maps/images/terrain-sample/<id>.png），
// 烘焙时用它替代公共图集；加载是异步的，ready 前先用公共图集顶位，完成后 bump 触发重渲染。
const sampleTilesetCache = new Map<string, HTMLImageElement>();   // relPath → Image
const sampleTilesetReady = new Set<string>();
const sampleTilesetRev = ref(0);                                  // 加载完成计数 → 触发重渲染
/** ★ 专属图集加载失败次数（2026-12-12）：失败必须降级 A 包；连续 2 次后停止重试，防每帧 fetch 风暴 */
const sampleTilesetFails = new Map<string, number>();
function noteSampleTilesetFail(rel: string): void {
  const n = (sampleTilesetFails.get(rel) || 0) + 1;
  sampleTilesetFails.set(rel, n);
  onSegmentAtlasMissing();   // 显式降级 A 包重上色 —— 绝不留下「样例 gid + 公共图集」的黑屏/花屏
  if (n >= 2) console.error(`[convoy] 专属图集 ${rel} 连续 ${n} 次加载失败 → 已停止重试（段地图应已降级 A 包）`);
}

/** 解析样例地图的图集相对路径（"../images/terrain-sample/ruins.png" → "images/terrain-sample/ruins.png"） */
function sampleTilesetRelPath(tiledRaw: any): string | null {
  try {
    const ts = (tiledRaw?.tilesets ?? [])[0];
    const image = String(ts?.image || "");
    if (!image) return null;
    return image.replace(/^(\.\.\/)+/, "") || null;
  } catch { return null; }
}

/** 同步取缓存中的专属图集（未就绪返回 null → 调用方回退公共图集） */
function sampleTilesetFor(tiledRaw: any): HTMLImageElement | null {
  const rel = sampleTilesetRelPath(tiledRaw);
  if (!rel) return null;
  return sampleTilesetReady.has(rel) ? (sampleTilesetCache.get(rel) ?? null) : null;
}

/** 异步确保专属图集加载（bundle Uint8Array → blob，dev 退路 /story-data fetch）；完成 bump 重渲染 */
function ensureSampleTileset(tiledRaw: any): void {
  const rel = sampleTilesetRelPath(tiledRaw);
  if (!rel || sampleTilesetCache.has(rel)) return;
  if ((sampleTilesetFails.get(rel) || 0) >= 2) return;   // ★ 连续失败后不再重试（防每帧 fetch 风暴）
  const img = new Image();
  sampleTilesetCache.set(rel, img);           // 占位防并发重复加载
  img.onload = () => {
    sampleTilesetReady.add(rel);
    sampleTilesetFails.delete(rel);
    sampleTilesetRev.value++;
    invalidateBake();          // 专属图集就绪前烘焙用的是公共图集（gid 错图）→ 失效重烘
  };
  img.onerror = () => {
    sampleTilesetCache.delete(rel);
    noteSampleTilesetFail(rel);   // 专属图集拿不到 → 段地图退回 A 包（公共图集）重上色，不黑屏不花屏
  };
  void (async () => {
    try {
      // ★ 2026-12-17：内存 dataURL 直读（副本原型图集还原后的形态）——零通道往返，
      //   立刻可用；否则大图走 pluginData 读回要几十秒，渲染层一直等不到 → 满屏公共图集。
      if (rel.startsWith("data:")) {
        img.src = rel;
        return;
      }
      // ★ V2（2026-12-08）原型切图图集：image = plugindata:<key>（大图外置 pluginData，不进地图 json）
      if (rel.startsWith("plugindata:")) {
        const du = String(await toonflowJsApi?.pluginData?.get?.(rel.slice("plugindata:".length)) || "");
        if (du.startsWith("data:")) {
          img.src = du;
          return;
        }
        sampleTilesetCache.delete(rel);
        noteSampleTilesetFail(rel);   // 与 blob 缺失同口径：显式降级 A 包，不黑屏不花屏
        return;
      }
      let blob: Blob | null = null;
      const entry = getStoryMapEntry(`maps/${rel}`) as any;
      if (entry && typeof entry === "object" && typeof (entry as any).byteLength === "number") {
        blob = new Blob([entry as unknown as BlobPart], { type: "image/png" });
      } else {
        // ★ 2026-12-12 修「地面全黑」：原实现只在 bundle **完全没有该 entry** 时才走 HTTP 退路，
        //   且退路失败 / entry 类型不对时**静默 delete** —— 段图仍是样例 gid（专属图集编号体系），
        //   渲染层回退用公共图集解释 → gid 越界画不出 → 整片地面纯黑（实测样例模式黑屏）。
        //   现在：任何拿不到 blob 的情况都**显式降级 A 包重上色**，绝不留下「样例 gid + 公共图集」。
        const story = new URLSearchParams(location.search).get("story") || (window as any).__STORY__ || "";
        const urls: string[] = [];
        if (story) urls.push(`/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/maps/${rel}`);
        urls.push(`/maps/${rel}`);   // 静态目录直出（dev-host / 未打包场景）
        // ★ 2026-12-12 安装态兜底：插件包内自带样例图集（public/maps/images/terrain-sample/ → ui/），
        //   上面两条裸路径在安装态 iframe 全 404（宿主 origin 下没有 /maps/）——
        //   必须走 resolveAssetPath（getAsset + token）读包内文件。
        urls.push(resolveAssetPath(`maps/${rel}`));
        for (const u of urls) {
          try {
            const r = await fetch(u);
            probeLog(`ensureSampleTileset(${rel}) fetch ${u.slice(0, 80)} → HTTP ${r.status}`);
            if (!r.ok) continue;
            const b = await r.blob();
            // ★ 必须校验是真图片：SPA fallback 会把 404 变成 200 text/html（实测 357 字节）
            if (b && b.size > 0 && /^image\//.test(String(b.type || ""))) { blob = b; break; }
            probeLog(`ensureSampleTileset(${rel}) fetch 非图片（type=${b.type} size=${b.size}）`);
          } catch { /* 换下一条退路 */ }
        }
      }
      if (blob) img.src = URL.createObjectURL(blob);
      else {
        sampleTilesetCache.delete(rel);
        noteSampleTilesetFail(rel);   // ★ 不再静默：拿不到专属图集就降级 A 包，不黑屏
      }
    } catch {
      sampleTilesetCache.delete(rel);
      noteSampleTilesetFail(rel);     // ★ 异常同口径：降级而不是留黑
    }
  })();
}

import { loadStoryMapBundle, getStoryFirstMap, getStoryTilesetObjectUrl, getStoryMapBundle, setStoryContext, readStoryJson, envInfo, mapPackState } from "./storyMap";
import { readZipEntries } from "./zipTbg";
import type { GameState, Entity, RoleOption, MapData } from "./types";
// ★ V2（2026-11-13）：头顶状态徽章层 + 攻击范围指示区层
import { recordHeadBadge, drawHeadStatusLayer, resetHeadStatusLayer } from "./headStatus";
import { drawRangeIndicatorLayer } from "./rangeIndicator";
import DebugPanel from "./DebugPanel.vue";
import SystemPanel from "./SystemPanel.vue";
import ForgeAlchemyPanel from "./panels/ForgeAlchemyPanel.vue";
import { opCraft, opUpgrade, opDissolve, type ForgeOpsDeps } from "./forgeOps";
import AppearanceModal from "./panels/AppearanceModal.vue";
import TradePanel from "./panels/TradePanel.vue";
import BehaviorChainPanel from "./panels/BehaviorChainPanel.vue";
import { setBehaviorChainStore, loadBehaviorChains } from "./ai/persistence";
import { getAIStateSnapshot } from "./ai/brain";
import { tickMobBrains } from "./ai/mobBrain";
// ★ 宿主回推 → 前端实体的合并规则（纯函数，可单测，见 test-host/mob-merge.test.mjs）
import { collectHostMobSnapshots, applyHostMobState, isHostDrivenClientMob } from "./convoy/hostMerge";
import { predictSkillFx, type PredVfx, type PredFloater, type PredRangeIndicator } from "./skillFxPredict";
import { newOpId, awaitOpResult } from "./pendingOps";
import QuestPanel from "./panels/QuestPanel.vue";
import {
  TILESET_URL, TILESET_COLS, TILE_SIZE, tileSrcRect, assetUrl, mobKeyFor,
  TILE_WATER_ID, TILE_POTION_ID,
  TILE_TREE_ID, TILE_DEADTREE_ID, TILE_CHEST_ID, TILE_CHEST_OPEN_ID,
  TILE_SHRUB_ID, TILE_MUSHROOM_ID, TILE_FLOWER_ID,
  TILE_GRASS_MAIN_ID,
  TILE_DIRT_MAIN_ID,
  TILE_HOUSE_ROOF_LEFT_ID, TILE_HOUSE_ROOF_MID_ID, TILE_HOUSE_ROOF_RIGHT_ID,
  TILE_HOUSE_TOP_LEFT_ID, TILE_HOUSE_TOP_MID_ID, TILE_HOUSE_TOP_RIGHT_ID,
  TILE_HOUSE_BOTTOM_ID, TILE_HOUSE_DOOR_ID, TILE_HOUSE_WINDOW_ID, TILE_HOUSE_WINDOW_RIGHT_ID,
  TILE_DIALOG_BUBBLE_ID, TILE_FENCE_POST_ID, TILE_FENCE_RAIL_ID,
  TILE_FARM_DIRT_ID, TILE_FARM_GREEN_ID, TILE_FARM_TOP_ID,
  GROUND_CELL_M, GROUND_BIOME_SCALE_M, GROUND_TONE_SCALE_M,
  GROUND_SAND_MAX, GROUND_DIRT_MAX, GROUND_TONE_SPLIT,
  GROUND_GRASS_TILES, GROUND_DIRT_TILES, GROUND_SAND_TILES,
  MOB_TILES, IMG_PLAYER, IMG_ALLY, IMG_ENEMY_CHAR,
  spriteTileId, walkTileId, resolveAssetPath,
  isSpriteAssetRef, loadSpriteAssetData,
  resolveLocalTilesetFallbackUrls,
  setSpriteAssetCache, bumpSpriteAssetRev,
} from "./assets";
import {
  TerrainScaleConfig, DEFAULT_SCALE,
} from "./terrainScale";
import { ChunkTerrainSystem } from "./chunkTerrain";
import { loadMapConfig, loadLevelByName, loadStartLevelName, DEFAULT_START_LEVEL, makeScaleFromMap, getTiledRaw, mobArchetypeOf, entityTypeZh, entitySpriteKey, entitySpriteTiles, normalizeTiledMap, listLevelNames, getLevelDisplayName, levelNameToFile } from "./mapConfig";
import { loadEntityRegistry } from "./entityRegistry";
// ★ 事件系统（map_design 修真地图集改造配套）：地图事件触发器运行时
import { initEventEngine, onMapEntered, onInteract as fireInteractEvent, eventUidsHas, setEventZones, tickZones, getLoadedEvents, getEventZones, getRepeatHits, fireEventManually, loadMapEvents, reloadFlags, setEventFlag, delEventFlag, tickIntervalEvents, setPlayerCombatLevel, getProximityPoints } from "./eventEngine";
import { bindUnlockGesture } from "./audio/audioEngine";
import { sfx, updateFootstep, resetFootstep, detectDamage, resetDamageDetect } from "./audio/gameSounds";
// ★ AI 托管系统（ally 类型角色的 AI 控制）
import { enableAI, disableAI, tickAllAIs, isAIEnabled, registerAILLM, registerMapNpcResolver, notifyAICombat, notifyAILoot, issueAIChatCommand, wakeAiForPlayerSms } from "./ai";
// ★ AI 托管的独立心跳（2026-12-21）：Worker 驱动，不受页面可见性节流
import { startAiClock } from "./ai/aiClock";
// ★ 通信(短信)：状态管理（唯一数据源）
import {
  load as loadSms,
  flushSave as flushSmsSave,
  listConversations,
  sendPlayerMessage,
  setActiveConversation,
  startPrivateChat,
  removeConversation,
  renameConversation,
  createGroupConversation,
  markRead,
  totalUnread,
  smsView,
  debugSms,
} from "./sms/store";
// ★ 2026-11-22 群聊编排器（插件业务：一次 LLM 产出有序发言 → 逐个冒泡）
import { runGroupOrchestration, registerGroupResultWaiter, speakPrivateReply } from "./sms/orchestrator";
import type { SmsContact } from "./sms/SmsNewGroupModal.vue";
// ★ AI 托管运行时配置（系统 → AI 页签可调，落库 t_plugin_session_data）
import {
  getAISettings,
  loadAISettings,
  saveAISettings,
  resetAISettings,
  DEFAULT_AI_SETTINGS,
} from "./ai/aiConfig";
import type { AISettings } from "./ai/aiConfig";
import { bakeTiledMap, eraseBakedObstacle, invalidateBake, peekBaked } from "./mapBake";
import type { MapConfig } from "./mapConfig";
// ★ 采集任务寻路：物品 → 采集区 zone 名静态映射（含跨图 mapKey）
import { gatherZonesFromEvents } from "./questGatherMap";
// ★ 网格碰撞（对齐 Rotten-Soup 的 Tile.blocked()）：从 tileset 的 blocked 属性建可行走网格
import {
  loadTileFlags,
  buildWalkGridAsync,
  buildWalkIndex,
  pickSpawn,
  resolveMove as resolveGridMove,
  isFreeAround,
  gridStats,
  // ★ 点击寻路（A*）
  findPath,
  // ★ 敌人碰撞（局部避障：撞墙沿墙绕行，而不是原地抖）
  stepWithAvoidance,
  snapEnemySpawn,
  // ★ 战争迷雾（FOV）
  computeFov,
  // ★ 把网格传给宿主（敌人碰撞用）
  encodeWalkGridPacket,
  // ★ game.md 床碰撞：靠近床触发睡眠按钮
  isNearBed,
  // 调试用：网格 → ASCII
  metersToCell,
  type WalkGrid,
  type WalkIndex,
  type TileFlagTable,
} from "./collision";

/** ★ dev-host 桩注入点（Object.defineProperty + getter 跨 iframe 边界）。
 *  问题根因：Vue app 的 `<script>` 比 PAGE 模板的 `<script>` 先执行，
 *  直接 `window.__agentRun = throw_fn` 会覆盖掉 PAGE 模板后来注入的 mock。
 *  解决：
 *  1. Vue app 用 getter 读取 `__agentRun_impl`（私有命名避免覆盖）
 *  2. dev-host PAGE 模板把 mock 写入 `window.top.__agentRun_impl`
 *     （跨 iframe boundary：Vue 在 iframe 内，dev-host 在 top）
 *  3. 使用 `Object.defineProperty` configurable 避免冲突
 *
 *  生产 build（game.html）：`window.top === window`，`__agentRun_impl` 不存在 → 用 fallback。 */
const __agentRunFallback = async (_agentName: string, _args: any) => {
  throw new Error("⚠ agent 通道不可用（dev-host 无 task-speaker-agent，请接入真实宿主）");
};
try {
  Object.defineProperty(window, "__agentRun", {
    get() {
      // ★ 安装后跨域：game.html（60002端口）与外层 Web 前端不同源，
      //   访问 window.top 会抛出 SecurityError。try/catch 保证安全降级。
      let top = window;
      try { top = window.top ?? window; } catch (_) { /* cross-origin → 降级用 window */ }
      return (top as any).__agentRun_impl ?? __agentRunFallback;
    },
    set(v) {
      let top = window;
      try { top = window.top ?? window; } catch (_) { /* cross-origin → 降级用 window */ }
      (top as any).__agentRun_impl = v;
    },
    configurable: true,
    enumerable: false,
  });
} catch (_) {
  /* 某些沙箱环境不允许 defineProperty，直接挂 window 赋值兜底 */
  (window as any).__agentRun = __agentRunFallback;
}

const state = ref<GameState | null>(null);
const ready = ref(false);

/**
 * Debug 模式：
 *   - npm run dev  → 默认开启（Vite 启动时 import.meta.env.DEV = true）
 *   - npm run debug→ 强制开启（mode=debug）
 *   - npm run build→ 关闭（import.meta.env.PROD = true）
 *   也可通过 URL ?debug=0 强制关闭
 */
const debugMode = ref(
  (import.meta.env.DEV || import.meta.env.MODE === "debug") &&
  new URLSearchParams(location.search).get("debug") !== "0",
);

/* ----------------- 系统按钮（与 DebugPanel 拖拽一致） ----------------- */
const showSystemPanel = ref(false);
/** ★ 外部指定系统面板页签（副本里「在商店看看货架」→ 切到商城） */
const sysPanelTab = ref("");
/** ★ 系统面板自身全屏（2026-11-04 修正语义）：⛶ = 面板 80% 浮窗 ↔ 铺满游戏视口，
 *  纯面板内部布局切换，**不调宿主 setFullscreen**（那是 iframe 整体全屏，两回事）。 */
const sysFullscreen = ref(false);
function onSysToggleFullscreen(): void {
  sysFullscreen.value = !sysFullscreen.value;
}
const sysBtnPos = ref({ x: 16, y: 16 });
const sysPanelPos = ref({ x: 70, y: 16 });
const SYS_DRAG_THRESHOLD = 6;
let sysDragStart: { x: number; y: number; px: number; py: number } | null = null;
let sysDragMoved = false;
let sysDragTarget: "btn" | "panel" | null = null;

/** ★ 拖拽启动前先排除可交互元素。
 *  setPointerCapture 会把后续 pointerup 重定向到捕获元素，浏览器就不再在
 *  按钮上合成 click → 落在按钮上的 pointerdown 不能启动拖拽。 */
function isInteractiveTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!(el && el.closest && el.closest("button, a, input, select, textarea"));
}

function onSysBtnDragStart(e: PointerEvent) {
  if (isInteractiveTarget(e.target)) return;
  sysDragStart = { x: e.clientX, y: e.clientY, px: sysBtnPos.value.x, py: sysBtnPos.value.y };
  sysDragMoved = false;
  sysDragTarget = "btn";
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  window.addEventListener("pointermove", onSysDragMove);
  window.addEventListener("pointerup", onSysDragEnd);
}

function onSysPanelDragStart(e: PointerEvent) {
  // 仅在面板头部按下时允许拖动（@pointerdown 头部）
  // ★ 头部里的关闭按钮等可交互元素不启动拖拽（否则 click 被 setPointerCapture 吞掉）
  if (isInteractiveTarget(e.target)) return;
  sysDragStart = { x: e.clientX, y: e.clientY, px: sysPanelPos.value.x, py: sysPanelPos.value.y };
  sysDragMoved = false;
  sysDragTarget = "panel";
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  window.addEventListener("pointermove", onSysDragMove);
  window.addEventListener("pointerup", onSysDragEnd);
}

/* ----------------- 锻造 / 炼丹 面板（独立拖拽） ----------------- */
const forgePanelPos = ref({ x: 70, y: 16 });
let forgeDragStart: { x: number; y: number; px: number; py: number } | null = null;
let forgeDragMoved = false;

function onForgePanelDragStart(e: PointerEvent) {
  // ★ 落在可交互元素（关闭按钮等）上时**不启动拖拽**：
  //   setPointerCapture 会把后续 pointerup 重定向到 head，
  //   浏览器就不再在按钮上合成 click → 按钮点了没反应。
  if (isInteractiveTarget(e.target)) return;
  forgeDragStart = { x: e.clientX, y: e.clientY, px: forgePanelPos.value.x, py: forgePanelPos.value.y };
  forgeDragMoved = false;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  window.addEventListener("pointermove", onForgeDragMove);
  window.addEventListener("pointerup", onForgeDragEnd);
}

function onForgeDragMove(e: PointerEvent) {
  if (!forgeDragStart) return;
  const dx = e.clientX - forgeDragStart.x;
  const dy = e.clientY - forgeDragStart.y;
  if (!forgeDragMoved && Math.hypot(dx, dy) > SYS_DRAG_THRESHOLD) forgeDragMoved = true;
  if (!forgeDragMoved) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  forgePanelPos.value.x = Math.max(0, Math.min(W - 440, forgeDragStart.px + dx));
  forgePanelPos.value.y = Math.max(0, Math.min(H - 520, forgeDragStart.py + dy));
}

function onForgeDragEnd() {
  forgeDragStart = null;
  forgeDragMoved = false;
  window.removeEventListener("pointermove", onForgeDragMove);
  window.removeEventListener("pointerup", onForgeDragEnd);
}

function onSysDragMove(e: PointerEvent) {
  if (!sysDragStart || !sysDragTarget) return;
  const dx = e.clientX - sysDragStart.x;
  const dy = e.clientY - sysDragStart.y;
  if (!sysDragMoved && Math.hypot(dx, dy) > SYS_DRAG_THRESHOLD) sysDragMoved = true;
  if (!sysDragMoved) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (sysDragTarget === "btn") {
    sysBtnPos.value.x = Math.max(0, Math.min(W - 44, sysDragStart.px + dx));
    sysBtnPos.value.y = Math.max(0, Math.min(H - 44, sysDragStart.py + dy));
  } else {
    sysPanelPos.value.x = Math.max(0, Math.min(W - 420, sysDragStart.px + dx));
    sysPanelPos.value.y = Math.max(0, Math.min(H - 560, sysDragStart.py + dy));
  }
}

function onSysDragEnd() {
  sysDragStart = null;
  sysDragTarget = null;
  window.removeEventListener("pointermove", onSysDragMove);
  window.removeEventListener("pointerup", onSysDragEnd);
}

function onSysBtnClick(e: MouseEvent) {
  if (sysDragMoved) {
    e.stopPropagation();
    e.preventDefault();
    return;
  }
  showSystemPanel.value = !showSystemPanel.value;
  sfx[showSystemPanel.value ? "open" : "close"]();
}

/* ============================================================
   ★ 通信(短信)
   ============================================================
   接线点（设计文档 通信(短信).design.md §8.3）：
     1. 系统按钮角标 / tab 角标  ← totalUnread（computed，唯一数据源）
     2. 玩家发短信               ← onSysSmsSend
     3. AI 决策里的 message      ← ai/index.ts 的 dispatchSmsDecision
     4. 加载 / 强制落库          ← onSmsInit / flushSmsSave
   ============================================================ */

/** ★ 通信会话列表（响应式 → 从 store 取，保持单一数据源） */
const sysSmsConversations = computed(() => listConversations());
/** ★ 总未读数（系统按钮 + tab 角标共用） */
const sysSmsUnread = computed(() => totalUnread.value);
/** ★ 通讯录：AI 托管角色 ∪ 场上存活的 ally（设计文档 §7.2） */
const sysSmsContacts = computed<SmsContact[]>(() => {
  const s = state.value as any;
  const out = new Map<string, SmsContact>();
  // ① npcCards（场外的角色卡）
  for (const c of ((s?.npcCards || []) as any[])) {
    if (!c?.id) continue;
    if (String(c?.side) === "player") continue;
    out.set(String(c.id), { id: String(c.id), name: String(c.name || c.id), managed: isAIEnabled(String(c.id)) });
  }
  // ② 场上实体
  for (const e of (s?.entities || []) as any[]) {
    if (!e?.id || e.side === "player") continue;
    if (e.side === "enemy") continue;
    const id = String(e.id);
    const prev = out.get(id);
    out.set(id, { id, name: String(e.name || id), managed: isAIEnabled(id) || !!prev?.managed });
  }
  // ③ ★ 地图 NPC 全集（cfg.npcs → mapnpc_<id>）：场上实体只注入玩家 50m 内的，
  //    玩家走远后通讯录里该 NPC 会消失（已建的会话也成了「孤儿」）→
  //    补进通讯录，保证玩家随时能给任何具名地图 NPC 发短信。
  for (const n of ((mapCfg.value?.npcs || []) as any[])) {
    const id = `mapnpc_${n.id}`;
    if (out.has(id)) continue;
    const name = String(n.displayName || n.name || id);
    if (!name || n.unnamed) continue; // 无名镇民/动物不进通讯录
    out.set(id, { id, name, managed: isAIEnabled(id) });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "zh"));
});

/** ★ 短信头像映射：roleId → 头像 URL（npcCards/entities 的 avatarPath，经 resolveAssetPath 解析） */
const sysSmsAvatarMap = computed<Record<string, string>>(() => {
  const s = state.value as any;
  const out: Record<string, string> = {};
  const pick = (id: string, p: any) => {
    const path = String(p || "").trim();
    if (!path || out[id]) return;
    try { out[id] = resolveAssetPath(path); } catch { /* ignore */ }
  };
  for (const c of ((s?.npcCards || []) as any[])) {
    if (!c?.id) continue;
    pick(String(c.id), c.avatarPath);
  }
  for (const e of ((s?.entities || []) as any[])) {
    if (!e?.id) continue;
    pick(String(e.id), (e as any).avatarPath);
  }
  return out;
});

/** ★ 玩家自己的头像 URL（玩家消息气泡用；空串则回退 emoji） */
const sysPlayerAvatar = computed<string>(() => {
  const s = state.value as any;
  const me =
    ((s?.npcCards || []) as any[]).find((c) => String(c?.side) === "player") ||
    (s?.entities || []).find((e: any) => e.side === "player");
  const path = String(me?.avatarPath || "").trim();
  if (!path) return "";
  try { return resolveAssetPath(path); } catch { return ""; }
});

/** ★ 短信存储是否已加载 */
const smsReady = ref(false);
/** ★ sms 初始化重试定时器（老桩续局刷新 init 不带 worldName 的兜底，见 9599 区域） */
const smsRetryTimer = ref<number | null>(null);
/** ★ 空结果重试计数（后端回退未就绪时拿到 0 会话 → 不算加载成功，见 onSmsInit） */
let smsEmptyTries = 0;

/** 通信 tab 切换（同步 store 的视图态 → 未读的实时已读判断依赖它） */
function onSysSmsTabChange(tab: string): void {
  smsView.activeTab = tab;
  if (tab === "sms" && smsView.activeConvId) markRead(smsView.activeConvId);
}

/** 选中会话（进入即清未读） */
function onSysSmsSelect(convId: string): void {
  setActiveConversation(convId);
}

/**
 * ★ 玩家从通讯录点某人 → 主动发起单聊
 *   会话立即建出来并打开，右半屏立刻能打字。
 *   （与「AI 主动发消息才建会话」是两条路：后者是消息驱动，这里是玩家驱动）
 */
function onSysSmsStartChat(roleId: string): void {
  const contact = sysSmsContacts.value.find((c) => c.id === roleId);
  const conv = startPrivateChat(roleId, contact?.name || roleId);
  setActiveConversation(conv.id);
  console.info(`[sms] 玩家发起单聊 → ${conv.name}`);
}

/** ★ 玩家发短信 → 落库 + 立即唤醒目标 AI（P0） */
async function onSysSmsSend(convId: string, text: string): Promise<void> {
  const msg = sendPlayerMessage(convId, text);
  if (!msg) return;
  console.info(`[sms] 玩家发送 → ${convId}: ${text.slice(0, 40)}`);
  // ★ 诊断：记录「已进入 onSysSmsSend」→ 后续各阶段会覆盖 stage
  void persistBrainDiag("sms_send:" + convId);

  // ★ 2026-11-22 群聊走编排器（一次 LLM 调用产出「谁先说 + 各说什么」）：
  //   旧路径是「每个成员各自跑一次 brain」→ 抢 chatResult 单槽位闸门 → 等半天 + 台词雷同。
  const conv = listConversations().find((c) => c.id === convId);
  if (conv && conv.type === "group") {
    try {
      const s = state.value as any;
      await runGroupOrchestration(convId, text, {
        npcCards: s?.npcCards || [],
        entities: s?.entities || [],
        roles: s?.roles || [],
      });
    } catch (e) {
      console.warn("[sms] 群聊编排失败:", e);
      void persistBrainDiag("group_throw:" + String((e as any)?.message || e).slice(0, 120));
    }
    return;
  }

  // ★ 单聊：优先走「角色发言器」（对齐宿主故事模式台词质量 —— 动作描写+世界观引用），
  //   失败（后端不可用/超时）回退旧 brain 链路（游戏感知决策）保底。
  const conv2 = listConversations().find((c) => c.id === convId);
  if (conv2 && conv2.type === "private") {
    const targetRoleId = conv2.members.find((m) => m !== "player") || "";
    if (targetRoleId) {
      const s = state.value as any;
      const src = {
        npcCards: s?.npcCards || [],
        entities: s?.entities || [],
        roles: s?.roles || [],
      };
      try {
        const ok = await speakPrivateReply(targetRoleId, conv2.name || targetRoleId, text, src, conv2.id);
        if (ok) return;
      } catch (e) {
        console.warn("[sms] 单聊发言器异常 → 回退旧链路:", e);
      }
    }
  }

  // ★ 单聊兜底 / 旧链路：唤醒目标 AI（不等 20s 心跳）
  try {
    await wakeAiForPlayerSms(convId, text, state.value as any);
  } catch (e) {
    console.warn("[sms] 唤醒 AI 失败:", e);
    void persistBrainDiag("wake_throw:" + String((e as any)?.message || e).slice(0, 120));
  }
}

/** 新建群聊 */
function onSysSmsCreateGroup(payload: { name: string; memberIds: string[] }): void {
  const names: Record<string, string> = {};
  for (const c of sysSmsContacts.value) names[c.id] = c.name;
  const conv = createGroupConversation(payload.name, payload.memberIds, names);
  setActiveConversation(conv.id);
  console.info(`[sms] 新建群聊「${conv.name}」成员 ${payload.memberIds.length} 人`);
}

/** 删除会话 */
function onSysSmsRemove(convId: string): void {
  removeConversation(convId);
}

/** 群聊改名 */
function onSysSmsRename(convId: string, name: string): void {
  renameConversation(convId, name);
}

/**
 * ★ 短信数据加载（在收到 init 状态、worldName 就绪后调用）
 * ★ 2026-11-22 兜底：--conn 老桩路径「续局刷新」时 init 不带 worldName（entry 未接管
 *   的 playing state 直推）→ 此前 currentStory 一直为空 → load 用空 key 读不到旧数据、
 *   flushSave 被 !currentStory 静默挡掉 → 用户新建的群聊刷新即丢（实测）。与地图集同款
 *   兜底：URL ?story= 恒有值 → envInfo().storyName。
 */
async function onSmsInit(): Promise<void> {
  const wn = String((state.value as any)?.worldName || "").trim()
    || String(envInfo().storyName || "").trim();
  if (!wn) return;   // 故事名还没就绪 → 等下一次 init
  try {
    await loadSms(wn);
    // ★ 2026-11-22：拿到「0 个会话」不能当加载成功——页面刚加载时后端回退可能尚未
    //   就绪（vite 重启窗口/token 未注入），此后不再重试会让短信面板永远空白
    //   （实测：手动探测同 dataKey 有 2 个会话，store 里却是 0）。空结果先保持
    //   未就绪让重试继续，累计 10 次（≈20s）仍为空才认 accepted（真·新档）。
    if (listConversations().length > 0 || smsEmptyTries >= 10) {
      smsReady.value = true;
      console.info("[sms] 短信数据已加载:", debugSms());
    } else {
      smsEmptyTries++;
      console.info(`[sms] 加载到 0 个会话（第 ${smsEmptyTries} 次），稍后重试`);
    }
  } catch (e) {
    console.warn("[sms] 加载失败:", e);
  }
}

/* ----------------- 系统面板数据（v6：全部来自插件 state / 参数卡） ----------------- */
interface SysItem {
  id?: string; name: string; count: number; kind: string; rarity: string; heal: number; price: number; desc?: string;
  /** ★ game.md 物品修改：战斗参数（合并自 itemMeta / 按名推断） */
  power?: number; cost?: number; cd?: number; cdLeft?: number;
  /** ★ 2026-12-13：绝对冷却到期时间（Date.now 口径），与服务端同口径 */
  cdUntilMs?: number;
  type?: string; range?: string; lv?: number; buff_type?: string;
  durability?: number; durabilityLeft?: number; attribute_type?: string; attribute_value?: number;
  /** ★ game.md：数量与描述（描述保留参数卡原注记全文） */
  quantity?: number; description?: string;
  /** ★ V2（2026-11-13）：属性特效 + 攻击形状 */
  effects_type?: string; attack_shape?: string;
  index?: number;
}
interface SysSkill { id?: string; name: string; power: number; cost: number; cd: number; cdLeft: number;
  /** ★ 2026-12-13：绝对冷却到期时间（Date.now 口径） */
  cdUntilMs?: number; index: number; type?: string; range?: string; lv?: number; buff_type?: string; effects_type?: string; attack_shape?: string; }
interface SysRole { id: string; name: string; side: string; enemy: boolean; level: number; hp: number; maxHp: number; exp: number; alive: boolean; mapName: string; x: number; y: number; inParty: boolean; aiManaged?: boolean; avatarPath?: string; parameterCardJson?: any; onMap?: boolean; roleType?: string; }
interface SysGood { id: string; name: string; price: number; kind: string; rarity: string; heal: number; desc?: string; from?: string; }

const RARITY_DEFAULT_PRICE: Record<string, number> = { common: 8, fine: 22, rare: 60, epic: 180, legend: 520 };
/** 面板底部提示（由插件 response 或本地动作文案驱动） */
const sysNotice = ref("");

/** ★ HUD 级醒目提示（睡眠恢复等）：系统面板没打开时也要看得见 */
const hudToast = ref("");
let toastTimer = 0;
function showToast(msg: string, ms = 4200): void {
  if (!msg) return;
  hudToast.value = msg;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { hudToast.value = ""; }, ms);
}

/** 事件系统确认对话框（采集/交互确认）：evConfirm.open({...}) → Promise<boolean> */
const evConfirm = ref<{ title: string; detail: string; confirmText: string; cancelText: string; resolve: (v: boolean) => void } | null>(null);
function evConfirmOpen(opts: { title: string; detail?: string; confirmText?: string; cancelText?: string }): Promise<boolean> {
  // 已有弹窗未关闭时，新请求直接拒绝（防连点叠加）
  if (evConfirm.value) return Promise.resolve(false);
  return new Promise((resolve) => {
    evConfirm.value = {
      title: String(opts.title || ""),
      detail: String(opts.detail || ""),
      confirmText: String(opts.confirmText || "确定"),
      cancelText: String(opts.cancelText || "取消"),
      resolve,
    };
  });
}
function evConfirmClose(ok: boolean): void {
  const c = evConfirm.value;
  if (!c) return;
  evConfirm.value = null;
  c.resolve(ok);
}

/** ★ 事件系统多选面板（锻造/炼丹的功能菜单） */
const evSelect = ref<{
  title: string;
  detail: string;
  options: Array<{ label: string; value: string; desc?: string }>;
  resolve: (v: string | null) => void;
} | null>(null);
function evSelectOpen(opts: { title: string; detail?: string; options: Array<{ label: string; value: string; desc?: string }> }): Promise<string | null> {
  // 已有弹窗未关闭时，新请求直接拒绝（防连点叠加）
  if (evConfirm.value || evSelect.value || evPrompt.value) return Promise.resolve(null);
  return new Promise((resolve) => {
    evSelect.value = {
      title: String(opts.title || ""),
      detail: String(opts.detail || ""),
      options: Array.isArray(opts.options) ? opts.options : [],
      resolve,
    };
  });
}
function evSelectClose(value: string | null): void {
  const s = evSelect.value;
  if (!s) return;
  evSelect.value = null;
  s.resolve(value);
}

/** ★ 事件系统文本输入（输入物品名称/丹药名称） */
const evPrompt = ref<{
  title: string;
  detail: string;
  placeholder: string;
  value: string;
  resolve: (v: string | null) => void;
} | null>(null);
function evPromptOpen(opts: { title: string; detail?: string; placeholder?: string; defaultValue?: string }): Promise<string | null> {
  if (evConfirm.value || evSelect.value || evPrompt.value) return Promise.resolve(null);
  return new Promise((resolve) => {
    evPrompt.value = {
      title: String(opts.title || ""),
      detail: String(opts.detail || ""),
      placeholder: String(opts.placeholder || ""),
      value: String(opts.defaultValue || ""),
      resolve,
    };
  });
}
function evPromptClose(value: string | null): void {
  const p = evPrompt.value;
  if (!p) return;
  evPrompt.value = null;
  p.resolve(value);
}
/** 输入框回车提交 */
function onEvPromptKeydown(e: KeyboardEvent): void {
  if (e.key !== "Enter") return;
  evPromptClose(evPrompt.value?.value ?? "");
}

/**
 * ★ 结果弹窗（购买成功 / 打造成功 / 升级成功 / 溶解成功…）
 *   飘字（showToast）几秒就散，重要结果必须让玩家点一下确认。
 */
const evNotice = ref<{ title: string; detail: string; okText: string; resolve: () => void } | null>(null);
function evNoticeOpen(opts: { title: string; detail?: string; okText?: string }): Promise<void> {
  // 已有同类弹窗未关闭 → 关掉旧的再开新的（连续操作不能把结果吞掉）
  if (evNotice.value) { evNotice.value.resolve(); evNotice.value = null; }
  return new Promise((resolve) => {
    evNotice.value = {
      title: String(opts.title || ""),
      detail: String(opts.detail || ""),
      okText: String(opts.okText || "知道了"),
      resolve,
    };
  });
}
function evNoticeClose(): void {
  const n = evNotice.value;
  if (!n) return;
  evNotice.value = null;
  n.resolve();
}

/** ★ 事件脚本读背包（ctx.bag.list）
 *  前端已有本地派生的 sysBagItems（参数卡 + bagMeta + itemMeta 合并），
 *  直接用它即可，不必等后端回包。 */
function eventBagList(): Array<{ name: string; count: number; kind: string; rarity: string; heal: number; lv?: number; desc?: string }> {
  return sysBagItems.value.map((it) => ({
    name: String(it.name || ""),
    count: Math.max(1, Math.round(Number(it.count) || 1)),
    kind: String((it as any).kind || "material"),
    rarity: String((it as any).rarity || "common"),
    heal: Math.round(Number((it as any).heal) || 0),
    lv: (it as any).lv != null ? Math.round(Number((it as any).lv) || 1) : undefined,
    desc: (it as any).desc ? String((it as any).desc) : undefined,
  })).filter((x) => !!x.name);
}

/** ★ 事件脚本移除物品（ctx.bag.remove）
 *  走 sendTick("sys_bag_remove") 让后端落账（前端直接改 state 会被宿主 push 覆盖）。 */
function eventBagRemove(name: string, count = 1): Promise<boolean> {
  const nm = String(name || "").trim();
  if (!nm) return Promise.resolve(false);
  sendTick("sys_bag_remove", { name: nm, count: Math.max(1, Math.round(count)) });
  showToast(`失去 ${nm}${count > 1 ? `×${count}` : ""}`);
  return Promise.resolve(true);
}

/** 事件系统发放物品：走 sendTick("sys_item_add") 让 mockHost 接管（避免本地 state 被 mock 全量覆盖） */
function evGiveItem(name: string, count = 1): void {
  const n = Math.max(1, Math.round(count));
  if (!name) return;
  // ★ 关键：必须走 sendTick → mockHost 改它的 state.items + playerCard.items → 推回 tf_plugin_state
  //   直接改本地 state.value 会被 mock 的 push state 整份覆盖，物品会消失
  sendTick("sys_item_add", { name, count: n });
  showToast(`获得 ${name}${n > 1 ? `×${n}` : ""}`);
}

/** AI 托管角色的采集产出：落进该角色的 entity._aiBag（entry.js/ts 是唯一权威写入方）。
 *  不走 sys_item_add —— 那条链写的是玩家参数卡派生的共享背包，会让所有 AI 的产出
 *  混进玩家腰包，而 sensor.ts 的 inventoryFull 判的是 _aiBag，两者对不上。 */
function evGiveItemToAi(roleId: string, name: string, count = 1): void {
  const n = Math.max(1, Math.round(count));
  if (!name || !roleId) return;
  sendTick("ai_bag_add", { roleId, name, count: n });
  showToast(`${roleId} 获得 ${name}${n > 1 ? `×${n}` : ""}`);
}

/** 插件下发的用户参数卡（宿主每 tick 注入 ctx.playerCard → state.playerCard） */
const sysCard = computed<Record<string, any>>(() => ((state.value as any)?.playerCard || {}) as Record<string, any>);
const sysGold = computed(() => Math.round(Number(sysCard.value?.money ?? 0)));

// ★ 系统面板-路段页 / 载具页（末世车队）
const sysSegmentInfo = computed(() => (isSegmentLevel(currentLevelName.value) ? segmentImageInfo(currentLevelName.value) : null));
const sysSegmentBgPreview = computed(() => (isSegmentLevel(currentLevelName.value) ? segmentBackgroundUrl(currentLevelName.value) : null));

// ★ 路段生成模式 / 背景模式（2026-12-12 路段.生成模式.md）：全局设置，作用于重新生成与新路段
const sysSegmentMapMode = ref(getSegmentMapMode());
const sysSegmentBgMode = ref(getSegmentBgMode());
/** 当前路段来源信息（地形类型 / 路段图名称 / 路段模式 / 路段背景模式）——依赖 segSourceRev 刷新 */
const sysSegmentSourceInfo = computed(() => {
  void segSourceRev.value;
  return isSegmentLevel(currentLevelName.value) ? segmentSourceInfo(currentLevelName.value) : null;
});
function onSysSegMapMode(m: string): void {
  setSegmentMapMode(m as any);
  sysSegmentMapMode.value = getSegmentMapMode();
  showToast(`路段模式：${sysSegmentMapMode.value === "auto" ? "概率（默认）" : sysSegmentMapMode.value}`);
}

/**
 * ★ 路段地图生成状态（2026-12-12 用户反馈「重新生成样例图的路段地图失败」却啥也不提示）：
 *   面板显示状态行用（computed 是惰性的，放这里安全）。
 */
const sysSegGenState = computed(() => {
  void segGenStateRev.value;
  const lv = currentLevelName.value;
  return isSegmentLevel(lv) ? getSegGenState(lv) : null;
});
function onSysSegBgMode(m: string): void {
  setSegmentBgMode(m as any);
  sysSegmentBgMode.value = getSegmentBgMode();
  // ★ 切回 agent/概率：兜底期间被清掉的 AI 背景图要重新发起生成（画面立即从预置天空切回 AI 图）
  const lv = currentLevelName.value;
  if (sysSegmentBgMode.value !== "fallback" && isSegmentLevel(lv)) {
    try { requestSegmentBackground(lv); } catch { /* 生成失败保持现状 */ }
  }
  showToast(`路段背景模式：${sysSegmentBgMode.value === "auto" ? "概率（默认）" : sysSegmentBgMode.value === "fallback" ? "兜底（预置天空图）" : sysSegmentBgMode.value}`);
}
// ★ 路段出生点安全区开关（2026-12-21）：默认关。开启后出生点周围生成安全区
//   （野怪不追不攻、怪被推出、刷怪被推离）。切换立即生效：
//   - publishSafeZones 重发 __mapSafeZones（mockHost standalone 路径）；
//   - 宿主路径由 localEnemiesPayload 每 tick 带 safeZones（entry.js AI 即时感知）。
const sysSegmentSafeZone = ref(getSegmentSafeZone());
function onSysSegSafeZone(on: boolean): void {
  setSegmentSafeZone(on === true);
  sysSegmentSafeZone.value = getSegmentSafeZone();
  publishSafeZones(mapCfg.value);
  showToast(`出生点安全区：${sysSegmentSafeZone.value ? "已开启（野怪不进圈追击）" : "已关闭（默认，无安全区）"}`);
}
// ★ minimap 路段进度条：本段总长 / 已走比例 / 剩余米数（X 从出生端 -半宽 → 出口端 +半宽）
// ★ 向后进入的段（2026-12-10）：落点在右端、目标是走回左端——进度/剩余按「距左端」算，
//   否则刚进门显示「剩7m」往左走反而越走越大（用户实测「哪里来的剩100m」）。
//   segBackwardSegs 由 switchLevel 在真实向后穿门时登记（刷新恢复=向前语义不登记）。
const segBackwardSegs = new Set<string>();
const segTotalM = computed(() => {
  const built = isSegmentLevel(currentLevelName.value) ? getBuiltSegment(currentLevelName.value) : null;
  return built ? built.width : Math.round(mapCfg.value?.size[0] ?? 137);
});
const segProgressPct = computed(() => {
  const half = segTotalM.value / 2;
  const x = me.value?.x ?? 0;
  const walked = segBackwardSegs.has(String(currentLevelName.value)) ? half - x : x + half;
  return Math.round(Math.max(0, Math.min(100, (walked / segTotalM.value) * 100)));
});
const segRemainM = computed(() => {
  const half = segTotalM.value / 2;
  const x = me.value?.x ?? 0;
  return Math.max(0, Math.round(segBackwardSegs.has(String(currentLevelName.value)) ? x + half : half - x));
});
const segIdxNow = computed(() => parseSegmentLevel(currentLevelName.value)?.seg ?? 1);
const sysSegmentMeta = computed(() => {
  const lv = currentLevelName.value;
  const ref = parseSegmentLevel(lv);
  if (!ref) return null;
  const meta = getSegMeta(state.value, ref.seg, ref.variant);
  // ★ 路段信息 agent 的叙述优先（convoy-doomsday-roadsection-info；失败/未到时回落 meta 原文）
  const info = getRoadsectionInfo(windowKeyOf(ref));
  return info?.narration && meta ? { ...meta, narration: info.narration } : meta;
});
/** 分叉选项：当前段 meta.forks（修正2：宿主每段恒有骨架）优先，回退 state.fork；agent 文案优先回填 */
const sysForkOptions = computed(() => {
  const ref = parseSegmentLevel(currentLevelName.value);
  const cur = ref ? getSegMeta(state.value, ref.seg, ref.variant) : null;
  const base = (cur && Array.isArray(cur.forks) && cur.forks.length)
    ? cur.forks
    : (Array.isArray((state.value as any)?.fork) ? (state.value as any).fork : []);
  const info = ref ? getRoadsectionInfo(windowKeyOf(ref)) : null;
  if (!info?.forks?.length) return base;
  return base.map((f: any, i: number) => {
    const a = info.forks[i];
    return a?.name ? { ...f, name: a.name, title: a.name, desc: a.desc || f?.desc } : f;
  });
});
/** 路段 key（"N" / "N#k"），与 imgKey 同口径 */
function windowKeyOf(ref: { seg: number; variant: number } | null): string {
  if (!ref) return "";
  return ref.variant > 0 ? `${ref.seg}#${ref.variant}` : String(ref.seg);
}
const sysFleet = computed(() => (state.value as any)?.__convoyDb?.fleet || (state.value as any)?.fleet || []);
const sysActiveVehicleId = computed(() => (state.value as any)?.__convoyDb?.convoy?.leadVehicleId || "");
function onSysSegRegen(): void {
  const lv = currentLevelName.value;
  if (!isSegmentLevel(lv)) return;
  // ★ 背景模式兜底（2026-12-12 路段.生成模式.md）：用**已生成的预置天空图**，不调 AI。
  //   点这个按钮 = **切换到下一张**兜底天空（地图集 images/sky 优先，其次内置四张）。
  if (getSegmentBgMode() === "fallback") {
    regenerateSegmentBackground(lv);
    const r = cycleFallbackSky(lv);
    showToast(`已切换兜底天空图：${r.name}（${r.idx + 1}/${r.total}${r.from === "atlas" ? "，地图集" : "，内置"}）`);
    return;
  }
  if (regenerateSegmentBackground(lv)) showToast("已发起路段背景重绘，请稍候…");
  else showToast("路段尚未拼装，无法重绘");
}

// ★ 修正2（2026-12-06）：路段页签扩展数据源
const sysRoadInfo = computed(() => {
  const ref = parseSegmentLevel(currentLevelName.value);
  return ref ? getRoadsectionInfo(windowKeyOf(ref)) : null;
});
/** 上一个路段摘要（window 有 meta 才显示；掉头向后走过的段会一直有） */
const sysPrevSeg = computed(() => {
  const ref = parseSegmentLevel(currentLevelName.value);
  // ★ 2026-12-12 有符号段轴：后向链段号可负，seg=0 的上一段是 convoySeg-1
  if (!ref) return null;
  const m = getSegMeta(state.value, ref.seg - 1, 0);
  if (!m) return null;
  return { seg: Number(m.seg), type: String(m.type || ""), weather: String(m.weather || ""), time: String(m.time || "") };
});
/** 岔路预生成状态（与 sysForkOptions 索引对齐：pending/ready/failed） */
const sysForkStatuses = computed(() => {
  void forkPregenRev.value;   // 响应式：trackForkPregen 登记/完成时刷新
  const lv = currentLevelName.value;
  if (!isSegmentLevel(lv)) return [];
  return nextSegmentCandidates(lv, () => state.value).map((c) => {
    const raw = getForkPregenStatus(c);
    // ★「已就绪」必须真能走进去：正向进岔路的闸门（switchLevel isSegmentReady withImage）
    //   还要背景图就绪或已放弃（failed）。地图注册完但图没好时显示「生成中」，
    //   不再出现徽章就绪、踩上传送门却提示「路段生成中」的假就绪（2026-12-06 用户反馈）。
    //   segImageState 是 reactive：图完成/失败写状态即触发本 computed 重算。
    if (raw !== "ready") return raw;
    return isSegmentReady(c, () => state.value, true) ? "ready" : "pending";
  });
});
/** 缓存路段量（库值异步回填；UI 改动即时生效） */
const sysSegCacheMax = ref(10);
void loadSegCacheMax().then((v) => { sysSegCacheMax.value = v; });
// ★ 路段模式 / 背景模式：库值异步回填（未读到前 UI 显示默认「概率」）
void loadSegmentMapMode().then((m) => { sysSegmentMapMode.value = m; });
void loadSegmentBgMode().then((m) => { sysSegmentBgMode.value = m; });
void loadSegmentSafeZone().then((on) => { sysSegmentSafeZone.value = on; });

function onSysForkRegen(i: number): void {
  const lv = currentLevelName.value;
  if (!isSegmentLevel(lv)) return;
  if (regenerateFork(lv, i, () => state.value)) showToast(`岔路 ${i + 1} 已重新发起生成，稍候…`);
  else showToast("该岔路无法重新生成");
}

function onSysSegCacheMax(n: number): void {
  setSegCacheMax(n);
  sysSegCacheMax.value = getSegCacheMax();
}

// ★ 路段页：重新生成路段地图（换 seed 重出布局与图块层，存档同步刷新）
function onSysSegRegenMap(): void {
  const lv = currentLevelName.value;
  if (!isSegmentLevel(lv)) return;
  // ★ 路段模式（2026-12-12 路段.生成模式.md）：生成流按当前模式走（概率/agent/agent图/兜底/样例）
  const modeLabel: Record<string, string> = { auto: "概率", agent: "agent", proto: "agent图", fallback: "兜底", sample: "样例" };
  const m = getSegmentMapMode();
  // ★ 只说「正在重新生成」——成功/失败由生成状态回调给结果提示，不在这里先报成功
  if (regenerateSegmentMap(lv, () => state.value)) showToast(`正在重新生成路段地图（模式：${modeLabel[m] || m}）…`, 2500);
  else showToast("路段尚未拼装，无法重新生成");
}

// ★ 路段页：数据库存档列表（上限 10 段，FIFO）
const sysSegList = ref<any[]>([]);
const sysSegListLoading = ref(false);
async function onSysSegLoadList(): Promise<void> {
  sysSegListLoading.value = true;
  try { sysSegList.value = await listSavedSegmentMaps(); }
  catch { sysSegList.value = []; }
  finally { sysSegListLoading.value = false; }
}

/* ════════════════════════════════════════════════════════════════
   ★ 副本页（2026-12-14 副本设计.详细.md M1b）
   储存位 / 空间副本 / 预制副本清单 + 两级上限设置。
   数据层在 convoyDungeon.ts（前端储存位），进/出副本在 dungeonFlow.ts。
   ════════════════════════════════════════════════════════════════ */
const sysDungeonList = ref<any[]>([]);
/** ★ 已落在储存位里的预制副本 id（2026-12-30：生成弹窗「只用预制副本」的选择行据此标「已落档」、随机挑时避开） */
const archivedPresetIds = computed<string[]>(() => sysDungeonList.value.map((e: any) => String(e?.presetId || "")).filter(Boolean));
const sysDungeonSpaces = ref<any[]>([]);
/** ★ 已发现的地点（宿主 state.dungeonPlaces，2026-12-15 补传递：漏传时 place 副本永不显示） */
const sysDungeonPlaces = ref<string[]>([]);
const sysDungeonPresets = ref<any[]>([]);
const sysDungeonLoading = ref(false);
const sysDungeonSlotMax = ref(10);
const sysDungeonArchiveMax = ref(100);
const sysDungeonGenMode = ref("auto");
const sysDungeonCountMode = ref("auto");
/** 当前是否在副本里（宿主 state.dungeonContext） */
const sysDungeonIn = computed(() => !!(state.value as any)?.dungeonContext);
const sysDungeonTitle = computed(() => String((state.value as any)?.dungeonContext?.title || ""));

async function onSysDungeonLoadList(): Promise<void> {
  sysDungeonLoading.value = true;
  try {
    sysDungeonList.value = await dungeonStore.listAll();
    sysDungeonSpaces.value = await dungeonStore.listSpaces();
    sysDungeonPlaces.value = (((state.value as any)?.dungeonPlaces as string[]) || []);
    // ★ 僵尸「生成中」清理（2026-12-17）：dev-host / 页面重启后没人再把条目转正 →
    //   超过 8 分钟仍「生成中」的判为中断 → 标失败并给出【重新生成】（否则永久转圈）。
    const now = Date.now();
    let dirty = false;
    for (const e of sysDungeonList.value as any[]) {
      if (e?.genState !== "generating") continue;
      const started = Number(e.savedAt) || now;
      if (now - started > 8 * 60 * 1000) {
        await dungeonStore.markGenState(String(e.key), "failed", "生成中断（服务重启或超时）——可点【重新生成】");
        dirty = true;
      }
    }
    if (dirty) sysDungeonList.value = await dungeonStore.listAll();
    sysDungeonPresets.value = await listPresetDungeons();
    sysDungeonSlotMax.value = await dungeonStore.getSlotMax();
    sysDungeonArchiveMax.value = await dungeonStore.getArchiveMax();
    sysDungeonGenMode.value = await dungeonStore.getGenMode();
    sysDungeonCountMode.value = await dungeonStore.getCountMode();
  } catch {
    sysDungeonList.value = [];
  } finally {
    sysDungeonLoading.value = false;
  }
}

/** 进入副本（预制副本 id；首次进入会读地图集生成并存档） */
async function onSysDungeonEnter(presetId: string): Promise<void> {
  // ★ 空间副本条目缺入口（既非预制场所、舱室映射也没了——多半是原载具已卖出）→ 说清原因
  if (!presetId) { showToast("⚠ 无法进入：这个空间副本没有可用入口——既不是预制场所，也没有对应的载具舱室映射（可能原载具已卖出，可删除该条目）"); return; }
  const r = await enterPresetDungeon(presetId);
  if (!r.ok) {
    showToast(`⚠ ${r.msg}`);
  } else {
    // ★ 进入成功 → 清掉过时的失败标记（预制副本也要清）
    try { await dungeonStore.markGenState(dungeonLevelName(presetId), "ok"); } catch { /* 忽略 */ }
    showToast(r.msg, 1500);
  }
  void onSysDungeonLoadList();
}

/** ★ 空间副本（M3a）：进入载具内部空间（舱室）；不占名额、内容存数据库 */
async function onSysVehEnterSpace(id: string, cabin: string): Promise<void> {
  const r = await enterSpaceCabin(id, cabin);
  if (!r.ok) showToast(`⚠ ${r.msg}`);
  else showToast(r.msg, 1500);
}

/* ── 副本生成弹窗（2026-12-14） ── */
const dungeonGenOpen = ref(false);
const dungeonGenBusy = ref(false);
const dungeonGenBusyText = ref("");
/** ★ 正在修改的副本条目（null = 新建模式） */
const dungeonEditing = ref<any>(null);
/** ★ 2026-12-20：**副本 key 的独立备份** —— dungeonEditing 在「保存副本信息」后会被置 null，
 *   但副本内容面板还开着（改形象 / 清除形象要落档）→ key 不能跟着一起没了。 */
const dungeonEditingKey = ref<string>("");
/** ★ 编辑模式：原型图 dataURL / 重生成中 / NPC 弹窗（2026-12-16） */
const dungeonProtoImage = ref("");
const dungeonRegenBusy = ref(false);
const dungeonNpcOpen = ref(false);
const dungeonNpcRows = ref<any[]>([]);
const dungeonNpcTitle = ref("");
/** ★ 实体形象面板（副本实体专用，2026-12-17）：当前要换形象的副本实体 */
const dungeonAppearanceTarget = ref<any>(null);   // { key, kind, id, name }
const dungeonAppearanceOpen = ref(false);
const dungeonGenFormPrefill = ref<any>({ ...DEFAULT_GEN_FORM });
/** 打开弹窗（新建模式） */
function onSysDungeonOpenGen(): void {
  dungeonEditing.value = null;
  dungeonGenFormPrefill.value = { ...DEFAULT_GEN_FORM };
  dungeonGenOpen.value = true;
}

/** ★ 修改副本信息：打开弹窗（编辑模式，预填存档里的信息） */
async function onSysDungeonEdit(entry: any): Promise<void> {
  const key = String(entry?.key || "");
  if (!key) return;
  const loaded = await dungeonStore.loadDungeon(key);
  if (loaded.status !== "ok") { showToast("⚠ 副本档读取失败"); return; }
  const spec = (loaded.save.spec || {}) as any;
  dungeonEditingKey.value = key;
  dungeonEditing.value = {
    key,
    kind: String(loaded.save.kind || "story"),
    subtype: String(loaded.save.subtype || ""),
    title: String(loaded.save.title || ""),
    spec,
    // ★ 2026-12-28：这个副本**实际是怎么生成的**（preset / agent / mixed / sample / fallback）。
    //   spec.genMode 现在是「下次重新生成时用的方式」（可改可存），不再是「当前实际来源」——
    //   弹窗要靠它区分「已是 AI 原型图副本（可重新切图）」和「不是（只能整张重新生成）」。
    source: String((loaded.save as any).source || ""),
  };
  // ★ 原型图（AI 原型图模式）：读宿主存的原图引用 → 修改面板显示
  dungeonProtoImage.value = "";
  // 引用优先用存档里的；缺省按 key 兜底（首次生成时 protoRef 就是这个 key）
  const protoRef = String(spec.protoRef || `convoy_dungeon_proto_img:${key}`);
  try {
    // ★ 大图要 120s（2026-12-16）：1K 原型图过一次通道要十几秒
    const raw = await toonflowJsApi.pluginData.get(protoRef, undefined, 120000);
    if (typeof raw === "string" && raw.startsWith("data:")) dungeonProtoImage.value = raw;
    else showToast("⚠ 原型插画读不到（宿主未响应或已过期）", 3000);
  } catch (e: any) {
    showToast(`⚠ 原型插画读取失败：${String(e?.message || e).slice(0, 40)}`, 3200);
  }
  // ★ NPC 清单（BOSS/怪/NPC + 形象 + **非诡异副本的 AI 设计 NPC/物件**）
  dungeonNpcRows.value = dungeonContentRowsOf(spec, dungeonEditing.value?.key || dungeonEditingKey.value);
  dungeonGenFormPrefill.value = {
    kind: String(loaded.save.kind || "story"),
    subtype: String(loaded.save.subtype || ""),
    // ★ 生成方式：回显当初用的那一种（2026-12-17）——之前写死 preset，
    //   用户看到的与自己选的不一致。存档没有就退回 preset。
    genMode: (String(spec.genMode || "preset") as any),
    // ★ 选中的预制副本（2026-12-30）：预选回这个副本自己的那一个（「重新生成」换预制时有默认项）
    presetId: String(loaded.save.presetId || (spec.presetId as string) || ""),
    title: String(loaded.save.title || ""),
    desc: String(spec.desc || ""),
    props: String(spec.props || ""),
    events: String(spec.events || ""),
    prompt: String(spec.prompt || ""),
    boundVehicleId: String(spec.boundVehicleId || ""),
    weather: String(spec.weather || "阴"),
    time: String(spec.time || "黄昏"),
    risk: (String(spec.risk) === "danger" ? "danger" : "safe") as any,
    dangerLv: Math.max(1, Math.min(3, Math.round(Number(spec.dangerLv) || 1))),
    // ★ 背景图视角类型回显（2026-12-22）：老档没有 → 回退默认鸟瞰图
    viewType: String(spec.viewType || DEFAULT_VIEW_TYPE),
    // ★ 诡异设定回显（2026-12-17）：从 spec.weird 映射回表单，
    //   之前完全不填 → 显示成默认值（城郊「喜鹊楼」/ 有人亲口回答她一次）
    weirdOrigin: String((spec.weird?.setting?.origin) || ""),
    weirdHeart: String((spec.weird?.setting?.heart) || ""),
    weirdTruthCount: Math.max(1, Math.min(4, Math.round(
      Number(spec.weird?.truths?.length) || Number(spec.weird?.truthCount) || 3))),
    weirdRuleCount: Math.max(3, Math.min(6, Math.round(
      Number(spec.weird?.rules?.length) || Number(spec.weird?.ruleCount) || 4))),
    weirdHasBoss: !!spec.weird?.boss,
    weirdMobCount: Math.max(0, Math.min(5, Math.round(
      Number(spec.weird?.mobs?.length) || Number(spec.weird?.mobCount) || 2))),
    weirdNpcCount: Math.max(0, Math.min(3, Math.round(
      Number(spec.weird?.npcs?.length) || Number(spec.weird?.npcCount) || 1))),
    weirdSurviveSec: Math.max(30, Math.min(300, Math.round(Number(spec.weird?.surviveSec) || 60))),
  };
  dungeonGenOpen.value = true;
}

/** ★ 保存修改：只改信息（title/desc/props/events/weather/time），**地图本体不动** */
async function onSysDungeonSaveEdit(form: DungeonGenForm): Promise<void> {
  const key = String(dungeonEditing.value?.key || "");
  if (!key) return;
  const loaded = await dungeonStore.loadDungeon(key);
  if (loaded.status !== "ok") { showToast("⚠ 副本档读取失败"); return; }
  const save = loaded.save;
  save.title = form.title;
  save.spec = {
    ...(save.spec || {}),
    title: form.title,
    desc: form.desc,
    props: form.props,
    events: form.events,
    prompt: form.prompt,
    boundVehicleId: form.boundVehicleId,
    weather: form.weather,
    time: form.time,
    risk: form.risk,
    dangerLv: form.dangerLv,
    // ★ 生成方式（2026-12-28 修「切换生成方式 → 保存 → 再进去没变化」）：
    //   回显读的是 spec.genMode（见 onSysDungeonEdit），而这里此前**漏写**该字段
    //   → 保存后 spec.genMode 仍是旧值 → 再打开还是原来的生成方式。
    //   与 viewType 同口径：它也是「下次重新生成时用的方式」，只改信息不动地图本体。
    genMode: form.genMode,
    // ★ 选中的预制副本（2026-12-30）：与 genMode 同口径，下次「重新生成」才知道用哪个
    presetId: form.presetId ?? (save.spec as any)?.presetId,
    // ★ 背景图视角类型（2026-12-22）：落进 spec → 「重新生成并切图」按新视角出图
    viewType: form.viewType,
  };
  // ★ 诡异设定写回 spec.weird（2026-12-17）：改了来源/心结/数量要真的生效
  if (String(save.subtype || "") === "weird") {
    const w0: any = (save.spec as any)?.weird || {};
    const rules = Array.isArray(w0.rules) ? w0.rules : [];
    const truths = Array.isArray(w0.truths) ? w0.truths : [];
    const mobs = Array.isArray(w0.mobs) ? w0.mobs : [];
    const npcs = Array.isArray(w0.npcs) ? w0.npcs : [];
    (save.spec as any).weird = {
      ...w0,
      setting: {
        ...(w0.setting || {}),
        origin: String(form.weirdOrigin || w0.setting?.origin || ""),
        heart: String(form.weirdHeart || w0.setting?.heart || ""),
      },
      truths: truths.slice(0, Math.max(1, Math.round(form.weirdTruthCount || 3))),
      rules: rules.slice(0, Math.max(3, Math.round(form.weirdRuleCount || 4))),
      mobs: mobs.slice(0, Math.max(0, Math.round(form.weirdMobCount ?? mobs.length))),
      npcs: npcs.slice(0, Math.max(0, Math.round(form.weirdNpcCount ?? npcs.length))),
      boss: form.weirdHasBoss ? (w0.boss || {}) : null,
      surviveSec: Math.max(30, Math.min(300, Math.round(form.weirdSurviveSec || w0.surviveSec || 60))),
    };
  }
  const r = await dungeonStore.saveDungeon(save);   // 就位更新（key/编号/位置都不变）
  if (!r.ok) { showToast(`⚠ 保存失败（${r.reason}）`); return; }
  // HUD 若正开着这个副本，同步新标题
  const dc = (state.value as any)?.dungeonContext;
  if (dc && String(dc.key) === key) dc.title = form.title;
  showToast(`「${form.title}」信息已更新`);
  dungeonGenOpen.value = false;
  void onSysDungeonLoadList();
}

/**
 * 按弹窗表单生成副本（分派生成方式）。
 *   agent     → 副本设计 agent 出设计单 → 程序编译成房间
 *   agent_img → 先生成 16:9 原型插画 → 切图成图集 → 拼成副本地图
 *   preset    → 直接用地图集预制副本（零生成）
 *   sample/fallback/auto → 兜底拼装（零 LLM）
 */
async function onSysDungeonGenerate(form: DungeonGenForm): Promise<void> {
  // ★ 编辑模式：保存信息修改（不改地图本体）
  if (dungeonEditing.value) {
    await onSysDungeonSaveEdit(form);
    dungeonEditing.value = null;
    return;
  }
  if (dungeonGenBusy.value) return;
  dungeonGenBusy.value = true;
  const label = `副本「${form.title}」`;
  // ★ 生成看门狗（2026-12-17 用户反馈「生成中卡半天」）：AI 原型图链路要生图+切片，
  //   慢的时候可能几分钟；超过 6 分钟没结论 → 标失败并给出【重新生成】，不再无限转圈。
  const genWatchdog = window.setTimeout(() => {
    void dungeonStore.markGenState(genKey, "failed", "生成超时（>6 分钟）——可点【重新生成】")
      .then(() => onSysDungeonLoadList())
      .catch(() => {});
    showToast(`⚠ 副本「${form.title}」生成超时（>6 分钟），可点【重新生成】`, 5000);
  }, 6 * 60 * 1000);
  // ★ 2026-12-16：先落「生成中」占位（储存位实时可见）→ 生成 → 转正/标失败。
  //   生成完成后**不自动进入**（玩家在储存位点「进入」）。
  const genKey = `${DUNGEON_LEVEL_PREFIX}Gen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const genParams = { ...form };
  try {
    if (form.genMode !== "preset" && form.genMode !== "sample") {
      await dungeonStore.startGenEntry({
        key: genKey,
        title: String(form.title || "（未命名副本）"),
        kind: form.kind === "space" ? "space" : "story",
        subtype: String(form.subtype || "quest"),
        genParams,
      });
      void onSysDungeonLoadList();
    }
    dungeonGenBusyText.value = "正在生成副本…";
    const r = await generateDungeon({
      key: genKey,
      kind: form.kind,
      subtype: form.subtype,
      genMode: form.genMode,
      title: form.title,
      desc: form.desc,
      props: form.props,
      events: form.events,
      prompt: form.prompt,
      // ★ 绑定载具（2026-12-17）：空间副本可绑任意载具（含其他角色的车）
      boundVehicleId: form.boundVehicleId,
      weather: form.weather,
      time: form.time,
      risk: form.risk,
      dangerLv: form.dangerLv,
      // ★ 背景图视角类型（2026-12-22 副本背景图.设计.md）：AI 原型插画按它定机位
      viewType: form.viewType,
      presetId: form.presetId,
      archivedPresetIds: archivedPresetIds.value,
      // ★ 诡异副本的诡异设定（2026-12-15）
      weirdOrigin: form.weirdOrigin,
      weirdHeart: form.weirdHeart,
      weirdTruthCount: form.weirdTruthCount,
      weirdRuleCount: form.weirdRuleCount,
      weirdHasBoss: form.weirdHasBoss,
      weirdMobCount: form.weirdMobCount,
      weirdNpcCount: form.weirdNpcCount,
      weirdSurviveSec: form.weirdSurviveSec,
      onProgress: (t: string) => {
        dungeonGenBusyText.value = t;
        // ★ 进度回写到占位条目 → 面板能显示「生成中…（正在生原型插画）」
        void dungeonStore.markGenState(genKey, "generating", "", t).catch(() => {});
      },
    });
    window.clearTimeout(genWatchdog);
    if (!r.ok) {
      await dungeonStore.markGenState(genKey, "failed", r.msg.replace(/^无法进入：/, ""));
      showToast(`⚠ ${r.msg}`);
    } else {
      await dungeonStore.markGenState(genKey, "ok");
      showToast(r.degraded ? `⚠ ${r.msg}` : r.msg, r.degraded ? 5000 : 2200);
    }
    dungeonGenOpen.value = false;
    void onSysDungeonLoadList();
  } catch (e: any) {
    window.clearTimeout(genWatchdog);
    await dungeonStore.markGenState(genKey, "failed", String(e?.message || e).slice(0, 60));
    showToast(`⚠ 生成异常：${String(e?.message || e).slice(0, 60)}`);
    void onSysDungeonLoadList();
  } finally {
    dungeonGenBusy.value = false;
    dungeonGenBusyText.value = "";
  }
}

/** ★ 重新生成（2026-12-16）：失败占位条目按 genParams 重跑；先删旧占位再走生成 */
async function onSysDungeonRegen(entry: any): Promise<void> {
  if (entry?.genState === "generating") {
    showToast("⚠ 这个副本正在生成中——先点【取消】再重新生成（避免两个生成并发）");
    return;
  }
  const p = entry?.genParams;
  if (!p) { showToast("⚠ 没有生成参数（旧失败条目），请删除后重新生成"); return; }
  const key = String(entry.key || "");
  if (key) await dungeonStore.deleteDungeon(key);
  await onSysDungeonGenerate(p as DungeonGenForm);
}

/** ★ 整张重新生成（2026-12-28 用户要求：修改弹窗里给「重新生成副本」按钮）。
 *  与「重新生成并切图」的区别：那个只能**换图**（要求副本本来就是 AI 原型图产出的）；
 *  这个是**推倒重来**——按弹窗里选的生成方式整张重做，任何来源的副本都能用
 *  （预制副本要换成 AI 原型图就走这条）。
 *  用**原 key** 生成 → 落档命中已有条目（convoyDungeon.saveDungeon）→ 编号 / 锁定 / 访问次数都保留，
 *  不新占储存位名额。生成是长任务（AI 原型图要几分钟）→ 关弹窗 + 状态写回条目，列表上能看进度。 */
async function onSysDungeonRegenWhole(form: DungeonGenForm): Promise<void> {
  const key = String(dungeonEditing.value?.key || "");
  if (!key) { showToast("⚠ 没有副本 key，无法重新生成"); return; }
  if (dungeonGenBusy.value) { showToast("⚠ 已有副本正在生成，请等它结束"); return; }
  dungeonGenBusy.value = true;
  dungeonGenBusyText.value = "正在重新生成副本…";
  dungeonGenOpen.value = false;
  dungeonEditing.value = null;
  try {
    void dungeonStore.markGenState(key, "generating", "", "重新生成中…").catch(() => {});
    void onSysDungeonLoadList();
    const r = await generateDungeon({
      key,
      kind: form.kind,
      subtype: form.subtype,
      genMode: form.genMode,
      title: form.title,
      desc: form.desc,
      props: form.props,
      events: form.events,
      prompt: form.prompt,
      boundVehicleId: form.boundVehicleId,
      weather: form.weather,
      time: form.time,
      risk: form.risk,
      dangerLv: form.dangerLv,
      viewType: form.viewType,
      presetId: form.presetId,
      archivedPresetIds: archivedPresetIds.value,
      weirdOrigin: form.weirdOrigin,
      weirdHeart: form.weirdHeart,
      weirdTruthCount: form.weirdTruthCount,
      weirdRuleCount: form.weirdRuleCount,
      weirdHasBoss: form.weirdHasBoss,
      weirdMobCount: form.weirdMobCount,
      weirdNpcCount: form.weirdNpcCount,
      weirdSurviveSec: form.weirdSurviveSec,
      onProgress: (t: string) => {
        dungeonGenBusyText.value = t;
        void dungeonStore.markGenState(key, "generating", "", t).catch(() => {});
      },
    });
    if (!r.ok) {
      await dungeonStore.markGenState(key, "failed", r.msg.replace(/^无法进入：/, ""));
      showToast(`⚠ ${r.msg}`);
    } else {
      await dungeonStore.markGenState(key, "ok");
      showToast(r.degraded ? `⚠ ${r.msg}` : `已按新方式重新生成：${r.msg}`, r.degraded ? 5000 : 2600);
    }
  } catch (e: any) {
    await dungeonStore.markGenState(key, "failed", String(e?.message || e).slice(0, 60));
    showToast(`⚠ 重新生成异常：${String(e?.message || e).slice(0, 60)}`);
  } finally {
    dungeonGenBusy.value = false;
    dungeonGenBusyText.value = "";
    void onSysDungeonLoadList();
  }
}

/** ★ 副本内容统计（2026-12-18 用户实测：「写着无 boss 但是有」）：
 *   之前**只统计 spec.weird（诡异块）** → 空间/剧情副本根本没有 weird →
 *   面板永远显示「BOSS：无 野怪 0 · NPC 0」，可副本里明明有 AI 设计的
 *   NPC（design.objectives 里的 explore 目标）、物件（spec.interact）、怪（design.enemies）。
 *   这里按**副本实际会落地的东西**统计，数字与副本里看到的一致。
 */
export interface DungeonContentStats {
  boss: number;
  mobs: number;
  npcs: number;
  props: number;
  npcNames: string[];
  propNames: string[];
  mobNames: string[];
}
function dungeonContentStatsOf(spec: any): DungeonContentStats {
  const w = (spec?.weird || {}) as any;
  const d = (spec?.design || {}) as any;
  const mobNames: string[] = [];
  for (const m of Array.isArray(w.mobs) ? w.mobs : []) mobNames.push(String(m?.name || "野怪"));
  for (const g of Array.isArray(d.enemies) ? d.enemies : []) {
    const n = Math.max(1, Math.min(4, Math.round(Number(g?.count) || 1)));
    for (let i = 0; i < n; i++) mobNames.push(String(g?.name || g?.arch || "副本怪"));
  }
  const npcNames: string[] = [];
  for (const n of Array.isArray(w.npcs) ? w.npcs : []) npcNames.push(String(n?.name || "NPC"));
  // ★ explore 目标 → 地图上会落一个 NPC 标记（dungeonCompose ⑥a）
  for (const o of (Array.isArray(d.objectives) ? d.objectives : []).filter((x: any) => String(x?.type) === "explore")) {
    npcNames.push(String(o?.desc || "要去的地方"));
  }
  const propNames: string[] = [];
  for (const it of Array.isArray(spec?.interact) ? spec.interact : []) propNames.push(String(it?.kind || "物件"));
  return {
    boss: w.boss && typeof w.boss === "object" ? 1 : 0,
    mobs: mobNames.length,
    npcs: npcNames.length,
    props: propNames.length,
    mobNames, npcNames, propNames,
  };
}
/** ★ 当前编辑副本的内容统计（给修改面板显示） */
const dungeonContentStats = computed<DungeonContentStats>(() => dungeonContentStatsOf(dungeonEditing.value?.spec));

/** ★ 副本 NPC 清单（从 spec.weird 抽 BOSS/怪/NPC + 形象） */
function dungeonNpcRowsOf(w: any): any[] {
  if (!w || typeof w !== "object") return [];
  const out: any[] = [];
  if (w.boss && typeof w.boss === "object") {
    out.push({
      kind: "boss",
      id: String(w.boss.id || "boss"),
      name: String(w.boss.name || "BOSS"),
      desc: String(w.boss.desc || ""),
      sprite: String(w.boss.sprite || ""),
      editable: true,
    });
  }
  for (const m of Array.isArray(w.mobs) ? w.mobs : []) {
    out.push({
      kind: "mob",
      id: String(m?.id || ""),
      name: String(m?.name || ""),
      desc: String(m?.desc || ""),
      sprite: String(m?.sprite || ""),
      editable: true,
    });
  }
  for (const n of Array.isArray(w.npcs) ? w.npcs : []) {
    out.push({
      kind: "npc",
      id: String(n?.id || ""),
      name: String(n?.name || ""),
      desc: String(n?.desc || ""),
      sprite: String(n?.sprite || ""),
      editable: true,
    });
  }
  return out;
}

/** ★ 副本内容清单（2026-12-18）：**非诡异副本**里 AI 设计的东西也要列出来
 *   —— explore 目标（地图上的 NPC 标记）与 interact（物件/事件/宝箱）。
 *   这些没有 spec.weird 的 sprite 字段可写回 → editable=false（形象按钮不显示）。
 */
function dungeonContentRowsOf(spec: any, dKey?: string): any[] {
  const rows = dungeonNpcRowsOf(spec?.weird);
  // ★ 2026-12-20：每行带上**副本 key** —— 「清除形象」要靠它落档
  //   （dungeonEditing 在「保存副本信息」后会被置 null → 那时只有行上的 key 可用）
  const _key = String(dKey || "");
  const d = (spec?.design || {}) as any;
  let i = 0;
  for (const o of (Array.isArray(d.objectives) ? d.objectives : []).filter((x: any) => String(x?.type) === "explore")) {
    const _nm = String(o?.desc || "要去的地方");
    const _it = (Array.isArray(spec?.interact) ? spec.interact : []).find((x: any) => String(x?.kind || "") === _nm);
    rows.push({
      kind: "npc",
      // ★ 2026-12-20：id 用**目标名**（原来用 explore_0，写回时按名找不到条目）
      id: _nm,
      name: _nm,
      desc: String(o?.desc || ""),
      // ★ 形象来源：设计单 objectives 的 sprite（权威）→ 面板缩略图读它
      sprite: String(o?.sprite || _it?.sprite || ""),
      // ★ 类型与形象都可改（原来 editable=false 把形象按钮整个藏了 —— 用户 2026-12-20 要求）
      editable: true,
      // ★ 2026-12-19：NPC 的交互类型可改（写进设计单的 interactType）
      interactType: String(o?.interactType || _it?.type || "explore"),
      scope: "npc",
      target: _nm,
      key: _key,
    });
  }
  let j = 0;
  for (const it of Array.isArray(spec?.interact) ? spec.interact : []) {
    // ★ 2026-12-19：NPC 行改过类型后，会在 spec.interact 里留一条 fromObjective 的回写条目 ——
    //   它已经以上面的「NPC 行」身份列过了，这里跳过，否则同一个对象在面板里出现两行。
    if ((it as any)?.fromObjective) continue;
    rows.push({
      kind: "prop",
      id: String(it?.kind || `prop_${j++}`),   // ★ id 用 kind 名 → 形象/类型写回能定位到条目
      name: String(it?.kind || "物件"),
      desc: String(it?.desc || ""),
      sprite: String(it?.sprite || ""),
      // ★ 2026-12-19：物件的形象与交互类型都可改
      editable: true,
      interactType: String(it?.type || "explore"),
      scope: "prop",
      // target = 这一行对应的**对象名**（写回时按它定位条目；kind 只是类别标记）
      target: String(it?.kind || ""),
      // ★ 宝箱（chestNamesOf 补进 spec.interact 的「宝箱N」）：它是地图上的 CHEST 对象，
      //   位置按种子走、没有实体 → 交互类型 / 实体形象 / 摆放都不适用，面板里不给改。
      isChest: String(it?.action || "") === "loot" && /^宝箱\d*$/.test(String(it?.kind || "")),
      key: _key,
    });
  }
  return rows;
}

/** ★ 重新生成并切图（AI 原型图） */
async function onSysDungeonRegenProto(): Promise<string> {
  const key = String(dungeonEditing.value?.key || "");
  if (!key) return "没有副本 key";
  dungeonRegenBusy.value = true;
  try {
    const r = await regenerateDungeonProto(key);
    if (!r.ok) { showToast(`⚠ ${r.msg}`, 4000); return r.msg; }
    showToast("🎨 原型插画已重新生成并切图，地图已更新", 2600);
    await onSysDungeonEdit(dungeonEditing.value);   // 重新读档刷新面板
    return "";
  } finally {
    dungeonRegenBusy.value = false;
  }
}

/** ★ 重新生成地图 json */
async function onSysDungeonRegenMap(): Promise<string> {
  const key = String(dungeonEditing.value?.key || "");
  if (!key) return "没有副本 key";
  dungeonRegenBusy.value = true;
  try {
    const r = await regenerateDungeonMap(key);
    if (!r.ok) { showToast(`⚠ ${r.msg}`, 4000); return r.msg; }
    showToast("🗺 地图 json 已重新生成", 2200);
    return "";
  } finally {
    dungeonRegenBusy.value = false;
  }
}

/** ★ 打开副本 NPC 弹窗 */
function onSysDungeonOpenNpc(): void {
  const spec = (dungeonEditing.value?.spec || {}) as any;
  dungeonNpcRows.value = dungeonContentRowsOf(spec, dungeonEditing.value?.key || dungeonEditingKey.value);
  dungeonNpcTitle.value = String(dungeonEditing.value?.title || "");
  dungeonNpcOpen.value = true;
}

/**
 * ★ 副本内改了内容 → **原地应用到当前所在副本**（2026-12-19）
 *   根因：宿主手里的 spec 是「进副本那一刻」的快照，前端当前关的 mapCfg / 碰撞 / 烘焙
 *   也只在切图时建一次 → 人站在副本里改交互类型 / 物件形象 / 摆放，走过去看到的还是旧的
 *   （实测：把广告改成拾取，按钮仍是「查看」；以前必须离开副本再进才生效）。
 *   做法：人就站在这个副本里时 → 宿主 sys_dungeon_apply_edit（换 spec + 按新 spawns 增删改实体，
 *   不重置进度、不挪玩家）→ 前端重建当前关的 mapCfg / 装饰索引 / 碰撞网格 / 烘焙图
 *   （与路段覆盖 segmentRev 重建是同款）。
 *   人不在副本里 → 什么都不做（下次进入自然读到新档）。
 * @returns 是否真的原地应用了
 */
async function applyDungeonEditLive(key: string): Promise<boolean> {
  const k = String(key || "");
  const s: any = state.value;
  const inside = !!k && !!s?.dungeonContext && String(s.dungeonContext.key || "") === k
    && String(currentLevelName.value || "") === k;
  if (!inside) return false;
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") return false;
  const save = loaded.save;
  const resp = await sendSysCmdAwait("sys_dungeon_apply_edit", {
    key: k, spec: save.spec || {}, spawns: save.spawns || [],
  }, 8000);
  if (!resp || resp.startsWith("当前不在副本里") || resp.startsWith("当前所在副本不是它")) return false;
  // 前端：mapCfg（热点的类型 / 位置）→ 装饰分块索引 → 碰撞网格（新涂的障碍）→ 烘焙图（画面）
  const cfg = await loadLevelByName(k);
  if (cfg) {
    mapCfg.value = cfg;
    initDecorations();
    // ★ 重建本关的**地图 NPC 实体**（mapnpc_*）：它们是**前端权威**（宿主回推不会带回来，
    //   切图时清空后按新 mapCfg.npcs 重注入），而注入是幂等的（已存在就跳过）→ 副本内把 NPC
    //   拖走后，场上那个可见实体还留在老位置（实测：标记挪到 (-10,-6)，实体还在 (1.3,1.1)）。
    //   做法：**就地更新坐标**（不删不建 —— 删了可能被宿主那份顶回同 id 的旧坐标），
    //   再补齐「新 cfg 里有、场上没有」的 NPC。
    const sNow: any = state.value;
    if (sNow && Array.isArray(sNow.entities)) {
      let moved = 0;
      let dropped = 0;
      const cfgById = new Map<string, any>(((cfg as any).npcs || []).map((n: any) => [`mapnpc_${n.id}`, n]));
      for (const e of sNow.entities) {
        const eid = String(e.id || "");
        if (!eid.startsWith("mapnpc_")) continue;
        const npc = cfgById.get(eid);
        if (!npc) { dropped += 1; continue; }             // 新图里没有这个 NPC → 稍后删掉
        const pos = freeEnemySpot(Number(npc.x) || 0, Number(npc.y) || 0);
        if (Math.abs((e.x || 0) - pos.x) > 0.05 || Math.abs((e.y || 0) - pos.y) > 0.05) moved += 1;
        e.x = pos.x;
        e.y = pos.y;
        e.homeX = pos.x;
        e.homeY = pos.y;
        e.vx = 0;
        e.vy = 0;
        cfgById.delete(eid);
      }
      // 新图里才有、场上没有的 → 补落地（inject 对已存在的会跳过，正好只补缺的）
      if (cfgById.size) injectMapNpcsToState(sNow, cfg);
      // 新图里没有的旧 NPC → 摘掉
      if (dropped) {
        sNow.entities = sNow.entities.filter((e: any) => {
          const eid = String(e.id || "");
          if (!eid.startsWith("mapnpc_")) return true;
          return ((cfg as any).npcs || []).some((n: any) => `mapnpc_${n.id}` === eid);
        });
      }
      console.info(
        `[field-survival] 副本内容改动 → 同步本关地图 NPC 实体（挪位 ${moved} / 移除 ${dropped} / 补齐 ${cfgById.size}）`,
      );
    }
  }
  await rebuildWalkGrid(k);
  invalidateBake();
  console.info(`[field-survival] 副本内容改动已原地应用（${k}）：${resp}`);
  return true;
}

/** ★ 2026-12-19：改某一行的**交互类型**（物件 / NPC 都可改） */
async function onSysDungeonSetInteractType(row: any, type: string): Promise<void> {
  const key = String(dungeonEditing.value?.key || "");
  if (!key || !row) return;
  const scope = String(row?.scope || "prop") as "prop" | "npc";
  // ★ 用 target（对象名）定位条目；kind 只是类别标记（prop/npc），不能拿去当名字用
  const kind = String(row?.target || row?.id || row?.name || "");
  // ★ 先给即时反馈：落档 + 重编译 + 原地应用合计要 1~2 秒（有 LLM 调用占着动作锁时更久），别让人以为点了没反应
  showToast("⏳ 正在保存并应用…", 1200);
  const r = await updateDungeonInteractType(key, { kind, scope }, String(type || "explore"));
  // ★ 人就在这个副本里 → 原地应用（不离开副本也能立刻看到新类型）
  const live = r.ok ? await applyDungeonEditLive(key) : false;
  showToast(r.ok ? `✅ ${r.msg}${live ? "（已应用到当前副本）" : ""}` : `⚠ ${r.msg}`, 2600);
  if (!r.ok) return;
  await onSysDungeonEdit(dungeonEditing.value);
  dungeonNpcRows.value = dungeonContentRowsOf((dungeonEditing.value as any)?.spec, dungeonEditing.value?.key || dungeonEditingKey.value);
}

/** ★ 2026-12-19：物件的**实体形象**写回（spec.interact[].sprite） */
async function onSysDungeonPropSprite(row: any, image: string): Promise<void> {
  const key = String(dungeonEditing.value?.key || "");
  const kind = String(row?.target || row?.id || row?.name || "");
  if (!key || !kind) return;
  showToast("⏳ 正在保存形象…", 1200);
  const r = await updateDungeonInteractSprite(key, kind, String(image || ""));
  const live = r.ok ? await applyDungeonEditLive(key) : false;
  showToast(r.ok ? `🎨 ${r.msg}${live ? "（已应用到当前副本）" : ""}` : `⚠ ${r.msg}`, 2600);
  if (!r.ok) return;
  await onSysDungeonEdit(dungeonEditing.value);
  dungeonNpcRows.value = dungeonContentRowsOf((dungeonEditing.value as any)?.spec, dungeonEditing.value?.key || dungeonEditingKey.value);
}

/* ★ 2026-12-19：副本编辑器（摆放物件 / 增删障碍） */
const dungeonPlaceOpen = ref(false);
const dungeonPlaceData = ref<DungeonEditData | null>(null);
/** ★ 2026-12-19：摆放编辑器的状态（显示在「副本内容」弹窗里，点不动时能看出卡在哪） */
const dungeonPlaceStatus = ref("");
/** ★ 2026-12-20：编辑器底图 = **主画面同一套烘焙结果**（地面 + 道具贴图，真实样子）
 *   之前编辑器只画深色底 + 彩点 → 用户看到的是「黑格子」，看不出副本长什么样。
 *   ★ 用 shallowRef：canvas 被深度代理成 Proxy 后 drawImage 不可靠（要保留原生对象）。 */
const dungeonPlaceBase = shallowRef<HTMLCanvasElement | null>(null);
/** ★ 2026-12-20：物件的**实际形象图**（对象名 → dataURL），画在物件格上 */
const dungeonPlaceSprites = ref<Record<string, string>>({});
/** ★ 2026-12-20：默认实体贴图（公共图集第 0 格 = 主画面上的小兵）→ 没有专属形象的实体画它 */
const dungeonPlaceDefaultTile = ref("");
/** 专属图集就绪后底图要重烘（原型插画图集是异步加载的） */
const dungeonPlaceBaseRev = ref(0);

/** 备好编辑器底图（烘焙）+ 物件形象图 */
/** ★ 从图集裁一格贴图（dataURL）—— 编辑器画「默认实体」用 */
function cropSheetTile(img: HTMLImageElement, sx: number, sy: number, sw: number, sh: number): string {
  try {
    const cv = document.createElement("canvas");
    cv.width = sw; cv.height = sh;
    const g = cv.getContext("2d");
    if (!g) return "";
    g.imageSmoothingEnabled = false;
    g.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return cv.toDataURL("image/png");
  } catch { return ""; }
}
async function prepareDungeonPlaceVisuals(key: string): Promise<void> {
  // ① 底图：**副本自己存档里的 tiled**（不是当前关卡的 getTiledRaw！）
  //   ★ 2026-12-20 用户反馈「没有加载地图副本，反而加载了当前路段的路段原型图」：
  //     在路段里打开副本的编辑面板时，当前关卡 = 路段 → getTiledRaw() 给的是路段的图。
  //     编辑器要显示的是**副本自己的地图**，所以底图必须取副本存档里的 tiled。
  //   ★ 图集也要按该副本的 tileset 选（Tiled 的 gid 按它自己的图集编号）：
  //     data:/plugindata: → 专属原型插画图集（异步加载，要等就绪）；否则公共图集。
  try {
    const loaded0 = await dungeonStore.loadDungeon(key);
    const tiledRaw: any = loaded0.status === "ok" ? (loaded0.save as any)?.tiled : null;
    if (tiledRaw) {
      // 外置图集引用（plugindata:）先还原成 dataURL，否则拿不到图集
      await restoreDungeonAtlas(tiledRaw);
      const ts0 = String((tiledRaw?.tilesets ?? [])[0]?.image || "");
      const isProto = ts0.startsWith("data:") || ts0.startsWith("plugindata:");
      let ts: HTMLImageElement | null = null;
      let tsId = "public";
      if (isProto) {
        ensureSampleTileset(tiledRaw);
        for (let i = 0; i < 60; i++) {           // 等图集就绪（最多 ~3.6s）
          ts = sampleTilesetFor(tiledRaw);
          if (ts) break;
          await new Promise((r) => setTimeout(r, 60));
        }
        tsId = "proto";
      } else if (SHEET_TILESET.ready) {
        ts = SHEET_TILESET.img;
      }
      // ★ 缓存键带图集身份：图集换了（public ↔ proto）时不能命中对方的旧烘焙
      const baked = ts ? bakeTiledMap(tiledRaw, `${key}|editor|${tsId}`, ts, 1) : null;
      dungeonPlaceBase.value = baked?.canvas || null;
    } else {
      dungeonPlaceBase.value = null;
    }
    dungeonPlaceBaseRev.value++;
  } catch { /* 取不到底图 → 编辑器回退网格底 */ }
  // ①b ★ 默认实体贴图（公共图集第 0 格 = 主画面上「没有专属形象」的小兵）
  //   → 编辑器里的物件/NPC 点画它，而不是画彩点（用户要「实体的实际样子」）。
  try {
    dungeonPlaceDefaultTile.value = SHEET_TILESET.ready
      ? cropSheetTile(SHEET_TILESET.img, 0, 0, TILE_SIZE, TILE_SIZE)
      : "";
  } catch { dungeonPlaceDefaultTile.value = ""; }
  // ② 物件形象图：spec.interact[].sprite（asset: 引用 → 取回 dataURL）
  const sprites: Record<string, string> = {};
  try {
    const loaded = await dungeonStore.loadDungeon(key);
    if (loaded.status === "ok") {
      for (const it of (Array.isArray((loaded.save as any)?.spec?.interact) ? (loaded.save as any).spec.interact : [])) {
        const nm = String(it?.kind || "");
        const sp = String(it?.sprite || "");
        if (!nm || !sp) continue;
        if (sp.startsWith("asset:")) {
          const du = await loadSpriteAssetData(sp.slice("asset:".length));
          if (du) sprites[nm] = du;
        } else {
          sprites[nm] = sp;                    // dataURL / 相对路径
        }
      }
    }
  } catch { /* 取不到 → 物件回退彩点 */ }
  dungeonPlaceSprites.value = sprites;
}
/** ★ 2026-12-20：专属（原型插画）图集是**异步加载**的 —— 编辑器打开时它可能还没就绪，
 *   这时烘焙会回退公共图集 → gid 映射错位（底图变成一堆乱图标）。
 *   图集就绪（sampleTilesetRev++）后必须**重烘**一次。 */
watch(sampleTilesetRev, () => {
  if (!dungeonPlaceOpen.value) return;
  void prepareDungeonPlaceVisuals(String(dungeonEditing.value?.key || ""));
});
async function onSysDungeonOpenPlace(): Promise<void> {
  const key = String(dungeonEditing.value?.key || dungeonEditingKey.value || "");
  // ★ 2026-12-19：点「摆放物件」必须有**可见反馈**（用户反馈「点击没有效果」）
  sysNotice.value = "正在打开副本编辑器…";
  dungeonPlaceStatus.value = "正在打开副本编辑器…";
  try { (window as any).__dpeProbe = { phase: "open-start", key }; } catch { /* ignore */ }
  if (!key) { showToast("⚠ 没有正在编辑的副本", 2500); sysNotice.value = "没有正在编辑的副本"; return; }
  try {
    const r = await loadDungeonEditData(key);
    if (!r.ok || !r.data) {
      const why = r.msg || "副本数据读不到";
      showToast(`⚠ ${why}`, 3200);
      sysNotice.value = `摆放编辑器打不开：${why}`;
      dungeonPlaceStatus.value = `打不开：${why}`;
      return;
    }
    dungeonPlaceData.value = r.data;
    dungeonPlaceOpen.value = true;
    // ★ 2026-12-20：备好**真实底图**（主画面同一套烘焙）+ 物件实际形象图 → 编辑器里能看到副本长什么样
    void prepareDungeonPlaceVisuals(key);
    sysNotice.value = r.data.canPlace ? "副本编辑器已打开" : `（只读）${r.data.placeHint}`;
    dungeonPlaceStatus.value = r.data.canPlace ? "编辑器已打开" : `只读：${r.data.placeHint}`;
    try { (window as any).__dpeProbe = { phase: "opened", key, canPlace: r.data.canPlace }; } catch { /* ignore */ }
    if (!r.data.canPlace) showToast(`ℹ ${r.data.placeHint}`, 3200);
  } catch (e: any) {
    const why = String(e?.message || e).slice(0, 80);
    showToast(`⚠ 摆放编辑器异常：${why}`, 3200);
    sysNotice.value = `摆放编辑器异常：${why}`;
    dungeonPlaceStatus.value = `异常：${why}`;
  }
}
async function onDungeonPlaceSave(edit: { interactAts: Record<string, { x: number; y: number }>; customWalls: number[][]; removedWalls?: number[][] }): Promise<void> {
  const key = String(dungeonEditing.value?.key || "");
  if (!key) return;
  showToast("⏳ 正在保存摆放…", 1200);
  const r = await saveDungeonPlacement(key, edit);
  sysNotice.value = r.ok ? `摆放已保存：${r.msg}` : `摆放保存失败：${r.msg}`;
  dungeonPlaceStatus.value = r.ok ? `已保存：${r.msg}` : `保存失败：${r.msg}`;
  showToast(r.ok ? `✅ ${r.msg}` : `⚠ ${r.msg}`, 2800);
  if (!r.ok) return;
  dungeonPlaceOpen.value = false;
  // ★ 人就在这个副本里 → 原地应用（物件挪位 / 新障碍当场生效，不用离开再进）
  const live = await applyDungeonEditLive(key);
  await onSysDungeonEdit(dungeonEditing.value);
  dungeonNpcRows.value = dungeonContentRowsOf((dungeonEditing.value as any)?.spec, dungeonEditing.value?.key || dungeonEditingKey.value);
  showToast(live ? "🗺 摆放已应用到当前副本" : "🗺 摆放已保存（进入副本时生效）", 2600);
}

/** ★ 打开副本实体的「实体形象面板」（预选 / 扩充 / AI 生成 / 我的生成） */
function onSysDungeonOpenAppearance(row: any): void {
  const ed = dungeonEditing.value;
  if (!ed || !row) return;
  dungeonAppearanceTarget.value = {
    key: String(ed.key || ""),
    kind: String(row.kind || "mob"),
    id: String(row.id || ""),
    name: String(row.name || row.id || "实体"),
  };
  dungeonAppearanceOpen.value = true;
}

/** ★ 实体形象面板选定图片 → 写回副本实体的 spec.weird.*.sprite → 落档 */
async function onDungeonAppearancePick(image: string, meta?: any): Promise<void> {
  const t = dungeonAppearanceTarget.value;
  dungeonAppearanceOpen.value = false;
  if (!t || !image) return;
  const key = String(t.key || "");
  const loaded = await dungeonStore.loadDungeon(key);
  if (loaded.status !== "ok") { showToast("⚠ 副本档读取失败，形象未保存", 3000); return; }
  const save = loaded.save;
  const spec: any = save.spec || {};
  const hit = applyDungeonEntitySprite(spec, String(t.kind || ""), String(t.id || ""), image);
  if (!hit) { showToast("⚠ 没找到该副本实体，形象未保存", 3000); return; }
  const w: any = spec.weird || {};
  save.spec = spec;
  await dungeonStore.saveDungeon(save);
  // ★ 2026-12-20：**必须重编译地图** —— 形象要进到 compose 的产物里才会显示：
  //   · 物件/宝箱 → spawns 实体带 sprite（宝箱还进了 CHEST 对象的 sprite_img 属性）
  //   · 探查目标 → explore 标记对象的 sprite_img 属性
  //   不重编译的话，存档里存了 sprite 但地图/实体还是旧的（设置完看不到变化）。
  const rg = await regenerateDungeonMap(key, { keepSeed: true });
  if (!rg.ok) showToast(`⚠ 形象已存，但地图重编译失败：${rg.msg}`, 3600);
  // ★ 人就在这个副本里 → 原地应用（宿主的 dungeonWeird 也是进副本时的快照）
  await applyDungeonEditLive(key);
  // 刷新面板里的清单与缩略图
  dungeonEditing.value = { ...dungeonEditing.value, spec };
  dungeonNpcRows.value = dungeonContentRowsOf(spec, dungeonEditing.value?.key || dungeonEditingKey.value);
  showToast(`🎨 「${t.name}」形象已更新`, 2400);
}

/** ★ 副本实体形象面板的目标列表（只有当前这一个实体） */
const dungeonAppearanceTargets = computed<any[]>(() => {
  const t = dungeonAppearanceTarget.value;
  if (!t) return [];
  return [{ id: String(t.id || ""), name: String(t.name || "实体") }];
});

/** ★ 副本实体形象：AI 生成（宿主 sys_sprite_generate）→ 写回 spec.weird */
async function onSysDungeonNpcSprite(row: any): Promise<string> {
  // ★ 2026-12-20：key 兜底到行上/独立备份（dungeonEditing 可能已被置 null）
  const key = String(row?.key || dungeonEditing.value?.key || dungeonEditingKey.value || "");
  if (!key) { showToast("⚠ 找不到副本标识，形象未生成", 3200); return ""; }
  const loaded = await dungeonStore.loadDungeon(key);
  if (loaded.status !== "ok") { showToast("⚠ 副本档读取失败"); return ""; }
  const save = loaded.save;
  const spec: any = save.spec || {};
  const w: any = spec.weird || {};
  const who = row?.kind === "boss" ? "最终 BOSS" : row?.kind === "mob" ? "野怪"
    : row?.kind === "prop" ? "副本物件" : "NPC";
  const prompt = row?.kind === "prop"
    ? `副本里的物件「${row?.name || ""}」${row?.desc || ""}，末世废土民俗诡异风格，物件立绘（单体物品，居中，纯色背景）`
    : `${who}「${row?.name || ""}」${row?.desc || ""}，末世废土民俗诡异风格，角色立绘`;
  // ★ v0.7.26：物件 → **非生物**通道（明确「没有头身脚、不要画人」）；角色/怪 → 生物通道
  const genKind = row?.kind === "prop" ? "nonbio" : "bio";
  // ★ source=npc_ai：生成的图要落进**实体侧**图库（副本面板的「我的生成」只看实体侧）
  const resp = await sendSysCmdAwait("sys_sprite_generate", { prompt, source: "npc_ai", kind: genKind }, 120000);
  let image = "";
  try {
    const j = JSON.parse(String(resp || ""));
    image = String(j?.image || j?.sprite || "");
  } catch { /* 回执不是 JSON → 失败 */ }
  if (!image) { showToast("⚠ 形象生成失败（模型未返回图片）", 3500); return ""; }
  // 写回对应实体（★ 2026-12-20：统一走 applyDungeonEntitySprite —— 宝箱 / 探查目标
  //   也能写（它们不在 spec.weird 里），否则这两类行「生成的形象」写不进去）
  if (row?.kind === "boss" && w.boss) w.boss.sprite = image;
  else if (row?.kind === "mob") {
    const m = (w.mobs || []).find((x: any) => String(x?.id) === String(row?.id));
    if (m) m.sprite = image;
  } else if (row?.kind === "npc") {
    const n = (w.npcs || []).find((x: any) => String(x?.id) === String(row?.id));
    if (n) n.sprite = image;
    else if (!applyDungeonEntitySprite(spec, "npc", String(row?.target || row?.id || ""), image)) {
      showToast("⚠ 没找到该实体的形象位置，形象未保存", 3200);
      return "";
    }
  } else if (row?.kind === "prop") {
    // ★ 2026-12-19：物件形象写在 spec.interact[] 条目上（按**对象名** target 定位）
    if (!applyDungeonEntitySprite(spec, "prop", String(row?.target || row?.id || ""), image)) {
      showToast("⚠ 没找到该物件，形象未保存", 3200);
      return "";
    }
  }
  spec.weird = w;
  save.spec = spec;
  await dungeonStore.saveDungeon(save);
  // ★ 2026-12-20：重编译地图（形象要进 compose 产物：spawns 实体 / CHEST·explore 对象属性）
  const rg = await regenerateDungeonMap(key, { keepSeed: true });
  if (!rg.ok) showToast(`⚠ 形象已存，但地图重编译失败：${rg.msg}`, 3600);
  // ★ 人就在这个副本里 → 原地应用（新形象当场换上）
  await applyDungeonEditLive(key);
  // 刷新面板里的清单
  dungeonEditing.value = { ...dungeonEditing.value, spec };
  dungeonNpcRows.value = dungeonContentRowsOf(spec, dungeonEditing.value?.key || dungeonEditingKey.value);
  showToast(`🎨 「${row?.name || "实体"}」新形象已生成并保存`, 2400);
  return image;
}

/** ★ 清除副本实体形象（★ 2026-12-20：宝箱 / 探查目标也能清）
 *  ★★ 真 bug 修复：**必须读最新档再清**，不能用面板快照 spec ——
 *     面板打开后 dungeonEditing 可能已被置 null（保存副本信息就会置 null），
 *     旧写法会拿 `{}` 当 spec 落库 → **整份副本内容被空 spec 覆盖**。
 *     现在：key 取行上/备份 → 读最新档 → 在最新 spec 上清 → 落档 → 重编译 → 原地应用。 */
function onSysDungeonNpcClearSprite(row: any): void {
  void (async () => {
    const key = String(row?.key || dungeonEditing.value?.key || dungeonEditingKey.value || "");
    if (!key) { showToast("⚠ 找不到副本标识，形象未清除", 3200); return; }
    const loaded = await dungeonStore.loadDungeon(key);
    if (loaded.status !== "ok") { showToast("⚠ 副本档读取失败，形象未清除", 3200); return; }
    const spec: any = loaded.save.spec || {};
    const w: any = spec.weird || {};
    if (row?.kind === "boss" && w.boss) w.boss.sprite = "";
    else if (row?.kind === "mob") {
      const m = (w.mobs || []).find((x: any) => String(x?.id) === String(row?.id));
      if (m) m.sprite = "";
    } else if (row?.kind === "npc") {
      const n = (w.npcs || []).find((x: any) => String(x?.id) === String(row?.id));
      if (n) n.sprite = "";
      // ★ 探查目标（不在 spec.weird 里）→ 走统一写回（空串 = 清除）
      else clearDungeonEntitySprite(spec, "npc", String(row?.target || row?.id || ""));
    } else if (row?.kind === "prop") {
      // ★ 宝箱 / 普通物件：统一写回（空串 = 清除）
      clearDungeonEntitySprite(spec, "prop", String(row?.target || row?.id || ""));
    }
    spec.weird = w;
    loaded.save.spec = spec;
    await dungeonStore.saveDungeon(loaded.save);
    // ★ 2026-12-20：重编译地图（形象在 compose 产物里，清了也要重编译才生效）
    const rg = await regenerateDungeonMap(key, { keepSeed: true });
    if (!rg.ok) { showToast(`⚠ 已清除，但地图重编译失败：${rg.msg}`, 3400); return; }
    // 面板清单刷新
    if (dungeonEditing.value) dungeonEditing.value = { ...dungeonEditing.value, spec };
    dungeonNpcRows.value = dungeonContentRowsOf(spec, key);
    // ★ 人就在这个副本里 → 原地应用（场上实体当场换回默认画法）
    await applyDungeonEditLive(key);
    showToast("已清除形象", 1600);
  })();
}

/** ★ 进入已落档副本（生成型没有 presetId） */
async function onSysDungeonEnterKey(key: string): Promise<void> {
  const r = await enterSavedDungeon(key);
  if (!r.ok) {
    showToast(`⚠ ${r.msg}`);
  } else {
    // ★ 进入成功 → 清掉过时的「失败」标记（之前进入失败标过，修好后能进就该恢复）
    await dungeonStore.markGenState(key, "ok").catch(() => {});
    showToast(r.msg, 1500);
  }
  void onSysDungeonLoadList();
}

/** ★ AI 骰子（2026-12-16）：agent 填表；失败 toast 原因并返回 null → 弹窗走本地骰 */
async function onSysDungeonDice(form?: DungeonGenForm): Promise<Partial<DungeonGenForm> | null> {
  // ★ 弹窗会把自己的表单传进来（2026-12-17）——之前没传 → prompt 空 → AI 与提示词无关
  const r = await rollDungeonFormAI(form || (dungeonGenFormPrefill.value as DungeonGenForm));
  if (!r.ok || !r.form) { showToast(`⚠ ${r.msg}（已用本地骰兜底）`, 3500); return null; }
  return r.form as Partial<DungeonGenForm>;
}

/** 离开副本（回原路段原坐标） */
async function onSysDungeonExit(): Promise<void> {
  const r = await exitDungeon({ state: state.value });
  if (!r.ok) showToast(`⚠ ${r.msg}`);
  void onSysDungeonLoadList();
}

/* ── 副本 HUD（M3b）：在副本里时显示副本名 + 离开按钮 + 空间副本的邀请入口 ── */
/** ★ 副本剧情气泡（待补④）：剧情触发器 / talk 的台词显示在这里 */
const dungeonBubble = ref<{ text: string; who: string } | null>(null);
let dungeonBubbleTimer: number | null = null;
function showDungeonBubble(who: string, text: string): void {
  dungeonBubble.value = { who, text };
  if (dungeonBubbleTimer != null) window.clearTimeout(dungeonBubbleTimer);
  dungeonBubbleTimer = window.setTimeout(() => { dungeonBubble.value = null; }, 6000);
}

const dungeonHud = computed(() => {
  const dc: any = (state.value as any)?.dungeonContext || null;
  if (!dc) return null;
  // ★ 诡异副本的规则（缺口①）：宿主在进副本时把 spec.rules 灌进 state.dungeonRules
  //   —— 玩家得先看见规矩，才谈得上「守住规矩」
  const rl = (state.value as any)?.dungeonRules;
  const weather = String((dc.spec as any)?.weather || "");
  const time = String((dc.spec as any)?.time || "");
  // ★ 诡异副本：阶段（boss 分阶段时规则会变 → 只显示当前生效的）
  const phase = Math.max(1, Math.round(Number((state.value as any)?.dungeonBossPhase) || 1));
  const ruleList = (Array.isArray(rl) ? rl : [])
    .map((r: any) => ({
      text: String(r?.text || ""),
      carrier: String(r?.carrier || ""),
      tell: String(r?.tell || ""),
      punish: String(r?.punish || "fail"),
      active: (Math.round(Number(r?.activeFrom) || 0) <= phase)
        && (!Math.round(Number(r?.activeUntil) || 0) || phase <= Math.round(Number(r.activeUntil))),
    }))
    .filter((r: any) => r.text);
  // ★ 诡异设定（2026-12-15）：来源 / 心结 / 真相碎片进度
  const weird = (state.value as any)?.dungeonWeird || null;
  return {
    title: String(dc.title || dc.key || "副本"),
    isSpace: String(dc.kind) === "space",
    desc: String((dc.spec as any)?.desc || ""),
    weather,
    time,
    // ★ 天气/时段的画面色调（待补①）
    tone: dungeonTone(weather, time),
    rules: ruleList,
    weird: weird ? {
      origin: String((weird as any)?.setting?.origin || ""),
      heart: String((weird as any)?.setting?.heart || ""),
      truth: ((weird as any)?.setting?.truth || []).map((t: any) => String(t || "")).filter(Boolean),
      truths: ((state.value as any)?.dungeonTruths || []).map((t: any) => ({
        name: String(t?.name || ""),
        got: t?.got === true,
      })),
      phase,
      bossName: String((weird as any)?.boss?.name || ""),
    } : null,
  };
});
/** 邀请候选：已结识角色（npcCards，排除已经在场上的） */
const dungeonInviteCandidates = computed(() => {
  if (!dungeonHud.value?.isSpace) return [];
  const onMap = new Set((state.value?.entities || []).map((e: any) => String(e.id)));
  // ★ 2026-12-18：被邀请进副本的客人实体 id = spaceguest_<roleId>_<ts>，
  //   但它在逻辑上**就是这个角色** → 也要排除，否则同一个人能被重复邀请（生成两个实体）。
  const onMapByRole = new Set((state.value?.entities || []).map((e: any) => String(e?.originRoleId || "")).filter(Boolean));
  return (state.value?.npcCards || [])
    // ★ 玩家自己不能被邀请（id=player）
    .filter((c: any) => c && c.id && String(c.id) !== "player" && !onMap.has(String(c.id)) && !onMapByRole.has(String(c.id)))
    .map((c: any) => ({ id: String(c.id), name: String(c.name || c.id) }));
});
/** ★ 候选列表（不要求当前在副本里）——给「系统-副本」面板里的固定邀请按钮用 */
const dungeonInviteCandidatesAll = computed(() => {
  const onMap = new Set((state.value?.entities || []).map((e: any) => String(e.id)));
  const onMapByRole = new Set((state.value?.entities || []).map((e: any) => String(e?.originRoleId || "")).filter(Boolean));
  return (state.value?.npcCards || [])
    // ★ 玩家自己不能被邀请（id=player）
    .filter((c: any) => c && c.id && String(c.id) !== "player" && !onMap.has(String(c.id)) && !onMapByRole.has(String(c.id)))
    .map((c: any) => ({ id: String(c.id), name: String(c.name || c.id) }));
});
const dungeonInviteBusy = ref(false);
/** ★ 可拖动的邀请浮层（2026-12-17）：原 HUD 内嵌 select 被小地图挡住 → 改成可拖动浮层 */
const dungeonInviteOpen = ref(false);
const dungeonInvitePos = ref({ x: 90, y: 210 });
let dungeonInviteDrag = { on: false, moved: false, x: 0, y: 0, px: 0, py: 0 };
/** ★ 2026-12-18：拖动改用 **window 级监听**，不再 setPointerCapture。
 *   setPointerCapture 会把后续 pointer 事件（含 click 的目标判定）劫持到捕获元素 →
 *   按钮点击被吞掉（用户实测「邀请按钮点击无效果」）。
 *   另：拖动后浏览器仍会补一个 click → 用 moved 标志在 click 里消费掉，避免「拖完误开列表」。 */
function onDungeonInviteDragStart(e: PointerEvent): void {
  dungeonInviteDrag = { on: true, moved: false, x: e.clientX, y: e.clientY, px: dungeonInvitePos.value.x, py: dungeonInvitePos.value.y };
  const move = (ev: PointerEvent) => onDungeonInviteDrag(ev);
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    onDungeonInviteDragEnd();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}
function onDungeonInviteDrag(e: PointerEvent): void {
  if (!dungeonInviteDrag.on) return;
  const dx = e.clientX - dungeonInviteDrag.x;
  const dy = e.clientY - dungeonInviteDrag.y;
  if (!dungeonInviteDrag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
  dungeonInviteDrag.moved = true;
  const W = window.innerWidth;
  const H = window.innerHeight;
  dungeonInvitePos.value = {
    x: Math.max(0, Math.min(W - 10, dungeonInviteDrag.px + dx)),
    y: Math.max(0, Math.min(H - 10, dungeonInviteDrag.py + dy)),
  };
}
function onDungeonInviteDragEnd(): void {
  if (dungeonInviteDrag.moved) dungeonInviteOpen.value = false;   // 拖过就不当点击
  dungeonInviteDrag.on = false;
}
/** ★ 邀请按钮点击：拖动过就忽略（别把「拖完」当「点击」） */
function onDungeonInviteBtnClick(): void {
  if (dungeonInviteDrag.moved) { dungeonInviteDrag.moved = false; return; }
  dungeonInviteOpen.value = !dungeonInviteOpen.value;
}
/** ★ 系统-副本面板里正在展开邀请列表的副本 key（空 = 没展开） */
const dungeonInvitePanelKey = ref("");
/** ★ 邀请某个角色（浮层与设置面板共用） */
function doDungeonInvite(npcId: string): void {
  dungeonInviteOpen.value = false;
  dungeonInvitePanelKey.value = "";
  void onDungeonInvite(npcId);
}

/* ★ 系统-副本面板里的固定【邀请角色】按钮（2026-12-18 用户要求：
   「系统-副本 里 我空间副本是没有一个固定的邀请按钮」）。
   行为：点【👥 邀请角色】→ 展开候选列表；点某个角色 → 若当前不在该空间副本，
   先进入该副本（宿主的邀请动作要求人在副本里），再发邀请。 */
async function onSysInviteSpace(sp: any): Promise<void> {
  const key = String(sp?.key || "");
  if (!key) { showToast("⚠ 这个空间副本没有 key", 2500); return; }
  const cur = (state.value as any)?.dungeonContext;
  if (!cur || String(cur.key) !== key) {
    // 不在目标副本里 → 先进入（生成型通用进入）
    const r = await enterSavedDungeon(key);
    if (!r.ok) { showToast(`⚠ ${r.msg}`); return; }
    await dungeonStore.markGenState(key, "ok").catch(() => {});
  }
  dungeonInvitePanelKey.value = key;
}
async function onSysInviteSpaceRole(roleId: string): Promise<void> {
  const key = String(dungeonInvitePanelKey.value || "");
  const cur = (state.value as any)?.dungeonContext;
  if (!cur || String(cur.key) !== key) {
    const r = await enterSavedDungeon(key);
    if (!r.ok) { showToast(`⚠ ${r.msg}`); return; }
  }
  dungeonInvitePanelKey.value = "";
  await onDungeonInvite(roleId);
}

/** 邀请角色进空间副本（两段式：AI 应答，角色可拒绝；sendSysCmdAwait 自动适配受理型） */
async function onDungeonInvite(roleId: string): Promise<void> {
  if (!roleId || dungeonInviteBusy.value) return;
  dungeonInviteBusy.value = true;
  try {
    const resp = await sendSysCmdAwait("sys_space_invite", { roleId }, 60000);
    if (resp) showToast(resp, 3000);
    else showToast("邀请没有得到回应", 2000);
  } finally {
    dungeonInviteBusy.value = false;
  }
}

/** 锁定 / 解锁（锁定后永不淘汰） */
async function onSysDungeonLock(key: string, locked: boolean): Promise<void> {
  await dungeonStore.setLocked(key, locked);
  showToast(locked ? "已锁定（不会被淘汰）" : "已解锁");
  void onSysDungeonLoadList();
}

/** 删除副本（存档 + 索引条目；含空间副本映射）——有二次确认 */
async function onSysDungeonDelete(key: string): Promise<void> {
  const entry = (sysDungeonList.value || []).find((e: any) => e.key === key);
  const name = String(entry?.title || key);
  const okGo = await evConfirmOpen({ title: "删除副本？", detail: `将永久删除「${name}」的地图与档案，此操作不可恢复。`, confirmText: "删除" });
  if (!okGo) return;
  await dungeonStore.deleteDungeon(key);
  showToast(`已删除「${name}」`);
  void onSysDungeonLoadList();
}

async function onSysDungeonSlotMax(n: number): Promise<void> {
  await dungeonStore.setSlotMax(n);
  sysDungeonSlotMax.value = await dungeonStore.getSlotMax();
}
async function onSysDungeonArchiveMax(n: number): Promise<void> {
  await dungeonStore.setArchiveMax(n);
  sysDungeonArchiveMax.value = await dungeonStore.getArchiveMax();
}
async function onSysDungeonGenMode(m: string): Promise<void> {
  await dungeonStore.setGenMode(m as any);
  sysDungeonGenMode.value = await dungeonStore.getGenMode();
}
async function onSysDungeonCountMode(m: string): Promise<void> {
  await dungeonStore.setCountMode(m as any);
  sysDungeonCountMode.value = await dungeonStore.getCountMode();
}

// ════════════════════════════════════════════════════════════════
// ★ 载具功能（2026-12-07，设计：md/curr_design/convoy-doomsday/载具功能设计/载具功能设计.md）
//   车库/图纸/队伍权威在前端 pluginData（vehicleStore）；实体与战斗在宿主
//   （convoy_vehicle_summon/desummon/board + entry.ts step/damage 改判）；
//   金币扣款宿主权威（sys_vehicle_pay），等回执后才改车库。
// ════════════════════════════════════════════════════════════════
void ensureVehicleStore();
void loadBpPool();   // ★ V3（2026-12-10）：图纸池（商店「图纸打造」弹框）历史池读回
watchFleetImport();
watchVehicleAI();

const sysVehicles = computed(() => { void vehicleRev.value; return garage.vehicles; });
const sysBlueprints = computed(() => { void vehicleRev.value; return garage.blueprints; });
/** ★ V2（2026-12-09）图纸池（商店「图纸打造」抽屉） */
const sysBpPool = computed(() => { void bpPoolRev.value; return bpPool.items; });
const sysBpPoolStatus = computed(() => { void bpPoolRev.value; return bpPool.status; });
const sysBpPoolError = computed(() => { void bpPoolRev.value; return bpPool.error; });
const sysSquad = computed(() => { void vehicleRev.value; return { leader: garage.squad.leader, recruited: garage.squad.recruited }; });
/** ★ 可绑定的载具（2026-12-17）：车库里的**全部**载具（含其他角色的车，ownerId≠user） */
const dungeonVehicleOptions = computed(() => {
  void vehicleRev.value;
  const list = Array.isArray(garage.vehicles) ? garage.vehicles : [];
  const roleName = (id: string): string => {
    const rid = String(id || "");
    if (!rid || rid === "user") return "";
    const c = (sysNpcCards.value || []).find((n: any) => String(n?.id) === rid);
    return String(c?.name || "队友");
  };
  return list.map((v: any) => ({
    id: String(v?.id || ""),
    name: String(v?.name || v?.id || "载具"),
    ownerName: roleName(String(v?.ownerId || "")),
  }));
});
const sysRide = computed(() => { void vehicleRev.value; return { vehicleId: rideState.vehicleId, mode: rideState.mode }; });
const sysUserLevel = computed(() => Math.max(1, Math.round(Number(sysCard.value?.level ?? 1) || 1)));
const sysUserItemsSimple = computed(() =>
  sysBagItems.value.map((it: any) => ({ key: String(it?.name || ""), name: String(it?.name || ""), icon: it?.icon, count: Number(it?.count || 1) })),
);

/** 队伍角色列表（user 行 + 招募名单；正在乘坐/身份从载具临时编制反查） */
const sysSquadMembers = computed(() => {
  void vehicleRev.value;
  // ★ 2026-12-10：state.npcs 在 convoy 链路恒空（TOWN_NPCS 为空表）→ 招募的故事角色
  //   在队伍页签显示成裸 uid（如 npc_x / role id）。改用 npcCards（宿主 ensureNpcCards
  //   每拍维护的角色卡，id=role.id=实体 id）优先解析真名，state.npcs 兜底。
  const cards: any[] = Array.isArray((state.value as any)?.npcCards) ? (state.value as any).npcCards : [];
  const npcs: any[] = Array.isArray((state.value as any)?.npcs) ? (state.value as any).npcs : [];
  const byUid = new Map<string, any>();
  for (const n of npcs) byUid.set(String(n?.uid || n?.id || ""), n);
  for (const c of cards) { const k = String(c?.id || ""); if (k && !byUid.has(k)) byUid.set(k, c); }
  const roleOf = (uid: string): { ridingName: string; role: string } => {
    for (const c of garage.vehicles) {
      if (c.driverTemp === uid) return { ridingName: c.name, role: "驾驶员" };
      if (c.passengersTemp.includes(uid)) return { ridingName: c.name, role: "乘客" };
    }
    return { ridingName: "", role: "徒步" };
  };
  const rows: Array<{ uid: string; name: string; isUser: boolean; ridingName: string; role: string }> = [
    { uid: "user", name: String(sysCard.value?.name || "你"), isUser: true, ...roleOf("user") },
  ];
  for (const uid of garage.squad.recruited) {
    rows.push({ uid, name: String(byUid.get(uid)?.name || uid), isUser: false, ...roleOf(uid) });
  }
  return rows;
});

/** 金币支付门（宿主权威扣 playerCard.money；等回执再改车库） */
async function payGold(cost: number, timeoutMs = 8000): Promise<boolean> {
  if (sysGold.value < cost) { showToast(`金币不足，需要 ${cost} 金`); return false; }
  const resp = await sendSysCmdAwait("sys_vehicle_pay", { op: "pay", cost }, timeoutMs);
  if (!resp || /不足|失败/.test(resp)) { showToast(resp || "支付失败（宿主无回执）"); return false; }
  return true;
}
/** 金币入账（卖车：target 空=给用户，非空=给角色） */
async function gainGold(amount: number, target: string | null): Promise<boolean> {
  const resp = await sendSysCmdAwait("sys_vehicle_pay", { op: "gain", amount, target });
  return !!resp && !/失败/.test(resp);
}

/** 载具卖价（设计未定价：品级/等级折算） */
function vehicleSellPrice(c: { quality: number; level: number }): number {
  return 30 + c.quality * 10 + c.level * 5;
}

/**
 * ★ 2026-12-10 用户定调：图纸**不是消耗品**，同一张图纸可重复打造多辆车。
 *   那车辆的 id 就不能是 `v_<图纸id>`（第二次打造会和第一辆撞 id，
 *   车库覆盖、召唤/收回/卖车全部指向同一辆）。这里按图纸 id 派生子 id：
 *   `v_<图纸id>_1` / `_2` …，并对已存在的 id 继续往后找空位。
 */
function craftVehicleId(blueprintId: string): string {
  const base = `v_${blueprintId}`;
  const used = new Set(garage.vehicles.map((v) => v.id));
  if (!used.has(base)) return base;
  for (let i = 2; i < 999; i++) {
    const cand = `${base}_${i}`;
    if (!used.has(cand)) return cand;
  }
  return `${base}_${Date.now().toString(36)}`;
}

/**
 * ★ 召唤任务板（2026-12-12 用户要求：系统→任务→召唤任务板，花费 5 金币）：
 *   扣 5 金 → 在当前段路肩立刻立一块任务板（与进段 30% 概率刷板同一实体协议）。
 *   已有板 / 不在路段 / 非路段关卡 → 提示不刷（不扣费）。
 */
async function onQuestSummonBoard(): Promise<void> {
  const lv = currentLevelName.value;
  if (!isSegmentLevel(lv)) { showToast("⚠ 只有车队路段能召唤任务板"); return; }
  // ★ 阶段闸门（2026-12-12 实测）：玩家阵亡（phase=over）时按钮仍可点 → 金币照扣、
  //   板立在尸体旁，玩家却没法用。阵亡/选人阶段一律不扣费。
  if (state.value?.phase !== "playing") { showToast("⚠ 角色倒下时不能召唤任务板"); return; }
  if (segmentHasBoard(state.value)) {
    // ★ 2026-12-12（用户要求「你管有没有？放到我面前」）：本段已有板 → **把板挪到玩家
    //   面前**（不收费——没有新板产生），而不是弹一句提示让玩家自己去找板在哪。
    const st0 = state.value;
    const meNow = (st0?.entities || []).find((e: any) => e.side === "player" && e.alive !== false);
    const segKey0 = windowKeyOf(parseSegmentLevel(lv));
    const boardNow = (st0?.entities || []).find((e: any) => String(e?.id) === `mapnpc_board_${segKey0}`);
    if (meNow && boardNow) {
      const bx = Number(meNow.x) + 1.6;
      const by = Math.max(-5, Math.min(9, Number(meNow.y) + 1.0));   // 与召唤同一落点口径（交互半径 2.8m 内）
      boardNow.x = bx; boardNow.y = by;
      boardNow.homeX = bx; boardNow.homeY = by;
      registerClientEntity(boardNow);   // 账本快照同步新坐标（否则回补仍是旧位置）
      bumpLocalMobsEpoch();
      showToast("📜 任务板已移到你身边（本段已有的板，不收费）");
      return;
    }
    showToast("⚠ 本段已经有任务板了");
    return;
  }
  // ★ 扣费是 await（等宿主回执）——期间宿主会推新 state 覆盖引用，且新 state 里
  //   可能还没有 player 实体（实测：await 后 spawn 找不到玩家 → 板刷不出来、金币白扣）。
  //   所以**扣费前**先捕获玩家坐标，await 后用捕获值刷板。
  const me0 = (state.value?.entities || []).find((e: any) => e.side === "player");
  if (!me0) { showToast("⚠ 找不到角色位置，稍后再试"); return; }
  const at = { x: Number(me0.x) || 0, y: Number(me0.y) || 0 };
  // ★ 回执等待放宽到 15s（默认 8s）：宿主 tick 抖动/后台标签页会让回执慢到 8s 以上，
  //   超时即判「支付失败」→ 玩家点了没反应（实测一次 6s 内无回执、随后才到）。
  const ok = await payGold(5, 15000);
  if (!ok) return;
  const st = state.value;
  if (!st) return;
  const ref = parseSegmentLevel(lv);
  const segKey = ref ? windowKeyOf(ref) : "";
  // ★ 扣费 await 后不再复查「本段是否已有板」——await 期间宿主可能已把板带回来，
  //   复查会误判成「已有」→ 直接放弃刷板（实测：金币扣了但板没刷出来）。
  //   改判「同 id 板是否已存在」：不存在就强制刷（spawnSegmentBoard 内部仍会幂等去重）。
  const spawned = forceSpawnBoard(st, segKey, at);
  // ★ 同 id 板已存在（await 期间进段钩子掷骰刷出来了）也算召唤成功——
  //   否则金币已扣却提示「召唤失败」，玩家白花钱。
  const boardEnt = (st.entities || []).find((e: any) => String(e?.id) === `mapnpc_board_${segKey}`);
  if (spawned || boardEnt) {
    // ★ 登记进客户端权威实体账本：宿主回推的 state 里没有任务板 → 靠账本回补，
    //   否则刚 push 的板下一拍就被整份替换冲掉（金币扣了、板不上场）。
    if (boardEnt) registerClientEntity(boardEnt);
    bumpLocalMobsEpoch();
    showToast("📜 任务板已立在路肩");
  } else {
    showToast("⚠ 召唤失败（请靠近路肩再试）");
  }
}

// ---------- ★ NPC 面板（2026-12-12 npc面板.md） ----------
/** 扣金币（增加/修改各 5 金币，设计原文） */
async function onSysNpcPay(cost: number): Promise<boolean> {
  return await payGold(Number(cost) || 5);
}
/**
 * ★ 生成 NPC 形象（扩充/入侵种用）：
 *   描述拼装 → 宿主 ai_fresh_sprite → 回包 state.convoyFreshSprite（target=条目 id）
 *   → npcStore.watchNpcSprite 消费 → 抠透明 → 写回条目（状态 pending/ok/fail）。
 */
function onSysNpcGenSprite(entry: NpcEntry): void {
  const kindTxt = entry.kind === "boss" ? "头目" : entry.kind === "neutral" ? "中立人物" : "敌意活物";
  const prompt = `末世废土风格${kindTxt}「${entry.name || "无名存在"}」：${entry.desc || "残破的幸存者"}。2.5D 俯视角像素风单实体全身像。面部朝向向左。`;
  requestNpcSprite(entry.id, prompt);
}
/**
 * ★ 2026-12-12（用户要求「选择实体形象后再次生成到地图上」）：入侵种保存（新增/修改）
 *   后立即落地当前段——旧实现只在进段钩子里落地，人在段内创建的入侵种要等下一次进段才现身。
 *   防重在 spawnPanelFreshInSegment 里（同段已有同名 pfresh 实体则跳过，不刷双份）。
 */
function onSysNpcSaved(entry: NpcEntry): void {
  if (!entry || entry.tier !== "fresh" || !entry.segKey) return;
  const ref = parseSegmentLevel(currentLevelName.value);
  if (!ref) return;
  const segKey = windowKeyOf(ref);
  if (String(entry.segKey) !== segKey) return;   // 归属别的段 → 仍走进段钩子
  spawnPanelFreshInSegment(state.value, segKey, ref);
}
/** NPC 召唤落点：优先本地权威位姿（宿主 state 可能滞后），再回退 state 玩家；吸附到可走格防落墙 */
function npcSummonSpot(s: any): { x: number; y: number } | null {
  const pose = lastLocalPose;
  const me = pose ? null : ((s?.entities || []) as any[]).find((e) => e?.side === "player");
  if (!pose && !me) return null;
  const base = pose || me!;
  const ang = Math.random() * Math.PI * 2;
  const dist = 3 + Math.random() * 2;
  return freeEnemySpot(base.x + Math.cos(ang) * dist, base.y + Math.sin(ang) * dist * 0.6);
}
/** 把已在场实体叫到玩家旁：同步 home/vx，避免 wander 立刻把它拉回原位 */
function callNpcEntityNearPlayer(s: any, ent: any): boolean {
  const spot = npcSummonSpot(s);
  if (!spot || !ent) return false;
  ent.x = spot.x; ent.y = spot.y;
  ent.homeX = spot.x; ent.homeY = spot.y;
  ent.vx = 0; ent.vy = 0;
  ent.wanderTimer = 0;
  bumpLocalMobsEpoch();
  return true;
}
/**
 * ★ 2026-12-12（用户要求行内【召唤】按钮）：生成并叫到玩家旁边。
 *   ★ 2026-12-10 用户再报「点了召唤只是已在场上/形象已同步，没叫到旁边」：
 *     已在场的实体必须改本地权威坐标（home/vx 一起改），不能只同步形象后 return。
 *   ★ 2026-12-10 修「普通档缺召唤按钮」：三档共用本入口——
 *     入侵种 → 复用 spawnPanelFreshInSegment（按段落地，进段钩子会自动补刷）；
 *     普通/扩充 → 会话维度条目，按条目数据单独落地当前段（不写进 freshOfSeg，
 *     否则进段钩子会把会话 NPC 当成路段入侵种反复刷）。
 *   场上已有同名/同条目实体 → 同步形象 + 移动到玩家旁（不刷双份）。
 */
function onSysNpcSummon(entry: NpcEntry): void {
  if (!entry) return;
  const ref = parseSegmentLevel(currentLevelName.value);
  if (!ref) { showToast("当前不在路段上，无法召唤"); return; }
  const segKey = windowKeyOf(ref);
  const s = state.value as any;
  if (!s || !Array.isArray(s.entities)) { showToast("场上数据未就绪，无法召唤"); return; }

  if (entry.tier === "fresh") {
    if (String(entry.segKey) !== segKey) updateNpc(entry.id, { segKey });
    const existing = (s.entities as any[]).find(
      (x) => !x?.panelEntryId && String(x?.id || "").startsWith("mapnpc_pfresh_")
        && x.name === entry.name && x.alive !== false,
    );
    if (existing) {
      if (entry.sprite && existing.exSprite !== entry.sprite) {
        existing.exSprite = entry.sprite;
        existing.customSprite = { image: entry.sprite, source: "npc_panel" };
        existing.freshSpriteState = "ok";
      }
      if (callNpcEntityNearPlayer(s, existing)) showToast(`「${entry.name}」已叫到身边`);
      else showToast(`「${entry.name}」已在场上，但找不到玩家位置`);
      return;
    }
    spawnPanelFreshInSegment(s, segKey, ref);
    return;
  }

  // 普通/扩充档：按 panelEntryId 精确定位，避免与同名入侵种互相误判
  const existing = (s.entities as any[]).find(
    (x) => x?.panelEntryId === entry.id && x.alive !== false,
  );
  if (existing) {
    if (entry.sprite && existing.exSprite !== entry.sprite) {
      existing.exSprite = entry.sprite;
      existing.customSprite = { image: entry.sprite, source: "npc_panel" };
    }
    if (callNpcEntityNearPlayer(s, existing)) showToast(`「${entry.name}」已叫到身边`);
    else showToast("找不到玩家位置，无法召唤");
    return;
  }
  const spot = npcSummonSpot(s);
  if (!spot) { showToast("找不到玩家位置，无法召唤"); return; }
  const side = entry.kind === "mob" || entry.kind === "boss" ? "enemy" : "neutral";
  const hp = 30 + entry.lv * (entry.tier === "ex" ? 12 : 10);
  const pos = spot;
  // ★ 用 mapnpc_pfresh_ 前缀：直接复用账本回补 / 宿主收编 / 金色召唤环三套现成机制
  //   （panelEntryId 用来跟路段入侵种隔离，见 mergeClientEntities / spawnPanelFreshInSegment）
  const ent = {
    id: `mapnpc_pfresh_panel_${entry.id}_${Date.now().toString(36)}`,
    side, name: entry.name,
    x: pos.x, y: pos.y, vx: 0, vy: 0,
    hp, maxHp: hp, mp: 0, maxMp: 0,
    level: entry.lv,
    atk: (entry.tier === "ex" ? 5 : 3) + entry.lv * (entry.tier === "ex" ? 3 : 2),
    def: 1 + Math.round(entry.lv * (entry.tier === "ex" ? 1.2 : 0.8)),
    facing: 180, cooldown: 0, alive: true,
    homeX: pos.x, homeY: pos.y, wanderTimer: 0,
    description: entry.desc,
    camp: side === "enemy" ? "hostile" : "neutral",
    entity_type: entry.kind === "boss" ? "GOBLIN" : "NPC",
    full_name: entry.name,
    // ★ 2026-12-12：攻击方式必须透传——面板「远程」怪要按 4m 射程停步攻击，
    //   旧实现只写 kind/level，宿主拿不到 isRanged → 远程怪被当近战贴脸。
    isRanged: entry.range === "ranged",
    range: entry.range,
    ...(entry.kind === "boss" ? { is_boss: true, bossScale: 1.4, bounty: { exp: 120 + entry.lv * 8, money: 90 + entry.lv * 6 } } : {}),
    ...(side === "neutral" ? { wanders: false } : {}),
    panelEntryId: entry.id,
    panelTier: entry.tier,
    fresh: false,
    spriteScale: 1.4,
    pfreshSeg: segKey,
    ...(entry.sprite ? { exSprite: entry.sprite, customSprite: { image: entry.sprite, source: "npc_panel" } } : {}),
    ...(entry.weapon ? { weapon: entry.weapon } : {}),
    ...(entry.skills && entry.skills.length ? { skills: entry.skills } : {}),
  } as any;
  (s.entities as any[]).push(ent);
  registerClientEntity(ent);
  bumpLocalMobsEpoch();
  showToast(`已生成并叫到身边：「${entry.name}」（${entry.tier === "ex" ? "扩充" : "普通"}）`);
}
/** 删除 NPC（面板内已改库，这里只做提示） */
function onSysNpcDel(id: string): void {
  showToast("已删除该 npc");
}

// ---------- 个人载具四按钮 ----------
function onSysVehSummon(id: string): void {
  const c = getVehicle(id);
  if (!c) return;
  if (vehicleStateOf(c) === "broken") { showToast("载具瘫痪（油尽或耐久归零），无法召唤"); return; }
  // ★ 2026-12-12 修「载具召唤不出来」：summoned 是持久标记，会与场上实体脱节——
  //   切段/宿主重建 entities 把 veh_ 冲掉后，标记仍为 true → 再点召唤被「已在场上」
  //   挡回，永远救不回来（实测 card.summoned=true 但场上 0 辆车）。
  //   改为**以场上实体为准**：标记 true 但场上没车 → 当作未召唤，重新发 summon
  //   （宿主 summon 幂等：已存在则不重建，不会刷出双车）。
  const onField = ((state.value?.entities || []) as any[]).some(
    (e) => String(e.id) === `veh_${id}` && e.alive !== false,
  );
  if (c.summoned && onField) { showToast("已在场上"); return; }
  if (c.summoned && !onField) {
    console.info(`[convoy] 载具 ${id} 标记 summoned=true 但场上无实体 → 重新召唤`);
  }
  // ★ V2（2026-12-08 用户要求）：召唤像角色一样出现在玩家角色旁——落点由前端权威位姿算好随包传
  //   （宿主镜像坐标可能滞后；宿主 spawn 用 params.x/y 优先）
  //   ★ 2026-12-09 修复「召唤后看不见载具」：落点经 freeEnemySpot 吸附到最近可走格——
  //   直接 +1.6/+1.1 偏移在建筑/树旁会落进墙格，迷雾判定不可见 → 实体画不出来
  const pose = lastLocalPose || undefined;
  const spawnBase = pose ? { x: pose.x, y: pose.y } : { x: 0, y: 0 };
  const spot = freeEnemySpot(spawnBase.x + 1.6, spawnBase.y + 1.1);
  sendTick("convoy_vehicle_summon", {
    vehicleId: id, name: c.name, image: c.image,
    hp: c.hp, hpMax: c.hpMax, mp: c.mp, mpMax: c.mpMax, atk: c.atk, def: c.def, level: c.level,
    x: spot.x, y: spot.y,
  });
  updateVehicle(id, { summoned: true });
  showToast(`已召唤「${c.name}」到身边`);
  // ★ 自检：2.5s 后场上还没有 veh_ 实体 → 明确提示（多为宿主跑旧 entry.js 未含召唤动作）
  window.setTimeout(() => {
    // ★ 2026-12-13 竞态守卫：召唤后 2.5s 内玩家可能已「收回」（summoned 复位为 false）——
    //   此刻前端 state 里 veh_ 还没被宿主回推清掉，自检若照旧 registerClientEntity
    //   会把刚注销的账本条目**重新登记** → 收回又被回补复活（实测）。已收回就不登记。
    const cardNow = getVehicle(id);
    if (!cardNow || !cardNow.summoned) return;
    const ent = ((state.value?.entities || []) as any[]).find((e) => String(e.id) === `veh_${id}` && e.alive !== false);
    if (!ent) {
      // 标记复位，让玩家可以再点一次（否则 summoned=true 会一直挡回）
      updateVehicle(id, { summoned: false });
      console.warn(`[convoy] 召唤 ${id} 后 2.5s 场上仍无 veh_ 实体（宿主未响应或实体被冲掉），已复位 summoned 标记`);
      showToast("⚠ 载具未出现在场上，可再点一次召唤");
      return;
    }
    // ★ 2026-12-13：召唤成功 → 登记/刷新客户端权威账本快照（吸附回召唤点后坐标已变，
    //   不刷新的话回补会用旧坐标）。收回（onSysVehDesummon）会注销这里登记的条目。
    registerClientEntity(ent);
  }, 2500);
}
function onSysVehDesummon(id: string): void {
  const c = getVehicle(id);
  if (!c) return;
  if (rideState.vehicleId === id) { showToast("先下车再收回"); return; }
  sendTick("convoy_vehicle_desummon", { vehicleId: id });
  // ★ 2026-12-13 修「收回车库后车还站在原地」：veh_ 在**客户端权威账本**里登记过，
  //   宿主删掉实体后，下一拍 mergeClientEntities 发现 incoming 没有 veh_id →
  //   把账本快照**回补回来**（收回白收，车永远站在场上）。
  //   召唤成功时要重新登记（下面 summon 自检通过处），这里先注销。
  unregisterClientEntity(`veh_${id}`);
  updateVehicle(id, { summoned: false, driverTemp: null, passengersTemp: [] });
  showToast(`「${c.name}」已收回车库`);
}
async function onSysVehSell(id: string): Promise<void> {
  const c = getVehicle(id);
  if (!c) return;
  const price = vehicleSellPrice(c);
  const ok = await evConfirmOpen({ title: `卖出「${c.name}」？`, detail: `售价 ${price} 金${rideState.vehicleId === id ? "（乘坐中，卖出会下车）" : ""}` });
  if (!ok) return;
  if (!(await gainGold(price, null))) return;
  if (rideState.vehicleId === id) { sendTick("convoy_vehicle_board", { op: "off" }); exitRide(); }
  sendTick("convoy_vehicle_desummon", { vehicleId: id });
  // ★ 2026-12-13：卖出也要注销客户端权威账本（同 onSysVehDesummon——否则车被回补复活）
  unregisterClientEntity(`veh_${id}`);
  // ★ fleet 车卖出必须同步删宿主 fleet 账本 + 本地墓碑——否则 watchFleetImport 下一拍
  //   （10Hz）把账本残留条目当「新赠车」原样再导入车库（2026-12-10「卖了又回来」根因）
  const fid = id.startsWith("fleet_") ? id.slice(6) : "";
  if (fid) { markFleetSold(fid); sendTick("convoy_vehicle_fleet_remove", { fleetId: fid }); }
  removeVehicle(id);
  // ★ 空间副本联动（M3a 已定）：载具卖出 → 其内部空间一并删除（不留无主孤儿副本，且不再占存档总量名额）
  try { await removeVehicleSpaces(id); } catch { /* 删不净也不阻断卖车 */ }
  showToast(`卖出「${c.name}」，+${price} 金`);
}
async function onSysVehGift(id: string): Promise<void> {
  const c = getVehicle(id);
  if (!c) return;
  const targets = sysSquadMembers.value.filter((m) => !m.isUser);
  if (!targets.length) { showToast("队伍里还没有其他角色可赠送"); return; }
  const pick = await evSelectOpen({
    title: `赠送「${c.name}」`,
    detail: "赠送后载具归该角色所有（自己的财产，无需对方答应）",
    options: targets.map((m) => ({ label: m.name, value: m.uid })),
  });
  if (!pick) return;
  updateVehicle(id, { ownerId: pick, summoned: false, driverTemp: null, passengersTemp: [] });
  sendTick("convoy_vehicle_desummon", { vehicleId: id });
  unregisterClientEntity(`veh_${id}`);   // ★ 2026-12-13：赠送=实体收回，注销防回补复活
  showToast(`「${c.name}」已赠送给 ${targets.find((m) => m.uid === pick)?.name || ""}`);
}
async function onSysVehUpgrade(id: string): Promise<void> {
  const c = getVehicle(id);
  if (!c) return;
  if (!(await payGold(VEHICLE_COST.upgrade))) return;
  const r = upgradeQuality(c, sysUserLevel.value);
  showToast(r.ok ? `「${c.name}」升品成功：品级 ${c.quality} · Lv.${c.level}` : `升品失败：${r.reason || ""}`);
}
async function onSysVehReroll(id: string): Promise<void> {
  const c = getVehicle(id);
  if (!c) return;
  if (!(await payGold(VEHICLE_COST.skill))) return;
  const sk = rerollSkill(c);
  showToast(`「${c.name}」领悟技能：${sk.name}`);
}
/** ★ 2026-12-12 重铸形象弹窗 → AI 生成（20 金/次，失败自动退款）。
 *  参考图来自弹窗（≤3 张 data:URL）；不再默认拿用户角色头像当参考（载具重铸参考人脸本来就怪）。 */
async function onSysVehReforge(id: string, prompt: string, refImagesParam?: string[], mattingMode?: string): Promise<void> {
  const c = getVehicle(id);
  if (!c) return;
  if (!(await payGold(VEHICLE_COST.reforge))) return;
  const refImages = (Array.isArray(refImagesParam) ? refImagesParam : [])
    .map(String)
    .filter((u) => /^data:|^https?:/.test(u))
    .slice(0, 3);
  // ★ 2026-12-12 带 cost：生图失败时 watchVehicleAI 按此金额前端退款（此前失败=20 金蒸发无提示）
  //   登记 reforgeBusyId：车库卡对应载具显示「🎨 重铸中」徽标（done/failed 自动清除）
  reforgeBusyId.value = id;
  // prompt 持久化（imagePrompt 写车辆卡）：下次打开重铸弹窗回填同一段文字
  // ★ 2026-12-12 带 reqId：后端把终态写 pluginData `convoy_vehicle_img_status:<reqId>`，
  //   前端轮询取回（fire-and-forget 时 state 的 pending 永远不变）。
  const reqId = `vehimg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  // ★ 2026-12-12 抠图方式（backend=宿主分离模型 / chroma=纯色键）：随请求下发
  sendTick("ai_vehicle_image", {
    reqId, target: id, prompt: prompt || c.desc || c.name, refImages,
    mattingMode: mattingMode === "chroma" ? "chroma" : "backend",
    cost: VEHICLE_COST.reforge,
  });
  // ★ 前端主动开轮询（不依赖 state 回推 reqId——fire-and-forget 时 state 只有 pending 快照）
  watchVehicleImgReq(reqId);
  updateVehicle(id, { imagePrompt: prompt });
  showToast(refImages.length
    ? `已发起重铸生图（带 ${refImages.length} 张参考图），完成后自动换形象…`
    : "已发起重铸生图，完成后自动换形象…");
}

/* ---------- ★ 2026-12-12 重铸形象弹窗（VehicleAppearanceModal）各项处理 ---------- */

/** 「预选形象」点选：直接改车库卡形象（插件内预设路径，不生图、不扣费、不入图库） */
function onVehReforgeBindPreset(id: string, path: string): void {
  if (!id || !path) return;
  const v = updateVehicle(id, { image: path });
  if (!v) { showToast("⚠ 换形象失败（载具不存在）"); return; }
  showToast(`「${v.name}」已换成预选形象`);
}

/** 「我的生成」选用：把图库条目的形象绑到该车（asset: 引用或 data:URL） */
function onVehReforgeBindGallery(id: string, spriteId: string, image: string, meta?: { prompt?: string; createdAt?: number }): void {
  if (!id || !image) return;
  const v = updateVehicle(id, { image });
  if (!v) { showToast("⚠ 换形象失败（载具不存在）"); return; }
  if (meta && meta.prompt) updateVehicle(id, { imagePrompt: meta.prompt });
  showToast(`「${v.name}」已换成生成的形象`);
  void spriteId;
}

/** 上传图片直接作为形象（不生图、不扣费） */
function onVehReforgeUploadBind(id: string, dataUrl: string): void {
  if (!id || !dataUrl) return;
  const v = updateVehicle(id, { image: dataUrl });
  if (!v) { showToast("⚠ 换形象失败（载具不存在）"); return; }
  showToast(`「${v.name}」已使用上传的形象`);
}

/** 「AI 生成」→ 走 ai_vehicle_image（扣 20 金，失败自动退款）。
 *  本地先打 pending「正在重铸形象…」，回包由 watchVehicleAI 消费（done/failed 都清标记）。 */
async function onVehReforgeGenerate(id: string, prompt: string, refs: string[], mattingMode?: string): Promise<void> {
  pendingVeh.value = "veh_sprite_generate";
  window.clearTimeout(vehTimer);
  vehTimer = window.setTimeout(() => { pendingVeh.value = ""; }, 150000);
  await onSysVehReforge(id, prompt, refs, mattingMode);
}

/** 「程序生成」→ 复用角色侧的程序化生成（本地像素画法，免费秒出）。
 *  ★ 产物入图库 source=ai（角色侧来源）——程序生成通道只有角色侧这一条，
 *   载具侧「我的生成」只显示 veh_ai，所以程序生成的图要用「预选/上传」两条路或 AI 生成。 */
function onVehReforgeGenerateProgram(id: string, prompt: string): void {
  const v = getVehicle(id);
  if (!v) return;
  runVehCmd("veh_sprite_generate", "sys_sprite_generate", { prompt, refImages: [], programmatic: true, source: "veh_ai" });
  showToast(`已程序生成形象（在角色侧「我的生成」里可选用）`);
}

/** 删除图库条目（只删载具来源） */
function onVehReforgeDelete(spriteId: string): void {
  if (!spriteId) return;
  runVehCmd("veh_sprite_gallery_del", "sys_sprite_gallery_del", { id: spriteId, sources: ["veh_ai"] });
}

/** 清空载具侧图库（只清 veh_ai，不动角色/NPC 形象） */
function onVehReforgeClear(): void {
  runVehCmd("veh_sprite_gallery_clear", "sys_sprite_gallery_clear", { sources: ["veh_ai"] });
}

/** 左右翻转图库形象（后端替换条目并同步引用它的绑定） */
function onVehReforgeFlip(spriteId: string, image: string): void {
  if (!spriteId || !image) return;
  runVehCmd("veh_sprite_flip", "sys_sprite_flip", { id: spriteId, image });
}
async function onSysVehStoreItem(id: string, key: string): Promise<void> {
  const c = getVehicle(id);
  if (!c || !key) return;
  const it = sysUserItemsSimple.value.find((x) => x.key === key);
  if (!it) return;
  const resp = await sendSysCmdAwait("sys_vehicle_cargo", { op: "store", name: key, count: 1 });
  if (!resp || /失败|没有/.test(resp)) { showToast(resp || "存入失败"); return; }
  const r = cargoStore(c, { key, name: it.name, icon: it.icon, count: 1 });
  showToast(r.ok ? `${it.name} 已存入「${c.name}」` : `存入失败：${r.reason || ""}`);
}
async function onSysVehTakeItem(id: string, key: string): Promise<void> {
  const c = getVehicle(id);
  if (!c) return;
  const r = cargoTake(c, key, 1);
  if (!r.ok || !r.item) return;
  const resp = await sendSysCmdAwait("sys_vehicle_cargo", { op: "take", name: r.item.name, count: 1 });
  if (!resp || /失败/.test(resp)) { cargoStore(c, r.item); showToast(resp || "取出失败（已放回载具）"); return; }
  showToast(`${r.item.name} 已取回背包`);
}
function onSysVehSetDriver(id: string, uid: string | null): void {
  updateVehicle(id, { driverPerm: uid || null });
}
function onSysVehSetPassengers(id: string, uids: string[]): void {
  updateVehicle(id, { passengersPerm: uids || [] });
}

// ---------- 商店 ----------
async function onSysVehCraft(presetId: string): Promise<void> {
  const p = VEHICLE_PRESETS.find((x) => x.id === presetId);
  if (!p) return;
  if (!(await payGold(VEHICLE_COST.craft))) return;
  addVehicle(makeCard({ ...p }));
  showToast(`打造完成：「${p.name}」已入个人车库`);
}
async function onSysVehBuyBlueprint(name: string, desc: string): Promise<void> {
  if (!name) return;
  if (!(await payGold(VEHICLE_COST.blueprint))) return;
  const reqId = `bp_${Date.now()}`;
  // ★ 2026-12-12 带 cost：AI 生成失败时宿主按此金额自动退款（此前失败=钱白扣且无提示）
  sendTick("ai_vehicle_blueprint", { reqId, name, desc, cost: VEHICLE_COST.blueprint });
  // ★ 2026-12-12 用户定调：**购买即出记录，不管形象图是否已生成**——
  //   前端零延迟本地占位（status=generating → 图纸库立即显示「⏳ 生成中」），
  //   宿主 bpr pending/done/failed 回包按同 id upsert 覆盖推进状态。
  upsertBlueprint({ id: reqId, name, desc, params: {}, image: "", createdAt: Date.now(), status: "generating" });
  showToast("图纸已入图纸库（⏳ 生成中），AI 出参数与形象图后自动就绪");
}
/** ★ 2026-12-12 修改图纸（图纸详情弹层 ✏️）：本地立即回显 + 宿主 doc 同步（sys_vehicle_blueprint_edit） */
function onSysVehEditBlueprint(id: string, name: string, desc: string): Promise<void> {
  const bp = getBlueprint(id);
  if (!bp) return Promise.resolve();
  upsertBlueprint({ ...bp, name: name || bp.name, desc: desc || bp.desc });
  sendTick("sys_vehicle_blueprint_edit", { blueprintId: id, name: name || bp.name, desc: desc || bp.desc });
  showToast("图纸已修改");
  return Promise.resolve();
}
async function onSysVehCraftBlueprint(bpId: string): Promise<void> {
  const bp = getBlueprint(bpId);
  if (!bp) return;
  if (bpStatusOf(bp) !== "done") { showToast("图纸还在生成中，完成后才能打造"); return; }
  if (!(await payGold(VEHICLE_COST.craft))) return;
  const params = (bp.params || {}) as Record<string, any>;
  addVehicle(makeCard({
    id: craftVehicleId(bp.id), name: bp.name, desc: bp.desc, kind: String(params.kind || bp.name),
    fuel: params.fuel, durability: params.durability, cargoCap: params.cargoCap,
    image: bp.image, blueprintId: bp.id,
  }));
  // ★ 2026-12-10 用户定调：**图纸不是消耗品**，打造后图纸保留、可重复打造
  //   （AI 生成图纸本身已经花了真金白银的生图成本，不该再按消耗品扣）。
  showToast(`打造完成：「${bp.name}」已入个人车库（图纸保留，可再次打造）`);
}

// ---------- 队伍 / 领队 / 答应流 ----------
function onSysVehSetLeader(uid: string | null): void {
  setSquadLeader(uid || null);
  showToast(uid ? `领队设为 ${sysSquadMembers.value.find((m) => m.uid === uid)?.name || uid}` : "已取消领队");
}
/** 角色答应流（agent 角色扮演判定，不设概率） */
const consentWaiters = new Map<string, (r: { agree: boolean; reply: string }) => void>();
let hostRideSeen = false;   // 宿主乘坐态回包seen标记（宿主清态=打坏/收回 → 本地同步下车）
let rideNoDriverToasted = false;
let driverMoveToPending: { x: number; y: number } | null = null;
const nearVehicle = ref<{ id: string; name: string } | null>(null);
/** ★ 取消抑制（2026-12-10 用户报「取消点了闪一下又打开」）：取消只置 nearVehicle=null
 *  的话，下一拍 updateNearVehicle 扫描发现载具还在 2m 内又弹回来。记录被取消的载具
 *  实体 id，走远（>4m）或载具消失才解除——interactionDismissed 同款范式。 */
const vehPickDismissed = ref<string | null>(null);
onHostState(({ state: st }) => {
  // ★ 乘坐态镜像（宿主权威：convoy_vehicle_board / 打坏清态）
  const vr = (st as any)?.vehicleRide;
  if (vr && vr.vehicleId) {
    hostRideSeen = true;
    const mode: "drive" | "ride" = vr.mode === "ride" ? "ride" : "drive";
    if (rideState.vehicleId !== String(vr.vehicleId) || rideState.mode !== mode) {
      enterRide(String(vr.vehicleId), mode, "user");
    }
  } else if (hostRideSeen) {
    hostRideSeen = false;
    if (rideState.vehicleId) exitRide();
  }
  const c = (st as any)?.convoyVehicleConsent;
  if (!c || typeof c !== "object" || c.status !== "done" || !c.reqId) return;
  const w = consentWaiters.get(String(c.reqId));
  if (!w) return;
  consentWaiters.delete(String(c.reqId));
  void (async () => {
    let payload: any = null;
    try { payload = await toonflowJsApi?.pluginData?.get?.(String(c.ref || "")); } catch { /* 无回执按拒绝 */ }
    w({ agree: !!payload?.agree, reply: String(payload?.reply || "") });
  })();
  // 载具被打坏：宿主清场回包 → 回库 + 强制下车
  const down = (st as any)?.convoyVehicleDown;
  if (down && typeof down === "object" && down.vehicleId) {
    // ★ 2026-12-13：打坏=宿主已删实体 → 注销账本防 mergeClientEntities 回补复活
    unregisterClientEntity(`veh_${String(down.vehicleId)}`);
    const card = getVehicle(String(down.vehicleId));
    if (card) {
      updateVehicle(card.id, { summoned: false, hp: card.hpMax, driverTemp: null, passengersTemp: [] });
      if (rideState.vehicleId === card.id) exitRide();
      showToast(`⚠ 「${card.name}」被打坏，已拖回车库修整`);
    }
  }
});
function requestConsent(roleUid: string, roleName: string, op: string, vehicleName: string): Promise<{ agree: boolean; reply: string }> {
  return new Promise((resolve) => {
    const reqId = `cq_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
    consentWaiters.set(reqId, resolve);
    const npcs: any[] = Array.isArray((state.value as any)?.npcs) ? (state.value as any).npcs : [];
    const n = npcs.find((x: any) => String(x?.uid || x?.id || "") === roleUid);
    sendTick("ai_vehicle_consent", {
      reqId, roleUid, roleName,
      traits: String(n?.traits || n?.desc || ""),
      op, vehicleName,
    });
    window.setTimeout(() => {
      if (consentWaiters.has(reqId)) {
        consentWaiters.delete(reqId);
        resolve({ agree: false, reply: "（对方没有回应…也许没听清）" });
      }
    }, 35000);
  });
}
const CONSENT_OP_TEXT: Record<string, string> = { summon: "召唤你的载具", sell: "卖掉你的载具", upgrade: "升级你的载具", request: "把你的载具要过来", kick: "踢出队伍" };
async function onSysVehKick(uid: string): Promise<void> {
  const member = sysSquadMembers.value.find((m) => m.uid === uid);
  if (!member || member.isUser) return;
  const leader = garage.squad.leader;
  // 有领队且领队不是用户 → 需领队同意；否则直接踢
  if (leader && leader !== "user") {
    const leaderName = sysSquadMembers.value.find((m) => m.uid === leader)?.name || leader;
    showToast(`请求领队 ${leaderName} 同意踢出 ${member.name}…`);
    const r = await requestConsent(leader, leaderName, "kick", member.name);
    if (!r.agree) { await evNoticeOpen(`领队不同意`, r.reply || "领队拒绝了这次踢出。"); return; }
  }
  kickUid(uid);
  sendTick("convoy_kick", { uid });
  showToast(`${member.name} 已离开队伍`);
}
async function onSysVehMemberOp(uid: string, op: string, vehicleId: string): Promise<void> {
  const member = sysSquadMembers.value.find((m) => m.uid === uid);
  const card = getVehicle(vehicleId);
  if (!member || !card) return;
  showToast(`请求 ${member.name}：${CONSENT_OP_TEXT[op] || op}…`);
  const r = await requestConsent(uid, member.name, op, card.name);
  if (!r.agree) { await evNoticeOpen(`${member.name} 不答应`, r.reply || "对方拒绝了。"); return; }
  if (r.reply) showToast(`${member.name}：${r.reply}`);
  if (op === "summon") {
    const pose2 = lastLocalPose || undefined;
    const spot2 = freeEnemySpot((pose2?.x ?? 0) + 1.6, (pose2?.y ?? 0) + 1.1);
    sendTick("convoy_vehicle_summon", {
      vehicleId: card.id, name: card.name, image: card.image,
      hp: card.hp, hpMax: card.hpMax, mp: card.mp, mpMax: card.mpMax, atk: card.atk, def: card.def, level: card.level,
      x: spot2.x, y: spot2.y,
    });
    updateVehicle(card.id, { summoned: true });
  } else if (op === "sell") {
    const price = vehicleSellPrice(card);
    await gainGold(price, uid);   // 卖出的钱给角色
    sendTick("convoy_vehicle_desummon", { vehicleId: card.id });
    // ★ 同 onSysVehSell：fleet 车卖出要删宿主账本 + 墓碑，防 watchFleetImport 复活
    const fid2 = card.id.startsWith("fleet_") ? card.id.slice(6) : "";
    if (fid2) { markFleetSold(fid2); sendTick("convoy_vehicle_fleet_remove", { fleetId: fid2 }); }
    removeVehicle(card.id);
    showToast(`「${card.name}」已卖出，${price} 金归 ${member.name}`);
  } else if (op === "upgrade") {
    if (!(await payGold(VEHICLE_COST.upgrade))) return;
    const ur = upgradeQuality(card, sysUserLevel.value);
    showToast(ur.ok ? `「${card.name}」升品成功` : `升品失败：${ur.reason || ""}`);
  } else if (op === "request") {
    updateVehicle(card.id, { ownerId: "user" });
    showToast(`${member.name} 把「${card.name}」给了你`);
  }
}

// ---------- 乘坐/驾驶玩法（M2） ----------
/** 乘坐态玩家移动源：驾驶员 NPC 跟随 > 自动驾驶巡航 > 停驻（设计：由驾驶员控制） */
function applyRidePassengerMove(s: any, me: any): void {
  const card = getVehicle(rideState.vehicleId || "");
  // 点击空地 = 指挥驾驶员领路（随 tick 上报 driverMoveTo，宿主 step 导航该 NPC）
  if (input.value.moveTo) {
    driverMoveToPending = { x: input.value.moveTo.x, y: input.value.moveTo.y };
    clearMoveTo();
  }
  if (!card) return;
  const driverUid = card.driverPerm;
  const driverEnt = driverUid
    ? (s.entities || []).find((e: any) => e.side === "ally" && e.alive !== false
        && (String(e.uid || "") === driverUid || String(e.id) === driverUid))
    : null;
  if (driverEnt) {
    const ddx = driverEnt.x - me.x;
    const ddy = driverEnt.y - me.y;
    const d = Math.hypot(ddx, ddy);
    if (d > 1.4) {
      const step = Math.min(d - 1.0, 3.2 * TICK_DT);
      me.x += (ddx / d) * step;
      me.y += (ddy / d) * step;
      me.facing = snapFacing8((Math.atan2(ddy, ddx) * 180) / Math.PI);
    }
    rideNoDriverToasted = false;
  } else if (card.skills.some((sk) => sk.kind === "autopilot")) {
    me.x += 2.2 * TICK_DT;   // 自动巡航：沿路向东（段端出口闸门照旧切段）
    me.facing = 0;
    rideNoDriverToasted = false;
  } else if (!rideNoDriverToasted) {
    rideNoDriverToasted = true;
    showToast("无驾驶员：载具停驻。切驾驶、或给载具设常态驾驶员/自动驾驶技能");
  }
}
function memberOnField(uid: string): boolean {
  return ((state.value?.entities || []) as any[]).some(
    (e) => e.side === "ally" && e.alive !== false && (String(e.uid || "") === uid || String(e.id) === uid),
  );
}
/** 近距扫描：2m 内有载具实体 → 出「驾驶/乘坐」按钮（照 updateNearPickup 范式） */
function updateNearVehicle(): void {
  const s = state.value;
  if (!s || s.phase !== "playing" || rideState.vehicleId) { nearVehicle.value = null; return; }
  const me = (s.entities || []).find((e: any) => e.side === "player");
  if (!me) { nearVehicle.value = null; return; }
  let best: { d: number; e: any } | null = null;
  for (const e of (s.entities || []) as any[]) {
    if (e.side !== "vehicle" || e.alive === false) continue;
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d <= 2 && (!best || d < best.d)) best = { d, e };
  }
  // ★ 取消抑制：被取消的载具还在 2m 内 → 不弹；走远（>4m）或载具消失 → 解除抑制
  const dismissedId = vehPickDismissed.value;
  if (dismissedId) {
    const dEnt = (s.entities || []).find((e: any) => String(e.id) === dismissedId && e.alive !== false);
    if (!dEnt || Math.hypot(dEnt.x - me.x, dEnt.y - me.y) > 4) vehPickDismissed.value = null;
  }
  if (best && String(best.e.id) === vehPickDismissed.value) best = null;
  nearVehicle.value = best ? { id: String(best.e.id).replace(/^veh_/, ""), name: String(best.e.name || "载具") } : null;
}
function onNearVehicleBoard(mode: "drive" | "ride"): void {
  const nv = nearVehicle.value;
  if (!nv) return;
  const card = getVehicle(nv.id);
  if (!card) return;
  if (vehicleStateOf(card) === "broken") { showToast("载具瘫痪（油尽或耐久归零），不能上车"); return; }
  let driverNpc: string | null = null;
  if (mode === "ride") {
    const hasAuto = card.skills.some((sk) => sk.kind === "autopilot");
    driverNpc = card.driverPerm && memberOnField(card.driverPerm) ? card.driverPerm : null;
    if (!driverNpc && !hasAuto) showToast("提示：无在场常态驾驶员且无自动驾驶技能，乘坐后载具停驻");
  }
  // ★ 2026-12-12 驾驶补血：上报临时乘客名单（宿主据此在治疗时给「载具+驾驶员+乘客」群体回血）
  sendTick("convoy_vehicle_board", { op: "on", mode, vehicleId: nv.id, driverNpc, passengers: card.passengersTemp });
  enterRide(nv.id, mode, "user");
  rideNoDriverToasted = false;
  vehPickDismissed.value = null;   // 上了车 → 清抑制（下车后再靠近正常弹）
  nearVehicle.value = null;
  showToast(mode === "drive" ? `驾驶「${card.name}」` : `乘坐「${card.name}」`);
}
function onNearVehicleExit(): void {
  if (!rideState.vehicleId) return;
  sendTick("convoy_vehicle_board", { op: "off" });
  exitRide();
  showToast("已下车");
}

/* ---------- ★ 下车条可拖动（2026-12-12 用户要求：以防挡住其它控件）---------- */
/**
 * 驾驶/乘坐中常驻的「⬇ 下车」条改成可拖动：
 *  - 在条上任意位置（含按钮本身）按下即可拖；移动超过阈值才算拖动，否则仍按点击处理（下车）。
 *  - **不能**用 setPointerCapture：它会把 pointerup 重定向到捕获元素，浏览器就不在按钮上合成
 *    click → 「下车」点了没反应（系统面板头部踩过同款坑）。这里只挂 window 级 move/up。
 *  - 位置落 localStorage，下次上车还在原位；加载时按当前视口夹回可视范围。
 */
const VEH_RIDE_POS_KEY = "convoy_veh_ride_pos";
const vehRidePos = ref<{ x: number; y: number } | null>(null);
let vehRideDrag: { x: number; y: number; px: number; py: number; el: HTMLElement } | null = null;
let vehRideDragMoved = false;

function clampVehRidePos(x: number, y: number, el: HTMLElement | null): { x: number; y: number } {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const w = el?.offsetWidth || 150;
  const h = el?.offsetHeight || 40;
  return {
    x: Math.max(0, Math.min(Math.max(0, W - w), x)),
    y: Math.max(0, Math.min(Math.max(0, H - h), y)),
  };
}
try {
  const raw = localStorage.getItem(VEH_RIDE_POS_KEY);
  if (raw) {
    const p = JSON.parse(raw);
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) vehRidePos.value = clampVehRidePos(Number(p.x), Number(p.y), null);
  }
} catch { /* 读不到就用默认位置 */ }

function onVehRideDragStart(e: PointerEvent): void {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  // 首次拖动：从当前 CSS 定位（right/bottom）换算成 left/top，之后一直用 left/top
  if (!vehRidePos.value) {
    const r = el.getBoundingClientRect();
    vehRidePos.value = { x: Math.round(r.left), y: Math.round(r.top) };
  }
  vehRideDrag = { x: e.clientX, y: e.clientY, px: vehRidePos.value.x, py: vehRidePos.value.y, el };
  vehRideDragMoved = false;
  window.addEventListener("pointermove", onVehRideDragMove);
  window.addEventListener("pointerup", onVehRideDragEnd);
  window.addEventListener("pointercancel", onVehRideDragEnd);
}
function onVehRideDragMove(e: PointerEvent): void {
  if (!vehRideDrag) return;
  const dx = e.clientX - vehRideDrag.x;
  const dy = e.clientY - vehRideDrag.y;
  if (!vehRideDragMoved && Math.hypot(dx, dy) > SYS_DRAG_THRESHOLD) vehRideDragMoved = true;
  if (!vehRideDragMoved) return;
  vehRidePos.value = clampVehRidePos(vehRideDrag.px + dx, vehRideDrag.py + dy, vehRideDrag.el);
  // ★ 拖动中就落盘（不只靠 pointerup）：松手落在窗口外/被系统吞掉时位置也不会丢
  try { localStorage.setItem(VEH_RIDE_POS_KEY, JSON.stringify(vehRidePos.value)); } catch { /* 存不了不影响本次 */ }
}
function onVehRideDragEnd(): void {
  if (vehRideDrag && vehRideDragMoved && vehRidePos.value) {
    try { localStorage.setItem(VEH_RIDE_POS_KEY, JSON.stringify(vehRidePos.value)); } catch { /* 存不了不影响本次 */ }
  }
  vehRideDrag = null;
  window.removeEventListener("pointermove", onVehRideDragMove);
  window.removeEventListener("pointerup", onVehRideDragEnd);
  window.removeEventListener("pointercancel", onVehRideDragEnd);
  // 留一个 tick 让紧随其后的 click 读到「刚拖过」标记，再复位
  window.setTimeout(() => { vehRideDragMoved = false; }, 0);
}
/** 下车按钮点击：刚拖动过就吞掉这次 click（否则松手处正好在按钮上会误下车） */
function onVehRideExitClick(e: MouseEvent): void {
  if (vehRideDragMoved) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  onNearVehicleExit();
}
/** 双击标题复位到默认位置（右下角） */
function onVehRideReset(): void {
  vehRidePos.value = null;
  try { localStorage.removeItem(VEH_RIDE_POS_KEY); } catch { /* ignore */ }
}
/** ★ 取消三选（2026-12-10 用户报「取消点了闪一下又打开」）：记录被取消的载具，
 *  updateNearVehicle 抑制重弹，直到走远（>4m）或载具消失（interactionDismissed 范式）。 */
function onVehPickCancel(): void {
  if (nearVehicle.value) vehPickDismissed.value = "veh_" + nearVehicle.value.id;
  nearVehicle.value = null;
}
/** ★ V2（2026-12-08 用户要求）：走近中立角色 2.5m 出「🚩 招募」按钮，点击即招募入队（不再藏进聊天面板）
 *  ★ 2026-12-10 用户反馈「招募按钮呢？」：原阈值 2.5m 太严——画面有 2.5D 纵向压缩，
 *    NPC 看着就在旁边、实际却在 6m 外，按钮永远不出现。改两档：
 *    · d ≤ RECRUIT_RANGE（3.5m）→ 按钮可点；
 *    · 3.5m < d ≤ RECRUIT_SHOW_RANGE（9m）→ 仍显示按钮，但灰化并告知「还差 X m」；
 *      这样玩家永远看得见「这个人可以招」以及怎么走过去。 */
const RECRUIT_RANGE = 3.5;
const RECRUIT_SHOW_RANGE = 9;
const nearRecruit = ref<{ id: string; name: string; d: number } | null>(null);
function updateNearRecruit(): void {
  const s = state.value;
  if (!s || s.phase !== "playing" || !isSegmentLevel(currentLevelName.value)) { nearRecruit.value = null; return; }
  const me = (s.entities || []).find((e: any) => e.side === "player");
  if (!me) { nearRecruit.value = null; return; }
  let best: { d: number; e: any } | null = null;
  const partyIds: string[] = Array.isArray((s as any).partyIds) ? (s as any).partyIds.map(String) : [];
  for (const e of (s.entities || []) as any[]) {
    // ★ 2026-12-10 用户反馈「召唤出来的故事角色无法招募」：故事角色经 spawnRoleEntity
    //   生成时阵营是 **ally**（roleType=npc/system/general → ally，entry.ts:6893），
    //   观战席角色是 spectator——只扫 neutral 会把他们全部漏掉。改三阵营都扫：
    //   neutral（路边 NPC）/ ally（召唤到身边但未入队的故事角色）/ spectator（观战席）。
    const side = String(e.side || "");
    if (side !== "neutral" && side !== "ally" && side !== "spectator") continue;
    if (e.alive === false) continue;
    if (side === "ally" && partyIds.includes(String(e.id))) continue;       // 已组队跟随 = 已入队
    if (e.unnamed === true || (e as any).pickupItem) continue;               // 无名占位/拾取物不招
    if (String((e as any).dialog || "") === "BOARD") continue;              // 任务板不招
    if (String((e as any).entity_type || "") === "QUEST_CARGO") continue;   // 护送货物不招
    if (garage.squad.recruited.includes(String(e.id))) continue;            // 已招募
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d <= RECRUIT_SHOW_RANGE && (!best || d < best.d)) best = { d, e };
  }
  nearRecruit.value = best
    ? { id: String(best.e.id), name: String(best.e.name || "路人"), d: Math.round(best.d * 10) / 10 }
    : null;
}
function onNearRecruit(): void {
  const nv = nearRecruit.value;
  if (!nv) return;
  if (nv.d > RECRUIT_RANGE) {
    showToast(`🚩 ${nv.name} 还在 ${(nv.d - RECRUIT_RANGE).toFixed(1)} 米外，走近些再招募`);
    return;
  }
  recruitUid(nv.id);
  sendTick("convoy_recruit", { uid: nv.id, name: nv.name });
  nearRecruit.value = null;
  showToast(`🚩 ${nv.name} 已加入队伍（队伍载具页签可管理）`);
}

// ---------- 剧情·路段·发言（2026-12-07）：进段三掷骰 ----------
/** boss 刷出（30%）：池=pack boss_archetypes（npc_ex）+选人界面地方故事角色；场上已有活 boss 不刷 */
async function trySpawnSegmentBoss(segKey: string): Promise<void> {
  const s = state.value;
  if (!s) return;
  if ((s.entities || []).some((e: any) => e.side === "enemy" && e.alive !== false && ((e as any).is_boss === true || Number((e as any).bossScale || 1) > 1))) return;
  const pack = await loadConvoyPack();
  const bosses: any[] = Array.isArray((pack?.entities as any)?.boss_archetypes) ? (pack!.entities as any).boss_archetypes : [];
  const roles: any[] = Array.isArray((s as any).roles) ? (s as any).roles : [];
  const pool = [
    ...bosses.map((b) => ({ src: "arch" as const, b })),
    ...roles.slice(0, 6).map((r) => ({ src: "role" as const, b: r })),
  ];
  if (!pool.length) return;
  const me = (s.entities || []).find((e: any) => e.side === "player");
  if (!me) return;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  const b = pick.b || {};
  const ref = parseSegmentLevel(currentLevelName.value);
  const scale = 1 + Math.max(0, Number(ref?.seg || 0)) * 0.05;   // 段越深 boss 越厚
  const hp = Math.round(Number(b.hp || b.maxHp || 400) * scale);
  const sprite = pick.src === "arch" && b.sprite ? String(b.sprite) : "";
  const roleImg = pick.src === "role" ? String(b.customSprite?.image || b.avatarPath || "") : "";
  const img = sprite || roleImg;
  const id = `mapmob_boss_${Date.now().toString(36)}`;
  (s.entities as any[]).push({
    id, side: "enemy", name: String(b.name || b.id || "boss"),
    x: me.x + 6, y: me.y + 2,
    hp, maxHp: hp, mp: 0, maxMp: 0,
    atk: Math.round(Number(b.atk || 25) * scale),
    def: Math.round(Number(b.def || 12) * scale),
    level: Number(b.lv || b.level || 8),
    alive: true, facing: 180, cooldown: 0,
    is_boss: true, bossScale: 1.4,
    ...(img ? { exSprite: img, customSprite: { image: img, source: pick.src === "arch" ? "npc_ex" : "role" } } : {}),
    bounty: b.bounty || { exp: 200, money: 150 },
    dropTable: Array.isArray(b.dropTable) ? b.dropTable.map((n: any) => ({ name: String(n), w: 1 })) : undefined,
  } as any);
  bumpLocalMobsEpoch();   // 上报宿主接入战斗（localEnemies 世代对账）
  showToast(`⚠ boss 现身：${String(b.name || b.id || "")}`);
}
/** 进段钩子：弹幕 50% / 剧情 30% / boss 30% 三掷骰互相独立 */
function onSegmentEntered(levelName: string): void {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return;
  const segKey = windowKeyOf(ref);
  const meta = getSegMeta(state.value, ref.seg, ref.variant);
  const roadInfo = getRoadsectionInfo(segKey);
  const dep = { getState: () => state.value, userCard: (sysCard.value || {}) as Record<string, any>, segKey, meta, roadInfo };
  // ★ 任务栏（2026-12-08）：任务板 30% 刷出（有待交任务保底必刷）+ 进行中任务目标当场生成
  questGenTried = false;
  if (rollSegmentBoard(state.value, segKey)) showToast("📜 路边立着一块任务板");
  const ensured = ensureQuestTargetsInSegment(state.value, segKey);
  if (ensured.spawnedMob) bumpLocalMobsEpoch();
  if (Math.random() < 0.3) void trySpawnSegmentBoss(segKey);
  if (Math.random() < BARRAGE_ROLL_P) void runBarrageChain(dep);
  if (Math.random() < PLOT_ROLL_P) void runPlotChain(dep);
  // ★ 新鲜 npc,野怪与boss（2026-12-10）：30% 独立掷骰（与扩充 boss 相互独立，都触发即双 boss）。
  //   概率器在 freshStore.runFreshChain 内（npc/mob 各 ≤3、boss 0/1）。
  if (Math.random() < FRESH_ROLL_P) void runFreshChain({ ...dep, bump: bumpLocalMobsEpoch });
  // ★ NPC 面板（2026-12-12）：面板生成的**入侵种**在该段直接落地（形象由面板侧 AI 生成，
  //   面板已存 sprite → 这里直接用，不再走 freshStore 的 AI 生图链）。
  spawnPanelFreshInSegment(state.value, segKey, ref);
}

/**
 * ★ 面板入侵种落地（npc面板.md：「生成后的实体形象数据属于这个路段。刷新页面加载会这个路段依然存在」）：
 *   把 npcStore 里归属本段的入侵种条目按其定义 spawn 成场上实体（形象直接用已生成的 sprite）。
 */
function spawnPanelFreshInSegment(s: any, segKey: string, ref: { seg: number; variant: number }): void {
  if (!s || !Array.isArray(s.entities)) return;
  const list = freshOfSeg(segKey);
  if (!list.length) return;
  const me = (s.entities as any[]).find((e: any) => e.side === "player");
  // ★ 召唤落点优先本地权威位姿：宿主 state 里的玩家坐标可能滞后一拍
  const base = lastLocalPose || me;
  if (!base) return;
  const ts = Date.now().toString(36);
  let i = 0;
  const spawnedNames: string[] = [];
  for (const e of list) {
    // ★ 2026-12-12 防重：同段已有同名 pfresh 实体（保存即落地 + 进段钩子都会调本函数）
    //   → 不刷双份。实体 id 是 mapnpc_pfresh_<ts>_<i>（时间戳会变），按名字+前缀判。
    const existing = (s.entities as any[]).find(
      (x) => !x?.panelEntryId && String(x?.id || "").startsWith("mapnpc_pfresh_")
        && x.name === e.name && x.alive !== false,
    );
    if (existing) {
      // ★ 形象补贴（用户要求「选择实体形象后再次生成到地图上」）：实体落地时形象还没生成
      //   （fail→tile 兜底），后来 AI 成功 /【实体形象】改选了预制形象 → 把形象补到老实体，
      //   不用删了重召。★ 补贴判据=形象**不一致**（幂等）：条目形象变了就同步到实体
      //   （旧判据 freshSpriteState!=='ok' 会让「已有形象后再换形象」永远同步不上）。
      if (e.sprite && existing.exSprite !== e.sprite) {
        existing.exSprite = e.sprite;
        existing.customSprite = { image: e.sprite, source: "npc_panel" };
        existing.freshSpriteState = "ok";
      }
      continue;
    }
    i += 1;
    spawnedNames.push(e.name);
    const id = `mapnpc_pfresh_${ts}_${i}`;
    const side = e.kind === "mob" || e.kind === "boss" ? "enemy" : "neutral";
    const ang = (i / Math.max(1, list.length)) * Math.PI * 2 + Math.random() * 0.8;
    const dist = 5 + Math.random() * 4;
    const rawPos = { x: base.x + Math.cos(ang) * dist, y: base.y + Math.sin(ang) * dist * 0.6 };
    const pos = freeEnemySpot(rawPos.x, rawPos.y);
    const hp = 40 + e.lv * 14;
    (s.entities as any[]).push({
      id, side, name: e.name,
      x: pos.x, y: pos.y, vx: 0, vy: 0,
      hp, maxHp: hp, mp: 0, maxMp: 0,
      level: e.lv, atk: 5 + e.lv * 3, def: 1 + Math.round(e.lv * 1.2),
      facing: 180, cooldown: 0, alive: true,
      homeX: pos.x, homeY: pos.y, wanderTimer: 0,
      description: e.desc,
      camp: side === "enemy" ? "hostile" : "neutral",
      entity_type: e.kind === "boss" ? "GOBLIN" : "NPC",
      full_name: e.name,
      // ★ 2026-12-12：远程攻击方式随实体走（面板「远程」怪按 4m 射程停步）
      isRanged: e.range === "ranged",
      range: e.range,
      ...(e.kind === "boss" ? { is_boss: true, bossScale: 1.4, bounty: { exp: 120 + e.lv * 8, money: 90 + e.lv * 6 } } : {}),
      ...(side === "neutral" ? { wanders: false } : {}),
      // ★ 入侵种标记 + 形象（面板生成，状态已是 ok/fail）
      fresh: true,
      spriteScale: 1.6,   // ★ 本体放大（暗色 AI 形象太小难辨认，用户报「隐形怪」）
      freshSpriteState: e.spriteState || (e.sprite ? "ok" : "fail"),
      // ★ 段归属随实体走（mergeClientEntities 按它做段隔离，防跨段串场回补）
      pfreshSeg: segKey,
      ...(e.sprite ? { exSprite: e.sprite, customSprite: { image: e.sprite, source: "npc_panel" } } : {}),
      ...(e.weapon ? { weapon: e.weapon } : {}),
      ...(e.skills && e.skills.length ? { skills: e.skills } : {}),
    } as any);
    // ★ 2026-12-12 修「没有生成到地图」：push 后立刻登记进客户端权威实体账本——
    //   宿主收编（localEnemiesPayload 放行）前的回推窗口里由账本回补，不被整份替换冲掉
    //   （任务板当年「金币扣了、板不上场」同款，questBoardSpawn.registerClientEntity）。
    const spawnedEnt = (s.entities as any[])[(s.entities as any[]).length - 1];
    if (spawnedEnt && String(spawnedEnt.id).startsWith("mapnpc_pfresh_")) registerClientEntity(spawnedEnt);
  }
  bumpLocalMobsEpoch();   // 上报宿主接入战斗
  if (spawnedNames.length) showToast(`👹 入侵种现身：${spawnedNames.join("、")}`);
}
/** ★ V3（2026-12-10）图纸池：请求 AI 生成一批图纸（宿主 ai_vehicle_blueprint_pool） */
function onSysVehGenPool(): void {
  requestBpPool(5);   // 内部已开轮询（pluginData 权威）
  showToast("AI 正在生成图纸，稍候…（生成完成后才能打造）");
}
/** ★ V3（2026-12-10）单条图纸重生成（失败的图纸点【重新生成】） */
function onSysVehRegenBlueprint(bpId: string): void {
  regenBp(bpId);      // 内部已开轮询
  showToast("图纸重新生成中…");
}
/** ★ V3（2026-12-10 用户需求 3）：卖出图纸（+10 金，图纸销毁）
 *  ★ 2026-12-10 用户定调：**生成中的也可以卖**（生成卡住/不想要了能止损回收）——
 *    去掉「生成中不能卖」限制；生成中卖出的语义 = 取消这次生成并回收半价。
 *  ★ 2026-12-12 用户报「图纸库应该有卖出按钮才对」：此前只查 AI 生成池（bpPool），
 *    **已购买图纸（garage.blueprints）没有卖出处理**（且按钮被 source!=='bought' 藏掉）
 *    → 补齐：先查池、再查已购库，都能卖（各自从对应集合移除）。 */
async function onSysVehSellBlueprint(bpId: string): Promise<void> {
  const inPool = bpPool.items.find((b) => String(b.id) === String(bpId));
  const inBought = inPool ? null : getBlueprint(bpId);
  const bp = inPool || inBought;
  if (!bp) { showToast("图纸不存在"); return; }
  const ok = await evConfirmOpen({ title: `卖出图纸「${bp.name}」？`, detail: `售价 ${VEHICLE_BP_SELL_PRICE} 金（卖出后图纸销毁）` });
  if (!ok) return;
  if (!(await gainGold(VEHICLE_BP_SELL_PRICE, null))) { showToast("入账失败"); return; }
  if (inPool) removeBpFromPool(bpId); else removeBlueprint(bpId);
  showToast(`卖出图纸「${bp.name}」，+${VEHICLE_BP_SELL_PRICE} 金`);
}
/** ★ 2026-12-12 形象补生成：图纸 AI 图缺失（购买时生图失败兜底了预设图）
 *  → 点【🖼 生成形象】复用 ai_vehicle_image（target=图纸 id，免费）；
 *    watchVehicleAI done 时按 target 回填图纸 + 该图纸所有已打造的车。
 *    busy 标记在 store（imgBusyId），done/failed 统一清除（此前漏清卡在「生成中…」）。 */
function onSysVehGenBpImage(bpId: string): void {
  if (imgBusyId.value) { showToast("已有形象在生成中，稍候…"); return; }
  const inPool = bpPool.items.find((b) => String(b.id) === String(bpId));
  const bp = inPool || getBlueprint(bpId);
  if (!bp) { showToast("图纸不存在"); return; }
  const p = (bp.params || {}) as Record<string, any>;
  const prompt = `末世废土载具：${bp.name}（${p.kind || ""}）。${bp.desc || p.desc || ""}`;
  imgBusyId.value = String(bp.id);
  sendTick("ai_vehicle_image", { target: String(bp.id), prompt, refImages: [] });
  showToast(`「${bp.name}」形象生成中…（完成后自动换图）`);
}
/** ★ V3（2026-12-10）图纸打造（弹框）：AI 生成池 + 已购图纸统一入口。
 *   付 20 金打造 → **图纸不是消耗品**（用户定调：AI 生图已花真钱成本，
 *   图纸永久保留、可重复打造同一辆车）。 */
async function onSysVehCraftPool(bpId: string): Promise<void> {
  // 先找 AI 生成池，再找已购图纸库
  const inPool = bpPool.items.find((b) => String(b.id) === String(bpId));
  const inBought = inPool ? null : getBlueprint(bpId);
  const bp = inPool || inBought;
  if (!bp) { showToast("图纸不存在"); return; }
  // ★ 生成中的图纸不可用（用户需求 2）
  if (bpStatusOf(bp) !== "done") { showToast("图纸还在生成中，完成后才能打造"); return; }
  if (!(await payGold(VEHICLE_COST.craft))) return;
  const params = (bp.params || {}) as Record<string, any>;
  addVehicle(makeCard({
    id: craftVehicleId(bp.id), name: bp.name, desc: bp.desc, kind: String(params.kind || bp.name),
    fuel: params.fuel, durability: params.durability, cargoCap: params.cargoCap,
    image: bp.image, blueprintId: bp.id,
  }));
  // ★ 2026-12-10 用户定调：图纸不是消耗品——打造后图纸**保留**，可重复打造
  //   （AI 生成图纸已付了生图的真实成本，不再按消耗品扣）。
  showToast(`🔨 打造完成：「${bp.name}」已入个人车库（图纸保留，可再次打造）`);
}

/** 剧情页签继续聊天（PlotPanel 经 SystemPanel/App 事件调入） */
function onSysPlotSend(text: string): void {
  const ref = parseSegmentLevel(currentLevelName.value);
  const segKey = ref ? windowKeyOf(ref) : "0";
  const meta = ref ? getSegMeta(state.value, ref.seg, ref.variant) : null;
  void continuePlotChat({
    getState: () => state.value,
    userCard: (sysCard.value || {}) as Record<string, any>,
    segKey, meta,
    roadInfo: getRoadsectionInfo(segKey),
    playerText: text,
  });
}
const sysPlotLog = computed(() => { void plotRev.value; return plotLog.entries; });
/** ★ 弹幕记录（剧情页签回看——顶部气泡 9s 即逝，此前错过就没了） */
const sysBarrageLog = computed(() => { void barrageRev.value; return barrageLog.entries; });
const sysPlotOpen = computed(() => plotBox.open);
const sysPlotMessages = computed(() => plotBox.messages);
const sysPlotLine = computed(() => plotLineNow.value);
/** ★ @ 点名候选（2026-12-10 用户要求「抄短信群聊」+「要有宿主的故事角色」）：
 *  名册与发言链同源（buildFullCast = npcCards 全量宿主故事角色 + 场上野怪/boss/中立 NPC），
 *  排除玩家本人（npcCards 的 side=player 卡与固定 "player"）。 */
const sysPlotMembers = computed(() => {
  void plotRev.value;
  if (!state.value) return [] as Array<{ id: string; name: string }>;
  const st: any = state.value;
  const playerIds = new Set<string>(["player"]);
  for (const c of (Array.isArray(st?.npcCards) ? st.npcCards : []) as any[]) {
    if (c && c.side === "player") playerIds.add(String(c.id));
  }
  return buildFullCast(st, (sysCard.value || {}) as Record<string, any>)
    .filter((m) => !playerIds.has(String(m.id)))
    .map((m) => ({ id: String(m.id), name: String(m.name || m.id) }));
});
const sysPlotCurrentSeg = computed(() => {
  const ref = parseSegmentLevel(currentLevelName.value);
  return ref ? windowKeyOf(ref) : "";
});
/** ★ NPC 面板（2026-12-12）：当前路段 key —— 入侵种的归属路段 */
const sysConvoySegKey = computed(() => sysPlotCurrentSeg.value);

function guessKindLocal(name: string): string {
  const n = String(name || "");
  if (/技能|秘籍|心得|卷轴|心法|功法/.test(n)) return "skill_book";
  if (/剑|刀|枪|弓|甲|盾|护符|戒指|铠|斧|杖|靴|袍/.test(n)) return "equipment";
  if (/丹|散|药|水|包|粮|汤|肉|鱼|果|酒|茶|露/.test(n)) return "consumable";
  return "material";
}

function defaultHealLocal(name: string, kind: string): number {
  if (kind !== "consumable") return 0;
  const n = String(name || "");
  if (/急救|大补|灵药|仙丹|回天/.test(n)) return 60;
  if (/回气|伤药|灵泉|清心|愈合/.test(n)) return 30;
  if (/干粮|粮|肉|果|汤|鱼/.test(n)) return 14;
  return 20;
}

/** ★ game.md：按名/品类推断物品默认 type/range（与 entry inferItemType 同口径） */
function inferItemTypeLocal(name: string, kind: string): { type: string; range: string } {
  const n = String(name || "");
  if (kind === "skill_book") return { type: "buff", range: "melee" };
  if (kind === "equipment" || /刀|剑|枪|弓|弩|斧|杖|匕|爪|锤/.test(n)) return { type: "atk", range: /弓|弩|杖/.test(n) ? "ranged" : "melee" };
  if (/力量|攻击|加攻/.test(n)) return { type: "attribute", range: "melee" };
  return { type: "heal", range: "melee" };
}
/** ★ game.md：按名推断被动属性类型（与 entry inferItemAttrType 同口径） */
function inferItemAttrLocal(name: string): string {
  const n = String(name || "");
  if (/防御|护甲|加防|体魄|磐/.test(n)) return "Defense";
  if (/蓝|法力|灵力|魔力/.test(n)) return "Blue";
  if (/生命|血量|体质/.test(n)) return "Life";
  if (/力量|攻击|加攻/.test(n)) return "Attack";
  return "";
}

/** 解析参数卡里的字符串物品："银鲤×3" / "短刀（商城购入，8 金）" */
function parseItemStringLocal(raw: string): { name: string; count: number; price: number; desc: string } {
  const s = String(raw).trim();
  const pm = s.match(/[（(][^）)]*?(\d+)\s*金[）)]/);
  const price = pm ? Number(pm[1]) : 0;
  const dm = s.match(/[（(]([^）)]*)[）)]/);
  const desc = dm ? dm[1].trim() : "";
  // ★ 与 entry.js cleanName 同口径：×N（任意位置）、括号注记、货币尾注全部剥离
  const name = s
    .replace(/\[object Object\]/g, " ")
    .replace(/[（(][^）)]*[）)]/g, " ")
    .replace(/[×xX*]\s*\d+\s*(个|件|尾|份|瓶|颗|张|本)?/g, " ")
    .replace(/\s*单[尾个件份瓶颗张本]\s*\d*\s*金.*$/g, " ")
    .replace(/\s*\d+\s*金.*$/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[·、,，;；:：]+$/, "")
    .trim()
    .slice(0, 20);
  const cm = s.match(/[×xX*]\s*(\d+)/);
  const count = cm ? Math.max(1, Number(cm[1])) : 1;
  return { name, count, price, desc };
}

/** 卖出单价（与插件 entry 的 sellPrice 同口径：有原价按 40%，否则按稀有度基价×品类系数） */
function sellPriceLocal(rarity: string, kind: string, rawPrice: number): number {
  if (rawPrice > 0) return Math.max(1, Math.round(rawPrice * 0.4));
  const base = RARITY_DEFAULT_PRICE[rarity] || RARITY_DEFAULT_PRICE.common;
  const k = kind === "equipment" ? 1.5 : kind === "skill_book" ? 2 : 1;
  return Math.max(1, Math.round(base * k));
}

/** 背包：parameterCardJson.items（string/object 混排）+ bagMeta 元数据 + itemMeta 战斗参数 + bagOrder 排列顺序 */
const sysBagItems = computed<SysItem[]>(() => {
  const card = sysCard.value || {};
  const meta = (((state.value as any)?.bagMeta || {}) as Record<string, any>);
  const imeta = (((state.value as any)?.itemMeta || {}) as Record<string, any>);
  const raw = Array.isArray(card.items) ? card.items : [];
  const merged = new Map<string, SysItem>();
  for (const it of raw) {
    let name = "";
    let count = 1;
    let rawPrice = 0;
    let note = "";
    if (typeof it === "string") {
      const p = parseItemStringLocal(it);
      name = p.name;
      count = p.count;
      rawPrice = p.price;
      note = p.desc;
    } else if (it && typeof it === "object") {
      // ★ 物品对象 name 兜底：it.name 可能是 { cn, en, label, ... } 等嵌套对象，
      //   直接 String(it.name) 会得到 "[object Object]" 污染 HUD。按常见字段顺序抽字符串。
      const nm = (it as any).name ?? (it as any).item ?? (it as any).label ?? (it as any).title;
      if (typeof nm === "string") {
        name = nm;
      }
      else if (nm && typeof nm === "object") {
        name = String((nm as any).cn || (nm as any).zh || (nm as any).chinese || (nm as any).name || (nm as any).label || (nm as any).title || "");
      }
      count = Math.max(1, Number(it.count || 1));
      rawPrice = Number((it as any).price || 0);
      note = String((it as any).desc || "");
    } else {
      continue;
    }
    if (!name) continue;
    const prev = merged.get(name);
    if (prev) {
      prev.count += count;
      continue;
    }
    const objKind = it && typeof it === "object" ? String((it as any).kind || "") : "";
    const objRarity = it && typeof it === "object" ? String((it as any).rarity || "") : "";
    const m = meta[name] || {};
    const kind = String(objKind || m.kind || guessKindLocal(name));
    const rarity = String(objRarity || m.rarity || "common");
    const heal = Number((it && typeof it === "object" ? (it as any).heal : 0) || m.heal || defaultHealLocal(name, kind));
    const price = sellPriceLocal(rarity, kind, rawPrice || Number(m.price || 0));
    // ★ game.md 物品修改：战斗参数（itemMeta 按展示名存；无则按名/品类推断）
    const im = imeta[name] || {};
    const bt = inferItemTypeLocal(name, kind);
    const itype = String(im.type || bt.type);
    const dur = Math.round(Number(im.durability ?? -1));
    merged.set(name, {
      id: name, name, count, quantity: count, kind, rarity, heal, price,
      desc: im.description || im.desc || m.desc || note,
      description: String(im.description || note),
      power: Number(im.power ?? (kind === "equipment" ? 10 : 0)),
      cost: Number(im.cost ?? 0),
      cd: Number(im.cd ?? 0),
      cdLeft: 0,
      type: itype,
      range: String(im.range || (itype === "atk" ? bt.range : "melee")),
      lv: Math.max(1, Number(im.lv ?? 1)),
      buff_type: String(im.buff_type || ""),
      durability: dur,
      durabilityLeft: Math.round(Number(im.durabilityLeft ?? dur)),
      attribute_type: im.attribute_type !== undefined ? String(im.attribute_type) : inferItemAttrLocal(name),
      attribute_value: Number(im.attribute_value ?? 0),
      // ★ V2：属性特效 + 攻击形状（缺省 circle = V1 圆形行为）
      effects_type: String(im.effects_type || ""),
      attack_shape: im.attack_shape === "cone" ? "cone" : "circle",
    });
  }
  const list = Array.from(merged.values());
  const order = (((state.value as any)?.bagOrder || []) as string[]);
  list.sort((a, b) => {
    const ia = order.indexOf(a.name);
    const ib = order.indexOf(b.name);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return 0;
  });
  list.forEach((it, i) => { it.index = i; });
  return list;
});

/** 技能栏：插件下发的 skills（第 i 项对应快捷栏第 i 格）；type/range/lv/buff_type 透传给技能面板（game.md 修改/特效归类）
 *  ★ 过滤掉快捷栏的占位空格（empty:true）——面板只列真技能；index 保留在完整数组里的原始下标，
 *    这样「使用 / 修改 / 上下移」回传后仍能对上后端 s.skills 的槽位。 */
const sysSkills = computed<SysSkill[]>(() => {
  const arr = ((state.value as any)?.skills || []) as any[];
  const out: SysSkill[] = [];
  arr.forEach((s, i) => {
    if (!s || s.empty || !s.name) return;
    out.push({
      id: String(s.name || "skill") + "_" + i,
      name: String(s.name || "技能"),
      power: Number(s.power || 0),
      cost: Number(s.cost || 0),
      cd: Number(s.cd || 0),
      cdLeft: Number(s.cdLeft || 0),
      type: s.type,
      range: s.range,
      lv: s.lv,
      buff_type: s.buff_type,
      effects_type: s.effects_type || "",   // ★ P2 属性特效
      attack_shape: s.attack_shape || "circle",   // ★ V2 攻击形状（circle=圆形 / cone=朝向扇形）
      index: i,
    });
  });
  return out;
});

/** 纳戒（插件落盘在 t_plugin_session_data） */
const sysRing = computed<{ items: SysItem[]; skills: string[] }>(() => {
  const r = (((state.value as any)?.ring || {}) as any);
  const items = (Array.isArray(r.items) ? r.items : []).map((it: any) => {
    // ★ 物品对象 name 兜底：it.name 可能是 { cn, en, label, ... } 等嵌套对象，
    //   直接 String(it.name) 会得到 "[object Object]" 污染 HUD。按常见字段顺序抽字符串。
    let nm = "";
    const raw = it?.name ?? it?.item ?? it?.label ?? it?.title;
    if (typeof raw === "string") {
      nm = raw;
    }
    else if (raw && typeof raw === "object") {
      nm = String(raw.cn || raw.zh || raw.chinese || raw.name || raw.label || raw.title || "");
    }
    return {
      id: nm,
      name: nm || "物品",
      count: Math.max(1, Number(it.count || 1)),
      kind: String(it.kind || "material"),
      rarity: String(it.rarity || "common"),
      heal: Number(it.heal || 0),
      price: Number(it.price || 0),
      desc: it.desc,
    };
  });
  const skills = (Array.isArray(r.skills) ? r.skills : []).map((n: any) => String(n));
  return { items, skills };
});

const sysGoods = computed<SysGood[]>(() => (((state.value as any)?.shopGoods || []) as SysGood[]));
const sysGoodsSource = computed(() => String((state.value as any)?.shopSource || "builtin"));
/**
 * ★ 锻造 / 炼丹面板的售卖清单：由地图集提供，插件不存
 * ------------------------------------------------------------
 * 数据链路：故事包 data/shop.*.json
 *   → 事件脚本 ctx.story.readJson(...)
 *   → ctx.ui.openShopPanel({ mode, tab, goods })
 *   → 这里落到 forgePanelGoods / alchemyPanelGoods，面板只负责按 cat 分组渲染。
 *
 * ★ 为什么不再用插件内的常量清单：规范「严重违规事项」明确禁止把
 *   地图集独有的业务写进插件。改货单 = 改故事包 JSON + 重打包。
 */
const forgePanelGoods = ref<any[]>([]);
const alchemyPanelGoods = ref<any[]>([]);

/** 最后兜底：按名称/类型关键词推导分类（仅用于地图集没写 cat 的商品） */
function inferShopCat(name: string, kind: string, isAlchemy: boolean): string {
  const n = String(name || "");
  if (isAlchemy) {
    if (/丹方|药方|方$/.test(n)) return "药方";
    if (/丹|丸|散|膏|露|浆/.test(n)) return "丹药";
    if (/草|参|芝|花|叶|根|果|莲|茸|蕈/.test(n)) return "药草";
    if (/炉|鼎|杵|研钵|器具|礼盒|套装/.test(n)) return "器具";
    return "材料";
  }
  if (kind === "skill_book" || /术|技能/.test(n)) return "技能";
  if (/图纸|图谱|秘法|总纲|编缀图|锻造法/.test(n)) return "图纸";
  if (/剑|刀|枪|弓|弩|匕首|拳套|棍|棒|锤|斧|杖|戈|矛/.test(n)) return "武器";
  if (/甲|盔|靴|护腿|盾|袍|衣|裤|帽|护腕|披风/.test(n)) return "防具";
  if (/戒|项链|护符|手镯|耳坠|玉佩|念珠|腰带|坠/.test(n)) return "饰品";
  return "材料";
}

/** 给商品列表补齐 cat（地图集自己给了 cat 就原样用；没给才按关键词猜） */
function withShopCat(list: any[], isAlchemy: boolean): any[] {
  if (!Array.isArray(list) || !list.length) return [];
  if (list.every((g: any) => g && g.cat)) return list;
  return list.map((g: any) => {
    if (!g || g.cat) return g;
    return { ...g, cat: inferShopCat(g.name, g.kind, isAlchemy) };
  });
}

/** ★ 锻造大师商品（来自地图集故事包 data/shop.forge.json） */
const sysForgeGoods = computed<SysGood[]>(() => withShopCat(forgePanelGoods.value, false) as SysGood[]);
/** ★ 炼丹炉商品（来自地图集故事包 data/shop.alchemy.json） */
const sysAlchemyGoods = computed<SysGood[]>(() => withShopCat(alchemyPanelGoods.value, true) as SysGood[]);

function cardToRole(c: any, i: number): SysRole {
  const side = String(c?.side || "npc");
  return {
    id: String(c?.id || side + "_" + i),
    name: String(c?.name || "角色"),
    side,
    enemy: side === "enemy" || !!c?.enemy,
    level: Number(c?.level || 1),
    hp: Math.round(Number(c?.hp || 0)),
    maxHp: Math.round(Number(c?.maxHp || 0)),
    exp: Number(c?.exp || 0),
    alive: c?.alive !== false,
    mapName: String(c?.mapName || ""),
    x: Number(c?.x || 0),
    y: Number(c?.y || 0),
    inParty: !!c?.inParty,
    aiManaged: !!c?.aiManaged,
    avatarPath: c?.avatarPath,
    parameterCardJson: c?.parameterCardJson || null,
    onMap: c?.onMap !== false,
    roleType: String(c?.roleType || ""),
  };
}

const sysPlayerRole = computed<SysRole | null>(() => {
  const cards = (((state.value as any)?.npcCards || []) as any[]);
  const idx = cards.findIndex(c => String(c?.side) === "player");
  if (idx >= 0) return cardToRole(cards[idx], idx);
  const me = (state.value?.entities ?? []).find(e => e.side === "player");
  if (!me) return null;
  return {
    id: me.id,
    name: me.name || "玩家",
    side: "player",
    enemy: false,
    level: Number((me as any).level || 1),
    hp: Math.round(Number(me.hp || 0)),
    maxHp: Math.round(Number(me.maxHp || 0)),
    exp: 0,
    alive: me.alive !== false,
    mapName: currentLevelName.value,
    x: Number(me.x || 0),
    y: Number(me.y || 0),
    inParty: false,
    avatarPath: (me as any).avatarPath,
    parameterCardJson: (sysCard.value && Object.keys(sysCard.value).length)
      ? sysCard.value
      : ((state.value as any)?.roles || []).find((r: any) => String(r?.roleType) === "player")?.parameterCardJson || null,
  };
});

const sysNpcCards = computed<SysRole[]>(() => {
  const cards = (((state.value as any)?.npcCards || []) as any[]).filter(c => String(c?.side) !== "player");
  if (cards.length) return cards.map((c, i) => cardToRole(c, i));
  const ents = (state.value?.entities || []).filter(e => e.side !== "player");
  return ents.map((e, i) => cardToRole({ ...e, side: e.side === "enemy" ? "enemy" : "ally", mapName: currentLevelName.value }, i));
});

const sysMapNodes = computed<any[]>(() => (((state.value as any)?.mapNodes || []) as any[]));

/** ★ 事件系统面板数据：当前地图已加载事件定义 / flag 状态 / eventZones / repeat fire 计数 */
const sysEventDefs = computed<any[]>(() => getLoadedEvents());
const sysEventZones = computed<any[]>(() => getEventZones());
const sysEventRepeatHits = ref<Record<string, number>>({});
const sysEventFlags = ref<Record<string, unknown>>({});

/** ★ AI 托管配置（系统 → AI 页签）：与 ai/aiConfig.ts 的运行时配置同源 */
const sysAISettings = ref<AISettings>({ ...DEFAULT_AI_SETTINGS });
/** 当前托管角色数（面板估算请求频率用） */
const sysAIManagedCount = computed(() => {
  const s = state.value as any;
  const entities = (s?.entities || []) as any[];
  let n = 0;
  for (const e of entities) {
    if (e?.side === "ally" && isAIEnabled(e.id)) n += 1;
  }
  return n;
});

/** 定时轮询 player_flags + 同步 repeat 计数（事件系统面板显示用） */
let sysEventSyncTimer = 0;
function startSysEventSync(): void {
  if (sysEventSyncTimer) return;
  const tick = async () => {
    try {
      const api = (window as any).__TFAPI__ || toonflowJsApi;
      if (api?.pluginData?.get) {
        const f = await api.pluginData.get("player_flags");
        sysEventFlags.value = (f && typeof f === "object") ? f as Record<string, unknown> : {};
      }
    } catch {}
    sysEventRepeatHits.value = getRepeatHits() || {};
    sysEventSyncTimer = window.setTimeout(tick, 1500);
  };
  tick();
}

const sysCurrentMp = computed(() => (state.value?.entities ?? []).find(e => e.side === "player")?.mp ?? 0);
const sysCurrentMaxMp = computed(() => (state.value?.entities ?? []).find(e => e.side === "player")?.maxMp ?? 0);
const sysPlayerX = computed(() => (state.value?.entities ?? []).find(e => e.side === "player")?.x ?? 0);
const sysPlayerY = computed(() => (state.value?.entities ?? []).find(e => e.side === "player")?.y ?? 0);

/* ----------------- 系统面板命令通道（前端 → 插件 → state 回推） ----------------- */
/** 已上报过的关卡名列表（避免重复上报） */
let sysLevelsReported = "";

/* ============================================================
   ★ 护送货物 / 任务目的地（找回货物 · 寻路 · 目的地图标 · 到达按钮）
   ------------------------------------------------------------
   与 entry.ts 的约定：
   - 货物实体 id = "questcargo_<questId>"，entity_type = "QUEST_CARGO"（side "ally"）
   - questView.active[].objectives[] 里 arrive/explore 带 x/y/radius/map
   - questView.active[].cargoLost = 货物不见了（被打掉 / 历史数据丢的）
   ============================================================ */
/** 是否护送货物实体（切图 / 清 ally 时必须放行） */
function isQuestCargo(e: any): boolean {
  return !!e && (String(e.id || "").startsWith("questcargo_") || String(e.entity_type) === "QUEST_CARGO");
}

/**
 * ★ 任意地图写法 → 真实关卡 key（switchLevel / listLevelNames 认的那个）。
 *  任务数据里的 map 有三种写法并存：
 *    ① 关卡 key（slug）      "mulberryDungeon1"  ← quests.json 原始值，最准
 *    ② 归一的英文名          "Mulberry Dungeon"  ← 老存档 / normQuestMap 的产物（层号可能丢）
 *    ③ 中文显示名            "冥夜走廊·一层"      ← Tiled name / 地图面板展示用
 *  只有 ① 能直接切图，②③ 都要在这里解析回 key，否则 loadLevelByName 找不到文件 →
 *  静默失败（玩家点了寻路原地不动）。解析不出来时原样返回，交给调用方提示。
 */
function levelKeyOf(name: string): string {
  const raw = String(name || "").trim();
  if (!raw) return "";
  // ★ 2026-12-12 有符号段轴：路段关卡名由我们自己生成（convoySeg-1 / convoySeg3#2 …），
  //   必须**原样返回**——下面的 compact 匹配会把 '-' 去掉，"convoySeg-1" 会误命中
  //   "convoySeg1"（把玩家传到错误的段）。
  if (/^convoySeg-?\d+(?:#[1-3])?$/i.test(raw)) return raw;
  // ★ 副本关卡名（2026-12-14）：convoyDungeon* / convoySpace* 同样原样返回（前缀匹配，
  //   不能用「包含 Dungeon」，否则野外生存遗留的 mulberryDungeon1 会被误命中）。
  if (/^convoy(Dungeon|Space)[A-Za-z0-9_]*$/.test(raw)) return raw;
  let names: string[] = [];
  try { names = listLevelNames(); } catch { names = []; }
  if (!names.length) return raw;
  if (names.includes(raw)) return raw;                       // ① 已经是 key
  for (const n of names) {
    try { if (getLevelDisplayName(n) === raw) return n; } catch { /* 单图读不到就跳过 */ }
  }
  const compact = raw.toLowerCase().replace(/[^0-9a-z]/g, "");
  // ⚠️ compact 为空（纯中文 / 纯符号名，如「未知地图」）时必须跳过紧凑匹配与前缀兜底：
  //   否则 startsWith("") 恒为真 → 任何中文名都会被误解析成列表里第一张图。
  if (!compact) return raw;
  for (const n of names) {
    if (n.toLowerCase().replace(/[^0-9a-z]/g, "") === compact) return n;   // ② 大小写/分隔符差异
  }
  // ③ 前缀兜底：老存档把 "mulberryDungeon1" 归一成 "Mulberry Dungeon"（层号丢了）
  //    → 取第一个以该紧凑 key 开头的关卡（mulberryDungeon1）
  const pref = names.find((n) => n.toLowerCase().replace(/[^0-9a-z]/g, "").startsWith(compact));
  return pref || raw;
}

/** 两个地图写法是否指同一张图（slug / 英文名 / 中文名 任意混用都能判对） */
function sameLevel(a: string, b: string): boolean {
  const ka = levelKeyOf(a);
  const kb = levelKeyOf(b);
  return !!ka && !!kb && ka === kb;
}

/* ═══════════════════════════════════════════════════════════════════
 * ★ 对话（talk）任务寻路：目标 NPC 目的地解析
 * ---------------------------------------------------------------------
 * 原来只有 arrive / explore（任务自带坐标）+ gather（采集区映射）能寻路，
 * 纯 talk 任务（例：MC1_1「早餐与名字」→ 妈妈）一个寻路入口都没有，
 * 玩家看到「对话 妈妈 0/1」却不知道人在哪。
 * 这里按**数据**定位，不硬编码任何 NPC / 坐标：
 *   ① 当前图实体：mapnpc_<uid> 或名字精确匹配 → 用实时坐标（NPC 会游走）
 *   ② 故事地图包：遍历全部关卡的 Tiled 对象，按 uid / 名字匹配，
 *      坐标换算沿用 mapConfig.normalizeTiledMap 的口径：
 *        x = obj.x/32 - W/2, y = obj.y/32 - 1 - H/2
 *   ③ 都找不到 → 返回 null，按钮不显示（绝不出现「寻路后原地不动」）
 * ═══════════════════════════════════════════════════════════════ */
interface TalkNavTarget { x: number; y: number; mapKey: string; label: string; }
interface StoryNpcEntry { uid: string; names: string[]; x: number; y: number; mapKey: string; }

let storyNpcIndexCache: { src: any; list: StoryNpcEntry[] } | null = null;

/** 从已加载的故事地图包里建立「NPC → 坐标」索引；按 bundle 对象身份缓存，避免每 tick 扫全图 */
function storyNpcIndex(): StoryNpcEntry[] {
  const b: any = getStoryMapBundle();
  if (!b) return [];
  // mapFiles 是主形态；旧包只有 files["maps/<key>.json"]，两种都兼容
  const primary: Record<string, any> = b.mapFiles || {};
  const raw: Record<string, any> = b.files || {};
  const src = Object.keys(primary).length ? primary : raw;
  if (storyNpcIndexCache && storyNpcIndexCache.src === src) return storyNpcIndexCache.list;
  const list: StoryNpcEntry[] = [];
  const pairs: [string, any][] = Object.keys(primary).length
    ? Object.keys(primary).map((k) => [String(k).replace(/\.json$/i, ""), primary[k]])
    : Object.keys(raw)
        .filter((k) => /^maps\/.*\.json$/i.test(k))
        .map((k) => [k.replace(/^maps\//i, "").replace(/\.json$/i, ""), raw[k]]);
  for (const [key, j] of pairs) {
    if (!j || !Array.isArray(j.layers)) continue;
    const W = Number(j.width) || 0;
    const H = Number(j.height) || 0;
    if (!W || !H) continue;
    for (const layer of j.layers) {
      if (!layer || layer.type !== "objectgroup" || !Array.isArray(layer.objects)) continue;
      for (const o of layer.objects) {
        if (!o) continue;
        const props: any = Array.isArray(o.properties)
          ? Object.fromEntries(o.properties.map((p: any) => [p.name, p.value]))
          : (o.properties || {});
        const names = [o.name, props.name, props.full_name]
          .map((x) => String(x || "").trim()).filter(Boolean);
        if (!names.length && o.id == null) continue;
        list.push({
          uid: String(o.id ?? ""),
          names,
          x: Number(o.x || 0) / 32 - W / 2,
          y: Number(o.y || 0) / 32 - 1 - H / 2,
          mapKey: levelKeyOf(key) || key,
        });
      }
    }
  }
  storyNpcIndexCache = { src, list };
  return list;
}

/** 解析某个 talk 目标的 NPC 位置（当前图优先，其次故事包全图） */
function resolveTalkNpc(target: string, uid: string, preferMap?: string): TalkNavTarget | null {
  const name = String(target || "").trim();
  const uidStr = String(uid || "").trim();
  if (!name && !uidStr) return null;
  // ① 当前图实体（实时坐标）
  const live = ((state.value?.entities ?? []) as any[]).find((e) => {
    if (e.alive === false) return false;
    const id = String(e.id || "");
    if (uidStr && new RegExp("^mapnpc_" + uidStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(_|$)").test(id)) return true;
    return !!name && (String(e.name || e.label || "") === name || String(e.displayName || "") === name);
  });
  if (live) {
    return { x: Number(live.x), y: Number(live.y), mapKey: currentLevelName.value, label: name || String(live.name || "NPC") };
  }
  // ② 故事地图包：精确 uid / 精确名字 / 包含匹配，按分数取最优；同分时优先任务声明的地图
  const pref = preferMap ? levelKeyOf(preferMap) : "";
  let best: { score: number; t: TalkNavTarget } | null = null;
  for (const e of storyNpcIndex()) {
    let score = 0;
    if (uidStr && e.uid === uidStr) score = 3;
    else if (name && e.names.includes(name)) score = 2;
    else if (name && e.names.some((n) => n.includes(name) || name.includes(n))) score = 1;
    if (!score) continue;
    if (pref && levelKeyOf(e.mapKey) === pref) score += 0.5;
    if (best && best.score >= score) continue;
    best = {
      score,
      t: { x: e.x, y: e.y, mapKey: e.mapKey, label: name || e.names[0] || "NPC" },
    };
  }
  return best ? best.t : null;
}

/** 当前所有「可寻路的对话任务」：key 是委托 id（链节点用 questId，与普通委托同 id） */
const talkNavTargets = computed<Record<string, TalkNavTarget>>(() => {
  const out: Record<string, TalkNavTarget> = {};
  const add = (id: any, objectives: any[], preferMap?: string) => {
    const key = String(id || "");
    if (!key || out[key]) return;
    const o = (objectives || []).find((x: any) =>
      x?.kind === "talk" && (Number(x.have) || 0) < (Number(x.need) || 1));
    if (!o) return;
    const t = resolveTalkNpc(String(o.target || ""), String(o.uid || ""), preferMap);
    if (t) out[key] = t;
  };
  for (const q of (questView.value.active || [])) {
    if (q.status === "active") add(q.id, q.objectives, q.destMapRaw);
  }
  for (const c of (chainView.value.chains || [])) {
    for (const n of (c.nodes || [])) {
      if (n.status === "active" || n.status === "selectable") add(n.questId, n.objectives, n.destMapRaw);
    }
  }
  return out;
});

/** 当前进行中、且目的地就在本图的任务（用于画「目的地」图标 / 「到达」浮动按钮）
 *  ★ 2026-10-18 新增：gather 类任务也通过事件定义运行时推导采集区映射
 *     找到最近的采集区，生成虚拟目的地（x/y/r 从 eventZones 实时读取）。 */
const questDestinations = computed<any[]>(() => {
  const out: any[] = [];
  const seen = new Set<string>();

  // ── arrive / explore 类（原有逻辑）────────────────────────────────
  for (const q of (questView.value.active || [])) {
    if (q.status !== "active") continue;
    const o = (q.objectives || []).find((x: any) => (x.kind === "arrive" || x.kind === "explore"));
    if (!o || o.x === undefined || o.y === undefined) continue;
    // ★ 2026-12-12 段内：带坐标的 arrive/explore 一律由「段内路标」条目接管
    //   （历史数据的坐标属于别的图，画出来会把玩家引去不可达的点）
    if (isSegmentLevel(currentLevelName.value)) continue;
    if (o.map && !sameLevel(o.map, currentLevelName.value)) continue;   // 目的地不在这张图
    const key = String(q.id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: key,
      title: String(q.title || ""),
      x: Number(o.x),
      y: Number(o.y),
      radius: Math.max(0.5, Number(o.radius) || 3),
      needConfirm: o.confirm === true,
      atDest: !!q.atDest,
      /** 全部目标是否已达成（决定按钮文案：达成=交付，未达成=到达） */
      met: !!q.met,
      type: String(q.type || ""),
      /** 采集区名（gather 类用）；arrive/explore 类为空 */
      gatherZone: "",
    });
  }

  // ── talk 类（★ 新增）：目标 NPC 在本图 → 也画一个「找人」目的地标记 ──
  for (const [qid, t] of Object.entries(talkNavTargets.value)) {
    if (seen.has(qid)) continue;
    if (!sameLevel(t.mapKey, currentLevelName.value)) continue;
    seen.add(qid);
    out.push({
      id: qid,
      title: `找 ${t.label}`,
      x: t.x,
      y: t.y,
      radius: 1.6,
      needConfirm: false,   // 对话目标不弹「到达」浮钮，走近自动触发聊天
      atDest: false,
      met: false,
      type: "talk",
      gatherZone: "",
    });
  }

  // ── gather 类（新增）──────────────────────────────────────────────
  const zones = getEventZones() || [];
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");

  for (const q of (questView.value.active || [])) {
    if (q.status !== "active" || q.type !== "gather") continue;
    const key = String(q.id);
    if (seen.has(key)) continue;

    // 找第一个还没完成的目标
    const o = (q.objectives || []).find((x: any) => {
      if (x.kind !== "gather") return false;
      const have = Number(x.have) || 0;
      const need = Number(x.need) || 1;
      return have < need;
    });
    if (!o) continue; // 全部完成了，不需要寻路

    const target = String(o.target || "");
    const candidates = gatherZonesFromEvents(target, getLoadedEvents());
    if (!candidates || candidates.length === 0) continue;

    // 选「最近的」采集区（本图优先 → 距离最近）
    // ★ 候选在本图的两种情况：① mapKey 为空（默认本图）；② mapKey 解析后就是当前图
    //   （例：玩家在桑林，「林中药丛」的 mapKey=mulberryForest 就等于本图）
    const allCandidates = [...candidates].sort((a, b) => (a.mapKey ? 1 : 0) - (b.mapKey ? 1 : 0));
    let best: { zone: string; kind: string; mapKey?: string; x: number; y: number; r: number; dist: number } | null = null;

    for (const c of allCandidates) {
      const isLocal = !c.mapKey || sameLevel(c.mapKey, currentLevelName.value);
      if (!isLocal) continue;
      const z = zones.find((z2) => z2.name === c.zone);
      if (!z) continue;
      const dist = me ? Math.hypot(z.x - me.x, z.y - me.y) : 0;
      if (!best || dist < best.dist) {
        best = { zone: c.zone, kind: c.kind, mapKey: undefined, x: z.x, y: z.y, r: z.r || 3, dist };
      }
    }

    if (!best) continue; // 本图找不到该采集区（可能在别的图）→ 不生成本图虚拟目的地

    seen.add(key);
    out.push({
      id: key,
      title: String(q.title || ""),
      x: best.x,
      y: best.y,
      radius: best.r,
      needConfirm: false,
      atDest: false,
      /** gather 类全部目标是否已达成 */
      met: !!(q.met),
      type: "gather",
      /** 采集区名（显示用） */
      gatherZone: best.zone,
    });
  }

  // ★ 任务栏（2026-12-08）：车队路段兜底——当场生成目标留下的虚拟目的地标记
  //   （gather 无事件采集区 / arrive 无坐标 / 护送目的地 都走这里，面板「去」按钮与寻路共用）
  if (isSegmentLevel(currentLevelName.value)) {
    const segRef = parseSegmentLevel(currentLevelName.value);
    const segKey = segRef ? windowKeyOf(segRef) : "";
    for (const q of (questView.value.active || [])) {
      if (q.status !== "active") continue;
      const key = String(q.id);
      if (seen.has(key)) continue;
      const mk = segKey ? segTargetMark(segKey, key) : null;
      if (!mk) continue;
      seen.add(key);
      out.push({
        id: key,
        title: String(q.title || ""),
        x: mk.x,
        y: mk.y,
        r: 3,
        // ★ 2026-12-12 修「到达按钮永不出现」：updateQuestArriveBtn 用 `dist <= d.radius`
        //   判定进圈——段内条目只写了 r，radius 为 undefined → 恒 false → 玩家站在路标旁
        //   也没有「到达」按钮，任务无法确认完成。字段名与其它分支统一为 radius。
        radius: 3,
        // ★ 2026-12-12：段内虚拟目的地必须能「完成」——needConfirm=true 才会弹「到达」按钮
        //   （没有坐标的 arrive/explore 目标，宿主 syncQuestArriveAuto 不会自动判定，
        //    只能靠 sys_quest_arrive 到达回执 → 按钮 + 自动到达双通道）。
        needConfirm: true,
        atDest: false,
        met: false,
        type: q.type || "arrive",
        gatherZone: mk.label,
      });
    }
  }

  return out;
});

/** 玩家与某个目的地的距离（米） */
function questDestDist(d: { x: number; y: number }): number {
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (!me) return Infinity;
  return Math.hypot(d.x - me.x, d.y - me.y);
}

/** 切图落地后要继续走的任务目标（null = 无） */
let pendingQuestWalk: { x: number; y: number; map: string; title: string } | null = null;

/** ★ 寻路：点击后玩家自动走向任务目的地（复用已有 A* moveTo；跨图先传送再走）
 *  extraQuest：主线链节点专用——questView.active 可能还没注入链节点，直接把链视图里的
 *  节点当 active 补刷目标，避免「进行中但无目的地」（2026-12-10 车队残骸实机缺陷）。 */
function questGoToDest(id: string, extraQuest?: any): void {
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (!me) { showToast("玩家还没进场"); return; }
  // ★ 任务栏（2026-12-08 任务栏.md 差异点）：车队路段不跨图传送——目标不在本段就当场生成再寻路
  const inSeg = isSegmentLevel(currentLevelName.value);
  if (inSeg) {
    const segRef = parseSegmentLevel(currentLevelName.value);
    const ensured = ensureQuestTargetsInSegment(state.value, segRef ? windowKeyOf(segRef) : "0");
    if (ensured.spawnedMob) bumpLocalMobsEpoch();
    if (ensured.spawned.length) showToast(`目标已在本路段生成：${ensured.spawned.map((x) => x.split(":")[0]).join("、")}`);
  }
  // ★ 2026-12-10 主线链节点补刷：questView.active 里可能还没有这条链节点
  //   （sys_chain_start 后 refreshQuestViewAfterChain 是异步的，用户立刻点「寻路」就会扑空）。
  //   直接用 chainView 节点强制 ensure + 走路标，不等 questView 注入。
  if (inSeg && extraQuest) {
    const segRefX = parseSegmentLevel(currentLevelName.value);
    const skX = segRefX ? windowKeyOf(segRefX) : "0";
    const ensuredX = ensureQuestTargetsInSegment(state.value, skX, [{ ...extraQuest, status: "active" }]);
    if (ensuredX.spawnedMob) bumpLocalMobsEpoch();
    const mkX = segTargetMark(skX, id);
    if (mkX) {
      input.value.dx = 0;
      input.value.dy = 0;
      input.value.moveTo = { x: mkX.x, y: mkX.y };
      recomputeMoveToPath(mkX.x, mkX.y);
      showToast(`自动寻路中：${mkX.label}`);
      return;
    }
  }
  // ★ 对话 NPC 寻路（含跨图）：目标坐标由 talkNavTargets 从实体 / 故事地图包解析
  const talk = talkNavTargets.value[id];
  if (talk) {
    input.value.dx = 0;
    input.value.dy = 0;
    const travel = levelKeyOf(talk.mapKey) || talk.mapKey;
    if (!travel || sameLevel(travel, currentLevelName.value) || inSeg) {
      input.value.moveTo = { x: talk.x, y: talk.y };
      recomputeMoveToPath(talk.x, talk.y);
      showToast(`自动寻路中：去找 ${talk.label}`);
    } else {
      pendingQuestWalk = { x: talk.x, y: talk.y, map: travel, title: `去找 ${talk.label}` };
      showToast(`「${talk.label}」在「${getLevelDisplayName(travel) || travel}」，先传送过去再走`);
      onSysTravel(travel);
    }
    return;
  }
  const local = questDestinations.value.find((x) => x.id === id);
  if (local) {
    input.value.dx = 0;
    input.value.dy = 0;
    input.value.moveTo = { x: local.x, y: local.y };
    recomputeMoveToPath(local.x, local.y);
    // ★ 目的地坐标越界（任务数据写到了地图外）→ 明确告知，否则玩家会看到「寻路后原地不动」
    const g = walkGrid;
    const wi = walkIndex;
    if (g && wi) {
      const cx = Math.floor(local.x + g.cols / 2);
      const cz = Math.floor(local.y + g.rows / 2);
      const inb = cx >= 0 && cz >= 0 && cx < g.cols && cz < g.rows;
      if (!inb || wi.standable[cz * g.cols + cx] !== 1) {
        showToast("⚠ 目的地在地图可走区域外（任务坐标可能有误），已尽量靠近");
        return;
      }
    }
    showToast(local.title ? `自动寻路中：${local.title}` : "自动寻路中…");
    return;
  }
  // 本图没有 → 找跨图目的地：先传送，落地后 pendingQuestWalk 接着走
  // ★ 2026-12-12 修「这个任务没有可寻路的目的地」：未接取（可接/别处发布 away）的任务点寻路
  //   也必须能走——旧实现只遍历 active，away 任务直接落进兜底拒绝。现在命中未接取 →
  //   自动接取再按目的地走（用户口径：点寻路就要能生成目标并走过去）。
  const navQuests: any[] = [...(questView.value.active || []), ...(questView.value.available || [])];
  if (extraQuest && !navQuests.some((q) => String(q?.id) === String(id))) {
    navQuests.push({ ...extraQuest, id, status: "active" });
  }
  for (const q of navQuests) {
    if (String(q.id) !== id) continue;
    if (q.status !== "active") {
      if (q.status !== "available" && q.status !== "away") continue;
      runSysCmd("sys_quest_accept", { id: String(q.id) });
    }
    // ★ 2026-12-12 修「点寻路报没有可寻路的目的地」（AI 委托 kill/gather/explore 全中招）：
    //   顶部那次 ensure 在 accept 之前跑、只遍历已 active 的任务——「可接→寻路」刚自动接取
    //   的任务怪/采集点/路标全都没生成，后面 mark/实体查找全空 → 落兜底拒绝。
    //   这里对这一条任务**立即补刷**（强制按 active 处理），生成完再找目的地。
    if (inSeg) {
      const segRef2 = parseSegmentLevel(currentLevelName.value);
      const sk2 = segRef2 ? windowKeyOf(segRef2) : "0";
      const ensured2 = ensureQuestTargetsInSegment(state.value, sk2, [{ ...q, status: "active" }]);
      if (ensured2.spawnedMob) bumpLocalMobsEpoch();
      // 路标/采集点/护送目的地（ensure 刚落的 mark，本段虚拟目的地口径）
      const mk = segTargetMark(sk2, id);
      if (mk) {
        input.value.dx = 0;
        input.value.dy = 0;
        input.value.moveTo = { x: mk.x, y: mk.y };
        recomputeMoveToPath(mk.x, mk.y);
        showToast(`自动寻路中：${mk.label}`);
        return;
      }
    }
    // talk：NPC 刚由上面 ensure 生成，talkNavTargets（computed）此刻已能解析——顶部那次查不到
    const talk2 = talkNavTargets.value[id];
    if (talk2) {
      input.value.dx = 0;
      input.value.dy = 0;
      input.value.moveTo = { x: talk2.x, y: talk2.y };
      recomputeMoveToPath(talk2.x, talk2.y);
      showToast(`自动寻路中：去找 ${talk2.label}`);
      return;
    }
    // ── kill 类（★ 2026-12-12 新增分支：此前根本没有，落到 arrive 兜底被拒「没有可寻路的目的地」）──
    //   目标怪已由 ensure 在本段生成（同段一次 1 只，杀完 runNearScans 每拍补给），直接走过去打。
    if (q.type === "kill") {
      const tgt = String(((q.objectives || []).find((x: any) => x.kind === "kill") || {}).target || "");
      const mob = tgt
        ? ((state.value?.entities || []) as any[]).find(
            (e: any) => e.side === "enemy" && e.alive !== false && String(e.name || "").includes(tgt),
          )
        : null;
      if (mob) {
        input.value.dx = 0;
        input.value.dy = 0;
        input.value.moveTo = { x: mob.x, y: mob.y };
        recomputeMoveToPath(mob.x, mob.y);
        showToast(`自动寻路中：${tgt}（已在本路段生成）`);
        return;
      }
      showToast(`「${tgt || "目标怪"}」正在生成到本路段，稍候再点一次寻路`);
      return;
    }

    // ── gather 类（★ 新增）：目标物品 → 采集区，可能跨图 ──
    if (q.type === "gather") {
      const go = (q.objectives || []).find((x: any) => x.kind === "gather" && (Number(x.have) || 0) < (Number(x.need) || 1));
      if (!go) { showToast("采集目标已全部达成，回任务板交付吧"); return; }
      const candidates = gatherZonesFromEvents(String(go.target || ""), getLoadedEvents());
      if (!candidates || !candidates.length) { showToast("「" + String(go.target || "") + "」没有登记采集点"); return; }
      // 本图有采集区但 questDestinations 漏判（zone 名对不上等）→ 提示
      const localCands = candidates.filter((c) => !c.mapKey);
      if (localCands.length) {
        const z = (getEventZones() || []).find((z2) => z2.name === localCands[0].zone);
        if (z) {
          input.value.dx = 0;
          input.value.dy = 0;
          input.value.moveTo = { x: z.x, y: z.y };
          recomputeMoveToPath(z.x, z.y);
          showToast(`自动寻路中：${q.title || ""}（采集点：${localCands[0].zone}）`);
          return;
        }
      }
      // 跨图：选第一个跨图候选（有多个时选 levelKeyOf 能解析的）
      for (const c of candidates) {
        if (!c.mapKey) continue;
        const travelMap = levelKeyOf(c.mapKey);
        if (!travelMap) continue;
        if (sameLevel(travelMap, currentLevelName.value)) continue; // 本图情况上面处理过
        pendingQuestWalk = { x: 0, y: 0, map: travelMap, title: String(q.title || "") + "（采集点：" + c.zone + "）" };
        // 落地后续走：questDestinations 会按 eventZones 重新解析 zone 坐标，
        // 所以这里 pendingQuestWalk 的 x/y 只是占位，落地后走 zone 真坐标。
        // 简化：落地后直接弹 toast 提示再点一次寻路（zone 坐标此时已可解析）。
        showToast(`采集点「${c.zone}」在「${getLevelDisplayName(travelMap) || travelMap}」，先传送过去`);
        onSysTravel(travelMap);
        return;
      }
      showToast("采集点所在地图无法识别"); 
      return;
    }

    // ── arrive / explore 类 ──
    // ★ 2026-12-12 回退：跨图切图传送违背设计（任务栏.md「没有会在当前路段直接生成」）。
    //   坐标缺失的 arrive/explore 一律走段内虚拟目的地（ensureQuestTargetsInSegment 已在
    //   当前路段生成路标对象 + questDestinations/segTargetMark 兜底），到达即完成。
    const o = (q.objectives || []).find((x: any) => (x.kind === "arrive" || x.kind === "explore"));
    // ★ 2026-12-12 段内优先（跳图文案/寻路失败的根因）：车队段里 arrive/explore 一律按
    //   「当前路段的路标」寻路——历史委托数据带别的图的 map/坐标（如 map=Mulberry Town）时，
    //   走跨图分支会解析失败或把玩家引去不可达的点，段内一律先走路标。
    if (inSeg) {
      const segRef3 = parseSegmentLevel(currentLevelName.value);
      const vdSeg = (questDestinations.value || []).find((x) => x.id === id)
        || (() => {
          const mk = segRef3 ? segTargetMark(windowKeyOf(segRef3), id) : null;
          return mk ? { id, x: mk.x, y: mk.y, title: mk.label } : null;
        })();
      if (vdSeg) {
        input.value.dx = 0;
        input.value.dy = 0;
        input.value.moveTo = { x: vdSeg.x, y: vdSeg.y };
        recomputeMoveToPath(vdSeg.x, vdSeg.y);
        showToast(vdSeg.title ? `自动寻路中：${vdSeg.title}` : `自动寻路中：${q.title || ""}`);
        return;
      }
    }
    if (!o || o.x === undefined || o.y === undefined) {
      // 无坐标 → 段内虚拟目的地兜底（questDestinations 已含 segTargetMark 项）
      const vd = (questDestinations.value || []).find((x) => x.id === id);
      if (vd) {
        input.value.dx = 0;
        input.value.dy = 0;
        input.value.moveTo = { x: vd.x, y: vd.y };
        recomputeMoveToPath(vd.x, vd.y);
        showToast(vd.title ? `自动寻路中：${vd.title}` : "自动寻路中…");
        return;
      }
      showToast("这个任务没有可寻路的目的地");
      return;
    }
    if (!o.map && !o.mapRaw && !q.destMapRaw) { showToast("目的地没有地图信息，先打开地图看看"); return; }
    const travelMap = levelKeyOf(String(o.mapRaw || q.destMapRaw || o.map));
    if (!travelMap) { showToast("目的地地图无法识别，请在地图面板手动传送"); return; }
    if (sameLevel(travelMap, currentLevelName.value)) {
      input.value.dx = 0;
      input.value.dy = 0;
      input.value.moveTo = { x: Number(o.x), y: Number(o.y) };
      recomputeMoveToPath(Number(o.x), Number(o.y));
      showToast(`自动寻路中：${q.title || ""}`);
      return;
    }
    // 段内（车队模式）：目的地即使写的是别的图，也在当前路段生成对象寻路（任务栏.md 设计原文）
    if (inSeg) {
      const segRef3 = parseSegmentLevel(currentLevelName.value);
      const vd2 = (questDestinations.value || []).find((x) => x.id === id)
        || (() => {
          const mk = segRef3 ? segTargetMark(windowKeyOf(segRef3), id) : null;
          return mk ? { id, x: mk.x, y: mk.y, title: mk.label } : null;
        })();
      if (vd2) {
        input.value.dx = 0;
        input.value.dy = 0;
        input.value.moveTo = { x: vd2.x, y: vd2.y };
        recomputeMoveToPath(vd2.x, vd2.y);
        showToast(vd2.title ? `自动寻路中：${vd2.title}` : `自动寻路中：${q.title || ""}`);
        return;
      }
    }
    pendingQuestWalk = { x: Number(o.x), y: Number(o.y), map: travelMap, title: String(q.title || "") };
    showToast(`目的地在「${getLevelDisplayName(travelMap) || travelMap}」，先传送过去再走`);
    onSysTravel(travelMap);
    return;
  }
  // ★ 2026-12-12 kill/无坐标任务跨图（用户在别的图时）：目标怪在任务路段当场生成
  //   （ensureQuestTargetsInSegment）→ 切回任务板所在路段，落地后目标自动生成可打。
  const boardEnt2 = (state.value?.entities || []).find((e: any) => String(e?.id || "").startsWith("mapnpc_board_"));
  const boardSeg2 = boardEnt2 ? String(boardEnt2.id).replace("mapnpc_board_", "").split("#")[0] : "";
  const backMap2 = boardSeg2 ? levelKeyOf("convoySeg" + boardSeg2) : "";
  if (backMap2 && !sameLevel(backMap2, currentLevelName.value)) {
    pendingQuestWalk = { x: 0, y: 0, map: backMap2, title: "任务目标路段" };
    showToast(`目标在任务路段，先传送回去（落地后目标会当场生成）`);
    onSysTravel(backMap2);
    return;
  }
  showToast("这个任务没有可寻路的目的地");
}

/** 找回丢失的护送货物（货物回到玩家身边） */
function questRecoverCargo(id: string): void {
  showToast("正在找回货物…");
  runSysCmd("sys_quest_recover_cargo", { id });
}

/** ★ 走近目的地点的「到达」：先确认到达；若全部目标就此达成 → 自动交任务并发奖励。
 *  （用户要求："走近显示『到达』按钮，点击后任务完成，进行奖励"。
 *   达成不了的（还要采集/击杀）只确认到达，提示去任务板看进度。） */
function onQuestArriveAtDest(id: string): void {
  onQuestArrive(id);
  let tries = 0;
  const tryTurnIn = () => {
    tries++;
    const done = (questView.value.done || []).find((x: any) => String(x.id) === String(id));
    if (done && done.status === "done") {
      onQuestTurnin(id);
      showToast(`「${String(done.title || "任务")}」完成，奖励已发放`);
      return;
    }
    if (tries < 8) { setTimeout(tryTurnIn, 150); return; }   // 等宿主回推新 state（最多 ~1.2s）
    showToast("已确认到达；目标还没全达成，打开任务板看看进度");
  };
  setTimeout(tryTurnIn, 220);
}

/** ★ 走近目的地时显示的「到达」浮动按钮（DOM，位置由 render() 每帧同步到 canvas 坐标） */
const questArriveBtn = ref<{ id: string; label: string; x: number; y: number } | null>(null);
const questArriveBtnEl = ref<HTMLDivElement | null>(null);

/** 10Hz 刷新「到达」按钮的显隐与目标（render() 只负责摆位置） */
function updateQuestArriveBtn(): void {
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (!me || state.value?.phase !== "playing") {
    if (questArriveBtn.value) questArriveBtn.value = null;
    return;
  }
  let best: (typeof questArriveBtn)["value"] = null;
  let bestD = Infinity;
  for (const d of questDestinations.value) {
    // 只有「需要点按钮确认」的目的地才弹「到达」（普通走进就完成的不打扰玩家）
    if (!d.needConfirm) continue;
    const dist = Math.hypot(d.x - me.x, d.y - me.y);
    if (dist <= d.radius && dist < bestD) {
      bestD = dist;
      // ★ 文案：全部目标达成 → 「交付」（点了直接领奖）；只走到目的地 → 「到达」（只确认到达）
      //   不能用 atDest 判断——按钮本来就只在进圈后出现，atDest 必然为 true，会导致永远显示「交付」。
      best = { id: d.id, label: d.met ? "交付" : "到达", x: d.x, y: d.y };
    }
  }
  const same = best && questArriveBtn.value && best.id === questArriveBtn.value.id && best.label === questArriveBtn.value.label;
  if (!same) questArriveBtn.value = best;
}


/**
 * ★ 2026-12-12：车队路段内「无坐标 arrive/explore 目标」自动完成。
 *   背景：任务目标由 ensureQuestTargetsInSegment 在本段生成虚拟目的地（segTargetMark），
 *   宿主 syncQuestArriveAuto 只认**带坐标**的目标（x/y 缺省就跳过）→ 这类目标永远
 *   「可寻路但完成不了」。这里在玩家走到虚拟目的地 3m 内时补发 sys_quest_arrive
 *   （宿主 questArriveOk 对无坐标目标直接判过）→ 走到即完成，随后可提交。
 */
const segmentArriveSent = new Set<string>();
function checkSegmentQuestArrive(): void {
  if (!isSegmentLevel(currentLevelName.value)) return;
  const segRef = parseSegmentLevel(currentLevelName.value);
  if (!segRef) return;
  const segKey = windowKeyOf(segRef);
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (!me) return;
  const actives = ((state.value as any)?.questView?.active || []) as any[];
  for (const q of actives) {
    if (!q || q.status !== "active") continue;
    const objs = (q.objectives || []) as any[];
    // ★ 2026-12-12 段内放宽：段关卡里 arrive/explore 一律按「当前路段的路标」完成，
    //   不再要求目标无坐标——历史委托数据带 x/y（别的图的坐标）时，走到路标旁也要能完成。
    const hasCoordLess = objs.some(
      (o) => (o.kind === "arrive" || o.kind === "explore"),
    );
    if (!hasCoordLess) continue;
    const mk = segTargetMark(segKey, String(q.id));
    if (!mk) continue;
    if (Math.hypot(mk.x - me.x, mk.y - me.y) > 3) continue;
    const key = `${segKey}::${q.id}`;
    if (segmentArriveSent.has(key)) continue;
    segmentArriveSent.add(key);
    runSysCmd("sys_quest_arrive", { id: String(q.id) });
  }
}

function reportLevels(): void {
  let items: { id: string; display: string }[] = [];
  try {
    const names = listLevelNames();
    items = names.map(n => ({ id: n, display: getLevelDisplayName(n) }));
  } catch {
    items = [];
  }
  if (!items.length) {
    // ★ 兜底：拿不到关卡清单（故事视觉地图包没加载上）时，至少报当前关。
    //   ⚠️ 不要再拼 sysMapNodes —— 那是后端按「我们上报的 levels」回显的 mapNodes，
    //      拼进来会形成回声环：本轮上报 [当前关] → 回显 1 个节点 → 下轮报 [当前关,节点]
    //      → 回显 2 个……地图面板出现一排同名关卡（2026-10-17 实测 4 个「森林」）。
    items = [{ id: currentLevelName.value, display: getLevelDisplayName(currentLevelName.value) }]
      .filter((i: any) => i.id);
    // ★ 2026-10-25：只报当前关是「静默降级」，用户看到地图面板「全部地图（1）」却不知为何。
    //   明确告警一次，把排查方向指到「视觉地图包没加载上」这个唯一根因上。
    console.warn(
      "[field-survival] 地图关卡清单为空（故事视觉地图包未加载）：地图面板只显示当前关。" +
        " 排查：① dev 下 <故事>.tbg 是否存在（无则 npm run debug 会自动现场打包）；" +
        " ② 控制台搜「故事集是否从数据库获取成功」看是否 ❌；③ entry 侧 map_visual:<故事名> 模板是否播种。",
    );
  }
  // ★ 双保险：按 id 去重（同一个关名出现多次只保留第一次）
  const seen = new Set<string>();
  items = items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
  const key = items.map(i => i.id).join("|");
  if (!items.length || key === sysLevelsReported) return;
  sysLevelsReported = key;
  sendTick("sys", { levels: items.map(i => i.id), displayNames: items.map(i => i.display) });
  console.info(`[field-survival] 已上报关卡清单（${items.length} 张）→ 地图面板「全部地图」`, items.map(i => i.id).join(", "));
}

const pendingSys = ref("");
let sysCmdTimer = 0;

/* ---------- ★ 2026-12-12 重铸形象弹窗（VehicleAppearanceModal）的本地 pending ----------
 * 车辆侧动作分两类：
 *  1) 走 runSysCmd 的（绑定/上传/删除/清空/翻转）→ 复用 pendingSys（见下方映射）
 *  2) 走 sendTick 的 AI 生成（ai_vehicle_image）→ 独立 pendingVeh（回包由 watchVehicleAI 消费）
 * 弹窗要能看到「正在重铸形象…」这类即时反馈，否则点完毫无反应（用户 2026-12-12 报过）。 */
const pendingVeh = ref("");
let vehTimer = 0;
/**
 * 发一条载具侧形象命令。
 *   label：本地 busy 标签（弹窗显示「正在删除形象…」等）
 *   action：发给后端的系统命令名（sys_sprite_*）
 */
function runVehCmd(label: string, action: string, params: Record<string, any> = {}): void {
  pendingVeh.value = label;
  runSysCmd(action, params);
  window.clearTimeout(vehTimer);
  vehTimer = window.setTimeout(() => { pendingVeh.value = ""; }, SYS_CMD_WAIT_MS[action] ?? 3000);
}
/** 载具侧弹窗的 busy 信号（veh_sprite_* 前缀）+ AI 生成回包状态 */
const vehSpriteBusyAction = computed(() => pendingVeh.value);
const vehSpriteGen = computed(() => {
  const img = (state.value as any)?.convoyVehicleImg;
  if (!img || typeof img !== "object") return null;
  return { status: String(img.status || ""), message: String(img.error || "") };
});

/** 各系统命令的结果等待窗口：默认 3s；商城 agent 宿主侧要跑 15~20s，窗口必须盖住它 */
const SYS_CMD_WAIT_MS: Record<string, number> = {
  sys_shop_refresh: 25000,
  // ★ AI 生图：图片模型推理通常 30~90s；150s 还失败即视为网络/配置异常
  sys_sprite_generate: 150000,
};

function runSysCmd(action: string, params: Record<string, any> = {}): void {
  pendingSys.value = action;
  sendTick(action, params);
  window.clearTimeout(sysCmdTimer);
  sysCmdTimer = window.setTimeout(() => { pendingSys.value = ""; }, SYS_CMD_WAIT_MS[action] ?? 3000);
}

/**
 * ★ 2026-12-13（无阻塞方案 批次2）：**受理型命令**的发送器。
 *   慢命令（LLM/生图）改为「受理即回执 + 后台执行」后：
 *     · 请求带 opId（宿主沿用）→ 结果写进 state.pendingOps[opId]
 *     · 回执只是一句「已受理：xxx」，**不展示**（避免误导成"已完成"）
 *     · 真实结论按 opId 等（awaitOpResult），超时兜底
 *   返回：结果文本（失败时为 "失败：xxx"）。
 */
async function runSysCmdAsync(action: string, params: Record<string, any> = {}, timeoutMs = 90000): Promise<string> {
  const opId = newOpId(action);
  const p = { ...params, opId };
  pendingSys.value = action;
  sendTick(action, p);
  // 受理回执很快（毫秒级）→ 立刻解除 pending，回执 watch 会跳过「已受理」文案
  pendingSys.value = "";
  const r = await awaitOpResult(() => state.value, opId, timeoutMs);
  if (r.status === "timeout") return "";
  if (!r.ok) return r.error ? `失败：${r.error}` : "";
  return String(r.response || "");
}

/**
 * ★ 发命令并等后端回执（response 文本），超时返回 ""。
 *   runSysCmd 是「发射后不管」，锻造/购买需要知道后端到底成功没有
 *   （金钱不足、原物品不在背包…只有后端知道），所以这里要等。
 *
 * ★ 2026-12-10 修「连续两条同文案命令收不到回执」：
 *   原判据是「轮询 state.response，等它变非空/变样」。但回执只在宿主推送的
 *   那一瞬间存在（下一个 tick 就被清空），且连续两条命令回执文案完全相同
 *   （如连打两辆车都回「支付 20 金」）时文本前后相等 → 永远等不到。
 *   实测：第二次宿主已扣款、前端判「支付失败（宿主无回执）」→ 金币扣了车没了。
 *   现判据：**回执序号**（bridge 推送入口累加，每条推送必计一次）——
 *   记下发送时的序号，序号变大即说明收到了新回执，与文案无关、也不会漏。
 */
function sendSysCmdAwait(action: string, params: Record<string, any> = {}, timeoutMs = 8000): Promise<string> {
  // ★ 2026-12-14：**受理型命令**（慢命令两段式）适配——
  //   受理型命令的即时回执是「已受理：xxx」，真实结论稍后写进 state.pendingOps[opId]。
  //   这里按回执文案**自动识别**并转成「按 opId 等结果」，
  //   调用方（TradePanel 送礼、任务追问…）无需各自改造。
  //   opId 由前端自带（宿主沿用）→ 受理段与结果段能对上。
  const opId = newOpId(action);
  const sendParams = { ...params, opId };
  return new Promise((resolve) => {
    const seqAt = getHostResponseSeq();
    const before = String((state.value as any)?.response || "");
    let sawEmpty = false;
    pendingSys.value = action;
    sendTick(action, sendParams);
    const t0 = Date.now();
    let waitingOp = false;
    // 受理型 → 改等 opId 结果
    const switchToOpWait = (resp: string) => {
      if (waitingOp) return true;
      if (!String(resp || "").startsWith("已受理")) return false;
      waitingOp = true;
      pendingSys.value = "";
      void awaitOpResult(() => state.value, opId, Math.max(timeoutMs, 30000)).then((r) => {
        window.clearInterval(timer);
        resolve(r.ok ? String(r.response || "") : (r.error ? `失败：${r.error}` : ""));
      });
      return true;
    };
    const timer = window.setInterval(() => {
      // ★ 2026-12-30 回执归属：先按自己的 opId 取（bridge 流水，不怕被后面的回执盖掉、
      //   也不怕那瞬间的值已被下一个 tick 清空）。此前只看「回执序号前进」就认账 →
      //   HUD 每 2s 的延迟 ping（还插队）/ 敌方托管的 mob_intent 等并发回执被当成
      //   「本次命令的结果」：实测副本里点「探查（喜帖）」弹窗显示「pong:pmy9wn…」、
      //   点「交谈（守夜人）」显示「mob_intent: 纸扎童 → flank」，真正的描述/对话被顶掉。
      const mine = findHostResponse(opId);
      if (mine != null) {
        if (!switchToOpWait(mine)) {
          window.clearInterval(timer);
          resolve(mine);
        }
        return;
      }
      if (hostEchoesRespOp()) {
        // 宿主已按 opId 回执 → 别的动作的回执不认，只等自己的那条（超时兜底）
        if (Date.now() - t0 > timeoutMs) {
          window.clearInterval(timer);
          resolve("");
        }
        return;
      }
      // ↓ 老宿主 / 桩（回执不带 opId）才走的老口径
      // ★ 主判据：回执序号前进（可靠，不依赖文案/瞬时值）
      if (getHostResponseSeq() > seqAt) {
        const resp = getLastHostResponse() || String((state.value as any)?.response || "") || before;
        if (!switchToOpWait(resp)) {
          window.clearInterval(timer);
          resolve(resp);
        }
        return;
      }
      // 兜底：老口径（文本变化 / 中间出现过空 response）
      const resp = String((state.value as any)?.response || "");
      if (!resp) {
        sawEmpty = true;
      } else if (resp !== before || sawEmpty) {
        if (!switchToOpWait(resp)) {
          window.clearInterval(timer);
          resolve(resp);
        }
        return;
      }
      if (Date.now() - t0 > timeoutMs) {
        window.clearInterval(timer);
        resolve("");
      }
    }, 40);
  });
}

/** 插件回推 response → 显示到面板底栏（仅系统命令触发时才提示） */
watch(
  () => String(((state.value as any)?.response) || ""),
  (resp) => {
    if (!resp) return;
    if (!pendingSys.value) return;
    const act = pendingSys.value;
    pendingSys.value = "";
    // ★ sys_chat 已由 triggerChatSpeak() 直接调 agent 处理，此处不再响应
    if (act === "sys_chat") return;
    // ★ 2026-12-13 受理型命令：回执只是「已受理：xxx」，真实结论走 pendingOps → 不展示
    if (resp.startsWith("已受理")) return;
    sysNotice.value = resp;
    // ★ 睡眠/商城刷新的结果值得跳出面板提醒（睡眠→满血满蓝；商城→货源走没走 agent）
    if (act === "sys_rest" || act === "sys_shop_refresh") showToast(resp);
  }
);

/** 插件下发的传送目标 → 先切图（若目标不在本图），再落点 */
let lastTeleportRev = -1;
watch(
  () => ((state.value as any)?.teleportTarget || null),
  (tp) => {
    if (!tp) return;
    (state.value as any).teleportTarget = null;
    // ★ rev 去重兜底：宿主每个 tick 都回推 state，同一 rev 只允许传送一次，
    //   否则玩家会被反复拉回目标点（表现 = 点完传送被"绑住"）
    const rev = Number(tp?.rev ?? -1);
    if (rev >= 0) {
      if (rev === lastTeleportRev) return;
      lastTeleportRev = rev;
    }
    void applyTeleport(tp);
  },
  { deep: true }
);

/** 传送：先切图（若目标不在本图），再落点 */
async function applyTeleport(tp: any): Promise<void> {
  const target = String(tp?.mapName || "");
  if (target && !sameLevel(target, currentLevelName.value)) {
    // ★ 2026-12-21：副本关卡的地图**只存在副本储存位**（生成型副本不随故事地图包分发）
    //   → 刷新后切到副本关卡前必须先读档注册地图，否则报「关卡 xxx 加载失败（地图文件缺失）」。
    const dc0 = (state.value as any)?.dungeonContext;
    if (dc0 && (target === String(dc0.key || "") || target === String(dc0.levelName || ""))) {
      const rr = await reattachDungeonMap(String(dc0.key || target));
      if (!rr.ok) console.warn("[convoy] 副本地图复原失败：", rr.msg);
    }
    // ★ 切图失败就不要再落点：否则会把玩家坐标写进旧图的坐标空间（越界 / 卡墙）
    const ok = await switchLevel(levelKeyOf(target) || target);
    if (!ok) return;
  }
  const me = (state.value?.entities ?? []).find(e => e.side === "player");
  if (me) {
    // ★ 落点安全化：夹进地图边界 + 吸附出墙/障碍（修复传送落进地图外暗区/墙里）
    const spot = freeEnemySpot(Number(tp?.x) || 0, Number(tp?.y) || 0);
    me.x = spot.x;
    me.y = spot.y;
    // ★ 落点变了 → 任务寻路的 A* 路径必须按新落点重算：
    //   switchLevel 里算路径时玩家还在 settleSpawn，这里再挪一次会让路径起点对不上
    //   （表现：跨图寻路落地后朝反方向走 / 原地打转 / 卡在墙边）
    const mt = input.value.moveTo;
    if (mt) recomputeMoveToPath(Number(mt.x), Number(mt.y));
    if (state.value?.events) state.value.events.push(`[传送] 已传送到 ${tp?.name || "目标位置"}`);
  }
}

/* ----------------- 系统面板事件处理 ----------------- */
function onSysSellItem(item: SysItem, count = 1) {
  sysNotice.value = `卖出 ${item.name} ×${count}`;
  runSysCmd("sys_sell", { name: item.name, count: Math.max(1, Math.floor(count)) });
}

function onSysUseItem(item: SysItem) {
  sysNotice.value = `使用 ${item.name}`;
  runSysCmd("sys_use_item", { name: item.name });
}

function onSysSort(from: number, to: number) {
  const names = sysBagItems.value.map(it => it.name);
  if (from < 0 || from >= names.length || to < 0 || to >= names.length) return;
  const [moved] = names.splice(from, 1);
  names.splice(to, 0, moved);
  sysNotice.value = "背包顺序已更新";
  runSysCmd("sys_sort", { order: names });
}

function onSysSortAuto() {
  const names = sysBagItems.value.map(it => it.name).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  sysNotice.value = "背包已按名称排序";
  runSysCmd("sys_sort", { kind: "item", order: names });
}

/** ★ 背包 / 技能「上移 / 下移一位」：与拖拽排序同一个 sys_sort 通道，
 *  提交完整顺序数组；技能顺序会同步到 HUD 技能栏（快捷栏）。 */
function moveSysOrder(kind: "item" | "skill", i: number, dir: number) {
  const names = kind === "item"
    ? sysBagItems.value.map(it => it.name)
    : sysSkills.value.map(s => s.name);
  const to = i + dir;
  if (i < 0 || i >= names.length || to < 0 || to >= names.length) return;
  const [moved] = names.splice(i, 1);
  names.splice(to, 0, moved);
  sysNotice.value = kind === "item" ? "背包顺序已更新" : "技能顺序已更新（快捷栏同步）";
  runSysCmd("sys_sort", { kind, order: names });
}
function onSysMoveItem(i: number, dir: number) { moveSysOrder("item", i, dir); }
function onSysMoveSkill(i: number, dir: number) { moveSysOrder("skill", i, dir); }

function onSysRingMove(name: string, to: string) {
  runSysCmd("sys_ring_move", { kind: "item", name, to: to === "bag" ? "bag" : "ring", count: 1 });
}

function onSysRingSkillMove(name: string, to: string) {
  runSysCmd("sys_ring_move", { kind: "skill", name, to: to === "bag" ? "bag" : "ring", count: 1 });
}

function onSysShopRefresh() {
  sysNotice.value = "正在刷新货源…";
  void runSysCmdAsync("sys_shop_refresh", {}, 40000).then((r) => { if (r) showToast(r); });
}

/** ★ game.md 商城：商城agent 按钮——主动调用商城 agent（故事动态参数 + 常驻世界书 → 物资类别） */
function onSysShopAgent() {
  sysNotice.value = "商城 agent 正在读取故事动态数据与世界书条目…";
  void runSysCmdAsync("sys_shop_refresh", { agent: true }, 40000).then((r) => { if (r) showToast(r); });
}

async function onSysBuyItem(good: SysGood, count = 1): Promise<void> {
  const n = Math.max(1, Math.floor(count));
  const cost = Math.round(Number(good.price) || 0) * n;
  const before = sysGold.value;
  if (before < cost) {
    await evNoticeOpen({
      title: "💰 金钱不足",
      detail: `「${good.name}」×${n} 需要 ${cost} 金，你身上只有 ${before} 金。`,
    });
    return;
  }
  sysNotice.value = `购买 ${good.name} ×${n}`;
  // ★ 把商品对象一起带上：地图集自带的货单（data/shop.*.json）只存在于故事包里，
  //   插件后端没有权威副本可查，只能由前端把这一件商品原样回传落账。
  const resp = await sendSysCmdAwait("sys_shop_buy", {
    id: good.id,
    name: good.name,
    count: n,
    good: {
      id: good.id,
      name: good.name,
      price: good.price,
      kind: good.kind,
      rarity: good.rarity,
      heal: good.heal,
      desc: good.desc,
      from: good.from,
      cat: (good as any).cat,
    },
  });
  // 后端明确拒绝（"购买 xxx×1" 是成功文案）
  if (resp && !/^购买/.test(resp)) {
    await evNoticeOpen({ title: "❌ 购买失败", detail: resp });
    return;
  }
  const after = sysGold.value;
  await evNoticeOpen({
    title: "✅ 购买成功",
    detail: [
      `获得「${good.name}」×${n}`,
      `花费 ${cost} 金`,
      after !== before ? `余额 ${after} 金` : "",
      good.desc ? `　${good.desc}` : "",
    ].filter((x) => x !== "").join("\n"),
  });
}

function onSysUseSkill(skill: SysSkill) {
  sysNotice.value = `使用技能 ${skill.name}`;
  runSysCmd("sys_use_skill", { index: skill.index, name: skill.name });
}

/** game.md 技能修改：参数保存到 t_plugin_session_data（entry 侧 skillMeta + 参数卡技能名列表） */
function onSysEditSkill(p: any) {
  if (!p || p.index < 0) return;
  sysNotice.value = `修改技能 ${p.name || ""}`;
  runSysCmd("sys_skill_edit", p);
}

/** 系统面板-技能页签：卖出技能（统一价 5 金） */
function onSysSellSkill(_s: any, idx: number) {
  if (idx < 0) return;
  sysNotice.value = `卖出技能（+5 金）`;
  runSysCmd("sys_skill_sell", { index: idx });
}

/* ============================================================
   ★ 实体形象弹窗（系统 → 角色 → 形象）
   ============================================================ */
const showAppearanceModal = ref(false);
const appearanceTarget = ref<string>("PLAYER");
const appearanceTargets = computed<any[]>(() => {
  const out: any[] = [];
  const me = sysPlayerRole.value;
  if (me) out.push({ id: me.id || "PLAYER", name: me.name || "用户", avatarPath: me.avatarPath, isPlayer: true });
  for (const c of sysNpcCards.value || []) {
    if (!c || !c.id) continue;
    out.push({ id: c.id, name: c.name || c.id, avatarPath: c.avatarPath });
  }
  return out;
});
/** ★ 共享图库按用途分区（2026-12-12 修「入侵种我的生成看到的是角色形象」，
 *   同日再修「载具弹窗看到角色/NPC 的图」）：
 *   source=npc_ai / npc_program = 实体侧形象（入侵种/扩充/新鲜实体）
 *   source=ai / upload           = 角色侧形象（角色头像）
 *   source=veh_ai                = 载具侧形象（重铸/图纸生图）
 *   三边各自只看自己的那一份——正向白名单，不再用「排除法」
 *   （排除法会把新加的 veh_ai 漏进角色侧，正是这次串味的根因）。 */
const isNpcSideSprite = (g: any): boolean => {
  const s = String(g?.source || "");
  return s === "npc_ai" || s === "npc_program";
};
/** 角色侧来源白名单 */
const ROLE_SPRITE_SOURCES = ["ai", "upload"];
const appearanceGallery = computed(() => {
  const all = Array.isArray((state.value as any)?.spriteGallery) ? (state.value as any).spriteGallery : [];
  return all.filter((g: any) => ROLE_SPRITE_SOURCES.includes(String(g?.source || "")));
});
/** ★ v0.7.29 实体侧条目的**用途**（dungeon=副本物件｜npc=NPC 面板｜invasion=入侵种）：
 *  条目自带 use 优先；legacy 旧条目没有 use → 按 id 前缀兜底
 *  （sp_fresh_* 必是入侵种链产物；其余 untagged 当作 NPC 面板的）。
 *  依据：实体形象弹窗.md「不同的实体用途显示各自的『我的生成』」。 */
const spriteUseOf = (g: any): string => {
  const u = String(g?.use || "").trim();
  if (u) return u;
  return String(g?.id || "").startsWith("sp_fresh_") ? "invasion" : "npc";
};
/** 实体侧形象图库（给 NPC 面板「我的生成」；面板内部再按 普通扩充/入侵种 分） */
const npcSpriteGallery = computed(() => {
  const all = Array.isArray((state.value as any)?.spriteGallery) ? (state.value as any).spriteGallery : [];
  return all.filter((g: any) => isNpcSideSprite(g));
});
/** ★ 副本物件面板的「我的生成」（v0.7.29 按用途分区）：只显示 use=dungeon 的实体侧条目。
 *  之前副本面板直接用全量实体侧图库 → NPC 面板/入侵种生成的怪图全混进来
 *  （用户 2026-12-20 报「是不是加载了别的用途的形象了？」——就是）。 */
const dungeonSpriteGallery = computed(() => {
  const all = Array.isArray((state.value as any)?.spriteGallery) ? (state.value as any).spriteGallery : [];
  return all.filter((g: any) => isNpcSideSprite(g) && spriteUseOf(g) === "dungeon");
});
/** ★ 2026-12-12 载具侧形象图库（给「重铸形象」弹窗的「我的生成」页签）：
 *  只显示 source=veh_ai 的条目（载具重铸/图纸生图的产物）——
 *  角色形象（ai/upload）与 NPC 实体形象（npc_ai/npc_program）都不该出现在载具弹窗里。 */
const vehSpriteGallery = computed(() => {
  const all = Array.isArray((state.value as any)?.spriteGallery) ? (state.value as any).spriteGallery : [];
  return all.filter((g: any) => String(g?.source || "") === "veh_ai");
});
const appearanceBinds = computed<Record<string, { image: string; prompt?: string; source?: string; createdAt?: number }>>(() => { const b = (state.value as any)?.spriteBinds; return (b && typeof b === "object") ? b : {}; });
const appearanceGen = computed(() => (state.value as any)?.spriteGen || null);
/** ★ 2026-12-27 副本形象「纯色键抠图」的落库链路（最终版；通道全部走每拍必达的 state/tick）：
 *  真因（逐层实测定位，四个坑叠在一起）：
 *   ① 前端**读**后端写的 sprite 资产要走宿主 pluginData 代理（postMessage tf_plugin_data），
 *      在 dev-host 桩下不回执/超时 → 前端自己拉原图再抠，永远读不到；
 *   ② 前端**直写** pluginData（载具链 cutVehicleSpriteMagenta 的做法）同样写不回去；
 *   ③ sys_sprite_generate 是**受理型**（两段式）：真结果落 pendingOps[opId]，
 *      而 opId 由宿主生成、**不沿用前端带的** → 前端按自己的 opId 等不到；
 *      顶层 response 在受理型下只有一句「已受理」，带不动原图；
 *      pendingOps 长期驻留 state，60KB 级 base64 放进去会每拍拖垮推送。
 *  现在的链路（稳定）：
 *   ① 后端生成（chroma 模式）把品红底原图挂到图库条目的 pendingCut 字段 → 随 state 推送；
 *   ② 前端看到条目有 pendingCut → 色键（keyOutMagenta 保分辨率）→ 回传 sys_sprite_asset_replace，
 *      后端 putSpriteAsset 覆盖同名资产（图库条目与所有引用处一起透明）；
 *   ③ 前端再发 sys_sprite_pending_cut_clear 把一次性原图抹掉（state 不再每拍带大图）；
 *   ④ 前端把抠后图塞进本地缓存 + bump 刷新信号 → 面板立刻显示抠后版本。
 *  去重：同一条目只处理一次（state 每拍都会重复推同一个条目）。 */
const lastCutDungeonSpriteId = ref("");
/** 看门狗：条目上的 pendingCut 若迟迟没人消费（前端异常/旧版本），兜底请求后端清掉，
 *  免得 state 每拍背着 60KB base64 拖慢整个对局。 */
function armPendingCutWatchdog(): void {
  window.setTimeout(() => {
    const gal = Array.isArray((state.value as any)?.spriteGallery) ? (state.value as any).spriteGallery : [];
    for (const g of gal as any[]) {
      if ((g as any)?.pendingCut && String((g as any).id || "") !== lastCutDungeonSpriteId.value) {
        sendTick("sys_sprite_pending_cut_clear", { id: String((g as any).id || "") });
      }
    }
  }, 120000);
}
/** 处理带 pendingCut 的图库条目：色键 → 回传覆盖资产 → 清一次性原图 → 刷新显示 */
async function handlePendingCutEntry(entry: any): Promise<void> {
  const aid = String(entry?.id || "");
  const raw = String(entry?.pendingCut || "");
  if (!aid || !raw.startsWith("data:")) return;
  if (aid === lastCutDungeonSpriteId.value) return;
  lastCutDungeonSpriteId.value = aid;
  try {
    const cut = await cutMagentaDataUrl(raw);
    if (!cut) {
      showToast("⚠ 纯色键抠图未生效：这张图里检不到品红底（模型没按要求画纯品红底）。可重试，或改用「后端抠图」。", 6000);
      sendTick("sys_sprite_pending_cut_clear", { id: aid });
      return;
    }
    // 回传后端覆盖同名资产（持久化；前端直写 pluginData 通道不可靠）
    sendTick("sys_sprite_asset_replace", { id: aid, image: cut });
    // 抹掉一次性原图（state 不再每拍背大图）
    sendTick("sys_sprite_pending_cut_clear", { id: aid });
    // 本地缓存 + 刷新信号 → 面板立刻显示抠后版本
    setSpriteAssetCache(aid, cut);
    bumpSpriteAssetRev();
  } catch { /* 抠图失败不阻断：图库里保留原图 */ }
}
/** ★ 取回一张 sprite 资产的 dataURL（后端读，可靠通道）。
 *  不用 runSysCmdWithReply：它的判据是「回执序号前进」，而 ping 回执（pong:）也占序号，
 *  容易抓到 ping 文本而不是图片 → 这里直接订阅 response，等「以 data: 开头」的那一条。 */
function fetchSpriteAssetData(id: string, timeoutMs = 15000): Promise<string> {
  return new Promise((resolve) => {
    let done = false;
    let un: (() => void) | null = null;
    const finish = (v: string) => {
      if (done) return;
      done = true;
      try { un?.(); } catch { /* ignore */ }
      window.clearTimeout(timer);
      resolve(v);
    };
    const timer = window.setTimeout(() => finish(""), timeoutMs);
    un = onHostState((d: any) => {
      const r = String(d?.response || "");
      if (r.startsWith("data:")) finish(r);
    });
    sendTick("sys_sprite_asset_fetch", { id });
  });
}
/** 图库变化 → 找带 pendingCut 的条目做色键抠图（chroma 模式） */
watch(
  () => (Array.isArray((state.value as any)?.spriteGallery) ? (state.value as any).spriteGallery : []),
  (gal) => {
    for (const g of gal as any[]) {
      if (g?.pendingCut) { void handlePendingCutEntry(g); }
    }
  }
);
armPendingCutWatchdog();

/** ★ 2026-12-27 副本图库「品红底补抠」：弹窗打开时扫一遍图库，把**含品红底**的条目抠透明。
 *  为什么需要（用户实测反馈「生成了纯色背景但是没有扣掉」）：
 *   ① 历史条目生成于旧运行时（没有自动抠图链路）→ 永远带着品红底；
 *   ② 新链路的任一环失败（模型没画品红 / 回传被拒）→ 也不会有兜底。
 *  做法：后端取资产（sys_sprite_asset_fetch，后端 pluginData 通道可靠）→ 本地色键
 *   （cutMagentaDataUrl 自带「有没有品红」的内容门控，没有品红就返回空、不动图）
 *   → 回传 sys_sprite_asset_replace 覆盖同名资产（图库条目与所有已绑定实体一起透明）
 *   → 本地缓存 + 刷新信号 → 面板立刻显示抠后版本。
 *  限制：一次最多处理 4 条（每条 1MB 级资产，取图+色键要时间），串行避免回执互相干扰。 */
const galleryRepairBusy = ref(false);
const repairedGalleryIds = new Set<string>();
async function repairDungeonGalleryMagenta(): Promise<void> {
  if (galleryRepairBusy.value) return;
  galleryRepairBusy.value = true;
  try {
    const gal = Array.isArray((state.value as any)?.spriteGallery) ? (state.value as any).spriteGallery : [];
    const targets = (gal as any[])
      .filter((g) => isNpcSideSprite(g) && spriteUseOf(g) === "dungeon")
      .slice(0, 4);
    for (const g of targets) {
      const aid = String(g?.id || "");
      const ref = String(g?.image || "");
      if (!aid || !ref.startsWith("asset:")) continue;
      if (repairedGalleryIds.has(aid)) continue;
      repairedGalleryIds.add(aid);
      try {
        const raw = String((await fetchSpriteAssetData(aid)) || "");
        if (!raw.startsWith("data:")) continue;
        const cut = await cutMagentaDataUrl(raw);   // 无品红 → 返回 ""（不动图）
        if (!cut) continue;
        sendTick("sys_sprite_asset_replace", { id: aid, image: cut });
        setSpriteAssetCache(aid, cut);
        bumpSpriteAssetRev();
      } catch { /* 单条失败不阻断其余 */ }
    }
  } finally {
    galleryRepairBusy.value = false;
  }
}
/** 副本实体形象弹窗打开 → 触发一次图库品红底补抠 */
watch(dungeonAppearanceOpen, (open) => {
  if (open) window.setTimeout(() => { void repairDungeonGalleryMagenta(); }, 400);
});
// ★ 调试入口：控制台可手动触发一次图库品红底补抠（window.__repairDungeonGallery()）
(window as any).__repairDungeonGallery = () => { void repairDungeonGalleryMagenta(); };
/** ★ 抠图覆盖结果播报（后端写在 state.spriteCutNote）：失败时**明确告诉用户**，
 *  不再出现「生成了纯色背景但是没有扣掉」却毫无提示的情况。 */
watch(
  () => (state.value as any)?.spriteCutNote || null,
  (note: any) => {
    if (!note || note.ok) return;
    if (note.__seen) return;
    note.__seen = true;
    showToast("⚠ 抠图结果没能写回：" + String(note.msg || "覆盖失败") + "。可重试，或改用「后端抠图」。", 6000);
  },
  { deep: true }
);

function onOpenAppearance(c: any) {
  const id = c && c.id ? c.id : "PLAYER";
  appearanceTarget.value = id;
  showAppearanceModal.value = true;
}
function onAppearancePickTarget(id: string) {
  if (id) appearanceTarget.value = id;
}
function onAppearanceBind(target: string, image: string, meta?: { source?: string; prompt?: string; createdAt?: number; spriteId?: string }) {
  if (!image) return;
  const key = appearanceTargets.value.find((t) => t.id === target) ? target : "PLAYER";
  sysNotice.value = "正在更换形象…";
  // ★ 资产外置：spriteId（图库条目 id）优先——后端按它解析资产引用，兼容旧 image 参数
  runSysCmd("sys_sprite_bind", { target: key, image, spriteId: meta?.spriteId, source: meta?.source, prompt: meta?.prompt, createdAt: meta?.createdAt });
}
function onAppearanceUploadBind(target: string, dataUrl: string) {
  if (!dataUrl) return;
  const key = appearanceTargets.value.find((t) => t.id === target) ? target : "PLAYER";
  sysNotice.value = "正在上传并绑定…";
  runSysCmd("sys_sprite_upload", { target: key, image: dataUrl });
}
function onAppearanceUnbind(target: string) {
  sysNotice.value = "正在恢复原始形象…";
  runSysCmd("sys_sprite_unbind", { target });
}
function onAppearanceGenerate(prompt: string, refs: string[], opts?: { programmatic?: boolean; source?: string; kind?: "" | "bio" | "nonbio"; use?: string; mattingMode?: string }) {
  // ★ 2026-12-19：按面板用途把生成结果落进**对应分区的图库**
  //   （角色侧 ai / 实体侧 npc_ai / 载具侧 veh_ai）—— 否则副本物件的面板生成的图
  //   落进角色侧图库，副本面板的「我的生成」根本看不见（用户选了半截发现没法选）。
  const src = String(opts?.source || "");
  // ★ v0.7.26：形象类型（生物 / 非生物）—— 非生物走**物件版**系统提示词
  //   （原来只有角色通道，提示词写死「全身照有头身脚」→ 给「广告贴纸」生成贴纸会**画出一个人**）。
  //   前端不选就传空串 → 宿主按提示词关键词自动推断。
  const kd = String(opts?.kind || "");
  // ★ v0.7.29：实体侧用途（dungeon/npc/invasion）随生成落库，「我的生成」按用途分区
  const use = String(opts?.use || "");
  // ★ 2026-12-27：抠图方式（backend=宿主分离模型 / chroma=纯品红底+前端色键），仅副本实例传
  const mm = String(opts?.mattingMode || "");
  if (opts && opts.programmatic) {
    sysNotice.value = "正在程序生成形象…";
    runSysCmd("sys_sprite_generate", { prompt, refImages: refs, programmatic: true, source: src, kind: kd, use });
    return;
  }
  sysNotice.value = "正在生成形象…";
  // ★ 2026-12-27：抠图方式随生成下发；宿主侧 chroma → 不做背景分离（matting:false），
  //   改由提示词要求纯品红底 + 前端色键（前端链路见 handlePendingCutEntry）。
  //   注意：sys_sprite_generate 是受理型（两段式），结果走 state.pendingOps —— 前端不自己等 opId
  //   （宿主生成的 opId 不沿用前端带的），而是等图库条目上的 pendingCut 字段。
  runSysCmd("sys_sprite_generate", { prompt, refImages: refs, source: src, kind: kd, use, mattingMode: mm });
}
/** ★ 2026-12-12 按用途分区删除/清空：角色侧只碰 source=ai/upload 的条目，
 *  绝不误删 NPC 实体形象（npc_ai/npc_program）或载具形象（veh_ai）。
 *  后端 sys_sprite_gallery_del 收到不匹配的 sources 会拒绝删除并回报原因。 */
function onAppearanceDelete(id: string) {
  sysNotice.value = "正在删除形象…";
  runSysCmd("sys_sprite_gallery_del", { id, sources: ["ai", "upload"] });
}
/** ★ 2026-12-19：副本实体侧的删除 / 清空（分区 = 实体侧 npc_ai / npc_program）。
 *   副本面板的「我的生成」显示的就是实体侧图库，用角色侧 sources 删 → 宿主按分区保护拒绝 → 点了没反应。 */
function onDungeonAppearanceDelete(id: string) {
  sysNotice.value = "正在删除形象…";
  runSysCmd("sys_sprite_gallery_del", { id, sources: ["npc_ai", "npc_program"] });
}
function onDungeonAppearanceClear() {
  sysNotice.value = "正在清空形象…";
  runSysCmd("sys_sprite_gallery_clear", { sources: ["npc_ai", "npc_program"] });
}
function onAppearanceClear() {
  sysNotice.value = "正在清空形象…";
  runSysCmd("sys_sprite_gallery_clear", { sources: ["ai", "upload"] });
}
/** 图库形象左右翻转：新图由弹窗 canvas 生成，后端替换条目并同步引用它的绑定 */
function onAppearanceFlip(id: string, image: string) {
  if (!id || !image) return;
  sysNotice.value = "正在翻转形象…";
  runSysCmd("sys_sprite_flip", { id, image });
}

/** game.md 物品修改：参数保存到 t_plugin_session_data（entry 侧 itemMeta + 参数卡物品名列表） */
function onSysEditItem(p: any) {
  if (!p || p.index < 0) return;
  sysNotice.value = `修改物品 ${p.name || ""}`;
  runSysCmd("sys_item_edit", p);
}

/** ★ 2026-12-12 载具参数卡-背包：货舱物品属性编辑。
 *  不走 sys_item_edit（它要求物品在玩家背包里定位，货舱物品不在，且会误改背包 items 列表）——
 *  走专用 sys_item_meta_edit：宿主按 name 直接覆盖全局 itemMeta（不动背包、不要求在背包）。 */
function onVehEditItem(name: string, patch: Record<string, any>) {
  if (!name) return;
  sysNotice.value = `修改载具物品 ${name}`;
  void runSysCmd("sys_item_meta_edit", { name, patch });
  // 本地镜像即时合并（等宿主 tick 回包前的乐观更新，字段口径同宿主 ItemMeta）
  const st = state.value as any;
  if (st) {
    st.itemMeta = { ...(st.itemMeta || {}) };
    st.itemMeta[String(patch?.name || name)] = { ...(st.itemMeta[name] || {}), ...patch };
  }
}

function onSysTeleport(card: SysRole) {
  // game.md 传送到角色身边：仅排除用户自己，敌对角色也允许传送
  if (!card || card.side === "player") return;
  sysNotice.value = card.onMap === false ? `${card.name} 未上场，将生成到可活动区域后传送` : `传送到 ${card.name} 身边`;
  runSysCmd("sys_teleport", { roleId: card.id });
}

function onSysTravel(mapName: string) {
  // ★ 用 sameLevel 判同图：任务/地图面板给的可能分别是 slug、英文名、中文名，
  //   直接比字符串会把「已经在桑镇却传桑镇」当成跨图（或反之漏判）
  if (!mapName || sameLevel(mapName, currentLevelName.value)) return;
  sysNotice.value = `传送至 ${mapName}`;
  runSysCmd("sys_travel", { mapName: levelKeyOf(mapName) || mapName });
}

function onSysFollow(id: string, on: boolean) {
  sysNotice.value = on ? "已加入队伍" : "已离开队伍";
  // ★ 2026-12-14：带上本地权威位姿（宿主侧 player 镜像可能滞后 → 队友会朝旧位置跑）
  runSysCmd("sys_party", { roleId: id, follow: !!on, player: lastLocalPose ? { ...lastLocalPose } : undefined });
  scheduleAllyPositionsSave();
}

/**
 * ★ 2026-12-14：用户**显式取消** AI 托管的角色 id（本次页面会话内）。
 *   自愈逻辑（卡片说托管中而前端没开 → 自动补开）**不得**把用户刚取消的角色又拉起来：
 *   取消 → 服务端名单清空 → 但卡片在下一次重建前仍显示勾选 → 自愈看到「卡片托管中、
 *   前端没开」→ 又 enableAI + _mark_managed → 取消彻底失效
 *   （用户 2026-12-14 实测：「AI 托管这个勾选也无法取消」）。
 */
const aiUserDisabledIds = new Set<string>();

/**
 * ★ 2026-12-21：按 originRoleId 找**当前**的客人实体（被邀请进空间副本的旁观者）。
 *   注意取**最后一个**：同一角色可能残留多个 spaceguest_*（刷新/复原会重新落地），
 *   取第一个会拿到**旧**实体 → AI 托管开在旧实体上 → 当前客人站着不动。
 */
function findGuestEntity(s: any, roleId: string): any | null {
  const list = ((s?.entities || []) as any[]).filter(
    (x: any) => String(x?.originRoleId || "") === String(roleId),
  );
  return list.length ? list[list.length - 1] : null;
}

/* ★ AI 托管 toggle：启用/关闭角色的 AI 控制 */
function onSysAIToggle(id: string, on: boolean) {
  console.info(`[ai] onSysAIToggle 触发: id=${id}, on=${on}`);
  if (!id) return;
  // 找到对应的实体（先在 entities，再在 npcCards）
  let ent: any = state.value?.entities?.find((e: any) => e.id === id);
  // ★ 2026-12-18（用户实测：邀请客人进空间副本后勾「AI 托管」，客人站着不动）：
  //   被邀请的客人在场上的实体 id 是 spaceguest_<roleId>_<ts>，**不等于角色 id**。
  //   这里必须**先**按 originRoleId 命中场上那个客人，
  //   否则会退到下面的 npcCards 伪造一个 id=角色的假实体 → AI 托管建在假实体上，
  //   发出去的 ai_command 用角色 id → 宿主「实体不在场上」→ 客人永远不动。
  if (!ent) {
    ent = findGuestEntity(state.value as any, String(id));
  }
  if (!ent) {
    const npcCards = ((state.value as any)?.npcCards || []) as any[];
    const card = npcCards.find((c: any) => String(c?.id) === id);
    if (card) {
      ent = {
        id: card.id,
        name: card.name,
        // ★ 2026-12-13 敌对托管：阵营取卡片真实值（写死 ally 会让敌对角色被当成友方托管）
        side: String(card.side || "ally"),
        x: 0, y: 0,
        hp: card.hp || 50, maxHp: card.maxHp || 50,
        mp: card.mp || 30, maxMp: card.maxMp || 30,
        level: card.level || 1,
        atk: 10, def: 5,
        alive: true,
        mapName: card.mapName || currentLevelName.value,
      };
    }
  }
  if (on) {
    // ★ 2026-12-14：用户重新勾选 → 解除「显式取消」抑制（托管可正常恢复）
    aiUserDisabledIds.delete(id);
    // ★ 2026-11-15：先用卡片数据构造临时实体（角色可能不在场 → 没有 entities 条目，
    //   之前直接 return 导致「勾了没反应」）。enableAI 需要 entity 对象来建 aiState。
    if (!ent) {
      // ★ 2026-12-17：被邀请进空间副本的临时实体（spaceguest_*）id ≠ 角色 id →
      //   按 originRoleId 找场上的那个，否则 AI 托管建在假实体上 → 角色不会动。
      //   ★ 2026-12-21：取**最新**那个（同角色可能有多个残留客人实体）。
      ent = findGuestEntity(state.value as any, String(id));
    }
    if (!ent) {
      const card = (((state.value as any)?.npcCards || []) as any[]).find((c: any) => String(c?.id) === id);
      if (card) {
        ent = {
          id: card.id, name: card.name,
          // ★ 2026-12-13 敌对托管：同上，取真实阵营
          side: String(card.side || "ally"),
          x: card.x || 0, y: card.y || 0,
          hp: card.hp || 50, maxHp: card.maxHp || 50,
          mp: card.mp || 30, maxMp: card.maxMp || 30,
          level: card.level || 1, atk: 10, def: 5, alive: true,
          mapName: card.mapName || currentLevelName.value,
        };
      }
    }
    if (ent) {
      // ★ 2026-12-13 敌对托管：敌对角色用敌方性格（敌方指挥官），友方沿用原设定
      enableAI(ent as any, String((ent as any).side) === "enemy" ? "凶悍指挥官型" : "勇敢冲锋型");
      // ★ 通知 entry 设角色级托管标记（让 ally 循环驱动这个 entity）
      runSysCmd("ai_command", { roleId: id, action: "_mark_managed" });
      // ★ 2026-11-15 本地立即回显勾选：卡片 aiManaged 来自服务端（下拍才刷新），
      //   不本地置位的话会出现「勾了 → 面板重开又弹回未勾」的错觉。
      try {
        const cards = ((state.value as any)?.npcCards || []) as any[];
        const card = cards.find((c: any) => String(c?.id) === id);
        if (card) card.aiManaged = true;
      } catch { /* 忽略：下拍服务端会覆盖 */ }
      sysNotice.value = `${ent.name || id} 已启用 AI 托管`;
      console.info(`[ai] 🎯 触发首次决策 for ${ent.name}`, ent);
    } else {
      sysNotice.value = `未找到角色 ${id}`;
    }
  } else {
    // ★ 2026-12-14：记下「用户显式取消」→ 自愈不得再把它拉起来
    aiUserDisabledIds.add(id);
    disableAI(id);
    // 关闭 AI 托管：发 unmanage 清除 _aiMoveTo / _aiAttackTarget / _aiManaged
    // ★ 用 unmanage 而非 stop —— stop 的语义已改为「只停当前动作、保留托管」
    //   （否则目标死亡时 spine 发的 stop 会把托管一起关掉，行为链计划卡住不推进）
    // 不动组队状态 —— 组队跟随是独立功能
    runSysCmd("ai_command", { roleId: id, action: "unmanage" });
    // ★ 本地立即回显取消勾选（同上，避免重开面板又显示勾选）
    try {
      const cards = ((state.value as any)?.npcCards || []) as any[];
      const card = cards.find((c: any) => String(c?.id) === id);
      if (card) card.aiManaged = false;
    } catch { /* 忽略 */ }
    sysNotice.value = `${id} 已关闭 AI 托管`;
  }
}

/* ★ V2 行为链面板（2026-11-15，ai托管V2.md）：打开某角色的行为计划/历史面板 */
const showBehaviorChain = ref(false);
const behaviorChainEntityId = ref("");
const behaviorChainEntityName = ref("");
function onSysAIChain(id: string) {
  if (!id) return;
  const card = (((state.value as any)?.npcCards || []) as any[]).find((c: any) => String(c?.id) === id);
  behaviorChainEntityId.value = String(id);
  behaviorChainEntityName.value = String(card?.name || id);
  // ★ 行为链面板 z-index(10002) 高于系统面板(9997) → 直接浮在系统面板**前面**，
  //   系统面板保持打开（关掉它反而要重新打开才能看角色卡）。
  showBehaviorChain.value = true;
}
const behaviorChainManaged = computed(() => isAIEnabled(behaviorChainEntityId.value));

/** 召唤：把角色召唤到用户旁边（不加入队伍、不跟随，仅传送到身边设为友方） */
function onSysSummon(card: any) {
  sysNotice.value = `正在召唤 ${card.name} 到身边…`;
  // ★ 2026-12-14：带实时位姿（落点用玩家真实位置，别用滞后的宿主镜像）；
  //   同时本地即时回显卡片坐标 —— 卡片坐标由服务端 tick 重建，
  //   不本地回显的话，玩家点了召唤却看不到坐标变化，会以为「没成功」。
  runSysCmd("sys_party", { roleId: card.id, follow: false, summon: true, player: lastLocalPose ? { ...lastLocalPose } : undefined });
  try {
    const cards = ((state.value as any)?.npcCards || []) as any[];
    const c = cards.find((x: any) => String(x?.id) === String(card.id));
    if (c && lastLocalPose) {
      c.x = lastLocalPose.x;
      c.y = lastLocalPose.y;
      c.onMap = true;
    }
  } catch { /* 忽略：下一拍服务端会用真实坐标覆盖 */ }
  scheduleAllyPositionsSave();
}

/* ★ AI 托管配置：落库到 t_plugin_session_data（key = "ai_settings"）
 *   保存即生效 —— aiConfig.saveAISettings 内部会 applyAISettings，
 *   运行时配置立刻改变，下一次 tick 的间隔计算就用新值了。 */
async function onSysAISettingsSave(s: AISettings): Promise<void> {
  try {
    const saved = await saveAISettings(makeAIConfigStore(), s);
    sysAISettings.value = { ...saved };
    sysNotice.value = `AI 配置已保存（非战斗 ${Math.round(saved.idle / 1000)}s / 交战 ${Math.round(saved.engaged / 1000)}s）`;
  } catch (e: any) {
    sysNotice.value = `AI 配置保存失败：${e?.message || e}`;
  }
}

async function onSysAISettingsReset(): Promise<void> {
  const saved = await saveAISettings(makeAIConfigStore(), { ...DEFAULT_AI_SETTINGS });
  sysAISettings.value = { ...saved };
  sysNotice.value = "AI 配置已恢复默认";
}

/** ★ AI 配置的 pluginData 适配器
 *   scope 语义：t_plugin_session_data 的 sessionId 维度。
 *   "all" = 跨会话共享（AI 配置是用户偏好，应该跨会话存活）。
 *   不传 scope 时由宿主决定（dev-host 会用当前故事会话 ID）。
 *
 *   ★ 为什么 AI 配置必须用 "all"：
 *     __STORY_SESSION_ID__ 是在 iframe 加载**之后**才赋值的，
 *     所以 onMounted 阶段读到的 scope 与稍后写入的 scope 可能不同（读写分家），
 *     表现为「保存成功但刷新后丢」。锁死 "all" 就没这个问题。
 */
function makeAIConfigStore() {
  const api = (window as any).__TFAPI__ || toonflowJsApi;
  return {
    get: async (key: string, scope?: string) => {
      try {
        return await api?.pluginData?.get(key, scope);
      } catch {
        return null;
      }
    },
    set: async (key: string, value: unknown, scope?: string) => {
      try {
        await api?.pluginData?.set(key, value, scope);
      } catch (e) {
        console.warn("[ai-config] pluginData.set 失败:", e);
      }
    },
  };
}

/** ★ 启动时加载用户配置（在 AI 开始工作前必须先读，否则用默认间隔跑几轮） */
async function loadUserAISettings(): Promise<void> {
  try {
    const loaded = await loadAISettings(makeAIConfigStore());
    sysAISettings.value = { ...loaded };
    console.info("[ai-config] 启动加载用户配置:", loaded);
  } catch (e) {
    console.warn("[ai-config] 启动加载配置失败:", e);
  }
}

/* ★ 事件系统面板 handlers：走事件引擎自身的 setFlag/delFlag 通道
 *   （而不是直接 toonflowJsApi.pluginData.set）——否则事件引擎的会话内 flag 缓存
 *   会与库里的值不一致，面板刚写的 flag 要等切图/重载才生效。 */
async function onSysSetFlag(key: string, value: unknown): Promise<void> {
  try {
    await setEventFlag(key, value);
    sysEventFlags.value = { ...(sysEventFlags.value || {}), [key]: value };
    sysNotice.value = `flag ${key} = ${JSON.stringify(value)}`;
  } catch (e: any) {
    sysNotice.value = `flag 写失败：${e?.message || e}`;
  }
}
async function onSysDelFlag(key: string): Promise<void> {
  try {
    await delEventFlag(key);
    const next = { ...(sysEventFlags.value || {}) };
    delete next[key];
    sysEventFlags.value = next;
    sysNotice.value = `已删 flag ${key}`;
  } catch (e: any) {
    sysNotice.value = `flag 删失败：${e?.message || e}`;
  }
}
async function onSysFireEvent(evId: string): Promise<void> {
  const ok = await fireEventManually(evId);
  sysNotice.value = ok ? `已手动 fire ${evId}` : `事件 ${evId} 未找到`;
}
async function onSysReloadEvents(): Promise<void> {
  const f = levelNameToFileSafe(currentLevelName.value);
  if (f) await loadMapEvents(f);
  // ★ 重载事件同时强制重读 flags：后端（任务完成）刚写的进度 flag 才能立刻参与判定
  const fv = await reloadFlags();
  sysEventFlags.value = fv || {};
  // 强制刷新面板响应
  sysEventDefs.value = getLoadedEvents();
  sysNotice.value = `已重载 ${f || currentLevelName.value} 的事件`;
}

/** 保存所有已上场 ally 的位置信息到 t_plugin_session_data */
function saveAllyPositionsToSession() {
  const s = state.value;
  if (!s) return;
  const me = s.entities.find((e) => e.side === "player");
  const positions: Record<string, { mapName: string; x: number; y: number }> = {};
  const collect = (e: any, fallbackMap: string) => {
    if (!e || !e.id || String(e.id) === String(me?.id)) return;
    positions[String(e.id)] = {
      mapName: e.mapName || fallbackMap || "",
      x: e.x,
      y: e.y,
    };
  };
  // 当前图实体
  (s.entities || []).filter((e) => e.side === "ally").forEach((e: any) => collect(e, s.levelName || ""));
  // ★ v111：驻留在其它地图的角色（s.parked）也要落库，否则离图后位置丢失
  const parked = (s as any).parked && typeof (s as any).parked === "object" ? (s as any).parked : {};
  Object.keys(parked).forEach((k) => {
    (Array.isArray(parked[k]) ? parked[k] : []).forEach((e: any) => collect(e, k));
  });
  toonflowJsApi.pluginData
    .set("ally_positions", positions)
    .then(() => console.info("[field-survival] ally_positions 已存 t_plugin_session_data"))
    .catch((e) => console.warn("[field-survival] 存 ally_positions 失败:", e));
}

watch(showSystemPanel, (on) => {
  if (on) {
    sysNotice.value = "";
    reportLevels();
  } else {
    // ★ 通信(短信)：面板关掉 → 通信 tab 不可见了
    //   → 清掉视图态，之后 AI 发来的消息要标未读（角标重新亮起来）
    smsView.activeTab = "";
  }
});

/** debug 面板选中的实体（用于在 canvas 上画高亮框）*/
const selectedEntityId = ref<string | null>(null);
function onSelectEntity(e: Entity | null) {
  selectedEntityId.value = e?.id || null;
}

/**
 * 🔄 横竖屏切换：false=横屏(960×372), true=竖屏(旋转90°用372×960显示)
 * */
const isRotated = ref(false);
/**
 * 屏幕元素是否旋转90 度
 */
const  isStageRotateOn =ref(false);

/** 地图主题（开局后从 state.map 取；也演示 toonflowJsApi 从插件数据表读 map_data） */
const mapTheme = ref("");
const mapZones = computed(() => resolvedZones());
const mapSourceLabel = computed(() => {
  const s = state.value?.mapSource;
  return s === "agent" ? "AI 地图" : s === "stored" ? "缓存地图" : s === "fallback" ? "默认地图" : "";
});
/** ★ 当前关卡野怪等级范围（null = 无野怪，[min, max] = 等级区间）
 *  ★ 2026-11-16 修复：只数真敌怪（camp=hostile）——此前把中立练习假人（大罗宗外门
 *    演武场 stand/duel 假人）也算进「🐾 N只」，城镇明明无敌怪却显示 4 只（用户误以为
 *    野怪没刷出来）。等级区间同样从敌怪算（不再用含假人 0 级的 cfg.mobLevelRange）。 */
const hostileMapMobs = computed(() =>
  ((mapCfg.value?.mobs ?? []) as Array<any>).filter((m) => (m?.camp || "hostile") === "hostile"),
);
const mapMobLevelRange = computed<[number, number] | null>(() => {
  const mobs = hostileMapMobs.value;
  if (!mobs.length) return null;
  return mobs.reduce<[number, number]>((acc, m) => {
    const lv = Number(m?.level) || 1;
    return [Math.min(acc[0], lv), Math.max(acc[1], lv)];
  }, [Infinity, -Infinity]);
});
/** ★ 当前关卡野怪数量（中立假人不计入） */
const mapMobCount = computed(() => hostileMapMobs.value.length);

/* ---------------- 选人 ---------------- */
// ★ v6：reactive 数组（不是 ref）—— template 自动 unwrap ref 经常让我们传错对象，
//   改用 reactive 数组：template 拿到的就是数组本身，toggle 直接 push/splice 天然响应式
const participants = reactive<string[]>([]);
const spectators = reactive<string[]>([]);
const enemies = reactive<string[]>([]);

// 头像缓存（entityId -> HTMLImageElement）
const avatarCache = new Map<string, HTMLImageElement>();

function loadAvatar(avatarPath: string): HTMLImageElement {
  const cached = avatarCache.get(avatarPath);
  if (cached) return cached;
  const img = new Image();
  // ★ 头像路径解析：
  //   http(s) → 完整 URL（AI 故事角色头像）
  //   data:   → 直接内联（用户 AI 生成 / 上传的形象）
  //   ./ 开头 → 插件自身资源（走 assetUrl：dev=Vite，prod=data URL）
  //   / 开头 → 宿主站内资源（补 origin）
  //   其他    → 当作相对路径走 assetUrl
  if (avatarPath.startsWith("http") || avatarPath.startsWith("data:") || avatarPath.startsWith("blob:")) {
    img.src = avatarPath;
  } else if (avatarPath.startsWith("./")) {
    img.src = assetUrl(avatarPath.slice(2));
  } else if (avatarPath.startsWith("/")) {
    img.src = location.origin + avatarPath;
  } else {
    img.src = assetUrl(avatarPath);
  }
  avatarCache.set(avatarPath, img);
  return img;
}

function getEntityAvatar(e: Entity): HTMLImageElement | undefined {
  // 优先用 entity 上的 avatarPath
  if (e.avatarPath) return loadAvatar(e.avatarPath);
  // 否则从 roles 里找
  let role = roles.value.find((r) => r.id === e.id);
  // ★ 2026-12-29：与 entityAvatarPath 对齐——被邀请进空间副本的客人实体 id =
  //   spaceguest_<roleId>_<ts>，按 id 找不到角色。此前只这里漏了 originRoleId 回找：
  //   entityAvatarPath 判「有头像」→ 走 drawImage 分支，但本函数返回 undefined
  //   → 头顶圆圈画不出正确头像（渲染用的是这个函数的返回值）。
  if (!role?.avatarPath && (e as any).originRoleId) {
    role = roles.value.find((r) => r.id === (e as any).originRoleId);
  }
  if (role?.avatarPath) return loadAvatar(role.avatarPath);
  return undefined;
}

/** 取实体的头像路径（与 getEntityAvatar 同源，供动图解码使用） */
function entityAvatarPath(e: Entity): string | undefined {
  if (e.avatarPath) return e.avatarPath;
  let role = roles.value.find((r) => r.id === e.id);
  // ★ 2026-12-18：被邀请进空间副本的客人实体 id = spaceguest_<roleId>_<ts>，
  //   按 id 找不到角色 → 头顶就没有头像（用户需求：故事角色头上要有头像）。
  //   用 originRoleId 回找原角色 → 头像自然就有了。
  if (!role && (e as any).originRoleId) {
    role = roles.value.find((r) => r.id === (e as any).originRoleId);
  }
  return role?.avatarPath || undefined;
}

/** 与 loadAvatar 完全一致的路径解析（http / data: / ./ / 站内绝对路径 / 相对路径） */
function avatarUrlOf(avatarPath: string): string {
  if (avatarPath.startsWith("http") || avatarPath.startsWith("data:") || avatarPath.startsWith("blob:")) return avatarPath;
  if (avatarPath.startsWith("./")) return assetUrl(avatarPath.slice(2));
  if (avatarPath.startsWith("/")) return location.origin + avatarPath;
  return assetUrl(avatarPath);
}

/**
 * ★ fix⑥（动图头像不播放的根因）：头像此前统一走 new Image() + ctx.drawImage()，
 *   而 drawImage 只绘制图像的「当前帧」—— 动画 WebP 经它画出来必然是一张静止图。
 *   这不是 canvas 不支持动图，而是这条绘制路径根本不驱动动画帧。
 *
 *   这里用 ImageDecoder（Chromium 94+，宿主运行在 127.0.0.1 属 secure context）
 *   把动图逐帧解码成 VideoFrame 缓存，绘制时按各帧 duration 自行轮播。
 *   解码失败 / 非动图 / 环境不支持 ImageDecoder 时标记为 "static"，
 *   自动回退到原来的静态 img 绘制，行为与改动前一致。
 */
interface AvatarAnim {
  frames: any[];
  /** 各帧时长（ms） */
  durations: number[];
  /** 各帧起始时刻（ms，累加） */
  starts: number[];
  /** 一轮总时长（ms） */
  total: number;
}
const avatarAnimCache = new Map<string, AvatarAnim | "static" | "pending">();

function ensureAvatarAnim(avatarPath: string): void {
  if (avatarAnimCache.has(avatarPath)) return;
  const Decoder = (window as any).ImageDecoder;
  if (typeof Decoder === "undefined") {
    avatarAnimCache.set(avatarPath, "static");
    return;
  }
  avatarAnimCache.set(avatarPath, "pending");
  const url = avatarUrlOf(avatarPath);
  void (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.arrayBuffer();
      const decoder = new Decoder({ data, type: res.headers.get("content-type") || "image/webp" });
      await decoder.tracks.ready;
      const track = decoder.tracks.selectedTrack;
      const n: number = track?.frameCount || 0;
      if (n <= 1) {
        avatarAnimCache.set(avatarPath, "static");
        return;
      }
      const frames: any[] = [];
      const durations: number[] = [];
      for (let i = 0; i < n; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        frames.push(image);
        durations.push(Math.max(16, Math.round((image.duration || 100000) / 1000)));
      }
      const starts: number[] = [];
      let acc = 0;
      for (const d of durations) { starts.push(acc); acc += d; }
      avatarAnimCache.set(avatarPath, { frames, durations, starts, total: acc || 1 });
    } catch {
      // 解码失败（跨域 / 非动图 / 旧内核）→ 回退静态，绝不影响主流程
      avatarAnimCache.set(avatarPath, "static");
    }
  })();
}

/** 返回该路径当前应绘制的那一帧；不是动图时返回 null（调用方回退静态 img） */
function avatarAnimFrame(avatarPath: string | undefined): any | null {
  if (!avatarPath) return null;
  ensureAvatarAnim(avatarPath);
  const entry = avatarAnimCache.get(avatarPath);
  if (!entry || entry === "static" || entry === "pending") return null;
  const t = performance.now() % entry.total;
  for (let i = entry.starts.length - 1; i >= 0; i--) {
    if (t >= entry.starts[i]) return entry.frames[i];
  }
  return entry.frames[0];
}

const roles = computed<RoleOption[]>(() => state.value?.roles || []);
const playerRole = computed(() => roles.value.find((r) => r.roleType === "player") || roles.value[0]);

/**
 * ★ 修复①：选人面板可选角色 = 全部角色 − 用户角色（roleType === "player"）。
 *   宿主 buildMiniGameRoleOptions 会把"用户角色 root.player"以 roleType:"player"
 *   注入 roles（宿主 MiniGameController.ts L5200 附近），而模板三组 chips 直接
 *   v-for="roles"，于是"用户自己"也被列进友方/观战/敌对候选：
 *     · 选中即被 entry.js 建成一个 ally（玩家身边多出一个与用户同名的角色）；
 *     · 甚至把玩家自己选成敌对角色（AI 自己打自己）。
 *   选人页应只展示"可被 AI 驱动的角色"，用户角色由宿主固定为玩家实体，不参与选择。
 */
const selectableRoles = computed<RoleOption[]>(() =>
  roles.value.filter((r) => String(r?.roleType) !== "player"),
);

/* ============================================================
   ★ 选人数据持久化（t_plugin_session_data，dataKey = role_selection）
   ------------------------------------------------------------
   需求：点「开始游戏」时把 友方/观战/敌对 三组选择写进插件会话数据，
        下次进入选人页自动回填。
   通道：toonflowJsApi.pluginData（宿主代发 /plugin/data）。
        维度 = 当前故事会话（宿主按 __STORY_SESSION_ID__ 定）——
        同一故事重进小游戏（退出→再进）会读到同一条记录。
   独立模式（mockHost / 独立预览）没有宿主代发通道 →
        mirror 到 localStorage 兜底，本地调试也能看到回填。
   ============================================================ */
const ROLE_SEL_KEY = "role_selection";
const ROLE_SEL_ALL_KEY = "role_selection_all";
const ROLE_SEL_LS_KEY = "fs_role_selection";
interface RoleSelection { participants: string[]; spectators: string[]; enemies: string[]; }
/** 从库里读到的选择：可能早于 state.roles 到达，先缓存，等角色表就绪再套 */
let savedRoleSelection: RoleSelection | null = null;
/** 本次是否真的回填了（模板给个提示，便于确认落库生效） */
const roleSelRestored = ref(false);

/** 是否跑在宿主 iframe 里（只有 iframe 才有 pluginData 通道） */
function hasHostPluginData(): boolean {
  try { return window.parent !== window; } catch { return false; }
}
/** localStorage 兜底键：必须按故事隔离，否则 A 故事的角色 id 会把 B 故事选人填错 */
function roleSelLsKey(): string {
  return storyScopedKey(ROLE_SEL_LS_KEY);
}
/** 跨会话（scope="all"）的故事级键：新建同一故事的会话也能回填 */
function roleSelAllKey(): string {
  return storyScopedKey(ROLE_SEL_ALL_KEY);
}
function storyScopedKey(base: string): string {
  let story = "";
  try {
    const e = envInfo();
    story = String(e.storyId || e.storyName || "");
  } catch { /* ignore */ }
  return story ? `${base}:${story}` : base;
}
function asIdList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    const s = typeof x === "string" ? x : (x == null ? "" : String(x));
    if (s) out.push(s);
  }
  return out;
}
/** 归一化：只要是「三组数组」形状就算有效记录（全空也是有效 = 用户上次一个都没选，
 *  不能再回落到别的来源，否则清空后老选择会复活）。 */
function normalizeRoleSelection(v: unknown): RoleSelection | null {
  if (!v || typeof v !== "object") return null;
  const o = v as any;
  const shaped = Array.isArray(o.participants) || Array.isArray(o.spectators) || Array.isArray(o.enemies);
  if (!shaped) return null;
  return {
    participants: asIdList(o.participants),
    spectators: asIdList(o.spectators),
    enemies: asIdList(o.enemies),
  };
}

/** 读上次选择并套到三组数组上（角色表未就绪时只缓存，由 watch(selectableRoles) 补套）。
 *  读取优先级：本次会话 → 本故事跨会话（scope="all"）→ 本故事 localStorage。
 *  前者为空才降级，所以「用户上次显式清空」不会被老记录覆盖。 */
async function loadRoleSelection(): Promise<void> {
  let raw: unknown = null;
  if (hasHostPluginData()) {
    const api = (window as any).__TFAPI__ || toonflowJsApi;
    try {
      raw = await api?.pluginData?.get?.(ROLE_SEL_KEY);
    } catch (e) {
      console.warn("[field-survival] 读 role_selection（会话级）失败:", e);
    }
    if (raw == null) {
      try {
        raw = await api?.pluginData?.get?.(roleSelAllKey(), "all");
      } catch (e) {
        console.warn("[field-survival] 读 role_selection_all（跨会话）失败:", e);
      }
    }
  }
  if (raw == null) {
    try {
      const s = localStorage.getItem(roleSelLsKey());
      raw = s ? JSON.parse(s) : null;
    } catch { raw = null; }
  }
  savedRoleSelection = normalizeRoleSelection(raw);
  console.info(
    savedRoleSelection
      ? `[field-survival] 选人数据已读到：友方${savedRoleSelection.participants.length} / 观战${savedRoleSelection.spectators.length} / 敌对${savedRoleSelection.enemies.length}`
      : "[field-survival] 选人数据：无历史记录",
  );
  applyRoleSelection();
}

/** 把缓存的选择套上去：只保留当前角色表里真实存在、且可选（非用户角色）的 id */
function applyRoleSelection(): void {
  const valid = new Set(selectableRoles.value.map((r) => String(r.id)));
  // 角色表还没到（宿主还没推 state.roles）→ 先不动，等 watch 再套
  if (!valid.size) return;
  const sel = savedRoleSelection;
  const pick = (ids: string[]) => ids.filter((id) => valid.has(id));
  const p = sel ? pick(sel.participants) : [];
  const sp = sel ? pick(sel.spectators) : [];
  const en = sel ? pick(sel.enemies) : [];
  participants.splice(0, participants.length, ...p);
  spectators.splice(0, spectators.length, ...sp);
  enemies.splice(0, enemies.length, ...en);
  roleSelRestored.value = !!(p.length || sp.length || en.length);
  if (roleSelRestored.value) {
    console.info(`[field-survival] 选人数据回填完成：友方${p.length} / 观战${sp.length} / 敌对${en.length}`);
  }
}

/** 写库：点「开始游戏」时调用。
 *  双写：① 本次会话（role_selection）② 本故事跨会话（role_selection_all, scope=all）。
 *  后者保证同一故事「新建会话」也能回填；localStorage 给独立模式兜底。 */
async function saveRoleSelection(): Promise<void> {
  const sel: RoleSelection = {
    participants: [...participants],
    spectators: [...spectators],
    enemies: [...enemies],
  };
  savedRoleSelection = normalizeRoleSelection(sel);
  try { localStorage.setItem(roleSelLsKey(), JSON.stringify(sel)); } catch { /* ignore */ }
  if (!hasHostPluginData()) {
    console.info("[field-survival] 独立模式：选人数据仅存 localStorage", sel);
    return;
  }
  const api = (window as any).__TFAPI__ || toonflowJsApi;
  const brief = `友方${sel.participants.length} / 观战${sel.spectators.length} / 敌对${sel.enemies.length}`;
  void Promise.all([
    api.pluginData.set(ROLE_SEL_KEY, sel)
      .then(() => console.info(`[field-survival] 选人数据已存 t_plugin_session_data(${ROLE_SEL_KEY})：${brief}`))
      .catch((e: unknown) => console.warn("[field-survival] 存 role_selection 失败:", e)),
    api.pluginData.set(roleSelAllKey(), { ...sel, story: String(envInfo().storyName || ""), updatedAt: Date.now() }, "all")
      .then(() => console.info(`[field-survival] 选人数据已存跨会话(${roleSelAllKey()})：${brief}`))
      .catch((e: unknown) => console.warn("[field-survival] 存 role_selection_all 失败:", e)),
  ]);
}

/** ★ 本轮 select 阶段是否已处理过（防重入）：
 *  onHostState 与 phase watch 两条路径都会调 enterSelectPhase，
 *  宿主推送 select 时 state.value.phase 变化会额外触发一次 watch，
 *  靠这个flag保证一轮只重置+回填一次（否则用户刚点选的角色可能被二次清空）。 */
let selectPhaseHandled = false;

/** 进入选人阶段：清空三组 + 回填上次选择 + 复位开局态。
 *  ★ 两条触发路径都收敛到这里：
 *    ① onHostState 收到宿主推送 phase=select（新建会话/宿主 init）
 *    ② watch(state.phase) 本地切到 select（游戏内「退出」exitOver 本地改 phase）
 *    此前只有 ① 会回填，导致游戏内退出回选人页时上次选择丢失——本轮补齐。 */
function enterSelectPhase(): void {
  if (selectPhaseHandled) return;
  selectPhaseHandled = true;
  // 先清空，再从 t_plugin_session_data(role_selection) 读上次选择灌入
  // （loadRoleSelection 内部会 splice；角色表还没到时由 watch(selectableRoles) 补套）
  participants.splice(0, participants.length);
  spectators.splice(0, spectators.length);
  enemies.splice(0, enemies.length);
  roleSelRestored.value = false;
  void loadRoleSelection();
  // 选人阶段：确保不是全屏（用户切回来好操作）
  toonflowJsApi.minigame.setFullscreen(false);
  // 重新初始化地图装饰物（每次进入都重新生成）
  initDecorations();
  // 重置开始按钮 loading 状态（同时清掉超时计时与提示）
  starting.value = false;
  clearStartTimers();
  startHint.value = "";
  // 重置区域追踪变量
  currentZoneName = null;
  zoneLeftTick = 0;
  zoneRespawnReady = false;
}

/** ★ 角色表晚到（选人页先渲染、state.roles 后到）时补套：
 *  只在本轮还没选过任何角色时套，避免覆盖用户的点击结果。 */
watch(
  selectableRoles,
  (list) => {
    if (!list.length) return;
    if (participants.length || spectators.length || enemies.length) return;
    applyRoleSelection();
  },
  { immediate: true },
);

/** ★ 2026-10-21：选人角色来源排查日志（宿主注入 state.roles → 选人面板三组 chips）。
 *  tick 每帧都会推 state，按「id:name:roleType」签名去重，只在角色表变化时打一条。
 *  为空 = 宿主没注入角色（storyInfo 侧 world.settings.roles 为空或运行时 state.npcs 为空），
 *  此时去看后端 [minigame roles] / [worldRoles] 日志定位是哪一级丢的。 */
let __rolesLogSig = "__init__";
watch(
  roles,
  (list) => {
    const arr = Array.isArray(list) ? list : [];
    const sig = arr.map((r) => `${String(r?.id ?? "")}:${String(r?.name ?? "")}:${String(r?.roleType ?? "")}`).join(",");
    if (sig === __rolesLogSig) return;
    __rolesLogSig = sig;
    const brief = arr.map((r) => `${String(r?.name ?? "?")}[${String(r?.roleType ?? "?")}]`).join("、");
    if (arr.length) {
      console.info(`[field-survival] 选人角色列表(宿主 state.roles)：${arr.length} 个 → ${brief}`);
    } else {
      console.warn("[field-survival] 选人角色列表为空❗宿主未注入角色（storyInfo 角色为空或运行时 state.npcs 为空，查后端 [minigame roles] / [worldRoles] 日志）");
    }
  },
  { immediate: true },
);

/** ★ 当前玩家实体（HUD 模板用）；undefined 时让模板 fallback 走 ?? 默认值 */
const me = computed<Entity | undefined>(() => (state.value?.entities ?? []).find((e) => e.side === "player"));

/* ★ game.md 等级系统：HUD 满值兜底
   满血HP = 100 + 等级*10 + 加成 / 满蓝MP = 100 + 等级*10 + 加成 / next_level_exp = 等级*100
   宿主未下发对应字段（老存档）时按公式推算，避免出现 0/0 或除零宽度 */
const hudLevel = computed(() => Math.max(1, Number(me.value?.level ?? 1) || 1));
const hudMaxHp = computed(() => Math.max(1, Math.round(Number(me.value?.maxHp ?? 0) || (100 + hudLevel.value * 10))));
const hudMaxMp = computed(() => Math.max(1, Math.round(Number(me.value?.maxMp ?? 0) || (100 + hudLevel.value * 10))));
const hudExpToNext = computed(() => Math.max(1, Math.round(Number(me.value?.expToNext ?? 0) || hudLevel.value * 100)));

/* ★ 2026-12-20（用户要求「血条旁显示网络延迟」）：
   RTT = 前端发 tick → 宿主回推状态的往返时延（bridge.ts 自测，零后端改动）。
   -1 = 还没测到（刚进游戏 / 宿主没回推）→ 显示「⏱ —」
   配色：<80ms 绿 / <250ms 黄 / >=250ms 红。 */
const netLatency = ref(-1);
const netLatencyText = computed(() => (netLatency.value < 0 ? "⏱ —" : `⏱ ${netLatency.value}ms`));
const netLatencyClass = computed(() => {
  const v = netLatency.value;
  if (v < 0) return "hud__lat--none";
  if (v < 80) return "hud__lat--good";
  if (v < 250) return "hud__lat--warn";
  return "hud__lat--bad";
});
const netLatencyTitle = computed(() => {
  const v = netLatency.value;
  if (v < 0) return "网络延迟：尚未测到（等待宿主回推）";
  return `网络延迟（往返 RTT）：${v}ms${v >= 250 ? " · 偏高，操作可能感觉卡" : ""}`;
});

/** ★ 2026-12-20（用户要求）：HUD 数值**不要无限长度显示**——
 *  HP 1.1e20 直接把延迟挤到屏幕外。规则：
 *  · ≥1000 用 k/m/g/b 缩写（最多 1 位小数：1.1k / 2.5m / 3g）；
 *  · 缩写后仍超过 6 字符 → 截断加省略号；
 *  · 悬停 tooltip 显示完整数值。 */
function fmtHudNum(n: number): string {
  const v = Math.max(0, Math.round(Number(n) || 0));
  // ★ 单位表到 t（1e12）：用户实测 HP 能到 1.1e23 量级，只到 g 会出「110000g」这种
  //   超长串（虽有截断防线，但信息量为零）。1e15 以上直接科学计数（短且不误导）。
  const units: Array<[number, string]> = [[1e12, "t"], [1e9, "g"], [1e6, "m"], [1e3, "k"]];
  if (v >= 1e15) return v.toExponential(1).replace("e+", "e");
  let out = String(v);
  for (const [div, suffix] of units) {
    if (v >= div) {
      const q = v / div;
      const t = (q >= 100 ? Math.round(q) : Math.round(q * 10) / 10);
      out = `${t}${suffix}`;
      break;
    }
  }
  return out.length > 6 ? out.slice(0, 5) + "…" : out;
}
/** 完整数值（悬停 tooltip 用；缩写会丢精度） */
const hudFullNums = computed(() => ({
  hp: `${Math.round(me?.value?.hp ?? 0)}/${hudMaxHp.value}`,
  mp: `${Math.round(me?.value?.mp ?? 0)}/${hudMaxMp.value}`,
  exp: `${Math.round(me?.value?.exp ?? 0)}/${hudExpToNext.value}`,
}));
const hudStatTitle = computed(() =>
  `HP ${hudFullNums.value.hp} · MP ${hudFullNums.value.mp} · EXP ${hudFullNums.value.exp}
延迟 ${netLatencyText.value}${rtShow.value ? ` · 积压 ${rtRatioPct.value}% / 排队 ${rtWaitSec.value}s / 队列 ${rtDepth.value}个` : ""}`,
);

/* ★ 2026-12-20（用户要求「在旁边把积压也显示一下」）：
   积压 = 宿主动作队列排队（与「网络延迟」是两个维度）。
   三项：占比%（waitMs/(wait+exec)）· 排队秒数 · 队列深度（个数）。
   展示策略：**平时不显示**（没堵的时候不吵），一旦有排队就出现一个紧凑徽标，
   鼠标悬停给出完整三项明细。 */
const rtMetrics = ref<RtMetrics>({ waitMs: 0, execMs: 0, depth: 0 });
/** 排队占比（0~100） */
const rtRatioPct = computed(() => {
  const w = rtMetrics.value.waitMs;
  const e = rtMetrics.value.execMs;
  const total = w + e;
  if (total <= 0) return 0;
  return Math.round((w / total) * 100);
});
/** 排队等待时长（秒，一位小数） */
const rtWaitSec = computed(() => (rtMetrics.value.waitMs / 1000).toFixed(1));
/** 队列深度（积压数量） */
const rtDepth = computed(() => rtMetrics.value.depth);
/** 要不要显示积压徽标：有排队（waitMs>30ms 或 depth>0）才显示 */
const rtShow = computed(() => rtMetrics.value.waitMs > 50 || rtMetrics.value.depth > 0);
const rtClass = computed(() => {
  const pct = rtRatioPct.value;
  if (pct >= 60 || rtMetrics.value.depth >= 5) return "hud__rt--bad";
  if (pct >= 25 || rtMetrics.value.depth >= 2) return "hud__rt--warn";
  return "hud__rt--mild";
});
const rtTitle = computed(() =>
  `动作积压：这次操作有 ${rtRatioPct.value}% 的时间花在排队上 · 最堵的一次排了 ${rtWaitSec.value}s · 队列里还排着 ${rtDepth.value} 个动作`,
);

// ★ v7：reactive 数组直接 push/splice 触发响应式（最简单可靠）
function toggle(arr: string[], id: string) {
  const i = arr.indexOf(id);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(id);
}

function roleAvatar(r: RoleOption): string {
  const p = r?.avatarPath || "";
  if (!p) return "";
  // ★ fix②：统一用 resolveAssetPath。
  //   旧实现把宿主站内绝对路径（/1/game/scene/xxx.webp）也塞给 assetUrl，
  //   于是被拼成 /plugin/getAsset?pluginId=...&path=ui//1/game/scene/xxx.webp，
  //   服务端按插件目录解析 → 404（该 webp 实际由宿主 uploads 静态目录托管，
  //   /1/game/scene/xxx.webp 直取为 200 image/webp）。
  return resolveAssetPath(p);
}

const starting = ref(false);

/* ============================================================
   ★ 运行环境 + 地图集安装状态（2026-11-06）
   插件一打开就能感知：跑在宿主还是 debug、哪个故事、地图集装没装。
   mapPack 是个浅响应式快照（phase/levelCount/reason），由 pollMapPack 定期同步。
   ============================================================ */
const env = reactive(envInfo());
const mapPack = reactive({ phase: "idle" as string, levelCount: 0, segmentCount: 0, reason: "" });
/**
 * 地图集「规模」展示文案。
 *
 * ★ 2026-12-21：之前只看 map_visual 包里的 Tiled 关卡图（maps/*.json），
 *   而本故事是**程序化路段**（关卡图为 0 张，内容在 convoy/pack.json 的路段模板里），
 *   于是环境条永远显示「已安装（0 关）」——口径误导，让人以为地图没装。
 *   现在：有 Tiled 关卡图就报关卡数，没有就报程序化路段数。
 */
const mapPackCountText = computed(() => {
  if (mapPack.levelCount > 0) return `${mapPack.levelCount} 关`;
  if (mapPack.segmentCount > 0) return `${mapPack.segmentCount} 路段`;
  return "程序化路段";
});
/** 同步一次环境/安装态到响应式对象（故事名就绪后会变，故每次都重读） */
function pollMapPack(): void {
  const e = envInfo();
  env.runtime = e.runtime;
  env.storyName = e.storyName;
  env.storyId = e.storyId;
  env.sessionId = e.sessionId;
  const st = mapPackState();
  mapPack.phase = st.phase;
  mapPack.levelCount = st.levelCount;
  // 路段数：已安装包里的 convoy/pack.json 为准；本地 dev 场景再并上已加载的设定包
  mapPack.segmentCount = Math.max(st.segmentCount, convoyPackSnapshot().segmentCount);
  mapPack.reason = st.reason;
}
/** 状态轮询定时器（地图集 17MB，预取可能几秒；选人页每 1s 刷一次安装态） */
let mapPackTimer: number | null = null;
function startMapPackWatch(): void {
  pollMapPack();
  if (mapPackTimer != null) window.clearInterval(mapPackTimer);
  mapPackTimer = window.setInterval(pollMapPack, 1000);
}
/** ★ 上传地图：file input 引用与状态 */
const mapFileInput = ref<HTMLInputElement | null>(null);
const mapUploading = ref(false);

/**
 * 最小 zip 解析器已抽到 ./zipTbg（readZipEntries，0/store + 8/deflate，
 * 浏览器原生 DecompressionStream，零第三方依赖）。此处经 import 复用，
 * storyMap.ts 解包 map_visual 的 {format:"tbg"} 模板形态时走同一份实现。
 */
/** 上传成功短闪一下"已绑定"提示（3 秒后回到默认态） */
const mapUploadDone = ref(false);
let mapUploadDoneTimer = 0;
/** ★ ★ 防抖：玩家实体/物品/技能变更后写入 t_plugin_session_data，
 *   关掉小游戏 → AI 聊天窗口继续看得到最新值。 */
let saveDebounce = 0;
/** 标记：下次 tick 时需要保存 ally 位置（组队/取消组队/召唤后触发） */
let saveAllyPositionsNextTick = false;
/** ally 位置落盘定时器（独立于 playerCard 的 saveDebounce，避免互相 clearTimeout） */
let allySaveTimer = 0;
/** 组队/取消组队/召唤后：等 1200ms（宿主 tick 回来更新实体位置）再落盘 ally 位置 */
function scheduleAllyPositionsSave() {
  saveAllyPositionsNextTick = true;
  if (allySaveTimer) window.clearTimeout(allySaveTimer);
  allySaveTimer = window.setTimeout(() => {
    allySaveTimer = 0;
    saveAllyPositionsToSession();
  }, 1200);
}
/** ★ fix③：开始游戏后的状态提示（宿主 /plugin/tick 响应慢时给出可解释的反馈） */
const startHint = ref("");
let startTimerSlow = 0;
let startTimerFail = 0;
function clearStartTimers() {
  if (startTimerSlow) { window.clearTimeout(startTimerSlow); startTimerSlow = 0; }
  if (startTimerFail) { window.clearTimeout(startTimerFail); startTimerFail = 0; }
}

/**
 * ★ fix④：像素风开关（复选框放在「退出」按钮旁）
 *  默认 true = 保持原有像素风渲染；取消勾选后：
 *    ① 画布 CSS 去掉 image-rendering: pixelated / crisp-edges；
 *    ② canvas 2D 打开双线性平滑（imageSmoothingEnabled=true + quality=high）。
 *  用户反馈的"整个界面都很模糊"正是低分辨率画布被像素化放大所致：关闭像素风后
 *  交给浏览器做平滑插值，观感立刻变清晰（代价是像素细节略柔）。
 */
const pixelMode = ref(localStorage.getItem("fs_pixel_mode") !== "0");
function onPixelModeChange() {
  try { localStorage.setItem("fs_pixel_mode", pixelMode.value ? "1" : "0"); } catch { /* ignore */ }
  applyCanvasSmoothing();
}
/**
 * 迷雾开关：持久化 + 重新打开时强制重算一次 FOV。
 * （refreshFov 按"跨格"节流，关掉再打开时玩家没跨格 → 不会自动重算，
 *   这里把 lastFovCell 置为无效值逼它重算。）
 */
function onFogToggle() {
  try { localStorage.setItem("fs_fog", fogEnabled.value ? "1" : "0"); } catch { /* ignore */ }
  lastFovCell = { gx: -999, gz: -999 };
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (me) refreshFov(me.x, me.y);
}
const fogEnabled = ref(localStorage.getItem("fs_fog") !== "0");
/** 按当前像素风开关同步 canvas 采样方式 */
function applyCanvasSmoothing() {
  const c = canvasEl.value;
  const g = c?.getContext("2d");
  if (!g) return;
  g.imageSmoothingEnabled = !pixelMode.value;
  try { (g as any).imageSmoothingQuality = pixelMode.value ? "low" : "high"; } catch { /* ignore */ }
}

function init_game(){
  // 初始化游戏
  // 例如生成地图数据，设置为游戏状态刚开始
}

function startGame() {
  if (starting.value) {
    console.log("starting.value not null");
    return
  };
  init_game();
  starting.value = true;
  // ★ 选人数据落库（t_plugin_session_data.role_selection）→ 下次进选人页回填。
  //   不 await：落地是后台动作，不能拖慢开始游戏（sendTick 立刻发）。
  void saveRoleSelection();
  sendTick("start", {
    selections: {
      participants: [...participants],
      spectators: [...spectators],
      enemies: [...enemies],
    },
  });
  // ★ fix③：原实现 2 秒后无条件重置按钮——宿主侧开始游戏要生成地图（较慢），
  //   「加载中…」在等待期凭空消失，用户看到的就是“点了开始、/plugin/tick 没返回、
  //   加载中效果就没了”。改为：
  //     · 加载态一直保持到宿主真的回包（onHostState 收到 playing/over 才清除）；
  //     · 8 秒未回包 → 提示“宿主响应较慢”（继续加载）；
  //     · 20 秒仍未回包 → 判定失败，恢复按钮并给出可重试的错误提示。
  startTimerSlow = window.setTimeout(() => {
    if (starting.value) startHint.value = "宿主响应较慢（正在生成地图），请稍候…";
  }, 8000);
  startTimerFail = window.setTimeout(() => {
    if (!starting.value) return;
    starting.value = false;
    startHint.value = "开始超时：宿主未返回 /plugin/tick(start) 响应，请检查服务端与插件会话后重试";
  }, 20000);
}

/* ---------------- 操作输入 ---------------- */
const input = ref({ dx: 0, dy: 0, moveTo: null as null | { x: number; y: number } });
/** ★ 方案一：当前正在自动逼近的怪物目标（null = 无自动逼近） */
const autoApproachTarget = ref<null | { id: string; x: number; y: number; skillIdx: number }>(null);
const keys = new Set<string>();

function onKeyDown(e: KeyboardEvent) {
  // ★ 空格 = 跳跃（与右下角「跳」按钮同入口；避免页面滚动，preventDefault）
  if (e.key === " ") { e.preventDefault(); doJump(); }
  keys.add(e.key.toLowerCase());
  syncKeys();
}
function onKeyUp(e: KeyboardEvent) {
  keys.delete(e.key.toLowerCase());
  syncKeys();
}
function syncKeys() {
  let dx = 0;
  let dy = 0;
  if (keys.has("arrowleft") || keys.has("a")) dx -= 1;
  if (keys.has("arrowright") || keys.has("d")) dx += 1;
  if (keys.has("arrowup") || keys.has("w")) dy -= 1;
  if (keys.has("arrowdown") || keys.has("s")) dy += 1;
  input.value.dx = dx;
  input.value.dy = dy;
  if (dx || dy) {
    input.value.moveTo = null;
    autoApproachTarget.value = null;  // ★ 方案一：摇杆/键盘接管 → 取消自动逼近
  }
}

/* 虚拟摇杆 */
const stick = ref<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 });
const STICK_R = 52;
/** 摇杆朝向 class（响应式 CSS 用）：
 *  - "pad--portrait"  竖屏（视口高 > 宽）—— 默认，摇杆左下角
 *  - "pad--landscape" 横屏（视口宽 > 高）—— 摇杆挪左下角更贴底
 *  - "pad--square"    方形（宽高接近）—— 居中
 * 视觉差异交给 @media 写：viewport 尺寸 + orientation。
 */
const padOrientClass = computed(() => {
  if (typeof window === "undefined") return "pad--portrait";
  const w = window.innerWidth, h = window.innerHeight;
  if (w > h * 1.2) return "pad--landscape";
  if (h > w * 1.2) return "pad--portrait";
  return "pad--square";
});
function stickStart(e: PointerEvent) {
  stick.value.active = true;
  stickMove(e);
}
function stickMove(e: PointerEvent) {
  if (!stick.value.active) return;
  const el = e.currentTarget as HTMLElement;
  const r = el.getBoundingClientRect();
  let x = e.clientX - (r.left + r.width / 2);
  let y = e.clientY - (r.top + r.height / 2);
  const d = Math.hypot(x, y);
  if (d > STICK_R) { x = (x / d) * STICK_R; y = (y / d) * STICK_R; }
  stick.value.x = x;
  stick.value.y = y;
  const nx = x / STICK_R;
  const ny = y / STICK_R;
  input.value.dx = Math.abs(nx) > 0.18 ? nx : 0;
  input.value.dy = Math.abs(ny) > 0.18 ? ny : 0;
  if (input.value.dx || input.value.dy) {
    input.value.moveTo = null;
    autoApproachTarget.value = null;  // ★ 方案一：摇杆接管 → 取消自动逼近
  }
}
function stickEnd() {
  stick.value.active = false;
  stick.value.x = 0;
  stick.value.y = 0;
  input.value.dx = 0;
  input.value.dy = 0;
}

/* ★ 跳跃（2026-12-12 用户要求：右下角「跳」按钮 + 方向键移动式跳跃）：
 *  - 视觉：抛物线抬升（sprite 上移、影子留地面且随高度缩小变淡）；
 *  - 位移：滞空期间摇杆/方向键仍可水平移动，速度 ×1.35（移动式跳跃）；
 *  - 碰撞：滞空位移仍走统一网格碰撞（分轴拒绝/沿墙滑行）→ 不穿墙、落地不卡墙；
 *  - 同步：玩家坐标前端本地权威（localTick 积分 → sendTick 上报宿主镜像），无需宿主改动。 */
const JUMP_DUR_MS = 520;      // 滞空时长
const JUMP_H_M = 1.1;         // 跳跃视觉高度（米）
const JUMP_SPEED_MUL = 1.35;  // 滞空水平速度倍率
const jump = ref({ active: false, t0: 0 });
/** 跳跃进度 t∈[0,1]；结束自动复位 */
function jumpT(now: number): number {
  const j = jump.value;
  if (!j.active) return 0;
  const t = (now - j.t0) / JUMP_DUR_MS;
  if (t >= 1) { j.active = false; return 0; }
  return t;
}
/** 当前跳跃抬升（米）：抛物线 4h·t·(1-t) */
function jumpLiftM(now: number): number {
  const t = jumpT(now);
  return t <= 0 ? 0 : 4 * JUMP_H_M * t * (1 - t);
}
/** 滞空水平速度倍率（localTick 积分用） */
function jumpSpeedMul(): number {
  return jump.value.active ? JUMP_SPEED_MUL : 1;
}
function doJump(): void {
  if (jump.value.active) return;          // 滞空中不能再跳（无二段跳）
  if (rideState.mode === "ride") return;  // 乘坐载具不跳
  jump.value.active = true;
  jump.value.t0 = performance.now();
}

/* ---------------- 画布渲染 ---------------- */
const canvasEl = ref<HTMLCanvasElement | null>(null);

/* ============================================================
   地图 / 比例尺 / 缩放（来自 map_config.json）

   world_size = 3000 × 3000 米，origin = (0,0)，X/Z 范围 ±1500
   scale_meter = 1.0，block_size = 0.5 米，chunk_size = 32 块 = 16 米
   zoom ∈ [10, 30]，default = 20
   view_radius_m = 15 * (20/zoom) 米（地图配置 def_view 决定）

   显示区域算法：
     canvas 永远居中显示玩家世界坐标
     pixel_per_meter = min(canvas_w / view_w, canvas_h / (view_h * DEPTH))
     view_w, view_h 米 = def_view ± view_radius
   ============================================================ */

const mapCfg = ref<MapConfig | null>(null);
const terrainScale = computed<TerrainScaleConfig>(() =>
  mapCfg.value ? makeScaleFromMap(mapCfg.value) : DEFAULT_SCALE,
);

/** 当前 zoom（10-30, default 20） */
const zoom = ref(20);

/** 玩家世界坐标（米），从 state.entities[player] 派生 */
const playerPos = computed(() => {
  const s = state.value;
  if (!s) return { x: terrainScale.value.origin[0], y: terrainScale.value.origin[1] };
  const me = s.entities.find((e) => e.side === "player");
  if (me) return { x: me.x, y: me.y };
  // 兜底：用 state.spawn (entry.ts v3 引入) 或 origin
  if (s.spawn) return { x: s.spawn.x, y: s.spawn.y };
  return { x: terrainScale.value.origin[0], y: terrainScale.value.origin[1] };
});

/* 兼容旧变量（虽然名字难听，留着不破坏其它代码路径） */
let mapscale = 1;
let mapsize_def = { weight: 3000, height: 3000 };
let user_birth_location: [number, number] = [0, 0];
let _zoom_legacy = 2; // 旧值，已被 ref zoom 取代

/* 当前可见世界尺寸（米）—— 由 zoom 决定 */
const viewSizeMeters = computed<[number, number]>(() =>
  terrainScale.value.viewSizeMeters(zoom.value),
);

/* 缩放控制（zoom +/- 按钮，对应 Rotten-Soup 的 stage 缩放 / 25d_ai_game 的 camera zoom） */
function zoomIn() {
  zoom.value = terrainScale.value.clampZoom(zoom.value + 1);
}
function zoomOut() {
  zoom.value = terrainScale.value.clampZoom(zoom.value - 1);
}

let canvas_direction_def={
  horizontal_screen:{canvas_w:960, canvas_h:600},
  vertical_screen:{canvas_w:600, canvas_h:960}
}
let canvas_w =canvas_direction_def.vertical_screen.canvas_w;
let canvas_h = canvas_direction_def.vertical_screen.canvas_h;
/* 兜底常量（drawEntity / drawMonster 在未传入屏幕像素时的 fallback） */
const W_DEFAULT = canvas_w;
const H_DEFAULT = canvas_h;

const canvas_w_ref = ref(canvas_w);
const canvas_h_ref = ref(canvas_h);
/**
 * ★ fix⑤（画面模糊根因）：位图缓冲 / 逻辑坐标系 的比例系数 k。
 *
 * 逻辑坐标系（render() 里的 W×H、以及头像 40px / 字号 / 线宽等一切像素常量）
 * 始终保持原设计值不变；canvas 元素的 width/height 属性（= 真实位图密度）
 * 按「CSS 显示尺寸 × devicePixelRatio」放大，绘制时用 ctx.setTransform(k,…)
 * 一次性映射回逻辑坐标系。
 *
 * 这样视觉尺寸与所有绘制语义完全不变，只是位图从「1 个 CSS 像素 = 1 个位图像素」
 * 提升到「1 个物理像素 = 1 个位图像素」，彻底消除被浏览器放大数倍后的发虚。
 */
const renderScale = ref(1);
/** 设计基准：横屏 960×600 */
const DESIGN_W = 960;
const DESIGN_H = 600;
const MAX_LONG = 12000; // 画布长边上限，防爆显存


const world = computed(() => state.value?.world || { w: canvas_direction_def.vertical_screen.canvas_w, h: canvas_direction_def.vertical_screen.canvas_h });
/**
 * 🔄 按钮（req.md:57-58）：横竖屏切换
 *
 * 设计：手机默认竖屏 → 画布直接 960×600 纵向铺满屏幕（无黑边）
 *      点击 🔄 → 切横屏 → 画布旋转 90° 显示成 600×960（适合安卓 H5 横屏）
 * 内部分辨率与渲染坐标永不改变，只调 CSS 大小和 transform。
 */

/**
 * 画布适配用的「视口尺寸」统一来源：
 *   优先取 canvas 的直接容器（.stage-rotate，absolute inset:0 = 当前 iframe 的可见区），
 *   取不到再退回 window.innerWidth/innerHeight。
 * ★ 不再直接用 window.visualViewport —— 它会被双指缩放 / 软键盘 / 地址栏伸缩污染，
 *   而 fitCanvas_v5 之前用 innerWidth/innerHeight 算 CSS 尺寸；两套口径混用 →
 *   宿主改 iframe 尺寸或页面被缩放时，画布逻辑尺寸与显示尺寸对不上（画面比例错乱），
 *   要转一次屏触发 orientationchange 重新 fit 才恢复。
 */
function getStageViewport(): { w: number; h: number } {
  const wrap = canvasEl.value?.parentElement as HTMLElement | null;
  const cw = wrap?.clientWidth || 0;
  const ch = wrap?.clientHeight || 0;
  if (cw > 0 && ch > 0) return { w: cw, h: ch };
  return {
    w: window.innerWidth || window.visualViewport?.width || 0,
    h: window.innerHeight || window.visualViewport?.height || 0,
  };
}

/** 合并同一帧内的多次适配请求（resize / ResizeObserver / 切图 / 进出副本 会同时触发） */
let fitCanvasRaf = 0;
function scheduleFitCanvas(): void {
  if (fitCanvasRaf) cancelAnimationFrame(fitCanvasRaf);
  fitCanvasRaf = requestAnimationFrame(() => {
    fitCanvasRaf = 0;
    fitCanvas();
  });
}

let stageResizeObserver: ResizeObserver | null = null;
let orientationFitTimer = 0;
function onViewportResize(): void {
  scheduleFitCanvas();
}
function onOrientationChange(): void {
  // 部分 WebView 转屏瞬间 innerWidth/innerHeight 还是旧值 → 立即适配一次，稍后再兜一次
  rotated_fun();
  scheduleFitCanvas();
  if (orientationFitTimer) window.clearTimeout(orientationFitTimer);
  orientationFitTimer = window.setTimeout(() => {
    orientationFitTimer = 0;
    rotated_fun();
    fitCanvas();
  }, 260);
}

// 画布容器尺寸变化（宿主 iframe 缩放 / 转屏 / 进出副本时宿主改布局）→ 自动重算适配。
// canvasEl 随 phase 切换挂载/卸载，所以用 watch 在元素出现时绑定 ResizeObserver。
watch(
  canvasEl,
  (el) => {
    stageResizeObserver?.disconnect();
    stageResizeObserver = null;
    const wrap = el?.parentElement as HTMLElement | null;
    if (wrap && typeof ResizeObserver !== "undefined") {
      stageResizeObserver = new ResizeObserver(() => scheduleFitCanvas());
      stageResizeObserver.observe(wrap);
    }
    if (el) scheduleFitCanvas();
  },
  { immediate: true },
);

function fitCanvas() {
  rotated_fun();
  fitCanvas_v5();
}

function fitCanvas_v5() {
  const c = canvasEl.value;
  if (!c) return;
  const vp = getStageViewport();
  const availW = vp.w;
  const availH = vp.h;
  if (availW <= 0 || availH <= 0) return;

  const BUF_H = canvas_h;
  const BUF_W = canvas_w;

  // 正常横屏：直接填满（cover）
  const scale = Math.max(availW / BUF_W, availH / BUF_H);
  const cssW = Math.max(1, Math.floor(BUF_W * scale));
  const cssH = Math.max(1, Math.floor(BUF_H * scale));
  c.style.width  = cssW + "px";
  c.style.height = cssH + "px";

  // ★ fix⑤（画面模糊根因修复）：旧实现把 canvas 的 width/height 属性直接设成
  //   BUF_W / BUF_H（逻辑尺寸，手机竖屏约 390×244），而 CSS 又把这块小位图放大到
  //   cssW×cssH（1300+ px）来铺满屏幕 —— 相当于一张 390px 宽的位图被浏览器
  //   放大数倍（且是非整数倍）显示。所以宿主下发的清晰头像 webp、像素精灵
  //   全都会被二次插值搞糊，跟素材本身清晰度没有任何关系。
  //   现改为：位图缓冲 = 实际显示尺寸 × devicePixelRatio，配合 render() 里的
  //   ctx.setTransform(k) 做到 1 个位图像素 = 1 个物理像素。
  //   上限取 2：手机 DPR 普遍是 2~3，取满 3 会让每帧填充像素涨到 9 倍，
  //   和上一轮做的移动端 30fps / 限频优化互相打架；DPR=2 已基本消除肉眼模糊。
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bufW = Math.max(1, Math.round(cssW * dpr));
  const bufH = Math.max(1, Math.round(cssH * dpr));
  canvas_w_ref.value = bufW;
  canvas_h_ref.value = bufH;
  renderScale.value = bufW / BUF_W;
  console.log("[fitCanvas_v5] css", cssW, cssH, "buffer", bufW, bufH, "dpr", window.devicePixelRatio, "k", renderScale.value.toFixed(3));
}



/**
 * 根据当前视口，算出横屏/竖屏两种模式下的逻辑画布尺寸
 * 横竖屏比例严格保持 16:10，只是宽高互换
 */
function calcCanvasDirection() {
  // ★ 与 fitCanvas_v5 用同一个视口来源（getStageViewport），不再用会被缩放/键盘污染的 visualViewport
  const vp = getStageViewport();
  const screenW = vp.w;
  const screenH = vp.h;
  if (screenW <= 0 || screenH <= 0) {
    return { screen: { canvas_w, canvas_h } };
  }

  const aspect = DESIGN_W / DESIGN_H; // 1.6

  // ★ bug 修复（10-08）：原代码算出 hW/hH（横屏）和 vW/vH（竖屏）两套尺寸，
  //   但返回时只用 hW/hH → 竖屏设备永远拿到横屏尺寸，画布跟实际屏幕比例不符。
  //   现在按实际比例 (screenW/screenH) 决定使用哪一套，aspect-ratio 接近时用横屏套。
  let cw: number, ch: number;
  if (screenW / screenH >= aspect) {
    // 真横屏：宽>高 * 1.6
    const hH = Math.min(screenH, MAX_LONG / aspect);
    cw = Math.round(hH * aspect);
    ch = Math.round(hH);
  } else if (screenW / screenH <= 1 / aspect) {
    // 真竖屏：高>宽 * 1.6
    const vW = Math.min(screenW, MAX_LONG * (1 / aspect));
    cw = Math.round(vW);
    ch = Math.round(vW * aspect);
  } else {
    // 接近方形（介于横竖之间），用横屏套作 fallback
    const hH = Math.min(screenH, MAX_LONG / aspect);
    cw = Math.round(hH * aspect);
    ch = Math.round(hH);
  }

  return {
    screen: { canvas_w: cw, canvas_h: ch }
  };
}

function rotated_fun() {
  rotated_fun_v1();
}
function rotated_fun_v1() {
  const canvas_direction = calcCanvasDirection();
    // CSS hack旋转模式，使用竖屏配置
  canvas_w = canvas_direction.screen.canvas_w;
  canvas_h = canvas_direction.screen.canvas_h;
  console.log("set canvas size", canvas_w, canvas_h);
}



/** 🔄 按钮：横竖屏切换 */
/** 判断是否安卓App内嵌H5(WebView) */
function isAndroidAppWebView(): boolean {
  const ua = navigator.userAgent;
  const isAndroid = /android/i.test(ua);
  const isWebView = /; wv\)/.test(ua); // WebView标识
  return isAndroid && isWebView;
}

/** 🔄 横竖屏切换入口 */
async function toggleOrientation() {
  await toggleOrientation_android_app_h5();
}

async function toggleOrientation_android_app_h5() {
  // 目标状态：isRotated=false → 期望真实系统横竖屏；true → CSS旋转hack
  const wantLandscape = !isRotated.value;

  // ✅ 不是安卓App‑WebView，直接跳过系统锁屏，直接切CSS hack
  if (!isAndroidAppWebView()) {
    console.log("不是安卓App WebView，跳过系统方向锁，使用CSS rotate hack");
    isRotated.value = !isRotated.value;
    // pc 元素也不旋转
    //isStageRotateOn.value = !isRotated.value;
    rotated_fun();
    requestAnimationFrame(fitCanvas);
    return;
  }

  // 只有安卓App WebView才尝试调用系统锁API
  try {
    if (!window.screen?.orientation) {
      throw new Error("WebView环境不支持screen.orientation");
    }
    if (wantLandscape) {
      await screen.orientation.lock("landscape-primary");
    } else {
      await screen.orientation.lock("portrait-primary");
    }
    // 锁屏成功，关闭CSS旋转标记
    isRotated.value = false;
    console.log("✅ WebView系统方向锁定成功", wantLandscape ? "横屏" : "竖屏");
  } catch (err) {
    console.warn("⚠️ WebView系统锁屏失败，降级CSS rotate hack：", err);
    isRotated.value = !isRotated.value;
  }

  rotated_fun();
  requestAnimationFrame(fitCanvas);
}

/** ★ 斧头破坏模式：作用距离（米）。点中前方此范围内的障碍物才生效 */
const AXE_REACH_M = 3;

/**
 * 斧头模式下点击障碍物：破坏该格使其可通过，并强制重发碰撞网格给宿主。
 * 返回 true 表示这次点击已被斧头逻辑消费（不再触发移动）。
 * 破坏改三处：
 *   1. walkGrid.blocked=0 —— 玩家碰撞（resolveGridMove）与敌人碰撞（宿主 enemyNav 经重发同步）
 *      都源自同一份网格；
 *   2. 烘焙图单格重绘 —— 否则碰撞放行了、树还画在屏幕上（视觉不同步）；
 *   3. walkIndex 重建 —— 该格从"站不下"变"站得下"，连通域与寻路才会走这条新缺口。
 * 重新进入地图会重建网格 + 换 key 重烘焙 → 破坏物自动还原（符合事件文档约定）。
 */
function tryAxeBreak(tx: number, ty: number): boolean {
  const g = walkGrid;
  if (!g) return false;
  const me = (state.value?.entities || []).find((e: any) => e.side === "player") as any;
  if (!me) return false;
  const d = Math.hypot(tx - me.x, ty - me.y);
  if (d > AXE_REACH_M) return false; // 太远，不拦截，按普通移动处理
  const c = metersToCell(g, tx, ty);
  if (c.gx < 0 || c.gx >= g.cols || c.gz < 0 || c.gz >= g.rows) return false;
  const idx = c.gz * g.cols + c.gx;
  if (!g.blocked[idx]) return false; // 不是障碍物，放行普通移动
  g.blocked[idx] = 0;        // 破坏：该格变为可通过
  if (g.vision) g.vision[idx] = 0;  // 视线一并打开（破坏后不再挡视野）
  brokenCells.add(idx);       // ★ 持久留痕：碎屑覆盖层（帧间按格索引稳定绘制）
  // ★ 视觉同步：把烘焙图里这一格的障碍瓦片擦掉（只留底层地面），
  //   否则"能通过但树还在画"（tileFlags 缺则退化为只改碰撞，不崩）。
  //   force=true：切片/掩码地图障碍不带图集 blocked 标志，调用方已确认是障碍，直接擦除。
  if (tileFlags && SHEET_TILESET.ready) {
    eraseBakedObstacle(c.gx, c.gz, (gid) => tileFlags?.[gid - g.firstGid]?.blocked === true, true);
  }
  walkGridEpochSeq++;         // 强制下次 tick 把新网格上报宿主（敌人碰撞同步）
  // ★ 路径索引重建：该格从不可站变可站，连通域/A* 要通过这条新缺口
  walkIndex = buildWalkIndex(g, PLAYER_COLLIDE_R);
  // ★ 破坏反馈：挥砍弧 + 碎屑飞溅扬尘（原有绿色涟漪/ toast 保留；全屏震动已移除）
  const angDeg = (Math.atan2(ty - me.y, tx - me.x) * 180) / Math.PI;
  pushAxeBreakFx(tx, ty, angDeg);
  pushClickFx(tx, ty, true);
  hudToast.value = "🪓 障碍物已破坏，可通过";
  return true; // 已破坏，拦截移动
}

/** 斧头破坏特效序号（碎屑/挥砍 vfx 条目 id 去重） */
let axeFxSeq = 0;
/** 本地旁路推送：挥砍弧（朝目标方向）+ 碎屑飞溅扬尘（debris 粒子） */
function pushAxeBreakFx(x: number, y: number, angleDeg: number): void {
  axeFxSeq++;
  localVfx.value = [
    ...localVfx.value,
    {
      id: `axe-slash-${axeFxSeq}`,
      kind: "slash_arc",
      entityId: "",
      x, y,
      life: 8, total: 8,
      angle: angleDeg,
      color: "#d9c7a3",
      icon: "",
      size: 1,
    },
    {
      id: `axe-debris-${axeFxSeq}`,
      kind: "debris",
      entityId: "",
      x, y,
      life: 22, total: 22,
      color: "#a89074",
      icon: "",
      size: 1,
    },
  ];
}

function onCanvasClick(e: MouseEvent) {
  const c = canvasEl.value;
  if (!c) return;
  const s = state.value;
  if (!s || !s.entities) return;
  const r = c.getBoundingClientRect();

  // 屏幕点 → canvas 内部像素
  const cssX = e.clientX - r.left;
  const cssY = e.clientY - r.top;
  // CSS 显示尺寸 vs canvas 内部尺寸的比例
  const ratioX = c.width / r.width;
  const ratioY = c.height / r.height;
  const px = cssX * ratioX;
  const py = cssY * ratioY;

  // ★ v6：与 render() 的相机数学严格互逆（此前用 Math.min 导致非正方形画布下
  //   反投影比例偏小 ~W/H 倍，落点整体向外漂移——"点 A 特效落在 B、人物走到 B"）。
  //   render(): W = c.width/k, sx = round(max(W/vw, H/(vh*DEPTH)))，
  //   wx2px = (mx-pp.x)*sx + W/2 → 这里逐步求逆。
  const ts = terrainScale.value;
  const [vw, vh] = ts.viewSizeMeters(zoom.value);
  const kInv = renderScale.value > 0 ? renderScale.value : 1;
  const Wl = Math.round(c.width / kInv);
  const Hl = Math.round(c.height / kInv);
  const segLv = isSegmentLevel(currentLevelName.value);
  const me0 = (state.value?.entities ?? []).find((e) => e.side === "player");
  const ppx0 = me0?.x ?? 0;
  const ppy0 = me0?.y ?? 0;
  let tx: number, ty: number;
  if (segLv) {
    // ★ 路段模式：与 render() 的专用映射严格互逆——
    //   X: wx2px = (mx - pp.x) * sx + W/2（sx = zoom 缩放值，10~30 px/米；玩家居中）
    //   Y: wz2py = SPLIT_Y + ((mz + 6) / 16) * (H - SPLIT_Y)（行 4=世界 z=-6 对齐地平线，行 20=z=10 对齐屏幕底；相机 Z 不参与）
    const sxSeg = Math.max(4, Math.round(zoom.value));   // 与 render() 的 segMode sx 同源（缩放联动）
    const SPLIT = Math.round(Hl * 0.5);
    // 纵向与 render() 的滚动相机严格互逆：vs = max(sx, 铺满比)，camTop 同公式
    const vsSeg = Math.max(sxSeg, (Hl - SPLIT) / 16);
    const viewRows = (Hl - SPLIT) / vsSeg;
    const camTop = Math.min(Math.max(ppy0 - viewRows / 2, -6), 10 - viewRows);
    tx = (px / kInv - Wl / 2) / sxSeg + ppx0;
    ty = camTop + (py / kInv - SPLIT) / vsSeg;
    // 夹取到路段地图可走范围（x: 地图宽一半；z: 行 4~20 对应 -6~10）
    // ★ 宽度优先取路段拼装结果的实际宽（110~150m），mapCfg 未跟上时不至于放到 ±1500
    const builtSeg = getBuiltSegment(currentLevelName.value);
    const cfg = mapCfg.value;
    const segW = builtSeg ? builtSeg.width : (cfg ? cfg.size[0] : 137);
    const limX = segW / 2 - 1;
    tx = Math.max(-limX, Math.min(limX, tx));
    ty = Math.max(-6, Math.min(10, ty));
  } else {
    const sxInv = Math.max(4, Math.round(Math.max(Wl / vw, Hl / (vh * DEPTH))));
    // 屏幕（逻辑像素）偏移 → 世界米偏移（相对玩家）
    const dx = (px / kInv - Wl / 2) / sxInv;
    const dy = (py / kInv - Hl / 2) / (sxInv * DEPTH);
    // dx, dy 是相对玩家的偏移，加 playerPos 即世界米
    tx = ppx0 + dx;
    ty = ppy0 + dy;
  }

  // 世界边界内夹取（点到图外也应该走到贴边，而不是把 moveTo 设到无穷远）
  const lim = worldLimitM();
  const tgt = {
    x: Math.max(-lim, Math.min(lim, tx)),
    y: Math.max(-lim, Math.min(lim, ty)),
  };

  // ★ fix⑦：左键点击 = 纯移动到点击处。
  //   旧逻辑「点中怪(2.5m)自动逼近 + 点空地5m内有怪自动锁敌去打」导致玩家
  //   想点地面走人时被迫跑去打野怪——全部砍掉。
  //   攻击入口只保留：右键普攻（onRightClick）/ 技能按钮（castSkill）。

  // ★ 斧头破坏模式：点击障碍物优先破坏（不触发移动）
  if ((state.value as any)?.axeMode && tryAxeBreak(tx, ty)) return;
  autoApproachTarget.value = null;
  input.value.moveTo = tgt;
  input.value.dx = 0;
  try { (window as any).__lastClickTarget = { tgt, px, py, lv: currentLevelName.value, seg: segLv }; } catch { /* ignore */ }
  input.value.dy = 0;
  // 点下即跑 A*：给出"能不能到"的即时反馈（特效颜色），并填好路点队列
  const reachable = recomputeMoveToPath(tgt.x, tgt.y);
  pushClickFx(tgt.x, tgt.y, reachable);
}

/** ★ 方案三：右键 / 双击 普攻（@contextmenu.prevent 触发）
 *  复用 onCanvasClick 的点击检测逻辑：找最近点中的怪物，发 attack */
function onRightClick(e: MouseEvent) {
  const c = canvasEl.value;
  if (!c) return;
  const s = state.value;
  if (!s || !s.entities) return;
  const r = c.getBoundingClientRect();
  const cssX = e.clientX - r.left;
  const cssY = e.clientY - r.top;
  const ratioX = c.width / r.width;
  const ratioY = c.height / r.height;
  const px = cssX * ratioX;
  const py = cssY * ratioY;
  const ts = terrainScale.value;
  const [vw, vh] = ts.viewSizeMeters(zoom.value);
  const kInv = renderScale.value > 0 ? renderScale.value : 1;
  const Wl = Math.round(c.width / kInv);
  const Hl = Math.round(c.height / kInv);
  const sxInv = Math.max(4, Math.round(Math.max(Wl / vw, Hl / (vh * DEPTH))));
  const dx = (px / kInv - Wl / 2) / sxInv;
  const dy = (py / kInv - Hl / 2) / (sxInv * DEPTH);
  const me = s.entities.find((e) => e.side === "player");
  if (!me) return;
  const tx = me.x + dx;
  const ty = me.y + dy;
  // 找点击位置 1.5m 内最近的活敌人
  //   ★ 练习假人（trainingDummy，side=neutral）也可被点击攻击——
  //   玩家点了假人 → 后端 damage() 正常结算（打的是"自愿为敌"的目标）
  const clicked = s.entities
    .filter((e) => (e.side === "enemy" || (e as any).trainingDummy === true) && e.alive !== false)
    .map((e) => ({ e, d: Math.hypot(e.x - tx, e.y - ty) }))
    .filter(({ d }) => d < 1.5)
    .sort((a, b) => a.d - b.d)[0]?.e;
  if (clicked) { sfx.swing(); sendTick("attack", { targetId: clicked.id }); }
  else { sfx.swing(); sendTick("attack", {}); }   // ★ R5 验收修正（2026-11-14）：扇形方向严格 = 玩家朝向，不带 aim（不做自动索敌/准星转向）
}

/** 点击地面特效入队（超出上限则丢弃最旧的，避免连点导致数组无限增长） */
function pushClickFx(x: number, y: number, ok: boolean): void {
  clickFxList.push({ x, y, ok, t0: _animTick });
  if (clickFxList.length > 6) clickFxList.splice(0, clickFxList.length - 6);
}


// loadAvatar 已移除（角色身体改用 sprite sheet）

/**
 * 纵向压缩系数（2.5D 斜视角）。
 * Rotten-Soup 是正俯视：地块为正方形、纵向不做压缩。toonflow 旧值 0.62 把画面纵向压扁，
 * 表现为"地块变扁、树变矮胖"，与参照画面差距明显。v4 改为 1.0（等距俯视、正方形地块）。
 */
const DEPTH = 1.0;

// ============================================================
// 精灵资源管理（参考 pixi_game 的 PNG sprite sheet 方案）
// ============================================================

interface SpriteSheet {
  img: HTMLImageElement;
  fw: number;   // 单帧宽
  fh: number;   // 单帧高
  cols: number; // 列数
  ready: boolean;
}

/** 通用 PNG 精灵（单图或多帧横排，frameH=单帧高度） */
function loadSheet(src: string, fw: number, fh: number, cols = 1, fallbacks: string[] = []): SpriteSheet {
  const img = new Image();
  // ★ 必须先声明 sheet，再注册 onload 闭包（data URL 同步触发 onload，闭包若捕获未声明的 const 会 TDZ 抛错）
  const sheet: SpriteSheet = { img, fw, fh, cols, ready: !!(img.complete && img.naturalWidth > 0) };
  img.onload = () => { sheet.ready = true; };
  // ★ 退路链（2026-12-15）：主 URL 失败（dev 路径前缀过期 → 404 / 包内字节解码失败）时
  //   逐个换下一条。**没有退路的后果很重**：SHEET_TILESET 永远 ready=false →
  //   bakeTiledMap 返回 null → 整张 Tiled 地图都画不出来（只剩实体 + 纯色底）。
  let fi = -1;
  img.onerror = () => {
    fi++;
    if (fi < fallbacks.length) { img.src = fallbacks[fi]; return; }
    console.warn('[field-survival] sprite load failed', src.substring(0, 30));
  };
  img.src = src;
  // ★ 兜底：onload 因任何原因没触发时，再做一次同步检查（缓存命中 / 极快解码）
  if (!sheet.ready && img.complete && img.naturalWidth > 0) sheet.ready = true;
  return sheet;
}

function onReady(s: SpriteSheet, cb: () => void) {
  if (s.ready) { cb(); return; }
  if (s.img.complete && s.img.naturalWidth > 0) {
    s.ready = true; cb();
  } else {
    s.img.onload = () => { s.ready = true; cb(); };
  }
}

/** 绘制单帧：(sx,sy)为源图帧坐标 */
function drawFrame(
  ctx: CanvasRenderingContext2D,
  s: SpriteSheet,
  sx: number, sy: number,
  dx: number, dy: number, dw: number, dh: number,
) {
  if (!s.ready) return;
  ctx.drawImage(s.img, sx * s.fw, sy * s.fh, s.fw, s.fh, dx, dy, dw, dh);
}

// ----------------------------------------------------------
// 精灵加载（Rotten-Soup dawnlike 资源，相对路径引用 public/images/）
// 角色走 player_sprites/<id>.png 单图；地面/水/药水从 tileset 按 tile id 切片
// -------------------------------------------------------
const SHEET_PLAYER      = loadSheet(IMG_PLAYER, 32, 32);
const SHEET_ALLY        = loadSheet(IMG_ALLY, 32, 32);
const SHEET_ENEMY_CHAR  = loadSheet(IMG_ENEMY_CHAR, 32, 32);

// ★ tileset 大图只加载一次，所有 tile id 共用（同 Rotten-Soup 的 GameDisplay 方案）
//
// ★ 2026-10-22：改为 let + 可替换。生产环境（已安装插件）拿到数据库 map_visual 包后，
//   包内 images/compiled_tileset_32x32.png 才是权威图集 → 用 applyTilesetImage() 换掉。
//   dev 模式初值已是本地地图集 URL（/story-data 实时读盘），无需替换。
let SHEET_TILESET    = loadSheet(TILESET_URL, TILE_SIZE, TILE_SIZE, TILESET_COLS, resolveLocalTilesetFallbackUrls());

/**
 * ★ 替换图集（生产：从数据库故事视觉包取到图集字节后调用）。
 *
 * @param src  可绘制的 URL（blob: / data: / http: 均可）
 * @returns    替换是否成功（图片解码完成 → true）
 */
function applyTilesetImage(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      SHEET_TILESET = { img, fw: TILE_SIZE, fh: TILE_SIZE, cols: TILESET_COLS, ready: true };
      // ★ 地图烘焙缓存里存了旧的 tilesetImg，必须一起清，否则地面层仍是旧图
      invalidateBake();
      console.info(
        `[field-survival] 图集已替换：${img.naturalWidth}×${img.naturalHeight}（来源 ${src.slice(0, 60)}）`,
      );
      resolve(true);
    };
    img.onerror = () => {
      console.warn("[field-survival] 图集替换失败（保留当前图集）:", src.slice(0, 60));
      resolve(false);
    };
    img.src = src;
  });
}

/** 从 tileset 绘制指定 tile id */
function drawTile(
  ctx: CanvasRenderingContext2D,
  tileId: number,
  dx: number, dy: number, dw: number, dh: number,
  flipX: boolean = false,
) {
  if (!SHEET_TILESET.ready) return;
  const { sx, sy, sw, sh } = tileSrcRect(tileId);
  if (flipX) {
    // 水平翻转：先把目标区域缩放为 (-dw, dh)，再 drawImage
    ctx.save();
    ctx.translate(dx + dw, dy);
    ctx.scale(-1, 1);
    ctx.drawImage(SHEET_TILESET.img, sx, sy, sw, sh, 0, 0, dw, dh);
    ctx.restore();
  } else {
    ctx.drawImage(SHEET_TILESET.img, sx, sy, sw, sh, dx, dy, dw, dh);
  }
}

/* ============================================================
 * ★ 自定义立绘（系统→角色→实体形象 走这里）
 *
 * 复用 loadAvatar 缓存：data:URL / http / ./ 预选都已经在 cache 里，img 走
 * drawImage（与原 walk 帧一致）。walk 2 帧靠帧索引：在 sprite 64×96（2×3 宫格）
 * 上画一帧，靠 `frameIdx` 选 walk1 / walk2；预选内置图是 32×32 单图，
 * 两帧都画同一张，行为是「微微晃动」。
 * ============================================================ */
const customSpriteAnimCache = new Map<string, { frames: HTMLImageElement[]; ready: boolean; single: boolean }>();
function ensureCustomSprite(path: string): { frames: HTMLImageElement[]; ready: boolean; single: boolean } {
  const cached = customSpriteAnimCache.get(path);
  if (cached && cached.ready) return cached;
  if (cached) return cached;
  const slot = { frames: [] as HTMLImageElement[], ready: false, single: true };
  customSpriteAnimCache.set(path, slot);
  const fillSlot = (srcUrl: string) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      // 自定义立绘一律当单图，2 帧用同一张做 walk 动画（用户看到微微的呼吸晃动）
      slot.frames = [img];
      slot.ready = true;
    };
    img.onerror = () => {
      // 失败也标 ready（调用方会画「?」占位）
      slot.ready = true;
    };
    img.src = srcUrl;
  };
  // ★ sprite 资产外置（2026-11-18）：`asset:<id>` 引用 → 异步取 dataURL（fetch /plugin/data
  //   同源直取）→ 到位后填 slot；期间 slot.ready=false，调用方画占位，下一帧自动换真图。
  if (isSpriteAssetRef(path)) {
    loadSpriteAssetData(path.slice("asset:".length)).then((dataUrl) => {
      if (dataUrl) fillSlot(dataUrl);
      else slot.ready = true; // 取不到（未安装资产/接口异常）→ 占位，回退 tileset 的分支照旧
    }).catch(() => { slot.ready = true; });
    return slot;
  }
  // ★ 诡异副本立绘：走「故事包 → /maps/ 直出 → getAsset」三级退路（异步到位后填 slot）
  if (path.startsWith("dungeon-weird:")) {
    const rel = path.slice("dungeon-weird:".length);
    loadDungeonWeirdSprite(rel).then((u) => {
      if (u) fillSlot(u);
      else slot.ready = true;
    }).catch(() => { slot.ready = true; });
    return slot;
  }
  // ★ 走 resolveAssetPath：data: / http / ./ 都会被它正确处理（保留 data: 原样）
  const url = resolveAssetPath(path);
  fillSlot(url);
  return slot;
}

/* ============================================================
 * ★ 诡异副本立绘（2026-12-15）
 * ============================================================
 * 协议串：`dungeon-weird:<相对 maps/ 的路径>`，例如
 *   dungeon-weird:images/dungeon/entities/bride-boss.png
 * 为什么要自定义协议：副本立绘是**插件包内**的静态 PNG，
 *   dev-host（/maps/ 直出）、故事包（/story-data/...）、安装态（getAsset + token）
 *   三种部署形态的取图路径都不同 → 走和「专属图集」一样的多退路。
 */
const dungeonWeirdSpriteUrls = (rel: string): string[] => {
  const urls: string[] = [];
  const story = new URLSearchParams(location.search).get("story") || (window as any).__STORY__ || "";
  if (story) urls.push(`/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/maps/${rel}`);
  urls.push(`/maps/${rel}`);                                  // dev-host / 未打包场景
  urls.push(resolveAssetPath(`maps/${rel}`));                // 安装态：插件包内资源
  return urls;
};

/** 取副本立绘的可用 URL（取不到返回空串） */
async function loadDungeonWeirdSprite(rel: string): Promise<string> {
  for (const u of dungeonWeirdSpriteUrls(rel)) {
    try {
      const r = await fetch(u);
      if (!r.ok) continue;
      const b = await r.blob();
      // ★ 必须校验是真图片：SPA fallback 会把 404 变成 200 text/html
      if (b && b.size > 0 && /^image\//.test(String(b.type || ""))) return URL.createObjectURL(b);
    } catch { /* 换下一条退路 */ }
  }
  return "";
}

/**
 * ★ 诡异副本立绘绘制：**按原图宽高比**画，不压扁。
 *   AI 生成的立绘是竖版（2:3），而通用 sprite 框是正方形（1 格宽 × 1 格高）
 *   —— 直接塞进去会被拉成胖墩。这里宽度沿用实体基准宽，高度按原图比例，
 *   底部对齐脚底 → 竖版立绘保持原貌，且比普通小兵高一截（诡异感）。
 */
/**
 * ★ 诡异副本立绘兜底（2026-12-16）：宿主每拍 state 往返会把副本实体的 customSprite
 *   洗掉（makeEntity 只认固定字段），表现是场上全是兜底像素小人。
 *   权威源 state.dungeonWeird（宿主每拍都带）里有 boss/mobs/npcs 的 sprite，
 *   这里按实体 id 反查，前端现算一个 customSprite，渲染链路不依赖宿主字段是否存活。
 */
function dungeonWeirdSpriteOf(e: any): { image: string; source: string } | null {
  const id = String(e?.id || "");
  if (!id.startsWith("dungeon_") || !id.includes("_w_")) return null;
  const w = (state.value as any)?.dungeonWeird;
  if (!w || typeof w !== "object") return null;
  let sprite = "";
  if (e.dungeonBoss === true) {
    sprite = String(w.boss?.sprite || "");
  } else {
    const m = id.match(/_w_m_([^_]+)_/);
    const n = id.match(/_w_n_([^_]+)$/);
    if (m) {
      const mob = (Array.isArray(w.mobs) ? w.mobs : []).find((x: any) => String(x?.id) === m[1]);
      sprite = String(mob?.sprite || "");
    } else if (n) {
      const npc = (Array.isArray(w.npcs) ? w.npcs : []).find((x: any) => String(x?.id) === n[1]);
      sprite = String(npc?.sprite || "");
    }
  }
  return sprite ? { image: sprite, source: "dungeon_weird" } : null;
}

/**
 * ★ 副本**物件**形象兜底（2026-12-19）：与 dungeonWeirdSpriteOf 同理 ——
 *   物件实体（dungeon_<key>_it_N，副本内容面板里改的「实体形象」）的 customSprite
 *   若被 state 往返洗掉，按 state.dungeonContext.spec.interact（宿主每拍都带）现算，
 *   渲染不依赖实体字段是否存活。
 */
function dungeonPropSpriteOf(e: any): { image: string; source: string } | null {
  const dc = (state.value as any)?.dungeonContext;
  const key = String(dc?.key || "");
  const id = String(e?.id || "");
  if (!key || !id.startsWith(`dungeon_${key}_it_`)) return null;
  const list: any[] = Array.isArray(dc?.spec?.interact) ? dc.spec.interact : [];
  const it = list.find((x: any) => String(x?.kind) === String(e?.name));
  const sprite = String(it?.sprite || "");
  return sprite ? { image: sprite, source: "dungeon" } : null;
}

function drawDungeonWeirdSprite(
  ctx: CanvasRenderingContext2D,
  image: string,
  px: number, py: number, baseW: number,
  flipX: boolean, animTick: number,
): void {
  const slot = ensureCustomSprite(image);
  const img = slot.frames[0];
  const dw = Math.max(6, Math.round(baseW));
  if (!img || !img.complete || img.naturalWidth === 0) {
    // 图还没到位（异步加载中）→ 占位块，不让实体凭空消失
    ctx.save();
    ctx.fillStyle = "rgba(190, 80, 80, 0.45)";
    ctx.fillRect(px - dw / 2, py - dw, dw, dw);
    ctx.restore();
    return;
  }
  const ratio = img.naturalHeight / Math.max(1, img.naturalWidth);
  const dh = Math.max(4, Math.round(dw * ratio));
  const dx = px - dw / 2;
  const dy = py - dh + 4;
  const phase = Math.floor(animTick / 8) % 2;   // 2 帧呼吸（与角色一致）
  const yJitter = phase === 0 ? 0 : 1;
  if (flipX) {
    ctx.save();
    ctx.translate(dx + dw, dy);
    ctx.scale(-1, 1);
    ctx.drawImage(img, 0, yJitter, dw, dh);
    ctx.restore();
  } else {
    ctx.drawImage(img, dx, dy + yJitter, dw, dh);
  }
}

function drawAvatarCustomSprite(
  ctx: CanvasRenderingContext2D,
  avatarPath: string,
  dx: number, dy: number, dw: number, dh: number,
  flipX: boolean,
  animTick: number,
) {
  const slot = ensureCustomSprite(avatarPath);
  const img = slot.frames[0];
  if (!img || !img.complete || img.naturalWidth === 0) {
    // 还在加载（含 asset: 引用异步取图期）：画一个占位胶囊，避免 entity 突然消失
    ctx.save();
    ctx.fillStyle = "rgba(160, 200, 255, 0.5)";
    ctx.fillRect(dx, dy, dw, dh);
    ctx.restore();
    return;
  }
  // 2 帧 walk 循环：偶数帧正常、奇数帧向下偏 1px（保持像素感的呼吸节奏）
  const phase = Math.floor(animTick / 8) % 2;
  const yJitter = phase === 0 ? 0 : 1;
  // 整张图拉伸到 sprite 框（dw × dh），无圆形裁剪
  if (flipX) {
    ctx.save();
    ctx.translate(dx + dw, dy);
    ctx.scale(-1, 1);
    ctx.drawImage(img, 0, yJitter, dw, dh);
    ctx.restore();
  } else {
    ctx.drawImage(img, dx, dy + yJitter, dw, dh);
  }
}

/* ============================================================
 * ★ 载具实体绘制（2026-12-10 用户反馈「车的实体形象不对」）
 *   载具 png 是横版卡车图（pickup/jeep/bus/motorbike 128px 裁切），
 *   不能塞进 1 格竖版角色框（enemy_char fitDim）——按图片宽高比等比画，
 *   宽 ≈2.4m（与角色 1 格同尺度，卡车视觉上更宽更长）。加载中/失败画横向占位。
 * ============================================================ */
function drawVehicleSprite(
  ctx: CanvasRenderingContext2D,
  imagePath: string,
  px: number, py: number, ppm: number,
  flipX: boolean,
) {
  const slot = ensureCustomSprite(imagePath);
  const img = slot.frames[0];
  const vw0 = Math.max(24, Math.round(2.4 * ppm));
  if (!img || !img.complete || img.naturalWidth === 0) {
    // 还在加载（含 asset: 引用异步取图期）：横向占位胶囊
    ctx.save();
    ctx.fillStyle = "rgba(160, 200, 255, 0.5)";
    ctx.fillRect(px - vw0 / 2, py - vw0 * 0.6, vw0, vw0 * 0.55);
    ctx.restore();
    return;
  }
  const ratio = img.naturalHeight / Math.max(1, img.naturalWidth);
  const vw = vw0;
  const vh = Math.max(10, Math.round(vw * ratio));
  const vx = px - vw / 2;
  const vy = py - vh + 4;
  // ★ flipX 语义与角色路径（drawTile/drawAvatarCustomSprite）对齐：载具 png 原图车头朝左
  //   （pickup/jeep/bus/motorbike 均然），朝右走才镜像。2026-12-10 修「反向是反的」：
  //   原实现收 facingLeft 且朝左时镜像，等于把车头永远翻到运动方向的背面。
  if (flipX) {
    ctx.save();
    ctx.translate(vx + vw, vy);
    ctx.scale(-1, 1);
    ctx.drawImage(img, 0, 0, vw, vh);
    ctx.restore();
  } else {
    ctx.drawImage(img, vx, vy, vw, vh);
  }
}

/* ============================================================
   * ★ 面部朝向标识 + 小电筒光锥（2026-10-20）
 * · 8 方向 snap（0/45/90/.../315），把 facingDeg 取最近 45°
 * · 在 sprite 中心前 1/3 处画一个**半透明伞形光锥**（5 段扇形叠加）
 *   + 中心**箭头** (》 形) 表方向，颜色按 side 区分：player=暖黄，
 *   ally=青绿，enemy=冷红，neutral=灰蓝
 * · 调用方：drawEntity / drawMonster 各自在 sprite 绘制完后调用一次
 * ============================================================ */
function snapFacing8(facingDeg: number): number {
  const a = ((facingDeg % 360) + 360) % 360;
  return Math.round(a / 45) * 45 % 360;
}
function facingColor(e: Entity): { cone: string; arrow: string; } {
  switch (e.side) {
    case "player": return { cone: "rgba(255, 220, 130, ", arrow: "rgba(255, 200, 80, " };
    case "ally":   return { cone: "rgba(120, 220, 170, ", arrow: "rgba(80, 200, 140, " };
    case "enemy":  return { cone: "rgba(255, 110, 110, ", arrow: "rgba(255, 80, 80, " };
    case "neutral":return { cone: "rgba(180, 200, 230, ", arrow: "rgba(140, 170, 220, " };
    default:       return { cone: "rgba(200, 200, 220, ", arrow: "rgba(160, 160, 180, " };
  }
}
function drawFacingCone(
  ctx: CanvasRenderingContext2D,
  e: Entity,
  px: number, py: number, dw: number, dh: number,
): void {
  if (!Number.isFinite(e.facing)) return;
  const dir = snapFacing8(e.facing);
  // 死亡渐隐阶段不画
  if ((e as any).deathMs && (e as any).deathMs > 0) return;
  const color = facingColor(e);
  // 光锥长度 = 角色身高 × 0.9，半角 30°；呼吸动一点让伞形不死板
  const reach = Math.max(20, dh * 0.9);
  const half = Math.PI / 6;
  // 锚点：sprite 中心略低（脚踝处），锥体朝 dir 延伸
  const ax = px;
  const ay = py - dh * 0.05;
  const rad = dir * Math.PI / 180;
  // 呼吸 alpha 5% 起伏（不动 facing）
  const t = (typeof _animTick === "number" ? _animTick : 0) % 60;
  const breath = 0.42 + 0.04 * Math.sin(t / 9.5);
  ctx.save();
  applyPixelPerfect(ctx);
  // 半透明伞形扇形（5 段叠加，每段 12°，从中心高亮到边缘衰减）
  const layers = 5;
  for (let i = 0; i < layers; i++) {
    const k = (i + 1) / layers;          // 1=中心 … 5=边缘
    const a0 = rad - half * k;
    const a1 = rad + half * k;
    const r = reach * (0.65 + 0.35 * k);  // 边缘段延展略长
    ctx.globalAlpha = breath * (0.55 - 0.08 * k);
    ctx.fillStyle = color.cone + "0.55)";
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.arc(ax, ay, r, a0, a1, false);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = breath;
  // 中心箭头（与朝向同向）—— 用三角形绘制与 » 箭头同形态
  // ★ 2026-10-21 用户反馈箭头太显眼：填充 alpha 0.95→0.32，描边一并淡化
  const ar = reach * 0.42;       // 箭头起点到 tip 的距离
  const aw = Math.max(6, dh * 0.18); // 箭头翼展
  const tipX = ax + Math.cos(rad) * ar;
  const tipY = ay + Math.sin(rad) * ar;
  // 翼端（在垂直于朝向方向两侧偏移）
  const nx = -Math.sin(rad);
  const ny = Math.cos(rad);
  const tailX = ax - Math.cos(rad) * (ar * 0.45);
  const tailY = ay - Math.sin(rad) * (ar * 0.45);
  ctx.fillStyle = color.arrow + "0.32)";
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);                        // 箭头尖
  ctx.lineTo(tailX + nx * aw, tailY + ny * aw);  // 尾翼左
  ctx.lineTo(tailX, tailY);                       // 尾中（V 字形凹陷）
  ctx.lineTo(tailX - nx * aw, tailY - ny * aw);  // 尾翼右
  ctx.closePath();
  ctx.fill();
  // 描边让箭头在浅色背景也看得清（同步淡化，避免抢眼）
  ctx.globalAlpha = Math.min(1, breath * 0.6);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.18)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

/* ============================================================
 * ★ 城镇建筑像素艺术绘制（与 Rotten-Soup mulberryTown.json 同构）
 *
 * 瓦片类型：
 *   - 屋顶（顶行）：左 / 中 / 右 = 9184 / 9185 / 9186（带斜面封边）
 *   - 墙体（中间行）：左 / 中 / 右 = 9304 / 9305 / 9306
 *   - 墙底（最底行）：9310（带阴影描边）
 *   - 门：9425（占 2 行高，靠最底，门口朝南）
 *   - 窗：9424 / 9426
 *   - 室内地面：9189（用于最底行中间 / 室内细节）
 *
 * 每种建筑 kind 有不同的尺寸与内部格局：
 *   - inn   6×7 大屋：屋顶 2 行 + 墙 4 行（含 2 行门面）+ 底 1 行
 *   - shop  5×6 中型铺面
 *   - house 4×5 标准民居
 *   - well  2×2 水井（特殊：圆顶石井）
 * ============================================================ */
interface TownBuilding {
  id: string;
  kind?: string;
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 选瓦片：列索引 → (左/中/右) 屋顶 / 墙顶 / 墙底
 * 行索引：
 *   0        = 屋顶顶行（只有左 / 中 / 右三块）
 *   1        = 屋顶中行（同 0）
 *   2..h-2   = 墙身
 *   h-1      = 墙底
 *   门窗放 2..h-2 中间一行（朝南/朝相机）。
 */
function drawTownBuildingTiles(
  ctx: CanvasRenderingContext2D,
  b: TownBuilding,
  ppm: number,                 // pixels per meter（=每瓦片边长）
  wx2px: (x: number) => number,
  wz2py: (z: number) => number,
) {
  const kind = b.kind || "house";
  const w = Math.max(2, b.w | 0);
  const h = Math.max(2, b.h | 0);
  const cx = wx2px(b.x);
  const cy = wz2py(b.y);
  const tile = Math.max(4, Math.round(ppm)); // 单瓦片像素边长（与角色同尺度）
  const bw = w * tile;     // 建筑总宽（像素）
  const bh = h * tile;     // 建筑总高（像素）
  const x0 = cx - bw / 2;  // 建筑最左
  const y0 = cy - bh + 4;  // 建筑最上（与原"building"装饰物同一锚点）

  // —— 水井：单独绘制（圆顶石井 + 水面），不画方屋 ——
  if (kind === "well") {
    drawWellPixel(ctx, x0, y0, bw, bh, tile);
    return;
  }

  // 行类型：
  //   0            → 屋顶顶行
  //   1            → 屋顶中行
  //   2 .. h-2     → 墙身（门窗在此）
  //   h-1          → 墙底
  for (let row = 0; row < h; row++) {
    const ty = y0 + row * tile;
    for (let col = 0; col < w; col++) {
      const tx = x0 + col * tile;
      const isLeft   = col === 0;
      const isRight  = col === w - 1;
      const isMiddle = !isLeft && !isRight;
      const doorCol  = (w / 2) | 0;        // 朝南的门在中列
      const isDoorCol = isMiddle && col === doorCol;

      // 行 0/1：屋顶
      if (row === 0 || row === 1) {
        const tileId = isLeft
          ? TILE_HOUSE_ROOF_LEFT_ID
          : (isRight ? TILE_HOUSE_ROOF_RIGHT_ID : TILE_HOUSE_ROOF_MID_ID);
        drawTile(ctx, tileId, tx, ty, tile, tile);
        continue;
      }

      // 行 h-1：墙底
      if (row === h - 1) {
        drawTile(ctx, TILE_HOUSE_BOTTOM_ID, tx, ty, tile, tile);
        continue;
      }

      // 行 2 .. h-2：墙身
      //   - 左 / 右：墙顶左 / 右（带尖角）
      //   - 中列 + 是"门面行"：门（占两行 → 第二行重复画门，营造 2 格高门洞）
      //   - 中列 + 是"窗行"：窗（仅 shop / inn 偶数行放窗）
      //   - 其余：墙顶中
      const facadeRow = row === h - 2;       // 紧贴墙底的那行 = 门面行
      const windowRow = (kind === "shop" || kind === "inn") && !facadeRow && (row % 2 === 0);

      if (isLeft) {
        drawTile(ctx, TILE_HOUSE_TOP_LEFT_ID, tx, ty, tile, tile);
      } else if (isRight) {
        drawTile(ctx, TILE_HOUSE_TOP_RIGHT_ID, tx, ty, tile, tile);
      } else if (isDoorCol && facadeRow) {
        drawTile(ctx, TILE_HOUSE_DOOR_ID, tx, ty, tile, tile);
      } else if (isDoorCol && row === h - 3) {
        // 门洞上方再画一行门（与门面行连成 2 格高门洞）
        drawTile(ctx, TILE_HOUSE_DOOR_ID, tx, ty, tile, tile);
      } else if (windowRow && (col === doorCol - 1 || col === doorCol + 1)) {
        // 门两侧的格子放窗
        drawTile(ctx, col < doorCol ? TILE_HOUSE_WINDOW_ID : TILE_HOUSE_WINDOW_RIGHT_ID, tx, ty, tile, tile);
      } else {
        drawTile(ctx, TILE_HOUSE_TOP_MID_ID, tx, ty, tile, tile);
      }
    }
  }
}

/**
 * 水井像素艺术：
 *   - 2×2 水井用 4 个瓦片拼出"石井 + 水面"：
 *     [木井栏顶] [木井栏顶]
 *     [石块环]   [水面]
 *   - tileset 中没有专用井 tile，借用屋顶中（9185）+ 墙底（9310）+ 水（4500）组合。
 */
function drawWellPixel(
  ctx: CanvasRenderingContext2D,
  x0: number, y0: number, bw: number, bh: number, tile: number,
) {
  // 左上 / 右上：木井栏顶（屋顶中瓦片作为占位；没有专用井栏 tile，借用屋顶木纹）
  drawTile(ctx, TILE_HOUSE_ROOF_MID_ID, x0,             y0,             tile, tile);
  drawTile(ctx, TILE_HOUSE_ROOF_MID_ID, x0 + tile,     y0,             tile, tile);
  // 左下：石块（墙底瓦片带阴影边）
  drawTile(ctx, TILE_HOUSE_BOTTOM_ID,   x0,             y0 + tile,      tile, tile);
  // 右下：水面
  drawTile(ctx, TILE_WATER_ID,          x0 + tile,     y0 + tile,      tile, tile);
  // 井口轮廓：在水面中心画一个深色圆点（井口黑眼）
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,.55)";
  ctx.beginPath();
  const cx = x0 + tile + tile / 2;
  const cy = y0 + tile + tile / 2;
  ctx.arc(cx, cy, tile * 0.22, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ★ 像素艺术：用 imageSmoothingEnabled=false 保证像素清晰（不模糊）
function applyPixelPerfect(ctx: CanvasRenderingContext2D) {
  // ★ fix④：跟随「像素风」复选框——关闭时若仍强制 imageSmoothingEnabled=false，
  //   每帧绘制都会把它改回去，复选框就失效了。
  ctx.imageSmoothingEnabled = !pixelMode.value;
  if (!pixelMode.value) {
    try { (ctx as any).imageSmoothingQuality = "high"; } catch { /* ignore */ }
  }
}

// 地图装饰物（树木、水体、花木）位置 —— 优先从 mulberryTown.json 加载
interface Decoration { x: number; y: number; kind: "tree" | "water" | "bush" | "mushroom" | "flower" | "pot" | "rock" | "dead_tree" | "building" | "npc" | "fence" | "furniture" | "farm" | "road" | "portal"; id: string; variant?: number; name?: string; tileId?: number; layer?: number; npcObjId?: number }
const mapDecorations = ref<Decoration[]>([]);
/** 装饰物按 chunk 索引（key = "cx,cz"）——按区域加载时只取当前 loaded_chunks 内的 */
const decorationsByChunk = new Map<string, Decoration[]>();

/** ★ 当前关卡名 + 切图中标记（防止重复触发）
 *  起始值仅为同步占位：onMounted 时会被 maps/first.map.json 的 start_map.value 覆盖
 *  （缺失 / 读取失败 → 回退 DEFAULT_START_LEVEL，即 "Mulberry Town"）。
 *  关卡切换的唯一入口是场景内 portal（LEVEL_TRANSITION）；宿主 theme 不参与切图。 */
const currentLevelName = ref(DEFAULT_START_LEVEL);
/** ★ 2026-12-21：真正已载入 mapCfg 的关卡名（switchLevel 落地 / onMounted 起始关）。
 *   DEFAULT_START_LEVEL 是路段占位名（convoySeg1）——「名字指向某段」不等于「该段地图已加载」：
 *   只 prepare 不 switchLevel 时 currentLevelName 已同名，但 mapCfg 仍是兜底图 → 不能用
 *   currentLevelName 单独判「已就位」（会让 restoreConvoySegment 误以为落地成功而跳过切段）。 */
let loadedLevelName = "";
/**
 * ★ 路段地图生成状态 → toast（2026-12-12 用户反馈「重新生成样例图的路段地图失败」却啥也不提示）：
 *   状态变化时把**失败原因**直接说出来。watch 源是 currentLevelName 的派生 computed，
 *   必须放在 currentLevelName 声明之后（setup 期 watch 立即取源 → 放前面会 TDZ）。
 */
watch(sysSegGenState, (s) => {
  if (!s) return;
  if (s.state === "failed") showToast(`⚠ 路段地图生成失败：${s.reason || "未知原因"}`, 6000);
  else if (s.state === "ok") showToast(`✓ 路段地图已生成${s.reason ? "：" + s.reason : ""}`);
});
/** ★ 驾驶中进段油耗（口径同 convoy_vehicle.py：每段 6 × 天气倍率）。
 *  注意：watch 源是 currentLevelName，必须放在其声明之后（setup 期 watch 会立即取一次源，
 *  放前面会 TDZ：Cannot access 'currentLevelName' before initialization）。 */
watch(currentLevelName, (lv) => {
  if (!rideState.vehicleId || rideState.mode !== "drive") return;
  window.setTimeout(() => {
    const card = getVehicle(rideState.vehicleId || "");
    if (!card || rideState.mode !== "drive") return;
    const ref = parseSegmentLevel(lv);
    const meta = ref ? getSegMeta(state.value, ref.seg, ref.variant) : null;
    const broke = consumeFuelForSegment(card, String(meta?.weather || "晴"));
    if (broke) {
      sendTick("convoy_vehicle_board", { op: "off" });
      exitRide();
      showToast("⚠ 油料耗尽，载具瘫痪");
    }
  }, 400);
});
/** ★ 副本进入中标志复位（2026-12-14）：切图后允许在下一段再次触发副本门 */
watch(currentLevelName, (lv) => {
  dungeonEnterPending = false;
  // ★ 地点发现（缺口③）：走到某一段 → 自动发现那段的地点
  void discoverPlacesForSegment(String(lv || "")).then((found) => {
    for (const t of found) showToast(`🗺 发现了「${t}」`, 2600);
  });
});
/** ★ 2026-12-09 用户要求：驾驶/乘坐中进段，载具跟着带过去（不能没了）。
 *  实体表随切图重建（宿主切段清 entities），veh_ 不在新段实体表 → 检测到缺失就
 *  按玩家落点补召 + 重挂 board 态（宿主 summon 按 id 幂等，重复发不会刷出双车；
 *  board 同值覆盖同样幂等）。油尽由上面的油耗 watch 先行下车，这里自然跳过。 */
watch(currentLevelName, () => {
  if (!rideState.vehicleId) return;
  const vid = rideState.vehicleId;
  const tryResummon = (attempt: number): void => {
    if (rideState.vehicleId !== vid) return;            // 已下车/换车
    const ents = ((state.value?.entities || []) as any[]);
    const card = getVehicle(vid);
    if (!card || vehicleStateOf(card) === "broken") return;
    const me = ents.find((e) => e.side === "player");
    if (!me) {                                           // 新段玩家实体还没回流，稍后重试
      if (attempt < 5) window.setTimeout(() => tryResummon(attempt + 1), 500);
      return;
    }
    // ★ 2026-12-10 修「载具切段后停在旧位置（看着像丢了）」：旧逻辑「实体还在就 return」
    //   → 实体跨段存活但**坐标仍是上一段的米制**（新段里等于几十米外），永远不归位。
    //   现在：实体在但离玩家太远（>8m）→ 先 desummon 再按新落点 summon（宿主 summon 幂等，
    //   所以必须先移除）；实体确实跟着玩家（宿主 tick 跟随，坐标≈玩家）→ 不动它。
    const vehEnt = ents.find((e) => String(e.id) === `veh_${vid}` && e.alive !== false);
    const farFromPlayer = vehEnt ? Math.hypot(vehEnt.x - me.x, vehEnt.y - me.y) > 8 : false;
    if (vehEnt && !farFromPlayer) return;                // 实体在且跟着玩家 → 无需处理
    if (vehEnt) {
      // 旧位置的车先收回（summon 幂等：已存在则不重建 → 必须先移除）
      sendTick("convoy_vehicle_desummon", { vehicleId: vid });
    }
    const spot = freeEnemySpot(me.x, me.y);              // 骑行中车在人身下，吸附可走格防墙
    sendTick("convoy_vehicle_summon", {
      vehicleId: vid, name: card.name, image: card.image,
      hp: card.hp, hpMax: card.hpMax, mp: card.mp, mpMax: card.mpMax, atk: card.atk, def: card.def, level: card.level,
      x: spot.x, y: spot.y,
    });
    const driverNpc = card.driverPerm && memberOnField(card.driverPerm) ? card.driverPerm : null;
    sendTick("convoy_vehicle_board", { op: "on", mode: rideState.mode, vehicleId: vid, driverNpc, passengers: card.passengersTemp });
    showToast(`「${card.name}」已随车进入新路段`);
  };
  window.setTimeout(() => tryResummon(0), 900);
});
const levelSwitching = ref(false);
// ★ 车队路段：开局生成遮罩 / 岔路选择弹层
const segLoading = ref(false);
const forkPick = ref<{ seg: number; options: string[] } | null>(null);
/** 切图过渡期标记（true = 本帧正在切图，丢弃所有旧图怪） */
const switchingLevel = ref(false);
/** 开局视觉包接管重载（同关卡内容替换）：与 switchingLevel 共用加载遮罩 */
const mapReloading = ref(false);
/** 地图加载遮罩可见性：portal 切图 / 传送跨图（switchLevel → switchingLevel）
 *  + 开局接管重载（mapReloading）。同图传送纯挪坐标，不触发遮罩。 */
const mapLoadingVisible = computed(() => switchingLevel.value || mapReloading.value);
/** ★ 最近一次切图完成时刻（ms）。onHostState 的 isLevelSwitch 兜底用它区分
 *   「切图后宿主还没采纳新怪的过渡帧」（不能丢刚 push 的新图怪）和
 *   「真·回老图场景」（老怪不能跟人）。 */

/* ============================================================
   ★ 修复③：本地敌怪「世代号」（刷怪权威统一的关键）
   ------------------------------------------------------------
   前端按地图数据生成的 mapmob_ / localmob_ / zone_ 敌怪是"前端权威集合"，
   宿主进程看不到它们，只知道自己 WORLD_REGIONS（±1500 m）里那份实体表 ——
   于是前端在森林（Tiled 60×40 m）里刷出的怪，宿主既不移动也不结算，
   表现为"野怪不攻击 / 玩家打不到野怪"。

   统一方案：前端在敌怪集合"结构性变化"时把整份清单上报宿主
   （switchLevel 重建、波次补怪、兜底补怪），宿主据此重建敌怪表，
   再由宿主统一跑 AI + 命中结算，最终位姿随 state 回流前端渲染。
   ============================================================ */
let localMobsEpoch = 1;        // 本地敌怪集合的版本号（每次重建 +1）
let localMobsSentEpoch = 0;    // 已上报给宿主的版本号（避免每帧重复上报）
/** 已在前端阵亡、等待宿主确认删除的本地敌怪（防止宿主整份推送把它们原地复活） */
const deadLocalEnemyIds = new Set<string>();
/**
 * ★ fix⑧：本图野怪世代时间戳（mapmob_<TiledId>_<ts> 的第三段 ts）。
 *   switchLevel 建新图怪时写入；合并宿主回推 / 上报 localEnemies 时只认本世代——
 *   后端回流的怪 id 同为 mapmob_* 前缀（它们当初就是前端上报的），仅凭前缀无法
 *   区分"新图刚建的怪"和"后端在途的旧图怪"。切图瞬间后端还在推旧图 state，
 *   旧图怪被 onHostState 合并塞回 state.entities → localEnemiesPayload 又把它们
 *   上报 → 后端 fix⑦ 又重建 → 反复切图怪越积越多（城镇也出现森林怪）。
 *   以本图世代 ts 过滤后，旧图怪一律视为宿主在途残留，既不合并也不上报。
 */
let currentMapMobTs = "";
/** id 是否本图世代（mapmob_<TiledId>_<ts>，后缀 ts === currentMapMobTs） */
function isCurrentMapMob(id: unknown): boolean {
  const v = String(id ?? "");
  if (!v.startsWith("mapmob_")) return false;
  if (!currentMapMobTs) return true;   // 无世代标记（旧存档/异常态）→ 退回旧行为
  return v.endsWith("_" + currentMapMobTs);
}
function bumpLocalMobsEpoch(): void {
  localMobsEpoch += 1;
  deadLocalEnemyIds.clear();
}

/**
 * ★ game.md 68-69（野怪刷新机制）：
 *   不离开地图不会刷新；离开当前地图 30 秒后重新生成野怪。
 *   levelLeaveState 记录每张图"上次离开时刻 + 离开时的死怪 id 集合"，
 *   switchLevel 再进图时据此决定死怪是保持死亡（<30s）还是重生（≥30s）。
 */
interface LevelLeaveRecord { leftAt: number; deadIds: Set<string>; }
const levelLeaveState = new Map<string, LevelLeaveRecord>();
/** 重建本图野怪时应保持死亡的怪（Tiled object id），由 switchLevel 设置 */
let pendingDeadMobIds: Set<string> = new Set();

/* ============================================================
   ★ 安全区 / 本地怪物信息发布（供 standalone mockHost 复用 App 侧判定）
   ============================================================ */

/**
 * ★ 当前关卡的区域列表（zone 名称已按当前地图修正）。
 *
 * 修复「所有地图中央都显示『晨曦镇』」：
 *   宿主开局把一份固定的区域表（城镇 + 6 野区）写进 state.map.zones，
 *   其中城镇名硬编码为「晨曦镇」→ 切到森林/墓地/地牢后，
 *   地图中央依旧显示「晨曦镇」三个字，纯属串图。
 *   这里统一取 zones 并把 safe 区（城镇）的名字换成**当前地图的显示名**，
 *   非 safe 的野区名（东岭林场 / 西北矿丘…）保持不变。
 *
 * 主地图绘制、小地图绘制、当前区域判定、兜底刷怪判定都走这里，
 * 保证「区域名」在各处的口径一致（否则怪物的 zoneName 记账会对不上）。
 */
function resolvedZones(): Array<any> {
  // ★ 路段模式：程序生成路段没有 zone 概念，state.map / mapCfg 残留的 fs 旧图
  //   zone（安全区/危险区）一律不生效——否则 minimap 上画出张冠李戴的彩色
  //   区域圈（2026-12-05 用户实测指出），刷怪点也会被残留安全区推到怪位置。
  if (isSegmentLevel(currentLevelName.value)) return [];
  const raw = ((state.value?.map?.zones?.length ? state.value.map.zones : mapCfg.value?.zones) || []) as Array<any>;
  if (!raw.length) return raw;
  // 城镇显示名：优先当前地图的中文显示名，其次当前关卡名，都没有就不改（保持原名）
  const mapLabel = (() => {
    try { return (getLevelDisplayName(currentLevelName.value) || "").trim(); } catch { return ""; }
  })();
  if (!mapLabel) return raw;
  return raw.map((z) => (z?.kind === "safe" ? { ...z, name: mapLabel } : z));
}

/** ★ 路段出生点安全区半径（米）：圈内玩家受保护（野怪不追击/不攻击），刷怪点被推离 */
const SEG_SPAWN_SAFE_R_M = 12;

/**
 * ★ 路段模式出生点安全区（2026-12-21 修「出生点旁刷 BOSS 贴脸杀 → 死亡循环」）。
 *   受设置开关控制（系统面板-路段-「出生点安全区」，默认关——用户定：
 *   「默认无安全区，不打勾」）。开启后以路段地图的 PLAYER/SPAWN_POINT
 *   （mapCfg.playerSpawn，与 switchLevel 落点同源）为圆心生成圆形安全区，
 *   语义与城镇 safe 区一致：
 *   - mockHost（standalone）：玩家在圈内 → 野怪不追击、不攻击，区内的怪被推出；
 *   - App 兜底刷怪落点被 pushOutsideSafeZones 推出圈外（出生点旁不再刷怪）；
 *   - 宿主 entry.js（--conn/dev-host AI 权威）：localEnemiesPayload 每 tick 上报
 *     safeZones，宿主 AI 同口径不追不攻+推出。
 *   非路段模式 / 开关关闭时返回 []（城镇/森林沿用地图自带 zones，互不影响）。
 */
function segmentSpawnSafeZones(): Array<any> {
  if (!isSegmentLevel(currentLevelName.value)) return [];
  if (!getSegmentSafeZone()) return [];   // ★ 设置开关（默认关）：不打勾 = 无安全区
  const sp = mapCfg.value?.playerSpawn as { x?: number; y?: number } | undefined;
  if (!sp || !Number.isFinite(Number(sp.x)) || !Number.isFinite(Number(sp.y))) return [];
  return [{
    name: "出生点",
    x: Number(sp.x),
    y: Number(sp.y),
    r: SEG_SPAWN_SAFE_R_M,
    kind: "safe",
    refresh_rate: 0,
  }];
}

/** 当前关卡的 safe zone（无则空数组） */
function activeSafeZones(): Array<any> {
  // ★ 路段模式：安全区 = 出生点圈（mapConfig 的 playerSpawn）；残留 fs 图 zone 不参与
  const seg = segmentSpawnSafeZones();
  if (seg.length) return seg;
  return resolvedZones().filter((z) => z?.kind === "safe");
}

/**
 * ★ 把"当前关卡有哪些 safe zone"发布到 window，供同窗口的 mockHost 使用。
 *   mockHost 此前把 overworld.json 的整图当成城镇 safe 区（整张地图都是安全区），
 *   于是玩家在森林里也被判定为"在安全区"→ 波次不刷、野怪不追。
 */
function publishSafeZones(cfg: { zones?: any[] } | null | undefined): void {
  try {
    // ★ 路段模式：只发布"出生点安全区"（segmentSpawnSafeZones）——残留的 fs 图 zone
    //   （如「城镇」）依然一律不发（2026-12-05 防护保留）。spawn 区让 mockHost 判定
    //   "玩家在出生点旁 → 野怪不追不攻、区内的怪被推出"（2026-12-21 修出生点旁
    //   BOSS 贴脸杀 → 死亡循环）。
    const zones = isSegmentLevel(currentLevelName.value)
      ? segmentSpawnSafeZones()
      : (((cfg?.zones || []) as Array<any>).filter((z) => z?.kind === "safe"));
    (window as any).__mapSafeZones = zones;
  } catch { /* ignore */ }
}

/**
 * ★ 发布"当前关卡半宽/半高"（米），供同窗口 mockHost 把刷怪落点夹进本图范围。
 *   否则 mock 会按默认 3000×3000 世界刷怪，森林（60×40）里刷出来的怪在图外。
 */
function publishMapBounds(cfg: { size?: number[] } | null | undefined): void {
  try {
    const size = (cfg?.size as number[] | undefined) ?? [3000, 3000];
    (window as any).__mapHalfSize = {
      lx: Math.max(1, (size[0] ?? 3000) / 2 - 1),
      ly: Math.max(1, (size[1] ?? 3000) / 2 - 1),
    };
  } catch { /* ignore */ }
}

/**
 * ★ 把"App 侧本地敌怪"以拉取式钩子暴露给同窗口的 mockHost。
 *   mockHost 每 100ms 会用自己那份 state 整份覆盖前端，而它并不知道 App 生成的
 *   mapmob_* / localmob_* / zone_* 敌怪（森林野怪就是 mapmob_*）→ 会被整份覆盖抹掉。
 *   钩子让 mock 在推送前把它们并入自己的 state，从而"刷得出 + 会追人 + 能击杀"。
 *   真实宿主下该钩子无副作用（宿主进程读不到 window）。
 */
function publishLocalMapMobs(): void {
  try {
    (window as any).__collectLocalEnemies = () => {
      const list = ((state.value?.entities || []) as Array<any>).filter(
        (e) =>
          // ★ 练习假人（trainingDummy）也算「本地权威实体」——
          //   它 side=neutral（不主动攻击），但由前端 switchLevel 生成，
          //   不上报的话宿主/mock 的 state 会把它整份覆盖掉（mock 的 syncAppEntities 只同步本地实体）。
          (e?.side === "enemy" || (e as any)?.trainingDummy === true) &&
          typeof e?.id === "string" &&
          (e.id.startsWith("mapmob_") || e.id.startsWith("localmob_") || e.id.startsWith("zone_")),
      );
      return list.map((e) => ({ ...e }));
    };
  } catch { /* ignore */ }
}

/**
 * ★ 修复③：把"本地敌怪清单 + 本地地图半宽半高"组装成 tick 上报载荷。
 *   仅当世代号变化时返回非 null（结构性变化才上报，避免每帧重复发送大数组）。
 *   bounds 用于让宿主把野怪 AI 的移动/归位/游荡夹进本图范围（森林只有 ±29 m），
 *   否则宿主的 MOB_WANDER_R_M=8 / MOB_DISENGAGE_M=12 会把怪推出玩家可走区域。
 */
function localEnemiesPayload(): { epoch: number; bounds: { lx: number; ly: number }; safeZones: any[]; list: any[] } {
  // ★ 每帧都发（宿主按 epoch 变化才重建敌怪表，不会重复刷）。
  //   即使本帧 mapmob 数量为 0（城镇）也发空清单，dev-host 必须收到才清空 server 侧残留。
  // ★ fix⑧：mapmob_ 只认本图世代（isCurrentMapMob）——切图瞬间后端在途的旧图怪
  //   会经 onHostState 合并回流进 state.entities（id 同为 mapmob_* 前缀），若不过滤
  //   会被再上报 → 后端重建 → 反复切图怪越积越多（城镇也出现森林怪）。
  //   zone_/localmob_ 仍按前缀（它们不在 mapmob 世代体系内，但同样可能被回流——
  //   一并在切图过渡期由 switchingLevel 分支丢弃，见 onHostState）。
  //   ★ fix（模拟实战假人不攻击）：**练习假人无论 side 必须上报** ——
  //   假人平时 side=neutral，若只报 side==="enemy"，宿主敌怪表里根本没有假人：
  //   ① 玩家攻击走宿主 case "attack" 的 trainingDummy 特判 → 目标不在表里 → 打不到；
  //   ② 脚本 setField(side:"enemy") 后 epoch 不变 → 宿主永远收不到这份更新
  //     → 「模拟实战」假人不追击不攻击（实测：duel 假人站着不动）。
  //   假人进宿主表后：stand 模式由宿主 AI 守卫原地不动；duel 模式走正常敌人 AI。
  // ★ 2026-12-21 修「副本里混入路段的入侵种野怪」：
  //   在副本里时，路段怪（localmob_fresh_*/zone_/mapmob_）**不上报**——
  //   它们属于路段（进副本时宿主已 park 到原路段），上报会被宿主按清单重建进副本。
  //   副本的敌怪权威是宿主落地的 dungeon_* 实体，与本清单无关。
  const inDungeon = !!((state.value as any)?.dungeonContext);
  const list = ((state.value?.entities || []) as Array<any>).filter(
    (e) =>
      typeof e?.id === "string" &&
      // ★ 副本内：只允许载具（veh_*）继续上报，其余本地实体一律不上报
      (!inDungeon || e.id.startsWith("veh_")) &&
      // ★ 副本实体（dungeon_*）是**宿主权威实体**（宿主 sys_dungeon_enter 手写并管其生命周期）。
      //   一旦上报，宿主 applyLocalEnemies 会把它**重建**成普通野怪（makeEntity 只带 id/name/hp/level）
      //   → dungeonKey / dungeonBoss / phases / onHit 全丢 → boss 三阶段免疫与「怪的 onHit 触发规则」失效。
      //   所以副本实体不进前端敌怪清单。
      !String(e.id).startsWith("dungeon_") &&
      // ★ 2026-12-12「杀不死的野怪」第一道前端防线：死亡淡出中的尸体（hp<=0/alive=false，
      //   宿主回推同步产物）与已判定死亡的本地敌怪（deadLocalEnemyIds）不再上报 ——
      //   否则淡出窗口内 payload 持续到达，宿主重建循环会把 0 血尸体重建成活怪
      //   （满血僵尸=杀不死+反复掉宝箱；1 血僵尸=回扣血+锁血）。
      //   宿主侧铁底线是 killedLocalMobIds（见 entry.ts damage() 击杀记账），此处为流量兜底。
      (e as any).alive !== false &&
      !((Number(e?.hp) <= 0 && e?.side === "enemy")) &&
      !deadLocalEnemyIds.has(e.id) &&
      ((e as any)?.trainingDummy === true ||
        (e?.side === "enemy" &&
          (isCurrentMapMob(e.id) || e.id.startsWith("localmob_") || e.id.startsWith("zone_")) ||
        // ★ 剧情·路段·发言（2026-12-10 验证修复）：进段 30% 掷骰刷出的 boss
        //   id=mapmob_boss_xxx（无 _<世代> 后缀）→ isCurrentMapMob=false → 从不
        //   上报宿主 → 宿主下一拍回推权威 state 把它冲掉 →「boss 现身」toast
        //   刚弹完 boss 就消失（实测 09:28 toast 有、entities 无 boss）。
        //   boss 走 mapmob_ 前缀，宿主 isLocalEnemyId 本就认它，补上即可收编。
        (e as any)?.is_boss === true ||
        // ★ 任务栏（2026-12-10 用户报「看见了任务板提示，路上没有任务板」同款坑）：
        //   kill 任务目标 id=mapmob_qt_*（无世代后缀、无 is_boss）→ 不上报 → 宿主回推
        //   冲掉 → 任务怪看不见也没法打。宿主 isLocalEnemyId 认 mapmob_ 前缀，补上收编。
        e.id.startsWith("mapmob_qt_") ||
        // ★ NPC 面板·入侵种（2026-12-12 用户报「没有生成到地图」）：面板召唤/落地
        //   的实体 id=mapnpc_pfresh_*（side=enemy、无世代后缀）→ 不上报 → 宿主回推
        //   冲掉（实体闪一下就没了）。补上收编：宿主接管 AI/战斗，实体持久回推。
        e.id.startsWith("mapnpc_pfresh_") ||
        // ★ 载具 veh_*（2026-12-10 修「驾驶中载具不跟玩家走」）：载具实体是前端权威，
        //   但**必须进宿主实体表**——宿主 step() 的「驾驶态车体吸附玩家位姿」
        //   （entry.ts:3293 veh.x = player.x）按 id 在宿主 entities 里找车；
        //   不上报 → 宿主表里没有 veh_ → 跟随逻辑找不到车 → 车停在原地（看着像丢了）。
        //   注意：载具不是「敌怪」，不进宿主敌怪 AI，只进实体表做跟随/受击改判。
        e.id.startsWith("veh_"))),
  );
  // ★ 修复（bounds 恒为 0）：此前写的是 clampToMapBounds(0, 0) —— 那是把「点 (0,0)」
  //   夹进边界后返回的点，永远是 {x:0,y:0}，于是上报的 bounds 恒为 {lx:0,ly:0}，
  //   宿主 applyLocalEnemies 里 `if (lx>0 && ly>0)` 两段全部失效：
  //     ① mapBounds 永远 null → 野怪 AI/游荡/归位不夹进本图范围；
  //     ② 宿主在世界野区（240~480m）自刷的怪从不被清理 → 小图里满屏无关野怪。
  //   这里应上报的是「边界半宽/半高」本身（森林 60×40 → ±29/±19）。
  const __size = (mapCfg.value?.size as number[] | undefined) ?? [3000, 3000];
  return {
    epoch: localMobsEpoch,
    bounds: {
      lx: Math.max(1, (__size[0] ?? 3000) / 2 - 1),
      ly: Math.max(1, (__size[1] ?? 3000) / 2 - 1),
    },
    // ★ 2026-12-21 路段出生点安全区：随清单每 tick 上报当前生效的安全区
    //   （路段模式且设置开关开启时为出生点圈，否则空数组）。
    //   宿主 entry.js 的 AI 据此实现「玩家在圈内 → 野怪不追不攻、圈内的怪被推出」——
    //   宿主侧此前完全没有安全区概念，出生点旁刷出的 boss 会直接贴脸追杀。
    //   空数组也要发：宿主据此清除上一关卡残留的安全区。
    safeZones: toCloneable(segmentSpawnSafeZones()) as any[],
    // ★ 致命修复（同类）：state.entities 是 Vue 响应式对象，`{...e}` 只浅拷贝 ——
    //   实体上的嵌套字段（bounty / _aiBag / buffs）读出来仍是 Proxy，而 Proxy 不能
    //   postMessage（DataCloneError）→ 整个 tick 被静默丢弃 → 宿主 AI/特效全停
    //   （表现：野怪不动、技能特效不消失）。用 toCloneable 深拷贝成纯对象。
    list: toCloneable(list) as any[],
  };
}

/**
 * ★ 把压缩后的可行走网格随 tick 上报给宿主（**敌人碰撞用**）。
 *
 * 为什么需要：敌人位姿由宿主推进（entry.ts / entry.js / mockHost.ts），
 * 而 tileset 属性表 + 地图 JSON 只在 iframe 侧解析过。
 * 与其让宿主三处各自再实现一遍解析（三份代码、三处漂移），
 * 不如把位图传过去，宿主直接调同一套 collision.resolveMove。
 *
 * 体积：60×40 图 = 2400 字节/层 → base64 3.2KB，两层 6.4KB；
 * 按"关卡名"做世代号，只在切图那一次发送，稳态零开销。
 */
let walkGridSentEpoch = "";
function walkGridPayload(): { epoch: string; grid: any } | null {
  if (!walkGrid) return null;
  // ★ 世代号用"自增序号"，不能用关卡名 —— 否则 A→B→A 回到 A 时
  //   epoch 与首次相同会被判定为"已发送"，宿主手里留的还是 B 的网格。
  const epoch = `${walkGridEpochSeq}|${currentLevelName.value}`;
  if (epoch === walkGridSentEpoch) return null;
  walkGridSentEpoch = epoch;
  return { epoch, grid: encodeWalkGridPacket(walkGrid) };
}

/** 把刷新点推出 safe zone（安全区只保护玩家，不再冻结世界刷新） */function safeReadJson(entry: { bytes: Uint8Array } | undefined, label: string): any {
  if (!entry) return null;
  try { return JSON.parse(new TextDecoder().decode(entry.bytes)); }
  catch (e) { console.warn("[field-survival] 读 " + label + " 失败：", e); return null; }
}

function pushOutsideSafeZones(x: number, y: number): { x: number; y: number } {
  let px = x, py = y;
  for (const z of activeSafeZones()) {
    if (z.rx !== undefined && z.ry !== undefined) {
      const inside = Math.abs(z.x - px) <= z.rx && Math.abs(z.y - py) <= z.ry;
      if (!inside) continue;
      const dx = px - z.x, dy = py - z.y;
      const outX = z.rx + 2 - Math.abs(dx);
      const outY = z.ry + 2 - Math.abs(dy);
      if (outX < outY) px = z.x + Math.sign(dx || 1) * (z.rx + 2);
      else py = z.y + Math.sign(dy || 1) * (z.ry + 2);
    } else {
      const r = (z.r ?? 30) + 2;
      const dd = Math.hypot(px - z.x, py - z.y);
      if (dd <= r) {
        const k = (r + 0.01) / (dd || 0.01);
        px = z.x + (px - z.x) * k;
        py = z.y + (py - z.y) * k;
      }
    }
  }
  return { x: px, y: py };
}

/** 把刷新点夹进当前地图边界（避免刷在地图外，玩家永远走不到） */
function clampToMapBounds(x: number, y: number): { x: number; y: number } {
  const size = (mapCfg.value?.size as number[] | undefined) ?? [3000, 3000];
  const lx = Math.max(1, (size[0] ?? 3000) / 2 - 1);
  const ly = Math.max(1, (size[1] ?? 3000) / 2 - 1);
  return { x: Math.max(-lx, Math.min(lx, x)), y: Math.max(-ly, Math.min(ly, y)) };
}

/**
 * 刷怪点安全化：在 clampToMapBounds 的基础上再做一次"必须站得下"的吸附。
 *
 * 为什么需要：Tiled 对象坐标 + 环状随机偏移都可能落在墙上（mulberryForest 有
 * 56% 的格是阻挡），刷在墙里的怪会被碰撞判定锁住 —— 玩家看得见却打不到，
 * 或干脆在小地图上显示一个永远不动的红点。
 * 有网格时才吸附；无网格（fallback 图）返回原坐标，行为与旧版一致。
 */
function freeEnemySpot(x: number, y: number): { x: number; y: number } {
  const c = clampToMapBounds(x, y);
  if (!walkGrid) return c;
  const sp = snapEnemySpawn(walkGrid, c.x, c.y, ENEMY_COLLIDE_R);
  return sp ? { x: sp.x, y: sp.z } : c;
}

/**
 * ★ 把 cfg.mobs[] 注入到 state.entities（mapmob_*）。
 *   从 switchLevel 抽出，供「开局」和「切图」两条路径共用 ——
 *   ★ 开局原本只注入 NPC 不注入 mobs → 练习假人（trainingDummy）等
 *     「本地权威实体」在开局时不存在 → 走近也没按钮。
 *
 *   阵营映射（game.md）：
 *     hostile → side=enemy（会主动攻击）
 *     friendly → side=ally（友方，不参战）
 *     neutral → side=neutral（★ 练习假人：不主动攻击，但可被玩家攻击）
 */
function injectMapMobsToState(s: GameState | null | undefined, cfg: MapConfig | null | undefined): void {
  if (!s || !cfg?.mobs?.length) return;
  for (const mob of cfg.mobs) {
    // ★ 档案来源 = 地图集 entity_types.json（插件不写任何地图集业务，见 entityRegistry.ts）
    let arch = mobArchetypeOf(mob.entity_type);
    if (!arch) {
      console.warn(
        "[field-survival] 地图集未声明该 entity_type：", mob.entity_type, "→ 使用通用兜底档案（建议在 entity_types.json 里声明）",
      );
      arch = { name: mob.name || "野怪", hp: 30, atk: 6, def: 0, level: 1, camp: "hostile", spriteTile: 0 };
    }
    // ★ 等级：Tiled 对象 level 属性 > 地图集声明的默认等级；HP/ATK 随等级按比例缩放
    const lv = mob.level ?? arch.level ?? 1;
    // ★ 练习假人4（level=0 = auto）：等级永远比用户高 5 级（设计文档：假人事件.md）
    //   每次进图重算 —— 用户升级后再进图，假人更强。
    let effLv = lv;
    if (mob.trainingDummy && lv <= 0) {
      const playerLv = Math.max(1, Math.round(Number(s.playerCard?.level) || 1));
      effLv = playerLv + 5;
    }
    const effScale = 1 + (effLv - 1) * 0.3; // 每级 +30%
    // ★ npc_ex（2026-12-07）：对象自带数值（sprite_img 同包的 hp/atk/def）优先于地图集档案
    const baseHp = Number.isFinite((mob as any).hpProp) ? Number((mob as any).hpProp) : arch.hp;
    const baseAtk = Number.isFinite((mob as any).atkProp) ? Number((mob as any).atkProp) : arch.atk;
    const baseDef = Number.isFinite((mob as any).defProp) ? Number((mob as any).defProp) : Math.round(arch.atk * 0.3);
    const hpScaled = Math.floor(baseHp * effScale);
    // ★ 阵营：camp 属性 > entity_type 推断（mapConfig 已归一）
    const camp = mob.camp || "hostile";
    const mobSide = camp === "friendly" ? "ally" : camp === "neutral" ? "neutral" : "enemy";
    // 头顶显示：类型中文名 + 可选姓名——「哥布林」/「哥布林(低阶湮物)」
    const zhName = entityTypeZh(mob.entity_type) || arch.name;
    // ★ npc_ex（2026-12-07）：专属实体头顶用自带名（arch_name/对象名），boss 加 ☠ 前缀
    // ★ 2026-12-10：扩充野怪（exEnemies）对象 name/full_name/entityTypeZh 都可能是同一个
    //   图鉴名 → 原拼接渲染成「X(X)(X)」三连重复（实测 seg7）——相同就不重复拼。
    const exName = (mob as any).sprite_img ? String(mob.name || zhName) : zhName;
    const fullName = String(mob.full_name || "");
    const mobLabel = `${(mob as any).is_boss ? "☠ " : ""}${fullName && fullName !== exName && !exName.includes(fullName) ? `${exName}(${fullName})` : exName}`;
    // ★ 修复③（坐标系统一）：Tiled 对象坐标按"瓦片数"直接当作米使用，
    //   必须夹进当前地图范围（如森林 60×40 → ±29 m），否则实体落在图外。
    const mobPos = freeEnemySpot(mob.x, mob.y);
    // ★ game.md 68：<30s 离图回来 → 该 Tiled 怪保持死亡（pendingDeadMobIds）
    const revived = pendingDeadMobIds.has(String(mob.id));
    if (revived) pendingDeadMobIds.delete(String(mob.id));
    const enemyId = `mapmob_${mob.id}_${currentMapMobTs}`;
    if (s.entities.some((e) => String(e.id) === enemyId)) continue;
    s.entities.push({
      id: enemyId,
      name: mobLabel,
      side: mobSide,
      x: mobPos.x,
      y: mobPos.y,
      vx: 0, vy: 0,
      hp: hpScaled, maxHp: hpScaled,
      mp: 0, maxMp: 0,
      exp: Math.floor(hpScaled * 0.5), expToNext: 0,
      level: effLv,
      atk: Math.floor(baseAtk * effScale),
      def: Math.floor(baseDef * effScale),
      facing: 180, cooldown: 0, alive: !revived,
      homeX: mobPos.x,
      homeY: mobPos.y,
      // ★ npc_ex（2026-12-07）：故事专属 png 形象（drawMonster 优先画它）+ boss 放大
      ...((mob as any).sprite_img ? { exSprite: String((mob as any).sprite_img), customSprite: { image: String((mob as any).sprite_img), source: "npc_ex" } } : {}),
      ...((mob as any).is_boss ? { is_boss: true, bossScale: 1.4 } : {}),
      // ★ 击杀奖励数据透传（Tiled 对象属性 bounty / dropTable(JSON)）
      bounty: mob.bounty,
      dropTable: mob.dropTable,
      // ★ game.md 阵营/类型/姓名透传（头顶标签、角色面板敌对判定用）
      camp,
      entity_type: mob.entity_type,
      full_name: mob.full_name,
      // ★ 练习假人标记（事件脚本按此判定弹出「对打」菜单）
      trainingDummy: mob.trainingDummy === true,
      dummyMode: mob.dummyMode,
      // ★ 扩充标记（2026-12-10 设计原文「浮标：扩充」）→ drawMonster 头顶「扩充」浮标
      ex_pack: (mob as any).ex_pack === true,
    } as any);
    if (revived) deadLocalEnemyIds.add(enemyId);
  }
}

/**
 * ★ 把 cfg.npcs[] 注入到 state.entities（side=neutral，mapnpc_*）。
 *   - 同一 id 已存在 → 跳过（幂等）
 *   - 玩家附近的 npc：临时调试下把第 0 个挪到玩家 1.0m 内（CHAT_RADIUS_M=1.6）
 *     （用户验证"neutral 也得交谈"功能专用；正式版移除）
 */
function injectMapNpcsToState(s: GameState | null | undefined, cfg: MapConfig | null | undefined): void {
  if (!s || !cfg?.npcs?.length) return;
  const me = s.entities.find((e) => e.side === "player");
  // ★ 只注入玩家附近 50 米内的 NPC（地图 Tiled Actors 层常放几十个占位 NPC，
  //   全量注入会让地图刷出一堆"莫名奇妙"的 NPC）
  const NEAR_RADIUS = 50;
  // 注：曾经在这里按「故事角色白名单」过滤地图 NPC——那是为 entry.js 里硬编码注入的
  //   25 个旧浆果镇 NPC（矮人比利等）准备的第二道闸。硬编码注入已删除，地图 JSON 的
  //   normalizeTiledMap 也已把「无名占位 NPC」提前跳过，白名单反而会误杀地图自带的
  //   合法 NPC（DWARF_BILI 矮人比利 / BARTENDER 酒馆老板），故移除。
  let filtered = 0;
  for (const npc of cfg.npcs) {
    // ★ 副本交互点（2026-12-14 M1f）：**不注入实体** —— 插画图集里没有角色贴图，
    //   画成 NPC 会很怪。改成单独的「探查点」检测（见 nearDungeonPoint）。
    // ★ 2026-12-20 例外：**玩家给副本实体设了自定义形象**（宝箱 / 探查目标）→
    //   这时要有实体来画那张形象贴图（customSprite 通道），否则设了也看不见。
    //   装饰层会自动跳过已生成实体的 NPC（npcObjId 去重）→ 不会出现「图块 + 贴纸」重影。
    if ((npc as any).dungeonInteract && !(npc as any).sprite_img) continue;
    const npcEntityId = `mapnpc_${npc.id}`;
    if (s.entities.some((e) => e.id === npcEntityId)) continue;
    if (me && Math.hypot(npc.x - me.x, npc.y - me.y) > NEAR_RADIUS) continue;
    const pos = freeEnemySpot(npc.x, npc.y);
    s.entities.push({
      id: npcEntityId,
      name: npc.displayName,
      side: "neutral",
      x: pos.x,
      y: pos.y,
      vx: 0, vy: 0,
      hp: 200, maxHp: 200,
      mp: 0, maxMp: 0,
      exp: 0, expToNext: 0,
      level: 1,
      atk: 0, def: 0,
      facing: 180, cooldown: 0, alive: true,
      homeX: pos.x,
      homeY: pos.y,
      camp: "neutral",
      entity_type: "NPC",
      npc_wanders: npc.wanders,
      // ★ game.md：外观由 object.gid 决定（drawEntity 按 gid 切图集），缺省回退 side 角色表
      gid: npc.gid,
      // ★ 任务板标记：dialog=BOARD 的地图 NPC → drawEntity 走专用公告板绘制（图标+文字+光环）
      dialog: npc.dialog,
      board: npc.dialog === "BOARD",
      // ★ 未具名 NPC（含农场动物）：可对话但头顶不画名字，避免整屏刷名字
      unnamed: npc.unnamed === true,
      // ★ 可拾取物（地图对象带 pickup_item）：靠近触发「是否拾取」提示，确认后发物品并消失
      pickupItem: npc.pickupItem || undefined,
      // ★ npc_ex（2026-12-07）：故事专属 NPC png 形象（无 gid 时 drawEntity 的 customSprite 通道画它）
      ...((npc as any).sprite_img ? { customSprite: { image: String((npc as any).sprite_img), source: "npc_ex" }, exSprite: String((npc as any).sprite_img) } : {}),
      // ★ 扩充标记（2026-12-10 设计原文「浮标：扩充」）→ drawEntity 头顶「扩充」浮标
      ex_pack: (npc as any).ex_pack === true,
    } as any);
  }
  // （装饰层无需再清理：normalizeTiledMap 已在解析时把「无名占位 NPC」提前跳过，
  //   有名字/有 dialog 的地图 NPC 头像与实体一一对应，全部保留）
  // ★ 2026-12-21：删掉 debugPullFirstNear（把第一个 mapnpc 挪到玩家身边的「测试便利」）——
  //   它在切图/开局/恢复 4 处调用点全被传 true，等于进了任何地图都会把第一个 NPC
  //   （副本里=第一个探查标记）瞬移到玩家脚边（实测：一进咖啡沙龙就有一只带名牌的
  //   小人贴着玩家）。NPC 该在哪就在哪，不再拉人。
  console.info(
    "[field-survival] 已加载 NPC：",
    s.entities.filter((e) => String(e.id).startsWith("mapnpc_")).length,
    "（过滤模板残留 NPC：", filtered, "）",
  );
}

/**
 * ★ 关卡切换（Rotten-Soup changeLevels 等价）：
 *   加载目标地图 → 重建 chunk 索引 → 玩家挪到新图中心
 */
/**
 * ★ 2026-12-21：切图阶段看门狗 + 留痕。
 *   - 每个 await 阶段最多等 SWITCH_STAGE_TIMEOUT_MS；超时抛错带阶段名（不会把 levelSwitching 永久卡死）。
 *   - 卡死/失败时把原因写进 state.events + console + toast（此前「switchLevel 被跳过」完全静默——
 *     实测进副本后前端永远停在旧路段图，日志/界面都无任何痕迹）。
 */
const SWITCH_STAGE_TIMEOUT_MS = 15000;
let switchStage = "idle";
function switchStageTimeout<T>(p: Promise<T>, stage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(
      () => reject(new Error(`切图阶段超时：${stage}（${SWITCH_STAGE_TIMEOUT_MS}ms）`)),
      SWITCH_STAGE_TIMEOUT_MS,
    );
    p.then(
      (v) => { window.clearTimeout(t); resolve(v); },
      (e) => { window.clearTimeout(t); reject(e); },
    );
  });
}

async function switchLevel(levelName: string, opts?: { skipImageGate?: boolean }): Promise<boolean> {
  if (levelSwitching.value) {
    // ★ 2026-12-21：静默跳过是「进副本不切图」排障盲区（无任何提示/日志）→ 必须留痕
    probeLog(`switchLevel 被跳过(levelSwitching): ${levelName} stage=${switchStage}`);
    console.warn("[field-survival] switchLevel 被跳过：上一次切图尚未结束", levelName, "stage=", switchStage);
    try {
      const ev = (state.value as any)?.events;
      if (Array.isArray(ev)) ev.push(`[切图跳过] 上一次切图尚未结束（${switchStage}）：${levelName}`);
    } catch { /* ignore */ }
    return false;
  }
  levelSwitching.value = true;
  switchingLevel.value = true;
  switchStage = "begin";
  // ★ 向后穿门标记（2026-12-10）：落点用——往回走出现在上一段的右端（对应门位置），
  //   而不是瞬移到它的左端出生点（空间断裂，见下方落点代码注释）。
  //   仅真实向后穿门（目标段号 < 当前段号）才置位；刷新恢复（skipImageGate）落出生点。
  let segBackward = false;
  try {
    // ★ 车队模式：任何非路段关卡 → 重定向到当前路段；路段切图前先把该段地图生成并注册进地图包
    const redirect = convoyRedirectLevel(levelName, state.value);
    probeLog(`switchLevel 进入: ${levelName} opts=${JSON.stringify(opts || null)} current=${currentLevelName.value} stateCurrent=${(state.value as any)?.convoy?.current}`);
    // ★ 2026-12-12 回退：车队模式锁段是设计口径（任务目标永远在当前路段生成，不出段做任务）；
    //   曾为跨图任务加过出段豁免，违背任务栏.md 设计原文，撤回。
    if (isSegmentLevel(levelName)) {
      // ★ 修正2 用户定稿：岔路不弹窗选择——地图右端并排多个岔路传送门（带名称+感应圈），
      //   玩家走过去即进入对应路段。forkPick 选择遮罩弃用（UI 代码保留不再触发）。
      const ref = parseSegmentLevel(levelName);
      const curRef = parseSegmentLevel(currentLevelName.value);
      // ★ 就绪闸门：meta+图没就绪不许进（"路段生成中，请稍后再通过"）
      //   修正2：向后走（目标段号 < 当前段号）放宽为不等背景图——拼装图已可玩，
      //   上半屏程序化天空兜底；pregenPrevSegment 通常已把上一段备好，这里只兜底。
      //   ★ 刷新恢复（2026-12-10）：恢复路径同样放宽——存档图已在数据库，背景图
      //   缓存刷新后必空，等 AI 生图会把恢复卡死在城镇（实测 watch 已到 switchLevel
      //   却被闸门弹回）。opts.skipImageGate 由恢复 watch 传入。
      const backward = !!(ref && curRef && ref.seg < curRef.seg) || !!opts?.skipImageGate;
      if (ref && curRef && ref.seg < curRef.seg) segBackward = true;
      // ★ 进度条方向登记：向后进入的段「剩/进度」按距左端算（见 segRemainM 注释）；
      //   同一段之后从左端向前重进时移除，语义切回「距右端出口」。
      if (segBackward) segBackwardSegs.add(levelName);
      else segBackwardSegs.delete(levelName);
      if (!isSegmentReady(levelName, () => state.value, !backward)) {
        probeLog(`switchLevel 闸门拦截: ${levelName} backward=${backward} built=${!!getBuiltSegment(levelName)} meta=${!!getSegMeta(state.value, ref.seg, ref.variant)}`);
        void prepareConvoySegment(levelName, () => state.value).then(() => requestSegmentBackground(levelName));
        showToast("路段生成中，请稍后再通过");
        return false;
      }
      switchStage = "prepareConvoySegment";
      const seg = await switchStageTimeout(prepareConvoySegment(levelName, () => state.value), "prepareConvoySegment");
      probeLog(`switchLevel prepare 完成: ${levelName} seg=${!!seg}`);
      if (!seg) {
        showToast("⚠ 路段数据未就绪，请稍后重试");
        return false;
      }
    }
    switchStage = "loadLevelByName";
    const next = await switchStageTimeout(loadLevelByName(levelName), "loadLevelByName");
    probeLog(`switchLevel loadLevelByName: ${levelName} → ${next ? "ok" : "null"}`);
    if (!next) {
      console.warn("[field-survival] 关卡不存在：", levelName);
      // ★ 不能静默失败：跨图寻路 / 地图面板传送都靠这里落地。失败时玩家只会看到
      //   「点了没反应」，必须明确提示，并清掉等着在这张图继续走的任务目标。
      if (pendingQuestWalk && sameLevel(pendingQuestWalk.map, levelName)) pendingQuestWalk = null;
      // ★ 副本关卡加载失败（2026-12-17）：把条目标记为「生成失败」→ 面板显示 ✗ +【重新生成】
      if (/^convoy(Dungeon|Space)/.test(String(levelName || ""))) {
        try {
          await dungeonStore.markGenState(String(levelName), "failed", "地图加载失败（地图文件缺失）");
          void onSysDungeonLoadList();
        } catch { /* 标记失败不影响提示 */ }
        showToast(`⚠ 关卡「${levelName}」加载失败（地图文件缺失）——已标记为生成失败，可点【重新生成】`, 4000);
      } else {
        showToast(`⚠ 关卡「${levelName}」加载失败（地图文件缺失）`);
      }
      return false;
    }
    mapCfg.value = next;
    currentLevelName.value = levelName;
    loadedLevelName = levelName;
    // ★ 重建碰撞网格（必须在 mapCfg.value 落地之后：尺寸守卫要用当前关卡尺寸）
    switchStage = "rebuildWalkGrid";
    await switchStageTimeout(rebuildWalkGrid(levelName), "rebuildWalkGrid");
    // 重建装饰 chunk 索引
    decorationsByChunk.clear();
    for (const d of next.decorations as Decoration[]) {
      const cx = Math.floor(d.x / 16);
      const cz = Math.floor(d.y / 16);
      const key = `${cx},${cz}`;
      if (!decorationsByChunk.has(key)) decorationsByChunk.set(key, []);
      decorationsByChunk.get(key)!.push(d);
    }
    mapDecorations.value = [];
    // 重建 chunk 系统（新地图尺寸）
    chunkSystem = new ChunkTerrainSystem(makeScaleFromMap(next));
    chunkSystem.init();
    chunkSystem.updateAroundPlayer(0, 0, performance.now());
    for (let i = 0; i < 30; i++) chunkSystem.tick();
    groundTileCache.clear();
    // 玩家挪到新地图中心
    // ★ 落点安全化：mulberryForest / oldForest / oldGraveyard 的**中心格就是墙**，
    //   不修正的话玩家一进图就被封死（网格碰撞会拒绝所有方向）。
    //   settleSpawn 在位置合法（主连通域 + 离 portal ≥3 米）时原样返回 (0,0)；
    //   否则挪到主连通域内最近的合规格。挪完立刻武装切图闸门，防止落点仍在圈内时反复切图。
    const s = state.value;
    const me = (s?.entities ?? []).find((e) => e.side === "player");
    if (me) {
      // ★ 车队路段：从路段左端出生点进图（地图 PLAYER/SPAWN_POINT 对象），不走中心落点
      const segSpawn = isSegmentLevel(levelName) ? next.playerSpawn : null;
      let spawn: { x: number; z: number };
      if (segSpawn && segBackward) {
        // ★ 向后穿门落点（2026-12-10 修「进入上个路段生成在路头」）：往回走出现在
        //   上一段的**右端**（正对来时的岔路口，往左重走整段）——原来落左端出生点
        //   会瞬移穿过整条路，方向感断裂。col W-7（距右端岔路门 4m，避开 2.5m
        //   触发圈与 3m 落点净空）；行沿用出生点所在路面行，settleSpawn 自会吸附。
        const segW = Number(next.size?.[0] || 0) || 112;
        spawn = settleSpawn(segW / 2 - 6.5, Number(segSpawn.y) || 0);
      } else {
        spawn = segSpawn
          ? settleSpawn(Number(segSpawn.x) || 0, Number(segSpawn.y) || 0)
          : settleSpawn(0, 0);
      }
      me.x = spawn.x;
      me.y = spawn.z;
      lastLocalPose = { x: me.x, y: me.y, facing: me.facing };
      if (segBackward && segSpawn) {
        console.info(`[convoy] 向后穿门落点：${levelName} 右端 (${spawn.x.toFixed(1)}, ${spawn.z.toFixed(1)})`);
      }
    }
    // ★ 向后穿门落地 → 目标段路头确保有「← 返回上一段路」门（目标恒为本段 seg-1，
    //   后向链每步都是新路段 → 不回头、无鬼打墙；见 convoySegment.ts 函数注释）
    if (segBackward) ensureBackPortalDoor(levelName);
    portalLatchPending = true;
    // ★ 任务寻路（跨图）：若是为了任务目的地而传送过来的，落地后立刻接着 A* 走过去
    if (pendingQuestWalk && sameLevel(pendingQuestWalk.map, levelName)) {
      const pw = pendingQuestWalk;
      pendingQuestWalk = null;
      // 等一帧让 walkGrid / mapCfg 就绪后再设 moveTo（下面 rebuildWalkGrid 已完成，可直接设）
      input.value.dx = 0;
      input.value.dy = 0;
      input.value.moveTo = { x: pw.x, y: pw.y };
      recomputeMoveToPath(pw.x, pw.y);
      showToast(`已到达${levelName}，继续走向目的地：${pw.title || ""}`);
    }
    // 清掉本图野怪（旧图的怪不跟过来）
    // ★ 旧图 NPC（mapnpc_*）同样不跟过来 —— 否则城镇→森林后，城镇 NPC 坐标恰好落在
    //   新图出生点几十米内（坐标都是各自图内的米制），直接"串场"显示在森林里。
    //   新图的 NPC 在下方从 next.npcs 重新注入（injectMapNpcsToState）。
    if (s)
      s.entities = s.entities.filter(
        (e) =>
          (e.side !== "enemy" && !String(e.id).startsWith("mapnpc_")) ||
          // ★ 副本实体（诡异副本的 boss / 野怪，id=dungeon_<key>_w_*）：**归副本生命周期管，切图不清**。
          //   副本怪是 side="enemy"，此前被这句一刀切掉 → 宿主刚推来的副本实体在切图瞬间
          //   被前端抹掉 → 进副本后 boss 与野怪凭空消失（NPC 是 spectator 才幸存）。
          //   副本实体的去留由宿主按副本 key 统一清理（clearDungeonEntities：退出/失败时）。
          String(e.id).startsWith("dungeon_") || !!(e as any).dungeonKey,
      );
    // ★ ally 只在 start_map 出现：玩家离开起始地图后清除所有 allies，
    //   避免"所有地图都出现霍魁"的全图漫游 bug。
    //   ⚠️ 但护送货物（questcargo_*）必须**跟着玩家跨图** —— 它也是 side:"ally"，
    //      一起清掉就变成「一传送货物就丢失」（任务板显示 货物：已丢失）。
    //      获取 start_map 时用 DEFAULT_START_LEVEL 兜底（永不抛错）。
    switchStage = "import mapConfig";
    const startMap = (await switchStageTimeout(import("./mapConfig"), "import mapConfig")).DEFAULT_START_LEVEL;
    if (s && levelName !== startMap && !isSegmentLevel(levelName)) {
      // ★ 车队路段：队友（车队成员）必须跟着玩家跨段，不清 allies
      const before = s.entities.length;
      s.entities = s.entities.filter((e) => e.side !== "ally" || isQuestCargo(e));
      if (before !== s.entities.length) {
        console.info("[field-survival] 离开起始地图 " + startMap + " → 清除 " + (before - s.entities.length) + " 个 allies");
      }
      // 货物贴到玩家新落点旁边（后端 syncQuestArriveAuto 之后每 tick 也会拉过来）
      if (me) {
        for (const e of s.entities) {
          if (!isQuestCargo(e)) continue;
          const ang = Math.random() * Math.PI * 2;
          e.x = me.x + Math.cos(ang) * 1.2;
          e.y = me.y + Math.sin(ang) * 1.2;
          (e as any).vx = 0;
          (e as any).vy = 0;
        }
      }
    }
    // ★ 载具跨图随行（2026-12-10 用户要求「载具依然存在，不要让载具丢失了」）：
    //   载具实体 veh_* 坐标是**各自图内米制**——切图后不挪坐标，它会留在新图的
    //   几十米外（看着像丢了）。这里把骑乘中的载具贴到玩家新落点旁（与货物同口径）。
    if (me && isSegmentLevel(levelName)) {
      for (const e of s.entities) {
        if (e.side !== "vehicle") continue;
        const ang = Math.random() * Math.PI * 2;
        e.x = me.x + Math.cos(ang) * 1.4;
        e.y = me.y + Math.sin(ang) * 1.4;
        (e as any).vx = 0;
        (e as any).vy = 0;
      }
    }
    // ★ game.md 68-69（刷新机制）：离开地图时记住"该图此刻的死怪"和离开时刻；
    //   30 秒内回来 → 死怪仍死（不刷新）；满 30 秒回来 → 死怪在出生点满血重生。
    //   同一张图内死亡怪永远不重生（"不离开地图不会刷新"）。
    {
      const now = Date.now();
      const prevLevel = currentLevelName.value;
      // 1) 旧图：本帧 entity 中所有已死的 mapmob_* 怪 → 记到 levelLeaveState
      //    Tiled id 在 entity id 第 3 段（mapmob_<TiledId>_<ts>），与 switchLevel 写入时一致
      const prevEnts = (s?.entities || []) as Array<any>;
      const deadIds = new Set<string>();
      for (const e of prevEnts) {
        if (e?.side === "enemy" && e.alive === false && typeof e.id === "string" && e.id.startsWith("mapmob_")) {
          const parts = e.id.split("_");
          if (parts.length >= 2) deadIds.add(parts[1]);
        }
      }
      levelLeaveState.set(prevLevel, { leftAt: now, deadIds });
      // 2) 新图：取上次的"死怪名单"，看是否满 30s
      const lastVisit = levelLeaveState.get(levelName);
      if (lastVisit) {
        const awayMs = now - lastVisit.leftAt;
        if (awayMs >= 30000) {
          // 满 30 秒 → 全活（清空）
          lastVisit.deadIds.clear();
        }
        pendingDeadMobIds = new Set(lastVisit.deadIds);
      } else {
        pendingDeadMobIds = new Set();
      }
    }
    // ★ 发布本关卡的 safe zone（standalone mockHost 据此判定"安全区"，
    //   避免继续使用 overworld.json 的整图 safe 区把森林也当成城镇）
    publishSafeZones(next);
    publishMapBounds(next);
    // ★ 从 Tiled 地图 Actors 层加载野怪（mulberryForest 的 GOBLIN / ORC 等）
    console.info("[field-survival] 加载关卡：", levelName, "mobs:", next.mobs?.length, next.mobs);
    // ★ fix⑧：先翻本图世代号——本帧建的怪 id 都带这个 ts，onHostState 合并与
    //   localEnemiesPayload 上报只认本世代，宿主在途的旧图怪（回流 mapmob_*）不认。
    currentMapMobTs = String(Date.now());
    if (s && next.mobs?.length) {
      injectMapMobsToState(s, next);
      // ★ 练习假人不算「敌怪」——城镇只放假人时提示「发现 4 只敌怪」会误导玩家
      const realMobN = next.mobs.filter((m: any) => m.trainingDummy !== true).length;
      const dummyN = next.mobs.length - realMobN;
      const parts: string[] = [];
      if (realMobN > 0) parts.push(`${realMobN} 只敌怪`);
      if (dummyN > 0) parts.push(`${dummyN} 个练习假人`);
      if (parts.length) state.value.events.push(`[${next.name}] 发现 ${parts.join("、")}！`);
    }
    // ★ 从 Tiled 地图 Actors 层加载中立 NPC（mulberryTown 的 Mayor Leonard / Bar / NPC 等）。
    //   之前仅作为 kind=npc 装饰物 → 不在 entities 里 → updateNearChat() 找不到 → 不能对话。
    //   现在生成 side=neutral 实体：玩家走近 1.6m 内触发"💬 聊天"，sys_chat 走旁白 (entry.js:2522-2530)。
    if (s && next.npcs?.length) {
      console.log("npc:",next.npcs);
      injectMapNpcsToState(s, next);
      state.value.events.push(`[${next.name}] 发现 ${next.npcs.length} 位 NPC！`);
    }
    state.value = s ? { ...s } : s;
    // ★ 把本图加载的地图怪物发布给 mockHost（standalone 下由 mock 接管 AI/结算）；
    //   同时 +1 世代号 → 下一次 tick 会把整份清单上报宿主（真实宿主下由宿主接管 AI/结算）
    publishLocalMapMobs();
    bumpLocalMobsEpoch();
    currentZoneName = null;
    zoneLeftTick = 0;
    zoneRespawnReady = true;
    probeLog(`switchLevel 落地: current=${currentLevelName.value} levelName=${levelName}`);
    console.info("[field-survival] 已切换到关卡：", levelName);
    // ★ 事件系统：切图后加载新图事件 + 触发 enter_map + 注入 eventZones
    const evMapFile = levelNameToFileSafe(levelName);
    if (evMapFile) void afterMapSwitchForEvents(evMapFile);
    // ★ 车队路段：进入即请求该段背景生图（无图前渲染层画程序化天空），并后台预生成下一段
    if (isSegmentLevel(levelName)) {
      forkPick.value = null;
      requestSegmentBackground(levelName);
      pregenNextSegment(levelName, () => state.value);
      // ★ 进段加速窗（2026-12-11）：切段完成 → 8 秒内强制活跃档上报（100ms）。
      //   进段瞬间宿主要重建敌怪表、镜像玩家出生位姿——追击链路最繁忙的时刻，
      //   玩家站着不动（看弹幕/剧情）也绝不能掉进挂机档拖慢怪启动。
      segBoostUntil = Date.now() + 8000;
      // ★ 进段预备期（用户需求 2）：黄色透明闪烁提示「还不能被追击」的过渡窗
      segPrepUntil = Date.now() + SEG_PREP_MS;
      // ★ 剧情·路段·发言（2026-12-07）：弹幕 50% / 剧情框 30% / boss 30% 三掷骰
      onSegmentEntered(levelName);
    }
    // ★ 切图落地后按当前视口重算画布适配（进出副本/切段后 HUD 或宿主布局变了也不失真）
    scheduleFitCanvas();
    return true;
  } catch (e) {
    const why = (e as any)?.message ? String((e as any).message) : String(e);
    probeLog(`switchLevel 异常: ${levelName} stage=${switchStage} why=${why}`);
    console.error("[field-survival] 切图异常：", levelName, "stage=", switchStage, e);
    if (pendingQuestWalk && sameLevel(pendingQuestWalk.map, levelName)) pendingQuestWalk = null;
    try {
      const ev = (state.value as any)?.events;
      if (Array.isArray(ev)) ev.push(`[切图失败] ${levelName}（${switchStage}）：${why}`);
    } catch { /* ignore */ }
    showToast(`⚠ 切换到「${levelName}」失败（${switchStage}）：${why}`);
    return false;
  } finally {
    switchStage = "idle";
    levelSwitching.value = false;
    switchingLevel.value = false;
  }
}

/** 切图后调用：加载新图事件 + 触发 enter_map + 注入本图 eventZones */
async function afterMapSwitchForEvents(mapFile: string): Promise<void> {
  await onMapEntered(mapFile);
  // 读本图 eventZones（地图 JSON 顶层自定义字段）→ 注入区域检测
  try {
    const raw = getTiledRaw() as any;
    if (raw && Array.isArray(raw.eventZones)) {
      // 换算：eventZones 里的 x/y/rx/ry 都是 Tiled 瓦片坐标
      //   玩家世界坐标 = (玩家瓦片 - 地图半宽/半高)，即「中心原点瓦片」单位
      //   所以 zone 也用瓦片为单位（不除 32），直接减半宽/半高
      const W = Number(raw.width) || 1, H = Number(raw.height) || 1;
      setEventZones(raw.eventZones.map((z: any) => ({
        name: String(z.name || ""),
        x: Number(z.x) - W / 2,
        y: Number(z.y) - H / 2,
        r: z.r != null ? Number(z.r) : undefined,
        rx: z.rx != null ? Number(z.rx) : undefined,
        ry: z.ry != null ? Number(z.ry) : undefined,
      })));
    } else {
      setEventZones([]);
    }
  } catch { setEventZones([]); }

  // ★ v6 AI 托管：切图后向所有托管角色派发 new_map 事件（P1，立即决策一次）
  //   理由：切图后感知（资源点 / 地图知识）全部失效，大脑必须重建对本图的认知。
  //   见 md/curr_design/.../ai托管.agent.触发频率.md §1.2
  try {
    const { broadcastAINewMap } = await import("./ai");
    broadcastAINewMap(mapFile);
  } catch (e) {
    console.warn("[field-survival] 广播 AI new_map 事件失败:", e);
  }

  // ★ 通信(短信)：切图时强制落库（防抖窗口内的消息丢失）
  try {
    await flushSmsSave();
  } catch (e) {
    console.warn("[sms] 切图落库失败:", e);
  }
}
/** 关卡名 → 地图文件名（levelNameToFile 的本地包装，失败返回 ""；中文关卡名走 LEVEL_FILES 权威表） */
function levelNameToFileSafe(levelName: string): string {
  try {
    return levelNameToFile(levelName);
  } catch { return ""; }
}

/** Chunk 系统（按玩家位置动态加载/卸载装饰物） */
let chunkSystem: ChunkTerrainSystem | null = null;

// 初始化地图装饰物（从 mapCfg.decorations 读，fallback 用 §文件 hard-coded）
function initDecorations() {
  if (mapCfg.value?.decorations?.length) {
    // ★ 按 chunk 索引所有装饰（不一次性 push 到 mapDecorations.value）
    decorationsByChunk.clear();
    for (const d of mapCfg.value.decorations) {
      const dec = d as Decoration;
      const cx = Math.floor(dec.x / 16);  // CHUNK_SIZE_M = 16
      const cz = Math.floor(dec.y / 16);
      const key = `${cx},${cz}`;
      if (!decorationsByChunk.has(key)) decorationsByChunk.set(key, []);
      decorationsByChunk.get(key)!.push(dec);
    }
    mapDecorations.value = [];
    return;
  }
  const decs: Decoration[] = [];
  const rng = (a: number, b: number) => Math.random() * (b - a) + a;
  // 兜底用米范围（±1500）
  const W = 3000;
  const H = 3000;
  // 树木（9 棵，绿树/枯树交替）
  for (let i = 0; i < 9; i++) {
    decs.push({ x: rng(-W*0.45, W*0.45), y: rng(-H*0.45, H*0.45), kind: "tree", id: `tree_${i}`, variant: i % 2 });
  }
  // 水体（4 处）
  for (let i = 0; i < 4; i++) {
    decs.push({ x: rng(-W*0.4, W*0.4), y: rng(-H*0.4, H*0.4), kind: "water", id: `water_${i}` });
  }
  // 灌木（5 丛）
  for (let i = 0; i < 5; i++) {
    decs.push({ x: rng(-W*0.45, W*0.45), y: rng(-H*0.4, H*0.4), kind: "bush", id: `bush_${i}` });
  }
  // 蘑菇（4 朵）
  for (let i = 0; i < 4; i++) {
    decs.push({ x: rng(-W*0.45, W*0.45), y: rng(-H*0.4, H*0.4), kind: "mushroom", id: `mush_${i}` });
  }
  // 花（7 处）
  for (let i = 0; i < 7; i++) {
    decs.push({ x: rng(W * 0.06, W * 0.94), y: rng(H * 0.13, H * 0.90), kind: "flower", id: `flower_${i}` });
  }
  // 血瓶（3 个）
  for (let i = 0; i < 3; i++) {
    decs.push({ x: rng(W * 0.08, W * 0.92), y: rng(H * 0.13, H * 0.87), kind: "pot", id: `pot_${i}` });
  }
  mapDecorations.value = decs;
}

/**
 * ★ v3 兜底：外部 mockHost 未启动时（被 Toonflow 编辑器 wrapper iframe 包装），
 *   state.entities 里只有玩家/盟友，看不到怪物。在玩家位置周围 30-100 米
 *   环形补 spawn 4-6 只野兽，让玩家开局立刻能看到。重复调用安全：检查
 *   state.entities 里是否已有 enemy，若有则跳过。
 */
/**
 * 区域刷新野怪
 * @param zoneData 区域数据（包含 refresh_rate, mob_types）
 * @param cx 玩家 x 坐标
 * @param cy 玩家 y 坐标
 */
function spawnZoneMobs(zoneData: any, cx: number, cy: number): void {
  const mobTypeMap: Record<string, { name: string; hp: number; atk: number }> = {
    wolf:     { name: "巨狼",       hp: 60, atk: 10 },
    boar:     { name: "野猪",       hp: 50, atk: 8 },
    skeleton: { name: "骷髅兵",     hp: 50, atk: 12 },
    goblin:   { name: "哥布林斥候", hp: 30, atk: 6 },
    snake:    { name: "毒蛇",       hp: 25, atk: 8 },
    bat:      { name: "蝙蝠",       hp: 20, atk: 5 },
  };
  const defaultTypes = ["wolf", "boar", "goblin"];
  const types = (zoneData.mob_types?.length ? zoneData.mob_types : defaultTypes);
  let seq = 0;
  for (let i = 0; i < 4; i++) {
    const typeKey = types[i % types.length];
    const arch = mobTypeMap[typeKey] ?? mobTypeMap["wolf"];
    const angle = Math.random() * Math.PI * 2;
    // ★ 修复③：环半径从 20-60 米收紧到 8-24 米（Tiled 小地图只有几十米见方，
    //   20 米外的刷新点会被夹到地图角落，玩家永远遇不到）
    const dist = 8 + Math.random() * 16;
    const id = `zone_${zoneData.name}_${Date.now()}_${seq++}`;
    const spot = freeEnemySpot(cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist);
    state.value.entities.push({
      id, name: arch.name, side: "enemy",
      x: spot.x,
      y: spot.y,
      vx: 0, vy: 0,
      hp: arch.hp, maxHp: arch.hp,
      atk: arch.atk, level: 1,
      facing: 180, cooldown: 0, alive: true,
    });
  }
}

/**
 * 区域野怪刷新主逻辑
 */
function spawnLocalMobsIfNeeded(): void {
  if (!state.value || state.value.phase !== "playing") return;
  // ★ 2026-10-21：宿主下发的 state 可能缺 entities（编排路径/旧存档），
  //   裸 .find 会抛 "Cannot read properties of undefined (reading 'find')"。
  //   bridge.onHostState 已统一 normalize 兜底，这里再显式 ?? [] 双保险。
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (!me) return;

  // ★ 修复②（兜底补怪受地图校验约束）：兜底补怪只允许在"当前地图本身有野怪数据源"
  //   的图上启用。城镇 / 安全图（mulberryTown、overworld 等真野怪数量为 0）绝不允许
  //   凭空补怪 —— 这是"所有地图都有野怪"的第二条来源。
  //   ★ fix（城镇凭空刷野怪）：**练习假人不算「野怪数据源」** ——
  //   mulberryTown 放了 4 个 training_dummy（假人必须进 mobs 才有血条/能被攻击，
  //   见 mapConfig.ts），若按 mobs.length 判定，城镇会被误判为"有野怪的图"
  //   → 兜底刷怪每 60 秒在城镇里凭空刷 5 只哥布林/狼/蝙蝠（localmob_*）。
  //   判据应为「非假人的 mob 数量」：只有假人的图 = 演武场，不是野区。
  const realMobCount = (mapCfg.value?.mobs ?? []).filter((m: any) => m.trainingDummy !== true).length;
  if (!mapCfg.value || realMobCount === 0) return;

  const zones = resolvedZones();
  const currentZone = zones.find((z) => {
    if (z.rx !== undefined && z.ry !== undefined) {
      return Math.abs(z.x - me.x) <= z.rx && Math.abs(z.y - me.y) <= z.ry;
    }
    return Math.hypot(z.x - me.x, z.y - me.y) <= z.r;
  });

  // ★ 修复（根因③）：原先"玩家所在区域 kind === 'safe' 就直接 return"。
  //   但 normalizeTiledMap 会为每张 Tiled 图生成中央城镇 safe 区，玩家进图即落在其中，
  //   于是兜底刷怪永不产出（森林里也一只不刷）。
  //   现改为按"视野半径内是否已有活着的敌怪"判定：安全区只保护玩家，不冻结世界刷新。
  const SPAWN_CLEAR_RADIUS_M = 45;
  const enemyInSight = (state.value?.entities ?? []).some(
    (e) => e.side === "enemy" && e.alive && Math.hypot(e.x - me.x, e.y - me.y) <= SPAWN_CLEAR_RADIUS_M,
  );
  if (enemyInSight) return;
  // 区域显式声明"不刷新"（refresh_rate=0）或是安全区：不在区内落怪，改到区外野地刷新
  const zoneBlocksSpawn = !!currentZone && (currentZone.kind === "safe" || currentZone.refresh_rate === 0);

  // 检查该区域野怪是否已全死
  const zoneEnemies = (state.value?.entities ?? []).filter((e) => {
    if (e.side !== "enemy") return false;
    const zoneName = (e as any).zoneName;
    return zoneName === currentZone?.name;
  });
  const allDead = zoneEnemies.length > 0 && zoneEnemies.every((e) => !e.alive);

  // 有活着的怪，不刷新
  if (zoneEnemies.some((e) => e.alive)) return;

  // 根据区域配置决定是否刷新
  if (currentZone && !zoneBlocksSpawn) {
    // 有区域配置：检查刷新计时
    if (!zoneRespawnReady && !allDead) return;
    spawnZoneMobs(currentZone, me.x, me.y);
    zoneRespawnReady = false;
    bumpLocalMobsEpoch();
    state.value.events.push(`[${currentZone.name}] 野怪刷新！`);
  } else {
    // 野外（无区域配置 / 安全区不落区内怪）：每 60 秒自动刷新
    //   ★ 不再用"场上任意位置有敌人"整体停刷（远处有怪也会把兜底刷怪压死）；
    //     是否刷新已由上方 45 米视野判定统一负责。
    const archetypes = [
      { name: "哥布林斥候", hp: 30, atk: 6 },
      { name: "巨狼",       hp: 60, atk: 10 },
      { name: "毒蛇",       hp: 25, atk: 8 },
      { name: "蝙蝠",       hp: 20, atk: 5 },
      { name: "骷髅兵",     hp: 50, atk: 12 },
    ];
    let seq = 0;
    for (let i = 0; i < 5; i++) {
      const arch = archetypes[i % archetypes.length];
      const angle = Math.random() * Math.PI * 2;
      const dist = 30 + Math.random() * 70;
      const id = `localmob_${Date.now()}_${seq++}`;
      // ★ 刷新点：推出 safe zone 并夹进当前地图边界（否则可能刷在区内/图外永远遇不到）
      const rawSpot = pushOutsideSafeZones(me.x + Math.cos(angle) * dist, me.y + Math.sin(angle) * dist);
      const spot = freeEnemySpot(rawSpot.x, rawSpot.y);
      state.value.entities.push({
        id, name: arch.name, side: "enemy",
        x: spot.x,
        y: spot.y,
        vx: 0, vy: 0,
        hp: arch.hp, maxHp: arch.hp,
        atk: arch.atk, level: 1,
        facing: 180, cooldown: 0, alive: true,
      });
    }
    state.value.events.push(`[local-mob] 已 spawn 5 只野兽`);
  }
}

/* ============================================================
   ★ 墙体碰撞网格（对齐 Rotten-Soup 的 Tile.blocked()）
   ------------------------------------------------------------
   数据源：compiled_dawnlike.json 里每个 tile 的 properties.blocked。
   构建：把当前地图全部 tilelayer 叠加成 cols×rows 的 Uint8Array。
   判定：resolveGridMove() 分轴求解，撞墙可沿墙滑行。
   详见 collision.ts 顶部注释。
   ============================================================ */
let walkGrid: WalkGrid | null = null;
/** 网格世代号：每次重建自增，用于"只在新网格时上报给宿主"（敌人碰撞用） */
let walkGridEpochSeq = 0;
/** 连通域索引（出生点必须落在主连通域，否则会被困在封闭小口袋里） */
let walkIndex: WalkIndex | null = null;
/** 已被斧头破坏的格索引集合（持久碎屑留痕覆盖层）；换图随 rebuildWalkGrid 清空 */
const brokenCells = new Set<number>();
let tileFlags: TileFlagTable | null = null;
/** 玩家碰撞半径（米）。沿用旧实现的 PLAYER_R = 0.4；1 格 = 1 米，故 0.4 不会卡门缝 */
const PLAYER_COLLIDE_R = 0.4;
/** 落点与 portal 的最小净空（米）。portal 触发半径是 2.5（见 localTick），
 *  留 3 米避免"一进图就被判进传送门，反复切图死循环"。 */
const PORTAL_CLEARANCE_M = 3;
/** portal 触发半径（米）——与 Rotten-Soup 的"踩到出口即切图"等价 */
const PORTAL_TRIGGER_M = 1.2;
const PORTAL_TRIGGER_M_RADIUS = 0.6;

/** 切图后闸门：必须"先走出所有触发圈"才允许再次触发。
 *  防任何原因（落点约束无解、玩家站着不动、宿主强行摆位）导致落点在圈内时无限切图。 */
let portalLatchPending = false;
/** 点击寻路连续被墙挡住的 tick 数（≥3 放弃本次 moveTo）。
 *  ★ 只在 A* 无解（目标不可达）时的直线兜底分支里生效 —— 有路径时不再需要。 */
let moveToBlockedTicks = 0;

/* ============================================================
   ★ 点击寻路（A*）
   ------------------------------------------------------------
   旧实现：朝目标点直线走，撞墙就左右滑，两轴都被挡 3 tick 就放弃。
   问题：点到墙后/隔着墙的目标永远走不到（Rotten-Soup 用 ROT.Path.AStar）。
   现实现：点下时在 WalkGrid 上跑 A* 得到路点队列，沿队列走；
           目标格站不下（点到了墙上）则自动改走主连通域内最近的可站格。
           无网格（fallback 图）或目标不可达 → 退回旧直线逻辑。
   ============================================================ */
let moveToPath: Array<{ x: number; y: number }> = [];
/** 路径缓存键（目标 + 关卡）：变化才重算，避免每 tick 跑 A* */
let moveToPathKey = "";
/** 本次 moveTo 是否 A* 无解（true → 用直线兜底 + 3 tick 放弃） */
let moveToUnreachable = false;

/** 点击地面特效（世界米坐标；t0 是 _animTick 起始帧，用于算进度） */
interface ClickFx {
  x: number;
  y: number;
  /** 可达（绿） / 不可达（红） */
  ok: boolean;
  t0: number;
}
let clickFxList: ClickFx[] = [];
/** 点击特效持续帧数（_animTick 是 60fps 帧计数 → 36 帧 ≈ 0.6 秒） */
const CLICK_FX_FRAMES = 36;

/* ============================================================
   ★ 打击感：震屏 + 顿帧
   ============================================================ */
/** 当前震屏剩余帧数（0 = 无震屏）；正值时 render() 对 canvas 做随机偏移 */
let shakeFrames = 0;
/** 震屏强度（像素）；每帧由 shakeTick() 衰减至 0 */
let shakeIntensity = 0;
/** 顿帧计数器（>0 时跳过 render()）；命中帧设为 HIT_STOP_FRAMES */
let hitStopFrames = 0;
const SHAKE_DURATION = 6;   // 帧（0.1s @60fps）
const HIT_STOP_FRAMES = 3;  // 帧（约 50ms）

/** 触发震屏（普通 / 爆炸加强）
 *  ★ 2026-11-22 用户反馈：打击感从「整个画面震动」改为「被打的实体震动+闪烁」——
 *  render() 不再读 shakeFrames 做全画面偏移，此函数保留只为兼容旧调用/window API。 */
function triggerShake(intensity = 4): void {
  if (intensity > shakeIntensity) {
    shakeIntensity = intensity;
    shakeFrames = SHAKE_DURATION;
  }
}

/** ★ 被打实体震动：hitFlashMs 剩余时间内 sprite 随机抖动（±3px 线性衰减到 0）。
 *  受击标记 hitFlashMs 由命中结算写入（entry.ts applyDamage / mockHost 同），250ms。 */
function hitShakeOffset(e: any): { ox: number; oy: number } {
  const ms = Number(e?.hitFlashMs ?? 0);
  if (ms > 0) {
    const amp = Math.min(1, ms / 250) * 3;
    return { ox: (Math.random() - 0.5) * 2 * amp, oy: (Math.random() - 0.5) * 2 * amp };
  }
  return { ox: 0, oy: 0 };
}

/** ★ 被打实体闪烁：hitFlash 期间 sprite 透明度高频闪（1 ↔ 0.45，与红闪叠加强化反馈） */
function hitFlashAlpha(e: any): number {
  const ms = Number(e?.hitFlashMs ?? 0);
  if (ms > 0 && Math.floor(_animTick / 3) % 2 === 1) return 0.45;
  return 1;
}

/** 触发顿帧 */
function triggerHitStop(): void {
  hitStopFrames = HIT_STOP_FRAMES;
}

/** 每帧调用一次，衰减震屏和顿帧 */
function tickScreenEffects(): void {
  if (hitStopFrames > 0) hitStopFrames--;
  if (shakeFrames > 0) shakeFrames--;
  if (shakeFrames === 0) shakeIntensity = 0;
}

/** 把打击感 API 暴露到 window，供同窗口 mockHost.ts 调用 */
(window as any).__fsTriggerShake = (intensity?: number) => triggerShake(intensity);
(window as any).__fsTriggerHitStop = () => triggerHitStop();

function clearMoveTo(): void {
  input.value.moveTo = null;
  moveToPath = [];
  moveToPathKey = "";
  moveToUnreachable = false;
  moveToBlockedTicks = 0;
  autoApproachTarget.value = null;  // ★ 方案一：取消 moveTo 时同步取消自动逼近
}

/** 目标 + 关卡名 → 路径缓存键（换图 / 换目标才重算） */
function moveToKey(tx: number, ty: number): string {
  return `${currentLevelName.value}|${tx.toFixed(2)},${ty.toFixed(2)}`;
}

/**
 * 重算 A* 路径并写入 moveToPath。返回是否可达。
 * 无网格时返回 true（视为"直线可达"，由旧逻辑处理）。
 */
function recomputeMoveToPath(tx: number, ty: number): boolean {
  moveToPathKey = moveToKey(tx, ty);
  if (!walkGrid || !walkIndex) {
    moveToPath = [];
    moveToUnreachable = false;
    return true;
  }
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (!me) return false;
  const p = findPath(walkGrid, walkIndex, me.x, me.y, tx, ty);
  if (!p) {
    moveToPath = [];
    moveToUnreachable = true;
    return false;
  }
  moveToPath = p.map((pt) => ({ x: pt.x, y: pt.z }));
  moveToUnreachable = false;
  return true;
}

/** 沿 A* 路点走一步；路点走完 / 到达终点 → 结束本次 moveTo */
function followMoveToPath(me: Entity): boolean {
  while (moveToPath.length) {
    const wp = moveToPath[0];
    const ddx = wp.x - me.x;
    const ddy = wp.y - me.y;
    const d = Math.hypot(ddx, ddy);
    if (d < 0.22) { moveToPath.shift(); continue; }   // 已到该路点 → 取下一个
    const step = Math.min(d, LOCAL_MOVE_SPEED_M * TICK_DT);
    me.x += (ddx / d) * step;
    me.y += (ddy / d) * step;
    // ★ 八方向 snap（同移动，2026-11-14）
    me.facing = snapFacing8((Math.atan2(ddy, ddx) * 180) / Math.PI);
    return true;
  }
  clearMoveTo();
  return false;
}

/* ============================================================
   ★ 战争迷雾（对齐 Rotten-Soup 的 Tile.visible() + ROT.FOV）
   ------------------------------------------------------------
   三层状态：未探索（全黑）/ 已探索但当前不可见（暗纱）/ 可见（清晰）。
   遮挡来自 walkGrid.vision（tileset 的 blocks_vision）——与远程武器的
   "光能过箭就能过"判定同源。
   实现：FOV 只在"玩家跨格"时重算；迷雾用 1 像素 = 1 格的离屏画布，
        渲染时整体放大成 1 次 drawImage（与 mapBake 的思路一致）。
   ============================================================ */
/** 玩家视野半径（米）。Rotten-Soup 火把约 7 格；这里取 13 米 ≈ 视野窗口的一半 */
const FOV_RADIUS_M = 13;
/** 已探索格（1 = 曾经看见过）——切图清空 */
let fogExplored: Uint8Array | null = null;
/** 当前可见格（玩家跨格时由 computeFov 重算） */
let fogVisible: Uint8Array | null = null;
/** 迷雾离屏画布（1 像素 = 1 格） */
let fogCanvas: HTMLCanvasElement | null = null;
let fogCtx: CanvasRenderingContext2D | null = null;
let fogImageData: ImageData | null = null;
/** 上次计算 FOV 的格坐标（相同则不重算，省 CPU） */
let lastFovCell = { gx: -999, gz: -999 };
let lastFovLevel = "";
/** 已探索比例（HUD 显示用） */
const fogExploredPct = ref(0);

/** 换图 / 首次建网格时重置迷雾缓冲 */
function resetFog(g: WalkGrid): void {
  if (fogCanvas && fogCanvas.width === g.cols && fogCanvas.height === g.rows) {
    fogExplored!.fill(0);
    fogVisible!.fill(0);
    fogCtx!.clearRect(0, 0, g.cols, g.rows);
    lastFovCell = { gx: -999, gz: -999 };
    return;
  }
  fogCanvas = document.createElement("canvas");
  fogCanvas.width = g.cols;
  fogCanvas.height = g.rows;
  fogCtx = fogCanvas.getContext("2d", { willReadFrequently: true });
  fogExplored = new Uint8Array(g.cols * g.rows);
  fogVisible = new Uint8Array(g.cols * g.rows);
  fogImageData = fogCtx ? fogCtx.createImageData(g.cols, g.rows) : null;
  lastFovCell = { gx: -999, gz: -999 };
}

/** 重算 FOV + 更新已探索标记 + 重绘迷雾位图（仅在玩家跨格时真正执行） */
function refreshFov(mx: number, mz: number): void {
  if (!fogEnabled.value || !walkGrid || !fogExplored || !fogVisible) return;
  const g = walkGrid;
  if (lastFovLevel !== currentLevelName.value) {
    lastFovLevel = currentLevelName.value;
    lastFovCell = { gx: -999, gz: -999 };
  }
  const c = metersToCell(g, mx, mz);
  if (c.gx === lastFovCell.gx && c.gz === lastFovCell.gz) return;
  lastFovCell = { gx: c.gx, gz: c.gz };

  fogVisible = computeFov(g, mx, mz, FOV_RADIUS_M);
  let seen = 0;
  for (let i = 0; i < fogExplored.length; i++) {
    if (fogVisible[i]) fogExplored[i] = 1;
    if (fogExplored[i]) seen++;
  }
  fogExploredPct.value = Math.round((seen / fogExplored.length) * 100);

  // 重绘位图：未探索 = 全黑；已探索但不可见 = 半透明暗纱；可见 = 透明
  const img = fogImageData && fogCtx && fogCanvas ? fogImageData : null;
  if (img && fogCtx) {
    const d = img.data;
    for (let i = 0; i < fogExplored.length; i++) {
      const o = i * 4;
      const a = fogVisible[i] ? 0 : (fogExplored[i] ? 168 : 255);
      d[o] = 6; d[o + 1] = 6; d[o + 2] = 10; d[o + 3] = a;
    }
    fogCtx.putImageData(img, 0, 0);
  }
}

/** 某世界米坐标当前是否可见（不可见 = 不画这个实体） */
function isVisibleAt(mx: number, mz: number): boolean {
  if (!fogEnabled.value || !walkGrid || !fogVisible) return true;
  const c = metersToCell(walkGrid, mx, mz);
  if (c.gx < 0 || c.gx >= walkGrid.cols || c.gz < 0 || c.gz >= walkGrid.rows) return false;
  return fogVisible[c.gz * walkGrid.cols + c.gx] === 1;
}

/* ============================================================
   ★ 敌人碰撞（前端统一收口）
   ------------------------------------------------------------
   背景：敌人位姿由宿主推进（真实宿主 entry.ts / standalone mockHost.ts），
   但墙的位置只有 iframe 侧知道（tileset 属性表 + 地图 JSON 都在前端解）。
   宿主把敌人直线推向玩家 → 穿墙、隔墙贴脸。

   做法：不把"宿主的绝对坐标"当结果，而是当成**每 tick 的意图位移**：
     D = 宿主本 tick 位置 − 宿主上一 tick 位置     ← 意图（方向 + 步长）
     F = stepWithAvoidance(grid, F_prev, D)       ← 在自己的位置积分，带碰撞 + 局部避障
   于是：
     ① 敌人永远不会落在墙里（F 一定合法）；
     ② 撞墙不是原地抖，而是沿墙绕行（stepWithAvoidance 会按"与期望方向最接近"
        的顺序试其余 7 个方向）；
     ③ 前端只消费意图，不与宿主的绝对坐标打架（不会出现回拉 / 瞬移）。
   兜底：宿主的位移过大（>1.2 米/tick = 传送，如安全区推出）或 F 与宿主偏离
        超过 3 米 → 直接以宿主位置为准并吸附到最近合法格。
   ============================================================ */
const ENEMY_COLLIDE_R = 0.38;
/** 单 tick 位移超过该值视为"传送"（正常追击 0.2~0.3 米/tick） */
const ENEMY_TELEPORT_M = 1.2;
/** F 与宿主位置的允许偏离上限（超出就对齐，防止长期漂移） */
const ENEMY_DRIFT_MAX_M = 3;
/** 每只怪的转向状态：宿主上一 tick 位置 + 前端积分出来的位置 */
const enemySteerState = new Map<string, { hostX: number; hostY: number; fx: number; fy: number }>();

/** 把一只怪对齐到宿主的合法位置（越界/墙里 → 吸附到最近的合法格） */
function alignEnemyToHost(e: Entity): void {
  // ★ 修复「野怪瞬移」：此前这里调 snapEnemySpawn(e.x, e.y) —— 宿主推来的坐标一旦落进
  //   障碍物（森林树冠），会在最多 8 环外重新搜一个「空闲格」并把怪瞬移过去，画面上
  //   就是野怪凭空跳几格。宿主侧已有 unstickEnemies + 碰撞收口保证位置合法，
  //   客户端只需忠实对齐宿主坐标，不再做第二次吸附。
  enemySteerState.set(e.id, { hostX: e.x, hostY: e.y, fx: e.x, fy: e.y });
}

/** 对宿主推来的敌怪数组做碰撞收口（就地改写 x/y；在 state.value 赋值前调用） */
function applyEnemyCollision(entities: Entity[]): void {
  if (!walkGrid) { enemySteerState.clear(); return; }
  const seen = new Set<string>();
  for (const e of entities) {
    if (!e || e.side !== "enemy" || e.alive === false) continue;
    seen.add(e.id);
    const hx = e.x;
    const hy = e.y;
    const prev = enemySteerState.get(e.id);
    if (!prev) { alignEnemyToHost(e); continue; }          // 新怪（首见）
    const dx = hx - prev.hostX;
    const dy = hy - prev.hostY;
    const dist = Math.hypot(dx, dy);
    const drift = Math.hypot(hx - prev.fx, hy - prev.fy);
    if (dist > ENEMY_TELEPORT_M || drift > ENEMY_DRIFT_MAX_M) { alignEnemyToHost(e); continue; }
    if (dist < 1e-6) {                                     // 宿主本 tick 没动（攻击/被挡）
      e.x = prev.fx;
      e.y = prev.fy;
      enemySteerState.set(e.id, { hostX: hx, hostY: hy, fx: prev.fx, fy: prev.fy });
      continue;
    }
    // ★ 修复（野怪进图后"消失"）：AvoidResult 的深度轴字段名是 z（collision.ts
    //   统一用 x/z），而实体模型用 y —— 这里曾写 `r.y`，恒为 undefined，
    //   于是每只怪被写成 y=undefined → 渲染/小地图的可见性判定全 false → 整图野怪
    //   看上去"没了"（实体其实还在，HUD 也还在数）。
    const r = stepWithAvoidance(walkGrid, prev.fx, prev.fy, dx, dy, dist, ENEMY_COLLIDE_R);
    e.x = r.x;
    e.y = r.z;
    enemySteerState.set(e.id, { hostX: hx, hostY: hy, fx: r.x, fy: r.z });
  }
  for (const id of Array.from(enemySteerState.keys())) if (!seen.has(id)) enemySteerState.delete(id);
}

/**
 * 依据当前地图重建碰撞网格。读 getTiledRaw()（normalizeTiledMap 落的原始 Tiled JSON），
 * 所以必须在 loadMapConfig / loadLevelByName 之后调用。
 * 取不到 tileset 属性 → walkGrid 置空 → 自动降级为"无阻挡"（与旧行为一致，不会崩）。
 */
async function rebuildWalkGrid(levelLabel = ""): Promise<void> {
  walkGrid = null;
  walkIndex = null;
  brokenCells.clear(); // ★ 换图：破坏留痕不跨地图继承
  // ★ 网格重建 → 世代号自增，下一次 tick 一定会把新网格重发给宿主
  walkGridEpochSeq++;
  const tiled = getTiledRaw();
  if (!tiled) return;
  // ★ 一致性守卫：getTiledRaw() 是模块级缓存，地图走 fallback 分支时它会残留上一张图。
  //   尺寸对不上就认为不是当前地图 → 不建网格（宁可无碰撞，也不要错位的墙）。
  const cfgSize = mapCfg.value?.size;
  const tW = Number((tiled as any).width) || 0;
  const tH = Number((tiled as any).height) || 0;
  if (cfgSize && (tW !== cfgSize[0] || tH !== cfgSize[1])) {
    console.warn(
      `[field-survival] Tiled 原始数据尺寸 ${tW}×${tH} 与当前关卡 ${cfgSize[0]}×${cfgSize[1]} 不一致` +
        "（可能是 fallback 关卡）→ 本次不启用碰撞",
    );
    return;
  }
  try {
    if (!tileFlags) tileFlags = await loadTileFlags();
    if (!tileFlags || Object.keys(tileFlags).length === 0) return;
    walkGrid = await buildWalkGridAsync(tiled as any, tileFlags, 1);
    if (!walkGrid) return;
    walkIndex = buildWalkIndex(walkGrid, PLAYER_COLLIDE_R);
    // ★ 换图重置战争迷雾（已探索标记不跨图继承）
    resetFog(walkGrid);
    const comp = walkIndex.sizes[walkIndex.largest] ?? 0;
    console.info(
      `[field-survival] 碰撞网格（${levelLabel || currentLevelName.value}）：${gridStats(walkGrid)}；` +
        `主连通域 ${comp} 格 / 共 ${walkIndex.sizes.length - 1} 个连通域`,
    );
  } catch (err) {
    walkGrid = null;
    walkIndex = null;
    console.warn("[field-survival] 碰撞网格构建失败 → 降级为无阻挡：", err);
  }
}

// ★ M0（2026-12-06）：样例/agent 覆盖注册后，渲染与碰撞读的仍是旧 getTiledRaw() / 烘焙缓存 /
//   碰撞网格（registerStoryMapFile 只换地图包对象）→ 覆盖到达时重建三件套，否则要重进段才生效。
// ★ M2：重建前把旧烘焙图留 300ms 做交叉淡化，避免画面「突变」。
let segFadePrev: any = null;
let segFadeT0 = 0;
watch(segmentRev, async () => {
  const lv = currentLevelName.value;
  if (!isSegmentLevel(lv)) return;
  segFadePrev = peekBaked();
  segFadeT0 = performance.now();
  const cfg = await loadMapConfig(lv);
  mapCfg.value = cfg;
  loadedLevelName = lv;
  await rebuildWalkGrid(lv);
  invalidateBake();
});

/**
 * 决定关卡落点 —— 薄封装：真正的策略在 collision.pickSpawn（唯一真相源，
 * 可被离线仿真直接调用，避免测试与线上两套代码漂移）。这里只负责：
 *   1. 把 portal 列表 + 净空常量喂进去；
 *   2. 打日志 + 打警告。
 *
 * 落点规则（详见 collision.ts 的 pickSpawn）：
 *   ① 原坐标（通常是 (0,0) 地图中心）在主连通域且离 portal ≥3 米 → 原样用；
 *   ② 否则挪到主连通域内最近的合规格；
 *   ③ 净空无解的极小图 → 只保连通域（并 warn）；
 *   ④ 网格全墙 → 保持原位，靠 resolveMove 的自解困放行。
 *
 * 两条硬约束都是仿真发现的，不靠读代码：
 *   ★ 连通域：mulberryForest 中心旁有个仅 4 格的封闭口袋，只按"最近可走格"落点
 *     会让玩家 6000 tick 只走过 4 格（= 被困死）。
 *   ★ 净空：地图标注的 PLAYER 在 mulberryForest / mulberryGraveyard / lichLair 里
 *     离切图触发点只有 1.00 米，而触发半径 2.5 米 → 用它当落点会一进图就反复切图。
 */
function settleSpawn(mx: number, mz: number): { x: number; z: number } {
  if (!walkGrid || !walkIndex) return { x: mx, z: mz };
  const portals = (mapCfg.value?.decorations || [])
    .filter((d: any) => (d as any).kind === "portal")
    .map((d: any) => ({ x: d.x as number, z: d.y as number }));
  const pick = pickSpawn(walkGrid, walkIndex, mx, mz, {
    avoid: portals,
    clearance: PORTAL_CLEARANCE_M,
  });
  if (pick.relocated) {
    console.info(
      `[field-survival] 落点 (${mx.toFixed(1)}, ${mz.toFixed(1)}) 不满足落点约束 → 挪到 ` +
        `(${pick.x.toFixed(1)}, ${pick.z.toFixed(1)})（主连通域 ${walkIndex.sizes[walkIndex.largest]} 格，` +
        `最近 portal ${pick.avoidDist.toFixed(2)} 米）`,
    );
  }
  if (!pick.clearanceOk && portals.length > 0) {
    console.warn(
      `[field-survival] 本图找不到离 portal ≥${PORTAL_CLEARANCE_M} 米的落点` +
        `（实际 ${pick.avoidDist.toFixed(2)} 米）→ 已退化为只保连通域；` +
        "切图闸门 portalLatchPending 会兜住「一进图就反复切图」",
    );
  }
  return { x: pick.x, z: pick.z };
}

/**
 * 客户端权威 tick（★ 单一数据源）
 *
 * 设计：玩家位姿（x/y/facing）只在 game.html 内推进一次（每 100ms 一 tick），
 *   再把结果通过 sendTick 的 player 字段上报宿主；宿主只做镜像、不再重复积分，
 *   消除"前端 0.3 米/帧 + 宿主 3 米/帧"双写导致的位移回退 / 松手瞬移。
 * 速度：与 entry.ts 的 MOVE_SPEED_M 同为 3 米/秒（一 tick 位移 0.3 米）。
 * 边界：与 entry.ts clampX/clampY 对齐，取 ±1490 米。
 */
const LOCAL_MOVE_SPEED_M = 3;     // 米/秒（与 entry.ts MOVE_SPEED_M 一致）
const TICK_DT = 0.1;              // 与 loop() 的 TICK_MS=100 对应
/** ★ 409 连击防护：宿主通知「游戏已结束/无活跃状态」后置 true，
 *   loop() 据此停发 tick；收到任何宿主回包（tf_plugin_state）即解除。
 *   必须在 script setup 顶层（与 loop 同级）声明，否则 loop() 闭包访问不到 onMounted 内部的 const。 */
const tickHalted = ref(false);
/** ★ 出生点安全化只跑一次（首次进入 playing），后续切图走 switchLevel 自己的 settleSpawn */
let spawnSafetyDone = false;
/** ★ 进剧情副本自动弹剧情窗 + 入场剧情（2026-12-15 待补④）
 *
 *  ★★ 2026-12-15 修「剧情弹窗关不掉」：
 *    宿主是**每帧全量回写 plugin_state**（见 entry.ts 顶部注释）→ 前端每帧都会拿到
 *    一个**全新的 state 对象**，其中 dungeonContext 也是**新对象引用**。
 *    原先 watch 的是整个 dungeonContext 对象 → 每帧都触发 →
 *      ① 玩家点 × 关掉，下一帧立刻被强制弹回来（关不掉）；
 *      ② 剧情记录每帧被清空重填（历史模式里的对话会凭空消失）。
 *    修法：**只认「副本 key 变了」**（= 真正进/出副本这一次）才重置记录并弹窗；
 *      同一副本内的重复推送一律不动弹窗状态。
 */
let dungeonStoryKey = "";
watch(() => String((state.value as any)?.dungeonContext?.key || ""), (key: string) => {
  // ★ 进/出副本：HUD 与宿主布局会变（副本按钮/规则条等）→ 重算画布适配，别等转屏才恢复
  scheduleFitCanvas();
  if (!key) {
    // ★ 离开副本：关窗 + 清记录（key 变空只发生一次，不会反复清）
    dungeonStoryKey = "";
    dungeonStoryOpen.value = false;
    dungeonStoryLog.value = [];
    dungeonChoice.value = null;
    return;
  }
  if (key === dungeonStoryKey) return;   // 同一副本的重复推送 → 什么都不做
  dungeonStoryKey = key;
  const dc: any = (state.value as any)?.dungeonContext;
  dungeonStoryLog.value = [];
  dungeonChoice.value = null;
  if (String(dc?.kind) === "story") {
    // ★ 诡异副本：入场剧情取 spec.weird.story.intro（不是 spec.desc 的一句话）
    const intro = dc.spec?.weird?.story?.intro;
    const entry = String(intro?.text || "").trim()
      || String(dc.spec?.desc || "").trim();
    dungeonStoryLog.value.push({ who: String(intro?.who || "入场"), text: entry || "你走进了这个地方。" });
    dungeonStoryOpen.value = true;
  }
});
/** ★ 关闭剧情弹窗：记录保留（可再从 HUD 的 📖 按钮翻出来重看 / 补答心结点） */
function closeDungeonStory(): void {
  dungeonStoryOpen.value = false;
}
/** ★ 重新打开剧情弹窗（HUD 的 📖 按钮） */
function reopenDungeonStory(): void {
  dungeonStoryOpen.value = true;
}
/** ★ HUD 的「📖 剧情」入口：弹窗被关掉后还能翻出来重看；
 *    心结点（三个选项）还没答时更要紧 —— 答错档位直接掉到「转身就走」。 */
const dungeonStoryReopenable = computed(() => {
  if (dungeonStoryOpen.value) return false;
  if (!dungeonHud.value) return false;
  return dungeonStoryLog.value.length > 0 || !!dungeonChoice.value;
});
/** 心结点还没答（按钮要显眼、要有提示音般的醒目） */
const dungeonStoryPending = computed(() => !!dungeonChoice.value?.options?.length);
/* ---------------- ★ 诡异副本：结算面板 + 心结点选项（2026-12-15） ---------------- */
/** 结算数据（宿主 state.dungeonResult） */
const dungeonResult = ref<any>(null);
const dungeonResultOpen = ref(false);
/**
 * ★★ 2026-12-15 修「结算面板关不掉」：
 *   宿主每帧全量回写 plugin_state → state.dungeonResult 每次推送都是**新对象**
 *   → 原先 watch 整个对象 → 每帧触发 → 点「确定」关掉后，下一帧立刻又弹回来。
 *   修法：只认「**结算内容变了**」才自动弹；玩家关掉后这份签名就记着，同一份结算不再弹。
 *   （签名里带宿主给的 at 时间戳 → 两次内容相同的结算也能区分开）
 */
let dungeonResultSig = "";
function dungeonResultSignature(r: any): string {
  if (!r) return "";
  const st = r?.stats || {};
  return [
    r.at || 0,
    r.rank || "", r.label || "", r.text || "", r.gap || "",
    st.truths ?? 0, st.bossKilled ? 1 : 0,
  ].join("|");
}
watch(() => (state.value as any)?.dungeonResult, (r: any) => {
  const sig = dungeonResultSignature(r);
  if (!r) { dungeonResult.value = null; dungeonResultOpen.value = false; dungeonResultSig = ""; return; }
  dungeonResult.value = r;
  if (sig === dungeonResultSig) return;   // 同一份结算的重复推送 → 不重复弹
  dungeonResultSig = sig;
  dungeonResultOpen.value = true;
  dungeonStoryOpen.value = false;          // 结算优先，压住剧情弹窗
});
/** ★ 关闭结算面板（签名保留 → 同一份结算不再自动弹） */
function closeDungeonResult(): void {
  dungeonResultOpen.value = false;
}
/** 心结点的三个选项（宿主回 CHOICE:<json>） */
const dungeonChoice = ref<{ who?: string; text?: string; options: Array<{ id: string; text: string }> } | null>(null);
/** 选了哪个选项 */
async function onDungeonChoose(opt: { id: string; text: string }): Promise<void> {
  if (!opt) return;
  dungeonChoice.value = null;
  const resp = await sendSysCmdAwait("sys_dungeon_choice", { choice: opt.id, text: opt.text }, 8000);
  dungeonStoryLog.value.push({ who: "你", text: opt.text });
  if (resp) dungeonStoryLog.value.push({ who: "？？？", text: resp });
  dungeonStoryOpen.value = true;
}
/** ★ 副本储存位启动自愈只跑一次（M0 数据层；每次进 playing 都会触发 phase watch） */
let dungeonInitDone = false;
/** ★ 副本进入中（防一帧内重复触发感应圈；切图后由 level watch 复位） */
let dungeonEnterPending = false;
// ★ 按地图实际大小自适应 WORLD_LIMIT（不再硬编码 ±1500）
let worldLimitCache = { w: 0, h: 0, limit: 0 };
function worldLimitM(): number {
  const cfg = mapCfg.value;
  if (!cfg) return 1490;
  const w = cfg.size?.[0] ?? 3000;
  const h = cfg.size?.[1] ?? 3000;
  if (worldLimitCache.w === w && worldLimitCache.h === h) return worldLimitCache.limit;
  const limit = Math.max(w, h) / 2 - 1;
  worldLimitCache = { w, h, limit };
  return limit;
}
/** 区域刷新机制 */
const DETECTION_RADIUS_M = 10;      // 脱战检测半径（米）
const ZONE_RESPAWN_SEC = 45;       // 离开区域后刷新野怪时间（秒）
const TICK_RATE_MS = 100;          // tick 间隔（毫秒）
/** 本地权威位姿缓存：宿主 state 推回时用它覆盖宿主侧玩家坐标（防回退） */
let lastLocalPose: { x: number; y: number; facing: number } | null = null;

/** ★ 音效手势解锁监听的清理函数（onBeforeUnmount 里摘掉） */
let unlockGestureCleanup: (() => void) | null = null;
/** 区域刷新追踪 */
let currentZoneName: string | null = null;       // 玩家当前所在区域
let zoneLeftTick: number = 0;                    // 离开区域的 tick 时间
let zoneRespawnReady = false;                    // 是否可以刷新该区域野怪

function localTick(): void {
  if (!state.value || state.value.phase !== "playing") return;
  const s = state.value;
  vehCdTick.value = (vehCdTick.value + 1) % 1000000;   // ★ 载具技能 CD 倒计时刷新驱动（10Hz）
  // 1. 推进玩家位置（全流程唯一积分点）
  const me = s.entities.find((e) => e.side === "player");
  if (me) {
    // ★ 记录本 tick 起始位置：位移算完后再交给网格碰撞求解（分轴拒绝 / 沿墙滑行）
    const beforeX = me.x;
    const beforeZ = me.y;
    // ★ 载具（2026-12-07）：乘坐态阻断玩家输入积分，移动源改乘客三源（驾驶员跟随/自动巡航/停驻）
    if (rideState.mode === "ride" && rideState.vehicleId) applyRidePassengerMove(s, me);
    const dx = rideState.mode === "ride" ? 0 : input.value.dx;
    const dy = rideState.mode === "ride" ? 0 : input.value.dy;
    if (dx !== 0 || dy !== 0) {
      // 斜向归一化：任意方向速度一致
      const len = Math.hypot(dx, dy) || 1;
      // ★ 跳跃（2026-12-12）：滞空期间水平速度 ×1.35（移动式跳跃）；仍走统一网格碰撞
      const jMul = rideState.mode === "ride" ? 1 : jumpSpeedMul();
      // ★ 2026-12-12 速度口径（用户定）：驾驶=载具 25 km/h（≈6.94 m/s，比角色 10 km/h 快 15）；
      //   乘坐态不走本分支（applyRidePassengerMove 跟随驾驶员 3.2 m/s）。
      const mvSpeed = rideState.mode === "drive" ? VEHICLE_DRIVE_SPEED_M : LOCAL_MOVE_SPEED_M;
      me.x += (dx / len) * mvSpeed * jMul * TICK_DT;
      me.y += (dy / len) * mvSpeed * jMul * TICK_DT;
      // ★ 验收修复（2026-11-14）：facing 改八方向 snap（原实现量化四方向，斜向移动时
      //   扇形指示区/朝向判定只有 0/90/180/270 → 用户实测「只有四方向没有八方向」）。
      //   0=右 90=下 180=左 270=上（与渲染层 dirIndex / facingLeft 一致）
      me.facing = snapFacing8((Math.atan2(dy, dx) * 180) / Math.PI);
      // 摇杆接管 → 放弃点击寻路（含路径队列）
      if (input.value.moveTo || moveToPath.length) clearMoveTo();
    } else if (input.value.moveTo) {
      // ★ 点击寻路：优先沿 A* 路点走；无网格或 A* 无解 → 退回直线 + 3 tick 放弃
      const tx = input.value.moveTo.x;
      const ty = input.value.moveTo.y;
      const key = moveToKey(tx, ty);
      if (key !== moveToPathKey) recomputeMoveToPath(tx, ty);   // 目标变了 / 换图了 → 重算
      if (!moveToUnreachable && walkGrid && walkIndex) {
        followMoveToPath(me);        // 内部：路点走完会 clearMoveTo
      } else {
        // 直线兜底（无网格的 fallback 图 / A* 无解）：撞墙由下面的 3-tick 兜底放弃
        const ddx = tx - me.x;
        const ddy = ty - me.y;
        const dist = Math.hypot(ddx, ddy);
        if (dist < 0.3) clearMoveTo();
        else {
          const step = Math.min(dist, LOCAL_MOVE_SPEED_M * TICK_DT);
          me.x += (ddx / dist) * step;
          me.y += (ddy / dist) * step;
          // ★ 八方向 snap（同移动，2026-11-14）
          me.facing = snapFacing8((Math.atan2(ddy, ddx) * 180) / Math.PI);
        }
      }
    }

    // ★ 方案一：自动逼近（点击怪物后，localTick 持续驱动玩家走向目标，进入射程后自动发 skill）
    const aa = rideState.mode === "ride" ? null : autoApproachTarget.value;
    if (aa) {
      // 找到当前帧怪物位置（可能已移动）
      const target = s.entities.find((e) => e.id === aa.id && e.alive !== false);
      if (!target) {
        // 目标已死/消失 → 取消逼近
        autoApproachTarget.value = null;
      } else {
        const d2 = Math.hypot(target.x - me.x, target.y - me.y);
        // ★ V2_2 射程分离（2026-11-14）：进入射程的判据按**该技能的射程**算——
        //   近战技能 2m / 远程技能 4m（与宿主 attackRangeOf 同口径），各留 0.5m 余量。
        //   此前写死 4.5m：近战技能会在 2m 外「自动施放」→ 被宿主判超程拒收。
        const _aaSk = (s.skills || [])[aa.skillIdx] || {};
        const _aaReach = (_aaSk.range === "ranged" ? 4 : 2) + 0.5;
        if (d2 < _aaReach) {
          // ★ 进入射程（技能射程 + 0.5m 余量）→ 自动施放当前选中的技能
          autoApproachTarget.value = null;
          castSkill(aa.skillIdx);
        } else {
          // ★ 未到射程 → 设 moveTo 走过去（复用已有的 A* 寻路）
          input.value.dx = 0;
          input.value.dy = 0;
          input.value.moveTo = { x: target.x, y: target.y };
          // 目标变了 → 重算路径（用 live entity 最新坐标）
          const key = `${currentLevelName.value}|${target.x.toFixed(2)},${target.y.toFixed(2)}`;
          if (key !== moveToPathKey) recomputeMoveToPath(target.x, target.y);
        }
      }
    }

    // 松手立即停止：清空速度，宿主侧不会再产生余速滑行
    me.vx = 0;
    me.vy = 0;
    // 限制玩家在世界范围内（±1490，与 entry.ts 一致）
    me.x = Math.max(-worldLimitM(), Math.min(worldLimitM(), me.x));
    me.y = Math.max(-worldLimitM(), Math.min(worldLimitM(), me.y));
    // ★ 路段模式：硬夹在路段地图内——左端贴出生墙、右端留 1.5m 给出口触发
    //   （出口判据是 x ≥ 半宽-2，见下方 portal 检查），纵向夹可走带 z∈[-6,10]。
    //   修复：此前只有点击路径夹了 limX，摇杆/WASD 能一路走出地图（实测 X=258m）。
    if (isSegmentLevel(currentLevelName.value)) {
      const segHalf = (mapCfg.value ? mapCfg.value.size[0] : 137) / 2;
      me.x = Math.max(-segHalf + 1, Math.min(segHalf - 1.5, me.x));
      me.y = Math.max(-6, Math.min(10, me.y));
    }

    // —— 旧版装饰物推挤（★ 仅在无 Tiled 网格时生效）——
    //   Tiled 真实关卡里 decorations 只含 NPC / portal（无 tree/fence），这段本来就不触发；
    //   有 walkGrid 时改由 tileset 的 blocked 属性统一裁决，
    //   否则"圆形推挤"可能把玩家推进墙里，与网格判定打架。
    if (!walkGrid) {
      const PLAYER_R = 0.4;
      const OBSTACLE_R = 0.5;
      const decos = mapCfg.value?.decorations || [];
      for (const dec of decos) {
        // mulberry 风格：9298 木桩作为边界围墙（与树同效）
        if (dec.kind !== "tree" && dec.kind !== "dead_tree" && dec.kind !== "fence") continue;
        const dx = me.x - dec.x;
        const dy = me.y - dec.y;
        const d = Math.hypot(dx, dy);
        const minDist = PLAYER_R + OBSTACLE_R;
        if (d < minDist && d > 0.001) {
          // 推回到刚好不撞的位置
          const push = (minDist - d);
          me.x += (dx / d) * push;
          me.y += (dy / d) * push;
        } else if (d <= 0.001) {
          // 玩家与障碍完全重合，极端情况，往上推 0.1 米
          me.y += 0.1;
        }
      }
    }

    // ============================================================
    // ★ 地形碰撞（对齐 Rotten-Soup 的 Tile.blocked()）：墙 / 水 / 树 / 栅栏等
    //   一律来自 tileset 的 blocked 属性，见 collision.ts。
    //   分轴求解 → 撞墙后仍可沿墙滑行；起点已在墙里则放行（自解困）。
    // ============================================================
    if (walkGrid) {
      const res = resolveGridMove(walkGrid, beforeX, beforeZ, me.x, me.y, PLAYER_COLLIDE_R);
      me.x = res.x;
      me.y = res.z;
      // ★ 单格障碍自动绕行（2026-12-10 修「往左走卡死在路上」）：地形复杂化在路面撒了
      //   真阻挡树，BFS 只保证「存在一条路径」，按住左右键直走撞树就停死（实测 seg0
      //   row10 col45 树把玩家卡在 -9.6 半天不动）。X 被挡且玩家没按上下键 → 自动尝试
      //   ±y 滑动：贴着树上下蹭，绕过单格障碍后继续横移（横向卷轴标准 wall-slide）。
      if (res.hitX && Math.abs(dx) > 0 && Math.abs(dy) === 0) {
        for (const sy of [-0.3, 0.3]) {
          const tryZ = me.y + sy;
          if (isFreeAround(walkGrid, me.x, tryZ, PLAYER_COLLIDE_R)) {
            me.y = tryZ;
            break;
          }
        }
      }
      // ★ 只有"直线兜底"分支才需要 3-tick 放弃：
      //   有 A* 路径时（moveToUnreachable=false）撞墙只是暂时的，绕行逻辑会处理；
      //   无解时两轴都被挡说明真的过不去，贴着墙空推没意义 → 放弃。
      if (input.value.moveTo && moveToUnreachable && res.hitX && res.hitZ) {
        if (++moveToBlockedTicks >= 3) clearMoveTo();
      } else {
        moveToBlockedTicks = 0;
      }
    }

    // ★ 战争迷雾：位置定稿后刷新 FOV（内部按"跨格"节流，同格直接 return）
    refreshFov(me.x, me.y);

    // 记录本地权威位姿，供 onHostState 覆盖宿主回推值
    lastLocalPose = { x: me.x, y: me.y, facing: me.facing };

    // ★ 驾驶/乘坐态：车体贴身跟随玩家（2026-12-12 用户报「驾驶空气」——车留在原地不跟）。
    //   宿主 step() 本来就做 veh.x = player.x，但它依赖前端每 tick 上报位姿；上报滞后/
    //   断流（hidden 标签页、宿主 tick 队列丢弃）时车就留在原地。这里在前端本地也贴一次，
    //   口径与宿主完全一致（y+0.7），宿主那份仍会覆盖（幂等同值，不冲突）。
    if (rideState.vehicleId) {
      const veh = s.entities.find((e: any) => String(e.id) === `veh_${rideState.vehicleId}` && e.alive !== false);
      if (veh) { veh.x = me.x; veh.y = me.y + 0.7; veh.facing = me.facing; }
    }
  }

  // ★ 关卡切换：走到出口箭头（portal）2.5 米内 → 加载目标地图（Rotten-Soup changeLevels 等价）
  //   闸门 portalLatchPending：切图后必须先走出所有触发圈，才重新武装。
  //   否则若落点恰好≤2.5 米（净空约束无解的极小图 / 宿主强行摆位），会每 tick 切一次图。
  if (!levelSwitching.value) {
    const meNow = s.entities.find((e) => e.side === "player");
    // ★ 事件系统：区域进出检测（eventZones，走同一玩家坐标）
    if (meNow) void tickZones(meNow.x, meNow.y);
    // ★ v6 事件系统：interval 定时器触发器（地图集可自定义自己的定时器）
    //   顺序很重要：先同步战斗等级（when 条件的判据），再 tick interval，最后 tickAllAIs
    //   （interval 事件里的 ai_trigger 要在本拍的角色遍历之前入队）
    const pcLevel = (s as any).playerCombat?.level;
    setPlayerCombatLevel(pcLevel === "engaged" || pcLevel === "skirmish" ? pcLevel : "none");
    tickIntervalEvents();
    // ★ 2026-11-15 托管状态自愈（v2，修「刷新后勾选还在但 AI 没跑/面板显示未托管」）：
    //   卡片 aiManaged 现在读**角色级名单 s.aiManagedIds**（entry 权威、随 sys_state 持久化）——
    //   页面刷新后前端 aiStates.enabled 重置为 false，但名单还在 → 卡片显示勾选、
    //   前端却不驱动（重排按钮 disabled、行为链不动）。自愈补上反向：
    //   卡片说托管中而前端没开 → 自动 enableAI + 补发 _mark_managed（幂等）。
    try {
      const cards = ((s as any)?.npcCards || []) as any[];
      for (const c of cards) {
        if (!c?.id) continue;
        const id = String(c.id);
        const cardManaged = !!c.aiManaged;
        // ★ 2026-12-18：被邀请进空间副本的客人实体 id = spaceguest_<roleId>_<ts> ≠ 角色 id，
        //   AI 托管开在客人实体上 → 用角色 id 查 isAIEnabled 会误判「没开」→ 自愈又建一个
        //   假实体（id=角色 id）→ 两份 AI 状态互相打架，客人还是不动。
        const guestEnt = findGuestEntity(s, id);
        // ★ 2026-12-21 修「客人被托管却不动」第 2 根因：
        //   角色级 AI 状态（key = 角色 id npc_1）与**客人实体**（key = spaceguest_<roleId>_<ts>）
        //   是两份独立的 AI 状态。刷新后 loadBehaviorChains 恢复出 npc_1 的旧状态并被 enableAI
        //   → isAIEnabled(npc_1) 为真 → 旧逻辑认为「已经开着」→ **不再**给当前客人实体开 AI
        //   → 客人实体永远不是决策候选 → 站着不动。
        //   修法：客人实体在场时，**以客人实体自己的托管状态为准**（缺开就补开）。
        const roleOn = isAIEnabled(id);
        const guestOn = guestEnt ? isAIEnabled(String(guestEnt.id)) : false;
        const localOn = roleOn || guestOn;
        if (cardManaged && (!roleOn || (guestEnt && !guestOn))) {
          // ★ 2026-12-14：用户显式取消过的角色不参与反向自愈（否则「取消」永远失效）
          if (aiUserDisabledIds.has(id)) continue;
          // 反向自愈：entry 名单说托管中 → 前端补开（用卡片数据建临时实体）
          // ★ 2026-12-21：客人在场时**优先用客人实体**（角色 id ≠ 客人实体 id，
          //   对着角色 id 开托管等于托管了一份不在场的影子 → 客人还是不动）
          const ent = guestEnt || (s.entities || []).find((x: any) => String(x.id) === id) || {
            // ★ 2026-12-14：阵营取卡片真实值（硬编码 ally 会把敌对托管角色当友方）
            id: c.id, name: c.name, side: String(c.side || "ally"),
            x: c.x || 0, y: c.y || 0,
            hp: c.hp || 50, maxHp: c.maxHp || 50,
            mp: c.mp || 30, maxMp: c.maxMp || 30,
            level: c.level || 1, atk: 10, def: 5, alive: true,
            mapName: c.mapName || currentLevelName.value,
          };
          // ★ 2026-12-14：性格按阵营分流（敌对托管 = 敌方指挥官）
          enableAI(ent, String((ent as any).side) === "enemy" ? "凶悍指挥官型" : "勇敢冲锋型");
          runSysCmd("ai_command", { roleId: id, action: "_mark_managed" });
          console.info("[ai] 托管自愈：entry 名单有标记 → 前端补开", id);
        } else if (localOn) {
          // 正向自愈：前端开着 → 每 ~30 拍补发 _mark_managed（保证 entry 侧接管）
          const st = (window as any).__FS_AI_MARK__ = (window as any).__FS_AI_MARK__ || {};
          const last = st[id] || 0;
          if (s.tick - last > 30) {
            st[id] = s.tick;
            runSysCmd("ai_command", { roleId: id, action: "_mark_managed" });
          }
        }
      }
    } catch (e) {
      console.warn("[ai] 托管状态自愈异常:", e);
    }
    // ★ AI 托管系统：决策循环**不再**挂在 localTick（rAF 驱动）——页面进后台时 rAF
    //   被冻结、兜底定时器被浏览器强节流 → 托管角色几乎不动（用户实测「客人站着不动」）。
    //   改由 ai/aiClock.ts 的独立心跳（Worker 驱动，不受页面可见性节流）统一触发，
    //   避免双驱动导致行为链步骤被推进两次。
    const portals = (mapCfg.value?.decorations || []).filter((d: any) => (d as any).kind === "portal");
    const distTo = (p: any) => Math.hypot(p.x - (meNow?.x ?? 0), p.y - (meNow?.y ?? 0));
    if (isSegmentLevel(currentLevelName.value)) {
      // ★ 副本感应圈（2026-12-14 副本设计.详细.md §6.2）：走到副本门 → 走**副本进入流程**。
      //   副本门不能走普通岔路门的 switchLevel —— 必须先经宿主 sys_dungeon_enter
      //   记回程锚点（原路段 + 原坐标），否则退出副本回不到原位。
      if (meNow && !dungeonEnterPending) {
        const dPortal = portals.find((p: any) => {
          const pid = String((p as any).name || "");
          return pid.startsWith("dungeon:") && distTo(p) < PORTAL_TRIGGER_M;
        });
        if (dPortal) {
          const presetId = parseDungeonPortal(String((dPortal as any).name || ""));
          if (presetId) {
            dungeonEnterPending = true;
            void enterPresetDungeon(presetId).then((r) => {
              if (!r.ok) {
                dungeonEnterPending = false;
                showToast(`⚠ ${r.msg}`);
              }
            });
          }
        }
      }
      // ★ 路段横向卷轴：走到路段右端（x ≥ 地图半宽 - 2m）任意 z 都算到达出口。
      //   原 portal 圆形触发（半径 1.2m）在横版里太苛刻——玩家 z 不对齐就永远触发不了，
      //   又能一路走出地图（实测 X=258m 还在走，"没有尽头"）。
      //   latch 解除条件同步改为「回到路段中后段」，防落点仍在右端时反复切图。
      const segHalf = (mapCfg.value ? mapCfg.value.size[0] : 137) / 2;
      const segExitX = segHalf - 2;
      if (portalLatchPending) {
        if (!meNow || meNow.x < segHalf - 6) portalLatchPending = false;
      } else if (meNow && meNow.x >= segExitX) {
        // ★ 修正2 用户定稿：出口区取「最近的岔路传送门」——多条岔路并排在路面行（感应圈
        //   2.5m > 行距 2m 必有重叠），按最近判定玩家对准的那条，走过去即进入对应路段。
        const exit = portals.slice().sort((a: any, b: any) => distTo(a) - distTo(b))[0];
        const target = levelKeyOf(String(exit?.name || "")) || nextSegmentLevel(currentLevelName.value);
        portalLatchPending = true;
        // ★ 玩家走到门口=明确意图：背景图没生成完也放行（存档图/拼装图可玩，程序化天空兜底），
        //   否则快速折返时被图闸门卡死（实测 seg0 踩左门回 seg1 进不去）。
        void switchLevel(target, { skipImageGate: true }).then((ok) => { if (!ok) portalLatchPending = false; });
      } else if (meNow && meNow.x <= -(segExitX)) {
        // ★ 修正2（2026-12-06）：左端「← 返回上一段路」——掉头向后走。
        //   之前只有右端出口判定，左 portal 只有箭头文字、踩上去毫无反应（实测）。
        //   目标取 x 最小的 portal（decoration.name = portalID）；convoySeg0 没有左 portal
        //   （portals 全在右半）→ 不触发，段号下限自然封底。
        const back = portals.filter((p: any) => p.x < 0).sort((a: any, b: any) => a.x - b.x)[0];
        if (back) {
          const target = levelKeyOf(String(back?.name || "")) || String(back?.name || "");
          portalLatchPending = true;
          // ★ 玩家走到门口=明确意图：背景图没生成完也放行（存档图/拼装图可玩，程序化天空兜底），
        //   否则快速折返时被图闸门卡死（实测 seg0 踩左门回 seg1 进不去）。
        void switchLevel(target, { skipImageGate: true }).then((ok) => { if (!ok) portalLatchPending = false; });
        }
      }
    } else if (portalLatchPending) {
      // 重新武装条件：已离开所有触发圈
      if (!portals.some((p: any) => distTo(p) < PORTAL_TRIGGER_M)) portalLatchPending = false;
    } else {
      for (const p of portals) {
        if (distTo(p) < PORTAL_TRIGGER_M) {
          const pid = String((p as any).name || "");
          // ★ 离开副本的门（portalID = "exit:dungeon"）→ 走副本退出流程：
          //   回原路段的**原坐标**（宿主按回程锚点发 teleportTarget）。
          if (pid.startsWith("exit:dungeon")) {
            void exitDungeon({ state: s });
            break;
          }
          // ★ 副本入口（副本里若还有别的副本门）
          const presetId = parseDungeonPortal(pid);
          if (presetId) {
            if (!dungeonEnterPending) {
              dungeonEnterPending = true;
              void enterPresetDungeon(presetId).then((r) => {
                if (!r.ok) { dungeonEnterPending = false; showToast(`⚠ ${r.msg}`); }
              });
            }
            break;
          }
          void switchLevel(levelKeyOf(pid) || pid);
          break;
        }
      }
    }
  }

  // 区域刷新追踪（支持圆形和矩形区域）
  const meForZone = s.entities.find((e) => e.side === "player");
  const zones = resolvedZones();
  const zone = zones.find((z: any) => {
    if (!meForZone) return false;
    // 优先用矩形范围（rx/ry），否则用圆形（r）
    if (z.rx !== undefined && z.ry !== undefined) {
      return meForZone.x >= z.x - z.rx && meForZone.x <= z.x + z.rx &&
             meForZone.y >= z.y - z.ry && meForZone.y <= z.y + z.ry;
    }
    return Math.hypot(z.x - meForZone.x, z.y - meForZone.y) <= z.r;
  });
  const zoneName = zone?.name ?? null;
  if (zoneName !== currentZoneName) {
    if (currentZoneName !== null && zoneRespawnReady === false) {
      // 离开了区域，启动 45 秒计时器
      zoneLeftTick = s.tick;
      zoneRespawnReady = false;
    }
    currentZoneName = zoneName;
  }
  // 检查是否 45 秒已过（每 tick = 100ms）
  if (zoneLeftTick > 0 && !zoneRespawnReady) {
    const elapsedSec = ((s.tick - zoneLeftTick) * TICK_DT);
    if (elapsedSec >= ZONE_RESPAWN_SEC) {
      zoneRespawnReady = true;
      zoneLeftTick = 0;
    }
  }

  // ★ chunk 系统：每 tick 推进一次（玩家移动后更新 loaded_chunks）
  if (chunkSystem && lastLocalPose) {
    chunkSystem.updateAroundPlayer(lastLocalPose.x, lastLocalPose.y, performance.now());
    chunkSystem.tick();
  }
  // 2. 推进 tick 计数
  s.tick = (s.tick || 0) + 1;
  // 2.1 动作小跳衰减（ms 减 TICK_DT_MS；mockHost 模式下 100ms/tick，dev-host 走 vite.config.ts）
  for (const e of s.entities) {
    if ((e as any).actionBobMs && (e as any).actionBobMs > 0) {
      (e as any).actionBobMs = Math.max(0, (e as any).actionBobMs - 100);
    }
    // ★ 打击感：死亡淡出衰减（每 tick -100ms，归零后移除实体）
    if ((e as any).deathMs !== undefined && (e as any).deathMs > 0) {
      (e as any).deathMs = Math.max(0, (e as any).deathMs - 100);
    }
  }
  // 3. 定期补 spawn 野兽（每 600 tick = 60 秒一波）— mockHost 跑的时候这步无效（会跳过已有 enemy）
  if (s.tick % 600 === 0) spawnLocalMobsIfNeeded();
  // 4. ★ 野怪效用打分（Step 1 只读：只算分不驱动，调试面板消费，见 ai/mobBrain.ts）
  tickMobBrains(s);
}

// 方向索引（pixi_game 约定）：0=下 1=左 2=右 3=上
// ★ facing 统一角度制：0=右 90=下 180=左 270=上（与 localTick / 渲染层一致，原映射左右互换）
function dirIndex(facing: number): number {
  const d = ((facing % 360) + 360) % 360;
  if (d >= 315 || d < 45)  return 2;  // 右
  if (d >= 45  && d < 135) return 0;  // 下
  if (d >= 135 && d < 225) return 1;  // 左
  return 3;                            // 上
}

// 动画帧索引（用时间戳循环）
let _animTick = 0;
function animFrame(phase: "walk" | "idle"): number {
  if (phase === "idle") return 0;
  // 4帧循环
  return Math.floor(_animTick / 8) % 4;
}

/* ---------------- 动画（与 Rotten-Soup 一致：永远 2 帧 walk 循环） ---------------- */
// 不需要 isMoving——所有 sprite 都用 walk 帧循环播放（约 16 FPS）。
// _animTick 在 loop() 里每帧 ++，每 8 tick 切换一次帧。

/* ---------------- 尺寸基准（★ v4：以「地格」为唯一尺度基准，对齐 Rotten-Soup） ----------------
 * Rotten-Soup 的 sprite 与地面图块同为 32×32：角色、树、灌木在画面里都占「1 格」，
 * 所以人与树差不多高、剪影都清晰可辨 —— 比例天然协调。
 * toonflow v1~v3 曾用"米 × ppm"给角色定 1.6~1.8 米、树定 2.6×3.0 米，
 * 两者都远离"1 格"这一基准，于是"比例完全失衡、各种东西都很诡异"。
 * v4 起一律用格数描述尺寸：屏幕像素 = 格数 × sx（每格像素），随 zoom 等比缩放。
 * ----------------------------------------------------------------------------------- */
/**
 * 角色显示尺寸（单位：地表格，1 格 = 1 米）
 *
 * 对照 Rotten-Soup（32×32 图块）：角色、树、灌木在画面里都占「1 格」——
 * 所以人与树差不多高、各自剪影清晰可辨。toonflow 旧实现把角色放大到 1.6~1.8 格、
 * 树放大到 2.6×3.0 格，两者都远离 1 格基准，于是"比例完全失衡、各种东西都很诡异"。
 * v4 改为以「格」为唯一尺度基准：屏幕像素 = 格数 × sx（每格像素），随 zoom 等比缩放。
 */
const ENTITY_DIM_TILES: Record<string, number> = {
  player:      1.00,  // 金甲战士（与地格同尺寸，与树同级）
  ally:        1.00,  // 蓝袍法师
  enemy_char:  1.05,  // 持枪骑士
  // 野怪：族内保留体型差，但不偏离"1 格级"，避免大小怪一样大
  goblin:   0.95,
  orc:      1.15,
  rat:      0.70,
  goat:     1.00,
  snake:    0.85,
  bat:      0.75,
  skeleton: 1.05,
  minotaur: 1.45,     // boss
};

/**
 * 场景道具显示尺寸（单位：地表格）——树 / 灌木 / 水面都是 1 格级，与角色同一尺度基准。
 * 树略高（1.15 格）以保证剪影可读，但与角色同量级，不再出现"树比人高一倍"的失衡。
 */
const SCENE_PROP_DIM_TILES: Record<string, { w: number; h: number }> = {
  tree:  { w: 1.15, h: 1.15 },
  bush:  { w: 1.00, h: 1.00 },
  water: { w: 1.00, h: 1.00 },
};

/** 实体显示尺寸（格 → 屏幕像素，1:1 宽高；取整保证"每格整数像素"，避免非整数缩放接缝） */
function fitDim(key: string, sx: number): { w: number; h: number } {
  const t = ENTITY_DIM_TILES[key] ?? 1.0;
  const px = Math.max(4, Math.round(t * sx));
  return { w: px, h: px };
}

/** 道具尺寸（格 → 屏幕像素；minPx 仅防极端情况归零） */
function propDimPx(kind: "tree" | "bush" | "water", sx: number, minPx = 8): { w: number; h: number } {
  const t = SCENE_PROP_DIM_TILES[kind] || { w: 1.0, h: 1.0 };
  return { w: Math.max(minPx, Math.round(t.w * sx)), h: Math.max(minPx, Math.round(t.h * sx)) };
}

/**
 * ★ fix③：实体"显示位置"插值
 *
 * 宿主推送（postMessage / HTTP 桥）的到达节奏与渲染帧率（60fps）不一致，且可能成批补发；
 * 直接把推送坐标画出来，就是"长时间不动 → 一帧跳一段"的瞬移观感（用户反馈的
 * "松手后野怪瞬间跳到旁边"正是这种阶跃）。
 * 这里给每个实体维护一个显示位置，按帧向权威位置收敛：
 *   - 常规移动：指数收敛（时间常数 DISPLAY_TAU_S），把阶跃磨成平滑滑动；
 *   - 位移较大（推送成批补发）：按 DISPLAY_MAX_STEP_MPS 限速滑动，绝不出现"一帧跳一段"；
 *   - 位移超过 DISPLAY_SNAP_M（真传送 / 新实体）：直接吸附，避免长距离拖尾。
 *   - 玩家本身不插值（相机用的就是它的权威坐标，插值会导致画面与相机错位）。
 */
/**
 * ★ fix①：移动端性能档位
 *  判定：UA 含 Android/iPhone/iPad/… 或「触摸设备 + 短边 ≤ 820px」（手机/平板 WebView）。
 *  该档位下：渲染帧率封顶 30fps、tick 上报降到 5Hz、插值时间常数放宽。
 */
const IS_MOBILE = (() => {
  try {
    const ua = navigator.userAgent || "";
    const mobileUA = /Android|iPhone|iPad|iPod|HarmonyOS|Windows Phone|Mobile/i.test(ua);
    const touch = (navigator.maxTouchPoints || 0) > 0;
    const sw = (window.screen && window.screen.width) || 9999;
    const sh = (window.screen && window.screen.height) || 9999;
    return mobileUA || (touch && Math.min(sw, sh) <= 820);
  } catch { return false; }
})();

/** ★ fix①：移动端渲染帧间隔（约 30fps）；桌面端 0 = 不限制（跟随 rAF） */
const MIN_FRAME_MS = IS_MOBILE ? 33 : 0;
/** ★ fix①：移动端向宿主上报 tick 的间隔（宿主只镜像位姿，5Hz 足够；本地 tick 仍 10Hz） */
const SEND_MS = IS_MOBILE ? 200 : 100;

const DISPLAY_TAU_S = IS_MOBILE ? 0.16 : 0.08;  // 收敛时间常数（秒）：移动端上报更稀，放宽以免一顿一顿
const DISPLAY_MAX_STEP_MPS = 15;    // 显示位置追赶速度上限（米/秒）：位移大时限速，磨掉阶跃
const DISPLAY_SNAP_M = 25;          // 单帧位移阈值（米）：超过视为真传送，直接吸附
const displayPos = new Map<string, { x: number; y: number }>();
let lastRenderAt = 0;
const avatarScaleFactor = 2.5; // 头像相对角色格子尺寸系数

function entityDisplayPos(e: Entity, dtSec: number): { x: number; y: number } {
  let cur = displayPos.get(e.id);
  if (!cur) {
    // 新出现的实体：首次直接落在权威位置（不做从原点滑入）
    cur = { x: e.x, y: e.y };
    displayPos.set(e.id, cur);
    return cur;
  }
  const dx = e.x - cur.x;
  const dy = e.y - cur.y;
  const d = Math.hypot(dx, dy);
  if (d < 0.0001) return cur;
  if (d > DISPLAY_SNAP_M) {
    // 真传送：一步到位
    cur.x = e.x;
    cur.y = e.y;
    return cur;
  }
  const dt = Math.max(dtSec, 0.001);
  let k = 1 - Math.exp(-dt / DISPLAY_TAU_S);
  const maxK = (DISPLAY_MAX_STEP_MPS * dt) / d;   // 单帧追赶上限
  if (k > maxK) k = maxK;
  cur.x += dx * k;
  cur.y += dy * k;
  return cur;
}

/** 圆角矩形路径（兼容旧浏览器，不用 ctx.roundRect） */
function rrPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * ★ 任务板专用绘制：明显的「公告板」图标 + 始终显示的「📜 任务板」文字标签 + 脉动光环。
 *   取代原来 gid=58（箱子）贴图，解决「任务板长得像宝箱、不明显」的问题。
 */
function drawQuestBoard(ctx: CanvasRenderingContext2D, px: number, py: number, ppm: number): void {
  const k = Math.max(0.6, Math.min(2.4, ppm / 20));   // 随 zoom 缩放
  const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
  const pulse = (now % 1400) / 1400;                  // 0→1 循环

  // 脚底阴影
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.ellipse(px, py + 4 * k, 15 * k, 5 * k, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 脉动光环（吸引注意）
  const ringR = (20 + Math.sin(pulse * Math.PI * 2) * 4) * k;
  ctx.save();
  ctx.globalAlpha = 0.25 + 0.35 * (1 - Math.abs(pulse - 0.5) * 2);
  ctx.strokeStyle = "#ffd54a";
  ctx.lineWidth = 3 * k;
  ctx.beginPath();
  ctx.ellipse(px, py - 20 * k, ringR, ringR * 0.5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 木柱
  const postW = 6 * k, postH = 24 * k;
  ctx.save();
  ctx.fillStyle = "#6b4a2b";
  ctx.fillRect(px - postW / 2, py - postH, postW, postH);

  // 公告板面板
  const bw = 30 * k, bh = 23 * k;
  const bx = px - bw / 2, by = py - postH - bh + 4 * k;
  ctx.fillStyle = "#caa472";
  ctx.strokeStyle = "#5a3b1e";
  ctx.lineWidth = 2 * k;
  ctx.fillRect(bx, by, bw, bh);
  ctx.strokeRect(bx, by, bw, bh);
  // 内纸
  ctx.fillStyle = "#f3e2bd";
  ctx.fillRect(bx + 3 * k, by + 3 * k, bw - 6 * k, bh - 6 * k);
  // 拟公告横线
  ctx.fillStyle = "#7a5a32";
  ctx.fillRect(bx + 6 * k, by + 6 * k, bw - 12 * k, 2 * k);
  ctx.fillRect(bx + 6 * k, by + 11 * k, bw - 14 * k, 2 * k);
  ctx.fillRect(bx + 6 * k, by + 16 * k, bw - 10 * k, 2 * k);
  // 顶部红旗
  ctx.fillStyle = "#d64545";
  ctx.beginPath();
  ctx.moveTo(px, by - 9 * k);
  ctx.lineTo(px + 11 * k, by - 2 * k);
  ctx.lineTo(px, by + 2 * k);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 文字标签（始终显示，带黄边底框）
  const label = "📜 任务板";
  ctx.save();
  ctx.textAlign = "center";
  ctx.font = `bold ${Math.round(13 * k)}px 'Microsoft YaHei', sans-serif`;
  const tw = ctx.measureText(label).width;
  const lx = px, ly = by - 16 * k;
  const padX = 6 * k, padY = 3 * k;
  ctx.fillStyle = "rgba(20,16,8,.85)";
  rrPath(ctx, lx - tw / 2 - padX, ly - 13 * k - padY, tw + padX * 2, 16 * k + padY * 2, 6 * k);
  ctx.fill();
  ctx.strokeStyle = "#ffd54a";
  ctx.lineWidth = 1.5 * k;
  ctx.stroke();
  ctx.fillStyle = "var(--cd-gold-hi)";
  ctx.fillText(label, lx, ly);
  ctx.restore();
}

/** ★ 可拾取物绘制（带 gid 的图集贴图版）：地面贴图 + 脉动光环 + 「🪓 名称」标签。
 *  与 drawPickupAxe 同源风格（后者是没 gid 时的纯手绘兜底）。
 *  贴图按 1 格大小放在脚底，光环让玩家一眼看出"这是可拾取的东西"。 */
function drawPickupSprite(ctx: CanvasRenderingContext2D, px: number, py: number, ppm: number, tileId: number, itemName: string): void {
  const k = Math.max(0.6, Math.min(2.4, ppm / 20));
  const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
  const pulse = (now % 1200) / 1200;
  const size = Math.max(16, Math.round(ppm * 0.9));

  // 脚底阴影
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.ellipse(px, py + 4 * k, size * 0.45, size * 0.16, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 脉动光环（吸引注意）
  const ringR = (16 + Math.sin(pulse * Math.PI * 2) * 3) * k;
  ctx.save();
  ctx.globalAlpha = 0.2 + 0.35 * (1 - Math.abs(pulse - 0.5) * 2);
  ctx.strokeStyle = "#9fe6ff";
  ctx.lineWidth = 3 * k;
  ctx.beginPath();
  ctx.ellipse(px, py - 16 * k, ringR, ringR * 0.5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 图集贴图（放大到 size，插值关闭保持像素风）
  applyPixelPerfect(ctx);
  drawTile(ctx, tileId, px - size / 2, py - size + 4, size, size, false);

  // 文字标签（始终显示，带蓝边底框）
  const label = `🪓 ${itemName || "物品"}`;
  ctx.save();
  ctx.textAlign = "center";
  ctx.font = `bold ${Math.round(13 * k)}px 'Microsoft YaHei', sans-serif`;
  const tw = ctx.measureText(label).width;
  const lx = px, ly = py - 34 * k;
  const padX = 6 * k, padY = 3 * k;
  ctx.fillStyle = "rgba(10,20,30,.85)";
  rrPath(ctx, lx - tw / 2 - padX, ly - 13 * k - padY, tw + padX * 2, 16 * k + padY * 2, 6 * k);
  ctx.fill();
  ctx.strokeStyle = "#9fe6ff";
  ctx.lineWidth = 1.5 * k;
  ctx.stroke();
  ctx.fillStyle = "#d6f3ff";
  ctx.fillText(label, lx, ly);
  ctx.restore();
}

/** ★ 可拾取物绘制：地面发光的斧头图标 + 脉动光环 + 始终显示的「🪓 斧头」文字标签。
 *  与 drawQuestBoard 同源风格，让玩家一眼看出"这是可拾取的东西"。 */
function drawPickupAxe(ctx: CanvasRenderingContext2D, px: number, py: number, ppm: number, itemName: string): void {
  const k = Math.max(0.6, Math.min(2.4, ppm / 20));
  const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
  const pulse = (now % 1200) / 1200;

  // 脚底阴影
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.ellipse(px, py + 4 * k, 14 * k, 5 * k, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 脉动光环（吸引注意）
  const ringR = (16 + Math.sin(pulse * Math.PI * 2) * 3) * k;
  ctx.save();
  ctx.globalAlpha = 0.2 + 0.35 * (1 - Math.abs(pulse - 0.5) * 2);
  ctx.strokeStyle = "#9fe6ff";
  ctx.lineWidth = 3 * k;
  ctx.beginPath();
  ctx.ellipse(px, py - 16 * k, ringR, ringR * 0.5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 斧头：木柄 + 斧头（斜放，像插在地上的战利品）
  ctx.save();
  ctx.translate(px, py - 14 * k);
  ctx.rotate(-0.5);
  // 木柄
  ctx.fillStyle = "#8a5a2b";
  ctx.fillRect(-2 * k, -2 * k, 4 * k, 26 * k);
  // 斧头金属头
  ctx.fillStyle = "#c9d2da";
  ctx.strokeStyle = "#5a6470";
  ctx.lineWidth = 1.5 * k;
  ctx.beginPath();
  ctx.moveTo(0, -2 * k);
  ctx.lineTo(14 * k, -8 * k);
  ctx.lineTo(16 * k, 2 * k);
  ctx.lineTo(2 * k, 6 * k);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // 斧刃高光
  ctx.strokeStyle = "#eef3f7";
  ctx.lineWidth = 1.5 * k;
  ctx.beginPath();
  ctx.moveTo(14 * k, -8 * k);
  ctx.lineTo(16 * k, 2 * k);
  ctx.stroke();
  ctx.restore();

  // 文字标签（始终显示，带蓝边底框）
  const label = `🪓 ${itemName || "斧头"}`;
  ctx.save();
  ctx.textAlign = "center";
  ctx.font = `bold ${Math.round(13 * k)}px 'Microsoft YaHei', sans-serif`;
  const tw = ctx.measureText(label).width;
  const lx = px, ly = py - 34 * k;
  const padX = 6 * k, padY = 3 * k;
  ctx.fillStyle = "rgba(10,20,30,.85)";
  rrPath(ctx, lx - tw / 2 - padX, ly - 13 * k - padY, tw + padX * 2, 16 * k + padY * 2, 6 * k);
  ctx.fill();
  ctx.strokeStyle = "#9fe6ff";
  ctx.lineWidth = 1.5 * k;
  ctx.stroke();
  ctx.fillStyle = "#d6f3ff";
  ctx.fillText(label, lx, ly);
  ctx.restore();
}

/**
 * ★ 近身敌人显形阈值（米）——2026-12-12 用户报「路上有隐形怪，没有血条却在打人」。
 *   机制：渲染前有一层迷雾/FOV 过滤，视野外的敌人**整个实体被跳过**（没形象、没血条），
 *   但宿主 AI 不看视线，照样近身攻击 → 玩家只看到「伤」飘字，不知道是谁在打。
 *   这里把「攻击距离内的敌人」一律显形（半透明），保留迷雾大设计但不让近身威胁隐身。
 */
const NEAR_ENEMY_REVEAL_M = 6;
/** 是否是「够得着玩家」的敌人（用于显形判定） */
function isNearPlayerEnemy(e: any, ents: any[]): boolean {
  if (!e || e.side !== "enemy" || e.alive === false) return false;
  let me: any = null;
  for (const p of ents || []) {
    if (p && p.side === "player" && p.alive !== false) { me = p; break; }
  }
  if (!me) return false;
  return Math.hypot(Number(e.x || 0) - Number(me.x || 0), Number(e.y || 0) - Number(me.y || 0)) <= NEAR_ENEMY_REVEAL_M;
}

/**
 * ★ 入侵种形象生成状态符号（2026-12-12 用户要求）：? = 生成中、x = 生成失败、。 = 生成成功。
 *   状态字段 freshSpriteState 由 convoy/freshStore 维护：spawn 时 pending；宿主回包
 *   convoyFreshSprite.status=done 且贴图落地 → ok；failed 或 150s 超时 → fail。
 *   旧实体没有该字段时按「生成中」处理（形象还没到位）。
 */
function freshSpriteMarkOf(e: any): string {
  const st = String((e as any)?.freshSpriteState || "");
  if (st === "ok") return "。";
  if (st === "fail") return "x";
  return "?";
}

function drawEntity(ctx: CanvasRenderingContext2D, e: Entity, avatarImg?: HTMLImageElement, sx?: number, sy?: number, ppm?: number) {
  // ★ v3：sx/sy 是外部算好的屏幕像素位置（不参与 ctx.scale）
  // 缺省时回退到 e.x / e.y（米），保证非世界变换下的旧调用仍能工作
  const px = (sx ?? (e.x + W_DEFAULT / 2));
  const py = (sy ?? (e.y * DEPTH + H_DEFAULT / 2));
  // ★ v3：sprite 尺寸 = 米数 × ppm（与 zoom 关联，随 zoom 缩放）
  const pixelsPerMeter = (ppm ?? 20);
  // ★ 任务板：专用公告板绘制（图标 + 文字 + 脉动光环），直接接管，不走通用 sprite
  if ((e as any).board === true || (e as any).dialog === "BOARD") {
    drawQuestBoard(ctx, px, py, pixelsPerMeter);
    return;
  }
  // ★ 可拾取物（地图斧头等）：专用绘制（地面发光图标 + 脉动光环），直接接管
  //   带 gid 的按图集贴图出图（编辑器「形象」里选的斧头/武器/道具），
  //   没带 gid 的沿用旧手绘斧头图标（老地图对象没有 gid，保持兼容）。
  if ((e as any).pickupItem) {
    const pkGid = Number((e as any).gid) || 0;
    if (pkGid > 0 && SHEET_TILESET.ready) {
      drawPickupSprite(ctx, px, py, pixelsPerMeter, walkTileId(pkGid - 1, _animTick), String((e as any).pickupItem));
    } else {
      drawPickupAxe(ctx, px, py, pixelsPerMeter, String((e as any).pickupItem));
    }
    return;
  }
  // ★ 根据 side 选择 sprite key（角色从 tileset 切片，支持 2 帧 walk 动画）
  //   ★ game.md：外观由 object.gid 指向图集，entity_type/side 只决定行为类——
  //     实体带 gid 时直接按 gid 出图（城镇 NPC 不再一律画成蓝袍法师、牛显示成牛），
  //     无 gid 的实体（宿主下发的玩家/队友/敌人）回退按 side 选角色表。
  const key = e.side === "player" ? "player"
            : e.side === "ally"   ? "ally"
            : e.side === "neutral" ? "ally"     // ★ v4：城镇中立角色用友方 sprite，避免显示成敌人
            : "enemy_char";
  const hasGid = Number.isFinite((e as any).gid) && (e as any).gid > 0;
  const tileId = hasGid
    ? walkTileId((e as any).gid - 1, _animTick)
    : spriteTileId(key, _animTick);
  // ★ v5 修正：fitDim 返回的已是「屏幕像素」（格数 × sx），此处严禁再乘一次
  //   pixelsPerMeter（历史 bug：tile 数 × sx² 会把角色放大到 400~1024px）。
  //   与 drawMonster 的 dw = 格数 × ppm 保持完全一致的口径。
  const dim = fitDim(key, pixelsPerMeter);
  const dw = dim.w;
  const dh = dim.h;
  // ★ VFX：动作小跳（释放技能/攻击/物品时，sprite y 偏移 0 → -4 → 0 弧线）
  let bobOffset = 0;
  if (e.actionBobMs && e.actionBobMs > 0) {
    const t = e.actionBobMs / 300;          // 1 → 0（剩余时间比例）
    bobOffset = -Math.sin(t * Math.PI) * 4; // 0 → -4 → 0
  }
  const hs = hitShakeOffset(e);            // ★ 被打实体震动（替代全屏震动）
  // ★ 跳跃抬升（2026-12-12，仅玩家）：render() 每帧挂的抛物线像素高度
  const jumpLiftPx = Number((e as any)._jumpLiftPx) || 0;
  const dx = px - dw / 2 + hs.ox;
  const dy = py - dh + 4 + bobOffset + hs.oy - jumpLiftPx;

  // ★ 朝向：facing 在 135-315（朝左）时水平翻转 sprite
  const facingLeft = (e.facing >= 135 && e.facing < 315);

  applyPixelPerfect(ctx);

  // 阴影（脚底）—— ★ 跳跃中影子留地面且随高度缩小变淡（起跳观感）
  {
    const _shScale = jumpLiftPx > 0 ? Math.max(0.5, 1 - jumpLiftPx / 60) : 1;
    ctx.save();
    ctx.globalAlpha = 0.35 * (jumpLiftPx > 0 ? Math.max(0.35, _shScale) : 1);
    ctx.fillStyle = "#000";
    ctx.beginPath();
    ctx.ellipse(px, py + 4, dw * 0.55 * _shScale, dw * 0.2 * _shScale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ★ 自定义立绘：data:URL（用户 AI 生成/上传/预选内置）→ 优先于 tileset，整张图覆盖 sprite
  //   内置预选走 assetUrl（http/./ 都会被 drawAvatarCustomSprite 解析成 loadAvatar 缓存）
  const customSprite = (e as any).customSprite;
  // ★ 受击闪烁：hitFlash 期间透明度高频闪（1↔0.45），与下方红闪叠加强化「被打中」反馈
  const flashA = hitFlashAlpha(e);
  if (flashA < 1) { ctx.save(); ctx.globalAlpha *= flashA; }
  if ((e.side as string) === "vehicle") {
    // ★ 载具实体（2026-12-10 用户两次反馈「车的实体形象是个人」）：载具图是横版卡车 png，
    //   不能走 1 格竖版角色框（压扁变形），也不能退化成图集小人。
    //   ★ 形象来源三级兜底：实体 customSprite → **车库卡 image（按 veh_<cardId> 反查，
    //     永远存在）** → 图集 tile。customSprite 在多层合并/回推链中可能被剥
    //     （实测：场上 veh_fleet_pickup 16 字段无 customSprite），但 id 永远携带卡片
    //     信息——从车库卡反查 image 是最终兜底，保证车永远画成车。
    const cardId = String(e.id || "").replace(/^veh_/, "");
    const vCard = getVehicle(cardId);
    const vImg = (customSprite && customSprite.image) || vCard?.image || "";
    if (vImg) {
      // ★ 2026-12-10 修「载具反向是反的」：与角色同约定——原图朝左，朝右走才镜像（!facingLeft）
      drawVehicleSprite(ctx, vImg, px, py, pixelsPerMeter, !facingLeft, flashA);
    } else if (SHEET_TILESET.ready) {
      drawTile(ctx, tileId, dx, dy, dw, dh, !facingLeft);
    }
  } else if (customSprite && customSprite.image) {
    // ★ 诡异副本立绘（竖版 AI 生图）：按原图比例画，不压扁成正方形
    if (customSprite.source === "dungeon_weird") {
      drawDungeonWeirdSprite(ctx, customSprite.image, px, py, dw, !facingLeft, _animTick);
    } else {
      drawAvatarCustomSprite(ctx, customSprite.image, dx, dy, dw, dh, !facingLeft, _animTick);
    }
  } else if (dungeonWeirdSpriteOf(e)) {
    // ★ 兜底：宿主往返洗掉 customSprite 时，从 state.dungeonWeird 现算立绘
    const fb = dungeonWeirdSpriteOf(e)!;
    drawDungeonWeirdSprite(ctx, fb.image, px, py, dw, !facingLeft, _animTick);
  } else if (dungeonPropSpriteOf(e)) {
    // ★ 兜底：宿主往返洗掉 customSprite 时，从 dungeonContext.spec.interact 现算物件形象
    drawAvatarCustomSprite(ctx, dungeonPropSpriteOf(e)!.image, dx, dy, dw, dh, !facingLeft, _animTick);
  } else if (SHEET_TILESET.ready) {
    drawTile(ctx, tileId, dx, dy, dw, dh, !facingLeft);
  } else {
    // 兜底彩色胶囊
    const color = e.side === "player" ? "#4ea1ff"
      : e.side === "ally" ? "#5fd28a"
      : e.side === "enemy" ? "#ff6b6b"
      : e.side === "neutral" ? "#e0c86a"
      : "#9aa4b2";
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    // ★ 半径必须非负（负数会抛 IndexSizeError）；朝向用中心偏移表达
    const r = 16;
    const cx = facingLeft ? px - 6 : px + 6;
    ctx.ellipse(cx, py - 24, r, 24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  if (flashA < 1) ctx.restore();   // 收回受击闪烁的透明度

  // ★ 朝向光锥 + 箭头（在 sprite 之后、头像/受击之前画，避免挡头顶名字）
  drawFacingCone(ctx, e, px, py, dw, dh);

  // ★ 受击红闪：sprite 区域用半透明红覆盖（source-atop：只覆盖已有像素）
  if (e.hitFlashMs && e.hitFlashMs > 0) {
    const alpha = Math.min(0.85, (e.hitFlashMs / 250) * 0.85);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = "#ff3a3a";
    ctx.fillRect(dx, dy, dw, dh);
    ctx.restore();
  }

  // ★ 打击感：死亡淡出（deathMs > 0 时透明度渐变至消失）
  if ((e as any).deathMs && (e as any).deathMs > 0) {
    const alpha = Math.min(1, (e as any).deathMs / 400);
    ctx.save();
    ctx.globalAlpha = alpha;
  }

  // ★ 角色头像（req.md：2.5D 小人模型上方显示头像 + 角色名）
  // 布局自上而下：头像(30) → 名字 → sprite
  const avatarSize = Math.max(14, Math.min(100, Math.round(dw * avatarScaleFactor)));  // ★ v4：随角色尺寸（≈0.8 格）
  const avatarX = px - avatarSize / 2;
  const avatarY = dy - avatarSize - 16;
  // ★ fix⑥：动图头像优先取「当前动画帧」，静态图仍走 HTMLImageElement
  const avatarPath = entityAvatarPath(e);
  const animFrame = avatarAnimFrame(avatarPath);
  const hasAvatar = !!animFrame || (avatarImg && avatarImg.complete && avatarImg.naturalWidth > 0);
  if (hasAvatar) {
    applyPixelPerfect(ctx);
    ctx.save();
    // 头像底色（★ 2026-12-29 用户要求：黑底改半透明——背后内容隐约可见，不再是一块实心黑）
    ctx.fillStyle = "rgba(30, 31, 31, 0.5)";
    ctx.beginPath();
    ctx.arc(px, avatarY + avatarSize / 2, avatarSize / 2 + 1, 0, Math.PI * 2);
    ctx.fill();
    // 圆形裁剪绘制头像
    ctx.beginPath();
    ctx.arc(px, avatarY + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(animFrame ?? avatarImg!, avatarX, avatarY, avatarSize, avatarSize);
    ctx.restore();
    // 头像边框（不同阵营不同颜色）
    ctx.save();
    ctx.strokeStyle = e.side === "player" ? "#4ea1ff" : e.side === "ally" ? "#5fd28a" : "#ff4c4c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px, avatarY + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 头顶名字 + 等级（敌人额外显示 Lv.X；头像上方居中）
  // ★ game.md：带姓名的野怪显示「哥布林(低阶湮物)」全称（放宽截断），其余维持 4 字短标签
  // ★ NPC（mapnpc_* / entity_type=NPC）全名显示（如 "Mayor Leonard" / "Bar"），不截到 4 字
  const isMapNpc = typeof e.id === "string" && e.id.startsWith("mapnpc_");
  const headLabel = e.full_name
    ? e.name.slice(0, 14)
    : isMapNpc
      ? e.name.slice(0, 10)   // NPC：保留 10 字
      : e.name.slice(0, 4);
  // ★ 未具名 NPC（unnamed）：可对话但头顶不画名字、不画血条（避免整屏刷名），
  //   走近依然会出「💬 聊天」（updateNearChat 不看 unnamed）
  if ((e as any).unnamed === true) return;
  const headY = hasAvatar ? avatarY - 4 : dy - 18;
  ctx.save();
  ctx.textAlign = "center";
  // 名字
  ctx.font = "bold 11px 'Microsoft YaHei', sans-serif";
  ctx.fillStyle = "rgba(0,0,0,.85)";
  ctx.fillText(headLabel, px + 1, headY + 1);
  ctx.fillStyle = e.side === "enemy" ? "#ffd4d4" : "#fff";
  ctx.fillText(headLabel, px, headY);
  // ★ 等级（仅敌人显示，红色字体放在名字右侧）
  if (e.side === "enemy" && e.level) {
    const lvlText = "Lv" + e.level;
    ctx.font = "bold 10px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "rgba(0,0,0,.85)";
    ctx.fillText(lvlText, px + 1, headY + 13);
    ctx.fillStyle = "#ff5252";
    ctx.fillText(lvlText, px, headY + 12);
  }
  ctx.restore();

  // 血条 - 紧贴 sprite 下边缘（屏幕像素）
  //   ★ 血条实际绘制被挪到 drawHpBarsOverlay()（VFX 层之后），
  //     这里只记录位置，由 render() 在特效画完后统一补画 → 特效不再遮住血条。
  recordHpBar(e, px, py + 8, Math.max(24, Math.round(dw) + 2), e.side === "enemy" ? "#d63b3b" : "#4ec74e");

  // ★ V2（2026-11-13）：头顶状态徽章锚点（只记位置，真正绘制在徽章层）
  //   ★ 语义：**锚点 = 名字文字的上沿**（徽章圆的下缘紧贴其上 2px）→ 视觉上「刚好在头上」。
  //   之前这里算的是「头像顶再往上」/「sprite 顶再往上」，叠加徽章自身的行高后
  //   实际比名字高 30px 以上（用户反馈：位置太高，不在头上）。
  //   名字字号固定 11px → 文字上沿 ≈ 基线 - 19（font ascent）。
  const _badgeAnchorY = headY - 19;
  recordHeadBadge(e, px, _badgeAnchorY, Number((state.value as any)?.tick) || 0, pixelsPerMeter);

  // ★ 入侵种形象生成状态符号（2026-12-12 用户要求浮标显示）：? = 生成中、x = 生成失败、。 = 生成成功。
  //   实体上的 freshSpriteState 由 freshStore 维护（spawn=pending / 回包 done=ok / failed 或 150s 超时=fail）。
  const freshMark = freshSpriteMarkOf(e);
  // ★ 头顶浮标（2026-12-10 设计原文《新鲜npc,野怪与boss.md》）：fresh npc「入侵种」/
  //   扩充 npc「扩充」——锚在名字上沿（badge 锚点）再上 15px，与野怪浮标同款描边浮动样式。
  const npcFresh = (e as any).fresh === true;
  const npcExPack = (e as any).ex_pack === true;
  if (npcFresh || npcExPack) {
    // ★ 入侵种追加生成状态符号（?/x/。）；扩充实体不涉及生图，不加符号
    const npcBadge = npcFresh ? "入侵种" + freshMark : "扩充";
    const nbColor = npcFresh ? "#c9f24d" : "#ffd24d";
    const nbBob = Math.sin(performance.now() / 280) * 2.2;
    const nbY = _badgeAnchorY - 15 + nbBob;
    ctx.save();
    ctx.textAlign = "center";
    ctx.font = "bold 13px 'Microsoft YaHei', sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(30,10,0,.95)";
    ctx.strokeText(npcBadge, px, nbY);
    ctx.fillStyle = nbColor;
    ctx.fillText(npcBadge, px, nbY);
    ctx.restore();
  }

  // ★ 关闭死亡淡出的 ctx.save()（if 块内打开的）
  if ((e as any).deathMs && (e as any).deathMs > 0) ctx.restore();
}

// ----------------------------------------------------------
// 绘制野怪（Rotten-Soup 32×32 像素艺术）
// ★ 严格保持原图比例（不变形）：
//   bear content 24×30 → 0.8 → dh=40 → dw=32
//   beast content 32×30 → 1.067 → dh=40 → dw=42
// ----------------------------------------------------------
// ★ npc_ex（2026-12-07）：故事专属实体 png 形象缓存（resolveAssetPath 按环境解析；
//   加载完成前返回未就绪 Image，绘制侧跳过走原图集链路，下一帧自动换上）
const exSpriteCache = new Map<string, HTMLImageElement>();
function exSpriteOf(path: string): HTMLImageElement | null {
  const key = String(path || "");
  if (!key) return null;
  let im = exSpriteCache.get(key);
  if (!im) {
    im = new Image();
    // ★ 新鲜实体（2026-12-10）：抠好品红的 data:URL 直接可用（不走 resolveAssetPath）
    im.src = key.startsWith("data:") ? key : resolveAssetPath(key.startsWith("./") ? key : `./${key}`);
    exSpriteCache.set(key, im);
  }
  return im;
}

function drawMonster(ctx: CanvasRenderingContext2D, e: Entity, sx?: number, sy?: number, ppm?: number) {
  // ★ v3：sx/sy 是屏幕像素位置
  const px = (sx ?? (e.x + W_DEFAULT / 2));
  const py = (sy ?? (e.y * DEPTH + H_DEFAULT / 2));
  // ★ v3：sprite 尺寸 = 米数 × pixelsPerMeter（随 zoom 缩放）
  const pixelsPerMeter = (ppm ?? 20);
  // ★ 根据野怪名字映射到 tileset monster tile
  //   game.md：优先按 entity_type 精确映射（头顶已显示中文名+姓名，中文名不再承担 sprite 映射职责）
  // ★ 贴图：优先用地图集声明的图集 tile id（数据驱动），否则用通用猜帧
  const key = entitySpriteKey(e.entity_type || "", e.name);
  // ★ 永远 walk 帧循环（Rotten-Soup 风格）
  //   地图集若在 entity_types.json 里声明了图集 tile id → 直接用它（数据驱动，精确）；
  //   没声明 → 走通用 sprite key 的帧循环。
  const declaredTiles = entitySpriteTiles(e.entity_type || "");
  const tileId = declaredTiles.length
    ? declaredTiles[Math.floor(_animTick / 8) % declaredTiles.length]
    : spriteTileId(key, _animTick);
  // 等比缩放（米数 × pixelsPerMeter → 屏幕像素）
  // ★ 2026-12-12：spriteScale——入侵种（面板召唤/30% 新鲜实体）专属放大档，
  //   这些怪本体只有 1 tile（~26px）且 AI 形象偏暗色，夜里/迷雾边缘肉眼难辨
  //   （用户报「隐形怪打我」——本体其实画了但认不出）。放大到显眼尺寸。
  const entScale = Math.max(1, Number((e as any).bossScale || (e as any).spriteScale || 1));
  const targetTiles = (ENTITY_DIM_TILES[key] ?? 1.0) * entScale;   // ★ v4：格数基准（与角色/树同尺度）
  const dw = Math.max(4, Math.round(targetTiles * pixelsPerMeter));
  const dh = Math.max(4, Math.round(targetTiles * pixelsPerMeter));
  // ★ VFX：动作小跳（野怪发动攻击时也跳一下）
  let bobOffset = 0;
  if (e.actionBobMs && e.actionBobMs > 0) {
    const t = e.actionBobMs / 300;
    bobOffset = -Math.sin(t * Math.PI) * 4;
  }
  const hsM = hitShakeOffset(e);           // ★ 被打实体震动（替代全屏震动）
  const dx = px - dw / 2 + hsM.ox;
  const dy = py - dh + 4 + bobOffset + hsM.oy;

  applyPixelPerfect(ctx);

  // 阴影
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.ellipse(px, py + 4, dw * 0.55, dw * 0.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // ★ 2026-12-11 进段预备期提示（用户需求）：进路段后、怪能追击之前，
  //   玩家脚下**黄色透明脉动环**（纯视觉，不改游戏逻辑）——预备期结束即消失。
  if (e.side === "player" && segPrepUntil > 0 && Date.now() < segPrepUntil) {
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 220);
    const r = dw * 0.9 + 4 + pulse * 5;
    ctx.save();
    ctx.globalAlpha = 0.10 + 0.14 * pulse;          // 透明填充（「透明期」的体感）
    ctx.fillStyle = "#ffe36e";
    ctx.beginPath();
    ctx.ellipse(px, py + 4, r, r * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.18 + 0.30 * pulse;          // 闪烁描边
    ctx.strokeStyle = "#ffe36e";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(px, py + 4, r, r * 0.42, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ★ 2026-12-12 入侵种脚下金色脉动召唤环：面板召唤/新鲜实体在暗色路段上辨识度差
  //   （用户报「隐形怪」），脚下光环让位置随时可辨（任务板/拾取物脉动光环同款手法）。
  if ((e as any).fresh === true || String(e.id || "").startsWith("mapnpc_pfresh_")) {
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 300);
    ctx.save();
    ctx.globalAlpha = 0.35 + 0.4 * pulse;
    ctx.strokeStyle = "#ffd24d";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(px, py + 4, dw * 0.62 + 3 + pulse * 3, (dw * 0.62 + 3 + pulse * 3) * 0.42, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ★ 打击感：死亡淡出（deathMs > 0 时整个 sprite 透明渐变）
  if ((e as any).deathMs && (e as any).deathMs > 0) {
    const alpha = Math.min(1, (e as any).deathMs / 400);
    ctx.save();
    ctx.globalAlpha = alpha;
  }

  const flashAM = hitFlashAlpha(e);        // ★ 受击闪烁（透明度高频闪）
  // ★ npc_ex（2026-12-07）：故事专属 png 形象优先于图集 tile（boss 按 bossScale 放大）
  const exImg = (e as any).exSprite ? exSpriteOf(String((e as any).exSprite)) : null;
  const exScale = entScale;
  // ★ 诡异副本立绘（2026-12-15）：boss / 小怪的 AI 竖版立绘优先于图集小兵，
  //   按原图比例绘制（dw 已含 bossScale → boss 更大）。
  const dwSprite = (e as any).customSprite || dungeonWeirdSpriteOf(e);
  if (dwSprite && dwSprite.image) {
    if (flashAM < 1) { ctx.save(); ctx.globalAlpha *= flashAM; }
    const dLeft = e.facing >= 135 && e.facing < 315;
    drawDungeonWeirdSprite(ctx, dwSprite.image, px, py, dw, !dLeft, _animTick);
    if (flashAM < 1) ctx.restore();
  } else if (exImg && exImg.complete && exImg.naturalWidth > 0) {
    const ew = dw * exScale;
    const eh = dh * exScale;
    const exx = px - ew / 2 + hsM.ox;
    const exy = py - eh + 4 + bobOffset + hsM.oy;
    if (flashAM < 1) { ctx.save(); ctx.globalAlpha *= flashAM; }
    ctx.drawImage(exImg, exx, exy, ew, eh);
    if (flashAM < 1) ctx.restore();
  } else if (SHEET_TILESET.ready) {
    if (flashAM < 1) { ctx.save(); ctx.globalAlpha *= flashAM; }
    drawTile(ctx, tileId, dx, dy, dw, dh);
    if (flashAM < 1) ctx.restore();
  } else {
    // 兜底：棕色圆
    ctx.save();
    ctx.fillStyle = "#8b5a2b";
    ctx.beginPath();
    ctx.ellipse(px, py - 16, 14, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ★ 朝向光锥 + 箭头（NPC 也画，统一观感）
  drawFacingCone(ctx, e, px, py, dw, dh);

  // ★ 受击红闪（与角色一致）
  if (e.hitFlashMs && e.hitFlashMs > 0) {
    const alpha = Math.min(0.85, (e.hitFlashMs / 250) * 0.85);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = "#ff3a3a";
    ctx.fillRect(dx, dy, dw, dh);
    ctx.restore();
  }

  // ★ 头顶名字 + 等级（game.md：「哥布林(低阶湮物)」+ Lv.X，画在血条上方）
  //   带姓名的野怪放宽截断（14 字），其余维持 6 字短标签
  const mobLabel = e.name.slice(0, e.full_name ? 14 : 6);
  // ★ boss 判定（2026-12-10 用户需求「头上标识 boss，不然不知道谁是 boss」）：
  //   口径与 trySpawnSegmentBoss 判重一致——is_boss 显式标记或 **bossScale>1**。
  //   ★ 2026-12-12 修「NPC 面板生成的野怪全部显示 BOSS」：不能用 exScale/ spriteScale
  //     当 boss 判据——面板实体统一带 spriteScale 1.4/1.6 放大档（入侵种辨识度），
  //     旧写法 `exScale > 1` 会把所有面板野怪误标成 BOSS。
  const isBossEnt = (e as any).is_boss === true || Number((e as any).bossScale || 0) > 1;
  ctx.save();
  ctx.textAlign = "center";
  // 名字（血条上方；boss 用金色更醒目）
  ctx.font = "bold 11px 'Microsoft YaHei', sans-serif";
  ctx.fillStyle = "rgba(0,0,0,.85)";
  ctx.fillText(mobLabel, px + 1, dy - 25);
  ctx.fillStyle = isBossEnt ? "#ffd24d" : "#ffd4d4";
  ctx.fillText(mobLabel, px, dy - 26);
  // 等级（名字下方、血条上方）
  if (e.level) {
    const lvlText = "Lv" + e.level;
    ctx.font = "bold 10px 'Microsoft YaHei', sans-serif";
    ctx.fillStyle = "rgba(0,0,0,.85)";
    ctx.fillText(lvlText, px + 1, dy - 11);
    ctx.fillStyle = "#ff5252";
    ctx.fillText(lvlText, px, dy - 12);
  }
  ctx.restore();
  // ★ 头顶浮标（2026-12-10 设计原文《新鲜npc,野怪与boss.md》）：辨识三类特殊实体——
  //   fresh boss「boss.入侵种」/ fresh 普通怪「入侵种」/ 扩充(npc_ex 图鉴)「扩充」/
  //   普通 boss「☠ BOSS」。优先级 fresh > ex_pack > boss（三类互斥场景基本不重叠）。
  const isFreshEnt = (e as any).fresh === true;
  const isExPackEnt = (e as any).ex_pack === true;
  let mobBadge = "";
  let badgeColor = "#ff5a3d";
  // ★ 入侵种追加生成状态符号（?/x/。）
  const freshMarkM = freshSpriteMarkOf(e);
  if (isFreshEnt && isBossEnt) { mobBadge = "boss.入侵种" + freshMarkM; badgeColor = "#ff5a3d"; }
  else if (isFreshEnt) { mobBadge = "入侵种" + freshMarkM; badgeColor = "#c9f24d"; }
  else if (isExPackEnt) { mobBadge = "扩充"; badgeColor = "#ffd24d"; }
  else if (isBossEnt) { mobBadge = "☠ BOSS"; badgeColor = "#ff5a3d"; }
  if (mobBadge) {
    const bob = Math.sin(performance.now() / 280) * 2.2;
    const by = dy - 26 - 9 - 15 + bob;
    ctx.save();
    ctx.textAlign = "center";
    ctx.font = "bold 13px 'Microsoft YaHei', sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(30,10,0,.95)";
    ctx.strokeText(mobBadge, px, by);
    ctx.fillStyle = badgeColor;
    ctx.fillText(mobBadge, px, by);
    ctx.restore();
  }

  // 血条
  //   ★ 血条实际绘制被挪到 drawHpBarsOverlay()（VFX 层之后），这里只记录位置。
  recordHpBar(e, px, dy - 6, Math.max(24, Math.round(dw) + 2), "#d63b3b");

  // ★ V2（2026-11-13）：头顶状态徽章锚点
  //   ★ 语义：**锚点 = 名字文字的上沿**（与角色同一口径）。
  //   野怪名字画在 dy-26（基线），字号 11px → 文字上沿 ≈ dy-26-9 = dy-35。
  const _badgeAnchorY = dy - 26 - 9;
  recordHeadBadge(e, px, _badgeAnchorY, Number((state.value as any)?.tick) || 0, pixelsPerMeter);

  // ★ 关闭死亡淡出的 ctx.save()
  if ((e as any).deathMs && (e as any).deathMs > 0) ctx.restore();
}

/* ============================================================
   VFX 粒子层（战斗特效）
   ============================================================ */

/**
 * ★ 血条缓冲（2026-10-29）
 *   需求：打击特效（斩击弧 / 火花 / 爆炸）会把怪和血条盖得严严实实，
 *        玩家看不到血掉到哪了。做法：**血条从实体层挪到 VFX 层之后单独画**。
 *   实体绘制时只调 recordHpBar() 记下位置，真正绘制在 drawHpBarsOverlay()。
 */
type HpBarRec = { hp: number; maxHp: number; x: number; y: number; w: number; color: string; alpha: number };
/** 本帧待绘制的血条（每次 render 开始时清空） */
let hpBarBuffer: HpBarRec[] = [];

/** 记录一条血条（实体绘制阶段调用，不立即画）
 *  ★ 2026-11-22 用户需求：血条高度减半、透明度加倍（更透明），野怪玩家都一样——
 *    玩家/队友 alpha 1→0.55（与野怪旧值一致），野怪 0.55→0.3。 */
function recordHpBar(e: any, x: number, y: number, w: number, color: string): void {
  const hp = Number(e?.hp ?? 0);
  const maxHp = Number(e?.maxHp ?? 0);
  if (!maxHp || maxHp <= 0) return;
  hpBarBuffer.push({ hp, maxHp, x, y, w, color, alpha: e?.side === "enemy" ? 0.3 : 0.55 });
}

/** ★ 在 VFX 层之后统一补画血条 —— 保证特效再浓也能看清血量 */
function drawHpBarsOverlay(ctx: CanvasRenderingContext2D): void {
  if (!hpBarBuffer.length) return;
  const barH = 2;   // ★ 2026-11-22：高度 4→2（减半）
  ctx.save();
  for (const b of hpBarBuffer) {
    // 透明度在 recordHpBar 按阵营给（玩家 0.55 / 野怪 0.3）
    ctx.globalAlpha = b.alpha;
    const barX = b.x - b.w / 2;
    const barY = b.y;
    const ratio = Math.max(0, Math.min(1, b.hp / b.maxHp));
    // 边框（条变矮后边框同步减半：±1px → ±0.5px）
    ctx.fillStyle = "rgba(0,0,0,.9)";
    ctx.fillRect(barX - 0.5, barY - 0.5, b.w + 1, barH + 1);
    // 背景
    ctx.fillStyle = "#3a0d0d";
    ctx.fillRect(barX, barY, b.w, barH);
    // 前景（血量）—— 血少时转橙，血尽转红
    ctx.fillStyle = ratio > 0.35 ? b.color : (ratio > 0.15 ? "#ff8a3a" : "#ff3b3b");
    ctx.fillRect(barX, barY, b.w * ratio, barH);
  }
  ctx.restore();
  hpBarBuffer = [];
}

/** 渲染所有 VFX 粒子（屏幕像素空间） */
/**
 * ★ VFX 整体透明度系数（2026-10-29 调整）
 *   问题：打击特效（斩击弧 / 火花 / 爆炸）不透明度过高，**完全盖住怪和血条**，
 *         玩家看不到自己打到了什么、血掉到哪了（站桩练习时尤其明显）。
 *   做法：整个 VFX 层统一乘一个系数，保留打击感但让底下的实体透出来。
 *   调整方式：只改这一个常量即可全局微调。
 */
const VFX_ALPHA_SCALE = 0.45;

/** ★ 把特效自身算出的 alpha 乘上全局系数（各特效内部会写绝对值，外层 globalAlpha 会被覆盖） */
function vfxA(alpha: number): number {
  return Math.max(0, Math.min(1, alpha * VFX_ALPHA_SCALE));
}

function drawVfxLayer(
  ctx: CanvasRenderingContext2D,
  vfx: any[] | undefined,
  wx2px: (x: number) => number,
  wz2py: (y: number) => number,
): void {
  if (!vfx || vfx.length === 0) return;
  // ★ 整层 save/restore：保证不影响后续图层
  ctx.save();
  for (const p of vfx) {
    // ★ 跟随移动：vfx 存了 entityId（通常是玩家）→ 每帧用玩家当前 x/y 渲染，
    //   否则特效永远留在创建时的位置，玩家走了就脱离身体。
    let baseX = p.x, baseY = p.y;
    if (p.entityId) {
      const ent = (state as any)?.entities?.find?.((e: any) => e.id === p.entityId);
      if (ent) { baseX = ent.x; baseY = ent.y; }
    }
    const px = wx2px(baseX);
    const py = wz2py(baseY);
    const progress = 1 - (p.life / p.total); // 0 → 1
    switch (p.kind) {
      // ★ V2_2：斩波朝向 fallback —— entry.ts 各处 push 的是 facing（不是 angle），
      //   此前真机近战斩波恒朝右（只有 mockHost 传了 angle）。这里兼容两种字段。
      case "slash_arc":  drawSlashArc(ctx, px, py, progress, p.angle ?? p.facing ?? 0, p.color || "#ffffff"); break;
      case "fireball": {
        // 弹体：把 target 世界米转成屏幕像素再插值
        let baseTx = p.targetX, baseTy = p.targetY;
        if (p.targetEntityId) {
          const ent2 = (state as any)?.entities?.find?.((e: any) => e.id === p.targetEntityId);
          if (ent2) { baseTx = ent2.x; baseTy = ent2.y; }
        }
        const tx = baseTx != null ? wx2px(baseTx) : px;
        const ty = baseTy != null ? wz2py(baseTy) : py;
        drawFireballPx(ctx, px, py, tx, ty, progress, p.color || "#ff8c3a");
        // ★ P2.5：法术图标叠在弹体当前位置
        if (p.icon) drawIconBurst(ctx, p.icon, px + (tx - px) * progress, py + (ty - py) * progress, progress, p.color || "#ff8c3a");
        break;
      }
      case "heal_ring":  drawHealRing(ctx, px, py, progress, p.color || "#5fe57a"); break;
      case "buff_ring":  drawBuffRing(ctx, px, py, progress, p.color || "#f5c542"); break;
      case "explosion":  drawExplosion(ctx, px, py, progress, p.color || "#ff8c3a"); break;
      case "spark":      drawSpark(ctx, px, py, progress, p.color || "#fff"); break;
      case "debris":     drawDebris(ctx, px, py, progress, String(p.id || ""), p.color || "#a89074"); break;
      // ★ P2.5：纯图标特效（icon_burst）——无弹体/无弧，只放图标 + 光环
      case "icon_burst": if (p.icon) drawIconBurst(ctx, p.icon, px, py, progress, p.color || "#fff"); break;
    }
    // ★ P2.5：近战/治疗/Buff 类特效图标叠在施放者位置（fireball 已在 case 内叠加到弹道上）
    if (p.icon && (p.kind === "slash_arc" || p.kind === "heal_ring" || p.kind === "buff_ring")) {
      drawIconBurst(ctx, p.icon, px, py, progress, p.color || "#fff");
    }
  }
  ctx.restore();
}

/* ============================================================
   ★ 点击地面反馈层
   ------------------------------------------------------------
   三样东西（都是屏幕像素绘制，与实体同层之上）：
     1) 点击涟漪：从点击点扩散的双环 + 中心点，绿=可达 / 红=不可达
     2) A* 路径：从玩家到目标点的虚线（帮助确认寻路真的绕开了墙）
     3) 目标标记：脉冲圆环 + 中心十字，移动中一直显示
   ============================================================ */
/** ★ 路段出生点安全区可视化（2026-12-22）：绿色等轴测椭圆（同 quest 判定圈画法），
 *  虚线边 + 淡填充 + 「🛡 安全区」标签；玩家在圈内 → 描边变亮实线、填充加深。
 *  数据源 segmentSpawnSafeZones() 自带门控（非路段 / 开关关 → 空 = 不画）。
 *  与宿主守卫同口径：这圈就是「野怪不追不攻」的实际范围，所见即所得。 */
function drawSafeZoneLayer(
  ctx: CanvasRenderingContext2D,
  wx2px: (mx: number) => number,
  wz2py: (mz: number) => number,
  m2px: (m: number) => number,
): void {
  const zones = segmentSpawnSafeZones();
  if (!zones.length) return;
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  for (const z of zones) {
    const px = wx2px(Number(z.x));
    const py = wz2py(Number(z.y));
    const rPx = Math.max(8, m2px(Number(z.r) || SEG_SPAWN_SAFE_R_M));
    const near = me ? Math.hypot(Number(z.x) - me.x, Number(z.y) - me.y) <= Number(z.r) : false;
    ctx.save();
    // 圈内淡填充（在圈内更明显：安全感的"泡"）
    ctx.globalAlpha = near ? 0.14 : 0.07;
    ctx.fillStyle = "#5fd68a";
    ctx.beginPath();
    ctx.ellipse(px, py, rPx, rPx * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
    // 虚线描边（在圈内=实线亮绿，提示"现在受保护"）
    ctx.globalAlpha = near ? 0.95 : 0.5;
    ctx.strokeStyle = near ? "#7dffb0" : "#5fd68a";
    ctx.lineWidth = near ? 2.5 : 1.5;
    ctx.setLineDash(near ? [] : [6, 5]);
    ctx.beginPath();
    ctx.ellipse(px, py, rPx, rPx * 0.55, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    // 标签：圆顶上方「🛡 安全区」（r 米数），随圈缩小可读
    ctx.globalAlpha = near ? 0.95 : 0.6;
    ctx.fillStyle = "#7dffb0";
    ctx.font = "bold 12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(`🛡 安全区 ${z.r}m`, px, py - rPx * 0.55 - 8);
    ctx.restore();
  }
}
/** ★ 任务目的地图标：旗帜 + 任务名 + 判定范围圈。
 *  走近（玩家进入 radius）时旗帜变金、圈变实线，提示「可以交付了」。
 *  目的地在别的图时不画（questDestinations 已过滤）。 */
function drawQuestDestLayer(
  ctx: CanvasRenderingContext2D,
  wx2px: (mx: number) => number,
  wz2py: (mz: number) => number,
  m2px: (m: number) => number,
): void {
  const dests = questDestinations.value;
  if (!dests.length) return;
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  const bob = Math.sin(_animTick * 0.08) * 3;   // 旗帜上下浮动
  for (const d of dests) {
    const px = wx2px(d.x);
    const py = wz2py(d.y);
    const near = me ? Math.hypot(d.x - me.x, d.y - me.y) <= d.radius : false;
    const rPx = Math.max(8, m2px(d.radius));
    ctx.save();
    // 判定范围圈：走近=金色实线，远=青色虚线
    ctx.globalAlpha = near ? 0.9 : 0.45;
    ctx.strokeStyle = near ? "var(--cd-gold-hi)" : "#6ec6ff";
    ctx.lineWidth = near ? 2.5 : 1.5;
    ctx.setLineDash(near ? [] : [5, 4]);
    ctx.beginPath();
    ctx.ellipse(px, py, rPx, rPx * 0.55, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    // 圈内淡填充（走近更明显）
    ctx.globalAlpha = near ? 0.16 : 0.07;
    ctx.fillStyle = near ? "var(--cd-gold-hi)" : "#6ec6ff";
    ctx.beginPath();
    ctx.ellipse(px, py, rPx, rPx * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
    // 旗杆
    ctx.globalAlpha = 1;
    const poleH = 26;
    ctx.strokeStyle = "#e8e2d0";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, py + bob);
    ctx.lineTo(px, py - poleH + bob);
    ctx.stroke();
    // 旗面（三角）：走近变金色
    ctx.fillStyle = near ? "var(--cd-gold-hi)" : "#6ec6ff";
    ctx.beginPath();
    ctx.moveTo(px, py - poleH + bob);
    ctx.lineTo(px + 15, py - poleH + 6 + bob);
    ctx.lineTo(px, py - poleH + 12 + bob);
    ctx.closePath();
    ctx.fill();
    // 目的地文字（带黑描边，任何底色都看得清）
    ctx.globalAlpha = 1;
    ctx.font = "bold 12px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0,0,0,.65)";
    const label = d.title ? `📍 ${d.title}` : "📍 目的地";
    ctx.strokeText(label, px, py - poleH - 8 + bob);
    ctx.fillStyle = near ? "var(--cd-gold-hi)" : "#cfe8ff";
    ctx.fillText(label, px, py - poleH - 8 + bob);
    // 走近时的提示：只有「全部目标已达成」才写「可以交付」；
    // 未达成时由浮动「到达」按钮负责提示，这里不写文案（避免误导玩家以为能交任务）
    if (near && d.met) {
      ctx.font = "bold 11px 'Microsoft YaHei', sans-serif";
      ctx.strokeText("可以交付", px, py + 16);
      ctx.fillStyle = "var(--cd-gold-hi)";
      ctx.fillText("可以交付", px, py + 16);
    }
    ctx.restore();
  }
}

function drawClickFxLayer(
  ctx: CanvasRenderingContext2D,
  wx2px: (mx: number) => number,
  wz2py: (mz: number) => number,
  sx: number,
): void {
  // —— 1) 点击涟漪 ——
  clickFxList = clickFxList.filter((f) => _animTick - f.t0 < CLICK_FX_FRAMES);
  for (const f of clickFxList) {
    const p = (_animTick - f.t0) / CLICK_FX_FRAMES;   // 0 → 1
    const px = wx2px(f.x);
    const py = wz2py(f.y);
    const color = f.ok ? "140, 224, 122" : "255, 107, 107";
    ctx.save();
    // 外环：扩散 + 淡出
    ctx.globalAlpha = Math.max(0, 1 - p) * 0.9;
    ctx.strokeStyle = `rgb(${color})`;
    ctx.lineWidth = Math.max(2, (1 - p) * 4);
    ctx.beginPath();
    ctx.arc(px, py, (0.25 + p * 1.5) * sx, 0, Math.PI * 2);
    ctx.stroke();
    // 内环：稍慢一圈（双层更有"咚"的落地感）
    const p2 = Math.max(0, p - 0.22) / 0.78;
    if (p2 > 0) {
      ctx.globalAlpha = Math.max(0, 1 - p2) * 0.65;
      ctx.lineWidth = Math.max(1.5, (1 - p2) * 3);
      ctx.beginPath();
      ctx.arc(px, py, (0.15 + p2 * 0.95) * sx, 0, Math.PI * 2);
      ctx.stroke();
    }
    // 中心实心点：前 35% 才显示（"落点"的锚）
    if (p < 0.35) {
      ctx.globalAlpha = (1 - p / 0.35) * 0.95;
      ctx.fillStyle = `rgb(${color})`;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(2, sx * 0.12), 0, Math.PI * 2);
      ctx.fill();
    }
    // 不可达：加一个叉，明确"过不去"
    if (!f.ok && p < 0.8) {
      ctx.globalAlpha = Math.max(0, 1 - p / 0.8) * 0.9;
      ctx.strokeStyle = `rgb(${color})`;
      ctx.lineWidth = Math.max(2, sx * 0.09);
      const r = sx * 0.22;
      ctx.beginPath();
      ctx.moveTo(px - r, py - r); ctx.lineTo(px + r, py + r);
      ctx.moveTo(px + r, py - r); ctx.lineTo(px - r, py + r);
      ctx.stroke();
    }
    ctx.restore();
  }

  // —— 2) A* 路径虚线（只在本次 moveTo 有效时画；有路径才画）——
  const me = (state.value?.entities ?? []).find((e) => e.side === "player");
  if (me && input.value.moveTo && moveToPath.length) {
    ctx.save();
    ctx.setLineDash([Math.max(3, sx * 0.18), Math.max(3, sx * 0.18)]);
    ctx.lineWidth = Math.max(2, sx * 0.07);
    ctx.strokeStyle = "rgba(255, 236, 150, 0.55)";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(wx2px(me.x), wz2py(me.y) - sx * 0.25);
    for (const wp of moveToPath) ctx.lineTo(wx2px(wp.x), wz2py(wp.y) - sx * 0.25);
    ctx.stroke();
    ctx.restore();
  }

  // —— 3) 目标标记（脉冲圆环 + 十字）——
  if (input.value.moveTo) {
    const px = wx2px(input.value.moveTo.x);
    const py = wz2py(input.value.moveTo.y);
    const pulse = 0.75 + 0.25 * Math.sin(_animTick / 6);
    const ring = Math.max(4, sx * 0.38 * pulse);
    ctx.save();
    ctx.strokeStyle = moveToUnreachable ? "rgba(255,107,107,.85)" : "rgba(140,224,122,.9)";
    ctx.lineWidth = Math.max(1.5, sx * 0.06);
    ctx.beginPath();
    ctx.arc(px, py, ring, 0, Math.PI * 2);
    ctx.stroke();
    const cr = Math.max(2, sx * 0.16);
    ctx.beginPath();
    ctx.moveTo(px - cr, py); ctx.lineTo(px + cr, py);
    ctx.moveTo(px, py - cr); ctx.lineTo(px, py + cr);
    ctx.stroke();
    ctx.restore();
  }
}

/** 弧形斩波：1/4 圆弧白刃，旋转消失；angle = 度数（0=右 90=下 180=左 270=上）；color = 主色调（effects_type） */
function drawSlashArc(ctx: CanvasRenderingContext2D, px: number, py: number, p: number, angleDeg = 0, color = "#ffffff"): void {
  ctx.save();
  // ★ V2_2（2026-11-13）改造4：颜色效果半径减半（26+p*12 → 13+p*6）——
  //   用户反馈斩波环太大、盖住角色和法术图标；减半后环贴着角色，图标能看清。
  const r = 13 + p * 6;
  // ★ 改造4：更加透明度化（在全局 0.45 系数上再乘 0.65 → 净 ≈0.29）
  const alpha = vfxA(Math.max(0, 1 - p * 1.1) * 0.65);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  // ★ 打击感：弧从"攻击者指向目标"的反方向扫起，始终朝外（刀刃朝外）
  //   朝向 angle：0=右，90=下，180=左，270=上
  //   弧起点 = angle + 135（弧在外侧 1/4），终点 = angle - 135（逆时针扫）
  const startAngle = ((angleDeg + 135) * Math.PI) / 180;
  const endAngle   = ((angleDeg - 135) * Math.PI) / 180;
  ctx.beginPath();
  ctx.arc(px, py - 12, r, startAngle, endAngle, true);
  ctx.stroke();
  // 次弧淡出（同色系拖尾，透明度减半）
  ctx.globalAlpha = alpha * 0.5;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(px, py - 12, r - 4, startAngle + 0.15, startAngle - 0.15, true);
  ctx.stroke();
  ctx.restore();
}

/** 火球：橙→红弹体 + 3 个拖尾粒子（屏幕像素空间） */
function drawFireballPx(ctx: CanvasRenderingContext2D, px: number, py: number, tx: number, ty: number, p: number, color: string): void {
  ctx.save();
  const dx = tx - px, dy = ty - py;
  const e = p;
  const ax = px + dx * e, ay = py + dy * e;
  const alpha = vfxA(Math.max(0, 1 - p * 0.9));
  // 拖尾（3 个粒子）
  for (let i = 1; i <= 3; i++) {
    const t = Math.max(0, e - i * 0.06);
    const tx2 = px + dx * t, ty2 = py + dy * t;
    ctx.globalAlpha = alpha * (1 - i / 4) * 0.5;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(tx2, ty2 - 8, 8 - i * 2, 0, Math.PI * 2);
    ctx.fill();
  }
  // 弹体
  ctx.globalAlpha = alpha;
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  const grad = ctx.createRadialGradient(ax, ay - 8, 2, ax, ay - 8, 12);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.4, color);
  grad.addColorStop(1, "rgba(120,30,0,0.2)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(ax, ay - 8, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** 治疗/补蓝环：向外扩张 + 淡出 */
function drawHealRing(ctx: CanvasRenderingContext2D, px: number, py: number, p: number, color: string): void {
  ctx.save();
  const r = 8 + p * 32;
  const alpha = vfxA(Math.max(0, 1 - p * 1.1));
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.arc(px, py - 12, r, 0, Math.PI * 2);
  ctx.stroke();
  // 第二圈
  ctx.globalAlpha = alpha * 0.5;
  ctx.beginPath();
  ctx.arc(px, py - 12, r * 0.65, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Buff 环：六边形描边 */
function drawBuffRing(ctx: CanvasRenderingContext2D, px: number, py: number, p: number, color: string): void {
  ctx.save();
  const r = 14 + p * 8;
  const alpha = vfxA(Math.max(0, 1 - p));
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + p * 0.5; // 慢速旋转
    const x = px + Math.cos(a) * r;
    const y = (py - 12) + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

/** 爆炸：3 圈扩散 */
function drawExplosion(ctx: CanvasRenderingContext2D, px: number, py: number, p: number, color: string): void {
  ctx.save();
  const alpha = vfxA(Math.max(0, 1 - p * 0.95));
  for (let i = 0; i < 3; i++) {
    const r = 10 + p * (40 + i * 14);
    ctx.globalAlpha = alpha * (1 - i / 4);
    ctx.strokeStyle = i === 0 ? "#ffffff" : color;
    ctx.lineWidth = 4 - i;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12 - i * 3;
    ctx.beginPath();
    ctx.arc(px, py - 12, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // 中央填充
  ctx.globalAlpha = alpha * 0.6;
  const grad = ctx.createRadialGradient(px, py - 12, 2, px, py - 12, 22 + p * 16);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.5, color);
  grad.addColorStop(1, "rgba(120,30,0,0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(px, py - 12, 24 + p * 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** 火花/小亮点 */
function drawSpark(ctx: CanvasRenderingContext2D, px: number, py: number, p: number, color: string): void {
  ctx.save();
  const alpha = vfxA(Math.max(0, 1 - p * 1.5));
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.arc(px, py - 12, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** 斧头破坏：碎屑飞溅 + 尘土环（种子由 vfx id 哈希确定，帧间碎屑位置稳定） */
function drawDebris(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  p: number,
  seedStr: string,
  color: string,
): void {
  const alpha = vfxA(Math.max(0, 1 - p));
  let h = 0;
  for (const ch of seedStr) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const rnd = (): number => {
    h = (h * 1664525 + 1013904223) >>> 0;
    return h / 4294967296;
  };
  ctx.save();
  // 尘土环：先扩后淡
  const ringR = 6 + p * 18;
  ctx.globalAlpha = alpha * 0.5;
  ctx.strokeStyle = "#8f7d63";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(px, py - 10, ringR, ringR * 0.6, 0, 0, Math.PI * 2);
  ctx.stroke();
  // 碎屑：抛物线外抛（先上抛、后落地），随进度放大位移、整体淡出
  for (let i = 0; i < 10; i++) {
    const a = rnd() * Math.PI * 2;
    const dist = 4 + rnd() * 14;
    const rise = (1 - p) * (6 + rnd() * 8);
    const dx = Math.cos(a) * dist * p;
    const dy = Math.sin(a) * dist * p * 0.6 - rise;
    const sz = 1.5 + rnd() * 2.5;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = rnd() > 0.5 ? color : "#7d6b55";
    ctx.save();
    ctx.translate(px + dx, py - 12 + dy);
    ctx.rotate(rnd() * Math.PI);
    ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
    ctx.restore();
  }
  ctx.restore();
}

/** 已破坏障碍的持久留痕覆盖层：地面基底盖住原切片 + 碎屑/裂纹；图案由格索引哈希定种子，帧间不跳变 */
function drawBrokenOverlay(
  ctx: CanvasRenderingContext2D,
  g: WalkGrid,
  cells: Set<number>,
  wx2px: (x: number) => number,
  wz2py: (y: number) => number,
  sx: number,
  depth: number,
  groundColor?: string,
): void {
  const cellW = Math.max(2, sx);
  const cellH = Math.max(2, sx * depth);
  const baseFill = groundColor || "rgba(88, 76, 60, 0.94)";
  ctx.save();
  for (const idx of cells) {
    const gx = idx % g.cols;
    const gz = Math.floor(idx / g.cols);
    if (gx < 0 || gx >= g.cols || gz < 0 || gz >= g.rows) continue;
    const x0 = wx2px(gx - g.cols / 2);
    const y0 = wz2py(gz - g.rows / 2);
    // 地面基底：把原障碍切片（车/墙/树）整格盖住，避免轮廓透出来；
    //   优先用烘焙兜底色（≈地图主地面色），缺省用泥土灰。
    ctx.globalAlpha = 0.94;
    ctx.fillStyle = baseFill;
    ctx.fillRect(x0, y0, cellW, cellH);
    ctx.globalAlpha = 1;
    // 确定性伪随机（种子 = 格索引）
    let h = (idx * 2654435761) >>> 0;
    const rnd = (): number => {
      h = (h * 1664525 + 1013904223) >>> 0;
      return h / 4294967296;
    };
    // 固定碎砖块/木片
    const chips = 5 + Math.floor(rnd() * 3);
    for (let i = 0; i < chips; i++) {
      const cx = x0 + rnd() * cellW;
      const cy = y0 + rnd() * cellH;
      const sz = 1.5 + rnd() * 2.5;
      ctx.fillStyle = rnd() > 0.4 ? "#8d7a60" : "#6b5a46";
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rnd() * Math.PI);
      ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }
    // 两道细裂纹
    ctx.strokeStyle = "rgba(40, 32, 24, .6)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 2; i++) {
      const x1 = x0 + rnd() * cellW;
      const y1 = y0 + rnd() * cellH;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 + (rnd() - 0.5) * cellW * 0.7, y1 + (rnd() - 0.5) * cellH * 0.7);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/* ============================================================
   ★ P2.5 属性法术图标特效（public/images/spells 26×26 像素图标）
   ★ V2（2026-11-13）：spellIcon / 缓存已抽到 ./spellIcon.ts（与头顶徽章共用一份）
   ============================================================ */
import { spellIcon, spellIconSrc, EFFECT_ICON } from "./spellIcon";

/** 属性特效图标叠加：图标 0.7×→1.5× 放大 + 同色光环淡出（叠在斩波/火球/环之上）
 *  ★ 2026-11-22 用户反馈「技能刚释放时中心图案糊住角色」：
 *    原实现把图标画在**胸口**（py-12）且 alpha 高达 0.95（V2_2 时代为「可见反馈」
 *    特意调高）→ 第一帧整块图标压在角色身上，角色完全看不见。
 *    改法（三处）：① 图标下移到**脚边地面**（py+2，不再压身）② 尺寸 26→18 ③
 *    alpha 0.95→0.55（仍看得见是「属性图标」，但不遮挡角色）。
 *    同色光环同步下移+减淡，避免又画回胸口。 */
function drawIconBurst(
  ctx: CanvasRenderingContext2D,
  iconSrc: string,
  px: number,
  py: number,
  p: number,
  color: string,
): void {
  const img = spellIcon(iconSrc);
  // 图标与光环的落点：角色脚下地面（+2px 微偏下），不再压胸口
  const iy = py + 2;
  // 同色光环（图标未加载时也有反馈）
  ctx.save();
  const ringR = 10 + p * 20;
  ctx.globalAlpha = vfxA(Math.max(0, 1 - p) * 0.45);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.arc(px, iy, ringR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  if (!img) return;
  // 图标：0.7× → 1.5× 放大，前 70% 时间显示
  // ★ V2_2（2026-11-13）改造1：图标 alpha **不再乘全局 0.45 系数** ——
  //   V1 要求「使用时显示出来属性特效（图标）」，此前图标与环一起被压到 0.45，
  //   实际几乎看不见（用户截图 img_2 证实）。图标单独保持高可见度（0.95 起步），
  //   环/斩波仍按全局系数弱化，主次分明。
  // ★ 2026-11-22：0.95 → 0.55（用户反馈第一帧图案遮挡角色）
  const scale = 0.7 + p * 0.8;
  const size = 18 * scale;
  const alpha = Math.min(1, Math.max(0, 1 - p * 1.2) * 0.55);
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = false;  // 像素图标保持锐利
  ctx.drawImage(img, px - size / 2, iy - size / 2, size, size);
  ctx.restore();
}
/* ---------------- 地表噪声（多样化地表，模块级纯函数） ---------------- */

/** 二维格点 hash → [0,1) */
function hash2(ix: number, iz: number, seed: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7 + seed * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

/** 二维 value-noise（双线性 + smoothstep 插值）→ [0,1)，cell 为米 */
function valueNoise2D(x: number, z: number, cell: number, seed: number): number {
  const fx = x / cell;
  const fz = z / cell;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return (a * (1 - sx) + b * sx) * (1 - sz) + (c * (1 - sx) + d * sx) * sz;
}

/**
 * 世界坐标（米）→ 地表 tile id（草地 / 泥土 / 沙地）
 *
 * ★ v6：对照 Rotten-Soup 的实测地表构成（其 maps 里主草图块 id=7864 占各地图地表
 *   76.9%，其余图块都只占几个百分点）——即"一个无缝主块铺满 + 大尺度稀疏变体"。
 *   - biome（约 26 米）决定该处是 草 / 泥 / 沙；
 *   - tone （约 12 米）只在该地貌内部二选一，且必须是同色系、无缝平铺的相邻块。
 * v5 仍出现棋盘格的根因：旧表把「纯色平滑块 7149」与「强纹理块 9378」按 3 米噪声
 * 对半混铺，每 3 格就跳一次"纯色 ↔ 纹理"，等于把图块的方形边界画在地上；v6 换用
 * Rotten-Soup 自己的主草块并把变体降到约 1/4、尺度拉到 12 米，消除该跳变。
 */
function pickGroundTile(tiles: number[], t: number): number {
  const idx = t < GROUND_TONE_SPLIT ? 0 : 1;
  return tiles[Math.min(tiles.length - 1, idx)];
}

function groundTileAt(wx: number, wz: number): number {
  const biome = valueNoise2D(wx, wz, GROUND_BIOME_SCALE_M, 11);
  const tone = valueNoise2D(wx, wz, GROUND_TONE_SCALE_M, 23);
  if (biome < GROUND_SAND_MAX) return pickGroundTile(GROUND_SAND_TILES, tone);
  if (biome < GROUND_DIRT_MAX) return pickGroundTile(GROUND_DIRT_TILES, tone);
  return pickGroundTile(GROUND_GRASS_TILES, tone);
}

/* ---------------- ★ fix① 地面图块记忆化缓存 ---------------- */
/** 缓存键 = (gx+32768)*65536 + (gz+32768)；世界格号 ±1500 ≪ 32768，无碰撞 */
const groundTileCache = new Map<number, number>();
const GROUND_TILE_CACHE_MAX = 20000;
function groundTileAtFast(gx: number, gz: number): number {
  const key = (gx + 32768) * 65536 + (gz + 32768);
  const hit = groundTileCache.get(key);
  if (hit !== undefined) return hit;
  const v = groundTileAt(gx * GROUND_CELL_M, gz * GROUND_CELL_M);
  if (groundTileCache.size >= GROUND_TILE_CACHE_MAX) groundTileCache.clear();
  groundTileCache.set(key, v);
  return v;
}

/**
 * ★ 车队路段背景（横板卷轴天际线）：
 *   - 有生图：整幅铺满（cover），地图图块叠在上面（地图上方 4 行留空 → 露出天空）；
 *   - 无生图：按路段天气/时段画程序化天空 + 远景剪影，地图下缘以下填暗色地面。
 */
/**
 * ★ 车队路段：上半屏背景图（地平线以上）。
 *   - 有生图：图的上半幅 cover 铺进 (0,0,W,SPLIT_Y)，横向 0.15 倍视差；
 *   - 无生图：按天气/时段画程序化天空 + 废墟剪影；
 *   - 地平线处画 8px 渐隐过渡带，消硬接缝。
 *   （下半屏的地面由 render() 的烘焙图块路径负责，见 design.背景图与地图结合.md）
 */
function drawSegmentSky(ctx: CanvasRenderingContext2D, W: number, H: number, SPLIT_Y: number, camX: number, sxPx: number): void {
  const lv = currentLevelName.value;
  const bg = (window as any).__forceNoBg ? null : getSegmentBackground(lv);   // 调试：强制走兜底天空
  ctx.imageSmoothingEnabled = true;
  // ★ 调试探针（bsk evaluate 用）：上半屏到底走的哪条绘制路径
  try {
    (window as any).__segSkyDebug = {
      lv, segMode: isSegmentLevel(lv),
      hasBg: !!bg, bgReady: !!(bg && bg.complete && bg.naturalWidth > 0),
      bgW: bg ? bg.naturalWidth : 0, bgH: bg ? bg.naturalHeight : 0,
      splitY: SPLIT_Y, W, H,
    };
  } catch { /* ignore */ }
  if (bg) {
    // ★ 修复「背景图被放大显示」：原图按 prompt 约定地平线在 50%，源图取顶部 55% 整段
    //   （50% 地平线 + 5% 地面前景余量，兼容模型 ±10% 漂移）映射到 (0, SPLIT_Y)，
    //   缩放按高度定标 → 构图 1:1 不放大，草/车/路基等地平线特征贴着 SPLIT_Y 可见；
    //   宽度不足 SPLIT_Y 定标后不够铺满时，用镜像平铺补齐（左右边缘无缝）+ 0.15 倍视差。
    //   ★ 2026-12-05 缩放联动：宽度密度再乘 sxPx/22（zoom=22 为基准）——调 +/- 时
    //   背景图与下半屏地图一起缩放（放大=视野更近，缩小=视野更远），纵向仍铺满上半屏。
    const zoomK = sxPx / 22;
    const halfH = bg.naturalHeight * 0.55;
    const sc = SPLIT_Y / halfH;
    const bw = bg.naturalWidth * sc * zoomK;
    const bh = SPLIT_Y;
    const period = Math.max(1, bw);
    const shift = ((camX * 0.15 * sxPx) % period + period) % period;
    let x = -shift;
    let i = 0;
    while (x < W) {
      if (i % 2 === 0) {
        ctx.drawImage(bg, 0, 0, bg.naturalWidth, halfH, x, 0, bw, bh);
      } else {
        ctx.save();
        ctx.translate(x + bw, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(bg, 0, 0, bg.naturalWidth, halfH, 0, 0, bw, bh);
        ctx.restore();
      }
      x += bw; i++;
    }
  } else {
    // ★ 兜底：优先地图集 images/sky（任意多张），其次内置 assets/sky 四张；按路段天气/时段挑
    const seg = getBuiltSegment(lv)?.spec;
    const t = `${seg?.weather || ""}${seg?.time || ""}${seg?.name || ""}${seg?.title || ""}`;
    const forceKey = (window as any).__forceSkyKey;   // 调试：强制指定预置天空（day/dusk/night/wasteland）
    const key = forceKey || (/夜/.test(t) ? "night" : /昏|晚|暮/.test(t) ? "dusk" : /沙|废土|暴/.test(t) ? "wasteland" : "day");
    const picked = resolveFallbackSky(lv, key);
    const fb = picked.img;
    try {
      (window as any).__segSkyPick = { want: key, atlasTotal: ATLAS_SKIES.length, atlasReady: ATLAS_SKIES.filter((c) => c.img.complete && c.img.naturalWidth > 0).length, from: fb ? picked.from : "gradient", name: fb ? picked.name : "", idx: picked.idx, total: picked.total };
    } catch { /* 调试探针 */ }
    if (fb && fb.complete && fb.naturalWidth > 0) {
      // ★ 与 AI 图同规则：顶部 50% 整段高度定标映射到 (0, SPLIT_Y)，镜像平铺 + 视差；
      //   ★ 缩放联动同 AI 图：宽度密度乘 sxPx/22
      const zoomK = sxPx / 22;
      const halfH = fb.naturalHeight * 0.5;
      const sc = SPLIT_Y / halfH;
      const bw = fb.naturalWidth * sc * zoomK;
      const bh = SPLIT_Y;
      const period = Math.max(1, bw);
      const shift = ((camX * 0.15 * sxPx) % period + period) % period;
      let x = -shift;
      let i = 0;
      while (x < W) {
        if (i % 2 === 0) {
          ctx.drawImage(fb, 0, 0, fb.naturalWidth, halfH, x, 0, bw, bh);
        } else {
          ctx.save();
          ctx.translate(x + bw, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(fb, 0, 0, fb.naturalWidth, halfH, 0, 0, bw, bh);
          ctx.restore();
        }
        x += bw; i++;
      }
    } else {
      const sky = key === "night" ? ["#2a1f3d", "#6b3a3a"] : key === "dusk" ? ["#e07a3f", "#f2c48d"] : key === "wasteland" ? ["#8a95a0", "#c9cfd3"] : ["#7fb3d5", "#d8ecf7"];
      const g = ctx.createLinearGradient(0, 0, 0, SPLIT_Y);
      g.addColorStop(0, sky[0]);
      g.addColorStop(1, sky[1]);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, SPLIT_Y);
    }
    ctx.fillStyle = key === "night" ? "rgba(20,14,30,.55)" : "rgba(60,70,80,.35)";
    ctx.beginPath();
    ctx.moveTo(0, SPLIT_Y);
    for (let x = 0; x <= W; x += 48) {
      const h = 18 + ((x * 7919) % 61) + ((x * 104729) % 37);
      ctx.lineTo(x, SPLIT_Y - h);
      ctx.lineTo(x + 24, SPLIT_Y - h);
    }
    ctx.closePath();
    ctx.fill();
    // 等待提示：AI 天空图生成中
    if (isSegmentLevel(lv) && !getSegmentBackground(lv)) {
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.font = "12px sans-serif";
      ctx.textAlign = "right";
      ctx.fillText("天空绘制中…", W - 12, 18);
      ctx.textAlign = "left";
    }
  }
  ctx.imageSmoothingEnabled = false;
  // 地平线过渡带：上 8px 渐隐到地面色调
  const tg = ctx.createLinearGradient(0, SPLIT_Y - 8, 0, SPLIT_Y);
  tg.addColorStop(0, "rgba(20,26,12,0)");
  tg.addColorStop(1, "rgba(20,26,12,0.45)");
  ctx.fillStyle = tg;
  ctx.fillRect(0, SPLIT_Y - 8, W, 8);
}

/* ---------------- 地形复杂化·背景动感层（2026-12-10 地形复杂化.md）----------------
   程序给背景图增加动感：云雾/下雨/飘雪/沙暴/光影 + 蝙蝠/小鸟（按路段天气时段自动选效果）。
   纯前端渲染层粒子（不进宿主 state），样例图开着时同样叠加。 */
interface AmbientPart { x: number; y: number; vx: number; vy: number; kind: string; seed: number; phase: number; }
let ambientParts: AmbientPart[] = [];
let ambientFlock: AmbientPart[] = [];
let ambientFlockNextAt = 0;
let ambientLastAt = 0;

function drawSegmentAmbient(ctx: CanvasRenderingContext2D, W: number, H: number, now: number): void {
  const dt = Math.min(50, Math.max(8, now - (ambientLastAt || now)));
  ambientLastAt = now;
  const ref = parseSegmentLevel(currentLevelName.value);
  const meta = ref ? getSegMeta(state.value, ref.seg, ref.variant) : null;
  const weather = String(meta?.weather || "");
  const time = String(meta?.time || "");
  const isRain = weather.indexOf("雨") >= 0;
  const isSnow = weather.indexOf("雪") >= 0 || weather.indexOf("暴雪") >= 0;
  const isSand = weather.indexOf("沙暴") >= 0;
  const isNight = time.indexOf("夜") >= 0;
  const isDusk = time.indexOf("昏") >= 0 || time.indexOf("暮") >= 0;
  const spawn = (kind: string, n: number, mk: () => AmbientPart) => {
    const cur = ambientParts.filter((p) => p.kind === kind).length;
    for (let i = cur; i < n; i++) ambientParts.push(mk());
  };

  // ---- 天气粒子 ----
  if (isRain) {
    spawn("rain", 70, () => ({ x: Math.random() * (W + 120) - 60, y: Math.random() * H, vx: -140, vy: 620, kind: "rain", seed: Math.random(), phase: 0 }));
    for (const p of ambientParts) {
      if (p.kind !== "rain") continue;
      p.x += (p.vx * dt) / 1000; p.y += (p.vy * dt) / 1000;
      if (p.y > H || p.x < -80) { p.x = Math.random() * (W + 120) - 30; p.y = -20; }
      ctx.strokeStyle = "rgba(170,200,230,0.38)";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - 4, p.y - 13); ctx.stroke();
    }
  } else if (isSnow) {
    spawn("snow", 60, () => ({ x: Math.random() * W, y: Math.random() * H, vx: 12 + Math.random() * 18, vy: 40 + Math.random() * 50, kind: "snow", seed: Math.random(), phase: Math.random() * 6.28 }));
    for (const p of ambientParts) {
      if (p.kind !== "snow") continue;
      p.phase += dt / 900;
      p.x += ((p.vx + Math.sin(p.phase) * 16) * dt) / 1000; p.y += (p.vy * dt) / 1000;
      if (p.y > H) { p.y = -6; p.x = Math.random() * W; }
      if (p.x > W) p.x = 0;
      ctx.fillStyle = p.seed > 0.5 ? "rgba(235,240,248,0.85)" : "rgba(235,240,248,0.5)";
      const r2 = 0.8 + p.seed * 1.4;
      ctx.fillRect(p.x, p.y, r2, r2);
    }
  } else if (isSand) {
    // 沙暴：3 条横扫沙带 + 黄尘色温
    spawn("sand", 3, () => ({ x: Math.random() * W, y: Math.random() * H, vx: 260 + Math.random() * 160, vy: 0, kind: "sand", seed: Math.random(), phase: 0 }));
    for (const p of ambientParts) {
      if (p.kind !== "sand") continue;
      p.x += (p.vx * dt) / 1000;
      if (p.x > W + 160) { p.x = -160; p.y = Math.random() * H; }
      const g2 = ctx.createLinearGradient(p.x, 0, p.x + 150, 0);
      g2.addColorStop(0, "rgba(205,170,96,0)");
      g2.addColorStop(0.5, `rgba(205,170,96,${0.10 + p.seed * 0.08})`);
      g2.addColorStop(1, "rgba(205,170,96,0)");
      ctx.fillStyle = g2;
      ctx.fillRect(p.x, p.y, 150, 26 + p.seed * 30);
    }
  } else {
    // 晴/阴：2 朵缓移云影（柔和大椭圆，略压地面亮度）
    spawn("cloud", 2, () => ({ x: Math.random() * W, y: Math.random() * H * 0.5, vx: 7 + Math.random() * 6, vy: 0, kind: "cloud", seed: Math.random(), phase: 0 }));
    for (const p of ambientParts) {
      if (p.kind !== "cloud") continue;
      p.x += (p.vx * dt) / 1000;
      if (p.x > W + 180) { p.x = -180; p.y = Math.random() * H * 0.5; }
      ctx.fillStyle = "rgba(10,14,10,0.07)";
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 90 + p.seed * 60, 22 + p.seed * 12, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ---- 时段光影/色温 ----
  if (isDusk) { ctx.fillStyle = "rgba(255,150,60,0.08)"; ctx.fillRect(0, 0, W, H); }
  else if (isNight) { ctx.fillStyle = "rgba(20,30,70,0.16)"; ctx.fillRect(0, 0, W, H); }
  if (isNight || isDusk) {
    // 萤火
    spawn("fly", isNight ? 12 : 6, () => ({ x: Math.random() * W, y: H * 0.35 + Math.random() * H * 0.6, vx: (Math.random() - 0.5) * 14, vy: (Math.random() - 0.5) * 10, kind: "fly", seed: Math.random(), phase: Math.random() * 6.28 }));
    for (const p of ambientParts) {
      if (p.kind !== "fly") continue;
      p.phase += dt / 700;
      p.x += (p.vx * dt) / 1000; p.y += (p.vy * dt) / 1000;
      if (p.x < 0 || p.x > W) p.vx = -p.vx;
      if (p.y < H * 0.3 || p.y > H) p.vy = -p.vy;
      const a = 0.25 + Math.abs(Math.sin(p.phase)) * 0.55;
      ctx.fillStyle = `rgba(255,220,110,${a})`;
      ctx.fillRect(p.x, p.y, 1.6, 1.6);
    }
  }

  // ---- 小动物：夜/昏蝙蝠（乱轨迹）+ 白天鸟群编队横穿 ----
  if (isNight || isDusk) {
    spawn("bat", 3, () => ({ x: Math.random() * W, y: 40 + Math.random() * H * 0.4, vx: 40 + Math.random() * 50, vy: 0, kind: "bat", seed: Math.random(), phase: Math.random() * 6.28 }));
    for (const p of ambientParts) {
      if (p.kind !== "bat") continue;
      p.phase += dt / 220;
      p.x += (p.vx * dt) / 1000;
      p.y += (Math.sin(p.phase) * 26 * dt) / 1000;
      if (p.x > W + 20) { p.x = -20; p.y = 40 + Math.random() * H * 0.4; }
      const flap = Math.sin(p.phase * 3) * 3;
      ctx.strokeStyle = "rgba(15,12,16,0.8)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(p.x - 4, p.y - flap); ctx.lineTo(p.x, p.y); ctx.lineTo(p.x + 4, p.y - flap);
      ctx.stroke();
    }
  } else if (!isSand && !isRain) {
    if (now > ambientFlockNextAt) {
      ambientFlockNextAt = now + 18000 + Math.random() * 22000;
      const fy = 30 + Math.random() * H * 0.3;
      const dir = Math.random() < 0.5 ? 1 : -1;
      ambientFlock = Array.from({ length: 4 }, (_, i) => ({ x: dir > 0 ? -20 - i * 14 : W + 20 + i * 14, y: fy + (i % 2) * 7, vx: dir * (55 + Math.random() * 15), vy: 0, kind: "bird", seed: Math.random(), phase: Math.random() * 6.28 }));
    }
    for (const p of ambientFlock) {
      p.x += (p.vx * dt) / 1000;
      p.y += (Math.sin(now / 500 + p.phase) * 8 * dt) / 1000;
      const flap = Math.sin(now / 110 + p.phase * 5) * 2.4;
      ctx.strokeStyle = "rgba(28,26,30,0.7)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(p.x - 3.4, p.y - flap); ctx.lineTo(p.x, p.y); ctx.lineTo(p.x + 3.4, p.y - flap);
      ctx.stroke();
    }
    ambientFlock = ambientFlock.filter((p) => p.x > -60 && p.x < W + 60);
  }

  // 粒子池上限（性能护栏）
  if (ambientParts.length > 220) ambientParts = ambientParts.slice(-160);
}

function render() {
  const c = canvasEl.value;
  const s = state.value;
  if (!c || !s) return;
  const ctx = c.getContext("2d");
  if (!ctx) return;
  // ★ fix⑤：位图缓冲 = 逻辑尺寸 × k（k = 显示尺寸 × DPR / 逻辑尺寸）。
  //   逻辑坐标系保持原设计值，下面所有像素常量（头像 40px、字号、线宽）视觉大小
  //   完全不变，只是位图密度提到物理像素级 → 不再被浏览器放大搞糊。
  const k = renderScale.value > 0 ? renderScale.value : 1;
  const W = Math.round(c.width / k);
  const H = Math.round(c.height / k);
  ctx.setTransform(k, 0, 0, k, 0, 0);

  // ★ 车队开局遮罩期间：旧 fs 关卡还挂在 currentLevelName 上，若照常渲染会把
  //   toonflow-field-survival 的旧地图（大罗宗外门等）透在「正在生成路段」遮罩下。
  //   这里直接早退：全屏兜底天空 + 暗色地面，不渲染旧图块/实体。
  if (segLoading.value) {
    const SPLIT = Math.round(H * 0.5);
    ctx.clearRect(0, 0, W, H);
    drawSegmentSky(ctx, W, H, SPLIT, 0, 22);
    const g = ctx.createLinearGradient(0, SPLIT, 0, H);
    g.addColorStop(0, "#3a4230");
    g.addColorStop(1, "#20261a");
    ctx.fillStyle = g;
    ctx.fillRect(0, SPLIT, W, H - SPLIT);
    ctx.imageSmoothingEnabled = false;
    return;
  }
  // ★ 2026-11-22：全屏震动已移除——打击感改为「被打实体震动+闪烁」
  //   （drawEntity/drawMonster 按 hitFlashMs 抖动+闪透明度，见 hitShakeOffset/hitFlashAlpha）

  /* ============================================================
     相机数学（来自 map_config.json + zoom 系统）
       view_radius_m = def_view_max * (default_zoom / zoom)
       在 zoom=20 时，看到 ±15 米（30×30）窗口
       玩家坐标 → 屏幕坐标：pixel = (entity.x - player.x) * ppm + W/2
       使用 ctx.transform 把世界米坐标自动投影为屏幕像素
     ============================================================ */
  const ts = terrainScale.value;
  const pp = playerPos.value;
  const [vw, vh] = ts.viewSizeMeters(zoom.value);
  // pixel-per-meter：纵向按 DEPTH 做视角压缩（DEPTH=1 即等距俯视）
  const ppm_x = W / vw;
  const ppm_y = H / (vh * DEPTH);
  // ★ v4：取整为"每米整数像素"——地块 / 精灵都落在整数像素边界上，
  //   避免非整数缩放带来的接缝、摩尔纹与逐像素游动（世界格与地表格严格对齐）。
  // ★ v5：改为「覆盖式」取较大比值（对应 Rotten-Soup 的 stage 缩放基准 px/米），
  //   保证 1 格 = 1 米 = 整数像素时精灵与图块 1:1 贴图（默认 zoom=20 → 32px，
  //   与 Rotten-Soup tileSize=32 一致）；若取 min 会得到 20px，
  //   画布两侧多出 9m 无实体区域且图块被 0.625 非整数缩小，产生新接缝。
  // ★ 车队路段（横板卷轴）：sx = zoom 缩放值（10~30 px/米）——
  //   ★ 2026-12-05 起随缩放联动：调 +/- 时地图与上半屏背景图一起缩放
  //   （此前固定 22px/米，zoom 在路段模式只改 HUD 数字不改画面）
  const segMode = isSegmentLevel(currentLevelName.value);
  const SPLIT_Y = segMode ? Math.round(H * 0.5) : 0;   // 地平线：背景图（上）/ 地图（下）分界
  const sx = segMode ? Math.max(4, Math.round(zoom.value)) : Math.max(4, Math.round(Math.max(ppm_x, ppm_y)));
  const sy = sx;

  // ★ 动态同步 ready 状态（data URL 图片解码完成时）
  for (const sheet of [SHEET_TILESET, SHEET_PLAYER, SHEET_ALLY, SHEET_ENEMY_CHAR]) {
    if (!sheet.ready && sheet.img.complete && sheet.img.naturalWidth > 0) {
      sheet.ready = true;
    }
  }

  ctx.clearRect(0, 0, W, H);

  // ★ 地图边界（米）：Tiled 城镇图按实际尺寸；老 fallback 图保持 ±1500
  const cfgMap = mapCfg.value;
  const mapMinX = cfgMap ? -cfgMap.size[0] / 2 : -1500;
  const mapMaxX = cfgMap ? cfgMap.size[0] / 2 : 1500;
  const mapMinY = cfgMap ? -cfgMap.size[1] / 2 : -1500;
  const mapMaxY = cfgMap ? cfgMap.size[1] / 2 : 1500;

  // ★ 地图 zones（map-gener agent 产出 + mulberryTown.json 静态数据）：
  // 不同 kind 不同色调椭圆区域。画在相机变换内。
  // ★ v4：新增区域 kind 配色（城镇安全区 + 6 个野区；旧 kind 保留兼容）
  const kindColors: Record<string, string> = {
    safe: "rgba(94, 210, 138, .18)",
    danger: "rgba(255, 80, 80, .18)",
    loot: "rgba(224, 178, 74, .2)",
    quest: "rgba(110, 168, 254, .18)",
    forest: "rgba(94, 178, 106, .14)",
    shore: "rgba(96, 176, 196, .14)",
    mine: "rgba(178, 150, 96, .14)",
    ruin: "rgba(168, 132, 168, .14)",
    marsh: "rgba(110, 156, 128, .14)",
    wild: "rgba(196, 156, 96, .14)",
  };
  const allZones = resolvedZones();

  /* ============================================================
     关键修复：放弃 ctx.scale 世界变换，全部改用屏幕像素空间画
     每个 item 自己算 worldToScreen(mx, mz) → 屏幕 (px, py)
     sprite 尺寸常量保持「像素」单位（不会再被 sx 缩放成几十米）
     ============================================================ */
  const wx2px = (mx: number) => (mx - pp.x) * sx + W / 2;       // 世界米 X → 屏幕像素 X
  // ★ 路段纵向滚动相机（2026-12-05）：纵向 px/米 vs = max(sx, 铺满比)；可视行数 viewRows；
  //   camTop = 玩家 z − 半屏 夹在 [-6, 10-viewRows] —— 放大到地图纵向超出下半屏时，
  //   玩家走近显示区上/下缘画面即滚动露出未显示行；拉远装得下时 viewRows=16、camTop=-6，与旧固定映射逐像素一致
  const segVertScale = segMode ? Math.max(sx, (H - SPLIT_Y) / 16) : 0;
  const segViewRows = segMode ? (H - SPLIT_Y) / segVertScale : 0;
  const segCamTop = segMode
    ? Math.min(Math.max((pp?.y ?? 0) - segViewRows / 2, -6), 10 - segViewRows)
    : 0;
  const wz2py = segMode
    ? (mz: number) => SPLIT_Y + (mz - segCamTop) * segVertScale
    : (mz: number) => (mz - pp.y) * sx * DEPTH + H / 2;         // 世界米 Z → 屏幕像素 Y（带 2.5D 压缩）
  const m2px = (m: number) => m * sx;                           // 任意米数 → 屏幕像素

  /* ============ 地面渲染（两条路径）============
     A) Tiled 城镇图（mulberryTown）：整图已烘焙（mapBake），每帧 1 次 drawImage —— 流畅的关键
     B) 无 Tiled 原始数据（fallback 图）：噪声地表平铺（地图边界外纯黑） */
  const tiledRaw = getTiledRaw();
  ensureSampleTileset(tiledRaw);                       // 插画切片样例：确保专属图集在加载
  const baked = (tiledRaw && SHEET_TILESET.ready)
    ? bakeTiledMap(tiledRaw as any, currentLevelName.value, sampleTilesetFor(tiledRaw) ?? SHEET_TILESET.img)
    : null;

  // ★ 车队路段：先画上半屏背景图（地平线以上），下半屏由下方烘焙图块路径接管
  if (segMode) drawSegmentSky(ctx, W, H, SPLIT_Y, pp?.x ?? 0, sx);
  // ★ 地形复杂化·背景动感层（2026-12-10）：云雾/雨雪/沙暴/光影/萤火/蝙蝠/小鸟（按天气时段）
  if (segMode) drawSegmentAmbient(ctx, W, H, performance.now());

  // ★ M2（2026-12-06）：覆盖切换交叉淡化——淡化窗口内旧烘焙图满 alpha 垫底、新烘焙图按进度叠上
  const drawSegBaked = (bk: any, alpha: number) => {
    const bs = sx / bk.meterToBakePx;
    const bw = bk.canvas.width * bs;
    const srcY = ((segCamTop + 10) / bk.rows) * bk.canvas.height;
    const srcH = (segViewRows / bk.rows) * bk.canvas.height;
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = alpha;
    const period = Math.max(1, bw);
    let x0 = wx2px(-bk.cols / 2);
    while (x0 > 0) x0 -= period;   // 向左补到覆盖画布左缘
    let ti = 0;
    while (x0 < W) {
      if (ti % 2 === 0) {
        ctx.drawImage(bk.canvas, 0, srcY, bk.canvas.width, srcH, x0, SPLIT_Y, bw, H - SPLIT_Y);
      } else {
        ctx.save();
        ctx.translate(x0 + bw, SPLIT_Y);
        ctx.scale(-1, 1);
        ctx.drawImage(bk.canvas, 0, srcY, bk.canvas.width, srcH, 0, 0, bw, H - SPLIT_Y);
        ctx.restore();
      }
      x0 += bw; ti++;
    }
    ctx.globalAlpha = 1;
  };

  if (baked) {
    // A) 烘焙图贴屏：世界米 → 烘焙像素（地图中心 = 烘焙图中心）
    const bakeScale = sx / baked.meterToBakePx;            // 屏幕px / 烘焙px
    const bakeW = baked.canvas.width * bakeScale;
    const bakeH = baked.canvas.height * bakeScale;
    const mapOriginPx = wx2px(-baked.cols / 2);            // 地图左上角世界坐标 → 屏幕
    if (segMode) {
      // ★ 路段：地图可视行窗口裁出贴进下半屏（纵向滚动相机：源窗口 [camTop+10, +viewRows) 行，
      //   行 4 = 世界 z=-6 ↔ 烘焙行号 = z+10；行 0~3 天空带不画），横向镜像平铺补满画布宽。
      const ft = segFadePrev?.canvas ? Math.min(1, (performance.now() - segFadeT0) / 300) : 1;
      if (segFadePrev?.canvas && ft < 1) drawSegBaked(segFadePrev, 1);
      drawSegBaked(baked, ft);
      if (ft >= 1) segFadePrev = null;
    } else {
      const mapOriginPy = wz2py(-baked.rows / 2);
      ctx.imageSmoothingEnabled = false;                      // 像素风禁插值
      ctx.drawImage(baked.canvas, mapOriginPx, mapOriginPy, bakeW, bakeH);
    }
  } else if (SHEET_TILESET.ready) {
    // B) 噪声地表平铺（fallback）——路段模式只铺下半屏（上半屏是背景图）
    if (segMode) { ctx.save(); ctx.beginPath(); ctx.rect(0, SPLIT_Y, W, H - SPLIT_Y); ctx.clip(); }
    const cellPx = Math.max(4, Math.round(GROUND_CELL_M * sx));
    const minWX = (pp?.x ?? 0) - W / (2 * sx);
    const minWZ = (pp?.y ?? 0) - H / (2 * sx);
    const gx0 = Math.floor(minWX / GROUND_CELL_M);
    const gz0 = Math.floor(minWZ / GROUND_CELL_M);
    const originX = Math.round((gx0 * GROUND_CELL_M - minWX) * sx);
    const originZ = Math.round((gz0 * GROUND_CELL_M - minWZ) * sx);
    const nx = Math.ceil(W / cellPx) + 2;
    const nz = Math.ceil(H / cellPx) + 2;
    for (let j = 0; j < nz; j++) {
      const gzj = gz0 + j;
      const ty = originZ + j * cellPx;
      for (let i = 0; i < nx; i++) {
        const gx = gx0 + i;
        const wx = gx * GROUND_CELL_M;
        const wz = gzj * GROUND_CELL_M;
        if (wx < mapMinX - 1 || wx > mapMaxX || wz < mapMinY - 1 || wz > mapMaxY) continue;
        drawTile(ctx, groundTileAtFast(gx, gzj), originX + i * cellPx, ty, cellPx, cellPx);
      }
    }
  } else {
    // 兜底渐变（暗泥土色，Rotten-Soup 风格）——路段模式只铺下半屏
    if (segMode) { ctx.save(); ctx.beginPath(); ctx.rect(0, SPLIT_Y, W, H - SPLIT_Y); ctx.clip(); }
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#3a2418");
    g.addColorStop(1, "#1a1208");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    if (segMode) ctx.restore();
  }
  if (segMode && !baked && SHEET_TILESET.ready) ctx.restore();

  // —— 已破坏障碍留痕：地面基底盖住原切片 + 固定碎屑/裂纹（种子=格索引，帧间稳定）——
  if (walkGrid && brokenCells.size > 0) {
    drawBrokenOverlay(ctx, walkGrid, brokenCells, wx2px, wz2py, sx, DEPTH, baked?.fallbackColor);
  }

  // —— zones（米 → 像素）——
  allZones.forEach((z) => {
    const zx_px = wx2px(z.x);
    const zy_px = wz2py(z.y);
    const r_px  = m2px(z.r);
    const ry_px  = r_px;   // ★ v4：DEPTH=1 → 正圆，不再纵向压扁
    ctx.save();
    ctx.fillStyle = kindColors[(z as any).kind] || "rgba(255,255,255,.06)";
    ctx.strokeStyle = "rgba(255,255,255,.25)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(zx_px, zy_px, r_px, ry_px, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.7)";
    ctx.font = "bold 12px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(z.name, zx_px, zy_px - 4);
    ctx.restore();
  });

  // ★ v4：城镇（安全区）建筑 —— 由宿主 state.town.buildings 驱动
  //   w/h 现在是瓦片数（与 Rotten-Soup mulberryTown.json 同构），
  //   按 Dawnlike tileset 真实像素平铺绘制：屋顶 + 墙体 + 门 / 窗 + 地面。
  const townExtra = (s as unknown as {
    town?: { name?: string; x?: number; y?: number; r?: number; buildings?: Array<{ id: string; kind?: string; name?: string; x: number; y: number; w: number; h: number }> };
  }).town;
  if (townExtra && Array.isArray(townExtra.buildings) && townExtra.buildings.length) {
    // 远景：缩放过小（< 8 px / tile）时只画一个色块 + 名字，避免 4x4 像素的屋顶拼出来全是噪点
    const lowDetail = sx < 8;
    if (lowDetail) {
      const blockColor: Record<string, string> = {
        inn:   "#7c4b3a",
        shop:  "#5c5340",
        house: "#6b4a3a",
        well:  "#3f4a52",
      };
      townExtra.buildings.forEach((b) => {
        const bxx = wx2px(b.x);
        const byy = wz2py(b.y);
        const bw = Math.max(4, m2px(b.w));
        const bh = Math.max(4, m2px(b.h));
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = "#000";
        ctx.fillRect(bxx - bw / 2 + 2, byy - bh / 2 + 3, bw, bh);
        ctx.globalAlpha = 1;
        ctx.fillStyle = blockColor[b.kind || "house"] || blockColor.house;
        ctx.fillRect(bxx - bw / 2, byy - bh / 2, bw, bh);
        ctx.strokeStyle = "rgba(20,14,8,.6)";
        ctx.lineWidth = 1;
        ctx.strokeRect(bxx - bw / 2, byy - bh / 2, bw, bh);
        ctx.restore();
      });
    } else if (SHEET_TILESET.ready) {
      // tileset 已就绪 → 用真实像素艺术（与 Rotten-Soup mulberryTown.json 同构）
      townExtra.buildings.forEach((b) => drawTownBuildingTiles(ctx, b, sx, wx2px, wz2py));
    } else {
      // 兜底：tileset 未就绪时的纯色块（与旧版一致）
      const blockColor: Record<string, string> = {
        inn:   "#7c4b3a",
        shop:  "#5c5340",
        house: "#6b4a3a",
        well:  "#3f4a52",
      };
      townExtra.buildings.forEach((b) => {
        const bxx = wx2px(b.x);
        const byy = wz2py(b.y);
        const bw = Math.max(4, m2px(b.w));
        const bh = Math.max(4, m2px(b.h));
        const fill = blockColor[b.kind || "house"] || blockColor.house;
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = "#000";
        ctx.fillRect(bxx - bw / 2 + 2, byy - bh / 2 + 3, bw, bh);
        ctx.globalAlpha = 1;
        ctx.fillStyle = fill;
        ctx.fillRect(bxx - bw / 2, byy - bh / 2, bw, bh);
        ctx.strokeStyle = "rgba(20,14,8,.85)";
        ctx.lineWidth = 1;
        ctx.strokeRect(bxx - bw / 2, byy - bh / 2, bw, bh);
        ctx.restore();
      });
    }
    // 建筑名（任意缩放都画，缩放过小时省略字体）
    if (sx >= 8) {
      townExtra.buildings.forEach((b) => {
        const bxx = wx2px(b.x);
        const byy = wz2py(b.y);
        const bw = Math.max(4, m2px(b.w));
        const bh = Math.max(4, m2px(b.h));
        ctx.save();
        ctx.fillStyle = "rgba(255,246,214,.92)";
        ctx.font = `bold ${Math.max(9, Math.min(13, Math.round(sx * 0.55)))}px 'Microsoft YaHei', sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(b.name || "", bxx, byy - bh / 2 - 4);
        ctx.restore();
      });
    }
  }

  // —— 土路（道路网络）——
  //   ★ 整段禁用：用户反馈十字土块（tile 7765）影响视觉；
  //     实际城镇/野外地图有完整的 Tiled tilelayer + decorations.fence，
  //     不需要再额外画"水平 y=0 / 垂直 x=0"的道路网络。
  if (false && SHEET_TILESET.ready) {
    const isOutdoorMap = (currentLevelName.value || "").match(/Town|Forest|Graveyard|Overworld/i);
    if (isOutdoorMap) {
      const roadW = Math.max(1, Math.round(1.5 * sx));
      // 水平路
      ctx.save();
      for (let x = -30; x <= 30; x++) {
        const pxr = wx2px(x);
        drawTile(ctx, 7765, pxr, wz2py(0) - roadW / 2, sx, roadW);
      }
      // 垂直路
      for (let z = -30; z <= 30; z++) {
        const pyr = wz2py(z);
        drawTile(ctx, 7765, wx2px(0) - roadW / 2, pyr, roadW, sx);
      }
      ctx.restore();
    }
  }

  // —— 装饰物（树/枯树/灌木/蘑菇/花/水/石/药水，按像素尺寸）——
  // ★ 视野过滤：只渲染屏幕可见范围附近的装饰（mulberry 后总量 4369+，否则每帧遍历爆卡）
  const viewRadiusX_m = vw / 2 + 4;  // 米
  const viewRadiusY_m = vh / 2 + 4;
  const pxCenter = pp?.x ?? 0;
  const pyCenter = pp?.y ?? 0;
  // ★ 按区域加载 + 视野渲染：只遍历当前 loaded_chunks 内的装饰（mulberry 4369 → 当前 ~几十）
  //   双层循环：chunk × 装饰，每层都做距离粗筛
  if (chunkSystem) {
    for (const chunkKey of chunkSystem.loaded_chunks) {
      const chunkDecs = decorationsByChunk.get(chunkKey);
      if (!chunkDecs) continue;
      for (const dec of chunkDecs) {
        if (segMode && (dec as any).kind === "portal") continue;   // 路段 portal 走下方常显层，防重画
        if (Math.abs(dec.x - pxCenter) > viewRadiusX_m) continue;
        if (Math.abs(dec.y - pyCenter) > viewRadiusY_m) continue;
        renderOneDecoration(ctx, dec, wx2px(dec.x), wz2py(dec.y), sx);
      }
    }
  } else {
    // 兜底：chunkSystem 未初始化时退化为遍历全量
    for (const dec of mapDecorations.value) {
      if (segMode && (dec as any).kind === "portal") continue;     // 同上
      if (Math.abs(dec.x - pxCenter) > viewRadiusX_m) continue;
      if (Math.abs(dec.y - pyCenter) > viewRadiusY_m) continue;
      renderOneDecoration(ctx, dec, wx2px(dec.x), wz2py(dec.y), sx);
    }
  }

  // ★ 路口感应圈常显（2026-12-10 用户要求「加载地图后加载感应圈」）：
  //   进段即把本段全部路口（返回门 + 岔路门）画出来，不等玩家走近——
  //   视野内的画完整感应圈（红圈+脉冲箭头+目的地名，同 renderOneDecoration 画法）；
  //   视野外的钉在对应侧屏幕边缘：红圈 + 指向箭头 + 目的地名 + 距离(m)。
  //   之前「路口经常没出来」= 装饰按 chunk/视野过滤，门在两端 70+ 米外被整个跳过。
  if (segMode) {
    const segPortals = ((mapCfg.value?.decorations || []) as any[]).filter((d) => d.kind === "portal");
    // 调试探针（同 __segImageState 风格）：hidden tab 无法截图取证时由此确认常显层在跑
    (window as any).__portalProbe = {
      n: segPortals.length,
      px: segPortals.map((p) => Math.round(wx2px(p.x))),
      t: Date.now(),
    };
    for (const p of segPortals) {
      const pxp = wx2px(p.x);
      const pyp = wz2py(p.y);
      if (pxp > -40 && pxp < W + 40 && pyp > -40 && pyp < H + 40) {
        renderOneDecoration(ctx, p, pxp, pyp, sx);
        continue;
      }
      const toLeft = pxp < 0;
      const ex = toLeft ? 30 : W - 30;
      const ey = Math.max(96, Math.min(H - 60, pyp));
      const dist = Math.round(Math.hypot(p.x - (pp?.x ?? 0), p.y - (pp?.y ?? 0)));
      const rawLb = String((p as any).label || p.name || "出口");
      const lbRef = parseSegmentLevel(String((p as any).name || ""));
      const curLb = parseSegmentLevel(String(currentLevelName.value));
      // ★ 向后进入的段（segBackwardSegs）：目标=当前段+1 的**主门**（variant 0）就是
      //   玩家来时的路 → 显示「← 返回上一段路」（同左端返回门语义）；变体门仍显地名。
      const isWayBackLb = segBackwardSegs.has(String(currentLevelName.value))
        && !!lbRef && !!curLb && lbRef.seg === curLb.seg + 1 && !lbRef.variant;
      const lb = isWayBackLb
        ? "← 返回上一段路"
        : (/返回|上一个|下一/.test(rawLb) || !lbRef
          ? rawLb
          : `通往路段${lbRef.seg}${lbRef.variant ? "·" + lbRef.variant : ""} · ${rawLb}`);
      ctx.save();
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = "rgba(255,51,51,.26)";
      ctx.strokeStyle = "#ff4444";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ex, ey, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const dir = toLeft ? -1 : 1;
      ctx.fillStyle = "#ff5555";
      ctx.beginPath();
      ctx.moveTo(ex + dir * 17, ey);
      ctx.lineTo(ex + dir * 7, ey - 6);
      ctx.lineTo(ex + dir * 7, ey + 6);
      ctx.closePath();
      ctx.fill();
      ctx.textAlign = "center";
      ctx.font = "bold 11px 'Microsoft YaHei', sans-serif";
      ctx.fillStyle = "rgba(0,0,0,.8)";
      ctx.fillText(lb, ex + 1, ey + 27 + 1);
      ctx.fillStyle = "#ffb3b3";
      ctx.fillText(lb, ex, ey + 27);
      ctx.font = "10px 'Microsoft YaHei', sans-serif";
      ctx.fillStyle = "rgba(0,0,0,.8)";
      ctx.fillText(dist + "m", ex + 1, ey + 40 + 1);
      ctx.fillStyle = "var(--cd-gold-hi)";
      ctx.fillText(dist + "m", ex, ey + 40);
      ctx.restore();
    }
  }

  // —— 宝箱（像素尺寸 32×34）——
  s.chests.forEach((ch) => {
    const dh = Math.round(1.10 * sx), dw = Math.round(1.15 * sx);
    const cx = wx2px(ch.x);
    const cy = wz2py(ch.y);
    ctx.save();
    if (ch.opened) ctx.globalAlpha = 0.55;
    if (SHEET_TILESET.ready) {
      drawTile(ctx, ch.opened ? TILE_CHEST_OPEN_ID : TILE_CHEST_ID, cx - dw / 2, cy - dh + 4, dw, dh);
    } else {
      ctx.fillStyle = ch.opened ? "rgba(160,150,120,.5)" : "#e0b24a";
      ctx.strokeStyle = "rgba(0,0,0,.5)";
      ctx.lineWidth = 2;
      ctx.fillRect(cx - 14, cy - 14, 28, 22);
      ctx.strokeRect(cx - 14, cy - 14, 28, 22);
    }
    ctx.restore();
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,.7)";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(ch.opened ? "空" : "宝箱", cx, cy - 20);
    ctx.restore();
  });

  // —— 血瓶（像素尺寸 16×24）——
  s.potions.forEach((p) => {
    const dh = Math.round(0.90 * sx), dw = Math.round(0.60 * sx);
    const cx = wx2px(p.x);
    const cy = wz2py(p.y);
    if (SHEET_TILESET.ready) {
      drawTile(ctx, TILE_POTION_ID, cx - dw / 2, cy - dh + 4, dw, dh);
    } else {
      ctx.save();
      ctx.fillStyle = "#ff5d7a";
      ctx.strokeStyle = "rgba(0,0,0,.45)";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.fillStyle = "#fff";
    ctx.font = "bold 14px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("+", cx, cy + 4);
    ctx.restore();
  });

  // ============================================================
  // ★ 战争迷雾（对齐 Rotten-Soup 的 Tile.visible() + ROT.FOV）
  //   画在地形/区域/装饰之上、实体之下：
  //     · 未探索 → 全黑；已探索但当前不可见 → 半透明暗纱；可见 → 透明
  //     · 实体层在其上，且"不可见格的实体"在下面被跳过 → 看不到墙后的怪
  //   性能：迷雾位图（1 像素 = 1 格）在 FOV 变化时才重绘，
  //         本帧只有 1 次 drawImage（与 mapBake 同思路）。
  // ============================================================
  if (fogEnabled.value && fogCanvas && walkGrid && fogVisible) {
    const fogOriginPx = wx2px(-walkGrid.cols / 2);
    const fogOriginPy = wz2py(-walkGrid.rows / 2);
    const fogW = walkGrid.cols * sx;
    const fogH = walkGrid.rows * sx * DEPTH;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(fogCanvas, fogOriginPx, fogOriginPy, fogW, fogH);
    ctx.restore();
  }

  // —— ★ V2（2026-11-13）攻击范围指示区层（在迷雾之后、实体之前）——
  //   circle=粉红圆形 / cone=粉红扇形。是**地面投影**，画在实体之下 →
  //   不能盖住怪和玩家（否则看起来像角色被染色）。
  // ★ 2026-12-13：本地按 expireAt 剔除已到期指示区（tick 停时也按时消失）
  drawRangeIndicatorLayer(ctx, [...aliveFx((s as any).rangeIndicators as any, Date.now()), ...localRangeInd.value], wx2px, wz2py, sx,
    (typeof performance !== "undefined" ? performance.now() : Date.now()));

  // —— ★ 路段出生点安全区圈（2026-12-22）：地面投影，实体之下——
  //   开关关 / 非路段 = 不画（segmentSpawnSafeZones 自带门控）；所见即宿主守卫的实际范围
  drawSafeZoneLayer(ctx, wx2px, wz2py, m2px);

  // —— 实体（按 y 排序做前后遮挡，sprite 像素尺寸直接 draw）——
  //   ★ 血条缓冲先清空：实体绘制阶段只 recordHpBar() 记位置，
  //     真正绘制在 VFX 层之后（drawHpBarsOverlay）→ 特效不再遮住血条。
  hpBarBuffer = [];
  // ★ V2：头顶徽章锚点缓冲同样先清空（实体阶段只 recordHeadBadge 记位置）
  resetHeadStatusLayer();
  const roleIds = new Set(s.roles.map((r) => r.id));
  const _nowMs = (typeof performance !== "undefined" ? performance.now() : Date.now());
  const dtSec = Math.max(0.001, Math.min(0.1, lastRenderAt ? (_nowMs - lastRenderAt) / 1000 : 0.016));
  lastRenderAt = _nowMs;
  decayLocalPrediction(dtSec);   // ★ 乐观释放：本地旁路条目帧衰减（服务端 push 交接前由本地驱动生命周期）
  const aliveIds = new Set<string>();
  s.entities.forEach((e) => { if (e.alive !== false) aliveIds.add(e.id); });
  Array.from(displayPos.keys()).forEach((id) => { if (!aliveIds.has(id)) displayPos.delete(id); });
  [...s.entities]
    .filter((e) => e.alive !== false || (e as any).deathMs > 0)   // deathMs>0 时 alive=false 也渲染（死亡淡出）
    // ★ 迷雾过滤：玩家永远可见；载具永远可见（V2 2026-12-09 修复「召唤后看不见载具」：
    //   落点即使被 snap 进不可见格，载具作为玩家召唤物也不该被迷雾吞）；其余单位只在"当前可见格"上才画
    //   （躲进墙后 / 视野外的怪不应该被看到，否则迷雾只是装饰）
    // ★ 2026-12-12：近身敌人一律显形（迷雾外但够得着玩家的敌人不能隐身打人）
    .filter(
      (e) =>
        e.side === "player" ||
        (e.side as string) === "vehicle" ||
        isVisibleAt(e.x, e.y) ||
        isNearPlayerEnemy(e, s.entities as any[]),
    )
    .map((e) => {
      const d = e.side === "player" ? { x: e.x, y: e.y } : entityDisplayPos(e, dtSec);
      return { e, drawX: d.x, drawY: d.y };
    })
    .sort((a, b) => a.drawY - b.drawY)
    .forEach(({ e, drawX, drawY }) => {
      const ex = wx2px(drawX);
      const ey = wz2py(drawY);
      // ★ 跳跃（2026-12-12）：玩家当前抛物线抬升（米→像素）挂实体临时字段，drawEntity 消费
      //   （sprite 上移 + 影子缩淡）；非玩家实体清零防残留。
      if (e.side === "player") {
        const _ppm = isSegmentLevel(currentLevelName.value) ? Math.max(sx, 26) : sx;
        (e as any)._jumpLiftPx = jumpLiftM(_nowMs) * _ppm;
      } else {
        (e as any)._jumpLiftPx = 0;
      }
      // ★ 迷雾外但近身的敌人：半透明显形（保留迷雾观感，同时让玩家看清是谁在打）
      const fogHidden = !(e.side === "player" || (e.side as string) === "vehicle" || isVisibleAt(e.x, e.y));
      if (fogHidden) { ctx.save(); ctx.globalAlpha = 0.55; }
      if (e.side === "enemy" && !roleIds.has(e.id)) {
        drawMonster(ctx, e, ex, ey, segMode ? Math.max(sx, 26) : sx);
        // ★ 方案一：攻击范围提示环——怪物脚下画射程圆（红=玩家够得着，灰=太远）
        const me = s.entities.find((p) => p.side === "player");
        if (me) {
          const d2m = Math.hypot(e.x - me.x, e.y - me.y);
          const inRange = d2m < 4.5;  // 4.5m = 玩家技能射程（含余量）
          ctx.save();
          ctx.strokeStyle = inRange ? "rgba(255, 60, 60, 0.6)" : "rgba(150, 150, 150, 0.35)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash(inRange ? [] : [4, 4]);
          ctx.beginPath();
          ctx.arc(ex, ey + 4, 4.5 * sx, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      } else {
        // ★ 车队路段：镜头窗口大（52m 宽）→ sx≈14，1 格精灵只有 14px，被头像圈完全盖住。
        //   实体按 ≥26px/米 出图，保证 1 格精灵 ≥26px、清楚可见（阴影/血条随 dw 同步变大）。
        drawEntity(ctx, e, getEntityAvatar(e), ex, ey, isSegmentLevel(currentLevelName.value) ? Math.max(sx, 26) : sx);
      }
      if (fogHidden) ctx.restore();
    });

  // —— VFX 粒子层（在飘字之前、实体之后）——
  // ★ 2026-12-13：本地按 expireAt 剔除已到期特效（tick 停时也按时消失）
  drawVfxLayer(ctx, [...aliveFx(s.vfx as any, Date.now()), ...localVfx.value], wx2px, wz2py);

  // —— ★ 血条补画层（在 VFX 之后）——保证打击特效下也能看清血量 ——
  drawHpBarsOverlay(ctx);

  // —— ★ V2（2026-11-13）头顶状态徽章层（在血条之后）——
  //   仇恨感叹号 / 受击血滴+圆圈 / buff 血滴+圆圈。
  //   位置在特效与血条之后 → 不会被打击特效盖住。
  drawHeadStatusLayer(ctx, _nowMs);

  // —— ★ 点击寻路可视化：A* 路径虚线 + 目标标记 + 点击涟漪 ——
  drawClickFxLayer(ctx, wx2px, wz2py, sx);

  // —— ★ 任务目的地图标：旗帜 + 名字 + 判定范围圈（走近点亮）——
  drawQuestDestLayer(ctx, wx2px, wz2py, m2px);

  // ★ 方案一：自动逼近目标高亮（玩家正在走过去时，怪物脚下画脉冲红圈）
  const aaTarget = autoApproachTarget.value;
  if (aaTarget) {
    const aaEnt = s.entities.find((e) => e.id === aaTarget.id);
    if (aaEnt) {
      const ax = wx2px(aaEnt.x);
      const ay = wz2py(aaEnt.y);
      const pulse = 0.6 + 0.4 * Math.sin(_animTick * 0.15);  // 脉冲呼吸
      ctx.save();
      ctx.strokeStyle = `rgba(255, 80, 80, ${pulse})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ax, ay + 4, 14 + pulse * 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // —— 飘字（屏幕像素）——
  // ★ V2_2 验收修复（2026-11-14）：R2/R3「扣血值」用户实测看不到。两层根因：
  //   ① 调用点的 y 偏移是**米级**（damage: target.y - 24 等）——历史写法按「像素」
  //     直觉，但 wz2py 按 1m=sx(≈20px) 转换 → 飘字画在实体头顶上方 480px，飞出
  //     可视区（canvas 像素统计红字确实画了，就是画在屏幕外）；
  //   ② 14px 字在高分画布战斗特效中太小。
  //   修复：渲染时按 floater.x 找同列实体锚定（画在其头顶上方固定 46px，多条
  //   按 bornTick 错层），找不到实体才退回原转换并钳到画布内；字号分级加大。
  // ★ 2026-12-13：本地按 expireAt 剔除已到期飘字
  [...aliveFx(s.floaters as any, Date.now()), ...localFloaters.value].forEach((f) => {
    const fx = wx2px(f.x);
    let anchor: Entity | undefined;
    let anchorDist = Infinity;
    for (const e of s.entities || []) {
      if (Math.abs(e.x - f.x) > 0.8) continue;
      const dy = Math.abs(e.y - f.y);
      if (dy < anchorDist) { anchorDist = dy; anchor = e; }
    }
    let fy: number;
    if (anchor && anchorDist < 40) {
      fy = wz2py(anchor.y) - 46;
    } else {
      fy = wz2py(f.y);
      fy = Math.max(70, Math.min(H - 90, fy));
    }
    ctx.save();
    // ★ 按 kind/color 决定颜色（飘字颜色不再是统一白字）
    const fill = f.color || "#fff";
    const isDmg = f.kind === "damage";
    const size = isDmg ? 22 : f.kind === "heal_hp" || f.kind === "heal_mp" ? 18 : 16;
    ctx.globalAlpha = Math.min(1, f.life / 12);
    ctx.fillStyle = fill;
    ctx.strokeStyle = "rgba(0,0,0,.75)";
    ctx.lineWidth = 4;
    ctx.shadowColor = "rgba(0,0,0,.55)";
    ctx.shadowBlur = 4;
    ctx.font = `bold ${size}px 'Microsoft YaHei', sans-serif`;
    ctx.textAlign = "center";
    ctx.strokeText(f.text, fx, fy);
    ctx.fillText(f.text, fx, fy);
    ctx.restore();
  });

  // —— Debug 高亮（屏幕像素）——
  if (selectedEntityId.value) {
    const sel = s.entities.find((e) => e.id === selectedEntityId.value);
    if (sel) {
      const sxsel = wx2px(sel.x);
      const sysel = wz2py(sel.y);
      ctx.save();
      ctx.strokeStyle = "var(--cd-gold-hi)";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(sxsel - 28, sysel - 56, 56, 64);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(216,195,154,0.9)";
      ctx.fillRect(sxsel - 28, sysel - 76, 56, 16);
      ctx.fillStyle = "var(--cd-panel)";
      ctx.font = "bold 10px monospace";
      ctx.textAlign = "center";
      ctx.fillText(sel.id, sxsel, sysel - 64);
      ctx.restore();
    }
  }

  // —— ★ 「到达」浮动按钮：把 DOM 按钮摆到目的地的 canvas 坐标上（每帧同步）——
  //   scale：render() 的逻辑像素 → CSS 像素；ox/oy：canvas 在 .stage-rotate 内的偏移
  //   （.stage-rotate 是 position:absolute 的定位祖先，且 canvas 是 flex 居中，可能有黑边偏移）
  syncQuestArriveBtnPos(wx2px, wz2py, {
    scale: (c.clientWidth || c.width) / (W || 1),
    ox: c.offsetLeft || 0,
    oy: c.offsetTop || 0,
    vw: c.clientWidth || c.width,
    vh: c.clientHeight || c.height,
  });
}

/** 把「到达」浮动按钮的 DOM 位置同步到目的地屏幕坐标（canvas 逻辑像素 → CSS 像素）。 */
function syncQuestArriveBtnPos(
  wx2px: (mx: number) => number,
  wz2py: (mz: number) => number,
  cv: { scale: number; ox: number; oy: number; vw: number; vh: number },
): void {
  const el = questArriveBtnEl.value;
  const btn = questArriveBtn.value;
  if (!el || !btn) return;
  const px = cv.ox + wx2px(btn.x) * cv.scale;
  const py = cv.oy + wz2py(btn.y) * cv.scale;
  el.style.left = `${px.toFixed(1)}px`;
  el.style.top = `${py.toFixed(1)}px`;
  // 走出画面就隐藏（避免按钮卡在边缘外）
  const off = px < -40 || py < -40 || px > cv.vw + 40 || py > cv.vh + 40;
  el.style.opacity = off ? "0" : "1";
  el.style.pointerEvents = off ? "none" : "auto";
}

/**
 * 装饰层 NPC 绘制：gid 贴图 + 2 帧 walk + wanders 游走。
 * 仅在「实体层未接管该 NPC」（未生成 mapnpc_<id> 实体）时由装饰层调用：
 *   - 纯环境 NPC（农场的牛等无名动物）：永远走这里，只有贴图没有名字；
 *   - 可交互 NPC 距玩家 >50m 尚未注入实体时：也走这里，走近后切换到实体层渲染。
 */
function drawNpcDecoration(ctx: CanvasRenderingContext2D, dec: Decoration, px: number, py: number, sx: number): void {
  const baseTile = dec.variant && dec.variant > 0 ? dec.variant : 4695; // 兜底 = 默认村民第一帧
  // ★ 静物（家具/床，inanimate）：钉死本体贴图，不做两帧走路动画（+8 兜底会抽到别的图块）
  const npcTile = (dec as any).inanimate ? baseTile : walkTileId(baseTile, _animTick);
  // 游走：wanders 的 NPC 绕出生点做平滑李萨如曲线漂移（±1.2 米），不走的原地踏步
  const wanders = (dec as any).wanders === true;
  const seed = (dec as any).seed || 0;
  const t = _animTick * 0.012 + seed;
  const dxW = wanders ? Math.sin(t) * 1.2 : 0;
  const dyW = wanders ? Math.sin(t * 0.7 + 1.3) * 0.8 : 0;
  // 面向：按水平漂移方向翻转（|sin|>0.15 才算在走）
  const walking = wanders && Math.abs(Math.cos(t)) > 0.15;
  const drawX = px + dxW * sx;
  const drawY = py + dyW * sx;
  // 走路时轻微上下起伏（1px 级别）
  const bob = walking ? Math.abs(Math.sin(t * 6)) * sx * 0.06 : 0;
  drawTile(ctx, npcTile, drawX - sx / 2, drawY - sx * 1.5 + 4 - bob, sx, sx * 1.5);
}

/** 单个装饰物的渲染（按区域加载后调用） */
function renderOneDecoration(
  ctx: CanvasRenderingContext2D,
  dec: Decoration,
  px: number,
  py: number,
  sx: number,
): void {
  {
    if (dec.kind === "tree" && SHEET_TILESET.ready) {
      // ★ fix①：树改走"米 × ppm"，与角色同一尺度基准（zoom=20 时 ≈60px，高于 1.6 米的小人）
      const d = propDimPx("tree", sx);
      drawTile(ctx, dec.variant === 0 ? TILE_TREE_ID : TILE_DEADTREE_ID, px - d.w / 2, py - d.h + 4, d.w, d.h);
    } else if (dec.kind === "ground" && SHEET_TILESET.ready) {
      // ★ mulberry 地表 tile（手工铺贴的特殊地块，比如路、广场、房屋地基）
      const tid = (dec as any).tileId ?? TILE_GRASS_MAIN_ID;
      const d = propDimPx("road", sx);
      drawTile(ctx, tid, px - d.w / 2, py - d.h + 4, d.w, d.h);
    } else if (dec.kind === "water" && SHEET_TILESET.ready) {
      // ★ fix①：水面同样按米（2 米 ≈ 40px）
      const d = propDimPx("water", sx);
      ctx.save(); ctx.globalAlpha = 0.9;
      drawTile(ctx, TILE_WATER_ID, px - d.w / 2, py - d.h + 4, d.w, d.h);
      ctx.restore();
    } else if (dec.kind === "bush" && SHEET_TILESET.ready) {
      // ★ fix①：灌木按米（1.1 米 ≈ 22px，与原像素尺寸接近，仅补上 zoom 联动）
      const d = propDimPx("bush", sx);
      drawTile(ctx, TILE_SHRUB_ID, px - d.w / 2, py - d.h + 4, d.w, d.h);
    } else if (dec.kind === "mushroom" && SHEET_TILESET.ready) {
      const dh = Math.round(0.90 * sx), dw = dh;
      drawTile(ctx, TILE_MUSHROOM_ID, px - dw / 2, py - dh + 4, dw, dh);
    } else if (dec.kind === "flower" && SHEET_TILESET.ready) {
      const dh = Math.round(0.80 * sx), dw = dh;
      drawTile(ctx, TILE_FLOWER_ID, px - dw / 2, py - dh + 4, dw, dh);
    } else if (dec.kind === "pot" && SHEET_TILESET.ready) {
      const dh = Math.round(0.90 * sx), dw = Math.round(0.60 * sx);
      drawTile(ctx, TILE_POTION_ID, px - dw / 2, py - dh + 4, dw, dh);
    } else if (dec.kind === "road" && SHEET_TILESET.ready) {
      // 土路 tile（用泥土 tile）
      drawTile(ctx, TILE_DIRT_MAIN_ID, px - sx / 2, py - sx / 2, sx, sx);
    } else if (dec.kind === "building" && SHEET_TILESET.ready) {
      // ★ mulberry 风格：用每个 tile 的真实 tileId（不是固定 3x3 模板）
      const tid = (dec as any).tileId;
      if (tid) {
        drawTile(ctx, tid, px - sx / 2, py - sx + 4, sx, sx);
      } else {
        // Fallback: 用模板（兼容旧的装饰物）
        const v = dec.variant || 0;
        const bw = sx * 3;
        const bh = sx * 3;
        const x0 = px - bw / 2;
        const y0 = py - bh + 4;
        drawTile(ctx, TILE_HOUSE_ROOF_LEFT_ID, x0, y0 - sx, sx, sx);
        drawTile(ctx, TILE_HOUSE_ROOF_MID_ID, x0 + sx, y0 - sx, sx, sx);
        drawTile(ctx, TILE_HOUSE_ROOF_RIGHT_ID, x0 + sx * 2, y0 - sx, sx, sx);
        drawTile(ctx, TILE_HOUSE_ROOF_LEFT_ID, x0, y0, sx, sx);
        drawTile(ctx, TILE_HOUSE_ROOF_MID_ID, x0 + sx, y0, sx, sx);
        drawTile(ctx, TILE_HOUSE_ROOF_RIGHT_ID, x0 + sx * 2, y0, sx, sx);
        drawTile(ctx, TILE_HOUSE_TOP_LEFT_ID, x0, y0 + sx, sx, sx);
        drawTile(ctx, TILE_HOUSE_TOP_MID_ID, x0 + sx, y0 + sx, sx, sx);
        drawTile(ctx, TILE_HOUSE_TOP_RIGHT_ID, x0 + sx * 2, y0 + sx, sx, sx);
        drawTile(ctx, TILE_HOUSE_TOP_LEFT_ID, x0, y0 + sx * 2, sx, sx);
        drawTile(ctx, TILE_HOUSE_DOOR_ID, x0 + sx, y0 + sx * 2, sx, sx);
        drawTile(ctx, TILE_HOUSE_TOP_RIGHT_ID, x0 + sx * 2, y0 + sx * 2, sx, sx);
        drawTile(ctx, TILE_HOUSE_BOTTOM_ID, x0, y0 + sx * 3, sx, sx);
        drawTile(ctx, TILE_HOUSE_DOOR_ID, x0 + sx, y0 + sx * 3, sx, sx);
        drawTile(ctx, TILE_HOUSE_BOTTOM_ID, x0 + sx * 2, y0 + sx * 3, sx, sx);
      }
    } else if (dec.kind === "building") {
      // Fallback: 纯色方块
      const bw = sx * 3, bh = sx * 3;
      const x0 = px - bw / 2, y0 = py - bh + 4;
      ctx.save();
      ctx.fillStyle = "#8a7a6a";
      ctx.fillRect(x0, y0, bw, bh);
      ctx.restore();
    } else if ((dec as any).kind === "text_label") {
      // ★ 文字标识类（建筑名称）：三种画法，按 textKind 区分。
      //   数据来自 mapConfig 的 FLOAT_LABEL / SIGNBOARD / GROUND_TEXT 实体。
      ctx.save();
      const label = (dec as any).label || (dec as any).name || "";
      const tk = (dec as any).textKind || "FLOAT_LABEL";
      // 距离衰减：>22m 隐藏，12~22m 半透明（免得满屏字吵）
      let alpha = 1;
      const meNow = (state.value?.entities ?? []).find((e) => e.side === "player");
      if (meNow) {
        const d2 = Math.hypot(dec.x - meNow.x, dec.y - meNow.y);
        if (d2 > 22) alpha = 0;
        else if (d2 > 12) alpha = 1 - (d2 - 12) / 10;
      }
      if (alpha > 0.02 && label) {
        ctx.globalAlpha = alpha;
        ctx.textAlign = "center";
        if (tk === "SIGNBOARD") {
          // 路标：深底黄边圆角牌（同任务板风格；rrPath 兼容旧浏览器）
          const k = Math.max(0.6, Math.min(2.2, sx / 20));
          ctx.font = `bold ${Math.round(13 * k)}px 'Microsoft YaHei', sans-serif`;
          const tw = ctx.measureText(label).width;
          const lx = px, ly = py - sx * 0.4;
          const padX = 6 * k, padY = 3 * k;
          ctx.fillStyle = "rgba(20,16,8,.88)";
          rrPath(ctx, lx - tw / 2 - padX, ly - 13 * k - padY,
                 tw + padX * 2, 16 * k + padY * 2, 6 * k);
          ctx.fill();
          ctx.strokeStyle = "#ffd54a";
          ctx.lineWidth = 1.5 * k;
          ctx.stroke();
          ctx.fillStyle = "var(--cd-gold-hi)";
          ctx.fillText(label, lx, ly);
        } else if (tk === "GROUND_TEXT") {
          // 地表文字：贴地（画在格子中线偏下，半透明浅绿，像地图注记）
          ctx.font = "bold 12px 'Microsoft YaHei', sans-serif";
          ctx.fillStyle = "rgba(0,0,0,.5)";
          ctx.fillText(label, px + 1, py + sx * 0.62 + 1);
          ctx.fillStyle = "#c8e6c9";
          ctx.fillText(label, px, py + sx * 0.62);
        } else {
          // FLOAT_LABEL：悬浮粉字+黑影（同入口 label，但没有红圈箭头）
          ctx.font = `bold ${Math.max(8, Math.round(sx * 0.28))}px 'Microsoft YaHei', sans-serif`;
          ctx.fillStyle = "rgba(0,0,0,.85)";
          ctx.fillText(label, px + 1, py - sx * 0.55 + 1);
          ctx.fillStyle = "#ff9999";
          ctx.fillText(label, px, py - sx * 0.55);
        }
      }
      ctx.restore();
    } else if ((dec as any).kind === "portal") {
      // ★ 地图连接处（入口）：红色半透明感知区域 + 脉冲箭头 + 目的地名
      // ★ 2026-12-10 增强：①透明度/边框/箭头全面提亮（旧版 alpha 0.12 叠在路面上肉眼
      //   几乎不可见，用户实测「路口没出来」）；②文字加黑底亮字牌；③岔路门 label 动态
      //   拼「通往路段N」——向后走回上一段后，来时岔路口直接显示「通往路段1」，一眼认出
      //   上一个路口（旧存档 label 是纯地名，只有显示层拼才对旧档生效）。
      ctx.save();
      // 1) 红色半透明感知区域色块（1.5 tile 半径范围）
      const pr = sx * PORTAL_TRIGGER_M_RADIUS;   // 感知区域半径
      const pa = 0.26 + 0.1 * Math.sin(_animTick / 10);
      ctx.globalAlpha = pa;
      ctx.fillStyle = "#ff3333";
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();
      // 2) 红色边框
      ctx.globalAlpha = 0.85 + 0.15 * Math.sin(_animTick / 10);
      ctx.strokeStyle = "#ff4444";
      ctx.lineWidth = 3;
      ctx.stroke();
      // 3) 脉冲箭头（放大 1.5 倍 + 描边加粗）
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = "#ff5555";
      ctx.strokeStyle = "rgba(0,0,0,.9)";
      ctx.lineWidth = 3;
      const aw = sx * 1.4, ah = sx * 0.85;
      ctx.beginPath();
      ctx.moveTo(px + aw / 2, py - sx * 0.5);          // 右尖
      ctx.lineTo(px - aw / 2, py - sx * 0.5 - ah / 2); // 上角
      ctx.lineTo(px - aw / 4, py - sx * 0.5);          // 上凹
      ctx.lineTo(px - aw / 2, py - sx * 0.5 + ah / 2); // 下角
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.globalAlpha = 1;
      // 4) 目的地文字：岔路门拼「通往路段N」前缀（返回门 full_name 已含「返回」不重复）
      const rawLabel = (dec as any).label || (dec as any).name || "出口";
      const destRef = parseSegmentLevel(String((dec as any).name || ""));
      const hasDirWord = /返回|上一个|下一/.test(rawLabel);
      const dest = !hasDirWord && destRef
        ? `通往路段${destRef.seg}${destRef.variant ? "·" + destRef.variant : ""} · ${rawLabel}`
        : rawLabel;
      const fsz = Math.max(12, Math.round(sx * 0.4));
      ctx.font = "bold " + fsz + "px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      const tw = ctx.measureText(dest).width;
      const ly = py - sx * 1.35;
      ctx.fillStyle = "rgba(10,6,4,.85)";
      rrPath(ctx, px - tw / 2 - 7, ly - fsz, tw + 14, fsz + 8, 5);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,80,80,.8)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = "#ffe0e0";
      ctx.fillText(dest, px, ly - 2);
      ctx.restore();
    } else if (dec.kind === "npc" && SHEET_TILESET.ready) {
      // ★ NPC：真实精灵 tile + 2 帧走路动画 + 游走（Rotten-Soup 的 AnimatedSprite 等价）
      //   动画第二帧不再用「+8」猜，而是读 compiled_dawnlike.json 的 animated_id
      //   （walkTileId，见 assets/tilesetAnim.ts）——矮人 5172→5180(+8)、村民 1475→1499(+24)。
      // ★ 去重：该 NPC 已生成 mapnpc_<id> 实体时由实体层绘制（带名字/聊天），装饰层跳过，
      //   否则同一 NPC 会出现两个 sprite（装饰层 gid 贴图 + 实体层 ally 贴图）。
      //   未注入实体的（距离 >50m 或纯环境 NPC，如农场的牛）由装饰层按 gid 出图。
      if (dec.npcObjId != null) {
        const entityId = `mapnpc_${dec.npcObjId}`;
        const taken = (state.value?.entities ?? []).some((e) => e.id === entityId && e.alive !== false);
        if (!taken) drawNpcDecoration(ctx, dec, px, py, sx);
      } else {
        drawNpcDecoration(ctx, dec, px, py, sx);
      }
    } else if (dec.kind === "npc") {
      // Fallback: 简化圆形 + 名字（entity 层未就绪时的兜底，正常路径下 entity 层统一绘制）
      const sz = Math.round(0.8 * sx);
      ctx.save();
      ctx.fillStyle = "#d4a574";
      ctx.beginPath();
      ctx.arc(px, py - sz * 0.3, sz * 0.4, 0, Math.PI * 2);
      ctx.fill();
      const npcName = (dec as any).name || "NPC";
      ctx.fillStyle = "rgba(0,0,0,0.78)";
      ctx.font = "bold " + Math.max(6, Math.round(sx * 0.25)) + "px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(npcName, px, py + sz * 0.4);
      ctx.restore();
    } else if (dec.kind === "fence" && SHEET_TILESET.ready) {
      // 用 tileset 木桩绘制栅栏（连续多个桩）
      const v = dec.variant || 0;
      // ★ mulberry 风格：有 tileId 用真实 tileId，否则用 3 桩模板
      const tid = (dec as any).tileId;
      if (tid) {
        drawTile(ctx, tid, px - sx / 2, py - sx + 4, sx, sx);
      } else {
        const gap = sx * 1.5;
        const numPosts = 3;
        for (let i = 0; i < numPosts; i++) {
          drawTile(ctx, TILE_FENCE_POST_ID, px - sx / 2 + i * gap, py - sx, sx, sx);
        }
        drawTile(ctx, TILE_FENCE_RAIL_ID, px - sx / 2, py - sx * 0.7, sx * 3, sx * 0.3);
      }
    } else if (dec.kind === "fence") {
      // Fallback: 棕色竖线
      const dh = Math.round(0.8 * sx), dw = Math.round(0.22 * sx);
      ctx.save();
      ctx.fillStyle = "#7a5a3a";
      ctx.fillRect(px - dw / 2, py - dh + 4, dw, dh);
      ctx.restore();
    } else if (dec.kind === "furniture") {
      // 家具：根据 variant 显示不同物品
      const dh = Math.round(0.5 * sx), dw = Math.round(0.8 * sx);
      ctx.save();
      const variant = dec.variant || 0;
      if (variant === 0) {
        // 锻造台（铁匠）
        ctx.fillStyle = "#3a3a3a";
        ctx.fillRect(px - dw / 2, py - dh + 4, dw, dh);
        ctx.fillStyle = "#ff6b1a";
        ctx.fillRect(px - dw / 4, py - dh + 4, dw / 2, dh / 2);
      } else if (variant === 1) {
        // 柜台（杂货）
        ctx.fillStyle = "#8b6914";
        ctx.fillRect(px - dw / 2, py - dh + 4, dw, dh);
        ctx.fillStyle = "var(--cd-gold-dim)";
        ctx.fillRect(px - dw / 2 + 1, py - dh + 4, dw - 2, 1);
      } else if (variant === 2) {
        // 地毯（长者）
        ctx.fillStyle = "#a02828";
        ctx.fillRect(px - dw / 2, py - dh + 4, dw, dh);
        ctx.fillStyle = "#ffd700";
        for (let i = 0; i < 3; i++) {
          ctx.fillRect(px - dw / 2 + 1, py - dh + 5 + i * 2, dw - 2, 0.5);
        }
      } else {
        // 床（旅馆）
        ctx.fillStyle = "#a0826d";
        ctx.fillRect(px - dw / 2, py - dh + 4, dw, dh);
        ctx.fillStyle = "#e0c8a8";
        ctx.fillRect(px - dw / 2 + 2, py - dh + 6, dw - 4, dh - 4);
      }
      ctx.restore();
    } else if (dec.kind === "farm" && SHEET_TILESET.ready) {
      // 农田用 tileset 绘制（与 Rotten-Soup 风格一致）
      // ★ mulberry 风格：每个 tile 用真实 tileId
      const tid = (dec as any).tileId;
      if (tid) {
        drawTile(ctx, tid, px - sx / 2, py - sx + 4, sx, sx);
      } else {
      const fw = sx * 3, fh = sx * 2;
      const x0 = px - fw / 2, y0 = py - fh + 4;
      // 3×2 农田格子
      drawTile(ctx, TILE_FARM_DIRT_ID, x0, y0, sx, sx);
      drawTile(ctx, TILE_FARM_GREEN_ID, x0 + sx, y0, sx, sx);
      drawTile(ctx, TILE_FARM_TOP_ID, x0 + sx * 2, y0, sx, sx);
      drawTile(ctx, TILE_FARM_DIRT_ID, x0, y0 + sx, sx, sx);
      drawTile(ctx, TILE_FARM_GREEN_ID, x0 + sx, y0 + sx, sx, sx);
      drawTile(ctx, TILE_FARM_TOP_ID, x0 + sx * 2, y0 + sx, sx, sx);
      }
    } else if (dec.kind === "farm") {
      // Fallback: 棕色田地
      const dh = Math.round(2 * sx), dw = dh;
      ctx.save();
      ctx.fillStyle = "#5c3a1e";
      ctx.fillRect(px - dw / 2, py - dh + 4, dw, dh);
      ctx.restore();
    } else if (dec.kind === "rock") {
      // ★ 2026-12-19：这里原来调 TILE_ROCK_ID —— 该常量在 assets.ts 里**根本不存在**，
      //   画面上一旦出现 rock 装饰，渲染循环每帧 ReferenceError（整帧画不出来）。
      //   图集没有登记「石头」贴图常量 → 直接画一块灰石头。
      const dh = Math.round(0.9 * sx), dw = dh;
      ctx.save();
      ctx.fillStyle = "#7d7f84";
      ctx.beginPath();
      ctx.ellipse(px, py - dh * 0.3, dw * 0.5, dh * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(0,0,0,0.22)";
      ctx.beginPath();
      ctx.ellipse(px + dw * 0.12, py - dh * 0.2, dw * 0.24, dh * 0.15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      // 兜底形状（屏幕像素）
      ctx.save(); ctx.globalAlpha = 0.5;
      if (dec.kind === "tree") {
        ctx.fillStyle = "#2d5a27";
        ctx.beginPath(); ctx.arc(px, py, 14, 0, Math.PI * 2); ctx.fill();
      } else if (dec.kind === "water") {
        ctx.fillStyle = "#4a90d9";
        ctx.beginPath(); ctx.arc(px, py, 12, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = "#8b7355";
        ctx.beginPath(); ctx.arc(px, py, 10, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
  }
}
/* ---------------- ★ fix⑤/⑥ 迷你小地图 + 玩家坐标 ---------------- */
/** 小地图画布像素尺寸（雷达兜底视图用；CSS 同尺寸） */
const MINIMAP_PX = 150;
/** 雷达视图半径（米）：超出范围的目标钳制在边缘并描白边提示方位 */
const MINIMAP_RANGE_M = 150;
/** ★ 缩略图视图显示宽度（px）：当前地图缩小版（高度按地图纵横比自适应，上限 210） */
const MINIMAP_VIEW_W = 150;
const minimapEl = ref<HTMLCanvasElement | null>(null);

/**
 * 绘制迷你小地图（10Hz，由 loop()/`watch(phase)` 调用）。
 * ★ 2026-11-22 用户需求：优先画「当前地图的缩小版」（复用主画面的整图烘焙缓存，
 *   底图换关卡才重建一次，每帧只 drawImage 小底图 + 画实体点，性能开销≈0）；
 *   无 Tiled 原始数据的 fallback 图退回旧「雷达视图」（以玩家为中心的圆域）。
 */
function drawMinimap() {
  const c = minimapEl.value;
  const s = state.value;
  if (!c || !s) return;
  const g = c.getContext("2d");
  if (!g) return;

  const tiledRaw = getTiledRaw();
  const baked = (tiledRaw && SHEET_TILESET.ready)
    ? bakeTiledMap(tiledRaw as any, currentLevelName.value, sampleTilesetFor(tiledRaw) ?? SHEET_TILESET.img)
    : null;
  if (baked) {
    drawMinimapTiled(g, c, s, baked);
    return;
  }

  // —— 雷达兜底视图（fallback 世界：无 Tiled 数据）——
  if (c.width !== MINIMAP_PX || c.height !== MINIMAP_PX) {
    c.width = MINIMAP_PX;
    c.height = MINIMAP_PX; // 属性赋值自动清空画布
  }
  drawMinimapRadar(g, s);
}

/** 小地图底图缓存：换关卡**或烘焙换代**才重建（键 = 关卡名@尺寸 + baked 对象引用） */
let minimapBaseKey = "";
let minimapBaseCv: HTMLCanvasElement | null = null;
let minimapBaseBaked: NonNullable<ReturnType<typeof bakeTiledMap>> | null = null;

/**
 * ★ 缩略图视图：当前地图的缩小版。
 * 底图 = 整图烘焙（baked.canvas）缩小 + 静态装饰（树/建筑/床/NPC 家位）叠层；
 * 动态 = 相机视野框 + 实体点（迷雾一致）+ 区域着色/名称 + 当前区域徽标 + 玩家箭头。
 */
function drawMinimapTiled(
  g: CanvasRenderingContext2D,
  c: HTMLCanvasElement,
  s: GameState,
  baked: NonNullable<ReturnType<typeof bakeTiledMap>>,
): void {
  const cols = baked.cols;
  const rows = baked.rows;
  // 显示尺寸：宽固定 MINIMAP_VIEW_W，高按地图纵横比（上限 210，超出按高反推宽）
  let mw = MINIMAP_VIEW_W;
  let mh = Math.round((mw * rows) / cols);
  if (mh > 210) { mh = 210; mw = Math.max(60, Math.round((mh * cols) / rows)); }
  if (c.width !== mw || c.height !== mh) { c.width = mw; c.height = mh; }
  const cell = mw / cols; // 小地图 px / 米
  const mx2x = (mx: number) => (mx + cols / 2) * cell;
  const my2y = (my: number) => (my + rows / 2) * cell;

  // 底图（整图缩小 + 静态装饰）：换关卡**或烘焙图换代**才重建。
  // ★ 键必须带 baked 对象引用：开局故事包未到时 getTiledRaw() 先给兜底图烘焙一次
  //   （与真图同关卡名同尺寸）——只看关卡名会一直命中兜底底图，表现为「小地图是
  //   兜底地图样子、进别的地图再回来才变地图集」（2026-11-22 用户实测 5175）。
  const baseKey = `${currentLevelName.value}|${cols}x${rows}`;
  if (!minimapBaseCv || minimapBaseKey !== baseKey || minimapBaseBaked !== baked) {
    minimapBaseKey = baseKey;
    minimapBaseBaked = baked;
    minimapBaseCv = bakeMinimapBase(baked, cols, rows, mw, mh);
  }

  g.clearRect(0, 0, mw, mh);
  g.imageSmoothingEnabled = false;
  if (minimapBaseCv) g.drawImage(minimapBaseCv, 0, 0);

  const meE = s.entities.find((e) => e.side === "player");
  const px = meE ? meE.x : 0;
  const py = meE ? meE.y : 0;

  // 相机视野框（白虚线）：当前屏幕能看到的世界范围（纵向含 DEPTH 压缩，DEPTH=1 无差）
  try {
    const [vwM, vhM] = terrainScale.value.viewSizeMeters(zoom.value);
    g.save();
    g.strokeStyle = "rgba(255,255,255,0.5)";
    g.lineWidth = 1;
    g.setLineDash([3, 2]);
    g.strokeRect(
      mx2x(px - vwM / 2), my2y(py - (vhM * DEPTH) / 2),
      vwM * cell, vhM * DEPTH * cell,
    );
    g.restore();
  } catch { /* zoom 未就绪时跳过视野框 */ }

  // 实体点（迷雾一致：视野外的野怪不上图）
  const dot = (x: number, y: number, color: string, r: number) => {
    const lx = mx2x(x);
    const ly = my2y(y);
    if (lx < -4 || ly < -4 || lx > mw + 4 || ly > mh + 4) return;
    g.beginPath();
    g.fillStyle = color;
    g.arc(lx, ly, r, 0, Math.PI * 2);
    g.fill();
  };
  const extra = s as unknown as { chests?: Array<{ x: number; y: number }>; potions?: Array<{ x: number; y: number }> };
  if (Array.isArray(extra.chests)) extra.chests.forEach((o) => dot(o.x, o.y, "rgba(224,178,74,0.9)", 2));
  if (Array.isArray(extra.potions)) extra.potions.forEach((o) => dot(o.x, o.y, "rgba(228,132,196,0.9)", 2));
  s.entities.forEach((e) => {
    if (e.alive === false) return;
    if (e.side === "player") return;
    if (!isVisibleAt(e.x, e.y)) return;
    if (e.side === "enemy") dot(e.x, e.y, "#ff5b5b", 2.6);
    else if (e.side === "ally") dot(e.x, e.y, "#5b9bff", 2.2);
    else if (e.side === "neutral") dot(e.x, e.y, "rgba(224,200,106,0.75)", 1.6);
  });

  // 区域着色 + 图内区域名 + 当前区域徽标（左上角）
  // ★ 路段模式：不画 fs 遗留 zone（safe=绿圈 / danger=红圈 + 区域名）——
  //   路段是程序生成的，没有 zone 数据；state.map 残留的 fs 旧图 zone 套在
  //   路段 AI 缩略图上就是张冠李戴的彩色大圈（2026-12-05 用户实测指出）。
  //   「当前位置」语义由 minimap 下方进度条 + 左上角「路段N」徽标承担。
  const segLvNow = isSegmentLevel(currentLevelName.value);
  const zoneList = (segLvNow ? [] : resolvedZones()) as Array<{ name: string; x: number; y: number; r: number; kind?: string; rx?: number; ry?: number }>;
  g.save();
  g.font = "bold 8px 'Microsoft YaHei', sans-serif";
  g.textAlign = "center";
  zoneList.forEach((z) => {
    const lx = mx2x(z.x);
    const ly = my2y(z.y);
    const isSafe = z.kind === "safe";
    const isDanger = z.kind === "danger";
    g.fillStyle = isSafe ? "rgba(140,224,122,0.10)" : isDanger ? "rgba(255,90,90,0.10)" : "rgba(226,216,186,0.08)";
    g.strokeStyle = isSafe ? "rgba(140,224,122,0.45)" : isDanger ? "rgba(255,90,90,0.40)" : "rgba(226,216,186,0.30)";
    g.lineWidth = 1;
    if (z.rx !== undefined && z.ry !== undefined) {
      g.fillRect(lx - z.rx * cell, ly - z.ry * cell, z.rx * 2 * cell, z.ry * 2 * cell);
      g.strokeRect(lx - z.rx * cell, ly - z.ry * cell, z.rx * 2 * cell, z.ry * 2 * cell);
    } else {
      g.beginPath();
      g.arc(lx, ly, z.r * cell, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    const label = z.name.length > 5 ? z.name.slice(0, 5) : z.name;
    const tw = g.measureText(label).width;
    g.fillStyle = "rgba(8,10,8,0.55)";
    g.fillRect(lx - tw / 2 - 2, ly - 5.5, tw + 4, 10);
    g.fillStyle = isSafe ? "#9df08a" : "rgba(240,232,200,0.85)";
    g.fillText(label, lx, ly + 2.5);
  });

  if (segLvNow) {
    // 路段模式徽标：路段号（配合下方进度条，替代 fs「当前区域」语义）
    const segRef = parseSegmentLevel(currentLevelName.value);
    const badge = `路段${segRef?.seg ?? ""}`;
    g.font = "bold 10px 'Microsoft YaHei', sans-serif";
    g.textAlign = "left";
    const bw2 = g.measureText(badge).width;
    g.fillStyle = "rgba(20,18,14,0.72)";
    g.fillRect(2, 2, bw2 + 8, 14);
    g.fillStyle = "#f0e2b4";
    g.fillText(badge, 6, 12.5);
  } else {
    const curZone = zoneList.find((z) => {
      if (z.rx !== undefined && z.ry !== undefined) {
        return Math.abs(z.x - px) <= z.rx && Math.abs(z.y - py) <= z.ry;
      }
      return Math.hypot(z.x - px, z.y - py) <= z.r;
    });
    const curName = curZone ? curZone.name : "荒野";
    const isSafeCur = !!curZone && curZone.kind === "safe";
    const badge = isSafeCur ? `${curName}（安全区）` : curName;
    g.font = "bold 10px 'Microsoft YaHei', sans-serif";
    g.textAlign = "left";
    const bw2 = g.measureText(badge).width;
    g.fillStyle = isSafeCur ? "rgba(24,60,34,0.82)" : "rgba(20,18,14,0.72)";
    g.fillRect(2, 2, bw2 + 8, 14);
    g.fillStyle = isSafeCur ? "#9df08a" : "#f0e2b4";
    g.fillText(badge, 6, 12.5);
  }
  g.restore();

  // 玩家箭头（按 facing 向量；无向量退化为圆点）
  if (meE) {
    const pxx = mx2x(meE.x);
    const pyy = my2y(meE.y);
    g.fillStyle = "#8ce07a";
    const face = (meE as unknown as { facing?: { x?: number; y?: number } } | undefined)?.facing;
    g.beginPath();
    if (face && typeof face === "object") {
      const ang = Math.atan2(face.y ?? 0, face.x ?? 1);
      g.moveTo(pxx + Math.cos(ang) * 5.4, pyy + Math.sin(ang) * 5.4);
      g.lineTo(pxx + Math.cos(ang + 2.4) * 4, pyy + Math.sin(ang + 2.4) * 4);
      g.lineTo(pxx + Math.cos(ang - 2.4) * 4, pyy + Math.sin(ang - 2.4) * 4);
      g.closePath();
    } else {
      g.arc(pxx, pyy, 3.2, 0, Math.PI * 2);
    }
    g.fill();
    g.strokeStyle = "rgba(0,0,0,0.65)";
    g.lineWidth = 1;
    g.stroke();
  }
}

/**
 * 小地图底图烘焙：整图缩小 + 静态装饰叠层（换关卡时一次，~几 ms）。
 * 装饰复用主画面的 renderOneDecoration（sx=每格像素，自动按小尺度缩放）。
 */
function bakeMinimapBase(
  baked: NonNullable<ReturnType<typeof bakeTiledMap>>,
  cols: number, rows: number, mw: number, mh: number,
): HTMLCanvasElement | null {
  const cv = document.createElement("canvas");
  cv.width = mw;
  cv.height = mh;
  const bg = cv.getContext("2d");
  if (!bg) return null;
  bg.fillStyle = "#0a0f0a";
  bg.fillRect(0, 0, mw, mh);
  bg.imageSmoothingEnabled = false;
  bg.drawImage(baked.canvas, 0, 0, mw, mh);
  if (SHEET_TILESET.ready) {
    const cell = mw / cols;
    const px = (mx: number) => (mx + cols / 2) * cell;
    const py = (my: number) => (my + rows / 2) * cell;
    const decs = (mapCfg.value?.decorations || []) as any[];
    for (const d of decs) {
      try { renderOneDecoration(bg, d, px(d.x), py(d.y), cell); } catch { /* 单个装饰失败不影响整体 */ }
    }
  }
  return cv;
}

/** 雷达兜底视图：以玩家为中心的圆域（无 Tiled 数据的世界用） */
function drawMinimapRadar(g: CanvasRenderingContext2D, s: GameState) {
  const N = MINIMAP_PX;
  const half = N / 2;
  const ppm = half / MINIMAP_RANGE_M;        // 像素/米
  const meE = s.entities.find((e) => e.side === "player");
  const px = meE ? meE.x : 0;
  const py = meE ? meE.y : 0;

  g.save();
  g.clearRect(0, 0, N, N);
  // 底色 + 刻度网格（四等分）
  g.fillStyle = "rgba(12,16,12,0.78)";
  g.fillRect(0, 0, N, N);
  g.strokeStyle = "rgba(190,205,170,0.16)";
  g.lineWidth = 1;
  for (let k = 1; k < 4; k++) {
    const t = Math.round((N / 4) * k) + 0.5;
    g.beginPath(); g.moveTo(t, 0); g.lineTo(t, N); g.stroke();
    g.beginPath(); g.moveTo(0, t); g.lineTo(N, t); g.stroke();
  }
  // 视野圈
  g.strokeStyle = "rgba(200,220,180,0.22)";
  g.beginPath();
  g.arc(half, half, half - 2, 0, Math.PI * 2);
  g.stroke();

  const dot = (x: number, y: number, color: string, r: number) => {
    let dx = (x - px) * ppm;
    let dy = (y - py) * ppm;
    const d = Math.hypot(dx, dy);
    const lim = half - 4;
    let clamped = false;
    if (d > lim) { const k = lim / d; dx *= k; dy *= k; clamped = true; }
    g.beginPath();
    g.fillStyle = color;
    g.arc(half + dx, half + dy, r, 0, Math.PI * 2);
    g.fill();
    if (clamped) { g.strokeStyle = "rgba(255,255,255,0.7)"; g.lineWidth = 1; g.stroke(); }
  };

  // 宝箱 / 血瓶（宿主 state 有则画，没有则跳过）
  const extra = s as unknown as { chests?: Array<{ x: number; y: number }>; potions?: Array<{ x: number; y: number }> };
  if (Array.isArray(extra.chests)) extra.chests.forEach((o) => dot(o.x, o.y, "rgba(224,178,74,0.9)", 1.6));
  if (Array.isArray(extra.potions)) extra.potions.forEach((o) => dot(o.x, o.y, "rgba(228,132,196,0.9)", 1.6));

  // 野怪 / 盟友
  // ★ 迷雾一致：小地图也不应暴露视野外的野怪（否则迷雾形同虚设）
  s.entities.forEach((e) => {
    if (e.alive === false) return;
    if (e.side === "player") return;
    if (!isVisibleAt(e.x, e.y)) return;
    if (e.side === "enemy") dot(e.x, e.y, "#ff5b5b", 3);
    else if (e.side === "ally") dot(e.x, e.y, "#5b9bff", 2.4);
    else if (e.side === "neutral") dot(e.x, e.y, "#e0c86a", 2.2);   // ★ v4：城镇中立角色
  });

  // 玩家：恒在正中，有 facing 则画朝向箭头
  g.fillStyle = "#8ce07a";
  const face = (meE as unknown as { facing?: { x?: number; y?: number } } | undefined)?.facing;
  g.beginPath();
  if (face && typeof face === "object") {
    const ang = Math.atan2(face.y ?? 0, face.x ?? 1);
    g.moveTo(half + Math.cos(ang) * 5.4, half + Math.sin(ang) * 5.4);
    g.lineTo(half + Math.cos(ang + 2.4) * 4, half + Math.sin(ang + 2.4) * 4);
    g.lineTo(half + Math.cos(ang - 2.4) * 4, half + Math.sin(ang - 2.4) * 4);
    g.closePath();
  } else {
    g.arc(half, half, 3.2, 0, Math.PI * 2);
  }
  g.fill();
  g.strokeStyle = "rgba(0,0,0,0.65)";
  g.lineWidth = 1;
  g.stroke();

  // ★ v4：区域名称 —— 当前区域徽标（顶部）+ 邻近区域名称（按方位贴边指示）
  const zoneList = resolvedZones() as Array<
    { name: string; x: number; y: number; r: number; kind?: string }
  >;
  if (zoneList.length) {
    const curZone = zoneList.find((z) => {
      if (z.rx !== undefined && z.ry !== undefined) {
        return Math.abs(z.x - px) <= z.rx && Math.abs(z.y - py) <= z.ry;
      }
      return Math.hypot(z.x - px, z.y - py) <= z.r;
    });
    g.save();
    // 绘制区域范围圆圈（边界）
    zoneList.forEach((z) => {
      const dxw = (z.x - px) * ppm;
      const dyw = (z.y - py) * ppm;
      const lx = half + dxw;
      const ly = half + dyw;
      // 安全区=绿色半透明，危险区=红色半透明，普通=棕色半透明
      g.beginPath();
      if (z.kind === "safe") {
        g.strokeStyle = "rgba(140,224,122,0.5)";
        g.fillStyle = "rgba(140,224,122,0.12)";
      } else if (z.kind === "danger") {
        g.strokeStyle = "rgba(255,90,90,0.5)";
        g.fillStyle = "rgba(255,90,90,0.12)";
      } else {
        g.strokeStyle = "rgba(226,216,186,0.5)";
        g.fillStyle = "rgba(226,216,186,0.10)";
      }
      g.lineWidth = 1;
      // 矩形区域用矩形绘制
      if (z.rx !== undefined && z.ry !== undefined) {
        const rxw = z.rx * ppm;
        const ryw = z.ry * ppm;
        g.fillRect(lx - rxw, ly - ryw, rxw * 2, ryw * 2);
        g.lineWidth = 2;
        g.strokeRect(lx - rxw, ly - ryw, rxw * 2, ryw * 2);
      } else {
        const rr = z.r * ppm;
        g.lineWidth = 1;
        g.arc(lx, ly, rr, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
    });
    g.font = "bold 9px 'Microsoft YaHei', sans-serif";
    g.textAlign = "center";
    // 邻近区域：沿玩家 → 区域中心方向贴边，显示区域名
    zoneList.forEach((z) => {
      if (curZone && z.name === curZone.name) return;
      const dxw = z.x - px;
      const dyw = z.y - py;
      const dd = Math.hypot(dxw, dyw) || 1;
      const lim = half - 12;
      const lx = half + (dxw / dd) * lim;
      const ly = half + (dyw / dd) * lim;
      const txt = z.name.length > 4 ? z.name.slice(0, 4) : z.name;
      const tw = g.measureText(txt).width;
      g.fillStyle = "rgba(8,10,8,0.62)";
      g.fillRect(lx - tw / 2 - 2, ly - 6, tw + 4, 11);
      g.fillStyle = z.kind === "safe" ? "#8ce07a" : "rgba(226,216,186,0.82)";
      g.fillText(txt, lx, ly + 3);
    });
    // 当前区域徽标（左上角）
    const curName = curZone ? curZone.name : "荒野";
    const isSafe = !!curZone && curZone.kind === "safe";
    const badge = isSafe ? `${curName}（安全区）` : curName;
    g.font = "bold 10px 'Microsoft YaHei', sans-serif";
    g.textAlign = "left";
    const bw2 = g.measureText(badge).width;
    g.fillStyle = isSafe ? "rgba(24,60,34,0.82)" : "rgba(20,18,14,0.72)";
    g.fillRect(2, 2, bw2 + 8, 14);
    g.fillStyle = isSafe ? "#9df08a" : "#f0e2b4";
    g.fillText(badge, 6, 12.5);
    g.restore();
  }
  g.restore();
}

/* ---------------- 主循环 ---------------- */
let raf = 0;
// ★ 挂机兜底哨兵（onMounted 挂载）：页面 hidden 后浏览器停调 rAF，主循环全停 →
//   路段推进/切段/战斗冻结。哨兵 1Hz 检查，hidden 且 playing 时手动跑 10 个
//   localTick（与前台 10Hz 等速），不渲染、不上报宿主 tick；前台时 loop 正常接管。
let hiddenTickTimer: number | null = null;
/** ★ AI 托管独立心跳句柄（2026-12-21，ai/aiClock.ts） */
let aiClockHandle: { stop(): void; readonly driver: "worker" | "timer" } | null = null;
/** AI 心跳计数（诊断用） */
let aiClockTicks = 0;
let lastTickAt = 0;
let lastSendAt = 0;
let lastMinimapAt = 0;
let lastFrameAt = 0;
const TICK_MS = 100;

/* ---------------- ★ O3 动态降频（网络通信机制 v2 §3.3） ----------------
 * 活跃度三档：上报频率随玩家活跃度自适应（后端 O1 已把无变化帧压到 112B，
 * 但"有变化的帧仍回 48KB 全量"——挂机时野怪微动会让变化帧持续出现，
 * 请求次数本身就是成本，所以在前端把挂机档的上报频率直接降下来）。
 *   ACTIVE  100ms（移动端 200ms）：有移动输入 / moveTo 寻路中
 *   IDLE     300ms：3 秒无输入且无寻路（挂机）
 * 切换规则：进入 IDLE 需持续 3s 无输入；任何输入立刻回 ACTIVE（本帧即发）。
 * ★ 2026-12-11 修「进路段后很长时间没有任何追击行为」：
 *   IDLE 档 1000ms → **300ms**。旧值下玩家站着不动（看弹幕/剧情/等怪）时，
 *   前端 1 秒才上报一次 tick —— 宿主侧镜像的玩家位姿、localEnemies 敌怪清单
 *   全部 1 秒才更新 → 怪的启动与追击目标整体慢放（用户观察：入侵种落地后
 *   金色召唤环闪烁了很久才开始追，怀疑「弹幕剧情阻塞」——实际是挂机档降频）。
 *   300ms（3.3Hz）保住降频收益（O1 无变化帧 112B），体验不再「卡半天」。 */
const SEND_IDLE_MS = 300;
const IDLE_ENTER_MS = 3000;
let lastInputAt = 0;
let wasActive = true;
/** ★ 进段加速窗（2026-12-11）：切段完成后的 8 秒内**强制活跃档**（100ms）——
 *   进段瞬间宿主要重建敌怪表、镜像玩家出生位姿，这是追击链路最繁忙的时刻，
 *   绝不允许掉进挂机档拖慢。见 currentSendMs 与 switchLevel 完成处。 */
let segBoostUntil = 0;
/** ★ 进段预备期（2026-12-11 用户需求）：进路段后到怪能追击之前的过渡窗。
 *   窗口内玩家脚下画**黄色透明闪烁环**（纯视觉提示，不改任何游戏逻辑）——
 *   告诉玩家「现在是进段预备期，怪马上开始活动」。窗口结束 = 能被追击。
 *   用户原话：「在能被追击前 用户有个黄色透明闪烁期」。 */
let segPrepUntil = 0;
/** 进段预备期时长（ms） */
const SEG_PREP_MS = 3000;

/** 当前应使用的上报间隔（ms） */
function currentSendMs(ts: number): number {
  const s = state.value as any;
  // ★ 进段加速窗：切段后 8 秒内一律按活跃档发（见 segBoostUntil 注释）
  if (ts < segBoostUntil) { lastInputAt = ts; wasActive = true; return SEND_MS; }
  const active = !!(s && (s.phase === "playing")
    && (input.value.dx !== 0 || input.value.dy !== 0 || input.value.moveTo));
  if (active) {
    lastInputAt = ts;
    if (!wasActive) { wasActive = true; lastSendAt = 0; } // 回活跃档：立即发一帧
    return SEND_MS;
  }
  // 无输入：挂机判定要等 IDLE_ENTER_MS（避免停手瞬间掉帧感）
  if (ts - lastInputAt < IDLE_ENTER_MS) return SEND_MS;
  if (wasActive) { wasActive = false; }
  return SEND_IDLE_MS;
}

/* ---------------- ★ game.md 床碰撞 → 睡眠按钮 ---------------- */
/** 玩家是否紧邻床铺（随 tick 10Hz 刷新） */
const nearBed = ref(false);

/** ★ 2026-11-22 用户需求：床的判定标记有三条通道 —— description / name / full_name，
 *  任一为「床」即视为床（编辑器可给对象填这三个字段）。
 *  与图块层判定（collision.ts 的 tileIsBed）共用同一套标记语义。 */
const BED_LABELS = new Set(["bed", "床"]);

/** 该装饰对象（家具）的三个标记字段里是否有床标记 */
function decorationIsBed(d: any): boolean {
  if (!d) return false;
  for (const v of [d.description, d.nameProp, d.fullName]) {
    const s = String(v ?? "").trim().toLowerCase();
    if (s && BED_LABELS.has(s)) return true;
  }
  return false;
}

/** 玩家附近是否有带床标记的装饰对象（家具通道：床不进实体，见 mapConfig 家具分支） */
function isNearBedDecoration(me: any, radiusM = 1.8): boolean {
  if (!me) return false;
  for (const d of ((mapCfg.value?.decorations || []) as any[])) {
    if (!decorationIsBed(d)) continue;
    if (Math.hypot((d.x ?? 0) - me.x, (d.y ?? 0) - me.y) <= radiusM) return true;
  }
  return false;
}

function updateNearBed(): void {
  const g = walkGrid;
  const s = state.value;
  if (!s) {
    if (nearBed.value) nearBed.value = false;
    return;
  }
  const me = s.entities.find((e) => e.side === "player");
  if (!me) {
    if (nearBed.value) nearBed.value = false;
    return;
  }
  // 两条通道取或：① 图块层床格（tileset 标记）② 家具装饰床标记（description/name/full_name）
  const byTile = !!(g && g.bed && g.bedCount && isNearBed(g, me.x, me.y, 1.8));
  const v = byTile || isNearBedDecoration(me, 1.8);
  if (v !== nearBed.value) nearBed.value = v;
}

/* ---------------- ★ 任务板：靠近任务板触发「任务」按钮 ---------------- */
/** 附近的任务板实体（地图 Actors 层 name=任务板 → mapnpc_<id> 实体） */
const nearBoard = ref<{ id: string; name: string } | null>(null);
const BOARD_RADIUS_M = 2.8;
/** 任务板面板 */
const questOpen = ref(false);
const BOARD_NAME_RE = /任务板|委托板|公告板/;

function updateNearBoard(): void {
  const s = state.value;
  if (!s) { if (nearBoard.value) nearBoard.value = null; return; }
  const me = s.entities.find((e) => e.side === "player");
  if (!me) { if (nearBoard.value) nearBoard.value = null; return; }
  let best: typeof nearBoard.value = null;
  let bestDist = BOARD_RADIUS_M;
  for (const e of s.entities) {
    const nm = String(e.name || "");
    const isBoardEnt = (e as any).board === true || String((e as any).dialog || "") === "BOARD";
    if (!isBoardEnt && !BOARD_NAME_RE.test(nm)) continue;
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < bestDist) { bestDist = d; best = { id: String(e.id), name: nm || "任务板" }; }
  }
  // ★ 兜底：实体集里没有任务板实体（注入失败/超 50m 注入半径）时，
  //   直接按地图 cfg 的 npcs 坐标判定——「📜 任务」按钮不再依赖实体注入成败。
  //   sys_quest_board / sys_chain_board 都是 uid 无关的系统命令，照样能打开面板。
  if (!best) {
    for (const n of ((mapCfg.value?.npcs || []) as any[])) {
      const isBoardNpc =
        String(n?.dialog || "") === "BOARD" ||
        BOARD_NAME_RE.test(String(n?.displayName || n?.name || ""));
      if (!isBoardNpc) continue;
      const d = Math.hypot(Number(n?.x) - me.x, Number(n?.y) - me.y);
      if (d < bestDist) {
        bestDist = d;
        best = { id: `mapnpc_${n.id}`, name: String(n.displayName || n.name || "任务板") };
      }
    }
  }
  if (best?.id !== nearBoard.value?.id) nearBoard.value = best;
  // 走远了自动收起面板
  if (!best && questOpen.value) questOpen.value = false;
}

/* ---------------- ★ 可拾取物：靠近触发「是否拾取」提示 ---------------- */
/** 附近的可拾取物实体（地图 Actors 层带 pickup_item 的对象 → mapnpc_<id> 实体） */
const nearPickup = ref<{ id: string; name: string } | null>(null);
/** 本次靠近已点「稍后」暂时忽略（离开范围后再靠近重新提示） */
const pickupDismissed = ref(false);
const PICKUP_RADIUS_M = 2.5;

function updateNearPickup(): void {
  const s = state.value;
  if (!s) { if (nearPickup.value) nearPickup.value = null; return; }
  const me = s.entities.find((e) => e.side === "player");
  if (!me) { if (nearPickup.value) nearPickup.value = null; return; }
  let best: typeof nearPickup.value = null;
  let bestDist = PICKUP_RADIUS_M;
  for (const e of s.entities) {
    const item = (e as any).pickupItem;
    if (!item || e.alive === false) continue;
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < bestDist) { bestDist = d; best = { id: String(e.id), name: String(item) }; }
  }
  if (best?.id !== nearPickup.value?.id) {
    nearPickup.value = best;
    // 切换目标（或离开范围）时重置「稍后」状态
    pickupDismissed.value = false;
  }
}

/** 确认拾取：发放物品（走 evGiveItem → sys_item_add 让 mockHost 接管）并令实体消失 */
function onPickupConfirm(): void {
  const p = nearPickup.value;
  if (!p) return;
  const e = (state.value?.entities ?? []).find((x) => x.id === p.id);
  evGiveItem(p.name, 1);
  if (e) e.alive = false;        // 立即从画面消失；切图清场后会随重新进入刷新
  nearPickup.value = null;
  pickupDismissed.value = false;
  sfx.pickup();
}

/** 暂时忽略：关闭提示，本次靠近不再弹出（离开范围后重新提示） */
function onPickupDismiss(): void {  pickupDismissed.value = true;
}

/* ============================================================
   ★ 靠近自动弹出的交互按钮（锻造大师 / 炼丹炉 / 练习假人 …）
   ------------------------------------------------------------
   需求：「走进锻造大师，弹出"锻造"按钮」——不是点💬聊天才弹，
   而是走进范围就自动弹。
   实现：
     1. 实体上带 interactionAction 标记（mapnpc_* / mapmob_* 实体注入时写入）
     2. 本模块每帧扫 2.5m 内最近的此类实体 → 渲染一个悬浮按钮
     3. 点按钮 → fireInteractEvent(tiledId) → 事件系统接管（跑脚本弹菜单）
   ============================================================ */
const nearInteraction = ref<{
  id: string;
  tiledId: string;
  name: string;
  action: string;
  label: string;
  icon: string;
  hint: string;
} | null>(null);
const interactionDismissed = ref(false);

function updateNearInteraction(): void {
  const s = state.value;
  if (!s) { if (nearInteraction.value) nearInteraction.value = null; return; }
  const me = s.entities.find((e) => e.side === "player");
  if (!me) { if (nearInteraction.value) nearInteraction.value = null; return; }
  // ★ 数据源：事件配置里的 proximity 点位（哪个 uid → 什么按钮）
  const points = getProximityPoints();
  if (points.length === 0) {
    if (nearInteraction.value) nearInteraction.value = null;
    return;
  }
  let best: typeof nearInteraction.value = null;
  let bestDist = Infinity;
  for (const p of points) {
    // 找该 uid 对应的实体（mapnpc_<uid> / mapmob_<uid>_<ts>）
    const ent = s.entities.find((e) => {
      const id = String(e.id);
      return id === `mapnpc_${p.uid}` || id.startsWith(`mapnpc_${p.uid}_`) || id.startsWith(`mapmob_${p.uid}_`) || id === `mapmob_${p.uid}`;
    });
    if (!ent || ent.alive === false) continue;
    const d = Math.hypot(ent.x - me.x, ent.y - me.y);
    if (d > p.radius) continue;
    if (d < bestDist) {
      bestDist = d;
      best = {
        id: String(ent.id),
        tiledId: p.uid,
        name: String(ent.name || ""),
        action: "proximity",
        label: p.label,
        icon: p.icon,
        hint: p.hint,
      };
    }
  }
  if (best?.id !== nearInteraction.value?.id) {
    nearInteraction.value = best;
    interactionDismissed.value = false;   // 换目标/重新靠近 → 恢复弹出
  }
}

/** 点交互按钮 → 交给事件系统（interact 事件跑脚本） */
async function onInteractionClick(): Promise<void> {
  const it = nearInteraction.value;
  if (!it) return;
  nearInteraction.value = null;
  interactionDismissed.value = true;
  if (it.tiledId) {
    // ★ proximity 按钮接管时不弹聊天面板 → sys_quest_talk 补发 talk 计数
    //   （与 onChatStart 两条分支同口径；通天传授 MSQ202「交付锻造台」talk 锻造大师
    //    uid=256 即此形态，2026-11-20 实测 0/1 卡死后补）
    void sendSysCmdAwait("sys_quest_talk", { uid: it.tiledId, name: it.name }).catch(() => {});
    await fireInteractEvent(it.tiledId);
  }
}

/* ============================================================
   ★ 锻造 / 炼丹 多标签面板
   ------------------------------------------------------------
   「走进锻造大师，弹出"锻造"按钮，点击进入 多标签页"锻造"面板」
   → 事件脚本的"物品售卖"不再是弹货单文字，而是直接打开本面板的售卖页签。
   面板由事件脚本通过 ctx.ui.openShopPanel({mode, tab}) 打开。
   ============================================================ */
const forgePanelOpen = ref(false);
const forgePanelMode = ref<"forge" | "alchemy">("forge");
const forgePanelTab = ref<string>("sell");

/** 打开锻造/炼丹面板（事件脚本 ctx.ui.openShopPanel 调用）
 *  goods：该地图集自带的售卖清单（来自故事包 data/shop.*.json）。
 *         不传时沿用上一次的清单（打造/升级后自动回到面板不会把货架清空）。 */
function openForgeAlchemyPanel(mode: "forge" | "alchemy", tab = "sell", goods?: any[]): void {
  forgePanelMode.value = mode;
  forgePanelTab.value = tab;
  if (Array.isArray(goods)) {
    if (mode === "forge") forgePanelGoods.value = goods;
    else alchemyPanelGoods.value = goods;
  }
  forgePanelOpen.value = true;
  showSystemPanel.value = false;
}

/** 关闭 */
function closeForgeAlchemyPanel(): void {
  forgePanelOpen.value = false;
}

/** 售卖页签的购买（走 sys_shop_buy） */
function onForgeBuy(g: any, n: number): void {
  void onSysBuyItem(g, n);
}

/** 物品打造 / 开始炼丹：三种输入方式 */
function onForgeCraftInput(): void {
  forgePanelOpen.value = false;
  void runForgeOp("craft", "input");
}
function onForgeCraftRandom(): void {
  forgePanelOpen.value = false;
  void runForgeOp("craft", "random");
}
function onForgeCraftBlueprint(): void {
  forgePanelOpen.value = false;
  void runForgeOp("craft", "blueprint");
}

/** ★ 升级装备（面板内选好目标 → 交给事件脚本执行） */
function onForgeUpgradeItem(item: any): void {
  forgePanelOpen.value = false;
  void runForgeOp("upgrade", item);
}

/** ★ 溶解装备 / 丹药 */
function onForgeDissolveItem(item: any): void {
  forgePanelOpen.value = false;
  void runForgeOp("dissolve", item);
}

/** ★ 面板操作统一入口（forgeOps 的依赖注入点） */
async function runForgeOp(kind: "craft" | "upgrade" | "dissolve", arg: any): Promise<void> {
  const mode = forgePanelMode.value;
  const tab = forgePanelTab.value || "craft";
  const deps = forgeOpsDeps();
  try {
    if (kind === "craft") {
      await opCraft(deps, mode, arg as "input" | "random" | "blueprint");
    } else if (kind === "upgrade") {
      await opUpgrade(deps, arg);
    } else {
      await opDissolve(deps, mode, arg);
    }
  } catch (e: any) {
    console.warn("[forgeOps] 操作失败：", e);
    // ★ 第二参是毫秒不是颜色（同 forgeOpsDeps.toast 的坑）
    showToast("操作失败：" + String(e?.message || e));
  } finally {
    // ★ 打造入口会先关面板（避免遮挡输入/选择弹窗），操作结束后回到面板，
    //   否则玩家每打一件东西都要重新走过去找 NPC。
    if (!forgePanelOpen.value) openForgeAlchemyPanel(mode, tab);
  }
}

/** ★ forgeOps 依赖注入 */
function forgeOpsDeps(): ForgeOpsDeps {
  return {
    // ★ 等后端回执：打造/升级/溶解成功与否只有后端知道（金钱不足、物品不在背包…）
    cmd: (action, params) => sendSysCmdAwait(action, params || {}, 8000),
    aiGenerate: (agent, prompt, timeoutMs) => eventAgentRun(agent, prompt, { timeoutMs }),
    bagList: async () => eventBagList(),
    bagRemove: async (name, count) => eventBagRemove(name, count),
    // ★ fix（升级无反应）：showToast 第二参是【毫秒】，不是颜色 ——
    //   原来 `showToast(text, color)` 把 "white"/"red" 当 setTimeout 的 ms →
    //   setTimeout(fn, "white") = 0ms → toast 在下一帧渲染前就被清空 →
    //   「材料不足」等提示一闪即逝（实测 DOM 从未出现 .hud-toast）→
    //   玩家点升级只看到面板关闭，没有任何反馈。
    toast: (text, _color) => showToast(text),
    subtitle: (text, ms) => {
      showToast(text);
      if (state.value) state.value.events.push(`[字幕] ${text}`);
    },
    event: (text) => {
      if (state.value) state.value.events.push(`[事件] ${text}`);
      console.info("[forge]", text);
    },
    confirm: (opts) => evConfirmOpen(opts),
    select: (opts) => evSelectOpen(opts),
    prompt: (opts) => evPromptOpen(opts),
    notice: (opts) => evNoticeOpen(opts),
    playerLevel: () => Math.max(1, Math.round(Number((state.value?.playerCard as any)?.level) || 1)),
    money: () => sysGold.value,
  };
}

/** 关闭交互提示（下次靠近再弹） */
function onInteractionDismiss(): void {
  interactionDismissed.value = true;
}

/** 任务数据（宿主 state.questView 权威，前端只读） */
const questView = computed<any>(() => (state.value as any)?.questView || { available: [], active: [], done: [], turned: [], playerLevel: 1 });
const questAsking = computed<boolean>(() => !!(state.value as any)?._questAsking);
const questAiText = computed<string>(() => String((state.value as any)?.questAiText || ""));

/* ---------------- ★ 主线任务链（宿主 state.chainView 权威，前端只读） ----------------
 * 链视图由 entry.ts 的 buildChainView 每 tick 重算；前端只渲染 + 发 sys_chain_* 命令。
 * 引擎负责：分支抉择、失败分支、暂停/继续、放弃=失败、链间前置解锁。 */
const chainView = computed<any>(() => (state.value as any)?.chainView || {
  chains: [], playerLevel: 1, mainDone: 0, mainTotal: 0, sideDone: 0, sideTotal: 0,
});

let questGenTried = false;   // 每次进段重置：开板时可用清单为空 → AI 生成一次（免播种定义源）
function onQuestOpen(): void {
  if (!nearBoard.value) return;
  runSysCmd("sys_quest_board", {});
  // ★ 同时拉主线链视图（链定义在 pluginData.chain_defs，引擎侧恢复进度后重算）
  runSysCmd("sys_chain_board", {});
  questOpen.value = true;
  // ★ 任务栏（2026-12-08）：convoy 无播种 quest_defs——可接清单为空时 AI 按当前段生成一次（不可用走宿主兜底池）
  const avail = ((state.value as any)?.questView?.available || []) as any[];
  if (!avail.length && !questGenTried) {
    questGenTried = true;
    void requestAiQuests(3);
    window.setTimeout(() => runSysCmd("sys_quest_board", {}), 2500);
  }
}
function onQuestAccept(id: string): void {
  sfx.questAccept();
  runSysCmd("sys_quest_accept", { id });
  // ★ 任务栏（2026-12-08）：接完立即把目标生成本段（交谈 NPC/任务怪/采集点/目的地标记）
  window.setTimeout(() => {
    const segRef = parseSegmentLevel(currentLevelName.value);
    if (!segRef) return;
    const ensured = ensureQuestTargetsInSegment(state.value, windowKeyOf(segRef));
    if (ensured.spawnedMob) bumpLocalMobsEpoch();
    if (ensured.spawned.length) showToast(`任务目标已在本路段就位：${ensured.spawned.length} 处`);
  }, 600);
}
function onQuestTurnin(id: string): void { sfx.questDone(); runSysCmd("sys_quest_turnin", { id }); }
function onQuestAbandon(id: string): void { runSysCmd("sys_quest_abandon", { id }); }
function onQuestArrive(id: string): void { runSysCmd("sys_quest_arrive", { id }); }
function onQuestAsk(id: string, question: string): void {
  void runSysCmdAsync("sys_quest_ask", { id, question }, 40000).then((r) => { if (r) showToast(r); });
}
/** ★ AI 生成委托：把本故事实体名册（npc_ex + 故事角色）一起传给后端 ——
 *  没名册时模型只能瞎编目标名（实测编出「灰雾鼠/失败败草」这类名册外目标）。 */
async function requestAiQuests(n: number): Promise<void> {
  let roster: any = undefined;
  try { roster = await loadEntityRoster(); } catch { /* 名册读不到就不带 */ }
  void runSysCmdAsync("sys_quest_generate", { n, roster }, 60000).then((r) => { if (r) showToast(r); });
}
function onQuestGenerate(): void { void requestAiQuests(3); }

/* ---- 主线链操作 ---- */
/**
 * ★ 链操作后补刷委托视图（2026-12-12 实测缺口）：
 *   宿主 buildQuestView 只在 `sys_quest_*` 系列 action 里重算（tick 里那次对链节点不生效），
 *   而链节点接取/交付走 `sys_chain_*` → 接完任务后 questView.active 仍是空的，
 *   表现：面板「⏳ 进行中」看不到这条任务、questGoToDest 找不到它、
 *   ensureQuestTargetsInSegment 不为它生成目标 → 玩家接了任务没法寻路。
 *   （实测：点「开始」后 questView.active=0，重开一次任务板发 sys_quest_board 才出现 MSQ101。）
 *   所以每个会改变任务状态的链操作后补发一次 sys_quest_board。
 */
function refreshQuestViewAfterChain(): void {
  window.setTimeout(() => runSysCmd("sys_quest_board", {}), 250);
}
function onChainStart(id: string): void { runSysCmd("sys_chain_start", { id }); refreshQuestViewAfterChain(); }
function onChainChoose(id: string, node: string): void { runSysCmd("sys_chain_choose", { id, node }); refreshQuestViewAfterChain(); }
function onChainAccept(id: string, node: string): void { runSysCmd("sys_chain_node_accept", { id, node }); refreshQuestViewAfterChain(); }
function onChainTurnin(id: string, node: string): void { runSysCmd("sys_chain_turnin", { id, node }); refreshQuestViewAfterChain(); }
function onChainPause(id: string, node: string): void { runSysCmd("sys_chain_pause", { id, node }); }
function onChainResume(id: string, node: string): void { runSysCmd("sys_chain_resume", { id, node }); }
/** ★ 2026-12-12 主线节点操作兜底解析：旧会话里 chainView / chainBoard / questBoard
 *  可能不同步，单靠 questId 或单靠 nodeId 都会扑空。这里统一做三级回退。 */
function resolveChainNode(questId: string, chainId?: string, nodeId?: string, nodeArg?: any): any {
  const chains = ((chainView.value?.chains || []) as any[]);
  if (chainId) {
    const c = chains.find((x: any) => String(x?.id) === String(chainId));
    const n = (Array.isArray(c?.nodes) ? c.nodes : []).find(
      (x: any) => String(x?.id) === String(nodeId) || String(x?.questId) === String(questId),
    );
    if (n) return n;
  }
  const byQuest = chains
    .flatMap((c: any) => (Array.isArray(c?.nodes) ? c.nodes : []))
    .find((n: any) => String(n?.questId) === String(questId) || (!!nodeId && String(n?.id) === String(nodeId)));
  if (byQuest) return byQuest;
  // 会话里 chainView 可能是上一版链定义 — 再查一次宿主链定义（chainBoard 不进存档但每次命令会重建）
  for (const c of ((state.value?.chainBoard || []) as any[])) {
    const n = (Array.isArray(c?.nodes) ? c.nodes : []).find(
      (x: any) => String(x?.quest?.id) === String(questId)
        || String(x?.id) === String(nodeId)
        || String(x?.questId) === String(questId),
    );
    if (n) return { ...n, questId: String(n?.quest?.id || questId), chainId: String(c?.id || "") };
  }
  if (nodeArg) return nodeArg;
  // 最后回退到委托板定义（quest_defs 里有标题/目标就能生成任务目标）
  return ((state.value?.questBoard || []) as any[]).find((q: any) => String(q?.id) === String(questId)) || null;
}

function normalizeChainExtraQuest(node: any, questId: string): any {
  if (!node) return undefined;
  const def = ((state.value?.questBoard || []) as any[]).find((q: any) => String(q?.id) === String(questId));
  const objectives = Array.isArray(node.objectives) && node.objectives.length
    ? node.objectives
    : (Array.isArray(def?.objectives) ? def.objectives : []);
  return {
    ...(def || {}),
    ...node,
    id: questId,
    questId,
    status: "active",
    objectives,
  };
}

/** ★ 放弃链节点：必须等回执并展示，否则「点了没反应」无法区分是没发命令还是后端拒绝。
 *  2026-12-12 第三轮用户截图缺陷：旧会话节点 id 漂移时 sys_chain_abandon 静默拒绝。 */
async function onChainAbandon(id: string, node: string, questId?: string, chainNode?: any): Promise<void> {
  let chainId = String(id || "");
  let nodeId = String(node || "");
  const qid = String(questId || chainNode?.questId || "");
  if ((!chainId || !nodeId) && qid) {
    const found = resolveChainNode(qid, chainId || undefined, nodeId || undefined, chainNode);
    if (found) {
      if (found.chainId) chainId = String(found.chainId);
      if (found.id && !nodeId) nodeId = String(found.id);
    }
  }
  const resp = await sendSysCmdAwait("sys_chain_abandon", {
    id: chainId,
    node: nodeId,
    questId: qid,
  });
  if (resp) {
    showToast(resp);
    sysNotice.value = resp;
  }
  refreshQuestViewAfterChain();
}
function onChainRetry(id: string): void { runSysCmd("sys_chain_retry", { id }); refreshQuestViewAfterChain(); }
/** ★ 主线节点寻路：链节点已注入委托系统，questGoToDest 按 questId 就能查到目的地。
 *  ★ 2026-12-10 修「车队残骸进行中点寻路报没有可寻路的目的地」：refreshQuestViewAfterChain
 *    是异步的，用户立刻点寻路时 questView.active 还没有链节点。这里把 chainView 节点
 *    作为 extraQuest 透传，强制补刷目标并直接走路标。
 *  ★ 2026-12-12 第三轮：QuestPanel 透传 chainId/nodeId/node，三级回退防旧会话扑空。 */
function onChainGo(questId: string, chainId?: string, nodeId?: string, nodeArg?: any): void {
  runSysCmd("sys_quest_board", {});
  const node = resolveChainNode(questId, chainId, nodeId, nodeArg);
  questGoToDest(questId, normalizeChainExtraQuest(node, questId));
}

/* ---------------- ★ game.md 对话功能：靠近角色触发出聊按钮 ---------------- */
/** 可对话的最近角色（非敌人），随 tick 10Hz 刷新 */
const nearChat = ref<{ id: string; name: string; avatarPath?: string } | null>(null);
const CHAT_RADIUS_M = 2.5; // 玩家与角色对话触发半径（米）——放宽以便靠近 ally 就提示

/** 更新 nearChat：找最近的可对话角色（非 enemy 阵营、alive） */
function updateNearChat(): void {
  const s = state.value;
  if (!s) {
    if (nearChat.value) nearChat.value = null;
    return;
  }
  const me = s.entities.find((e) => e.side === "player");
  if (!me) { if (nearChat.value) nearChat.value = null; return; }

  let best: typeof nearChat.value = null;
  let bestDist = CHAT_RADIUS_M;
  // ★ 有 proximity 交互点的实体（锻造大师/炼丹炉/假人）不显示「💬 聊天」——
  //   它们由「🔨 锻造」「🔥 炼丹」「⚔ 对打」按钮接管，避免同时出两个按钮。
  const proximityUids = new Set(getProximityPoints().map((p) => p.uid));
  for (const e of s.entities) {
    if (e.side === "enemy" || !e.alive || e.side === "player") continue;
    // ★ 任务板不是人：不进「💬 聊天」，改由「📜 任务」按钮接管
    if (BOARD_NAME_RE.test(String(e.name || ""))) continue;
    // ★ 可拾取物（斧头等）不是对话对象，靠近只出「是否拾取」提示
    if ((e as any).pickupItem) continue;
    // ★ proximity 交互点：交给专属按钮
    const eid = String(e.id);
    const tiledId = eid.startsWith("mapnpc_") ? eid.slice(7).split("_")[0]
      : eid.startsWith("mapmob_") ? eid.slice(7).split("_")[0] : "";
    if (tiledId && proximityUids.has(tiledId)) continue;
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < bestDist) { bestDist = d; best = { id: e.id, name: e.name, avatarPath: e.avatarPath }; }
  }
  if (best?.id !== nearChat.value?.id) nearChat.value = best;
}

/* ---------------- ★ 空间副本互动点（2026-12-14 M4）：靠近出「互动」按钮 → 好感度变动 ---------------- */
/** 最近的副本互动实体（spaceguest_ 前缀，agent 答应邀请后落地的那个），10Hz 随 tick 刷新 */
const nearSpacePoint = ref<{ id: string; name: string; desc: string } | null>(null);
const SPACE_POINT_RADIUS_M = 2.5;
/** ★ 2026-12-18：已经打过招呼的客人（去重用，普通 Set 即可） */
const dungeonGuestSeen = new Set<string>();
/** ★ 客人**主动搭话**（2026-12-18 用户需求：邀请的故事角色进副本后会主动跟用户交互，如说句话）
 *   宿主在邀请成功时把角色的应答记进 state.dungeonGuestLines[副本key]，
 *   这里在**第一次见到他**时把那句话用气泡放出来（角色自己开口，不是玩家点的）。 */
function dungeonGuestGreet(s: any): void {
  const key = String((s as any)?.dungeonContext?.key || "");
  const lines = ((s as any)?.dungeonGuestLines || {})[key];
  if (!Array.isArray(lines)) return;
  for (const e of (s.entities || [])) {
    const eid = String(e?.id || "");
    if (!eid.startsWith("spaceguest_")) continue;
    if (dungeonGuestSeen.has(eid)) continue;
    dungeonGuestSeen.add(eid);
    const oid = String((e as any)?.originRoleId || "");
    const hit = [...lines].reverse().find((l: any) => String(l?.roleId || "") === oid) || lines[lines.length - 1];
    const txt = String(hit?.text || "").trim();
    if (txt) showDungeonBubble(String(hit?.who || e?.name || "客人"), txt);
  }
}
function updateNearSpacePoint(): void {
  const s = state.value;
  const inSpace = !!(s as any)?.dungeonContext && String((s as any).dungeonContext.kind) === "space";
  if (!s || !inSpace) { if (nearSpacePoint.value) nearSpacePoint.value = null; return; }
  const me = s.entities.find((e) => e.side === "player");
  if (!me) { if (nearSpacePoint.value) nearSpacePoint.value = null; return; }
  // ★ 客人进副本 → 主动搭话
  dungeonGuestGreet(s);
  let best: typeof nearSpacePoint.value = null;
  let bestDist = SPACE_POINT_RADIUS_M;
  for (const e of s.entities) {
    if (!String(e.id || "").startsWith("spaceguest_")) continue;
    if (e.alive === false) continue;
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < bestDist) {
      bestDist = d;
      best = { id: String(e.id), name: String(e.name || "互动点"), desc: String((e as any).desc || "互动一下") };
    }
  }
  if ((best?.id || "") !== (nearSpacePoint.value?.id || "")) nearSpacePoint.value = best;
}
/* ---------------- ★ 副本交互点探查（2026-12-14 M1f） ---------------- */
/** ★ 2026-12-18：AI 托管的角色走到副本交互点 → 真正触发一次交互（对话给内容 / 拾取给物品） */
registerDungeonInteractHandler((t) => {
  const _ni = normalizeInteract({ kind: t.name, type: t.type, desc: t.desc });
  void (async () => {
    const resp = await sendSysCmdAwait("sys_dungeon_interact", {
      name: t.name, desc: t.desc, action: _ni.action, type: _ni.type, say: _ni.say,
      items: JSON.stringify(_ni.items || []),
    }, 60000);
    if (!resp) return;
    if (_ni.type === "dialog") {
      showDungeonBubble(t.name, resp);
    } else {
      showToast(resp, 2400);
    }
  })();
});
/** 最近的副本探查点（地图 NPC 里的 dungeonInteract 标记；不进实体、只做热点） */
const nearDungeonPoint = ref<{ name: string; desc: string; action: string; type: string; say: string; items: string; seq: number; x: number; y: number } | null>(null);
/** ★ 剧情副本弹窗（待补④）：进剧情副本自动弹；入场剧情 + 触发剧情都进这里的记录 */
const dungeonStoryOpen = ref(false);
const dungeonStoryLog = ref<Array<{ who: string; text: string }>>([]);
const DUNGEON_POINT_RADIUS_M = 2.5;
function updateNearDungeonPoint(): void {
  const s = state.value;
  const inDungeon = !!(s as any)?.dungeonContext;
  if (!s || !inDungeon) { if (nearDungeonPoint.value) nearDungeonPoint.value = null; return; }
  const me = s.entities.find((e) => e.side === "player");
  if (!me) { if (nearDungeonPoint.value) nearDungeonPoint.value = null; return; }
  let best: typeof nearDungeonPoint.value = null;
  let bestDist = DUNGEON_POINT_RADIUS_M;
  for (const npc of ((mapCfg.value?.npcs || []) as any[])) {
    if (!(npc as any)?.dungeonInteract) continue;
    const d = Math.hypot(Number(npc.x) - me.x, Number(npc.y) - me.y);
    if (d < bestDist) {
      bestDist = d;
      best = {
        name: String(npc.fullName || npc.name || "痕迹"),
        desc: String((npc as any).dungeonInteractDesc || ""),
        action: String((npc as any).dungeonInteractAction || "explore"),
        // ★ 2026-12-18：交互点类型（dialog 对话 / loot 拾取）+ 可读内容 + 掉落物
        type: String((npc as any).dungeonInteractType || ""),
        say: String((npc as any).dungeonInteractSay || ""),
        items: String((npc as any).dungeonInteractItems || ""),
        // ★ 剧情段序（宿主按 seq 顺序推进剧情点）
        seq: Number((npc as any).dungeonStorySeq) || 0,
        x: Number(npc.x) || 0,
        y: Number(npc.y) || 0,
      };
    }
  }
  if ((best?.name || "") !== (nearDungeonPoint.value?.name || "")) nearDungeonPoint.value = best;
  // ★ 2026-12-18：把副本交互点**交给 AI** → 托管中的角色会自己走过去交互
  const _pts: DungeonAiTarget[] = (((mapCfg.value?.npcs || []) as any[])
    .filter((n: any) => n?.dungeonInteract)
    .map((n: any) => ({
      id: `${DUNGEON_PT_PREFIX}${String(n.fullName || n.name || "痕迹")}`,
      name: String(n.fullName || n.name || "痕迹"),
      x: Number(n.x) || 0,
      y: Number(n.y) || 0,
      type: String(n.dungeonInteractType || ""),
      desc: String(n.dungeonInteractDesc || ""),
    })));
  setDungeonAiTargets(_pts);
}

/** ★ 物件当前状态（开灯/关灯按钮显示用；宿主权威 state.dungeonPointStates） */
function dungeonPointState(name: string): string {
  const ps: any = (state.value as any)?.dungeonPointStates;
  const key = String((state.value as any)?.dungeonContext?.key || "");
  return String(ps?.[key]?.[name] || "off");
}

/** ★ 开灯 / 关灯（toggle 探查点）：宿主切状态 + 检查 state 规则（违规即失败） */
async function onDungeonToggle(name: string): Promise<void> {
  const resp = await sendSysCmdAwait(
    "sys_dungeon_interact",
    { name, desc: nearDungeonPoint.value?.desc || "", action: "toggle" },
    8000,
  );
  if (!resp) { showToast("没什么反应。", 1800); return; }
  // 剧情弹窗也记一笔（灯亮了/灭了是场景变化）
  dungeonStoryLog.value.push({ who: name, text: resp });
  showToast(resp, 2200);
}

/** 探查一次 → 宿主返回描述 + 首次给线索物品 */
async function onDungeonExplore(): Promise<void> {
  const pt = nearDungeonPoint.value;
  if (!pt) return;
  // ★ 2026-12-18：交互点类型化 —— 把 type / say / items 一起发给宿主，
  //   宿主按 type 分派（dialog 返回可读内容 / loot 给食物饮料类物品）。
  const _ni = normalizeInteract({
    kind: pt.name,
    type: pt.type || "",
    desc: pt.desc,
    say: pt.say,
    action: pt.action,
    items: (() => { try { return JSON.parse(pt.items || "[]"); } catch { return []; } })(),
  });
  const resp = await sendSysCmdAwait(
    "sys_dungeon_interact",
    {
      name: pt.name, desc: pt.desc, action: _ni.action, seq: pt.seq || 0,
      type: _ni.type, say: _ni.say,
      items: JSON.stringify(_ni.items || []),
    },
    60000,
  );
  // ★ 诡异副本：心结点（宿主回 CHOICE:<json>）→ 剧情弹窗进入「选择」态
  if (resp && resp.startsWith("CHOICE:")) {
    try {
      const c = JSON.parse(resp.slice("CHOICE:".length));
      dungeonChoice.value = { who: c.who, text: c.text, options: Array.isArray(c.options) ? c.options : [] };
      dungeonStoryLog.value.push({ who: String(c.who || "？？？"), text: String(c.text || "") });
      dungeonStoryOpen.value = true;
    } catch { /* 解析失败 → 落回普通剧情 */ }
    return;
  }
  // ★ 商店动作（缺口④）：宿主回 SHOP_OPEN:<名字> → 切系统面板到「商城」页签
  if (resp && resp.startsWith("SHOP_OPEN:")) {
    sysPanelTab.value = "shop";
    showSystemPanel.value = true;
    showToast(`在「${resp.slice("SHOP_OPEN:".length)}」看了看货架`, 2000);
    return;
  }
  // ★ 修车（待补⑥）：宿主回 REPAIR:<vehicleId> → 前端把该车耐久回满（车库权威在前端）
  if (resp && resp.startsWith("REPAIR:")) {
    const vid = resp.slice("REPAIR:".length);
    const card = getVehicle(vid);
    if (card) {
      updateVehicle(vid, { durability: 100 });
      showToast(`把「${card.name}」修好了`, 2200);
    } else {
      showToast("车找不到了", 2000);
    }
    return;
  }
  // ★ 存物（待补⑥）：宿主回 STORE_OPEN → 打开纳戒页签
  if (resp === "STORE_OPEN") {
    sysPanelTab.value = "ring";
    showSystemPanel.value = true;
    showToast("打开纳戒整理物资", 2000);
    return;
  }
  // ★ 2026-12-18：**对话型** → 气泡直接说话（不弹窗挡视野）；**拾取型** → toast 报获得
  if (resp) {
    if (_ni.type === "dialog") {
      showDungeonBubble(pt.name, resp);
      dungeonStoryLog.value.push({ who: pt.name, text: resp });
      return;
    }
    if (_ni.type === "loot") {
      showToast(resp, 2600);
      dungeonStoryLog.value.push({ who: pt.name, text: resp });
      return;
    }
    dungeonStoryLog.value.push({ who: pt.name, text: resp });
    dungeonStoryOpen.value = true;
    return;
  }
  showToast("这里没什么特别的。", 2600);
}

/** 互动一次 → 好感度 +3（按实体名找回对应角色卡 id 记账） */
async function onSpaceInteract(): Promise<void> {
  const pt = nearSpacePoint.value;
  if (!pt || dungeonInviteBusy.value) return;
  dungeonInviteBusy.value = true;
  try {
    const card = (state.value?.npcCards || []).find((c: any) => String(c.name) === pt.name);
    // ★ 地点互动加成（2026-12-14 M1e）：同一个互动按钮，在不同地点涨幅不同
    //   （咖啡店/餐馆/别墅/个人异空间这类私密安静的地方更容易升温）
    const dc: any = (state.value as any)?.dungeonContext || {};
    const delta = interactDelta(String(dc.subtype || ""));
    const roleId = String(card?.id || pt.name);
    // ★ 2026-12-18：交谈 → 角色**回一句话**（气泡）+ 好感度 +（宿主一次做完）
    const talk = await sendSysCmdAwait("sys_guest_talk", {
      roleId,
      delta,
      reason: pt.desc || "空间互动",
    }, 45000);
    if (talk) {
      try {
        const j = JSON.parse(talk);
        if (j?.line) showDungeonBubble(pt.name, String(j.line));
        const a = j?.aff;
        if (a) showToast(`好感度 ${a.value}·${a.tier}${a.tierChanged ? " ↑" : ""}`, 2600);
      } catch {
        showToast(talk, 2500);
      }
      return;
    }
    // ★ 兜底：聊天动作不可用 → 仍走纯好感度
    const resp = await sendSysCmdAwait("sys_affinity_change", {
      roleId,
      delta,
      reason: pt.desc || "空间互动",
    }, 8000);
    if (resp) showToast(resp, 2500);
  } finally {
    dungeonInviteBusy.value = false;
  }
}

/* ---------------- ★ game.md 对话功能：聊天状态 ---------------- */
interface ChatMessage { speaker: string; avatar?: string; text: string; mine?: boolean; }
// chatPhase: "idle" = 等待用户操作 | "options" = 显示AI选项等待选择 | "pending" = 等待agent响应
const chatActive = ref(false);
const chatMessages = ref<ChatMessage[]>([]);
const chatInputText = ref("");
const chatListening = ref(false);    // 语音识别中
const chatVoiceError = ref("");      // 语音识别错误信息
const chatPending = ref(false);          // 等 agent 响应（角色发言中）
const chatPhase = ref<"idle" | "options" | "pending">("idle"); // 对话阶段
const chatNpcId = ref("");
const chatNpcName = ref("");
// ★ 车队招募（2026-12-07 载具功能设计）：中立/友方对话对象可招募入队（队伍载具页签管理）
const chatCanRecruit = computed(() => {
  if (!chatActive.value || !chatNpcId.value) return false;
  if (garage.squad.recruited.includes(chatNpcId.value)) return false;
  const e = ((state.value?.entities || []) as any[]).find((x) => x.id === chatNpcId.value);
  const side = String(e?.side || "");
  return side === "neutral" || side === "ally" || side === "spectator";
});
function onSysRecruitChatNpc(): void {
  const uid = chatNpcId.value;
  if (!uid) return;
  recruitUid(uid);
  sendTick("convoy_recruit", { uid, name: chatNpcName.value });
  showToast(`${chatNpcName.value || uid} 已加入队伍（队伍载具页签可管理）`);
}
// ★ 2026-12-02 NPC 交易面板（B 步）：聊天面板 header「🤝 交易」打开
const tradeOpen = ref(false);
// ★ 聊天面板自身全屏（同系统面板 ⛶ 语义：浮窗 ↔ 铺满游戏视口，纯布局切换）
const chatFullscreen = ref(false);
function onTradeNpcLine(text: string): void {
  if (!text) return;
  chatMessages.value.push({ speaker: chatNpcName.value || "NPC", text });
}
const chatAgentResp = ref("");           // agent 上一句台词
const chatOptions = ref<string[]>([]);   // AI 生成的 3 个发言选项
const chatError = ref("");               // agent 调用失败的错误消息（显示在面板顶部醒目提示）
async function onChatStart() {
  const npc = nearChat.value;
  if (!npc) return;
  // ★ 事件系统优先：nearChat.id 形如 "mapnpc_<tiledId>_<ts>"，取第 2 段当 Tiled object id
  //   命中事件 → 事件系统接管本次交互（不再弹聊天面板）
  const tiledId = String(npc.id).split("_")[1] || "";
  if (tiledId) {
    await fireInteractEvent(tiledId);
    // 事件触发过（flag 变化）就不再弹普通聊天 —— 简化判定：事件引擎内部防重入，
    // 若本次命中了事件，引擎的 console 会打日志；这里无法直接得知，用启发式：
    // 只要 tiledId 对应本图事件文件的 interact uid，就不弹聊天。
    if (eventUidsHas(tiledId)) {
      // ★ 事件接管时 sys_chat 不会发 → talk 类任务进度钩子收不到；
      //   补一条 sys_quest_talk 让后端 noteQuestTalk 记数（链 talk 目标依赖此通道）
      void sendSysCmdAwait("sys_quest_talk", { uid: tiledId, name: npc.name }).catch(() => {});
      return;
    }
  }
  chatNpcId.value = npc.id;
  chatNpcName.value = npc.name;
  // ★ 弹聊天面板的 NPC 同样补发 talk 计数（2026-11-20 药铺夜灯 0/1 实测）：
  //   noteQuestTalk 只挂在 sys_chat「玩家真正发送」与 sys_quest_talk「事件接管」两条通道上，
  //   玩家打开面板但没发送（或事件未加载走普通聊天）时进度永远 0/1。
  //   「打开对话」就该算对话过——任务 NPC 有任务目标 uid 精确匹配，非目标 NPC 发了也无人认领，无副作用。
  if (tiledId) void sendSysCmdAwait("sys_quest_talk", { uid: tiledId, name: npc.name }).catch(() => {});
  chatMessages.value = [];
  chatInputText.value = "";
  chatPending.value = false;
  chatAgentResp.value = "";
  chatOptions.value = [];
  chatPhase.value = "idle";
  chatError.value = "";
  chatVoiceError.value = "";
  stopChatVoice();
  chatActive.value = true;
  // ★ game.md 对话功能：开场自动让角色先发言（用户进入对话默认看 AI 角色开腔）
  await triggerChatSpeak("response");
  // ★ UX：首发完成后 0.4s 自动出 AI 推荐选项——用户进对话立刻看到3 选项，不必额外操作
  //   （避免"我点了聊天但只看到3 个底栏按钮，不知道要再点发言"的迷茫）
  window.setTimeout(async () => {
    if (chatActive.value && chatNpcId.value === npc.id && chatPhase.value === "idle" && !chatPending.value) {
      await triggerChatSpeak("options");
    }
  }, 400);
}

/**
 * ★ 对话结果配对：sys_chat 由宿主代发给插件后端（entry.ts/entry.js），
 *   后端调 ctx.tsApi.agent.run("task-speaker-agent") 真实请求大模型，
 *   把结果写进 state.chatResult{reqId,...} 再随 state 回推。
 *   HTTP 回包会被后续 tick 覆盖，所以前端必须按 reqId 在这里配对取回。
 */
const chatResultWaiters: Array<{ reqId: string; resolve: (r: any) => void; timer: number }> = [];
function waitChatResult(reqId: string, timeoutMs = 45000): Promise<any> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      const i = chatResultWaiters.findIndex((w) => w.reqId === reqId);
      if (i >= 0) chatResultWaiters.splice(i, 1);
      resolve({ ok: false, error: "对话超时（宿主未回推 chatResult，请确认后端已注册 task-speaker-agent）" });
    }, timeoutMs);
    chatResultWaiters.push({ reqId, resolve, timer });
  });
}
function notifyChatResult(res: any): void {
  const rid = String(res?.reqId || "");
  if (!rid) return;
  const i = chatResultWaiters.findIndex((w) => w.reqId === rid);
  if (i < 0) return;
  const w = chatResultWaiters[i];
  chatResultWaiters.splice(i, 1);
  window.clearTimeout(w.timer);
  w.resolve(res);
}

/**
 * 调用角色发言器 agent（task-speaker-agent）
 * ★ 统一走宿主通道：iframe → sendTick("sys_chat") → 宿主 → /plugin/tick →
 *   插件后端 ctx.tsApi.agent.run（真实大模型）→ state.chatResult 回推。
 *   与「插件安装后」链路完全一致；--conn 拟真宿主桩也走同一条（桩把 agent 请求代理到后端）。
 * mode: "options" = 请求生成3个发言选项 | "response" = 请求角色继续发言
 */
async function triggerChatSpeak(mode: "options" | "response" = "response", userText?: string) {
  if (!chatNpcId.value) return;
  chatPending.value = true;
  chatPhase.value = "pending";
  chatError.value = "";
  const reqId = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    const npcEntity = (state.value?.entities || []).find((e: any) => e.id === chatNpcId.value);
    const isNeutralSide = npcEntity?.side === "neutral";
    const roleEntry = ((state.value as any)?.roles || []).find(
      (r: any) => String(r?.id) === chatNpcId.value || String(r?.name) === chatNpcId.value,
    );
    const entityName = String(npcEntity?.name || "").trim();
    // ★ 身份判定与 entry.ts 同口径：有角色卡 / 有实体名 → 用自己的身份说话；
    //   只有「无卡无名的中立实体」才是旁白（城镇地图 NPC 不是旁白！）
    const hasIdentity =
      !!roleEntry?.name ||
      (entityName !== "" && entityName !== "NPC") ||
      (chatNpcName.value !== "" && chatNpcName.value !== "NPC");
    const isNeutral = isNeutralSide && !hasIdentity;
    const roleName = isNeutral ? "旁白" : (roleEntry?.name || entityName || chatNpcName.value);

    sendTick("sys_chat", {
      reqId,
      npcId: chatNpcId.value,
      npcName: roleName,
      userText: userText ?? null,
      lastResp: chatAgentResp.value || "",
      mode,
    });
    const res = await waitChatResult(reqId);
    if (!res?.ok) throw new Error(String(res?.error || "角色发言器调用失败"));
    if (mode === "options") {
      const options = Array.isArray(res.options) ? res.options.slice(0, 3).map((x: any) => String(x)) : [];
      if (options.length === 0) throw new Error("agent 未返回有效选项");
      chatOptions.value = options;
      chatPhase.value = "options";
    } else {
      const raw = String(res.text || "").trim();
      if (!raw) throw new Error("agent 返回空台词");
      const speaker = String(res.speaker || roleName);
      chatMessages.value.push({ speaker, text: raw, avatar: roleEntry?.avatarPath });
      chatAgentResp.value = raw;
      chatPhase.value = "idle";
      // 同步到宿主聊天框
      sendChat(speaker, raw, roleEntry?.avatarPath);
    }
  } catch (e: any) {
    // ★ 调用失败 → 显示红色错误提示，不兜底台词
    chatError.value = String(e?.message || e || "调用角色发言器失败");
    chatPhase.value = "idle";
  } finally {
    chatPending.value = false;
  }
}

/* ============== AI 大脑 LLM 通道（v0.2 B 阶段） ==============
 * 复用 chatResultWaiters 机制，但用单独的 brainLLMReqId 前缀避免和对话冲突。
 * 走 sendTick("sys_brain", ...) → 宿主 agent（task-ai-brain-agent）→ state.chatResult 回推。
 * 真实大模型返回 {"action":{...}, "goal":...} 格式的 JSON。
 */
const brainResultWaiters: Array<{ reqId: string; resolve: (r: any) => void; timer: number }> = [];
/** ★ 全局闸门：state.chatResult 是**单槽位**（后写入覆盖先写入），
 *  多个 AI 角色同时发起 brain 请求会互相覆盖 → 必有一个永远等不到回包。
 *  故同一时刻只允许一个 brain 请求在途；拿不到闸门的角色直接返回空串走程序化兜底
 *  （brain.ts fallbackDecision），不发起请求也不占用时间。 */
let brainBusy = false;
/** ★ 诊断计数器（暴露到 __FS_DEBUG__.brain，短信回复链路排障用）：
 *  calls = 进入 callBrainLLM 的次数；sent = 实际 sendTick("sys_brain") 次数；
 *  busySkips = 因 brainBusy=true 被闸门挡掉的次数。sent=0 且 calls>0 → 闸门问题；
 *  calls=0 → 上游（replyToPlayerSms/callBrainDetailed）没走到这里。 */
const brainDiag = { calls: 0, sent: 0, busySkips: 0, lastCallAt: 0 };

/** ★ 把 brain 诊断写到插件数据（宿主 /plugin/data op=get dataKey=brain_diag 可读）——
 *  5175 下 iframe 跨域，console 抓不到；这是唯一能把「前端到底走到哪一步」暴露出来的通道。 */
async function persistBrainDiag(stage: string): Promise<void> {
  try {
    await toonflowJsApi.pluginData.set("brain_diag", {
      stage,
      ...brainDiag,
      busy: brainBusy,
      waiters: brainResultWaiters.length,
      at: Date.now(),
    });
  } catch {
    /* ignore */
  }
}
function waitBrainResult(reqId: string, timeoutMs = 8000): Promise<any> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      const i = brainResultWaiters.findIndex((w) => w.reqId === reqId);
      if (i >= 0) brainResultWaiters.splice(i, 1);
      resolve({ ok: false, error: "brain LLM 超时" });
    }, timeoutMs);
    brainResultWaiters.push({ reqId, resolve, timer });
  });
}
function notifyBrainResult(res: any): void {
  const rid = String(res?.reqId || "");
  if (!rid || !rid.startsWith("brain_")) return;
  const i = brainResultWaiters.findIndex((w) => w.reqId === rid);
  if (i < 0) return;
  const w = brainResultWaiters[i];
  brainResultWaiters.splice(i, 1);
  window.clearTimeout(w.timer);
  w.resolve(res);
}

/* ============================================================
   ★ 事件系统 AI 生成通道（ctx.ai.generate）
   ------------------------------------------------------------
   独立于 chatResult（单槽位，对话/大脑共用），用 state.agentResult
   { reqId, ok, text, error } 单独回传，避免「锻造生成」与
   「角色对话」互相覆盖。
   ============================================================ */
const agentResultWaiters: Array<{ reqId: string; resolve: (r: any) => void; timer: number }> = [];

function waitAgentResult(reqId: string, timeoutMs = 20000): Promise<any> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      const i = agentResultWaiters.findIndex((w) => w.reqId === reqId);
      if (i >= 0) agentResultWaiters.splice(i, 1);
      resolve({ ok: false, error: "AI 调用超时" });
    }, timeoutMs);
    agentResultWaiters.push({ reqId, resolve, timer });
  });
}

/** 宿主推送 agentResult 时配对取回 */
function notifyAgentResult(res: any): void {
  const rid = String(res?.reqId || "");
  if (!rid || !rid.startsWith("agent_")) return;
  const i = agentResultWaiters.findIndex((w) => w.reqId === rid);
  if (i < 0) return;
  const w = agentResultWaiters[i];
  agentResultWaiters.splice(i, 1);
  window.clearTimeout(w.timer);  w.resolve(res);
}

/* ============================================================
   ★ 2026-11-22 群聊编排通道（独立于 chatResult / agentResult 单槽位）
   ------------------------------------------------------------
   走 sendTick("sys_group_chat") → 插件 entry.ts → 宿主通用 LLM 通道
   （"plugin-llm"，宿主不认识插件业务）→ state.groupResult{reqId,...} 回推。
   ============================================================ */
const groupResultWaiters: Array<{ reqId: string; resolve: (r: any) => void; timer: number }> = [];

function waitGroupResult(reqId: string, timeoutMs = 30000): Promise<any> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      const i = groupResultWaiters.findIndex((w) => w.reqId === reqId);
      if (i >= 0) groupResultWaiters.splice(i, 1);
      resolve({ ok: false, error: "群聊编排超时" });
    }, timeoutMs);
    groupResultWaiters.push({ reqId, resolve, timer });
  });
}

/** 宿主推送 groupResult 时配对取回 */
function notifyGroupResult(res: any): void {
  const rid = String(res?.reqId || "");
  if (!rid || !rid.startsWith("group_")) return;
  const i = groupResultWaiters.findIndex((w) => w.reqId === rid);
  if (i < 0) return;
  const w = groupResultWaiters[i];
  groupResultWaiters.splice(i, 1);
  window.clearTimeout(w.timer);
  w.resolve(res);
}

// ★ 把群聊通道的等待器注册给编排器模块（避免循环依赖：orchestrator 不 import App.vue）
registerGroupResultWaiter(waitGroupResult);
// ★ store 层 toast 钩子（图纸购买失败退款提示等）
registerStoreToast(showToast);
// ★ store 层金币入账钩子（重铸形象失败退款走这里，金币权威在 App.vue gainGold）
registerStoreGoldGain((n: number) => { void gainGold(n, null); });
/** ★ 2026-12-12 载具生图终态 → 清弹窗 busy 标记（否则成功后仍显示「生成中…」） */
registerStoreVehImgDone((ok: boolean) => {
  pendingVeh.value = "";
  window.clearTimeout(vehTimer);
});

/** ★ 事件脚本调 AI agent（ctx.ai.generate 的宿主侧实现） */
async function eventAgentRun(agentName: string, prompt: string, opts?: { timeoutMs?: number }): Promise<string> {
  const reqId = `agent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const timeoutMs = Math.max(3000, Math.min(120000, Number(opts?.timeoutMs) || 20000));
  try {
    sendTick("sys_agent_run", { reqId, agentName, prompt, timeoutMs });
    const res = await waitAgentResult(reqId, timeoutMs + 2000);
    if (!res?.ok) {
      console.warn("[eventEngine] AI 调用失败：", res?.error);
      return "";
    }
    return String(res.text || "");
  } catch (e: any) {
    console.warn("[eventEngine] AI 调用异常：", e);
    return "";
  }
}

/** ★ AI 大脑 LLM 调用（v0.2）：通过宿主 agent 通道
 *  ★ v6：加全局闸门 brainBusy（chatResult 单槽位，并发会互相覆盖）+ 超时 8s
 *    （宿主 runPluginAgent 上限 15s，前端先放弃，不白等 7s）。
 *    拿不到闸门 → 返回 "" → brain.ts 走 fallbackDecision（程序化兜底，AI 不停摆）。 */
async function callBrainLLM(
  entityName: string,
  systemPrompt: string,
  userPrompt: string,
): Promise<string> {
  brainDiag.calls++;
  brainDiag.lastCallAt = Date.now();
  if (brainBusy) {
    brainDiag.busySkips++;
    console.warn("[ai] brain 闸门被占（busySkips=", brainDiag.busySkips, "）");
    void persistBrainDiag("busy_skip");
    return "";
  }
  brainBusy = true;
  const reqId = `brain_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    brainDiag.sent++;
    console.info("[ai] brain sendTick sys_brain reqId=", reqId, "entity=", entityName);
    void persistBrainDiag("sent:" + reqId);
    sendTick("sys_brain", { reqId, entityName, systemPrompt, userPrompt });
    const res = await waitBrainResult(reqId);
    if (!res?.ok) {
      console.warn("[ai] brain LLM 失败：", res?.error);
      void persistBrainDiag("fail:" + String(res?.error || ""));
      return "";
    }
    // 期望 res.text 是 JSON 字符串
    return String(res.text || "");
  } catch (e: any) {
    console.warn("[ai] brain LLM 异常：", e);
    void persistBrainDiag("throw:" + String(e?.message || e).slice(0, 120));
    return "";
  } finally {
    brainBusy = false;
  }
}

/**
 * ★ game.md 对话功能：发言按钮
 * phase=options 时 → 点发言让 AI 生成3个选项
 * phase=idle 时 → 点发言也让 AI 生成选项（首次发言走这里）
 */
async function onChatSpeak() {
  if (chatPending.value) return;
  await triggerChatSpeak("options");
}

/** 选择 AI 生成的选项之一 */
async function onChatOptionPick(option: string) {
  chatOptions.value = [];
  chatPhase.value = "idle";
  // 把选项作为用户发言发给角色，角色继续发言
  chatMessages.value.push({ speaker: "我", text: option, mine: true });
  chatAgentResp.value = option;
  await triggerChatSpeak("response", option);
}

/** 用户在自定义输入框输入后点击发送 */
async function onChatSend() {
  const txt = chatInputText.value.trim();
  if (!txt) return;
  chatInputText.value = "";
  chatOptions.value = [];
  chatPhase.value = "idle";
  chatMessages.value.push({ speaker: "我", text: txt, mine: true });
  chatAgentResp.value = txt;

  // ★ #ai 指令：触发 AI 托管器对「当前对话角色」做一次决策并执行（无论是否勾选 AI 托管）
  if (/^#\s*ai\b/i.test(txt)) {
    const partner = (state.value?.entities || []).find((e: any) => e.id === chatNpcId.value) as any;
    const speakerName = chatNpcName.value || partner?.name || "角色";
    if (!partner) {
      chatMessages.value.push({ speaker: speakerName, text: "（找不到可执行的角色）", mine: false });
      return;
    }
    try {
      const out = await issueAIChatCommand(partner, txt, state.value as any);
      chatMessages.value.push({ speaker: speakerName, text: out.say, mine: false });
    } catch (e: any) {
      chatMessages.value.push({ speaker: speakerName, text: "（指令执行出错：" + String(e?.message || e) + "）", mine: false });
    }
    return;
  }

  await triggerChatSpeak("response", txt);
}

/** 继续：agent 继续发言（用户不说话，直接让 agent 继续） */
async function onChatContinue() {
  await triggerChatSpeak();
}

/** Web Speech API 语音识别 */
let chatRecognition: any = null;
function startChatVoice() {
  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR) { chatVoiceError.value = "当前浏览器不支持语音识别"; return; }
  if (chatListening.value) { stopChatVoice(); return; }
  chatVoiceError.value = "";
  chatRecognition = new SR();
  chatRecognition.lang = "zh-CN";
  chatRecognition.continuous = false;
  chatRecognition.interimResults = false;
  chatRecognition.onstart = () => { chatListening.value = true; };
  chatRecognition.onend = () => { chatListening.value = false; };
  chatRecognition.onerror = (e: any) => {
    chatListening.value = false;
    chatVoiceError.value = e.error === "not-allowed" ? "请允许麦克风权限" : `语音识别错误: ${e.error}`;
  };
  chatRecognition.onresult = (e: any) => {
    const transcript = e.results[0][0].transcript;
    chatInputText.value = transcript;
  };
  chatRecognition.start();
}
function stopChatVoice() {
  if (chatRecognition) { chatRecognition.stop(); chatRecognition = null; }
  chatListening.value = false;
}

/** 离开：关闭聊天 */
function onChatLeave() {
  stopChatVoice();
  chatActive.value = false;
  chatMessages.value = [];
  chatInputText.value = "";
  chatPending.value = false;
  chatAgentResp.value = "";
  chatOptions.value = [];
  chatPhase.value = "idle";
  chatNpcId.value = "";
  chatNpcName.value = "";
}

/** 测试入口：强制打开聊天（用于自动化测试） */
(window as any).__forceChat = () => {
  const npc = nearChat.value;
  if (npc) onChatStart();
  else {
    // 找不到 nearChat 时，直接设置一个 mock NPC 触发聊天
    //   ★ mock 名不带任何地图集业务（角色由 LLM 现场演绎）
    chatNpcId.value = "npc_mock" as any;
    chatNpcName.value = "同伴";
    chatMessages.value = [];
    chatInputText.value = "";
    chatPending.value = false;
    chatAgentResp.value = "";
    chatOptions.value = [];
    chatPhase.value = "idle";
    chatError.value = "";
    chatActive.value = true;
    triggerChatSpeak("response");
    window.setTimeout(() => {
      if (chatActive.value && chatPhase.value === "idle" && !chatPending.value) {
        triggerChatSpeak("options");
      }
    }, 400);
  }
};

/** 点击睡眠：走 sys_rest（entry 侧按 game.md 满血满蓝公式恢复 + 描述写 other + 参数卡同步） */
function onSleep() {
  if (!nearBed.value) return;
  const full = `🎉 恭喜您已恢复到最佳状态！HP ${hudMaxHp.value}/${hudMaxHp.value}，MP ${hudMaxMp.value}/${hudMaxMp.value}`;
  sysNotice.value = "你躺到床上，睡了个好觉……";
  // ★ 乐观提示：立刻给反馈，宿主 response 回来后再刷新为权威数值
  showToast(full);
  runSysCmd("sys_rest", { reason: "在床上睡了一觉" });
}

/**
 * ★ 音效观察（10Hz 调用）：
 *   - 脚步：按玩家**位移阈值**触发（不是每帧），避免连续噪音
 *   - 命中/受伤/死亡：比对前后两帧的 hp 差分（不依赖宿主事件字段）
 * 音效总开关关闭时，audioEngine 内部直接 return，这里等于零开销。
 */
function observeGameAudio(s: any): void {
  if (!s || !Array.isArray(s.entities)) return;
  // 伤害差分
  detectDamage(s.entities as any);
  // 脚步：只看位置差分（★ 不用 me.vx/me.vy —— 那两个字段全程是 0，
  //   实体的移动是直接改 x/y 的，速度字段从未被赋真实值）
  const me = s.entities.find((e: any) => e.side === "player");
  if (me) {
    updateFootstep(Number(me.x) || 0, Number(me.y) || 0);
  }
}

/**
 * ★ 10Hz 附近扫描组（2026-12-12 抽成函数）：渲染循环与 __stepTick 共用——
 *   hidden 标签页 rAF 冻结时，用 __stepTick 手动推进必须也能触发扫描
 *   （否则「走近载具」永远不弹上车按钮，驾驶路径在 hidden 下无法验证）。
 */
function runNearScans(): void {
  updateNearBed();
  updateNearChat();
  updateNearSpacePoint();
  updateNearDungeonPoint();
  updateNearBoard();
  updateNearPickup();
  updateNearVehicle();
  updateNearRecruit();
  updateNearInteraction();
  updateQuestArriveBtn();
  checkSegmentQuestArrive();
  // ★ 2026-12-12 kill 任务怪补给：任务怪同段一次只刷 1 只，杀掉一只后下一拍自动补刷下一只
  //   （此前只在接取/寻路/进段时 ensure，kill×N 要反复点寻路才刷下一只）。
  //   ensure 幂等（目标在场不重复生成），ensure 没刷东西零副作用；仅在车队路段。
  if (isSegmentLevel(currentLevelName.value)) {
    const segRef9 = parseSegmentLevel(currentLevelName.value);
    if (segRef9) {
      const ensured9 = ensureQuestTargetsInSegment(state.value, windowKeyOf(segRef9));
      if (ensured9.spawnedMob) bumpLocalMobsEpoch();
    }
  }
}

function loop(ts: number) {
  raf = requestAnimationFrame(loop);
  _animTick++;
  // ★ P1 打击感：真游戏模式下从 state 同步震屏/顿帧（entry.ts 驱动），同步后清除避免重复触发
  //   ★ 2026-11-22：screenShake 不再驱动全屏震动（改为被打实体 hitFlashMs 震动+闪烁），
  //   这里只把字段清掉，防止残留在 state 里被序列化/回推。
  const s0 = state.value as any;
  if (s0?.screenShake != null) {
    s0.screenShake = undefined; s0.screenShakeIntensity = undefined;
    // ★ P1 验证计数（dev 专用）：消费一次记一次
    (window as any).__p1Consume = ((window as any).__p1Consume || 0) + 1;
  }
  if (s0?.hitStopFrames != null) {
    hitStopFrames = s0.hitStopFrames; s0.hitStopFrames = undefined;
    (window as any).__p1HitStopConsume = ((window as any).__p1HitStopConsume || 0) + 1;
  }
  // ★ 打击感：每帧衰减震屏和顿帧（在所有条件判断之前，保证状态始终更新）
  tickScreenEffects();
  const s = state.value;
  if (!s || s.phase !== "playing") return;
  // ★ 409 连击防护：宿主通知游戏已结束（如聊天框 #退出 指针被清），
  //   停止上报 tick（否则每帧 409 刷屏 + UI 冻结）。收到新宿主状态会自动解除。
  if (tickHalted.value) return;
  // ★ fix①（性能）：页面切到后台（锁屏 / 切走）时既不应渲染也不应上报 tick。
  //   ★ 挂机兜底见 onMounted 的 __hiddenTickSentry：独立 1Hz 哨兵补偿 10 tick/秒
  //   （不放这里——hidden 时 rAF 根本不会被调度，loop 内启动的 timer 永远跑不到）。
  if (typeof document !== "undefined" && document.hidden) return;
  // ★ 打击感顿帧：顿帧计数器 >0 时跳过本次渲染（等效"冻结"画面）
  if (hitStopFrames > 0) {
    // 仍执行地图/小地图刷新以保持流畅感，只是主画面暂停
    if (ts - lastMinimapAt >= 100) { lastMinimapAt = ts; drawMinimap(); }
    return;
  }
  // ★ fix①（性能）：手机端把渲染帧率封顶 30fps（渲染内已按 dt 归一，速度不受影响）
  // 注意：lastFrameAt 与 render() 内部的 lastRenderAt（显示位置插值时钟）是两个独立变量
  if (!MIN_FRAME_MS || ts - lastFrameAt >= MIN_FRAME_MS) { lastFrameAt = ts; render(); }
  // ★ fix⑤：迷你小地图独立低频刷新（10Hz 足够，避免与主画面抢 CPU）
  if (ts - lastMinimapAt >= 100) {
    lastMinimapAt = ts;
    drawMinimap();
  }
  if (ts - lastTickAt >= TICK_MS) {
    lastTickAt = ts;
    // ★ v3：本地兜底推进（外部 mockHost 未启动时玩家也能移动）——本地仍保持 10Hz
    localTick();
    // ★ 音效观察：脚步（位移阈值）+ 伤害差分（命中/受伤/死亡）
    //   放在 10Hz 段而不是每帧 → 状态比对开销可忽略，且不影响渲染帧率。
    observeGameAudio(s);
    // ★ game.md 床碰撞：靠近床时出睡眠按钮（10Hz 足够，9~49 格查表很便宜）
    // ★ 附近扫描组统一走 runNearScans()（含载具扫描；hidden 下 __stepTick 也调用）
    runNearScans();
    // ★ fix①（性能）：上报单独限频（移动端 5Hz），宿主只镜像玩家位姿，不影响判定
    // ★ O3 动态降频：活跃档 SEND_MS / 挂机档 1000ms（见 currentSendMs 注释）
    // ★ P2 协议分流：回合/指令型（interaction=turn-based）**不发 tick**——
    //   状态只在玩家出招时变化，通信量 = 玩家操作次数（见网络通信机制 v2 §4）。
    if (ts - lastSendAt >= currentSendMs(ts) && !isTurnBased()) {
      lastSendAt = ts;
      reportTickToHost();
    }
  }
}

/**
 * ★★ 上报一帧 tick 给宿主（2026-12-16 抽出）。
 *   抽出原因：页面隐藏时 rAF 被冻结 → 渲染循环里的上报**整段不执行** →
 *   宿主侧 step() 停摆 → 敌人 AI / 禁区 / 限时（「别待太久」）/ 回头判定全部失效
 *   （实测：副本里待 400+ 秒，240 秒限时规则始终不触发；控制台 tick 计数卡死不动）。
 *   现在隐藏哨兵（hiddenTickTimer）也调用本函数 → 隐藏时宿主逻辑照常推进。
 */
function reportTickToHost(): void {
  const localEnemies = localEnemiesPayload();
  if (localEnemies) localMobsSentEpoch = localEnemies.epoch;
  sendTick("tick", {
    input: {
      dx: input.value.dx,
      dy: input.value.dy,
      // ★ 致命修复（点击寻路后"世界冻结"）：input 是 ref，`input.value.moveTo`
      //   返回的是 Vue 响应式 Proxy，而 Proxy **不能**被 postMessage 的结构化克隆
      //   （DataCloneError: #<Object> could not be cloned）→ bridge 里 try/catch 吞掉
      //   → 这一 tick 根本没送到宿主 → 宿主 AI/特效衰减全停：
      //   野怪不动、技能特效不消失、飘字不散，直到玩家走完（moveTo 变 null）才恢复。
      //   方向键/摇杆移动没有这个问题，因为 syncKeys()/stickMove() 会把 moveTo 置 null。
      //   这里显式取原始数值构造纯对象（不是 Proxy），保证可克隆。
      moveTo: input.value.moveTo
        ? { x: input.value.moveTo.x, y: input.value.moveTo.y }
        : null,
    },
    // ★ 上报本地权威位姿：宿主侧只镜像、不再积分玩家输入（消除坐标双写）
    player: lastLocalPose ? { ...lastLocalPose } : undefined,
    // ★ 上报本地敌怪清单（仅在世代号变化的一次发送，避免每帧大数组）
    localEnemies: localEnemies || undefined,
    // ★ 上报可行走网格（仅切图那一次）→ 宿主用它做**敌人碰撞**，
    //   与前端同一套 collision.resolveMove，避免三处各写一份解析漂移。
    walkGrid: walkGridPayload() || undefined,
    // ★ 上报当前关卡名：宿主（dev-host）据此决定 dungeon theme / 城镇是否刷怪。
    //   此前 dev-host 读不到 iframe 里的 window.__currentLevelName（跨 frame），
    //   永远 fallback 到 RUINS → 城镇安全区也刷怪围杀玩家。
    levelName: currentLevelName.value,
    // ★ 载具（2026-12-07）：乘坐态点击空地的指挥点（宿主 step 导航驾驶员 NPC 领路）
    driverMoveTo: driverMoveToPending || undefined,
  });
  driverMoveToPending = null;
}

/* ---------------- 技能 / 物品 ---------------- */
/** ★ 快捷栏一页 4 格（与 entry.ts 的 QUICKBAR_PAGE_SIZE 必须一致） */
const QUICKBAR_PAGE_SIZE = 4;
// ★ 载具（2026-12-07）：驾驶/乘坐中技能与物品切换为载具套（设计原文）——
//   技能格=载具技能（按下=载具普攻带技能名飘字），物品格=载具货舱（使用提示取出）
// ★ 2026-12-12 参数卡升级：载具技能有参数（power/cost/cd/range/attack_shape，车库权威）——
//   驾驶/乘坐中点技能=带参结算（宿主 attack 认 vehSkill 加成），CD/MP 本地管（载具卡权威）。
const vehSkillCds = ref<Record<string, number>>({});   // key=`${vehId}:${idx}` → readyAt(ms)
const vehCdToastAt: Record<string, number> = {};       // CD 拦截提示节流（同技能 1.5s 一次，防连点刷屏）
const vehCdTick = ref(0);                              // localTick 每拍自增 → 驱动 HUD CD 倒计时刷新
/** 载具战斗速度口径（用户 2026-12-12 定）：25 km/h（角色基础 10 km/h = 3 m/s）→ ≈6.94 m/s */
const VEHICLE_DRIVE_SPEED_M = 25 / 3.6;
const skillPage = computed(() => {
  if (rideState.mode && rideState.vehicleId) {
    void vehCdTick.value;   // 依赖：CD 倒计时每拍刷新
    const c = getVehicle(rideState.vehicleId);
    const now = Date.now();
    const slots: any[] = (c?.skills || []).slice(0, QUICKBAR_PAGE_SIZE).map((sk: any, i: number) => {
      const readyAt = vehSkillCds.value[`${rideState.vehicleId}:${i}`] || 0;
      const cdLeft = readyAt > now ? Math.ceil((readyAt - now) / (TICK_DT * 1000)) : 0;
      // ★ 2026-12-12 带 effects_type → 快捷栏技能格显示属性特效图案（slotEffectIcon 读此字段，
      //   此前漏带 → 参数卡配了特效、图案也一直不变）
      return { name: sk.name, desc: sk.desc, cdLeft, empty: false, _veh: true, _vehIdx: i, effects_type: (sk as any).effects_type || "" };
    });
    while (slots.length < QUICKBAR_PAGE_SIZE) slots.push({ empty: true, name: "" });
    return slots;
  }
  return state.value?.skills.slice((state.value.skillPage || 0) * QUICKBAR_PAGE_SIZE, (state.value.skillPage || 0) * QUICKBAR_PAGE_SIZE + QUICKBAR_PAGE_SIZE) || [];
});
const itemPage = computed(() => {
  if (rideState.mode && rideState.vehicleId) {
    const c = getVehicle(rideState.vehicleId);
    const slots: any[] = (c?.cargo || []).slice(0, QUICKBAR_PAGE_SIZE).map((it: any) => ({
      name: it.name, count: it.count, empty: false, _cargo: it.key, icon: it.icon,
    }));
    while (slots.length < QUICKBAR_PAGE_SIZE) slots.push({ empty: true, name: "", count: 0 });
    return slots;
  }
  return state.value?.items.slice((state.value.itemPage || 0) * QUICKBAR_PAGE_SIZE, (state.value.itemPage || 0) * QUICKBAR_PAGE_SIZE + QUICKBAR_PAGE_SIZE) || [];
});
const skillPages = computed(() => (rideState.mode ? 1 : Math.max(1, Math.ceil((state.value?.skills.length || 0) / QUICKBAR_PAGE_SIZE))));
/** ★ 技能/物品按钮背景图标：effects_type → spells 像素图标 URL（无特效类型则空串）
 *   走 spellIconSrc（内部 resolveAssetPath）→ 宿主安装态自动拼 getAsset + token。 */
function slotEffectIcon(s: any): string {
  const t = String((s && s.effects_type) || "");
  if (!t) return "";
  return spellIconSrc(EFFECT_ICON[t] || "");
}
/** ★ 物品按钮背景图标：**槽位自带 effects_type 优先**（entry 侧 buildItems 已带），
 *   缺失时回落到 state.itemMeta[物品名].effects_type（game.md「物品修改」持久化层）。
 *   两处都取不到 → 空串（不铺图标）。 */
function itemSlotEffectIcon(it: any): string {
  const own = String((it && it.effects_type) || "");
  if (own) return slotEffectIcon(it);
  const imeta = (((state.value as any)?.itemMeta || {}) as Record<string, any>);
  const nm = String((it && it.name) || "");
  const im = imeta[nm] || imeta[nm.toLowerCase()];
  const t = String((im && im.effects_type) || "");
  if (!t) return "";
  return spellIconSrc(EFFECT_ICON[t] || "");
}
const itemPages = computed(() => (rideState.mode ? 1 : Math.max(1, Math.ceil((state.value?.items.length || 0) / QUICKBAR_PAGE_SIZE))));

/* ★ 技能乐观释放（2026-11-15，技能特效设计V2_2.md）：
 *   「点击前备好数据、点击立刻释放、释放完再判断和处理」——施法表现（技能名飘字 /
 *   范围指示 / 施法光效 / CD 置位）在点击帧本地立即生效，服务端结算结果照常 push
 *   回来接管（伤害数字 / 震屏 / 击退 / 命中保持服务端权威，数值必须真实）。
 *   本地条目走渲染旁路数组（不污染 state），push 到达时同 kind+entityId 交接给服务端条目。 */
/**
 * ★ 2026-12-13（技能延迟阻塞·无阻塞方案 批次1）：**特效本地回收**。
 *   服务端 vfx/floaters/rangeIndicators 现在带 expireAt（绝对到期时间戳，Date.now 口径）。
 *   之前回收只靠服务端 tick 推进 → tick 停（被丢/被慢命令堵/切后台/WS 断）时特效永久挂着，
 *   tick 恢复后整批闪现。这里按**本地时钟**剔除已到期条目：
 *   只影响渲染集合，不改 state（权威仍在服务端）。
 */
function aliveFx<T extends { expireAt?: number }>(arr: T[] | undefined, nowMs: number): T[] {
  if (!Array.isArray(arr) || !arr.length) return arr || [];
  return arr.filter((x) => !(Number(x?.expireAt) > 0 && Number(x.expireAt) <= nowMs));
}

const localVfx = ref<PredVfx[]>([]);
const localFloaters = ref<PredFloater[]>([]);
const localRangeInd = ref<PredRangeIndicator[]>([]);
/** 本地 CD 递减计时器句柄（乐观置位后驱动 cdLeft 递减；服务端 push 每 tick 权威覆盖） */
let localCdTimer: ReturnType<typeof setInterval> | null = null;

/** 应用一次乐观预测：旁路条目入队 + 本地 CD 置位（push 到达后被服务端值无缝覆盖） */
function applyLocalPrediction(p: NonNullable<ReturnType<typeof predictSkillFx>>, slotIdx: number): void {
  localVfx.value = [...localVfx.value, p.vfx];
  localFloaters.value = [...localFloaters.value, p.floater];
  localRangeInd.value = [...localRangeInd.value, p.rangeIndicator];
  const skills = (state.value as any)?.skills;
  if (Array.isArray(skills) && skills[slotIdx] && !(skills[slotIdx] as any).empty) {
    (skills[slotIdx] as any).cdLeft = p.cdTicks;
    // ★ 2026-12-13：本地乐观 CD 也用绝对到期时间（与服务端 cdUntilMs 同口径）
    (skills[slotIdx] as any).cdUntilMs = Date.now() + p.cdTicks * (TICK_DT * 1000);
  }
  if (!localCdTimer) {
    localCdTimer = setInterval(() => {
      const arr = (state.value as any)?.skills;
      if (!Array.isArray(arr)) return;
      let anyCd = false;
      for (const k of arr) {
        // ★ 2026-12-13：优先按绝对到期时间 cdUntilMs 判定（与服务端同口径，避免漂移）
        const _cdUntil = Number((k as any)?.cdUntilMs) || 0;
        if (_cdUntil > 0) {
          const _left = Math.max(0, Math.round((_cdUntil - Date.now()) / (TICK_DT * 1000)));
          (k as any).cdLeft = _left;
          if (_left > 0) anyCd = true; else (k as any).cdUntilMs = 0;
        } else if ((k as any)?.cdLeft > 0) { k.cdLeft = Math.max(0, k.cdLeft - 1); if (k.cdLeft > 0) anyCd = true; }
      }
      if (!anyCd) { if (localCdTimer) { clearInterval(localCdTimer); localCdTimer = null; } }
    }, 100);
  }
}

/** push 交接：服务端同 kind+entityId 条目到达 → 移除对应本地旁路条目（服务端接管，防双份特效） */
function reconcileLocalPrediction(incoming: any): void {
  if (!incoming || typeof incoming !== "object") return;
  const inVfx = Array.isArray(incoming.vfx) ? incoming.vfx : [];
  if (localVfx.value.length && inVfx.length) {
    const taken = new Set(inVfx.map((v: any) => `${v.kind}|${v.entityId}`));
    localVfx.value = localVfx.value.filter((lv) => !taken.has(`${lv.kind}|${lv.entityId}`));
  }
  const inFlt = Array.isArray(incoming.floaters) ? incoming.floaters : [];
  if (localFloaters.value.length && inFlt.length) {
    const takenF = new Set(inFlt.map((f: any) => String(f.text || "")));
    localFloaters.value = localFloaters.value.filter((lf) => !takenF.has(lf.text));
  }
  const inRi = Array.isArray(incoming.rangeIndicators) ? incoming.rangeIndicators : [];
  if (localRangeInd.value.length && inRi.length) {
    localRangeInd.value = localRangeInd.value.filter((lr) => !inRi.some((r: any) => String(r.shape || "") === lr.shape && Math.abs(Number(r.x) - lr.x) < 0.5 && Math.abs(Number(r.y) - lr.y) < 0.5));
  }
}
/** 本地旁路条目帧衰减（tick 口径：1 tick = 100ms → life 每 100ms 减 1） */
function decayLocalPrediction(dtSec: number): void {
  const dec = Math.max(0, dtSec * 10);
  if (localVfx.value.length) localVfx.value = localVfx.value.filter((v) => (v.life -= dec) > 0);
  if (localFloaters.value.length) localFloaters.value = localFloaters.value.filter((f) => (f.life -= dec) > 0);
  if (localRangeInd.value.length) localRangeInd.value = localRangeInd.value.filter((r) => (r.life -= dec) > 0);
}

/** ★ 技能目标（本地权威）：由前端按自己那份坐标系选出「30 米内最近的至多 3 只」，
 *   随 skill 请求一并下发；宿主优先按这份 id 清单结算，避免宿主侧野怪/玩家坐标
 *   不同源时"明明贴脸却打空、反而打中远处野怪"。 */
function pickSkillTargets(): string[] {
  const s = state.value;
  const me = (s?.entities || []).find((e: any) => e.side === "player") as any;
  if (!s || !me) return [];
  return ((s.entities || []) as any[])
    .filter((e) => e?.side === "enemy" && e.alive !== false && (e.hp ?? 0) > 0)
    .map((e) => ({ id: String(e.id), d: Math.hypot((e.x ?? 0) - me.x, (e.y ?? 0) - me.y) }))
    .filter((r) => r.d < 30)
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map((r) => r.id);
}
function castSkill(i: number) {
  // ★ 空格子（补齐用的占位）点了不施放
  const slot: any = skillPage.value[i];
  if (!slot || slot.empty || !slot.name) return;
  // ★ 载具（2026-12-07）：驾驶/乘坐中技能格=载具技能——按下=载具攻击（宿主 attack 用载具 atk）
  // ★ 2026-12-12 参数卡生效（修「驾驶时点载具技能没效果」）：载具技能有参数了
  //   （power/cost/cd/range/attack_shape，载具参数卡可调，车库权威）——
  //   ① CD/MP 本地管（cd 单位 tick，100ms；MP 扣载具卡并 saveGarage）；
  //   ② 参数随 tick 的 vehSkill 带给宿主 → case "attack" 结算加成（威力+附加攻击、射程/形状）。
  if (rideState.mode && slot._veh) {
    const card = getVehicle(rideState.vehicleId || "");
    const sk: any = card?.skills?.[slot._vehIdx] || null;
    if (sk && sk.kind === "autopilot") { showToast("「自动驾驶」是乘坐巡航技能，无需施放"); return; }
    const cdKey = `${rideState.vehicleId}:${slot._vehIdx}`;
    const now = Date.now();
    const cdMs = Math.max(0, Math.round(Number(sk?.cd || 0))) * (TICK_DT * 1000);
    if ((vehSkillCds.value[cdKey] || 0) > now) {
      // 冷却中：HUD 格显示 CD 倒计时；点击给轻提示（1.5s 节流，防连点刷屏）
      const leftSec = Math.ceil(((vehSkillCds.value[cdKey] || 0) - now) / 1000);
      if ((vehCdToastAt[cdKey] || 0) + 1500 < now) {
        vehCdToastAt[cdKey] = now;
        showToast(`「${sk?.name || "技能"}」冷却中（${leftSec}s）`);
      }
      return;
    }
    const cost = Math.max(0, Math.round(Number(sk?.cost || 0)));
    if (card && cost > 0) {
      if ((Number(card.mp) || 0) < cost) { showToast(`MP 不足（需 ${cost}，载具当前 ${card.mp}）`); return; }
      card.mp = (Number(card.mp) || 0) - cost;
      saveGarage();
    }
    if (cdMs > 0) vehSkillCds.value = { ...vehSkillCds.value, [cdKey]: now + cdMs };
    sfx.skill();
    sendTick("attack", {
      skillName: String(slot.name || "载具攻击"),
      vehSkill: sk ? {
        power: Math.max(0, Math.round(Number(sk.power) || 0)),
        atk: Math.max(0, Math.round(Number(sk.atk) || 0)),
        range: sk.range === "range" ? "range" : "melee",
        attack_shape: sk.attack_shape === "cone" ? "cone" : "circle",
        // ★ 2026-12-12 属性特效（参数卡可调）：宿主 attack 结算按此选特效（effectIcon）
        effects_type: String((sk as any).effects_type || ""),
      } : undefined,
      player: lastLocalPose ? { ...lastLocalPose } : undefined,
    });
    return;
  }
  // ★ 乐观释放 ①本地 CD 门槛：冷却中点击不发包（与服务端判定一致，杜绝「冷却中」回执）
  // ★ 2026-12-13：冷却判定与服务端同口径（cdUntilMs 优先，旧存档回退 cdLeft）
  if (Number((slot as any).cdUntilMs) > 0 ? Date.now() < Number((slot as any).cdUntilMs) : (slot.cdLeft || 0) > 0) return;
  // ★ 乐观释放 ②点击帧立即表现：预测数据（技能表/位姿/最近敌）点击前已就绪，这里只做组装
  try {
    const me = (state.value?.entities || []).find((e: any) => e.side === "player") as any;
    const pose = lastLocalPose || (me ? { x: me.x, y: me.y, facing: me.facing } : null);
    if (me && pose) {
      const enemyIds = pickSkillTargets();
      const nearest = (state.value?.entities || []).find((e: any) => String(e.id) === enemyIds[0]);
      const pred = predictSkillFx(slot, {
        id: String(me.id), x: pose.x, y: pose.y, facing: Number(pose.facing || me.facing || 0),
      }, nearest ? { id: String(nearest.id), x: nearest.x, y: nearest.y } : null);
      if (pred) {
        const globalIdx = (state.value.skillPage || 0) * QUICKBAR_PAGE_SIZE + i;
        applyLocalPrediction(pred, globalIdx);
      }
    }
  } catch (e) {
    console.warn("[skill] 乐观预测失败（不影响真实释放）:", e);
  }
  sfx.skill();
  sendTick("skill", {
    index: i,
    targets: pickSkillTargets(),
    player: lastLocalPose ? { ...lastLocalPose } : undefined,
  });
}
function useItem(i: number) {
  // ★ 空格子 / 数量为 0 的物品点了不发送
  const it: any = itemPage.value[i];
  if (!it || it.empty || !it.name || (it.count ?? 0) <= 0) return;
  // ★ 载具（2026-12-07）：物品格=载具货舱
  // ★ 2026-12-12 用户要求：货舱物品点击**直接使用**——自动「取出到背包」+ 立即按名字使用
  //   （sys_use_item 按 name 结算，不依赖 HUD quickbar 的 index 时序；取出失败自动放回货舱）
  if (rideState.mode && it._cargo) {
    void (async () => {
      const card = getVehicle(rideState.vehicleId || "");
      if (!card) return;
      // ★ 2026-12-12 修「耐久-1（永久）的物品使用一次也被消耗」：此前无条件 cargoTake(1)，
      //   永久品每次都被从货舱取走一个 = 被用掉。改为按耐久三档分路（与宿主 useBagItem 同口径）：
      //     dur<0 永久 / dur=0 一次性 / dur>0 同一件内耗 durabilityLeft；
      //   背包里已有同名**可用件** → 直接用背包件（货舱不动）；
      //   背包没有（或耐久件耗尽）→ 才从货舱取出 1 个再使用（取出后进背包走同三档语义）。
      const bag = (state.value?.items || []) as any[];
      const meta = ((((state.value as any)?.itemMeta || {}) as Record<string, any>)[String(it.name)] || {}) as any;
      const dur = Math.round(Number(meta.durability ?? -1));
      const inBag = bag.find((b) => String(b?.name) === String(it.name) && (b.count ?? 0) > 0);
      const left = Math.round(Number(inBag?.durabilityLeft ?? dur));
      const bagUsable = !!inBag && (dur < 0 || (dur > 0 && left > 0) || dur === 0);
      if (bagUsable) {
        sfx.itemUse();
        showToast(`使用「${it.name}」${dur < 0 ? "（永久，不消耗）" : ""}`);
        runSysCmd("sys_use_item", { name: String(it.name) });
        return;
      }
      // ★ 2026-12-13 修「耐久-1（永久）的物品在货舱使用一次，货舱就少一个」：
      //   cargoTake 是**前端本地**扣货舱（宿主 sys_vehicle_cargo 只管背包增减，不知道货舱）。
      //   旧逻辑对永久品也先 cargoTake 再 take+use → 货舱-1、背包+1 = 用户看到"被消耗"。
      //   永久品是"能力"不是"实体"：货舱应**保留原件**——跳过 cargoTake，直接
      //   take（宿主往背包+1）+ use（宿主 useBagItem dur<0 不扣）。净效果：货舱不变、
      //   背包多一份可复用件，此后使用都走背包件不再动货舱。
      if (dur < 0) {
        const respP = await sendSysCmdAwait("sys_vehicle_cargo", { op: "take", name: String(it.name), count: 1 });
        if (!respP || /失败/.test(respP)) { showToast(respP || "取出失败（货舱保留原件）"); return; }
        sfx.itemUse();
        showToast(`使用「${it.name}」（永久，货舱保留）`);
        runSysCmd("sys_use_item", { name: String(it.name) });
        return;
      }
      const r = cargoTake(card, String(it._cargo), 1);
      if (!r.ok || !r.item) { showToast("货舱里没有这件物品"); return; }
      const resp = await sendSysCmdAwait("sys_vehicle_cargo", { op: "take", name: r.item.name, count: 1 });
      if (!resp || /失败/.test(resp)) { cargoStore(card, r.item); showToast(resp || "取出失败（已放回载具）"); return; }
      sfx.itemUse();
      showToast(`使用货舱物品「${r.item.name}」`);
      runSysCmd("sys_use_item", { name: r.item.name });
    })();
    return;
  }
  sfx.itemUse();
  sendTick("item", { index: i });
}
function pageSkill(d: number) { if (rideState.mode) return; sendTick("page", { kind: "skill", delta: d }); }
function pageItem(d: number) { if (rideState.mode) return; sendTick("page", { kind: "item", delta: d }); }
function exitGame() {
  console.log("btn--exit->exitGame");
  try {
    toonflowJsApi.minigame.setFullscreen(false)
  } catch (e) {
    console.log("btn--exit->exitGame ：e",e);
  }
  window.setTimeout(function (){
      sendTick("exit", {});
  }, 1000);
}

/**
 * 结算页「退出」：回到选人阶段（主菜单）。
 *
 * ★ 2027-01-02 修复「死了点退出 → 闪一下选人页又弹回复活（结算）界面」：
 *  此前只在 1s 后把本地 phase 改回 select，存在两个回弹口：
 *   ① 本地 state 里上一局的 result/玩家 alive/convoy 残留没清，宿主或下一拍回推
 *      又被当成「还在局内」；
 *   ② 上一局的路段恢复标记（convoyRestoreDone / convoyRestorePromise）没复位，
 *      一旦宿主回推一次 playing，开局链/恢复 watch 会带着旧路段直接把画面拉回对局。
 * 退出时必须本地清干净结算态 + 复位上局恢复上下文，再切 select。
 */
function exitOver() {
  toonflowJsApi.minigame.setFullscreen(false);
  // 先通知宿主退出（宿主侧把 phase/result/玩家态复位成 select），再本地切回选人。
  // 顺序上先发消息：宿主回推 select 会再走一次 applyHostState，本地残留由复位逻辑兜底。
  sendTick("exit", {});
  const freshState = state.value;
  if (freshState) {
    // 清掉结算结果与上局局内标记，避免残留被宿主回推/本地恢复链误判成「仍在对局」
    freshState.result = null;
    freshState.phase = "select";
    const me = (freshState.entities ?? []).find((e: any) => e.side === "player");
    if (me) { me.alive = true; me.hp = me.maxHp; me.vx = 0; me.vy = 0; }
  }
  // 复位上一局的车队路段恢复上下文（对局结束后再进选人，下一局必须从起始段重新开局）
  convoyRestoreDone = false;
  if (convoyRestorePromise) { convoyRestorePromise = null; }
}

/* ---------------- 上传地图（写 t_plugin_session_data.map_data） ---------------- */
function triggerUploadMap() {
  if (mapUploading.value) return;
  mapFileInput.value?.click();
}

/**
 * 读取 .tbg / .json 地图 → 写到 pluginData("map_data")，并立刻切到新地图。
 * 支持三种格式：
 *   1) 纯 JSON 地图（顶层有 theme/zones/mobs/...）—— 直接归一化
 *   2) .tbg（zip 包）—— 解 zip，从 maps/*.json 读出第一张地图归一化
 *   3) 单 .json（mulberryTown.json / mulberryForest.json 等 Tiled 导出）—— 走 Tiled 解析路径
 */
async function onUploadMap(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  // 允许选同一个文件再次触发
  input.value = "";
  mapUploading.value = true;
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    // 嗅探 zip 魔数（PK\003\004）
    const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    let mapData: MapData | null = null;
    // ★ 故事绑定：完整视觉 Tiled 文件集（文件名→原始JSON），上传后写 map_visual，
    //   让 loadLevelByName 等优先渲染这套世界（而非共用 ui/maps）。
    let visFiles: Record<string, any> = {};
    let visFirst: any = null;

    if (isZip) {
      // ★ .tbg：解 zip → 找 maps/*.json 第一张作为主地图
      const entries = await readZipEntries(buf);
      // ★ 排除非 Tiled 格式的 json（first.map.json / story.json / entity_types.json / test_state.json 等 metadata）
      //   优先 Tiled 格式（有 layers + width + tilewidth）
      const isTiledJson = (raw: Uint8Array): boolean => {
        try {
          const o = JSON.parse(new TextDecoder().decode(raw));
          return Array.isArray(o?.layers) && (o?.tilewidth || o?.tileheight) && o?.width;
        } catch { return false; }
      };
      // 优先 mulberryForest.json / mulberryTown.json 等（真有野怪/城镇的关卡），
      // 其次任意 maps/ 下的 Tiled json
      const mapEntry =
        entries.find((e) => /^maps\/mulberry[A-Za-z_]+\.json$/i.test(e.name) && !/maps\/bak\//i.test(e.name) && isTiledJson(e.bytes)) ||
        entries.find((e) => /^maps\/.*\.json$/i.test(e.name) && !/maps\/bak\//i.test(e.name) && isTiledJson(e.bytes)) ||
        entries.find((e) => e.name.endsWith(".json") && !/story\.json|entity_types\.json|test_state\.json|test_data\.json|map_config\.json|first\.map\.json/i.test(e.name) && isTiledJson(e.bytes));
      if (!mapEntry) {
        alert("tbg 包里没找到 Tiled 格式的 maps/*.json 地图文件");
        return;
      }
      // 把 maps/*.json 喂给 Tiled 解析路径（normalizeTiledMap）
      const tiled = JSON.parse(new TextDecoder().decode(mapEntry.bytes));
      const tiledCfg = normalizeTiledMap(tiled, file.name.replace(/\.tbg$/i, ""));
      // tbg 里也要看 story.json / compiled_dawnlike.json 之类的主题/装饰
      const storyEntry = entries.find((e) => /story\.json$/i.test(e.name));
      const compiledEntry = entries.find((e) => /compiled_dawnlike\.json$/i.test(e.name));
      mapData = {
        theme: tiledCfg?.theme || (storyEntry ? safeReadJson(storyEntry, "story.json")?.title : null) || "野外",
        zones: tiledCfg?.zones || [],
        mobs: [],
        chests: [],
        potions: [],
      };
      // ★ 收集包内全部 Tiled 地图 + first.map.json，构建视觉地图包（按文件名去 .json 作 key）
      for (const e of entries) {
        if (/maps\/bak\//i.test(e.name)) continue;
        const fm = /(?:^|\/)maps\/([^/]+)\.json$/i.exec(e.name);
        if (fm && isTiledJson(e.bytes)) {
          try { visFiles[fm[1]] = JSON.parse(new TextDecoder().decode(e.bytes)); } catch { /* skip */ }
        }
        const ff = /(?:^|\/)first\.map\.json$/i.exec(e.name);
        if (ff && !visFirst) { try { visFirst = safeReadJson(e, "first.map.json"); } catch { /* skip */ } }
      }
    } else {
      // 纯文本：先试 JSON 解析
      const text = new TextDecoder().decode(buf);
      let json: any;
      try { json = JSON.parse(text); } catch (e) {
        alert("地图文件解析失败：既不是 JSON 也不是 zip。");
        return;
      }
      // ★ Tiled 导出格式（layers/width/height）→ 走 normalizeTiledMap
      if (Array.isArray(json?.layers) && (json?.tilewidth || json?.tileheight)) {
        const tiledCfg = normalizeTiledMap(json, file.name.replace(/\.json$/i, ""));
        // 单张 Tiled 图也纳入视觉包（key=文件名去 .json）
        const soloKey = file.name.replace(/\.json$/i, "");
        if (soloKey) visFiles[soloKey] = json;
        mapData = {
          theme: tiledCfg?.theme || "野外",
          zones: tiledCfg?.zones || [],
          mobs: [],
          chests: [],
          potions: [],
        };
      } else {
        // 顶层 MapData 描述
        mapData = {
          theme: String(json.theme ?? "野外"),
          zones: Array.isArray(json.zones) ? json.zones : [],
          mobs: Array.isArray(json.mobs) ? json.mobs : [],
          chests: Array.isArray(json.chests) ? json.chests : [],
          potions: Array.isArray(json.potions) ? json.potions : [],
        };
      }
    }
    if (!mapData) return;
    // 写宿主插件数据表（t_plugin_session_data，dataKey=map_data）
    await toonflowJsApi.pluginData.set("map_data", mapData);
    // 立刻应用：写入 state.map，并刷新 HUD
    if (state.value) {
      state.value = { ...state.value, map: mapData, mapSource: "stored" } as GameState;
    }
    mapTheme.value = mapData.theme;
    console.info("[field-survival] 地图已上传并绑定：", file.name, "size=", file.size);
    // ★ 故事绑定：把完整视觉文件集写进 map_visual 并刷新缓存，随后 switchLevel 会优先渲染这套世界
    if (Object.keys(visFiles).length > 0) {
      try {
        await toonflowJsApi.pluginData.set("map_visual", { files: visFiles, first: visFirst });
        await loadStoryMapBundle(true);
        // ★ 实体档案随视觉包一起来（entity_types.json）→ 强制重载注册表
        loadEntityRegistry(true);
        // ★ 新包里可能带了新图集 → 一并替换（否则地面/精灵仍是旧图集）
        try {
          const objUrl = getStoryTilesetObjectUrl();
          if (objUrl) await applyTilesetImage(objUrl);
        } catch (e) {
          console.warn("[field-survival] 替换包内图集失败（沿用当前图集）:", e);
        }
        console.info("[field-survival] 视觉地图包已写入 map_visual：", Object.keys(visFiles));
      } catch (e) {
        console.warn("[field-survival] 写 map_visual 失败（不影响元数据）：", e);
      }
    }
    if (state.value?.phase === "playing") {
      void switchLevel(currentLevelName.value);
    }
  } catch (err) {
    console.error("[field-survival] 上传地图失败：", err);
    alert("上传失败：" + (err as Error).message);
  } finally {
    mapUploading.value = false;
    mapUploadDone.value = true;
    if (mapUploadDoneTimer) window.clearTimeout(mapUploadDoneTimer);
    mapUploadDoneTimer = window.setTimeout(() => {
      mapUploadDone.value = false;
      mapUploadDoneTimer = 0;
    }, 3000);
  }
}

/* ---------------- 玩家/物品/技能 → pluginData 持久化 ---------------- */
/**
 * 把当前玩家实体（hp/mp/level/exp/...）+ items + skills 写到
 * t_plugin_session_data.dataKey=player_card，AI 聊天窗口后续可读到。
 */
function savePlayerCardToSession() {
  const s = state.value;
  if (!s) return;
  const me = s.entities.find((e) => e.side === "player");
  if (!me) return;
  const card = {
    name: me.name,
    level: me.level,
    exp: me.exp,
    expToNext: me.expToNext,
    hp: me.hp,
    maxHp: me.maxHp,
    mp: me.mp,
    maxMp: me.maxMp,
    atk: me.atk,
    def: me.def,
    money: s.money ?? 0,
    kills: s.kills ?? 0,
    drops: Array.isArray(s.drops) ? [...s.drops] : [],
    items: Array.isArray(s.items) ? s.items.map((it) => ({ ...it })) : [],
    skills: Array.isArray(s.skills) ? s.skills.map((sk) => ({ ...sk })) : [],
    savedAt: Date.now(),
  };
  toonflowJsApi.pluginData
    .set("player_card", card)
    .then(() => console.info("[field-survival] 玩家数据已存 pluginData:player_card"))
    .catch((e) => console.warn("[field-survival] 存 player_card 失败（宿主未接入？）:", e));
}

/** 防抖：500ms 内连续变更只发一次 */
function schedulePlayerCardSave() {
  if (saveDebounce) window.clearTimeout(saveDebounce);
  saveDebounce = window.setTimeout(() => {
    saveDebounce = 0;
    savePlayerCardToSession();
  }, 500);
}

/** 玩家阵亡或结算时立刻同步一次（不等防抖） */
function savePlayerCardNow() {
  if (saveDebounce) { window.clearTimeout(saveDebounce); saveDebounce = 0; }
  savePlayerCardToSession();
}

/**
 * 结算页「复活」：原地复活 —— 位置不变，血量与状态恢复为可正常游玩。
 *   主路径：sendTick("revive") → 宿主（entry.ts / entry.js）或本地模拟宿主（mockHost.ts）
 *           把玩家 alive=true、hp=maxHp，phase 由 over 回到 playing，玩家坐标保持死亡处不变。
 *   兜底：宿主未接入 revive 动作时（旧宿主 / 纯静态打开 game.html），前端本地自愈，
 *         保证「复活」按钮在任何环境下都能继续游玩。
 */
function reviveGame() {
  sendTick("revive", {});
  window.setTimeout(localReviveIfStillOver, 300);
}

function localReviveIfStillOver() {
  const s = state.value;
  if (!s || s.phase !== "over") return;      // 宿主已完成复活，无需兜底
  const me0 = s.entities.find((e) => e.side === "player");
  if (!me0) return;
  me0.alive = true;
  me0.hp = me0.maxHp;                        // 满血
  me0.vx = 0;
  me0.vy = 0;
  s.result = null;
  s.phase = "playing";                       // 回到可正常游玩
  lastLocalPose = { x: me0.x, y: me0.y, facing: me0.facing };   // 位置不变，并接管本地权威位姿
}

/* ---------------- 生命周期 ---------------- */
let stopHost: (() => void) | null = null;
/**
 * ★ 2026-12-21（③）宿主状态消费的「就绪门」。
 *
 * 监听现在**第一时间注册**（早于任何 await），启动期宿主推来的状态先缓存到这里，
 * 等 bootPlugin 走到原来的注册点再按原顺序消费 —— 既不丢启动期状态，
 * 也不打乱「地图/装饰都就绪后才处理宿主状态」的既有执行顺序。
 */
let hostStateReady = false;
/** 启动期缓存的最新一条宿主状态（只留最新一条，旧的已被覆盖）。 */
let pendingHostState: any = null;
/** 真正的状态处理实现（bootPlugin 内赋值）；未就绪前不会被调用。 */
let applyHostState: (d: any) => void = () => { /* 尚未就绪 */ };
/** 放行缓存状态：初始化就绪（或初始化失败）时调用。 */
function flushPendingHostState(): void {
  hostStateReady = true;
  if (!pendingHostState) return;
  const p = pendingHostState;
  pendingHostState = null;
  try { applyHostState(p); } catch (e) { console.error("[convoy] 处理缓存宿主状态异常：", e); }
}
/** ★ 网络延迟订阅的清理函数（血条旁的 RTT 显示用） */
let stopNetLatency: (() => void) | null = null;
/** ★ 网络延迟 ping 定时器（每 2 秒一次） */
let netPingTimer: number | null = null;
/** ★ 动作积压指标的订阅清理 */
let stopRtMetrics: (() => void) | null = null;

// ★ 刷新恢复去重标记 + 兜底 watch（2026-12-10）：--conn 下刷新后先 phase=select，
//   点「开始游戏」后宿主才把 convoy 恢复推来——若只 watch convoy.current，可能
//   current 在 select 期就绪（值不再变）而进 playing 后 watch 永不再触发（实测
//   两次刷新一次恢复一次落城镇）。这里双源监听 [current, phase]：任一变化都重判。
let convoyRestoreDone = false;

/**
 * ★ 2026-12-21 修「路段尚未拼装，无法重新生成」：恢复段只 prepare 不切图 + 并发重复执行。
 *   根因：进入 playing 的视觉包刷新链在 `restored` 分支里**自己**把 convoyRestoreDone 置真并
 *   prepare 了恢复段（convoySeg0），紧接着的 `if (convoyRestoreDone || segReadyNow)` 又把它当成
 *   「恢复已接管」直接跳过 switchLevel → currentLevelName 停在起始占位关（DEFAULT_START_LEVEL
 *   = convoySeg1），而 built 里只有 convoySeg0/convoySeg-1 → 路段页显示「路段1」，点「重新生成
 *   路段地图」被守卫拒绝：「路段尚未拼装，无法重新生成」。
 *   收敛成一份恢复执行：恢复 watch 与开局链共用，并发只跑一次；prepare 完必须真正
 *   switchLevel 到目标段（或确认已在目标段且已拼装）才算完成。
 */
let convoyRestorePromise: Promise<boolean> | null = null;
/** 真正已就位：当前关名 = 目标段 + 该段地图已载入 mapCfg + 已拼装。
 *  （占位关 convoySeg1 同名但 mapCfg 还是兜底图 → 不算就位，必须真的切过去） */
function isSegmentLanded(target: string): boolean {
  return (
    sameLevel(currentLevelName.value, target) &&
    !!loadedLevelName && sameLevel(loadedLevelName, target) &&
    !!getBuiltSegment(target)
  );
}
async function restoreConvoySegment(target: string): Promise<boolean> {
  if (convoyRestorePromise) return convoyRestorePromise;
  convoyRestoreDone = true;
  convoyRestorePromise = (async () => {
    const landed = () => isSegmentLanded(target);
    try {
      if (landed()) return true;
      try {
        await prepareConvoySegment(target, () => state.value);
      } catch (e) {
        console.warn("[convoy] 恢复段准备异常：", target, e);
      }
      if (landed()) return true;
      let ok = await switchLevel(levelKeyOf(target) || target, { skipImageGate: true });
      if (!ok && levelSwitching.value) {
        // 撞上其它进行中的切图（传送/副本等）→ 等它收尾后再试一次
        const t0 = Date.now();
        while (levelSwitching.value && Date.now() - t0 < 16000) {
          await new Promise((r) => window.setTimeout(r, 120));
        }
        if (!landed()) ok = await switchLevel(levelKeyOf(target) || target, { skipImageGate: true });
      }
      const good = landed() || ok;
      if (!good) console.warn("[convoy] 恢复段切图未完成：", target, "current=", currentLevelName.value);
      return good;
    } finally {
      convoyRestorePromise = null;
      // 没落到目标段 → 放开标记，允许后续状态变化时重试；成功了就保持已恢复
      if (!landed()) convoyRestoreDone = false;
    }
  })();
  return convoyRestorePromise;
}

watch(
  [
    () => (state.value as any)?.convoy?.current,
    () => (state.value as any)?.phase,
    // ★ 2026-12-21：副本上下文也要进监听源 —— 宿主可能在 phase 不变的情况下
    //   才把 dungeonContext 推过来（刷新恢复 / 复活），只听 [current, phase] 会漏掉。
    () => (state.value as any)?.dungeonContext?.key || "",
  ] as any,
  async (vals) => {
    const s: any = state.value;
    if (!s || s.phase !== "playing") return;
    // ★ 2026-12-21：人在副本里（dungeonContext）**优先回副本**，且不受
    //   convoyRestoreDone 影响 —— 之前「先判 convoyRestoreDone 再判副本」，
    //   导致：刷新后先做过一次路段恢复（标记置真）→ 之后副本上下文才到 →
    //   watch 直接 return → **前端永远留在路段**，副本上下文成孤儿
    //   （实测：复活后宿主 levelName 被前端覆盖成 convoySeg1，副本地图没显示）。
    // ★ 2026-12-21 补齐：刷新/复活时**要回副本**，而不是留在路段。
    //   根因：生成型副本的地图只存在副本储存位，刷新后前端手里没有副本地图；
    //   这里先读档注册地图（并通知宿主重落地副本实体），再切回副本关卡。
    const dc0 = (s as any).dungeonContext;
    if (dc0) {
      const dk = String(dc0.key || "");
      const dlv = String(dc0.levelName || dk || "");
      if (dk && dlv && dlv !== currentLevelName.value) {
        const rr = await reattachDungeonMap(dk, { notifyHost: true });
        if (rr.ok) {
          try {
            await switchLevel(dlv, { skipImageGate: true });
            console.info("[convoy] 刷新恢复：回到副本", dlv);
          } catch (e) {
            console.warn("[convoy] 刷新恢复：切回副本失败：", e);
          }
        } else {
          console.warn("[convoy] 刷新恢复：副本地图复原失败：", rr.msg);
        }
      }
      return;
    }
    if (convoyRestoreDone) { probeLog(`恢复watch 跳过: convoyRestoreDone 已置位 no=${vals?.[0]}`); return; }
    const no = Number(vals?.[0]);
    if (!Number.isFinite(no) || no < 0) { probeLog(`恢复watch 跳过: no 非法 vals0=${vals?.[0]}`); return; }
    const visitedN = Object.keys(s.convoy?.visited || {}).length;
    if (!(no > 0 || visitedN > 0)) { probeLog(`恢复watch 跳过: no=${no} visitedN=${visitedN}`); return; }
    convoyRestoreDone = true;
    const target = segmentLevelName(no);
    // ★ 2026-12-12 修「路段尚未拼装，无法重新生成」（无专门地图集时必现）：
    //   DEFAULT_START_LEVEL 本身就是 "convoySeg1"（无地图集 → first.map.json 缺失 → 回退默认值），
    //   onMounted 把 currentLevelName 直接赋成路段名（不经过 prepare）。刷新恢复目标=第 1 段时
    //   名字恒相同，这里若只按名字判同就 return，prepareConvoySegment 永远不跑 → built 空、
    //   宿主未拼装、存档/地形参考不加载 → 面板「路段图名称 #1 / 模式 生成中」、
    //   「重新生成路段地图」报「路段尚未拼装」。名字相同还必须 built 里真有这张图才算已就位。
    const alreadyBuilt = !!getBuiltSegment(currentLevelName.value);
    probeLog(`恢复watch: target=${target} current=${currentLevelName.value} sameLevel=${sameLevel(currentLevelName.value, target)} built=${alreadyBuilt}`);
    if (sameLevel(currentLevelName.value, target) && alreadyBuilt && isSegmentLanded(target)) { probeLog(`恢复watch: 同名且已就位 → 提前 return target=${target}`); return; }
    console.info("[convoy] 刷新恢复：convoy.current 就绪 → 回到上次路段", target);
    const okRestore = await restoreConvoySegment(target);
    probeLog(`恢复watch: restoreConvoySegment(${target}) → ${okRestore} current=${currentLevelName.value} loaded=${loadedLevelName} built=${!!getBuiltSegment(currentLevelName.value)} targetBuilt=${!!getBuiltSegment(target)}`);
  },
);

/**
 * ★ 2026-12-21（③）启动时序加固。
 *
 * 原来 onMounted 是一个近千行的 async 函数体，有两个致命结构问题：
 *   1. 宿主状态监听注册在**函数体末尾**（往上约 600 行、期间有多个 await）
 *      → 启动期宿主推来的状态被整段丢掉；
 *   2. 函数体中任何一句抛错 → 监听与 notifyLoaded 都不执行
 *      → 插件永久收不到状态（错误只出现在 iframe 自己的 console 里，宿主完全看不见）。
 *
 * 现在拆成「薄壳 + bootPlugin」：
 *   - 薄壳：**第一时间**注册宿主状态监听（启动期消息先缓存），bootPlugin 失败也不丢状态；
 *   - bootPlugin：承接原有全部初始化逻辑（逻辑与顺序完全不变）；
 *   - finally：无论如何都 notifyLoaded()，宿主一定收到握手并推状态。
 */
onMounted(async () => {
  // ★ 宿主状态监听：先注册、先缓存（bootPlugin 未就绪前只缓存不消费）
  stopHost = onHostState((d) => {
    if (!hostStateReady) { pendingHostState = d; return; }
    applyHostState(d);
  });
  try {
    await bootPlugin();
  } catch (e) {
    console.error("[convoy] onMounted 初始化异常（插件功能可能不完整）：", e);
    ready.value = true;   // 别白屏：至少把选人页亮出来
  } finally {
    // 无论成功失败：放行缓存状态 + 通知宿主「插件已就绪」，宿主才会推状态
    flushPendingHostState();
    notifyLoaded();
  }
});

/** 应用启动：加载地图 → 初始化 chunk / 装饰 → 开启渲染循环 */
async function bootPlugin() {
  // ★ 网络延迟（血条旁显示）：订阅 bridge 的 RTT 变化（专用 ping 一发一收 → 真实往返时延）
  stopNetLatency = onNetLatency((v) => { netLatency.value = v; });
  // ★ 动作积压指标（waitMs 排队等待 / execMs 执行 / depth 队列深度）
  stopRtMetrics = onRtMetrics((v) => { rtMetrics.value = v; });
  //   每 2 秒 ping 一次；进局后（playing）才发，避免选人页无谓请求
  netPingTimer = window.setInterval(() => {
    // ★ 任何阶段都测（选人页也能看到延迟）—— ping 是独立通道，不依赖 tick
    if (!state.value) return;
    sendNetPing();
  }, 3000);
  //   进局立刻测一次（不然要等 2 秒才出数）
  window.setTimeout(() => {
    if (String((state.value as any)?.phase || "") === "playing") sendNetPing();
  }, 800);
  // ★ 音效手势解锁：插件 UI 跑在宿主 iframe 里，宿主外层的手势**不传递**到 iframe，
  //   所以必须挂在插件文档自身的 pointerdown/keydown 上（浏览器自动播放策略要求）。
  //   音效总开关关闭时这个监听会立刻自我移除（bindUnlockGesture → unlockAudio 直接 return）。
  unlockGestureCleanup = bindUnlockGesture();
  // ★ 调试句柄：standalone/dev-host 下可从控制台切图（window.__switchLevel("Mulberry Forest")）
  (window as any).__switchLevel = switchLevel;
  // ★ 调试句柄：hidden tab rAF 冻结时手动渲染一帧（取证 canvas 像素 / __portalProbe 用）
  (window as any).__forceRender = () => { try { render(); } catch (e) { console.warn("[convoy] __forceRender 异常:", e); } };
  // ★ 调试句柄：hidden tab 手动推进 n 个真实 localTick（输入/移动/门口判定/切图全走真逻辑）
  (window as any).__stepTick = (n: number) => {
    try {
      for (let i = 0; i < n; i++) {
        localTick();
        // ★ 附近扫描组也跑（渲染循环里 10Hz 做的事）：hidden 下 rAF 冻结，
        //   不补这一步就永远不弹「驾驶/乘坐」按钮（载具上车路径无法验证）。
        runNearScans();
      }
    } catch (e) { console.warn("[convoy] __stepTick 异常:", e); }
  };
  // ★ 挂机兜底哨兵：hidden 时 rAF 停摆 → 1Hz 补偿 10 个 localTick（等速推进/切段）
  //   ★★ 2026-12-16：hidden 时**还要给宿主上报 tick** —— 渲染循环整体被浏览器冻结，
  //   只推进本地 tick 的话，宿主侧 step() 停摆 → 敌人 AI / 禁区 / 限时（「别待太久」）
  //   / 回头判定全部失效（实测副本 400+ 秒限时规则都不触发）。隐藏时宿主逻辑照常跑。
  hiddenTickTimer = window.setInterval(() => {
    const stH = state.value;
    if (!stH || stH.phase !== "playing" || tickHalted.value) return;
    if (typeof document !== "undefined" && document.hidden) {
      for (let i = 0; i < 10; i++) localTick();
      // 隐藏时也发 tick（1Hz 足够，宿主只镜像位姿 + 跑规则/AI）
      if (!isTurnBased()) reportTickToHost();
    }
  }, 1000);
  onUnmounted(() => { if (hiddenTickTimer != null) { window.clearInterval(hiddenTickTimer); hiddenTickTimer = null; } });
  // ★ AI 托管独立心跳（2026-12-21）：Worker 定时器 → 页面进后台也不被节流 →
  //   托管角色照常决策、走动、与场景交互（用户实测「客人站着不动」的根因修复）。
  //   只在 playing 阶段驱动（菜单/结算不驱动），避免空转。
  aiClockHandle = startAiClock(() => {
    const stA = state.value;
    if (!stA || stA.phase !== "playing" || tickHalted.value) return;
    void tickAllAIs(stA as any, (stA as any).tick || 0);
    // ★ 诊断探针：心跳是否真的在跑（跨源 iframe 抓不到 console → 写 pluginData）
    aiClockTicks += 1;
    if (aiClockTicks % 50 === 0) {
      void toonflowJsApi.pluginData.set("ai_clock_diag", {
        ticks: aiClockTicks,
        driver: aiClockHandle?.driver || "?",
        at: Date.now(),
        phase: (stA as any).phase,
        hostTick: (stA as any).tick || 0,
        hidden: typeof document !== "undefined" ? !!document.hidden : false,
      }).catch(() => {});
    }
  });
  onUnmounted(() => { if (aiClockHandle) { aiClockHandle.stop(); aiClockHandle = null; } });
  // ★ TEMP-TEST（2026-12-04 路段切段/夹取验证用，验完删）：瞬移玩家到指定 x 米
  (window as any).__segTestJump = (m: number) => {
    const st = state.value;
    const meE = st?.entities.find((e) => e.side === "player");
    if (!meE) return "no player";
    meE.x = m;
    return `jumped x=${m}`;
  };
  // ★ 事件系统初始化（map_design 事件引擎）：注入游戏钩子
  initEventEngine({
    currentMapFile: () => levelNameToFileSafe(currentLevelName.value),
    player: () => {
      const me = (state.value?.entities ?? []).find(e => e.side === "player");
      return me ? { id: me.id, x: me.x, y: me.y } : null;
    },
    entityByTiledId: (tiledId: string) => {
      // ★ 同时认 mapnpc_*（NPC/设施）和 mapmob_*（野怪/练习假人）——
      //   练习假人是 mapmob_<tiledId>_<ts> 实体，事件脚本要用它找目标。
      const e = (state.value?.entities ?? []).find(en => {
        const id = String(en.id);
        return id.startsWith(`mapnpc_${tiledId}_`) || id.startsWith(`mapnpc_${tiledId}`)
          || id.startsWith(`mapmob_${tiledId}_`) || id.startsWith(`mapmob_${tiledId}`);
      });
      return e ? {
        id: e.id, x: e.x, y: e.y, name: e.name,
        level: e.level, alive: e.alive, side: e.side,
        hp: e.hp, maxHp: e.maxHp,
        trainingDummy: (e as any).trainingDummy, dummyMode: (e as any).dummyMode,
      } : null;
    },
    /** ★ 实体可变引用（事件脚本改假人阵营/血量用） */
    entityRef: (tiledId: string) => {
      const e = (state.value?.entities ?? []).find(en => {
        const id = String(en.id);
        return id.startsWith(`mapnpc_${tiledId}_`) || id.startsWith(`mapnpc_${tiledId}`)
          || id.startsWith(`mapmob_${tiledId}_`) || id.startsWith(`mapmob_${tiledId}`);
      });
      if (!e) return null;
      // ★ fix（模拟实战假人不攻击）：脚本改「阵营/模式」时 bump 上报世代 ——
      //   宿主按 epoch 变化才重建敌怪表，脚本 setField(side:"enemy") 不 bump 的话
      //   宿主永远看不到这份更新（假人在宿主表里根本不存在/还是旧状态）
      //   → duel 假人不追击不攻击。
      // ★ 只对 side / dummyMode bump，**hp / alive 不 bump**：
      //   ① hp/alive 是**宿主权威**字段（伤害在 entry.ts damage() 结算后回推），
      //      前端合并时用宿主那份（见 onHostState 的 hostDummyStates 合并），
      //      不依赖 epoch 重建；
      //   ② 站桩回血定时器每秒改 hp、每次受击也改 hp → 若 bump 会让宿主
      //      **每 tick 重建整张敌怪表**（实测 376 tick 里刷了 35 条
      //      「当前关卡敌怪已接入宿主 AI（4 只）」→ 事件日志被污染 + 无谓重建开销）。
      const proxy = new Proxy(e as any, {
        set(target, prop, value) {
          target[prop] = value;
          if (prop === "side" || prop === "dummyMode") {
            bumpLocalMobsEpoch();
          }
          return true;
        },
      });
      return proxy;
    },
    toast: (text: string, color?: string) => showToast(text),
    subtitle: (text: string, durationMs?: number) => {
      // 字幕用 toast + eventLog 组合（v0.2 接独立字幕层）
      showToast(text);
      if (state.value) state.value.events.push(`[字幕] ${text}`);
    },
    eventLog: (text: string) => {
      if (state.value) state.value.events.push(`[事件] ${text}`);
      console.info("[event]", text);
    },
    teleport: (mapName: string, x: number, y: number) => {
      if (!state.value) return;
      const s = state.value;
      s.sysRevision = Math.round(Number(s.sysRevision) || 0) + 1;
      (s as any).teleportTarget = { mapName, x, y, name: mapName, rev: s.sysRevision };
    },
    confirm: (opts) => evConfirmOpen(opts),
    select: (opts) => evSelectOpen(opts),
    prompt: (opts) => evPromptOpen(opts),
    /** ★ 结果弹窗（模态）：脚本侧「必须点确认」的反馈走这里，与面板操作体验一致 */
    notice: (opts) => evNoticeOpen({
      title: opts.title,
      detail: opts.detail,
      okText: opts.confirmText,
    }),
    /** ★ 玩家卡只读快照（设施脚本做门槛判断：钱/等级/血量） */
    playerCard: () => {
      const me = (state.value?.entities ?? []).find(e => e.side === "player");
      return {
        level: Math.max(1, Math.round(Number((state.value?.playerCard as any)?.level) || 1)),
        money: sysGold.value,
        hp: Math.round(Number(me?.hp ?? 0)),
        maxHp: Math.round(Number(me?.maxHp ?? 0)),
      };
    },
    openShopPanel: (opts) => openForgeAlchemyPanel(opts.mode, opts.tab || "sell", opts.goods as any[] | undefined),
    /** ★ 故事包内任意 JSON 读取（地图集自带数据文件，插件不存业务数据） */
    readStoryJson: (path: string) => readStoryJson(path),
    agentRun: (agentName, prompt, opts) => eventAgentRun(agentName, prompt, opts),
    bagList: async () => eventBagList(),
    bagRemove: async (name, count) => eventBagRemove(name, count),
    giveItem: (name, count) => evGiveItem(name, count),
    giveItemToAi: (roleId, name, count) => evGiveItemToAi(roleId, name, count),
    pluginData: {
      get: async (key: string) => {
        try { return await toonflowJsApi.pluginData.get(key); } catch { return null; }
      },
      set: async (key: string, value: unknown) => {
        try { await toonflowJsApi.pluginData.set(key, value); } catch { /* ignore */ }
      },
    },
    /** ★ 事件脚本调用后端命令 */
    runCmd: (action: string, params: Record<string, unknown>) => {
      sendTick(action, params);
      return Promise.resolve("");
    },
  });
  // ★ AI 托管系统 LLM 调用器（v0.2：走宿主 agent 通道）
  registerAILLM(callBrainLLM);
  // ★ 短信回复的地图 NPC 解析器：会话 members 里存的是 mapnpc_<tiledId>，
  //   该 NPC 不在玩家 50m 内时不会注入 entities → findEntityById 需要
  //   从地图配置表还原（否则玩家给远处 NPC 发短信永远石沉大海）。
  registerMapNpcResolver((id: string) => {
    if (!String(id).startsWith("mapnpc_")) return null;
    const tiledId = Number(String(id).slice("mapnpc_".length));
    const npc = (mapCfg.value?.npcs || []).find((n) => Number(n.id) === tiledId);
    if (!npc) return null;
    return { name: npc.displayName || npc.name, level: 1, hp: 50, maxHp: 50 };
  });
  // ★ AI 托管运行时配置（用户可调，落库 t_plugin_session_data）
  //   必须在 AI 开始工作前加载，否则开局头几轮用默认间隔跑。
  await loadUserAISettings();
  // ★ V2 行为链（2026-11-15）：注入持久化桥 + 恢复存档（计划/历史跨刷新续接）
  setBehaviorChainStore(makeAIConfigStore());
  await loadBehaviorChains();
  // ★ 只读调试钩子：bsk/E2E 自动化巡检用（evaluate 里摸不到 Vue 内部实例，
  //   生产构建下 __vue_app__._instance 在隔离世界不可读）。只读 getter，无副作用。
  (window as any).__FS_DEBUG__ = {
    get state() { return state.value; },
    /** ★ V2 行为链调试：读某角色的 AIState（计划/历史/托管） */
    ai: (id: string) => getAIStateSnapshot(id),
    get mapCfg() { return mapCfg.value; },
    /** ★ 短信回复链路诊断：calls/sent/busySkips（见 brainDiag 注释） */
    get brain() { return { ...brainDiag, busy: brainBusy, waiters: brainResultWaiters.length }; },
    /**
     * ★ 对话 E2E 巡检入口（bsk / 浏览器控制台）：
     *   __FS_DEBUG__.chat.open("<entityId>", "<名字>") → 发起一轮真实大模型对话
     *   __FS_DEBUG__.chat.options()                    → 请求 3 个发言选项
     *   结果读 __FS_DEBUG__.chat.messages / .options / .error / .pending
     */
    chat: {
      open: (id: string, name?: string) => {
        chatNpcId.value = String(id || "");
        chatNpcName.value = String(name || "");
        chatMessages.value = [];
        chatOptions.value = [];
        chatError.value = "";
        chatAgentResp.value = "";
        chatActive.value = true;
        return triggerChatSpeak("response");
      },
      // ★ 注意：不能叫 options（与下面 get options 同名会被 getter 覆盖）
      genOptions: () => triggerChatSpeak("options"),
      say: (text: string) => triggerChatSpeak("response", text),
      get messages() { return chatMessages.value; },
      get options() { return chatOptions.value; },
      get error() { return chatError.value; },
      get pending() { return chatPending.value; },
      get npcId() { return chatNpcId.value; },
    },
    get nearChat() { return nearChat.value; },
  };

  // ★ 启动事件系统面板数据同步（轮询 player_flags + repeat 计数）
  startSysEventSync();

  // ★ --conn 模式（dev-host / 真实宿主）：Vue app 就绪后主动通知宿主推送 select state
  //   dev-host 的 PAGE 模板里注册了 window.__devHostPluginLoaded 监听，
  //   收到后触发 storyData 加载 → init → select state 推送
  //   ★ 独立预览（?__standalone=1）：即便 dev-host 注入了 __CONN__="1"/__STORY__，也跳过本分支，
  //     不走"等真实宿主"逻辑，直接由下面 standalone 初始化吃 window.__initialState。
  const isStandalonePreview = /[?&]__standalone(=1)?(&|$)/.test(location.search);
  if (!isStandalonePreview && ((window as any).__CONN__ === "1" || (window as any).__STORY__)) {
    console.info("[field-survival] --conn 模式：等待真实宿主推送 state");
    window.__devHostPluginLoaded = window.__devHostPluginLoaded || [];
    window.__devHostPluginLoaded.push(() => {
      console.info("[field-survival] dev-host 已收到插件加载通知");
    });
    // 向父窗口（dev-host）发送加载完成消息，触发 init 流程
    window.parent?.postMessage({ type: "tf_plugin_loaded", pluginId: (window as any).__entryPluginId || "com.toonflow.minigame-field-survival" }, "*");
  }

  // ★ standalone（mockHost）：先吃下初始 state（window.__initialState 由 mockHost 写入）
  const initial = (window as any).__initialState;
  if (initial && !state.value) {
    state.value = initial;
  }
  // ★ 起始地图（回归修复）：起始关卡名来自 maps/first.map.json 的 start_map.value，
  //   用它初始化 currentLevelName，并加载"开局首张地图"。
  //   文件缺失 / 解析失败 / 字段为空 → 回退 DEFAULT_START_LEVEL（"Mulberry Town"），绝不抛错。
  // ★ 故事绑定：先把当前会话的视觉地图包(map_visual)读进缓存，
  //   供下面的 loadStartLevelName / loadMapConfig 优先取用（取不到回退 ui/maps）。
  //   生产 iframe 下 **不阻塞选人**：选人面板只需要 state.roles（十几 KB 的 JSON），
  //   而地图包是 17MB base64 + 36MB 解压（数秒），await 会把「角色加载慢」直接放大成
  //   数秒白屏。改为后台加载：进入 playing 时另有 force=true 的强制重读 + 切图兜底
  //   （见下方 start 成功分支），选人阶段晚一点拿到包完全无感。
  void loadStoryMapBundle().catch((e) => console.warn("[field-survival] 地图包后台加载失败:", e));
  // ★ 启动环境/安装态监视（选人页状态条每 1s 刷新；进 playing 后状态条随 section 隐藏，
  //   轮询器开销极小，不专门停）。
  startMapPackWatch();
  // ★ 2026-12-21：提前拉 convoy 设定包（十几 KB），让环境条能显示真实路段数。
  //   本故事是程序化路段（map_visual 包里没有 maps/*.json 关卡图），
  //   路段数来自 convoy/pack.json 的模板数组 —— 不预拉就只剩「程序化路段」这种模糊说法。
  void loadConvoyPack().then(() => pollMapPack());
  // ★ 图集来源（2026-10-22）：
  //   dev → 已在 assets.ts 里指向本地地图集 URL（workshops 最新），这里不动；
  //   生产（已安装插件）→ 数据库 map_visual 包内的 images/compiled_tileset_32x32.png 是权威图集，
  //     取出后替换当前图集；包内没有则保留 public/ 兜底。
  //   ★ 同样不阻塞：图集没换上之前用 public/ 兜底（同源编译产物，内容一致），
  //     包内图集到位后 applyTilesetImage 会热替换 + invalidateBake。
  void (async () => {
    try {
      await loadStoryMapBundle(); // 幂等（loaded 标记），等待上面的后台加载完成
      const objUrl = getStoryTilesetObjectUrl();
      if (objUrl) {
        await applyTilesetImage(objUrl);
      } else {
        console.info("[field-survival] 故事视觉包内无图集，沿用 public 兜底图集");
      }
    } catch (e) {
      console.warn("[field-survival] 应用包内图集失败（沿用兜底）:", e);
    }
  })();
  let startLevel = await loadStartLevelName();
  // ★ 独立预览模式（地图编辑器 window.open ?__standalone=1&map=<文件名>）：
  //   URL 的 map 参数强制进指定地图（覆盖 first.map.json 的 start_map），直接预览正在编辑的那张图。
  try {
    const up = new URLSearchParams(location.search);
    const urlMap = up.get("map");
    if (urlMap) startLevel = decodeURIComponent(urlMap).trim();
  } catch { /* ignore */ }
  currentLevelName.value = startLevel;
  console.info("[field-survival] 起始关卡（maps/first.map.json start_map.value）：", startLevel);
  // ★ v3：先加载地图配置（开局地图 = startLevel），得到 scale / zoom / 装饰物 / chunk 数据
  try {
    const cfg = await loadMapConfig(startLevel);
    mapCfg.value = cfg;
    // fallbackMapConfig（notes 含 fallback）不是真地图 → 不算已加载该关卡
    loadedLevelName = String((cfg as any)?.notes || "").includes("fallback") ? "" : startLevel;
    // ★ 建碰撞网格（对齐 Rotten-Soup 的 Tile.blocked()：墙/水/树来自 tileset 属性）
    await rebuildWalkGrid(startLevel);
    // 初始落点安全化：复用 settleSpawn（与切图同一套规则），避免两处规则漂移。
    // 宿主导出的出生坐标只做格中心吸附；不满足"主连通域 + portal 净空"才挪。
    if (walkGrid && walkIndex) {
      const me0 = (state.value?.entities ?? []).find((e) => e.side === "player");
      if (me0) {
        const sp = settleSpawn(me0.x, me0.y);
        if (sp.x !== me0.x || sp.z !== me0.y) {
          console.info(
            `[field-survival] 初始出生点 (${me0.x.toFixed(1)}, ${me0.y.toFixed(1)}) → ` +
              `(${sp.x.toFixed(1)}, ${sp.z.toFixed(1)})`,
          );
          me0.x = sp.x;
          me0.y = sp.z;
          lastLocalPose = { x: me0.x, y: me0.y, facing: me0.facing };
        }
      }
    }
    // ★ 注入地图 NPC（mapnpc_*）→ 让玩家可对话（与 switchLevel 同源逻辑）
    //   放在 settleSpawn 之后：注入有「玩家 50m 内」距离闸，用最终落点判距最准
    injectMapNpcsToState(state.value, cfg);
    // ★ 注入地图怪物 / 练习假人（mapmob_*）—— 与 switchLevel 同源逻辑。
    //   ★ 开局原本**不注入** mobs → 练习假人（trainingDummy）等本地权威实体在开局时
    //   根本不存在 → 走近也没按钮、也打不了。开局必须补上这一步。
    currentMapMobTs = String(Date.now());
    injectMapMobsToState(state.value, cfg);
    // 开局也武装切图闸门（首帧即离开触发圈会自动解除，只在落点异常时起作用）
    portalLatchPending = true;
    // ★ 初始关卡的 safe zone 立即发布给 mockHost（切图时会随关卡更新），
    //   并注册"本地敌怪拉取钩子"，避免 mock 整份覆盖把 App 侧生成的怪物抹掉
    publishSafeZones(cfg);
    publishMapBounds(cfg);
    publishLocalMapMobs();
    zoom.value = cfg.default_zoom;
    // 初始化 chunk 系统（基于新 scale）
    chunkSystem = new ChunkTerrainSystem(makeScaleFromMap(cfg));
    chunkSystem.init();
    if (cfg.chunks) chunkSystem.ingestMapData(cfg.chunks);
    // ★ 立即加载玩家初始 chunk（否则 updateAroundPlayer 因同 chunk 提前 return，loaded_chunks 一直为空）
    chunkSystem.updateAroundPlayer(0, 0, performance.now());
    for (let i = 0; i < 30; i++) chunkSystem.tick();  // 一次消费完 pending 队列
    // 装饰物：按 chunk 索引
    initDecorations();
    // ★ 事件系统：首次进图也触发 enter_map（switchLevel 只覆盖后续切图）
    const evInitMapFile = levelNameToFileSafe(startLevel);
    if (evInitMapFile) void afterMapSwitchForEvents(evInitMapFile);
  } catch (err) {
    console.warn("[field-survival] loadMapConfig 失败，使用兜底数据：", err);
    initDecorations();
  }

  // ★ 画布适配触发源：窗口/容器尺寸变化都要重算
  //   （原先 window resize 监听被注释掉、只靠 orientationchange + visualViewport →
  //     宿主 iframe 尺寸变化或页面被缩放时不会重适配，画面比例会一直错到下次转屏）
  window.addEventListener("resize", onViewportResize);
  window.addEventListener("orientationchange", onOrientationChange);
  window.visualViewport?.addEventListener("resize", onViewportResize);
  scheduleFitCanvas();

  /** ★ 409 连击防护：宿主通知「游戏已结束/无活跃状态」后置 true，
   *   loop() 据此停发 tick；收到任何宿主回包（tf_plugin_state）即解除。
   *   tickHalted 已在 script setup 顶层声明（与 loop 同级），此处直接引用。 */
  window.addEventListener("message", (ev: MessageEvent) => {
    const d: any = ev?.data;
    if (d?.type === "tf_plugin_tick_halted") {
      tickHalted.value = true;
      sysNotice.value = "小游戏已结束（可在聊天框重新进入）";
      return;
    }
    // ★ 2026-12-13（无阻塞方案 批次4.4）：宿主告知实时通道降级（WS 断开 → 走 HTTP 回退）
    //   → 提示玩家「操作可能略有延迟」，避免误以为技能坏了。
    if (d?.type === "tf_plugin_notice") {
      const txt = String(d?.text || "");
      if (txt) {
        sysNotice.value = txt;
        try { showToast(txt); } catch { /* ignore */ }
      }
    }
  });

  applyHostState = (d) => {
    // 收到宿主回包说明链路恢复（后端指针自愈 / 用户重进游戏）→ 解除 halt
    if (tickHalted.value) tickHalted.value = false;
    const prevPhase = state.value?.phase;
    // ★ sys_chat 结果回推：后端把大模型结果写在 state.chatResult{reqId}，这里按 reqId 唤醒等待者
    const incomingChat = (d.state as any)?.chatResult;
    if (incomingChat && typeof incomingChat === "object") {
      notifyChatResult(incomingChat);
      notifyBrainResult(incomingChat);
    }
    // ★ sys_agent_run 结果回推：事件系统 AI 生成（锻造/炼丹）走独立通道
    const incomingAgent = (d.state as any)?.agentResult;
    if (incomingAgent && typeof incomingAgent === "object") {
      notifyAgentResult(incomingAgent);
    }
    // ★ 2026-11-22：群聊编排结果回推（独立槽位 groupResult）
    const incomingGroup = (d.state as any)?.groupResult;
    if (incomingGroup && typeof incomingGroup === "object") {
      notifyGroupResult(incomingGroup);
      // ★ 2026-12-08：弹幕/剧情链同槽位回包——推送瞬间按 reqId 精确唤醒等待者。
      //   （单槽位被三链并发覆盖，靠轮询 state 追不上自己的回包，链全部超时死亡）
      notifySegGroupResult(incomingGroup);
    }
    // ★ 宿主/ mock 推送前的本地实体快照：用于把 App 侧生成的地图怪物（mapmob_*）归并保留
    const prevEntities = (state.value?.entities || []) as Entity[];
    const incoming = d.state as GameState;
    const newPhase = incoming?.phase;
    // ★ 关键修复：玩家位姿以本地 tick 为唯一数据源。
    //   宿主推送的 state 中玩家 x/y/facing 是宿主侧镜像值（宿主已不再积分玩家输入），
    //   若整份替换会把本地刚推进的位移回退 → 表现为"走一小步被拖回 / 松手瞬移"。
    if (newPhase === "playing" && prevPhase === "playing" && lastLocalPose) {
      const meHost = incoming?.entities?.find((e) => e.side === "player");
      if (meHost) {
        meHost.x = lastLocalPose.x;
        meHost.y = lastLocalPose.y;
        meHost.facing = lastLocalPose.facing;
      }
    } else if (newPhase !== "playing") {
      // 回到选人 / 结算：清空本地位姿缓存，下一局以宿主 spawn 为准
      lastLocalPose = null;
    }
    // ★ 刷怪权威统一：客户端权威怪（mapmob_/localmob_/zone_）始终在 prevEntities 里。
    //   宿主推送的 incoming.entities 不含客户端怪（宿主没看到 mapmob_*），所以整份
    //   替换会把刚 push 的新图怪全抹掉。规则：
    //     - 玩家/盟友/宿主敌怪（他用 side=ai 或 zone_/localmob_ 之外）→ 用 incoming
    //     - 客户端权威怪（mapmob_/localmob_/zone_）→ 用 prevEntities 的（带 alive 状态）
    //     - 切图后，prevEntities 里的旧图怪 id 不在新图 prevEntities 里 → 自动丢弃
    if (incoming && Array.isArray(incoming.entities)) {
      const incomingIds = new Set(
        incoming.entities.map((e: any) => e?.id).filter((v: any) => typeof v === "string"),
      );
      // ★ fix⑧：本地图合并基准 = 本图世代的客户端权威怪。后端在途旧图怪回流时
      //   id 同为 mapmob_* 前缀，只有"世代 ts == currentMapMobTs"的才是本图刚建的；
      //   旧世代怪一律视为宿主在途残留：不合并（下面各分支都不再放行）、由 incoming
      //   整份替换自然丢弃。localmob_/zone_ 不在世代体系内，仍按前缀识别。
      // ★ 2026-12-21 修「副本里混入路段的入侵种野怪」：在副本里时，
      //   路段怪（localmob_/zone_/mapmob_）**不进**客户端权威合并基准 →
      //   宿主整份替换时它们自然消失（它们已被宿主 park 回原路段，退出副本再回填）。
      const mergingInDungeon = !!((incoming as any)?.dungeonContext);
      const localEnemies = prevEntities.filter(
        (e: any) =>
          e?.side === "enemy" &&
          typeof e?.id === "string" &&
          !mergingInDungeon &&
          // ★ 副本实体（dungeon_*）是**宿主权威**（宿主推什么就是什么）→ 不进「客户端权威怪」合并基准。
          //   否则宿主清掉副本实体（退出/失败）后，前端会把 prevEntities 里的旧副本怪回补回来 → 副本残留。
          !String(e.id).startsWith("dungeon_") &&
          (isCurrentMapMob(e.id) || e.id.startsWith("localmob_") || e.id.startsWith("zone_") ||
          // ★ 进段 boss（2026-12-10）：宿主收编前的窗口内 boss 只在前端本地
          //   （trySpawnSegmentBoss push → epoch+1 上报 → 宿主重建），不在基准里
          //   的话这个窗口内整份替换会把本地 boss 抹掉 → 上报从此没有它。
          (e as any)?.is_boss === true ||
          // ★ 任务怪（2026-12-10）：kill 目标 mapmob_qt_* 同 boss 口径进合并基准，
          //   否则宿主回推把刚生成的任务怪冲掉（「任务板提示了但路上没有」同批）。
          e.id.startsWith("mapmob_qt_")),
      );
      // ★ fix⑧：incoming 里混进的宿主回流旧世代怪直接剔除（切图在途窗口的残留），
      //   否则它们与后端重建表叠加，反复切图越积越多（城镇出现森林怪）。
      //   ★ 剧情·路段·发言（2026-12-10 验证修复）：进段 boss（mapmob_boss_xxx，无
      //   _<世代> 后缀）被宿主 applyLocalEnemies 正当收编后随推送回来，若按
      //   isCurrentMapMob 判定会被误当「在途残留」剔掉 → 宿主明明有 boss、前端
      //   永远看不见（实测 hostAll 有 boss、feAll 无）。boss 带 is_boss 标记放行。
      // ★ 客户端权威实体账本回补（任务板/委托目标/载具）：宿主 entities 里没有它们，
      //   合并进来 → 不会被整份替换冲掉（召唤任务板 / 刷委托目标都需要这条）。
      try {
        const curRef = parseSegmentLevel(currentLevelName.value);
        const curSegKey = curRef ? windowKeyOf(curRef) : "";
        mergeClientEntities(incoming.entities, curSegKey);
      } catch { /* 合并失败不影响 */ }
      const staleBackflow = incoming.entities.filter(
        (e: any) =>
          e?.side === "enemy" &&
          typeof e?.id === "string" &&
          e.id.startsWith("mapmob_") && !isCurrentMapMob(e.id) &&
          (e as any)?.is_boss !== true &&
          // ★ 任务怪（2026-12-10）：mapmob_qt_* 无世代后缀，宿主收编后随推送回来
          //   会被这里的「在途残留」判定误剔（boss 同款坑）——显式放行。
          !e.id.startsWith("mapmob_qt_"),
      );
      if (staleBackflow.length) {
        const staleIds = new Set(staleBackflow.map((e: any) => e.id));
        incoming.entities = incoming.entities.filter((e: any) => !staleIds.has(e?.id));
      }
      // ★ 客户端权威中立实体（mapnpc_*，地图 Actors 层的城镇 NPC）— 同样不在 incoming 里，
      //   必须按合并而非丢弃。规则与 mapmob_* 对齐。
      //   ★ 练习假人（trainingDummy，mapmob_* 前缀、side=neutral）也归此类——
      //   事件脚本会改它的 side/hp，若不回补会被宿主整份覆盖（改了白改）。
      // ★ 切图期间（switchingLevel）不回补任何 mapnpc_* —— switchLevel 已把旧图 NPC 清掉，
      //   新图 NPC 尚未注入；此时回补 prevEntities 里的 mapnpc_* 会把旧图 NPC「复活」到新图
      //   （城镇 NPC 坐标恰好在新图出生点几十米内，直接串场显示）。
      const localNpcs = switchingLevel.value
        // ★ 切图过渡期只保留**客户端权威且不该被切图冲掉**的实体：
        //   veh_*（载具，宿主 summon 创建） + mapnpc_*（任务板/委托目标等客户端生成的中立实体）。
        //   ⚠ 之前这里只留 veh_，把 mapnpc_board_*（任务板）一起砍掉 → 召唤出来的任务板
        //   刚 push 出来就被下一拍回推冲掉（实测：金币扣了、板不上场）。
        ? prevEntities.filter(
            (e: any) =>
              typeof e?.id === "string" &&
              //   veh_*（载具）全留；mapnpc_ 只留**本段**的任务板/委托目标
              //   （mapnpc_board_<segKey> / mapnpc_qt_*_<segKey>）——
              //   旧图 NPC 必须丢（否则坐标串场）。
              (e.id.startsWith("veh_") ||
                e.id.startsWith(`mapnpc_board_`) ||
                e.id.startsWith("mapnpc_qt_") ||
                e.id.startsWith("mapnpc_gather_")),
          )
        : prevEntities.filter(
            (e: any) =>
              typeof e?.id === "string" &&
              (
                // ★ 2026-12-10 用户报「看见任务板提示，路上没有任务板」：任务板实体
                //   id=mapnpc_board_* 但 side="spectator"（避免被中立互斗波及）——
                //   原条件 side==="neutral" 把它排除在客户端权威保护集外 → 宿主回推
                //   （宿主没有板）→ 板被冲掉，按钮闪一下就消失。改为**凡 mapnpc_ 前缀
                //   都保护**（不看 side）：neutral NPC / 任务板 / 任务 talk·gather 目标
                //   全部覆盖。
                e.id.startsWith("mapnpc_") ||
                // ★ 2026-12-13 修「收回车库后车还站在场上（收回无效）」：veh_ **移出**
                //   常规拍保护集。原注释的理由（宿主回推没有 veh_ 会冲掉）已不成立——
                //   现在车由**宿主 convoyMock push**（convoy_vehicle_summon 在宿主
                //   handle_action 里建实体）+ 每拍 localEnemiesPayload 上报收编，
                //   宿主表有车、回推带车。而保护集以 prevEntities 为源：收回后宿主删了车，
                //   下一拍 prev 里还有 → 回补；再下一拍 prev 又有 → 自持续回环，
                //   车永远删不掉（实测 dev-host 宿主 entities=0、前端 veh 恒 1）。
                //   切图窗口的回补由上面的 switchingLevel 分支负责（那里保留 veh_）；
                //   常规拍「宿主没有 veh_」= 玩家收回了/打坏了，必须尊重宿主权威。
                // ★ 2026-12-08：开局选为友方的**队友实体** id 是宿主角色 id（npc_1/npc_5…），
                //   不带 mapnpc_ 前缀 → 原保护集把它们当「宿主不管的临时实体」丢掉 →
                //   队友在场上凭空消失（弹幕名册里也没有他们，队友永远不发言）。
                //   队友由宿主权威生成（不是本地注入），但前端必须**保留**它们：
                //   只保护 ally/spectator 阵营，敌对 NPC（enemy）仍归宿主权威管，不进本地保护集。
                (typeof e.id === "string" && e.id.startsWith("npc_") &&
                  ((e as any)?.side === "ally" || (e as any)?.side === "spectator")) ||
                ((e as any)?.trainingDummy === true && e.id.startsWith("mapmob_") && isCurrentMapMob(e.id))
              ),
          );
      for (const e of localEnemies as any[]) {
        if (e.alive === false && !deadLocalEnemyIds.has(e.id)) deadLocalEnemyIds.add(e.id);
      }
      // ★ 切图过渡期：丢弃所有旧图怪（zone_/localmob_），只保留新图的 mapmob_ 怪。
      //   否则从森林/墓地切进 mulberryTown 时，上张图的 zone_ 怪会跟进来追玩家。
      //   ★ fix⑧：mapmob_ 同样只认本图世代（isCurrentMapMob）——合并基准 localEnemies
      //   已按世代过滤，此处再显式断言一次，防止基准被旁路改动后旧图怪混进新图。
      if (switchingLevel.value) {
        // 只允许本图世代 mapmob_（新图刚加载的 Tiled 怪）通过；zone_/localmob_/旧世代一律过滤掉
        const validMapMobs = localEnemies.filter(
          (e: any) => isCurrentMapMob(e.id) && e.alive !== false && !deadLocalEnemyIds.has(e.id),
        );
        if (validMapMobs.length) incoming.entities = [...incoming.entities, ...validMapMobs];
      } else {
        const hostAdopted = localEnemies.some((e: any) => incomingIds.has(e.id));
        if (hostAdopted) {
          // ★ 宿主已接管过本清单 → incoming 的 local 敌怪表就是权威。此时客户端有、
          //   宿主没有只剩两种可能：
          //     a) 宿主还没追上本世代（刚 bumpLocalMobsEpoch 后的 ~1 tick 窗口）→ 回补；
          //     b) 宿主已把它当死怪删掉（entry.ts:1300 当帧删尸，客户端永远看不到
          //        alive=false）→ 必须记入 deadLocalEnemyIds，否则死怪以冻结血量
          //        原地复活（表现：HUD 显示 11 只、场上站着打不死的 2HP 僵尸怪）。
          //   用宿主回推的 localMobsEpoch 区分：追上了 = 权威，没追上 = 回补。
          const hostEpoch = Number((incoming as any).localMobsEpoch || 0);
          const hostCaughtUp = hostEpoch >= localMobsEpoch;
          deadLocalEnemyIds.clear();
          // 回补宿主还没同步的新怪
          const missing = localEnemies.filter(
            (e: any) => !incomingIds.has(e.id) && e.alive !== false && !deadLocalEnemyIds.has(e.id),
          );
          if (!hostCaughtUp) {
            if (missing.length) incoming.entities = [...incoming.entities, ...missing];
          } else {
            for (const e of missing as any[]) deadLocalEnemyIds.add(e.id);
          }
        } else {
          // ★ 切图场景：宿主没回新怪（incoming.enemies.length===0），但 prevEntities
          //   里的客户端权威怪（mapmob_/localmob_/zone_）就是新图刚 push 的怪——
          //   必须回填，否则新图野怪一帧就消失。
          //   旧图怪自动丢弃：switchLevel() 把新怪 push 后旧怪的 id 就不在 prevEntities 里了。
          const keptMapMobs = localEnemies.filter(
            (e: any) => !deadLocalEnemyIds.has(e.id),
          );
          if (keptMapMobs.length) incoming.entities = [...incoming.entities, ...keptMapMobs];
        }
      }
      // ★ 客户端权威中立 NPC（mapnpc_*）— 按 id 去重合并（宿主也可能注入同 id 实体）。
      //   修复「实体无限翻倍」：此前无条件 append，宿主侧 ensureTown 每帧注入的 mapnpc_*
      //   与客户端保留的 mapnpc_* 同 id 叠加 → 900+ tick 后 mapnpc_100 重复 996 次、
      //   总实体数 24000+，渲染直接卡死。
      //   规则：客户端权威（mapnpc_* 与 mapmob_ 训练假人）**覆盖** incoming 的同 id 实体——
      //   事件脚本会改它们的 side/hp（假人开战），mock/宿主侧的副本是旧快照，
      //   以宿主为准会把脚本改的状态每 tick 回滚（实测：side=enemy 1s 内被打回 neutral）。
      /* ★ 2026-12-29 修「召唤不出来」死循环（重大）：这里原来扫的是 **incoming**——
       *   凡 npc_ 前缀 ally/spectator 一律从 incoming 剔除、再从上一帧账本（localNpcs）
       *   回补。但账本源 prevEntities = 上一帧**合并后**的 entities：
       *   新召唤的队友**首次出现**就被剔除 → 账本里永远没有它 → 回补永远空 →
       *   **永远显示不出来**（实测：召唤回执成功、实体 50ms~3s 六个采样点从未出现）。
       *   开局选为友方的队友同理（第一帧就被这条规则杀掉）。
       *   修法：**只剔「账本里已有的 id」**（防叠加的目的只是别让客户端份与宿主份重复）；
       *   账本里没有的 = 首次出现 → **保留 incoming**（宿主新建的权威实体直接上屏，
       *   下一帧自然进 prevEntities 账本，之后按防叠加逻辑工作）。
       *   mapnpc_* 与训练假人的「客户端覆盖」语义不变（它们本来就靠账本回补脚本状态）。 */
      const incomingClientIds = new Set(
        localNpcs
          .filter((e: any) => {
            if (typeof e?.id !== "string") return false;
            if (e.id.startsWith("mapnpc_")) return true;
            if (e.id.startsWith("mapmob_") && (e as any).trainingDummy === true) return true;
            return e.id.startsWith("npc_") &&
              ((e as any)?.side === "ally" || (e as any)?.side === "spectator");
          })
          .map((e: any) => e.id),
      );
      // ★ veh_ 保护集只回补「宿主 incoming 里没有的车」（宿主权威优先，防双车）；
      //   宿主已有同 id → 丢弃客户端那份（车由宿主 summon 创建，客户端那份是旧快照）。
      const hostVehIds = new Set(
        (incoming.entities || []).filter((e: any) => typeof e?.id === "string" && e.id.startsWith("veh_")).map((e: any) => e.id),
      );
      const keptNpcs = localNpcs.filter(
        (e: any) => e.alive !== false && !(typeof e?.id === "string" && e.id.startsWith("veh_") && hostVehIds.has(e.id)),
      );
      if (keptNpcs.length) {
        //  ★ fix（练习假人打不动 / 不掉血）：**hp 与 alive 必须以宿主为准**。
        //   伤害是在宿主侧 entry.ts 的 damage() 里结算的（前端不做本地伤害），
        //   假人又是「客户端权威实体」（本地Npcs 分支）→ 无脑覆盖会把宿主的
        //   hp 改回客户端旧值（满血）→ 玩家打了半天看不到掉血，表现为「站桩没效果」。
        //   但 side / dummyMode 要保留客户端的 —— 那是事件脚本 setField 改的
        //   （站桩/实战模式），以宿主为准会被每 tick 打回 neutral。
        //   规则：**hp/alive 跟宿主（伤害结算方），side/dummyMode 跟客户端（脚本改的）**。
        //   ⚠️ 必须在剔除 incoming 同 id 实体**之前**取宿主那份快照（下面要按 id 找）。
        const hostDummyStates = new Map<string, any>();
        // ★ 2026-12-08：宿主侧队友快照（npc_ ally/spectator）——队友 hp（敌人 AI 打队友）
        //   与 x/y（跟随玩家的移动）都在宿主结算，回补时必须以宿主为准（同假人口径）。
        const hostAllyStates = new Map<string, any>();
        // ★ 2026-12-11 面板召唤/入侵种敌对怪（mapnpc_* 且 side=enemy）的宿主副本快照。
        //   规则见 vue/src/convoy/hostMerge.ts（单一实现，可单测）。
        const hostMobStates = collectHostMobSnapshots(incoming.entities);
        for (const h of incoming.entities) {
          if (typeof h?.id !== "string") continue;
          if ((h as any).trainingDummy === true) {
            hostDummyStates.set(h.id, h);
            continue;
          }
          if (h.id.startsWith("npc_") && ((h as any)?.side === "ally" || (h as any)?.side === "spectator")) {
            hostAllyStates.set(h.id, h);
          }
        }
        // 覆盖：先剔除 incoming 的同 id 客户端实体，再回补客户端权威版
        if (incomingClientIds.size) {
          incoming.entities = incoming.entities.filter(
            (e: any) => !(typeof e?.id === "string" && incomingClientIds.has(e.id)),
          );
        }
        const keptMerged = keptNpcs.map((e: any) => {
          // ★ 2026-12-08 队友回补口径：hp/alive（伤害结算）与 x/y/facing（跟随移动）都在
          //   宿主侧 step()/damage() 里算——全跟宿主，客户端快照只兜「宿主还没生成它」的空窗。
          if (typeof e?.id === "string" && e.id.startsWith("npc_")) {
            const hostA = hostAllyStates.get(e.id);
            if (!hostA) return e;
            // ★ 2026-12-29 修「选用新形象后场上队友不换」（用户实测）：customSprite
            //   的更新发生在**宿主侧**（sys_sprite_bind → applySpriteBindToEntities），
            //   回补时必须一并带回——上一版只回填 hp/x/y 等，customSprite 一直用
            //   客户端旧快照 → 选用新形象后场上队友永远显示旧形象。
            //   宿主份没有 customSprite（恢复默认/解绑，宿主已 delete）→ 置 undefined
            //   同步清掉客户端残留（恢复默认才真正生效）。
            //   exSprite：宿主生成普通队友不带 → 宿主有值才覆盖（不洗 npc_ex 兜底）。
            return {
              ...e,
              hp: hostA.hp, maxHp: hostA.maxHp, alive: hostA.alive, deathMs: hostA.deathMs,
              x: hostA.x, y: hostA.y, facing: hostA.facing,
              customSprite: (hostA as any).customSprite,
              ...((hostA as any).exSprite ? { exSprite: (hostA as any).exSprite } : {}),
            };
          }
          // ★ 2026-12-11 面板召唤的敌对怪（mapnpc_pfresh_*）：宿主收编后由宿主 AI 驱动，
          //   坐标/朝向/血量/存活必须跟宿主。此前它落到下面的 `return e`，屏幕上永远是
          //   召唤落点的前端快照——宿主那份在走、在打人，画面上这只站着不动。
          //   原地写回同一个对象：客户端权威实体账本登记的就是这个对象。
          // ★ 2026-12-11 修「没有红色感叹号」：客户端权威的敌对怪（mapnpc_* 前缀）
          //   走「客户端覆盖」分支 —— 宿主那份被剔除、补回客户端旧快照。
          //   坐标/血量/存活早已跟宿主，但 **aiState 漏了** → 头顶红色感叹号
          //   （唯一判据 aiState==="chase"，headStatus.ts）永远不出现。
          //   规则见 vue/src/convoy/hostMerge.ts。
          if (isHostDrivenClientMob(e?.id, (e as any)?.side)) {
            return applyHostMobState(e, hostMobStates.get(e.id));
          }
          if ((e as any).trainingDummy !== true) return e;
          const hostSame = hostDummyStates.get(String(e.id));
          if (!hostSame) return e;
          //   ★ fix（模拟实战假人不追人）：**duel 假人的位置必须以宿主为准**。
          //   宿主 enemy AI（entry.ts step()）在 chase 态每 tick moveTowards 移动
          //   宿主侧的假人副本——但上面这条合并只回填 hp/alive，x/y 仍用客户端
          //   旧快照 → 宿主明明在追，前端每 tick 把它钉回原地（实测：duel 假人
          //   会攻击玩家却坐标 500ms 采样 100+ 帧纹丝不动）。
          //   规则补充：**站桩/中立 → 位置跟客户端（假人不该动）；
          //   duel 开打（side=enemy）→ x/y/facing 跟宿主（AI 在驱动它）**。
          const hostDrives = e.side === "enemy" && (e as any).dummyMode === "duel";
          // ★ fix（2026-10-29 下午误加又撤回）：**所有假人的 hp 一律以宿主为准**。
          //   假人的 hp 是**宿主权威**字段 —— 伤害在 entry.ts damage() 里结算，
          //   站桩回血也在宿主做（entry.ts standDummyRegen，1 秒回 5%）。
          //   ★ 曾经的错法：「stand 假人 hp 以客户端为准」+ 前端 E70 脚本回血 →
          //     宿主 damage() 打到 113 → 前端合并用自己的 185 覆盖 → 上报又把 185
          //     写回宿主 → **伤害被完全抹掉**（实测连打 3 刀血量恒 185 不动）。
          //   ★ 曾经的另一个错法：「epoch 相同时把前端 hp 同步进宿主」→ 同样抹掉伤害。
          //   ★ 教训：**伤害与回血必须同源**，否则两边各记一份账永远对不上。
          return {
            ...e,
            hp: hostSame.hp,
            maxHp: hostSame.maxHp,
            alive: hostSame.alive,
            deathMs: hostSame.deathMs,
            ...(hostDrives
              ? { x: hostSame.x, y: hostSame.y, facing: hostSame.facing }
              : {}),
          };
        });
        incoming.entities = [...incoming.entities, ...keptMerged];
      }
    }
  // ★ 敌人碰撞收口（在 state.value 赋值之前就地改写 incoming 的敌怪坐标）
  if (incoming && Array.isArray(incoming.entities)) applyEnemyCollision(incoming.entities as Entity[]);
  // ★  vfx/floaters 衰减由 dev-host tick 负责（vite.config.ts 每 tick life--）。
  //    客户端不要保留 prevEntities 的 vfx，否则 prevEntities 里的 vfx 不衰减、永远显示。
  // ★ 把宿主/entry 注入的世界身份同步给 storyMap 缓存（与 roles 同源，最稳）。
  //   state.worldName/worldId 在 init 时由 entry.ts 写入顶层（见 emptyState）。
  if (incoming && typeof incoming === "object") {
    const wn = (incoming as any).worldName;
    const wid = (incoming as any).worldId;
    if (wn || wid != null) setStoryContext(String(wn || ""), wid);
    // ★ 故事名就绪即拉地图集（2026-11-06）：此前只有 onMounted 后台那一次加载，
    //   竞态下故事名还没就绪 → 拿空 dataKey 查询 → miss 被缓存 → 点开始游戏后
    //   仍命中旧 miss 缓存直接兜底默认图。现在 init 一到（worldName 权威来源）
    //   就补一次加载；storyMap 内部对「故事名变化」会自动作废旧 miss 缓存。
    //   选人阶段预取完成后，点开始游戏的"加载中"基本瞬时（包已在手）。
    //   ★ --conn 下桩推送的 select state 可能不带 worldName（entry 未接管的老桩路径），
    //     但 URL ?story= 恒有值 → 用 envInfo().storyName 兜底判定。
    const effStory = String(wn || envInfo().storyName || "").trim();
    if (effStory) {
      void (async () => {
        try {
          const st = mapPackState();
          // ★ force 拉取（2026-11-06 二修）：挂载瞬间的首查在 dev-host 播种完成前跑，
          //   miss 结论已被缓存；这里非 force 调用会被缓存短路、永远拿不到包。
          //   ready 不重复拉（17MB 包很贵），fail/miss/idle 都 force 再试一次。
          if (st.phase !== "ready") {
            const b = await loadStoryMapBundle(true);
            if (b) console.info(`[field-survival] init 预取地图集完成：${Object.keys(b.mapFiles || {}).length} 关卡`);
          }
        } catch (e) {
          console.warn("[field-survival] init 预取地图集失败（进 playing 会再试）:", e);
        }
      })();
    }
  }
  // ★ 乐观释放交接：服务端同 kind+entityId 条目到达 → 移除本地旁路条目（服务端接管，防双份特效）
  reconcileLocalPrediction(incoming);
  state.value = incoming;
    ready.value = true;

    // ★ 通信(短信)：worldName 就绪后加载短信数据（按故事隔离的 dataKey）
    if (!smsReady.value) {
      void onSmsInit();
    }
    // ★ 2026-11-22 兜底：老桩续局刷新时 init 只来一次且可能不带 worldName——
    //   上面的 onSmsInit return 后再也没有触发点，smsReady 永远 false（数据读写全瘫）。
    //   这里起一个短重试（storyName 兜底后几乎必成功），就绪即停。
    if (!smsRetryTimer.value) {
      smsRetryTimer.value = window.setInterval(() => {
        if (smsReady.value) {
          window.clearInterval(smsRetryTimer.value!);
          smsRetryTimer.value = null;
          return;
        }
        void onSmsInit();
      }, 2000);
    }

    // ★ 收到 init/init_start 时，强制重置所有选择状态
    // 这样第二次进入游戏时能正确显示选人面板
    // ★ 关键修复：仅在"阶段真正切换到 select"时重置（prevPhase !== "select"）。
    //   此前每次收到 select 状态都重置，宿主/mock 的任意一次重推（如 loaded、全屏信令、
    //   兜底定时 push）都会把用户刚点选的角色清空，导致"点角色卡片没反应、选不中人"。
    if (newPhase === "select" && prevPhase !== "select") {
      // ★ 选人数据回填 + 开局态复位：收敛到 enterSelectPhase（与本地退出路径共用，
      //   防重入由 selectPhaseHandled 保证——本轮已处理过就直接返回）。
      enterSelectPhase();
      // ★ 2027-01-02：宿主回推 select 时同样复位上一局的车队路段恢复上下文。
      //   上一局结束/退出后残留的 convoyRestoreDone/promise 会在下一次进 playing 时
      //   把画面拉回旧路段；选阶段是新局起点，必须一并清掉。
      convoyRestoreDone = false;
      if (convoyRestorePromise) { convoyRestorePromise = null; }
    }
    if (newPhase === "playing" && prevPhase !== "playing") {
      // 进入战斗：自动切全屏（runtime 时机）
      toonflowJsApi.minigame.setFullscreen(true);
      // 确保地图装饰物已初始化
      if (mapDecorations.value.length === 0) initDecorations();
      // 重置区域追踪（开局立即可刷新）
      currentZoneName = null;
      zoneLeftTick = 0;
      zoneRespawnReady = true;
      // ★ v3 兜底：如果外部 mockHost 没启动（被 Toonflow wrapper 包了 iframe），
      //   state.entities 里只有玩家/盟友，没有 enemy。在玩家 (0,0) 周围 30-100 米
      //   环形补 spawn 4-6 只野兽，保证开局立刻能看到怪物。
      setTimeout(() => spawnLocalMobsIfNeeded(), 300);
      // ★ 竞态兜底：--conn 模式下 onMounted 注入时宿主 state 可能尚未推送（state.value=null
      //   → injectMapNpcsToState early-return），表现为"开局后地图 NPC 全部缺失"。
      //   这里在真正进入 playing 时再补一次注入（函数内部按 id 去重 + 50m 距离闸，幂等安全）。
      setTimeout(() => injectMapNpcsToState(state.value, mapCfg.value), 320);
      // ★ 同理补注入地图怪物 / 练习假人（mapmob_*）——
      //   onMounted 注入时 state.value 可能还是 null（宿主还没推 playing），
      //   导致练习假人等「本地权威实体」开局时不存在 → 走近没按钮、也打不了。
      setTimeout(() => {
        currentMapMobTs = String(Date.now());
        injectMapMobsToState(state.value, mapCfg.value);
      }, 320);
      // 成功进入战斗，清除 loading（★ fix③：同时清掉超时计时与提示）
      starting.value = false;
      clearStartTimers();
      startHint.value = "";
      // ★ v6 故事绑定：后端 init/start 已把「当前故事」的视觉地图模板注入会话 map_visual，
      //   但 onMounted 的 loadStoryMapBundle 跑在选人阶段（那时模板还没注入，缓存为 null），
      //   开局地图用的是回退 ui/maps（全故事共用）。这里进入 playing 时强制重读包：
      //   有包 → 按包的 first.map.json 定起始图（不同则 switchLevel 全量切图；
      //         相同则重载 mapCfg + 碰撞网格，让地图内容来自该故事而非共用回退图）。
      void (async () => {
        // 接管重载期间显示「地图加载中」遮罩（含 17MB 视觉包 force 重读的等待）
        mapReloading.value = true;
        try {
          const b = await loadStoryMapBundle(true);
          // ★ 实体档案来自包内 entity_types.json → 重读包后必须重载注册表
          loadEntityRegistry(true);
          pollMapPack();
          const hasStoryPack = !!(b && Object.keys(b.files).length > 0);
          if (!hasStoryPack) {
            // ★ 确诊未装 / 读取失败：不静默兜底，明确告知（状态条与遮罩已显示原因）。
            //   miss → 用默认地图（本来就没装，无从选择）；fail → 下次切图会自动重试。
            console.info(
              `[field-survival] 进入 playing 仍未拿到故事视觉包（${mapPackState().phase}）：${mapPackState().reason} → 沿用默认地图`,
            );
            // ★ 2026-12-21：不能在这里 return —— 车队路段（convoy-doomsday）不依赖故事视觉包：
            //   路段地图是运行时拼装注册的（prepareConvoySegment → registerStoryMapFile）。
            //   无视觉包的故事（如「赦夜人冥夜走廊-第二季」）从这里提前返回，
            //   恢复段/起始占位段的补拼装整段被跳过 → currentLevelName 停在占位关 convoySeg1、
            //   built 为空 → 路段页显示「路段1 · 背景图未生成」，点「🗺 重新生成路段地图」
            //   被守卫拒绝「路段尚未拼装，无法重新生成」。往下继续走恢复/占位补拼装分支。
          }
          let lv = currentLevelName.value;
          // ★ 刷新恢复（2026-12-10 修「刷新后回到城镇而不是上次的路段」）：
          //   宿主 state.convoy.current 记着上次所在段号——只要车队已经上路
          //   （current>0 或 visited 有痕迹），刷新重开后直接回该段，
          //   不再落故事首图（大罗宗外门）让玩家重新走传送门。
          //   ⚠ --conn 下 state.convoy 由宿主异步恢复，此处可能还没就绪——
          //   就绪时走立即恢复并标记；没就绪则由 convoyRestoreWatch 兜底。
          const sNow: any = state.value;
          const curSegNo = Number(sNow?.convoy?.current);
          const visitedN = Object.keys(sNow?.convoy?.visited || {}).length;
          const onRoad = sNow?.convoy && Number.isFinite(curSegNo) && (curSegNo > 0 || visitedN > 0);
          const restored = onRoad && curSegNo >= 0 ? segmentLevelName(curSegNo) : "";
          if (restored) {
            lv = restored;
          } else {
            const fm = getStoryFirstMap();
            if (fm) {
              const sm = String((fm as any)?.start_map?.value ?? (fm as any)?.start_map ?? "").trim();
              if (sm) lv = sm;
            }
          }
          // ★ 2026-12-12 起始关占位守卫：DEFAULT_START_LEVEL = "convoySeg1"（无地图集时
          //   first.map.json 缺失 → 回退它），currentLevelName 在 onMounted 就指向路段名，
          //   但 prepareConvoySegment 可能从未跑过（built 空、宿主未拼装）。名字指向路段
          //   不等于「已在路段」——必须 built 里真有这张图才允许跳过切换。
          const segNowLv = String(currentLevelName.value);
          const segReadyNow = isSegmentLevel(segNowLv) && !!getBuiltSegment(segNowLv);
          probeLog(`开局链: restored=${restored || "∅"} lv=${lv} current=${segNowLv} segReadyNow=${segReadyNow} convoyRestoreDone=${convoyRestoreDone}`);
          if (restored) {
            // ★ 2026-12-21 修「路段尚未拼装，无法重新生成」：本链自己做恢复时必须真正切到恢复段。
            //   此前这里先 prepare 并置 convoyRestoreDone=true，随后 `if (convoyRestoreDone || segReadyNow)`
            //   把本链自己的恢复当成「watch 已接管」跳过 switchLevel → currentLevelName 停在占位关
            //   convoySeg1，built 里却只有 convoySeg0/-1 → 路段页显示「路段1」，点「重新生成路段地图」
            //   被守卫拒绝：「路段尚未拼装，无法重新生成」。
            //   与恢复 watch 共用 restoreConvoySegment（并发去重 + prepare 后必须真正切段）。
            const okR = await restoreConvoySegment(restored);
            probeLog(`开局链: restoreConvoySegment(${restored}) → ${okR} current=${currentLevelName.value} built=${!!getBuiltSegment(currentLevelName.value)}`);
          } else if (convoyRestoreDone || segReadyNow) {
            // ★ 恢复竞态防护（2026-12-10）：恢复 watch 已接管（本链开始时 convoy 未就绪
            //   走了首图决策，之后 watch 命中存档零等待切段完成）——此刻再按旧 lv（城镇）
            //   switchLevel 会把刚恢复的段图切回城镇（实测 mapCfg 被盖回幸存者营地），
            //   整段跳过，图交由恢复链负责。
            probeLog(`开局链: 走「跳过首图切换」分支 → current=${currentLevelName.value} currentBuilt=${!!getBuiltSegment(currentLevelName.value)} lv=${lv}`);
            console.info("[convoy] 跳过首图切换（恢复已接管/路段已拼装：", currentLevelName.value, "）");
          } else if (lv && !sameLevel(lv, currentLevelName.value)) {
            // ★ 恢复段放宽背景图闸门（存档图可直接玩，程序化天空兜底；见 switchLevel 注释）
            const okLv = await switchLevel(levelKeyOf(lv) || lv);
            probeLog(`开局链: switchLevel(lv=${lv}) → ${okLv} current=${currentLevelName.value}`);
          } else if (isSegmentLevel(segNowLv)) {
            // ★ 2026-12-12 修「路段尚未拼装」：名字已指向路段但图从未拼装（起始关占位，
            //   恢复 watch 同名提前 return 的残留态 / 新会话无 convoy 状态）→ 全量切段：
            //   switchLevel 的闸门在未就绪时只会**后台**起 prepare 并返回 false（不会自己回来切），
            //   所以这里走 restoreConvoySegment：prepare 完成后真正 switchLevel 落地。
            probeLog(`开局链: 起始关占位未拼装 → 切段补拼装 ${segNowLv}`);
            console.info("[convoy] 起始关占位未拼装 → 切段补拼装", segNowLv);
            const okSeg = await restoreConvoySegment(segNowLv);
            probeLog(`开局链: restoreConvoySegment(seg=${segNowLv}) → ${okSeg} current=${currentLevelName.value} loaded=${loadedLevelName}`);
          } else if (!hasStoryPack) {
            // 无视觉包 + 非路段起始关：沿用 onMounted 的默认地图，不做同名替换
          } else {
            // ★ 同名关卡"内容替换"（默认 ui/maps → 故事视觉包）：不能只换 mapCfg——
            //   渲染层有三处按关卡名/旧数据缓存的脏状态，不清掉屏幕永远显示旧图：
            //     ① mapBake.bakedCache：以关卡名为键（mapBake.ts），同名必命中旧烘焙图；
            //     ② chunkSystem：按旧图尺寸/缩放生成，尺寸变了会错位；
            //     ③ groundTileCache：旧图的地表瓦片 id 缓存。
            //   2026-10-26 实测：开局首帧用默认图完成烘焙 → 故事包到达后仅重载 mapCfg，
            //   画面停在默认图，直到手动传送（switchLevel 全量重建）才恢复——根因即 ①。
            const cfg = await loadMapConfig(currentLevelName.value);
            // ★ await 期间恢复 watch 可能已完成切段（实测此竞态把段图盖回城镇）——
            //   写 cfg 前复查，恢复接管即中止本链
            if (isSegmentLevel(String(currentLevelName.value)) || levelSwitching.value) {
              console.info("[convoy] 同名替换中止：恢复切段已接管");
              return;
            }
            mapCfg.value = cfg;
            loadedLevelName = currentLevelName.value;
            await rebuildWalkGrid(currentLevelName.value);
            invalidateBake();
            groundTileCache.clear();
            // 装饰 chunk 索引按新 cfg 重建（与 switchLevel 同一套逻辑；
            // 不走 initDecorations()——它对空 decorations 会退化成随机散树）
            decorationsByChunk.clear();
            for (const d of cfg.decorations as Decoration[]) {
              const cx = Math.floor(d.x / 16);
              const cz = Math.floor(d.y / 16);
              const key = `${cx},${cz}`;
              if (!decorationsByChunk.has(key)) decorationsByChunk.set(key, []);
              decorationsByChunk.get(key)!.push(d);
            }
            mapDecorations.value = [];
            const meNow = (state.value?.entities ?? []).find((e) => e.side === "player");
            chunkSystem = new ChunkTerrainSystem(makeScaleFromMap(cfg));
            chunkSystem.init();
            chunkSystem.updateAroundPlayer(meNow?.x ?? 0, meNow?.y ?? 0, performance.now());
            for (let i = 0; i < 30; i++) chunkSystem.tick();
            // ★ 2026-11-09 修复「安装态地图集事件/任务板不生效」：
            //   开局 playing 时 +320ms 的那次 injectMapNpcsToState/Mobs 用的是**回退 ui/maps
            //   的旧 cfg**（原版浆果镇：没有任务板、没有故事 NPC/假人）——随后故事视觉包到达，
            //   本「同名关卡内容替换」分支只重建了渲染（mapCfg/烘焙/装饰/碰撞），**实体集没有
            //   按新 cfg 重建**。后果：
            //     ① 任务板只剩装饰层的宝箱贴图（gid=58 → tile 57 恰是宝箱图块），
            //        实体 mapnpc_<id> 不存在 → 靠近不出「📜 任务」按钮、也不画公告板样式；
            //     ② 事件系统 interact/proximity 的目标 NPC（苏晓 uid=165 等）不在场上
            //        → 触发类事件全部静默失效（enter_map/area_enter 不受影响，更具迷惑性）。
            //   修法：与 switchLevel 同口径——清掉旧 mapnpc_* 与本地怪，按新 cfg 重注。
            {
              const sRe = state.value;
              if (sRe) {
                const beforeN = sRe.entities.length;
                sRe.entities = sRe.entities.filter(
                  (e) => e.side !== "enemy" && !String(e.id).startsWith("mapnpc_"),
                );
                currentMapMobTs = String(Date.now());
                injectMapMobsToState(sRe, cfg);
                injectMapNpcsToState(sRe, cfg);
                console.info(
                  "[field-survival] 同名关卡内容替换：实体集已按故事包重建（清理",
                  beforeN - sRe.entities.length,
                  "个回退实体；npc=",
                  cfg.npcs?.length ?? 0,
                  "mobs=",
                  cfg.mobs?.length ?? 0,
                  "）",
                );
              }
            }
          }
          console.info(
            "[field-survival] playing：已按会话视觉地图包渲染（",
            Object.keys(b.files).length,
            "张，关卡=",
            currentLevelName.value,
            "）",
          );
          // ★ 故事视觉包刚加载完，关卡列表从 0→23。强制重置"已上报"键 + 重新上报，
          //   让 entry.ts 的 s.mapNodes 用上 23 关（之前报告时 bundle 还没就绪只报 1 关）。
          sysLevelsReported = "";
          reportLevels();
        } catch (e) {
          console.warn("[field-survival] playing 视觉包刷新失败（继续用回退地图）：", e);
        } finally {
          mapReloading.value = false;
        }
      })();
    }
    // ★ 开局后：优先 state.map；缺失时用 toonflowJsApi 从插件数据表拉 map_data 兜底
    const m = (state.value as any)?.map as MapData | null | undefined;
    // ★ 回归修复：删除"宿主 theme → 关卡名"的自动切图整段逻辑（原 themeToLevel 映射 + switchLevel）。
    //   宿主每约 100 ms 推送一次 state，map.theme 只是"氛围展示"字段（如"野外·清晨"）；
    //   此前被硬编码 themeToLevel 映射成关卡名并强制 switchLevel，造成三类回归：
    //     ① 开局被切到 Mulberry Forest（起始地图 "Mulberry Town" 丢失）；
    //     ② 走回 Mulberry Town 又被反复切回森林（卡在森林、回不了城镇）；
    //     ③ 城镇被套用森林的野怪数据 → "所有地图都有野怪"。
    //   现在 theme 仅写入 mapTheme 供 HUD 氛围显示，绝不触发 switchLevel；
    //   关卡切换的唯一入口是场景内 portal（LEVEL_TRANSITION，见 tick 内 portal 判定）。
    if (m?.theme) {
      mapTheme.value = m.theme;
    } else if (state.value?.phase === "playing") {
      void toonflowJsApi.pluginData.get("map_data")
        .then((v) => {
          const md = v as MapData | null;
          if (md?.theme && !mapTheme.value) {
            mapTheme.value = md.theme;
            if (!state.value?.map && md) state.value = { ...state.value!, map: md, mapSource: "stored" } as GameState;
          }
        })
        .catch(() => { /* 宿主未接入 /plugin/data 时静默 */ });
    }
  };
  // ★ 初始化到此已就绪 → 放行启动期缓存的宿主状态（与原「此处开始消费」等价）
  flushPendingHostState();
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  // ★ 通信(短信)：页面隐藏时强制落库
  window.addEventListener("pagehide", onSmsPageHide);
  // ★ P3 事件推送（网络通信机制 v2 §4）：短信事件轮询器（30s 低频拉取，
  //   AI 主动消息不再依赖 tick 心跳；页面隐藏自动降到 5 分钟）
  startProactivePoller(() => state.value);
  // ★ fix④：按持久化的像素风开关初始化画布采样方式
  applyCanvasSmoothing();
  raf = requestAnimationFrame(loop);
  // ★ 新鲜实体形象回包消费（onHostState 注册一次）
  watchFreshSprite(() => state.value);
  // ★ NPC 面板（2026-12-12）：形象回包消费 + 库读档（普通/扩充会话维度、入侵种按路段）
  watchNpcSprite();
  void ensureNpcStore();
  // 兜底：宿主未推送状态时也要显示，避免白屏
  setTimeout(() => { if (!state.value) ready.value = true; }, 1200);
  // 注：notifyLoaded() 已上移到 onMounted 薄壳的 finally —— 初始化失败也必须握手，
  //     否则宿主不会推状态，插件就永久失聪。
}

onBeforeUnmount(() => {
  stopHost?.();
  stopNetLatency?.();
  stopRtMetrics?.();
  if (netPingTimer != null) { window.clearInterval(netPingTimer); netPingTimer = null; }
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("keyup", onKeyUp);
  window.removeEventListener("resize", onViewportResize);
  window.removeEventListener("orientationchange", onOrientationChange);
  window.visualViewport?.removeEventListener("resize", onViewportResize);
  stageResizeObserver?.disconnect();
  stageResizeObserver = null;
  if (fitCanvasRaf) { cancelAnimationFrame(fitCanvasRaf); fitCanvasRaf = 0; }
  if (orientationFitTimer) { window.clearTimeout(orientationFitTimer); orientationFitTimer = 0; }
  window.removeEventListener("pagehide", onSmsPageHide);
  // ★ 通信(短信)：卸载前强制落库（防抖窗口内的消息别丢）
  void flushSmsSave();
  // ★ P3：停掉短信事件轮询器
  stopProactivePoller();
  // ★ 音效：摘掉手势解锁监听 + 重置差分/脚步状态
  unlockGestureCleanup?.();
  unlockGestureCleanup = null;
  resetFootstep();
  resetDamageDetect();
  cancelAnimationFrame(raf);
});

/**
 * ★ 通信(短信)：页面隐藏 / 关闭前强制落库
 *   beforeunload 里发异步请求不可靠（浏览器会直接杀掉），
 *   所以用 pagehide + keepalive 语义更稳，这里至少保证请求发出去了。
 */
function onSmsPageHide(): void {
  void flushSmsSave();
}

watch(() => state.value?.phase, (p) => {
  // ★ 选人数据回填（本地路径）：游戏内「退出」exitOver 本地把 phase 改成 select，
  //   不经过 onHostState。这里补上触发，退出回选人页也能回填上次选择。
  //   防重入由 enterSelectPhase 内部的 selectPhaseHandled 保证。
  if (p === "select") {
    enterSelectPhase();
    if (segLoading.value) segLoading.value = false;   // 退出回选人：闸门残留遮罩一并清掉
  } else selectPhaseHandled = false;
  if (p === "playing") {
    requestAnimationFrame(() => { fitCanvas(); applyCanvasSmoothing(); render(); drawMinimap(); });
    // ★ 副本储存位启动自愈（M0，2026-12-14）：读索引 → 执行两级上限淘汰 → 清残留档。
    //   只跑一次（每次进 playing 都会触发这个 watch）。
    if (!dungeonInitDone) {
      dungeonInitDone = true;
      void dungeonStore.init().then((st) => {
        console.info(
          `[convoy] 副本储存位：生成型 ${st.slots}/${st.slotMax}，空间副本 ${st.spaces}，合计 ${st.total}/${st.archiveMax}` +
          (st.evicted.length ? `（清理残留 ${st.evicted.length} 份）` : ""),
        );
      }).catch(() => { /* 副本数据层失败不影响主流程 */ });
    }
    // ★ 车队模式：开局首图仍是 fs 默认图（onMounted 先于 start 加载）→ 进入 playing 时
    //   先弹"正在生成路段"遮罩，等路段 #1 meta+图就绪（最长 45s，图失败降级程序化天空）
    //   再切到路段 #1；随后后台预生成下一段（分叉段生成多个变体）
    if (!isSegmentLevel(currentLevelName.value)) {
      void (async () => {
        segLoading.value = true;
        // ★ 2026-12-10 修「遮罩久 / 玩家死了遮罩还在」：
        //   waitSegmentReady 内部 ensureSegmentMeta / pluginData 读图都是无超时 await，
        //   任一挂住就让外层 45s 上限形同虚设 → 用 race 做硬超时兜底；
        //   phase 变 over（死亡/退出）时由下面的 watch 立即关遮罩，不等闸门。
        const lv1 = segmentLevelName(1);
        let ok = false;
        try {
          ok = await Promise.race([
            waitSegmentReady(lv1, () => state.value, 45000),
            new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 46000)),
          ]);
        } catch { ok = false; }
        segLoading.value = false;
        // ★ 玩家已在等待期间倒下/退出 → 不要再把画面切进路段（会盖住死亡面板）
        if (state.value?.phase !== "playing") return;
        void switchLevel(lv1);
        if (!ok) showToast("路段生成较慢，已先用兜底画面进入");
      })();
    }
    // ★ 玩家出生点安全化（首次进入 playing）：宿主（entry.start）按 Tiled SPAWN_POINT/PLAYER
    //   摆好玩家后，这里按本图碰撞网格把落点吸附到格中心/主连通域（与 onMounted 初始
    //   settleSpawn 同一套规则）。之所以要补这一次：onMounted 的初始 settleSpawn 跑在
    //   宿主 start 回包之前，那时玩家可能还是 (0,0) 兜底位，吸附结果会被宿主回包覆盖。
    if (!spawnSafetyDone && walkGrid && walkIndex) {
      spawnSafetyDone = true;
      const me0 = (state.value?.entities ?? []).find((e) => e.side === "player");
      if (me0) {
        const sp = settleSpawn(me0.x, me0.y);
        if (sp.x !== me0.x || sp.z !== me0.y) {
          console.info(`[field-survival] playing 落点安全化 (${me0.x.toFixed(1)}, ${me0.y.toFixed(1)}) → (${sp.x.toFixed(1)}, ${sp.z.toFixed(1)})`);
          me0.x = sp.x;
          me0.y = sp.z;
          lastLocalPose = { x: me0.x, y: me0.y, facing: me0.facing };
        }
      }
    }
  }
  // ★ 进入 over 立刻同步一次（玩家最终态要落库）
  if (p === "over") {
    savePlayerCardNow();
    // ★ 2026-12-10：玩家在开局闸门等待期间倒下 → 立刻关掉「正在生成路段」遮罩，
    //   否则死亡面板与遮罩同框，还要等满 45s 才消失。
    if (segLoading.value) segLoading.value = false;
  }
});

/* ★ ★ 玩家实体/物品/技能变化 → 防抖写 pluginData.player_card（关掉小游戏后 AI 聊天能看到）。
 *   watch 不能一次写多个值且会跑多次（每帧 hp 都变），统一用 me 计算属性触发一次。 */
const playerSnapshot = computed(() => {
  const s = state.value;
  if (!s) return "";
  const me = s.entities.find((e) => e.side === "player");
  if (!me) return "";
  return [
    me.name, me.level, me.exp, me.hp, me.maxHp, me.mp, me.maxMp,
    me.atk, me.def,
    s.money, s.kills,
    s.items?.length ?? 0,
    s.items?.reduce((a, it) => a + (it.count || 0), 0) ?? 0,
    s.skills?.map((sk) => sk.cdLeft).join(","),
  ].join("|");
});
watch(playerSnapshot, () => {
  if (state.value?.phase === "playing") schedulePlayerCardSave();
});

/** saveAllyPositionsNextTick 触发：下次 onHostState 收到 playing 状态时保存 ally 位置 */
watch(() => state.value?.phase, (p) => {
  if (saveAllyPositionsNextTick && p === "playing") {
    saveAllyPositionsNextTick = false;
    saveAllyPositionsToSession();
  }
});
</script>

<template>
  <div class="fs">
    <!-- ★ 车队路段：开局生成遮罩 -->
    <div v-if="segLoading" class="seg-loading">
      <div class="seg-loading__box">
        <div class="seg-loading__spin"></div>
        <div class="seg-loading__txt">正在生成路段…</div>
        <div class="seg-loading__sub">正在拼装地形与绘制路段背景</div>
      </div>
    </div>
    <!-- ★ 车队路段：岔路选择 -->
    <div v-if="forkPick" class="fork-pick">
      <div class="fork-pick__box">
        <div class="fork-pick__title">前方岔路，走哪条？</div>
        <button
          v-for="(lv, i) in forkPick.options"
          :key="lv"
          class="fork-pick__opt"
          @click="switchLevel(lv)"
        >
          {{ sysForkOptions[i]?.name || sysForkOptions[i]?.label || `岔路 ${i + 1}` }}
        </button>
        <button class="fork-pick__cancel" @click="forkPick = null">先不走</button>
      </div>
    </div>
    <!-- ===== 选人阶段 ===== -->
    <section v-if="!state || state.phase === 'select'" class="select">
      <header class="select__head">
        <h2>🌲 末日车队</h2>
        <p>选择友方 / 观战 / 敌对角色，然后点击开始游戏</p>
        <!-- ★ 选人数据回填提示（t_plugin_session_data.role_selection 命中时亮） -->
        <p v-if="roleSelRestored" class="select__restored">
          ↩ 已回填上次选择（可直接开始，或继续调整）
        </p>
        <!-- ★ 运行环境 + 地图集安装状态（2026-11-06）：插件一打开就感知
             ① 跑在宿主还是 debug ② 哪个故事 ③ 地图集装没装（关卡数）——
             不再等点开始才临时发现「地图集没装→兜底默认图」。 -->
        <div class="env-bar" :class="'env-bar--' + mapPack.phase">
          <span class="env-bar__item">
            <b>{{ env.runtime === 'host' ? '宿主' : 'Debug(--conn)' }}</b>
            <i>{{ env.storyName || '故事未就绪' }}</i>
          </span>
          <span class="env-bar__item">
            <b>地图集</b>
            <i v-if="mapPack.phase === 'ready'">{{ env.runtime === 'host' ? '已安装（' + mapPackCountText + '）' : '本地 workshops（' + mapPackCountText + '）' }}</i>
            <i v-else-if="mapPack.phase === 'loading'">加载中…</i>
            <i v-else-if="mapPack.phase === 'miss'">{{ env.runtime === 'host' ? '未安装' : '未打包（.tbg 缺失）' }}</i>
            <i v-else-if="mapPack.phase === 'fail'">读取失败</i>
            <i v-else>待检测</i>
          </span>
          <span v-if="mapPack.phase === 'miss' || mapPack.phase === 'fail'" class="env-bar__hint">
            {{ mapPack.phase === 'miss' ? (env.runtime === 'host' ? '将使用兜底默认地图' : '将使用本地 workshops 地图') : '进入游戏时自动重试' }}
          </span>
        </div>
      </header>

      <div class="select__group">
        <h3>友方角色（多选）</h3>
        <div class="chips">
          <button
            v-for="r in selectableRoles" :key="r.id"
            class="chip" :class="{ 'chip--on': participants.includes(r.id) }"
            @click="toggle(participants, r.id)"
          >
            <img v-if="roleAvatar(r)" :src="roleAvatar(r)" alt="" />
            <span>{{ r.name }}</span>
          </button>
        </div>
      </div>

      <div class="select__group">
        <h3>观战角色（多选）</h3>
        <div class="chips">
          <button
            v-for="r in selectableRoles" :key="r.id"
            class="chip" :class="{ 'chip--on': spectators.includes(r.id) }"
            @click="toggle(spectators, r.id)"
          >
            <span>{{ r.name }}</span>
          </button>
        </div>
      </div>

      <div class="select__group">
        <h3>敌对角色（多选）</h3>
        <div class="chips">
          <button
            v-for="r in selectableRoles" :key="r.id"
            class="chip chip--danger" :class="{ 'chip--on': enemies.includes(r.id) }"
            @click="toggle(enemies, r.id)"
          >
            <span>{{ r.name }}</span>
          </button>
        </div>
        <p class="hint">不选敌对角色时，系统会按波次自动生成野兽。</p>
      </div>

      <button class="start" @click="startGame" :disabled="starting">
        <span v-if="starting" class="start__loading">
          <span class="start__spinner"></span>加载中…
        </span>
        <span v-else>开始游戏</span>
      </button>
      <input ref="mapFileInput" type="file" accept=".tbg,.json" hidden @change="onUploadMap" />
      <button
        class="map_upload"
        :class="{ 'map_upload--ok': mapUploadDone && !mapUploading }"
        @click="triggerUploadMap"
        :disabled="mapUploading"
        :title="mapUploading ? '正在上传并绑定到 t_plugin_session_data…' : '点击选择 .tbg 地图文件，自动打包写入插件数据表'"
      >
        <span class="map_upload__icon" aria-hidden="true">🗺</span>
        <span class="map_upload__text">
          <span v-if="mapUploading" class="map_upload__loading">
            <span class="map_upload__spinner"></span>上传并绑定插件&amp;故事&amp;用户 中…
          </span>
          <span v-else-if="mapUploadDone" class="map_upload__success">
            <strong>地图已绑定</strong>
            <small>再次点击可替换</small>
          </span>
          <span v-else class="map_upload__idle">
            <strong>上传地图（tbg 格式）</strong>
            <small>写入 t_plugin_session_data · 跨会话共享</small>
          </span>
        </span>
      </button>
      <!-- ★ fix③：开始游戏的等待/超时提示（宿主 /plugin/tick 未回包时不再静默） -->
      <p v-if="startHint" class="start-hint">{{ startHint }}</p>
    </section>

    <!-- ===== 战斗阶段 ===== -->
    <section v-else-if="state.phase === 'playing'" class="play { 'stage-rotate--on': isStageRotateOn }">
      <!-- 🔄 横屏按钮（左上角；手机上锁定横屏+全屏，PC 上全屏；req.md:57-58） -->
      <button class="btn btn--rotate" @click="toggleOrientation" title="横竖屏切换">
        🔄
      </button>
      <div class="hud">
        <div class="hud__left">
          <!-- 等级 + HP 条 ★ 满血HP = 100 + 等级*10 + 道具/技能加成（宿主侧计算） -->
          <div class="lv-hud">Lv.{{ me?.level ?? 1 }}</div>
          <div class="hp"><div class="hp__bar" :style="{ width: (me?.hp ?? 0) / hudMaxHp * 100 + '%' }"></div></div>
          <div class="hud__txt">HP {{ fmtHudNum(me?.hp ?? 0) }}/{{ fmtHudNum(hudMaxHp) }}</div>
          <!-- MP 条（蓝）★ 满蓝MP = 100 + 等级*10 + 道具/技能加成 -->
          <div class="mp"><div class="mp__bar" :style="{ width: (me?.mp ?? 0) / hudMaxMp * 100 + '%' }"></div></div>
          <div class="hud__txt">MP {{ fmtHudNum(me?.mp ?? 0) }}/{{ fmtHudNum(hudMaxMp) }}</div>
          <!-- ★ 2026-12-20：延迟 + 积压显示在**血条正后方**（用户要求：不与 HP 文本耦合——
               HP 数值再长也不会把它们挤走，它们也不占 HP 文本的宽度）。
               绝对定位在 .hud__left 右侧一条固定竖带上，任何情况下不挤压/被挤压。 -->
          <div class="hud__stat" :title="hudStatTitle">
            <span class="hud__lat" :class="netLatencyClass">{{ netLatencyText }}</span>
            <span v-if="rtShow" class="hud__rt" :class="rtClass">⚠{{ rtRatioPct }}%·{{ rtWaitSec }}s·{{ rtDepth }}个</span>
          </div>
          <!-- EXP 条 ★ next_level_exp = 当前等级 * 100 -->
          <div class="exp"><div class="exp__bar" :style="{ width: (me?.exp ?? 0) / hudExpToNext * 100 + '%' }"></div></div>
          <div class="hud__txt">EXP {{ fmtHudNum(me?.exp ?? 0) }}/{{ fmtHudNum(hudExpToNext) }}</div>
        </div>
        <div class="hud__mid">
          <span v-if="mapTheme" class="hud__map" :title="mapSourceLabel">🗺 {{ mapTheme }}</span>
          <!-- ★ 该地图野怪信息：是否有怪 + 等级范围 -->
          <span class="hud__diff" :title="mapMobCount > 0 ? `本图 ${mapMobCount} 只野怪，等级 ${mapMobLevelRange?.[0]}-${mapMobLevelRange?.[1]}` : '本图安全，无野怪'">
            🐾 {{ mapMobCount > 0
              ? `${mapMobCount}只 Lv.${mapMobLevelRange?.[0]}-${mapMobLevelRange?.[1]}`
              : "无野怪" }}
          </span>
          <span>击杀 {{ state.kills }}</span>
          <span>金钱 +{{ state.money }}</span>
          <!-- ★ 副本 HUD（2026-12-14 M3b）：在副本里时显示副本名 + 离开 + 空间副本邀请 -->
          <template v-if="dungeonHud">
            <span class="hud__dungeon" :title="dungeonHud.desc">🚪 {{ dungeonHud.title }}{{ dungeonHud.isSpace ? "（空间）" : "" }}</span>
            <!-- ★ 副本的天气 / 时段（待补①） -->
            <span v-if="dungeonHud.weather || dungeonHud.time" class="hud__weather">{{ dungeonHud.weather }}·{{ dungeonHud.time }}</span>
            <!-- ★ 诡异副本的规矩（缺口①）：守不住就会被请出去 -->
            <span v-if="dungeonHud.rules.length" class="hud__rules" :title="dungeonHud.rules.map(r => (r.carrier ? r.carrier + '：' : '') + r.text + (r.tell ? '（' + r.tell + '）' : '')).join('\n')">
              ⚠ {{ dungeonHud.rules.filter(r => r.active).map(r => r.text).join("｜") || dungeonHud.rules.map(r => r.text).join("｜") }}
            </span>
            <!-- ★ 诡异副本的设定与真相进度（2026-12-15） -->
            <span
              v-if="dungeonHud.weird"
              class="hud__weird"
              :title="[dungeonHud.weird.origin, '心结：' + dungeonHud.weird.heart, ...dungeonHud.weird.truth.map((t, i) => '真相' + (i + 1) + '：' + t)].join('\n')"
            >
              🩸 {{ dungeonHud.weird.truths.filter(t => t.got).length }}/{{ dungeonHud.weird.truths.length }} 真相
              <i v-if="dungeonHud.weird.phase > 1" class="hud__phase">第{{ dungeonHud.weird.phase }}阶段</i>
            </span>
            <button class="btn btn--exit" title="离开副本：回到进入前的路段位置" @click="onSysDungeonExit()">🚪 离开副本</button>
            <!-- ★ 2026-12-15：剧情弹窗可以关掉了，但要能再翻回来（心结点还没答时必须能回去） -->
            <button
              v-if="dungeonStoryReopenable"
              class="btn btn--story"
              :class="{ 'btn--story-pending': dungeonStoryPending }"
              :title="dungeonStoryPending ? '有人在等你回答 —— 打开剧情' : '翻看剧情记录'"
              @click="reopenDungeonStory()"
            >{{ dungeonStoryPending ? "❗ 有话要答" : "📖 剧情" }}</button>
          </template>
        </div>
        <button class="btn btn--exit" @click="exitGame">退出</button>
        <!-- ★ fix④：像素风开关（默认开；取消勾选 → 关闭像素化渲染，界面变清晰） -->
        <label class="pixel-toggle" title="像素风渲染开关：取消勾选可关闭像素化，画面更平滑清晰">
          <input type="checkbox" v-model="pixelMode" @change="onPixelModeChange" />
          <span>像素风</span>
        </label>
        <!-- ★ 战争迷雾开关（遮挡来自 tileset 的 blocks_vision，与 Rotten-Soup 的 Tile.visible() 同源） -->
        <label class="pixel-toggle" :title="`战争迷雾开关（视野 ${FOV_RADIUS_M} 米，已探索 ${fogExploredPct}%）`">
          <input type="checkbox" v-model="fogEnabled" @change="onFogToggle" />
          <span>迷雾 {{ fogExploredPct }}%</span>
        </label>
        <!-- ★ game.md 床碰撞：靠近床铺（tileset description=bed）显示睡眠按钮，满血满蓝恢复 -->
        <button v-if="nearBed" class="btn btn--sleep" title="在床上睡一觉：恢复满血满蓝" @click="onSleep">🛏 睡眠</button>
        <!-- ★ game.md 对话功能：靠近角色触发出聊按钮 -->
        <button v-if="nearChat" class="btn btn--chat" title="与角色对话" @click="onChatStart">💬 聊天</button>
        <!-- ★ 副本交互点探查（2026-12-14 M1f）：靠近出「探查」→ 描述 + 首次给线索 -->
        <!-- ★ 2026-12-18：交互点类型化 → 按钮按类型显示（交谈/阅读/查看/拾取/探查） -->
        <button v-if="nearDungeonPoint && nearDungeonPoint.action !== 'toggle'" class="btn btn--chat" :title="nearDungeonPoint.desc" @click="onDungeonExplore">{{ interactVerb(nearDungeonPoint) }}（{{ nearDungeonPoint.name }}）</button>
        <!-- ★ 物件状态开关（2026-12-15 v0.7.0）：toggle 探查点 → 「💡 开灯 / 关灯」（不需要实体形象） -->
        <button
          v-if="nearDungeonPoint && nearDungeonPoint.action === 'toggle'"
          class="btn btn--chat"
          :title="nearDungeonPoint.desc"
          @click="onDungeonToggle(nearDungeonPoint.name)"
        >💡 {{ dungeonPointState(nearDungeonPoint.name) === "on" ? "关灯" : "开灯" }}（{{ nearDungeonPoint.name }}）</button>
        <!-- ★ 空间副本互动点（2026-12-14 M4）：靠近出「互动」→ 好感度 +3 -->
        <button v-if="nearSpacePoint" class="btn btn--chat" :title="nearSpacePoint.desc" @click="onSpaceInteract">💬 交谈（{{ nearSpacePoint.name }}）</button>
        <!-- ★ 任务板：靠近任务板触发出任务按钮 -->
        <button v-if="nearBoard" class="btn btn--quest" title="打开任务板：接取 / 交还 / 放弃委托" @click="onQuestOpen">📜 任务</button>
        <!-- ★ V2（2026-12-08 用户要求）：走近角色/中立 NPC 出「🚩 招募」按钮，点击直接入队
             ★ 2026-12-10：远处也显示（灰化 + 告知还差几米），走近 3.5m 内才可点 -->
        <button
          v-if="nearRecruit"
          class="btn btn--quest"
          :class="{ 'btn--ghosted': nearRecruit.d > 3.5 }"
          :title="nearRecruit.d > 3.5 ? `还差 ${(nearRecruit.d - 3.5).toFixed(1)} 米，走近才能招募` : '招募该角色入队（队伍载具页签可管理）'"
          @click="onNearRecruit"
        >🚩 招募 {{ nearRecruit.name }}{{ nearRecruit.d > 3.5 ? `（还差 ${(nearRecruit.d - 3.5).toFixed(1)}m）` : "" }}</button>
        <!-- ★ 靠近弹交互按钮：走进锻造大师/炼丹炉/练习假人 → 直接出「锻造」「炼丹」「对打」 -->
        <button
          v-if="nearInteraction && !interactionDismissed"
          class="btn btn--action"
          :title="nearInteraction.hint || `与${nearInteraction.name}交互`"
          @click="onInteractionClick"
        >{{ nearInteraction.icon }} {{ nearInteraction.label }}</button>
      </div>

      <!-- ★ 任务板面板（走近任务板点击「任务」打开） -->
      <div v-if="questOpen" class="quest-panel">
        <div class="quest-panel__header">
          <span class="quest-panel__title">📜 {{ nearBoard?.name || "任务板" }}</span>
          <button class="quest-panel__close" @click="questOpen = false">✕</button>
        </div>
        <div class="quest-panel__body">
          <QuestPanel
            :view="questView"
            :chain-view="chainView"
            :asking="questAsking"
            :ai-text="questAiText"
            :current-map="currentLevelName || ''"
            :nav-targets="talkNavTargets"
            @accept="onQuestAccept"
            @turnin="onQuestTurnin"
            @abandon="onQuestAbandon"
            @arrive="onQuestArrive"
            @go="questGoToDest"
            @recover="questRecoverCargo"
            @ask="(id: string, q: string) => onQuestAsk(id, q)"
            @generate="onQuestGenerate"
            @chain-start="onChainStart"
            @chain-choose="onChainChoose"
            @chain-accept="onChainAccept"
            @chain-turnin="onChainTurnin"
            @chain-pause="onChainPause"
            @chain-resume="onChainResume"
            @chain-abandon="onChainAbandon"
            @chain-retry="onChainRetry"
            @chain-go="onChainGo"
          />
        </div>
      </div>

      <!-- ★ 睡眠恢复等 HUD 级提示（系统面板未打开时也能看到） -->
      <div v-if="hudToast" class="hud-toast" @click="hudToast = ''">{{ hudToast }}</div>
      <!-- ★ 副本剧情气泡（待补④） -->
      <div v-if="dungeonBubble" class="dungeon-bubble" @click="dungeonBubble = null">
        <span class="dungeon-bubble__who">{{ dungeonBubble.who }}</span>
        <span class="dungeon-bubble__text">{{ dungeonBubble.text }}</span>
      </div>

      <!-- ★ 事件系统多选面板（锻造/炼丹的功能菜单） -->
      <div v-if="evSelect" class="ev-confirm-overlay" @click.self="evSelectClose(null)">
        <div class="ev-confirm ev-confirm--wide">
          <div class="ev-confirm__title">{{ evSelect.title }}</div>
          <div v-if="evSelect.detail" class="ev-confirm__detail">{{ evSelect.detail }}</div>
          <div class="ev-select__list">
            <button
              v-for="opt in evSelect.options"
              :key="opt.value"
              class="ev-select__item"
              @click="evSelectClose(opt.value)"
            >
              <span class="ev-select__label">{{ opt.label }}</span>
              <span v-if="opt.desc" class="ev-select__desc">{{ opt.desc }}</span>
            </button>
          </div>
          <div class="ev-confirm__btns">
            <button class="ev-confirm__cancel" @click="evSelectClose(null)">取消</button>
          </div>
        </div>
      </div>

      <!-- ★ 事件系统文本输入（输入物品名称/丹药名称） -->
      <div v-if="evPrompt" class="ev-confirm-overlay" @click.self="evPromptClose(null)">
        <div class="ev-confirm ev-confirm--wide">
          <div class="ev-confirm__title">{{ evPrompt.title }}</div>
          <div v-if="evPrompt.detail" class="ev-confirm__detail">{{ evPrompt.detail }}</div>
          <input
            v-model="evPrompt.value"
            class="ev-prompt__input"
            type="text"
            :placeholder="evPrompt.placeholder"
            maxlength="40"
            @keydown="onEvPromptKeydown"
          />
          <div class="ev-confirm__btns">
            <button class="ev-confirm__cancel" @click="evPromptClose(null)">取消</button>
            <button class="ev-confirm__ok" @click="evPromptClose(evPrompt.value)">确定</button>
          </div>
        </div>
      </div>

      <!-- ★ 结果弹窗：购买成功 / 打造成功 / 升级成功 / 溶解成功 -->
      <div v-if="evNotice" class="ev-confirm-overlay" @click.self="evNoticeClose">
        <div class="ev-confirm ev-notice">
          <div class="ev-confirm__title ev-notice__title">{{ evNotice.title }}</div>
          <div v-if="evNotice.detail" class="ev-notice__detail">{{ evNotice.detail }}</div>
          <div class="ev-confirm__btns">
            <button class="ev-confirm__ok" @click="evNoticeClose">{{ evNotice.okText }}</button>
          </div>
        </div>
      </div>

      <!-- ★ 可拾取物：靠近斧头等触发「是否拾取」提示 -->
      <div v-if="nearPickup && !pickupDismissed" class="ev-confirm-overlay" @click.self="onPickupDismiss">
        <div class="ev-confirm">
          <div class="ev-confirm__title">🪓 是否拾取{{ nearPickup.name }}？</div>
          <div class="ev-confirm__detail">拾取后物品栏「{{ nearPickup.name }}」数量 +1，地上的斧头会消失。</div>
          <div class="ev-confirm__btns">
            <button class="ev-confirm__cancel" @click="onPickupDismiss">稍后</button>
            <button class="ev-confirm__ok" @click="onPickupConfirm">拾取</button>
          </div>
        </div>
      </div>

      <!-- ★ 载具（2026-12-07）：走进载具 2m → 驾驶/乘坐选择；乘坐中常驻下车按钮
           ★ 2026-12-10：取消/点遮罩走 onVehPickCancel（抑制重弹，走远 4m 解除）
           ★ 2026-12-12 用户要求：下车条可拖动（挡住控件时挪开；双击标题复位） -->
      <div v-if="nearVehicle && !rideState.vehicleId" class="ev-confirm-overlay" @click.self="onVehPickCancel">
        <div class="ev-confirm">
          <div class="ev-confirm__title">🚗 {{ nearVehicle.name }}</div>
          <div class="ev-confirm__detail">驾驶=切换载具技能/物品并由你控制；乘坐=由驾驶员/自动驾驶控制。</div>
          <div class="ev-confirm__btns">
            <button class="ev-confirm__cancel" @click="onVehPickCancel">取消</button>
            <button class="ev-confirm__ok" @click="onNearVehicleBoard('ride')">🪑 乘坐</button>
            <button class="ev-confirm__ok" @click="onNearVehicleBoard('drive')">🚗 驾驶</button>
          </div>
        </div>
      </div>
      <div
        v-else-if="rideState.vehicleId"
        class="veh-ridebar"
        :class="{ 'veh-ridebar--moved': !!vehRidePos }"
        :style="vehRidePos ? { left: vehRidePos.x + 'px', top: vehRidePos.y + 'px' } : {}"
        title="按住可拖动；双击标题复位到默认位置"
        @pointerdown="onVehRideDragStart"
        @dblclick="onVehRideReset"
      >
        <span class="veh-ridebar__t">{{ rideState.mode === "drive" ? "🚗 驾驶中" : "🪑 乘坐中" }}</span>
        <button class="ev-confirm__ok" @click="onVehRideExitClick">⬇ 下车</button>
      </div>

      <!-- ★ 剧情·路段·发言（2026-12-07）：进段弹幕漂浮气泡 + 剧情聊天框浮层 -->
      <BarrageOverlay :avatar-map="sysSmsAvatarMap" />
      <PlotChatBox
        :open="sysPlotOpen"
        :messages="sysPlotMessages"
        :plot-line="sysPlotLine"
        :members="sysPlotMembers"
        :avatar-map="sysSmsAvatarMap"
        :player-avatar="sysPlayerAvatar"
        :history="sysPlotLog"
        @close="closePlotBox"
        @send="onSysPlotSend"
      />

      <!-- ★ game.md 对话功能：聊天面板 -->
      <div v-if="chatActive" class="chat-panel" :class="{ 'chat-panel--fullscreen': chatFullscreen }">
        <div class="chat-panel__header">
          <span class="chat-panel__title">💬 与 {{ chatNpcName }} 对话</span>
          <button v-if="chatCanRecruit" class="chat-panel__trade" title="招募入队（车队）" @click="onSysRecruitChatNpc">🚩</button>
          <button class="chat-panel__trade" title="交易（买/卖/赠送）" @click="tradeOpen = !tradeOpen">🤝</button>
          <button class="chat-panel__fs" :title="chatFullscreen ? '退出全屏' : '全屏'" @click="chatFullscreen = !chatFullscreen">{{ chatFullscreen ? '⤡' : '⛶' }}</button>
          <button class="chat-panel__close" @click="onChatLeave">✕</button>
        </div>
        <!-- ★ 2026-12-02 NPC 交易面板 -->
        <TradePanel
          v-if="tradeOpen && chatNpcId"
          :npc-id="chatNpcId"
          :npc-name="chatNpcName"
          :cmd="sendSysCmdAwait"
          @close="tradeOpen = false"
          @npc-line="onTradeNpcLine"
        />
        <!-- ★ agent 调用失败时的红色错误提示（不塞进聊天记录） -->
        <div v-if="chatError" class="chat-panel__error">
          ⚠ {{ chatError }}
        </div>
        <div class="chat-panel__msgs">
          <div v-for="(m, i) in chatMessages" :key="i" :class="['chat-msg', m.mine ? 'chat-msg--mine' : (m.speaker?.startsWith('⚠') ? 'chat-msg--error' : 'chat-msg--npc')]">
            <span class="chat-msg__speaker">{{ m.mine ? '我' : m.speaker }}</span>
            <p class="chat-msg__text">{{ m.text }}</p>
          </div>
          <!-- ★ AI 生成的3个发言选项（phase=options 时显示） -->
          <div v-if="chatPhase === 'options'" class="chat-options">
            <p class="chat-options__label">请选择发言方式：</p>
            <button
              v-for="(opt, i) in chatOptions" :key="i"
              class="chat-option-btn"
              @click="onChatOptionPick(opt)"
            >{{ opt }}</button>
            <button class="chat-option-btn chat-option-btn--custom" @click="chatPhase = 'idle'; chatInputText = ''">✏ 自定义发言…</button>
          </div>
          <div v-if="chatPending" class="chat-msg chat-msg--loading">
            <span class="chat-msg__speaker">{{ chatNpcName }}</span>
            <p class="chat-msg__text chat-msg__loading-dot">…思考中…</p>
          </div>
        </div>
        <div class="chat-panel__input-row">
          <input
            v-model="chatInputText"
            class="chat-panel__input"
            placeholder="输入文字或语音识别…"
            :disabled="chatPending"
            @keyup.enter="onChatSend"
          />
          <button
            class="chat-panel__mic"
            :class="{ 'chat-panel__mic--on': chatListening }"
            :disabled="chatPending"
            :title="chatListening ? '停止录音' : '语音识别'"
            @click="startChatVoice"
          >{{ chatListening ? '⏹' : '🎤' }}</button>
          <button
            v-if="chatInputText"
            class="chat-panel__clear"
            title="清除"
            @click="chatInputText = ''"
          >✕</button>
          <button class="chat-panel__send" :disabled="chatPending || !chatInputText.trim()" @click="onChatSend">发送</button>
        </div>
        <div v-if="chatVoiceError" class="chat-panel__voice-error">{{ chatVoiceError }}</div>
        <div class="chat-panel__actions">
          <!-- ★ 发言：点击重新生成 AI 推荐选项（进入对话已自动出 3 选项，可点击重新生成） -->
          <button class="chat-action-btn" :disabled="chatPending" @click="onChatSpeak" title="让 AI 重新生成 3 个发言选项">🔄 换选项</button>
          <!-- ★ 继续：agent 直接继续发言（不经选项） -->
          <button class="chat-action-btn" :disabled="chatPending" @click="onChatContinue">继续</button>
          <button class="chat-action-btn chat-action-btn--leave" @click="onChatLeave">离开</button>
        </div>
      </div>

      <!-- ★ v3 缩放控制（右上角，对应 25d_ai_game 的相机 zoom），上下限由 mulberryTown.json 决定 -->
      <div class="zoom-ctrl" :title="`zoom=${zoom}（${viewSizeMeters[0]}m × ${viewSizeMeters[1]}m）`">
        <button class="zoom-btn" @click="zoomIn" :disabled="zoom >= terrainScale.max_zoom">+</button>
        <div class="zoom-val">{{ zoom }}</div>
        <button class="zoom-btn" @click="zoomOut" :disabled="zoom <= terrainScale.min_zoom">−</button>
      </div>

      <!-- ★ fix⑤/⑥：右侧信息列（zoom-ctrl 下方）：迷你小地图 + 玩家当前坐标 -->
      <div class="right-col">
        <div class="minimap" :title="`迷你小地图：当前地图缩略｜绿=你 / 蓝=盟友 / 红=野怪 / 黄=宝箱 / 粉=血瓶｜白框=当前视野`">
          <canvas ref="minimapEl" class="minimap__cv" :width="MINIMAP_PX" :height="MINIMAP_PX"></canvas>
          <div class="minimap__legend">
            <span class="lg lg--me">你</span>
            <span class="lg lg--ally">盟友</span>
            <span class="lg lg--enemy">野怪</span>
          </div>
          <!-- ★ 路段模式：进度条（走到最右自动进入下一段），替代 fs 旧地图的「当前区域」语义 -->
          <div v-if="isSegmentLevel(currentLevelName)" class="minimap__segbar" :title="`本路段共 ${segTotalM}m，走到最右端进入下一段`">
            <div class="minimap__segbar-fill" :style="{ width: segProgressPct + '%' }"></div>
            <span class="minimap__segbar-txt">路段{{ segIdxNow }} · 剩{{ segRemainM }}m</span>
          </div>
        </div>
        <div class="coord-box" :title="`当前世界坐标（米）：X ${(me?.x ?? 0).toFixed(1)} / Z ${(me?.y ?? 0).toFixed(1)}`">
          <div class="coord-box__row">X <b>{{ (me?.x ?? 0).toFixed(1) }}</b> m</div>
          <div class="coord-box__row">Z <b>{{ (me?.y ?? 0).toFixed(1) }}</b> m</div>
          <div class="coord-box__sub">区块 {{ Math.floor((me?.x ?? 0) / terrainScale.chunk_size_m) }}, {{ Math.floor((me?.y ?? 0) / terrainScale.chunk_size_m) }}</div>
        </div>
      </div>

      <!-- ★ v3 比例尺与方块刻度（右下角 scale ruler，对应 25d_ai_game 的 grid system） -->
      <div class="scale-ruler" :title="`block=${terrainScale.block_size}m, chunk=${terrainScale.chunk_size_m}m`">
        <div class="scale-ruler__pct">{{ viewSizeMeters[0].toFixed(1) }}m</div>
        <div class="scale-ruler__bar"></div>
        <div class="scale-ruler__lbl">
          1m × {{ zoom }} | 比例 1:{{ (1 / terrainScale.scale_meter).toFixed(2) }} | world {{ terrainScale.size[0] }}m
        </div>
      </div>

      <div class="stage-rotate" >
        <canvas
          ref="canvasEl"
          class="stage"
          :class="{ 'stage--smooth': !pixelMode }"
          :style="dungeonHud && dungeonHud.tone ? { filter: dungeonHud.tone } : undefined"
            :width="canvas_w_ref"
            :height="canvas_h_ref"
          @click="onCanvasClick"
          @contextmenu.prevent="onRightClick"
        ></canvas>
        <!-- ★ 任务目的地「到达」浮动按钮：走近目的地才出现（render() 每帧同步位置） -->
        <div
          v-if="questArriveBtn"
          ref="questArriveBtnEl"
          class="quest-arrive-fab"
          :title="questArriveBtn.label === '交付' ? '目标已达成，点击交付' : '已到达目的地，点击确认'"
          @click.stop="onQuestArriveAtDest(questArriveBtn.id)"
        >
          <span class="quest-arrive-fab__icon">📍</span>
          <span class="quest-arrive-fab__txt">{{ questArriveBtn.label }}</span>
        </div>
      </div>

      <!-- 🗺 地图加载中遮罩：portal 切图 / 传送跨图 / 开局视觉包接管共用。
           纯视觉（pointer-events:none），不挡摇杆与按钮操作。
           ★ 文案按安装态区分（2026-11-06）：ready=直接用已安装包；
             loading=还在拉 17MB 包；miss=确诊未装（提示兜底）；fail=传输故障重试中 -->
      <div v-if="mapLoadingVisible" class="map-loading" aria-live="polite">
        <span class="map-loading__spinner"></span>
        <span v-if="mapPack.phase === 'ready'" class="map-loading__text">地图加载中…（已安装地图集 · {{ mapPackCountText }}）</span>
        <span v-else-if="mapPack.phase === 'loading'" class="map-loading__text">地图加载中…（正在拉取已安装的地图集）</span>
        <span v-else-if="mapPack.phase === 'miss'" class="map-loading__text">地图加载中…（该故事未安装地图集，使用默认地图）</span>
        <span v-else-if="mapPack.phase === 'fail'" class="map-loading__text">地图加载中…（地图集读取失败，重试中）</span>
        <span v-else class="map-loading__text">地图加载中…</span>
      </div>

      <div class="events">
        <div v-for="(e, i) in (state?.events || []).slice(-8)" :key="i">{{ e }}</div>
      </div>

      <!-- 半透明控制层 -->
      <div class="pad" :class="padOrientClass" @pointerdown="stickStart" @pointermove="stickMove"
           @pointerup="stickEnd" @pointercancel="stickEnd" @pointerleave="stickEnd">
        <div class="pad__knob" :style="{ transform: `translate(${stick.x}px, ${stick.y}px)` }"></div>
      </div>

      <div class="slots slots--skill">
        <button v-for="(s, i) in skillPage" :key="'sk' + i" class="slot"
                :class="{ 'slot--cd': s.cdLeft > 0, 'slot--empty': s.empty || !s.name }"
                :title="s.name || '空技能格'" @click="castSkill(i)">
          <span v-if="slotEffectIcon(s)" class="slot__bg" aria-hidden="true"
                :style="{ backgroundImage: `url(${slotEffectIcon(s)})` }"></span>
          <span class="slot__name">{{ s.name }}</span>
          <span v-if="s.cdLeft > 0" class="slot__cd">{{ Math.ceil(s.cdLeft / 10) }}</span>
        </button>
        <button class="slot slot--page" @click="pageSkill(1)"
                :title="`技能 第 ${(state?.skillPage || 0) + 1}/${skillPages} 页`">
          <span>切换</span>
          <span class="slot__page">{{ (state?.skillPage || 0) + 1 }}/{{ skillPages }}</span>
        </button>
      </div>

      <div class="slots slots--item">
        <button v-for="(it, i) in itemPage" :key="'it' + i" class="slot"
                :class="{ 'slot--empty': it.empty || it.count <= 0 }"
                :title="it.empty ? '空物品格' : `${it.name} ×${it.count}`" @click="useItem(i)">
          <span v-if="itemSlotEffectIcon(it)" class="slot__bg" aria-hidden="true"
                :style="{ backgroundImage: `url(${itemSlotEffectIcon(it)})` }"></span>
          <span class="slot__name">{{ it.name }}</span>
          <span v-if="!it.empty" class="slot__count">×{{ it.count }}</span>
        </button>
        <button class="slot slot--page" @click="pageItem(1)"
                :title="`物品 第 ${(state?.itemPage || 0) + 1}/${itemPages} 页`">
          <span>切换</span>
          <span class="slot__page">{{ (state?.itemPage || 0) + 1 }}/{{ itemPages }}</span>
        </button>
      </div>

      <!-- ★ 跳跃按钮（2026-12-12 用户要求）：右下角物品栏上方；点击跳起，
           滞空期间摇杆/方向键可水平移动（移动式跳跃）；桌面端空格同效 -->
      <button
        class="jump-btn"
        :class="{ 'jump-btn--air': jump.active }"
        title="跳跃（滞空中可用方向键移动 · 桌面端空格同效）"
        @pointerdown.stop.prevent="doJump"
      >跳</button>

      <div v-if="state?.axeMode" class="axe-hint">🪓 斧头破坏模式：点击前方障碍物进行破坏</div>
      <div class="tips">方向键 / WASD 移动，空格或「跳」按钮跳跃，滞空可移动；点击空地指定目标，摇杆可拖动</div>
    </section>

    <!-- ===== 结算 ===== -->
    <section v-else class="over">
      <h2>{{ state.result?.reason === 'death' ? '你倒下了……' : '末日车队结束' }}</h2>
      <ul>
        <li>存活帧数：{{ state.result?.survivedTicks }}</li>
        <li>击杀：{{ state.result?.kills }}</li>
        <li>获得经验：{{ state.result?.exp }}</li>
        <li>获得金钱：{{ state.result?.money }}</li>
        <li>掉落物品：{{ (state.result?.drops || []).join('、') || '无' }}</li>
      </ul>
      <div class="over__actions">
        <button class="start over__revive" @click="reviveGame">复活</button>
        <button class="start over__exit" @click="exitOver">退出</button>
      </div>
    </section>

    <!-- ★ 锻造 / 炼丹 多标签面板（走进设施 → 弹「锻造/炼丹」按钮 → 点开本面板） -->
    <div
      v-if="forgePanelOpen"
      class="forge-panel"
      :style="{ left: forgePanelPos.x + 'px', top: forgePanelPos.y + 'px' }"
      @pointerdown.stop
    >
      <div class="forge-panel__head" @pointerdown="onForgePanelDragStart">
        <span class="forge-panel__title">
          {{ forgePanelMode === "forge" ? "🔨 锻造" : "🔥 炼丹" }}
        </span>
        <span class="forge-panel__gold">💰{{ sysGold }}</span>
        <!-- ★ 必须 @pointerdown.stop：否则 pointerdown 冒泡到 .forge-panel__head 触发
               setPointerCapture，浏览器把后续 pointerup 全部重定向到 head，
               click 事件就不会落在按钮上 → 点关闭「毫无反应」。 -->
        <button
          class="forge-panel__close"
          @pointerdown.stop
          @click="closeForgeAlchemyPanel"
        >✕</button>
      </div>
      <div class="forge-panel__body">
        <ForgeAlchemyPanel
          :mode="forgePanelMode"
          :forge-goods="sysForgeGoods"
          :alchemy-goods="sysAlchemyGoods"
          :gold="sysGold"
          :bag-items="sysBagItems"
          :player-level="sysPlayerRole?.level || 1"
          :initial-tab="forgePanelTab"
          @buy="onForgeBuy"
          @craft-input="onForgeCraftInput"
          @craft-random="onForgeCraftRandom"
          @craft-blueprint="onForgeCraftBlueprint"
          @upgrade-item="onForgeUpgradeItem"
          @dissolve-item="onForgeDissolveItem"
        />
      </div>
    </div>

    <!-- 调试面板（仅 debug 模式可见） -->
    <DebugPanel
      v-if="debugMode"
      :state="state"
      @select-entity="onSelectEntity"
    />

    <!-- 系统按钮（参考 DebugPanel 拖拽模式） -->
    <div
      class="sys-btn"
      :style="{ left: sysBtnPos.x + 'px', top: sysBtnPos.y + 'px' }"
      @click="onSysBtnClick"
      @pointerdown="onSysBtnDragStart"
      title="系统菜单"
    >
      ⚙
      <!-- ★ 通信未读角标（红色只留在这里） -->
      <span v-if="sysSmsUnread > 0" class="sys-btn__badge">
        {{ sysSmsUnread > 99 ? "99+" : sysSmsUnread }}
      </span>
    </div>

    <!-- ★ 可拖动的邀请浮层（2026-12-18 用户实测：「邀请按钮点击无效果。并且非独立的可拖动按钮」）
         根因：它之前被写在**齿轮按钮 .sys-btn 内部** →
           ① 齿轮的 :hover 有 transform → 子元素的 position:fixed 变成相对齿轮定位 → 浮层永远钉在齿轮旁，拖不动；
           ② 齿轮的 pointerdown 拖动逻辑 + setPointerCapture 抢走事件 → 按钮点击被吞（点了没反应）。
         修法：浮层挪成齿轮的**兄弟节点**（独立 fixed 定位），拖动改成 window 监听（不 capture，click 不被吞）。 -->
    <div
      v-if="dungeonHud?.isSpace && dungeonInviteCandidates.length && !showSystemPanel && !dungeonGenOpen && !dungeonNpcOpen"
      class="dungeonInvite"
      :style="{ left: dungeonInvitePos.x + 'px', top: dungeonInvitePos.y + 'px' }"
      @pointerdown="onDungeonInviteDragStart"
    >
      <button
        class="dungeonInvite__btn"
        :class="{ 'dungeonInvite__btn--on': dungeonInviteOpen }"
        title="邀请角色进入空间副本（AI 应答，对方可以拒绝）——按住可拖动"
        @click.stop="onDungeonInviteBtnClick"
      >📩 {{ dungeonInviteBusy ? "等待回应…" : "邀请角色…" }}</button>
      <div v-if="dungeonInviteOpen" class="dungeonInvite__list">
        <button
          v-for="c in dungeonInviteCandidates"
          :key="c.id"
          class="dungeonInvite__item"
          @click.stop="doDungeonInvite(c.id)"
        >邀请 {{ c.name }}</button>
      </div>
    </div>

    <!-- 系统面板 -->
    <div
      v-if="showSystemPanel"
      class="sys-panel"
      :class="{ 'sys-panel--fullscreen': sysFullscreen }"
      :style="sysFullscreen ? {} : { left: sysPanelPos.x + 'px', top: sysPanelPos.y + 'px' }"
      @pointerdown.stop
    >
      <!-- ★ 副本生成弹窗（可拖动 / 可全屏） -->
      <DungeonGenModal
        v-if="dungeonGenOpen"
        :form="dungeonEditing ? dungeonGenFormPrefill : DEFAULT_GEN_FORM"
        :edit-mode="!!dungeonEditing"
        :actual-source="String((dungeonEditing as any)?.source || '')"
        :presets="sysDungeonPresets"
        :archived-preset-ids="archivedPresetIds"
        :dice-fn="onSysDungeonDice"
        :proto-image="dungeonProtoImage"
        :npc-rows="dungeonNpcRows"
        :content-stats="dungeonContentStats"
        :vehicle-options="dungeonVehicleOptions"
        :regen-busy="dungeonRegenBusy"
        :on-regen-proto="onSysDungeonRegenProto"
        :on-regen-map="onSysDungeonRegenMap"
        @open-npc="onSysDungeonOpenNpc"
        @regen-whole="onSysDungeonRegenWhole"
        :busy="dungeonGenBusy"
        :busy-text="dungeonGenBusyText"
        @close="dungeonGenOpen = false; dungeonEditing = null"
        @generate="onSysDungeonGenerate"
      />

      <!-- ★ 副本 NPC 弹窗（2026-12-16）：BOSS/怪/NPC 清单 + 形象修改（含 AI 生成） -->
      <DungeonNpcModal
        v-if="dungeonNpcOpen"
        :dungeon-title="dungeonNpcTitle"
        :rows="dungeonNpcRows"
        :busy="dungeonRegenBusy"
        :on-gen-sprite="onSysDungeonNpcSprite"
        :on-clear-sprite="onSysDungeonNpcClearSprite"
        :on-set-interact-type="onSysDungeonSetInteractType"
        :on-open-place="onSysDungeonOpenPlace"
        :place-status="dungeonPlaceStatus"
        @open-appearance="onSysDungeonOpenAppearance"
        @set-type="onSysDungeonSetInteractType"
        @open-place="onSysDungeonOpenPlace"
        @close="dungeonNpcOpen = false"
      />
      <!-- ★ 2026-12-19：副本编辑器（摆放物件 / 增加障碍 / 消除障碍，可拖动可全屏） -->
      <DungeonPlaceEditor
        v-if="dungeonPlaceOpen && dungeonPlaceData"
        :dungeon-title="dungeonNpcTitle"
        :width="dungeonPlaceData.width"
        :height="dungeonPlaceData.height"
        :walls="dungeonPlaceData.walls"
        :custom-walls="dungeonPlaceData.customWalls"
        :removed-walls="dungeonPlaceData.removedWalls"
        :points="dungeonPlaceData.points"
        :can-place="dungeonPlaceData.canPlace"
        :place-hint="dungeonPlaceData.placeHint"
        :base-canvas="dungeonPlaceBase"
        :base-rev="dungeonPlaceBaseRev"
        :sprites="dungeonPlaceSprites"
        :default-tile="dungeonPlaceDefaultTile"
        @save="onDungeonPlaceSave"
        @close="dungeonPlaceOpen = false"
      />
      <!-- ★ 剧情副本弹窗（可拖动 / 可全屏，台词 / 历史双模式 / 心结点选择态）
           ★★ 已移到「系统面板」外层（见模板末尾）：副本入场剧情与诡异副本结算面板
              是**必须自动弹出**的提示，嵌在系统面板里（v-if="showSystemPanel"，默认关闭）
              就永远不显示 → 玩家看不到入场剧情、也看不到结算评级。 -->
      <!-- ★ 诡异副本结算面板（评级 / 文案 / 奖励 / 差一步）→ 同上，移到外层 -->
      <SystemPanel
        :tab="sysPanelTab"
        :player="sysPlayerRole"
        :npcs="sysNpcCards"
        :bag-items="sysBagItems"
        :ring-items="sysRing.items"
        :ring-skills="sysRing.skills"
        :skills="sysSkills"
        :goods="sysGoods"
        :goods-source="sysGoodsSource"
        :gold="sysGold"
        :current-mp="sysCurrentMp"
        :current-max-mp="sysCurrentMaxMp"
        :current-map="currentLevelName || 'Mulberry Town'"
        :player-x="sysPlayerX"
        :player-y="sysPlayerY"
        :nav-path="[]"
        :notice="sysNotice"
        :event-defs="sysEventDefs"
        :event-flags="sysEventFlags"
        :event-zones="sysEventZones"
        :event-repeat-hits="sysEventRepeatHits"
        :quest-view="questView"
        :nav-targets="talkNavTargets"
        :ai-settings="sysAISettings"
        :ai-managed-count="sysAIManagedCount"
        :sms-conversations="sysSmsConversations"
        :sms-active-id="smsView.activeConvId"
        :sms-unread="sysSmsUnread"
        :sms-contacts="sysSmsContacts"
        :sms-avatar-map="sysSmsAvatarMap"
        :sms-player-avatar="sysPlayerAvatar"
        :fullscreen-on="sysFullscreen"
        :segment-info="sysSegmentInfo"
        :bg-preview="sysSegmentBgPreview"
        :segment-meta="sysSegmentMeta"
        :road-info="sysRoadInfo"
        :fork-options="sysForkOptions"
        :fork-statuses="sysForkStatuses"
        :prev-seg="sysPrevSeg"
        :segment-level="currentLevelName"
        :seg-list="sysSegList"
        :seg-list-loading="sysSegListLoading"
        :cache-max="sysSegCacheMax"
        :segment-map-mode="sysSegmentMapMode"
        :segment-bg-mode="sysSegmentBgMode"
        :segment-safe-zone="sysSegmentSafeZone"
        :segment-source-info="sysSegmentSourceInfo"
        :segment-gen-state="sysSegGenState"
        :veh-vehicles="sysVehicles"
        :veh-blueprints="sysBlueprints"
        :veh-bp-pool="sysBpPool"
        :veh-bp-pool-status="sysBpPoolStatus"
        :veh-bp-pool-error="sysBpPoolError"
        :veh-squad="sysSquad"
        :veh-members="sysSquadMembers"
        :veh-user-items="sysUserItemsSimple"
        :veh-gold="sysGold"
        :veh-user-level="sysUserLevel"
        :veh-ride="sysRide"
        :veh-item-meta="(state.value as any)?.itemMeta || {}"
        :veh-gallery="vehSpriteGallery"
        :veh-sprite-busy-action="vehSpriteBusyAction"
        :veh-sprite-gen="vehSpriteGen"
        :npc-seg-key="sysConvoySegKey"
        :npc-pay-gold="onSysNpcPay"
        :npc-after-save="onSysNpcSaved"
        :npc-summon="onSysNpcSummon"
        :npc-sprite-gallery="npcSpriteGallery"
        :plot-log="sysPlotLog"
        :plot-line="sysPlotLine"
        :plot-current-seg="sysPlotCurrentSeg"
        :plot-members="sysPlotMembers"
        :barrage-log="sysBarrageLog"
        @drag-start="onSysPanelDragStart"
        @sell="onSysSellItem"
        @use-item="onSysUseItem"
        @sort="onSysSort"
        @sort-auto="onSysSortAuto"
        @move-item="onSysMoveItem"
        @edit-item="onSysEditItem"
        @ring-move="onSysRingMove"
        @ring-skill-move="onSysRingSkillMove"
        @shop-refresh="onSysShopRefresh"
        @shop-agent="onSysShopAgent"
        @buy="onSysBuyItem"
        @use-skill="onSysUseSkill"
        @edit-skill="onSysEditSkill"
        @sell-skill="onSysSellSkill"
        @move-skill="onSysMoveSkill"
        @teleport="onSysTeleport"
        @travel="onSysTravel"
        @follow="onSysFollow"
        @summon="onSysSummon"
        @ai-toggle="onSysAIToggle"
        @ai-chain="onSysAIChain"
        @set-flag="onSysSetFlag"
        @del-flag="onSysDelFlag"
        @fire-event="onSysFireEvent"
        @reload-events="onSysReloadEvents"
        @quest-go="questGoToDest"
        @quest-summon-board="onQuestSummonBoard"
        @quest-turnin="onQuestTurnin"
        @quest-accept="onQuestAccept"
        @quest-recover="questRecoverCargo"
        @quest-arrive="onQuestArriveAtDest"
        @quest-abandon="onQuestAbandon"
        @ai-settings-save="onSysAISettingsSave"
        @ai-settings-reset="onSysAISettingsReset"
        @open-appearance="onOpenAppearance"
        @sms-tab-change="onSysSmsTabChange"
        @sms-select="onSysSmsSelect"
        @sms-start-chat="onSysSmsStartChat"
        @sms-send="onSysSmsSend"
        @sms-create-group="onSysSmsCreateGroup"
        @sms-remove="onSysSmsRemove"
        @sms-rename="onSysSmsRename"
        @toggle-fullscreen="onSysToggleFullscreen"
        @seg-regen="onSysSegRegen"
        @seg-regen-map="onSysSegRegenMap"
        :dungeon-list="sysDungeonList"
        :dungeon-places="sysDungeonPlaces"
        :dungeon-spaces="sysDungeonSpaces"
        :dungeon-presets="sysDungeonPresets"
        :dungeon-loading="sysDungeonLoading"
        :dungeon-slot-max="sysDungeonSlotMax"
        :dungeon-archive-max="sysDungeonArchiveMax"
        :dungeon-gen-mode="sysDungeonGenMode"
        :dungeon-count-mode="sysDungeonCountMode"
        :dungeon-in="sysDungeonIn"
        :dungeon-title="sysDungeonTitle"
        :dungeon-is-space="!!dungeonHud?.isSpace"
        :dungeon-invite-candidates="dungeonInviteCandidatesAll"
        :dungeon-invite-panel-key="dungeonInvitePanelKey"
        @dungeon-load-list="onSysDungeonLoadList"
        @dungeon-enter="onSysDungeonEnter"
        @dungeon-enter-space="onSysVehEnterSpace"
        @dungeon-open-gen="onSysDungeonOpenGen"
        @dungeon-invite="dungeonInviteOpen = true"
        @dungeon-exit="onSysDungeonExit"
        @dungeon-lock="onSysDungeonLock"
        @dungeon-edit="onSysDungeonEdit"
        @dungeon-enter-key="onSysDungeonEnterKey"
        @dungeon-invite-space="onSysInviteSpace"
        @dungeon-invite-space-role="onSysInviteSpaceRole"
        @dungeon-regen="onSysDungeonRegen"
        @dungeon-delete="onSysDungeonDelete"
        @dungeon-slot-max="onSysDungeonSlotMax"
        @dungeon-archive-max="onSysDungeonArchiveMax"
        @dungeon-gen-mode="onSysDungeonGenMode"
        @dungeon-count-mode="onSysDungeonCountMode"
        @seg-load-list="onSysSegLoadList"
        @seg-regen-fork="onSysForkRegen"
        @seg-cache-max="onSysSegCacheMax"
        @seg-map-mode="onSysSegMapMode"
        @seg-bg-mode="onSysSegBgMode"
        @seg-safe-zone="onSysSegSafeZone"
        @npc-gen-sprite="onSysNpcGenSprite"
        @npc-del="onSysNpcDel"
        @veh-enter-space="onSysVehEnterSpace"
        @veh-summon="onSysVehSummon"
        @veh-desummon="onSysVehDesummon"
        @veh-sell="onSysVehSell"
        @veh-gift="onSysVehGift"
        @veh-upgrade="onSysVehUpgrade"
        @veh-reroll="onSysVehReroll"
        @veh-reforge="onSysVehReforge"
        @veh-reforge-bind-preset="onVehReforgeBindPreset"
        @veh-reforge-bind-gallery="onVehReforgeBindGallery"
        @veh-reforge-upload-bind="onVehReforgeUploadBind"
        @veh-reforge-generate="onVehReforgeGenerate"
        @veh-reforge-generate-program="onVehReforgeGenerateProgram"
        @veh-reforge-delete="onVehReforgeDelete"
        @veh-reforge-clear="onVehReforgeClear"
        @veh-reforge-flip="onVehReforgeFlip"
        @veh-store-item="onSysVehStoreItem"
        @veh-take-item="onSysVehTakeItem"
        @veh-set-driver="onSysVehSetDriver"
        @veh-set-passengers="onSysVehSetPassengers"
        @veh-craft="onSysVehCraft"
        @veh-buy-blueprint="onSysVehBuyBlueprint"
        @veh-edit-blueprint="onSysVehEditBlueprint"
        @veh-craft-blueprint="onSysVehCraftBlueprint"
        @veh-gen-pool="onSysVehGenPool"
        @veh-craft-pool="onSysVehCraftPool"
        @veh-sell-blueprint="onSysVehSellBlueprint"
        @veh-regen-blueprint="onSysVehRegenBlueprint"
        @veh-bp-gen-image="onSysVehGenBpImage"
        :veh-bp-img-busy-id="imgBusyId"
        @veh-set-leader="onSysVehSetLeader"
        @veh-kick="onSysVehKick"
        @veh-member-op="onSysVehMemberOp"
        @veh-edit-item="onVehEditItem"
        @plot-send="onSysPlotSend"
        @plot-open-box="openPlotBox"
        @close="() => { sysFullscreen = false; showSystemPanel = false; }"
      />

    </div>

    <!-- ★ 剧情副本弹窗（副本入场剧情 / 台词 / 心结点三选项）——**独立浮层**：
         必须在系统面板关闭时也能弹出（副本入场时系统面板通常没开）。 -->
    <DungeonStoryModal
      v-if="dungeonStoryOpen"
      :title="dungeonHud?.title"
      :desc="dungeonHud?.desc"
      :log="dungeonStoryLog"
      :choice="dungeonChoice"
      @choose="onDungeonChoose"
      @close="closeDungeonStory()"
    />
    <!-- ★ 诡异副本结算面板（评级 / 文案 / 奖励 / 差一步）——独立浮层，同上 -->
    <DungeonResultModal
      v-if="dungeonResultOpen && dungeonResult"
      :result="dungeonResult"
      :title="dungeonResult?.title"
      :truths-total="dungeonResult?.stats?.truthsTotal"
      @close="closeDungeonResult()"
    />

    <!-- 实体形象弹窗 -->
    <AppearanceModal
      v-if="showAppearanceModal"
      :open="showAppearanceModal"
      :target-id="appearanceTarget"
      :targets="appearanceTargets"
      :gallery="appearanceGallery"
      :binds="appearanceBinds"
      :gen="appearanceGen"
      :busy-action="pendingSys.startsWith('sys_sprite_') ? pendingSys : ''"
      @close="showAppearanceModal = false"
      @pick-target="onAppearancePickTarget"
      @bind="onAppearanceBind"
      @unbind="onAppearanceUnbind"
      @generate="onAppearanceGenerate"
      @delete="onAppearanceDelete"
      @clear="onAppearanceClear"
      @flip="onAppearanceFlip"
      @upload-bind="onAppearanceUploadBind"
    />

    <!-- ★ 副本实体的「实体形象面板」（2026-12-17）：pickMode 模式 → 选图不绑角色，
         由 App.vue 写回 spec.weird.*.sprite；图库用**实体侧**来源（npc_ai/npc_program）。 -->
    <AppearanceModal
      v-if="dungeonAppearanceOpen"
      :open="dungeonAppearanceOpen"
      :pick-mode="true"
      :target-id="dungeonAppearanceTarget?.id || ''"
      :targets="dungeonAppearanceTargets"
      :gallery="dungeonSpriteGallery"
      :binds="{}"
      :gen="appearanceGen"
      :gen-source="'npc_ai'"
      :gen-use="'dungeon'"
      :busy-action="pendingSys.startsWith('sys_sprite_') ? pendingSys : ''"
      @close="dungeonAppearanceOpen = false"
      @pick-image="onDungeonAppearancePick"
      @generate="onAppearanceGenerate"
      @delete="onDungeonAppearanceDelete"
      @clear="onDungeonAppearanceClear"
      @flip="onAppearanceFlip"
    />

    <!-- ★ V2 行为链面板（ai托管V2.md）：角色行为计划 + 历史的可视化编辑 -->
    <BehaviorChainPanel
      :open="showBehaviorChain"
      :entity-id="behaviorChainEntityId"
      :entity-name="behaviorChainEntityName"
      :managed="behaviorChainManaged"
      :game-state="state"
      :npc-options="sysSmsContacts"
      @close="showBehaviorChain = false"
    />

    <!-- ★ 事件系统确认对话框（2026-12-30 挂到模板根：原来在 playing 分支里，选人/结算阶段触发确认（删副本/卖车）会「置了状态却无框」并静默拒绝后续确认） -->
    <div v-if="evConfirm" class="ev-confirm-overlay" @click.self="evConfirmClose(false)">
      <div class="ev-confirm">
        <div class="ev-confirm__title">{{ evConfirm.title }}</div>
        <div v-if="evConfirm.detail" class="ev-confirm__detail">{{ evConfirm.detail }}</div>
        <div class="ev-confirm__btns">
          <button class="ev-confirm__cancel" @click="evConfirmClose(false)">{{ evConfirm.cancelText }}</button>
          <button class="ev-confirm__ok" @click="evConfirmClose(true)">{{ evConfirm.confirmText }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
/* ============================================================
   Rotten-Soup 风格暗色 roguelike 主题
   ============================================================ */
* {
  box-sizing: border-box;
}

html, body, #app {
  height: 100%;
  margin: 0;
}

body {
  font-family: system-ui, -apple-system, "Microsoft YaHei", "PingFang SC", sans-serif;
  background: var(--cd-bg-deep);
  color: var(--cd-text);
  -webkit-font-smoothing: antialiased;
  user-select: none;
}

.fs {
  height: 100%;
  width: 100%;
  position: relative;
  overflow: hidden;
  background: var(--cd-bg-deep);
}

/* 系统按钮 + 面板 */
.sys-btn {
  position: fixed;
  z-index: 9998;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--cd-panel);
  border: 1px solid var(--cd-border-strong);
  color: var(--cd-gold-hi);
  font-size: 20px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--cd-shadow);
  touch-action: none;
  user-select: none;
  transition: transform 0.1s;
}
.sys-btn:hover {
  background: var(--cd-panel-2);
  transform: scale(1.05);
}
.sys-btn:active {  transform: scale(0.95);
}
/* ★ 可拖动的邀请浮层（2026-12-17）：固定定位 + 可拖动，避开小地图遮挡 */
.dungeonInvite {
  position: fixed;
  z-index: 2600;
  user-select: none;
}
.dungeonInvite__btn {
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 4px;
  border: 1px solid rgba(159, 196, 255, 0.45);
  background: rgba(20, 30, 48, 0.92);
  color: #cfe3ff;
  cursor: grab;
  white-space: nowrap;
}
.dungeonInvite__btn:active { cursor: grabbing; }
.dungeonInvite__btn--on { background: rgba(90, 155, 255, 0.32); }
.dungeonInvite__list {
  position: absolute;
  left: 0;
  top: 100%;
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 120px;
  padding: 4px;
  border-radius: 5px;
  background: rgba(18, 20, 26, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
}
.dungeonInvite__item {
  font-size: 11px;
  text-align: left;
  padding: 3px 8px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
  color: #dfe8f0;
  cursor: pointer;
  white-space: nowrap;
}
.dungeonInvite__item:hover { background: rgba(255, 255, 255, 0.14); }

/* ★ 通信未读角标 —— 红色只留在这里（描边避免和 ⚙ 叠在一起看不清） */
.sys-btn__badge {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: #e04a4a;
  color: #fff;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
  box-shadow: 0 0 0 2px rgba(30, 31, 31, 0.92);
  pointer-events: none;
}

.sys-panel {
  position: fixed;
  z-index: 9997;
  width: 80%;
  height: 80%;
  background: var(--cd-panel);
  border: 1px solid var(--cd-border);
  border-radius: 8px;
  box-shadow: var(--cd-shadow-panel);
  display: flex;
  flex-direction: column;
  user-select: none;
  font-family: system-ui, -apple-system, "Microsoft YaHei", "PingFang SC", sans-serif;
}

/* ★ 系统面板自身全屏（2026-11-04）：⛶ 点击后面板 80% 浮窗 → 铺满整个游戏视口。
   内联 left/top 在全屏时由模板条件置空，这里补齐 100% 尺寸并压过基础样式。 */
.sys-panel--fullscreen {
  left: 0 !important;
  top: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  max-width: none;
  max-height: none;
  border: none;
  border-radius: 0;
  z-index: 9998;
}

/* ★ 锻造 / 炼丹 多标签面板 */
.forge-panel {
  position: fixed;
  z-index: 9998;
  width: 420px;
  max-width: 94vw;
  height: 480px;
  max-height: 88vh;
  background: var(--cd-panel);
  border: 1px solid var(--cd-border);
  border-radius: 8px;
  box-shadow: var(--cd-shadow-panel);
  display: flex;
  flex-direction: column;
  user-select: none;
  font-family: system-ui, -apple-system, "Microsoft YaHei", "PingFang SC", sans-serif;
}
.forge-panel__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--cd-border);
  background: var(--cd-panel-2);
  cursor: move;
}
.forge-panel__title { font-size: 14px; font-weight: 700; color: var(--cd-gold-hi); }
.forge-panel__gold { margin-left: auto; color: var(--cd-gold); font-size: 12px; }
.forge-panel__close {
  width: 20px; height: 20px; padding: 0;
  border: 1px solid var(--cd-border-strong); border-radius: 3px;
  background: var(--cd-inset); color: var(--cd-text-2);
  font-size: 12px; cursor: pointer; line-height: 1;
}
.forge-panel__close:hover { color: var(--cd-gold-hi); border-color: var(--cd-gold); }
.forge-panel__body {
  flex: 1 1 auto; min-height: 0;
  padding: 8px 10px;
  display: flex; flex-direction: column;
}

/* 通用：暗色像素边框风格 */
.ui-panel {
  background: var(--cd-panel);
  border: 1px solid var(--cd-border);
  border-radius: 8px;
  color: var(--cd-text);
}

/* ============== 选人阶段 ============== */
.select {
  height: 100%;
  overflow: auto;
  padding: 18px 20px;
  background: var(--cd-bg-deep);
}

.select__head h2 {
  margin: 0 0 6px;
  font-size: 22px;
  color: var(--cd-gold-hi);
  letter-spacing: 1px;
}

.select__head p {
  margin: 0 0 16px;
  font-size: 13px;
  color: var(--cd-text-3);
}

/* ★ 选人数据回填提示（沿用 p 的字号，改色 + 去掉下间距） */
.select__head p.select__restored {
  margin: -8px 0 14px;
  font-size: 12px;
  color: var(--cd-ok);
}

/* ★ 运行环境 + 地图集安装状态条（2026-11-06） */
.env-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 auto 14px;
  padding: 6px 12px;
  border-radius: 4px;
  font-size: 12px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.12);
  max-width: 560px;
}
.env-bar__item { display: inline-flex; align-items: center; gap: 5px; }
.env-bar__item b { color: var(--cd-text); font-weight: 600; }
.env-bar__item i { font-style: normal; color: var(--cd-text-2); }
.env-bar__hint { color: var(--cd-danger); font-size: 11px; }
/* 状态色：ready 绿 / loading 蓝 / miss 橙 / fail 红 */
.env-bar--ready { border-color: rgba(111,159,122,0.45); }
.env-bar--ready .env-bar__item:nth-child(2) i { color: var(--cd-ok); }
.env-bar--loading { border-color: rgba(111,158,203,0.45); }
.env-bar--loading .env-bar__item:nth-child(2) i { color: var(--cd-blue); }
.env-bar--miss { border-color: rgba(201,138,74,0.45); }
.env-bar--miss .env-bar__item:nth-child(2) i { color: var(--cd-warn); }
.env-bar--fail { border-color: rgba(168,81,73,0.45); }

.select__group {
  margin-bottom: 14px;
  background: var(--cd-panel);
  border: 1px solid var(--cd-border);
  border-radius: 8px;
  padding: 10px 12px;
}

.select__group h3 {
  font-size: 14px;
  margin: 0 0 8px;
  color: var(--cd-gold-hi);
  letter-spacing: 1px;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 6px;
  cursor: pointer;
  border: 1px solid var(--cd-border-strong);
  background: var(--cd-panel-2);
  color: var(--cd-text-2);
  font-size: 13px;
  font-weight: 500;
  transition: all 0.15s;
}

.chip:hover {
  background: var(--cd-panel-3);
  border-color: var(--cd-gold-dim);
}

.chip img {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  object-fit: cover;
  image-rendering: pixelated;
}

.chip--on {
  background: var(--cd-gold);
  border-color: var(--cd-gold-hi);
  color: var(--cd-gold-ink);
  font-weight: 700;
}

.chip--danger.chip--on {
  background: var(--cd-danger);
  border-color: #c8736b;
  color: #fff;
}

.hint {
  font-size: 12px;
  color: var(--cd-text-3);
  margin: 6px 0 0;
}

.start {
  display: block;
  width: 100%;
  padding: 13px;
  margin-top: 12px;
  border: 1px solid var(--cd-border-strong);
  border-radius: 8px;
  background: var(--cd-panel-2);
  color: var(--cd-text);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 1px;
  cursor: pointer;
  transition: all 0.15s;
}

.start:hover:not(:disabled) {
  background: var(--cd-panel-3);
  border-color: var(--cd-gold-dim);
  color: var(--cd-gold-hi);
}

.start:active:not(:disabled) {
  transform: translateY(1px);
}

.start:disabled {
  background: var(--cd-panel-2);
  border-color: var(--cd-border);
  color: var(--cd-text-muted);
  cursor: not-allowed;
}

.start__loading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.start__spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(30, 31, 31, 0.3);
  border-top-color: var(--cd-panel);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* ============== 地图加载中遮罩（portal 切图 / 传送跨图 / 开局视觉包接管） ============== */
.map-loading {
  position: absolute;
  inset: 0;
  z-index: 35;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  background: rgba(10, 12, 16, 0.72);
  pointer-events: none; /* 纯视觉遮罩：不挡摇杆/按钮，加载完自动消失 */
}

.map-loading__spinner {
  width: 34px;
  height: 34px;
  border: 3px solid rgba(255, 255, 255, 0.22);
  border-top-color: #7ec8ff;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.map-loading__text {
  color: #cfe3f7;
  font-size: 14px;
  letter-spacing: 2px;
}

/* ============== 上传地图按钮 ============== */
.map_upload {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  margin-top: 10px;
  padding: 12px 14px;
  border: 1px solid var(--cd-border);
  border-radius: 8px;
  background: var(--cd-panel-2);
  color: var(--cd-text-2);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: all 0.18s ease;
  box-shadow: var(--cd-shadow);
}
.map_upload:hover:not(:disabled) {
  background: var(--cd-panel-3);
  border-color: var(--cd-border-strong);
}
.map_upload:active:not(:disabled) {
  transform: translateY(1px);
}
.map_upload:disabled {
  cursor: progress;
  opacity: 0.85;
}
.map_upload--ok {
  border-color: rgba(111,159,122,0.45);
  background: var(--cd-panel-2);
}
.map_upload--ok:hover:not(:disabled) {
  border-color: rgba(111,159,122,0.6);
  background: var(--cd-panel-3);
}
.map_upload__icon {
  font-size: 22px;
  line-height: 1;
  flex-shrink: 0;
}
.map_upload__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.map_upload__text strong {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.5px;
  color: var(--cd-text);
}
.map_upload__text small {
  font-size: 11px;
  color: var(--cd-text-3);
  letter-spacing: 0.2px;
}
.map_upload__idle strong { color: var(--cd-text); }
.map_upload__success strong { color: var(--cd-ok); }
.map_upload__loading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--cd-text);
}
.map_upload__spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--cd-border-strong);
  border-top-color: var(--cd-gold-hi);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

/* ============== 战斗阶段 ============== */
.play {
  position: absolute;
  inset: 0;
  background: #0a0a0a;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

/* 🔄 旋转 wrapper：居中 + 可选 90° 旋转 */
.stage-rotate {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;            /* 旋转后超出部分裁掉，绝不显示黑边 */
  cursor: pointer;             /* ★ 手指光标（画布外一圈也保持"可点击走路"的暗示） */
}


.stage-rotate--on {
  transform: rotate(90deg);
  /* 旋转 90° 后，原本"宽度"变成"高度"——再 transform-origin: center */
}
/* ★ 任务目的地「到达」浮动按钮（DOM 覆盖在 canvas 上，位置由 render() 每帧同步） */
.quest-arrive-fab {
  position: absolute;
  transform: translate(-50%, -120%);   /* 锚在目的地图标上方 */
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  border: 1px solid rgba(184,146,95,0.65);
  border-radius: 999px;
  background: var(--cd-panel-2);
  box-shadow: var(--cd-shadow);
  color: var(--cd-gold-hi);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  animation: qafab-in 0.18s ease-out;
  transition: opacity 0.12s linear;
}
.quest-arrive-fab:active { transform: translate(-50%, -120%) scale(0.96); }
.quest-arrive-fab__icon { font-size: 13px; }
.quest-arrive-fab__txt { letter-spacing: 0.5px; }
@keyframes qafab-in {
  from { opacity: 0; transform: translate(-50%, -110%) scale(0.85); }
  to   { opacity: 1; transform: translate(-50%, -120%) scale(1); }
}
.stage {
  display: block;
  background: #0a0a0a;
  image-rendering: pixelated;
  image-rendering: crisp-edges;
  /* ★ 手指光标：画布本身就是"点击地面走路"的操作面（HUD 按钮各自是 pointer） */
  cursor: pointer;
  touch-action: manipulation;
}

/* ★ fix④：取消勾选「像素风」后，画布交给浏览器做平滑插值（界面立刻变清晰） */
.stage--smooth {
  image-rendering: auto;
  image-rendering: smooth;
  image-rendering: -webkit-optimize-contrast;
}

/* ★ fix④：像素风复选框（HUD 的「退出」按钮旁） */
.pixel-toggle {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  margin-left: 1px;
  padding: 3px 3px;
  font-size: 7px;
  line-height: 1.2;
  color: #e8e2d0;
  background: rgba(0, 0, 0, 0.42);
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 4px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.pixel-toggle input {
  width: 22px;
  height: 22px;
  margin: 0;
  accent-color: #8ce07a;
  cursor: pointer;
}
.pixel-toggle:active { transform: scale(0.97); }

/* ★ fix③：开始游戏的等待/超时提示 */
.start-hint {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: #f0c674;
  text-align: center;
}

/* ★ fix⑤/⑥：右侧信息列（迷你小地图 + 坐标），位于 zoom-ctrl 下方 */
.right-col {
  position: absolute;
  right: 8px;
  top: 121px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  pointer-events: none;
}
/* 短屏（手机横屏）缩放，保证小地图 + 坐标不会被裁掉 */
@media (max-height: 460px) {
  .right-col { transform: scale(0.78); transform-origin: top right; }
}
@media (max-height: 380px) {
  .right-col { transform: scale(0.68); transform-origin: top right; }
}
.minimap {
  width: 150px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.45);
  overflow: hidden;
}
.minimap__cv {
  display: block;
  width: 100%;      /* 纵横比由 canvas 属性决定（缩略图按地图比例 / 雷达正方形） */
  height: auto;
}
.minimap__legend {
  display: flex;
  justify-content: space-around;
  padding: 2px 0 3px;
  font-size: 6px;
  color: #cfd6c4;
}
.lg::before {
  content: "";
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 3px;
  border-radius: 50%;
  vertical-align: middle;
}
.lg--me::before { background: #8ce07a; }
.lg--ally::before { background: #5b9bff; }
.lg--enemy::before { background: #ff5b5b; }
/* ★ 路段进度条：走满进下一段（替代 fs 旧地图「区域」语义） */
.minimap__segbar {
  position: relative;
  height: 10px;
  margin: 0 2px 2px;
  background: rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 2px;
  overflow: hidden;
}
.minimap__segbar-fill {
  height: 100%;
  background: linear-gradient(90deg, #5b9bff, #8ce07a);
  transition: width 0.2s linear;
}
.minimap__segbar-txt {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 6px;
  letter-spacing: 0.5px;
  color: #fff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
  white-space: nowrap;
}
.coord-box {
  min-width: 69px;
  padding: 4px 8px;
  font-size: 6px;
  line-height: 1.2;
  color: #e8e2d0;
  background: rgba(0, 0, 0, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 6px;
}
.coord-box__row b {
  color: var(--cd-gold-hi);
  font-variant-numeric: tabular-nums;
}
.coord-box__sub {
  font-size: 6px;
  color: #a9b39c;
}

/* HUD */
.hud {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 0px 2px;
  background: var(--cd-panel)0d;
  border-bottom: 1px solid var(--cd-panel)0d;
  color: #ececec;
  font-size: 12px;
  line-height: 11px;
}

.hud__left {
  min-width: 8rem;
  position: relative;   /* 延迟/积压浮层的定位基准（血条正后方） */
}

/* 延迟 + 积压：**浮层**（overlay）——贴血条右缘悬浮，不占布局空间。
   ★ v0.7.35 修「提前挤兑」：上一版预留 118px 固定竖带 = 没堵时也白占一块地，
   且徽标宽时把「退出」等按钮推远（用户报「浪费空间/提前挤兑」）。
   现在：position:absolute 不占布局 → 后面的按钮位置完全不受影响；
   出现时浮在原 UI 之上（半透明黑底胶囊保证可读），消失时场地自动干净。 */
.hud__stat {
  position: absolute;
  top: 1px;              /* 与 HP 条同一行；★这一行右侧整条都是空地 */
  left: 138px;            /* 血条(8rem+边框≈132px)正后方 */
  display: flex;
  flex-direction: row;    /* ★横排：第二行(y27起)有退出等按钮，纵向延伸会盖住它们 → 单行横向 */
  gap: 6px;
  align-items: flex-start;
  pointer-events: none;   /* 容器不挡点击；胶囊本体单独开 */
  z-index: 3;
  white-space: nowrap;    /* 不换行：这一行往右全是空地，横向随便延伸 */
}
.hud__stat .hud__lat,
.hud__stat .hud__rt {
  pointer-events: auto;
  background: rgba(10, 12, 18, 0.72);   /* 半透明黑底胶囊：浮在按钮上也清晰 */
  border-radius: 3px;
  padding: 0 5px;
  line-height: 15px;
}

.hp {
  width: 8rem;
  height: 9px;
  border: 2px solid var(--cd-border-strong);
  background: #1e0e0e;
  position: relative;
  overflow: hidden;
}

.hp__bar {
  height: 100%;
  background: linear-gradient(180deg, #6ee06e 0%, #2fa85a 100%);
  transition: width 0.2s;
}

.lv-hud {
  font-size: 12px;
  font-weight: 700;
  color: #f5c542;
  margin-bottom: 1px;
  text-shadow: 1px 1px 2px #000;
}

.mp {
  width: 8rem;
  height: 8px;
  border: 2px solid var(--cd-border-strong);
  background: #0e0e1e;
  position: relative;
  overflow: hidden;
  margin-top: 1px;
}

.mp__bar {
  height: 100%;
  background: linear-gradient(180deg, #5eb5ff 0%, #1a5fa8 100%);
  transition: width 0.2s;
}

.exp {
  width: 8rem;
  height: 6px;
  border: 1px solid var(--cd-border-strong);
  background: #1e1e0e;
  position: relative;
  overflow: hidden;
  margin-top: 1px;
}

.exp__bar {
  height: 100%;
  background: linear-gradient(180deg, #f5c542 0%, #a87820 100%);
  transition: width 0.2s;
}

.hud__txt {
  font-size: 11px;
  color: #ececec;
  margin-top: 1px;
  font-weight: 600;
  /* ★ 数值最大显示宽度（超出省略号）：fmtHudNum 已缩写，这是最后防线 */
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: default;
}

/* ★ 网络延迟（血条旁）：绿=顺畅 黄=偏慢 红=卡 */
.hud__lat {
  margin-left: 8px;
  font-size: 10px;
  font-weight: 700;
  opacity: 0.92;
  white-space: nowrap;
}
.hud__lat--good { color: #7fe08a; }
.hud__lat--warn { color: var(--cd-gold-hi); }
.hud__lat--bad { color: #ff7a6a; }
.hud__lat--none { color: #8fa0b0; opacity: 0.6; }

/* ★ 动作积压徽标（延迟右侧） */
.hud__rt {
  margin-left: 5px;
  font-size: 9px;
  font-weight: 700;
  white-space: nowrap;
  opacity: 0.95;
}
.hud__rt--mild { color: var(--cd-gold-hi); }
.hud__rt--warn { color: #ffa64d; }
.hud__rt--bad { color: #ff7a6a; }

.hud__mid {
  display: flex;
  gap: 1px;
  font-size: 12px;
  color: #d0d0d0;
  flex: 1;
  align-items: center;
  flex-wrap: wrap;
  position: absolute;
  top:113px;
  left: 0px;
}

.hud__mid > span {
  padding: 2px 8px;
  background: var(--cd-panel-2);
  border: 1px solid var(--cd-border-strong);
  border-radius: 2px;
}

.hud__map {
  color: var(--cd-gold-hi) !important;
  font-weight: 600;
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-color: var(--cd-gold-dim) !important;
}

/* ★ 副本 HUD（2026-12-14 M3b）：副本名徽章 + 邀请下拉 */
.hud__dungeon {
  color: #c8f0c8 !important;
  font-weight: 600;
  max-width: 9rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-color: #4a9e5a !important;
}
.dungeon-bubble {
  position: absolute;
  left: 50%;
  bottom: 12%;
  transform: translateX(-50%);
  max-width: 70%;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid rgba(184,146,95,0.28);
  background: rgba(16, 18, 24, 0.92);
  color: #e8eef5;
  font-size: 13px;
  line-height: 1.6;
  z-index: 40;
  cursor: pointer;
}
.dungeon-bubble__who {
  color: var(--cd-gold-hi);
  margin-right: 8px;
  font-weight: 600;
}
.hud__weather {
  color: #bcd8ef !important;
  font-weight: 600;
  border-color: #4a7fa5 !important;
}
.hud__rules {
  color: #ffb3b3 !important;
  font-weight: 600;
  border-color: #c0392b !important;
  max-width: 14rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* ★ 诡异副本：真相进度 + 阶段（2026-12-15） */
.hud__weird {
  color: #e2b6ff !important;
  font-weight: 600;
  border-color: #7d4bbf !important;
  max-width: 12rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hud__phase {
  font-style: normal;
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(125, 75, 191, 0.4);
  color: #f0d8ff;
  font-size: 10px;
}
.hud__invite {
  font-size: 11px;
  padding: 2px 4px;
  border-radius: 4px;
  border: 1px solid rgba(90, 155, 255, 0.6);
  background: rgba(30, 50, 80, 0.8);
  color: #cfe3ff;
  max-width: 8rem;
}

.hud__diff {
  color: #ff9e9e !important;
  font-weight: 600;
  border-color: #c0392b !important;
}

.btn--exit {
  border: 2px solid #c0392b;
  border-radius: 0;
  padding: 2px 6px;
  cursor: pointer;
  background: #c0392b;
  color: #fff;
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 1px;
  text-transform: uppercase;
  box-shadow: 0 2px 0 #6a1f1f;
}

.btn--exit:active {
  transform: translateY(2px);
  box-shadow: 0 0 0 #6a1f1f;
}

/* ★ HUD 的「📖 剧情」按钮（2026-12-15）：剧情弹窗关掉后的回入口 */
.btn--story {
  border: 2px solid #ffd479;
  border-radius: 0;
  padding: 2px 6px;
  cursor: pointer;
  background: rgba(60, 42, 16, 0.9);
  color: #ffe9b0;
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 1px;
  box-shadow: 0 2px 0 #6a4f18;
}
/* 心结点还没答：跳动的红光（不答 → 结局直接掉档） */
.btn--story-pending {
  border-color: #ff6b6b;
  background: rgba(90, 20, 20, 0.92);
  color: #ffd7d7;
  box-shadow: 0 2px 0 #6a1f1f;
  animation: storyPulse 1.2s ease-in-out infinite;
}
@keyframes storyPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
.btn--story:active {
  transform: translateY(2px);
  box-shadow: none;
}

/* ★ HUD 级提示条（睡眠恢复 / 关键结果）：居中偏上，暖金高亮，点击关闭 */
.hud-toast {
  position: fixed;
  top: 14%;
  left: 50%;
  transform: translateX(-50%);
  /* ★ 必须在所有面板之上（.forge-panel=9998），
     否则「材料不足」这类飘字会被面板盖住 → 玩家看不到任何提示 */
  z-index: 10001;
  max-width: 78%;
  padding: 8px 16px;
  border: 2px solid #ffd479;
  background: linear-gradient(180deg, rgba(60, 42, 16, 0.96), rgba(38, 26, 8, 0.96));
  color: #ffe9b0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 1px;
  text-align: center;
  text-shadow: 0 1px 0 #4a330f;
  box-shadow: 0 0 0 2px #6a4a12, 0 6px 18px rgba(0, 0, 0, 0.55);
  cursor: pointer;
  animation: toastIn 0.28s ease-out;
  pointer-events: auto;
}

@keyframes toastIn {
  from { opacity: 0; transform: translate(-50%, -10px); }
  to { opacity: 1; transform: translate(-50%, 0); }
}

/* ★ 事件系统确认对话框（采集/交互确认）
   ★ z-index 必须是**最高层**：锻造/炼丹面板(.forge-panel) 是 9998，
     而升级/打造/溶解都会先关面板再弹确认框 —— 若弹窗层级低于面板，
     弹窗会被面板盖住，玩家看到的就是「点了升级只有面板关闭，没有任何反应」。
     统一提到 10000+ 这一档，保证任何面板都压不住模态弹窗。 */
.ev-confirm-overlay {
  position: fixed;
  inset: 0;
  z-index: 10000;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto;
}
.ev-confirm {
  min-width: 240px;
  max-width: 80%;
  padding: 14px 18px;
  background: linear-gradient(180deg, #2a2018, #1a1410);
  border: 2px solid var(--cd-gold-dim);
  border-radius: 4px;
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.7);
  color: #f4e8c0;
  font-size: 13px;
  line-height: 1.5;
}
.ev-confirm__title {
  font-size: 14px;
  font-weight: 700;
  color: var(--cd-gold-hi);
  margin-bottom: 6px;
}
/* ★ 载具（2026-12-07）：乘坐/驾驶常驻条（右下小条，不挡操作） */
.veh-ridebar {
  position: absolute;
  right: 12px;
  bottom: 86px;
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: rgba(20, 16, 10, 0.82);
  border: 1px solid var(--cd-gold-dim);
  border-radius: 8px;
  pointer-events: auto;
  /* ★ 2026-12-12 可拖动：按住拖走（touch-action:none 防移动端滚动抢手势），光标提示 */
  cursor: move;
  touch-action: none;
  user-select: none;
}
/* 拖动过：改用 left/top 定位（right/bottom 失效，否则两套定位打架） */
.veh-ridebar--moved { right: auto; bottom: auto; }
.veh-ridebar__t { color: var(--cd-gold-hi); font-size: 12px; }
.ev-confirm__detail {
  font-size: 12px;
  color: #c8b888;
  margin-bottom: 10px;
}
.ev-confirm__btns {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 8px;
}
.ev-confirm__ok,
.ev-confirm__cancel {
  padding: 4px 14px;
  border: 1px solid #6a5a3a;
  border-radius: 3px;
  background: #1a1610;
  color: #c8b888;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ev-confirm__ok {
  background: var(--cd-gold-dim);
  color: #1a1410;
  border-color: var(--cd-gold-dim);
  font-weight: 600;
}
.ev-confirm__ok:hover { background: #e8b95e; }
.ev-confirm__cancel:hover { color: var(--cd-gold-hi); border-color: var(--cd-gold-dim); }

/* ★ 结果弹窗（购买/打造/升级/溶解）：比确认框更醒目，详情保留换行 */
.ev-notice {
  min-width: 260px;
  max-width: 86%;
  border-width: 2px;
  border-color: #ffd479;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.8), 0 0 0 1px rgba(255, 212, 121, 0.25) inset;
  animation: ev-notice-in 0.16s ease-out;
}
@keyframes ev-notice-in {
  from { transform: translateY(6px) scale(0.97); opacity: 0; }
  to { transform: translateY(0) scale(1); opacity: 1; }
}
.ev-notice__title {
  font-size: 15px;
  letter-spacing: 0.5px;
}
.ev-notice__detail {
  font-size: 12.5px;
  color: #ddd0a8;
  line-height: 1.7;
  white-space: pre-wrap;
  margin-bottom: 4px;
}

/* ★ 事件系统多选面板（锻造/炼丹功能菜单） */
.ev-confirm--wide {
  min-width: 320px;
  max-width: 92%;
}
.ev-select__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0;
  max-height: 52vh;
  overflow-y: auto;
}
.ev-select__item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #6a5a3a;
  border-radius: 3px;
  background: #1a1610;
  color: #c8b888;
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.ev-select__item:hover {
  border-color: var(--cd-gold-dim);
  background: #241d12;
  color: var(--cd-gold-hi);
}
.ev-select__label {
  font-size: 13px;
  font-weight: 600;
}
.ev-select__desc {
  font-size: 11px;
  color: #9a8c68;
}

/* ★ 事件系统文本输入 */
.ev-prompt__input {
  width: 100%;
  box-sizing: border-box;
  margin: 8px 0;
  padding: 7px 10px;
  border: 1px solid #6a5a3a;
  border-radius: 3px;
  background: #14110c;
  color: #f4e8c0;
  font-family: inherit;
  font-size: 13px;
  outline: none;
}
.ev-prompt__input:focus {
  border-color: var(--cd-gold-dim);
}

/* ★ game.md 床碰撞：睡眠按钮（靠近床铺出现，像素风与退出按钮同族、暖色区分） */
.btn--sleep {
  border: 2px solid #8a5a2a;
  border-radius: 0;
  padding: 2px 6px;
  cursor: pointer;
  background: #b07a3e;
  color: #fff;
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 1px;
  box-shadow: 0 2px 0 #5a3a18;
  animation: sleepPulse 1.2s ease-in-out infinite;
}

.btn--sleep:active {
  transform: translateY(2px);
  box-shadow: 0 0 0 #5a3a18;
}

@keyframes sleepPulse {
  0%, 100% { filter: brightness(1); }
  50% { filter: brightness(1.25); }
}

/* ★ game.md 对话功能：聊天按钮（靠近角色时出现，蓝色调与睡眠按钮区分） */
.btn--chat {
  border: 2px solid #2a5a8a;
  border-radius: 0;
  padding: 2px 6px;
  cursor: pointer;
  background: #3a7abf;
  color: #fff;
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 1px;
  box-shadow: 0 2px 0 #1a3a5a;
  animation: chatPulse 1.5s ease-in-out infinite;
}
.btn--chat:active {
  transform: translateY(2px);
  box-shadow: 0 0 0 #1a3a5a;
}
@keyframes chatPulse {
  0%, 100% { filter: brightness(1); }
  50% { filter: brightness(1.2); }
}

/* ★ 靠近弹交互按钮（锻造/炼丹/对打）——金色调，比聊天按钮更醒目 */
.btn--action {
  border: 2px solid #8a6a20;
  border-radius: 0;
  padding: 2px 8px;
  cursor: pointer;
  background: var(--cd-gold-dim);
  color: #1a1410;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 1px;
  box-shadow: 0 2px 0 #6a4f14;
  animation: actionPulse 1.2s ease-in-out infinite;
}
.btn--action:active {
  transform: translateY(2px);
  box-shadow: 0 0 0 #6a4f14;
}
@keyframes actionPulse {
  0%, 100% { filter: brightness(1); }
  50% { filter: brightness(1.25); }
}

/* ★ 任务板：靠近任务板出的「任务」按钮 */
.btn--quest {
  border: 2px solid #5a4a1a;
  border-radius: 0;
  padding: 2px 6px;
  cursor: pointer;
  background: #8a6520;
  color: #ffe8bd;
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 1px;
  box-shadow: 0 2px 0 #3a2a0a;
}
.btn--quest:active {
  transform: translateY(2px);
  box-shadow: 0 0 0 #3a2a0a;
}
/* ★ 招募按钮「还没走近」态：灰化 + 半透明，提示还差多少米 */
.btn--ghosted {
  opacity: 0.72;
  filter: grayscale(0.55);
  box-shadow: 0 2px 0 #3a2a0a;
}

/* ★ 任务板面板 */
.quest-panel {
  position: fixed;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9997;
  width: min(520px, 94vw);
  max-height: 52vh;
  background: rgba(18, 20, 26, 0.97);
  border: 2px solid #8a6520;
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.6);
}
.quest-panel__header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(138, 101, 32, 0.28);
}
.quest-panel__title { font-size: 12px; color: #ffe8bd; font-weight: 700; flex: 1 1 auto; }
.quest-panel__close {
  background: transparent; border: none; color: #cfd8e3; font-size: 14px; cursor: pointer; line-height: 1;
}
.quest-panel__body { padding: 6px 8px 8px; overflow-y: auto; }

/* ★ game.md 对话功能：聊天面板 */
.chat-panel {
  position: fixed;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9996;
  width: min(480px, 94vw);
  max-height: 42vh;
  background: rgba(18, 20, 26, 0.96);
  border: 2px solid #3a5a8a;
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.7);
  font-size: 12px;
}
.chat-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  background: rgba(30, 50, 80, 0.7);
  border-bottom: 1px solid #2a4a7a;
  flex-shrink: 0;
}
.chat-panel__title { font-size: 11px; color: #9ac8ff; font-weight: 700; }
.chat-panel__error {
  margin: 4px 8px;
  padding: 6px 10px;
  background: rgba(255, 60, 60, 0.15);
  border: 1px solid rgba(255, 60, 60, 0.5);
  border-radius: 6px;
  color: #ff6b6b;
  font-size: 11px;
  line-height: 1.4;
  text-align: center;
}
.chat-panel__trade {
  background: transparent;
  border: 0;
  color: var(--cd-gold-dim);
  cursor: pointer;
  font-size: 16px;
  margin-right: 6px;
}
.chat-panel__fs {
  background: transparent;
  border: 0;
  color: #9aa0a6;
  cursor: pointer;
  font-size: 15px;
  margin-right: 6px;
}
.chat-panel__fs:hover { color: var(--cd-gold-hi); }
/* ★ 聊天面板自身全屏（2026-12-02，同系统面板 ⛶ 语义）：铺满游戏视口 */
.chat-panel--fullscreen {
  left: 0 !important;
  bottom: 0 !important;
  transform: none !important;
  width: 100vw !important;
  height: 100vh !important;
  max-height: none;
  border: none;
  border-radius: 0;
  z-index: 9997;
}
.chat-panel--fullscreen .chat-panel__msgs {
  flex: 1;
  max-height: none;
}
.chat-panel__close {
  background: none; border: none; color: #7a9abf; font-size: 14px; cursor: pointer; padding: 0 4px;
}
.chat-panel__msgs {
  flex: 1;
  overflow-y: auto;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 80px;
  max-height: 22vh;
}
.chat-msg { display: flex; flex-direction: column; gap: 1px; }
.chat-msg--npc { align-items: flex-start; }
.chat-msg--mine { align-items: flex-end; }
.chat-msg--loading { opacity: 0.6; }
.chat-msg__speaker { font-size: 10px; font-weight: 700; color: #7ab8ff; }
.chat-msg--mine .chat-msg__speaker { color: #8adb8a; }
.chat-msg__text {
  margin: 0;
  padding: 4px 8px;
  border-radius: 4px;
  background: rgba(40, 60, 100, 0.5);
  color: #dceeff;
  max-width: 80%;
  line-height: 1.4;
}
.chat-msg--mine .chat-msg__text {
  background: rgba(30, 70, 40, 0.6);
  color: #c8f0c8;
}
.chat-msg__loading-dot { color: #7a9abf; font-style: italic; }
/* ★ 对话功能：agent 调用失败时的红色错误消息 */
.chat-msg--error .chat-msg__text {
  background: rgba(100, 20, 20, 0.7);
  border: 1px solid rgba(255, 80, 80, 0.4);
  color: #ff9999;
  border-radius: 4px;
  padding: 6px 10px;
  font-size: 12px;
}
.chat-msg--error .chat-msg__speaker { color: #ff6666; }

.chat-panel__input-row {
  display: flex;
  gap: 4px;
  padding: 6px 8px;
  border-top: 1px solid #2a4a7a;
  flex-shrink: 0;
}
.chat-panel__input {
  flex: 1;
  background: rgba(30, 40, 60, 0.8);
  border: 1px solid #3a5a8a;
  border-radius: 3px;
  color: #dceeff;
  font-size: 12px;
  padding: 3px 6px;
  outline: none;
}
.chat-panel__input:focus { border-color: #5a8abf; }
.chat-panel__input::placeholder { color: #5a7a9f; }
.chat-panel__mic {
  background: rgba(30, 40, 60, 0.8); border: 1px solid #3a5a8a; border-radius: 3px;
  color: #9ac8ff; font-size: 12px; cursor: pointer; padding: 3px 6px; min-width: 28px;
}
.chat-panel__mic:hover { border-color: #5a8abf; background: rgba(40, 60, 100, 0.8); }
.chat-panel__mic--on {
  background: rgba(180, 30, 30, 0.5); border-color: #ff6666; color: #ff9999;
  animation: voicePulse 1s ease-in-out infinite;
}
.chat-panel__mic:disabled { opacity: 0.4; cursor: not-allowed; }
@keyframes voicePulse {
  0%, 100% { opacity: 1; } 50% { opacity: 0.6; }
}
.chat-panel__clear {
  background: rgba(30, 40, 60, 0.8); border: 1px solid #3a5a8a; border-radius: 3px;
  color: #7a9abf; font-size: 11px; cursor: pointer; padding: 3px 5px; min-width: 24px;
}
.chat-panel__clear:hover { border-color: #5a8abf; color: #dceeff; }
.chat-panel__send {
  background: #2a5a9a; border: 1px solid #4a7abf; border-radius: 3px;
  color: #c8e4ff; font-size: 11px; cursor: pointer; padding: 3px 8px;
}
.chat-panel__send:disabled { opacity: 0.4; cursor: not-allowed; }
.chat-panel__voice-error {
  padding: 2px 8px 4px;
  color: #ff6b6b; font-size: 10px; text-align: center;
}

.chat-panel__actions {
  display: flex;
  gap: 6px;
  padding: 4px 8px 6px;
  justify-content: center;
  flex-shrink: 0;
}

/* ★ game.md 对话功能：AI 生成的3个发言选项 */
.chat-options {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 4px 2px;
  border-top: 1px solid rgba(80, 140, 220, 0.3);
}
.chat-options__label {
  margin: 0 0 2px;
  font-size: 10px;
  color: #7ab8ff;
  font-weight: 600;
}
.chat-option-btn {
  width: 100%;
  padding: 5px 10px;
  background: rgba(40, 70, 120, 0.7);
  border: 1px solid rgba(90, 150, 220, 0.5);
  border-radius: 4px;
  color: #dceeff;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s;
}
.chat-option-btn:hover { background: rgba(60, 100, 160, 0.8); border-color: rgba(130, 180, 255, 0.7); }
.chat-option-btn--custom {
  border-style: dashed;
  color: #9ac8ff;
  font-size: 11px;
}

.chat-action-btn {
  padding: 3px 14px;
  border-radius: 3px;
  border: 1px solid #3a5a8a;
  background: #1e3a6a;
  color: #9ac8ff;
  font-size: 11px;
  cursor: pointer;
}
.chat-action-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.chat-action-btn--leave {
  border-color: #5a2a2a;
  background: #4a1e1e;
  color: #ffaaaa;
}


/* ===== 缩放控制（右上角：zoom+ / zoom- 按钮，对应 25d_ai_game 的 camera zoom） ===== */
.zoom-ctrl {
  position: absolute;
  right: 8px;
  top: 44px;          /* 避开 HUD 顶部 */
  z-index: 7;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 4px;
  background: rgba(30, 31, 31, 0.85);
  border: 2px solid var(--cd-border-strong);
  border-radius: 4px;
  box-shadow: 0 2px 0 var(--cd-panel);
  user-select: none;
}
.zoom-ctrl .zoom-btn {
  width: 2rem;
  height: 1rem;
  border: 2px solid var(--cd-gold-deep);
  background: var(--cd-gold-dim);
  color: var(--cd-panel);
  font-size: 10px;
  font-weight: 700;
  border-radius: 2px;
  cursor: pointer;
  line-height: 1;
}
.zoom-ctrl .zoom-btn:hover:not(:disabled) {
  background: var(--cd-gold-hi);
}
.zoom-ctrl .zoom-btn:active:not(:disabled) {
  transform: translateY(1px);
}
.zoom-ctrl .zoom-btn:disabled {
  background: #3a3b3b;
  color: #6a6a6a;
  border-color: var(--cd-border-strong);
  cursor: not-allowed;
}
.zoom-ctrl .zoom-val {
  font-size: 14px;
  font-weight: 700;
  color: var(--cd-gold-hi);
  background: var(--cd-panel);
  padding: 2px 6px;
  border: 1px solid var(--cd-border-strong);
  min-width: 28px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

/* ===== 比例尺标尺（右下角，对应 25d_ai_game 的 grid system） ===== */
.scale-ruler {
  position: absolute;
  right: 53px;
  top: 44px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  padding: 4px 6px;
  background: rgba(30, 31, 31, 0.85);
  border: 2px solid var(--cd-border-strong);
  border-radius: 4px;
  color: #ececec;
  font-size: 6px;
  font-variant-numeric: tabular-nums;
  user-select: none;
}
.scale-ruler__bar {
  width: 80px;
  height: 6px;
  background: linear-gradient(90deg, var(--cd-gold-hi) 50%, var(--cd-gold-dim) 50%);
  border: 1px solid var(--cd-panel);
  margin-top: 1px;
}
.scale-ruler__pct {
  font-weight: 700;
  color: var(--cd-gold-hi);
}
.scale-ruler__lbl {
  font-size: 6px;
  color: #9aa0a6;
  margin-top: 1px;
  text-align: right;
  white-space: nowrap;
}

/* 🔄 横竖屏切换按钮（左上角，要求 req.md:57-58） */
.btn--rotate {
  position: absolute;
  left: 8px;
  top: 133px; /* 避开 HUD */
  z-index: 6;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 2px solid var(--cd-gold-dim);
  border-radius: 0;
  background: rgba(30, 31, 31, 0.85);
  color: var(--cd-gold-hi);
  font-size: 18px;
  cursor: pointer;
  box-shadow: 0 2px 0 var(--cd-gold-deep);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.3s ease;
}
.btn--rotate:active {
  transform: translateY(2px) rotate(180deg);
  box-shadow: 0 0 0 var(--cd-gold-deep);
}
.btn--rotate:hover {
  background: #3a3b3b;
}

.events {
  position: absolute;
  left: 12px;
  top: 177px;
  z-index: 5;
  font-size: 8px;
  color: #ececec;
  text-shadow: 0 1px 2px #000;
  display: flex;
  flex-direction: column;
  gap: 1px;
  pointer-events: none;
  background: rgba(30, 31, 31, 0.7);
  padding: 6px 10px;
  border: 2px solid var(--cd-border-strong);
  border-radius: 2px;
  max-width: 260px;
}

.events > div {
  color: #d0d0d0;
}

.events > div:first-child {
  color: var(--cd-gold-hi);
  font-weight: 600;
}

/* 摇杆全部样式（基础 + 横/竖屏 @media）在文件末尾"📱 响应式（横/竖屏）"专区统一管理 */

/* 技能 / 物品 */
.slots {
  position: absolute;
  bottom: 18px;
  z-index: 6;
  display: flex;
  gap: 0px;
}

.slots--skill {
  right: 2px;
}

.slots--item {
  right: 2px;
  bottom: 4rem;
}

/* ★ 跳跃按钮（2026-12-12）：右下角物品栏（bottom:4rem 高3rem）上方 */
.jump-btn {
  position: absolute;
  right: 10px;
  bottom: 7.6rem;
  width: 3.4rem;
  height: 3.4rem;
  border-radius: 50%;
  border: 2px solid rgba(184,146,95,0.38);
  background: var(--cd-panel-2);
  color: var(--cd-gold-hi);
  font-size: 15px;
  font-weight: 700;
  z-index: 7;
  cursor: pointer;
  user-select: none;
  touch-action: none;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  transition: transform 0.08s, background 0.15s;
}
.jump-btn:active { transform: scale(0.92); background: rgba(184,146,95,0.16); }
.jump-btn--air { background: var(--cd-panel-3); border-color: rgba(184,146,95,0.45); }

.slot {
  width: 2.5rem;
  height: 3rem;
  border-radius: 0;
  cursor: pointer;
  border: 2px solid var(--cd-border-strong);
  background: var(--cd-panel-2)3b;
  color: #ececec;
  font-size: 9px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  position: relative;
  padding: 2px;
  transition: all 0.1s;
}

.slot:hover {
  background: #3a3b3b;
  border-color: #6a6a6a;
}

/* ★ 技能/物品按钮背景特效图标（effects_type 对应的 spells 像素图）：
 *   铺满整格作背景，图标本身 26×26 像素图放大后偏糊 → 用 image-rendering:pixelated
 *   保持锐利；再压一层暗色蒙版 + 底部渐变，保证技能名/数量文字可读。 */
.slot__bg {
  position: absolute;
  inset: 0;
  background-repeat: no-repeat;
  background-position: center;
  background-size: 100% 100%;
  image-rendering: pixelated;
  opacity: 0.85;
  pointer-events: none;
}

.slot__bg::after {
  content: "";
  position: absolute;
  inset: 0;
  background:
    linear-gradient(180deg, rgba(0, 0, 0, 0.25) 0%, rgba(0, 0, 0, 0.1) 45%, rgba(0, 0, 0, 0.78) 100%);
}

.slot__name,
.slot__count {
  position: relative;
  z-index: 1;
}

.slot__name {
  max-width: 46px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.slot__count {
  font-size: 10px;
  color: var(--cd-gold-hi);
  font-weight: 700;
}

.slot__cd {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.7);
  font-size: 18px;
  font-weight: 700;
  color: #ff6b6b;
}

.slot--empty {
  opacity: 0.35;
}

.slot--page {
  width: 34px;
  background: #3a3b3b;
  border-color: #6a6a6a;
  color: var(--cd-gold-dim);
  font-weight: 700;
  gap: 0;
}

/* ★ 翻页按钮上的「当前页/总页数」小字 */
.slot__page {
  font-size: 8px;
  line-height: 1;
  color: #9a9a9a;
  font-weight: 600;
}

.slot--page:hover {
  background: #4a4b4b;
}

.tips {
  position: absolute;
  bottom: 4px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 11px;
  color: rgba(236, 236, 236, 0.5);
  z-index: 4;
  letter-spacing: 1px;
}

.axe-hint {
  position: absolute;
  left: 50%;
  top: 12px;
  transform: translateX(-50%);
  padding: 6px 14px;
  background: rgba(60, 30, 10, 0.82);
  color: #ffd54a;
  border: 1px solid #ffb300;
  border-radius: 14px;
  font-size: 13px;
  font-weight: 600;
  pointer-events: none;
  z-index: 30;
}

/* ============== 结算 ============== */
.over {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  background: var(--cd-panel);
}

.over h2 {
  margin: 0;
  font-size: 28px;
  color: var(--cd-gold-hi);
  letter-spacing: 2px;
  text-shadow: 0 3px 0 var(--cd-gold-deep);
}

.over ul {
  list-style: none;
  padding: 12px 24px;
  margin: 0;
  font-size: 14px;
  line-height: 2;
  color: #ececec;
  background: var(--cd-panel-2);
  border: 2px solid var(--cd-border-strong);
  border-radius: 4px;
  min-width: 280px;
  overflow-y: auto;
  height: 15rem;
}

.over ul li {
  display: flex;
  justify-content: space-between;
  padding: 2px 0;
}

.over ul li::before {
  content: "▸ ";
  color: var(--cd-gold-dim);
  margin-right: 8px;
}

.over__actions {
  display: flex;
  gap: 14px;
}

.over .start {
  width: 150px;
  margin-top: 0;
}

/* 「退出」：沿用结算页原有的中性暗色样式，与「复活」主按钮区分 */
.over__exit {
  background: #3a3b3b;
  border-color: var(--cd-border-strong);
  color: #cfd6df;
  box-shadow: 0 3px 0 var(--cd-panel-2);
}

.over__exit:hover:not(:disabled) {
  background: #4a4b4b;
}
/* ============================================================
 * 📱 响应式专区：虚拟摇杆（横/竖屏差异）—— 置于 style 块末尾，不被上方覆盖
 * ------------------------------------------------------------
 * 设计原则：
 *  - 摇杆是"屏幕空间"控件，不随世界旋转（世界用 stage-rotate 旋转 90°），
 *    所以 .pad 用 viewport 像素定位（left/bottom），不用 transform。
 *  - 竖屏 portrait：73px + bottom 100px 的舒适触达区（默认）。
 *  - 横屏 landscape：视口高度 372px 级别，摇杆贴底缩小，不遮世界视野。
 *  - 方形 square：介于两者之间。
 *  - 极矮横屏（高 < 480px）：再缩、贴角。
 *  - 模板侧由 padOrientClass 计算 pad--portrait/landscape/square 配合切换。
 *  - 其他控件（HUD/技能栏/小地图）的响应式按需在本专区续写。
 * ============================================================ */

/* —— 基础（默认竖屏 portrait）—— */
.pad {
  position: absolute;
  left: 18px;
  bottom: 100px;
  z-index: 6;
  width: 73px;
  height: 73px;
  border-radius: 50%;
  background: rgba(30, 31, 31, 0.7);
  border: 3px solid var(--cd-border-strong);
  box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.5);
  touch-action: none;
  display: flex;
  align-items: center;
  justify-content: center;
}
.pad__knob {
  width: 46px;
  height: 46px;
  border-radius: 50%;
  background: var(--cd-gold-dim);
  border: 2px solid var(--cd-gold-hi);
  box-shadow: 0 0 0 2px var(--cd-gold-deep);
}

/* —— 横屏（landscape）—— 视口矮而宽，摇杆贴底缩小 */
@media (orientation: landscape) {
  .pad--landscape {
    /* bottom 收窄；left 离左边 12px 留出 HUD HP 条 */
    left: 12px;
    bottom: 18px;
    width: 56px;
    height: 56px;
    border-width: 2px;
  }
  .pad--landscape .pad__knob {
    width: 36px;
    height: 36px;
  }
}

/* —— 方形（square，~1:1）—— 摇杆左下抬高，半径介于竖/横之间 */
@media (min-aspect-ratio: 0.85) and (max-aspect-ratio: 1.18) {
  .pad--square {
    left: 24px;
    bottom: 60px;
    width: 64px;
    height: 64px;
  }
  .pad--square .pad__knob {
    width: 40px;
    height: 40px;
  }
}

/* —— 极矮横屏（高 < 480px，如 iPhone SE 横屏）—— 再缩、贴角 */
@media (max-height: 480px) and (orientation: landscape) {
  .pad--landscape {
    left: 8px;
    bottom: 8px;
    width: 48px;
    height: 48px;
  }
  .pad--landscape .pad__knob {
    width: 30px;
    height: 30px;
  }

  .pad {
        left: 2.5rem;
        bottom: 2.5rem;
  }

  .slots--item {
    right: 2px;
    bottom: 4rem;
  }
  .slots--skill {
    right: 2px;
  }
}

/* ============================================================
 * 📐 全局响应式（HUD/事件/右栏/技能栏/横竖切换按钮/比例尺）
 * ------------------------------------------------------------
 * 触发场景：真机/微信 iframe 高 752px（已验证），Chrome devtools 小窗口会到 500-700px。
 * 默认布局设计给 ≥ 600px 高（完整版）；< 600 / < 480 / < 380 才逐级收紧。
 *   - ≥ 600px：完整版（真机 6.7 寸、Chrome 大窗口都走这条）
 *   - < 600px（短屏）：HUD 紧凑化、events 上移
 *   - < 480px（中段）：minimap/coord-box 缩小，scale-ruler 让位
 *   - < 380px（极短）：events / coord-box / scale-ruler 隐藏，仅留摇杆+技能栏+mini HUD
 * ============================================================ */

/* 短屏（iframe < 600px，如 iPhone SE / Chrome 小窗口）：events 上移到 HUD 下方紧贴、HUD 紧凑化 */
@media (max-height: 600px) {
  .hud {
    font-size: 11px;
    line-height: 10px;
    padding: 0px 1px;
    gap: 0;
  }
  .hp { width: 6rem; height: 7px; }
  .mp { width: 6rem; height: 6px; }
  .exp { width: 6rem; height: 5px; }
  .hud__left { min-width: 6rem; }
  .events {
    top: 95px;          /* 跟 HUD 下方紧贴（HUD 高约 95px） */
    font-size: 7px;
    padding: 4px 6px;
    max-width: 220px;
  }
  .btn--rotate { top: 105px; width: 32px; height: 32px; font-size: 16px; }
  .scale-ruler { right: 8px; top: 36px; font-size: 5px; padding: 3px 4px; }
  .scale-ruler__bar { width: 60px; height: 5px; }
  .scale-ruler__lbl { font-size: 5px; }
}

/* 中段屏（iframe < 480px）：进一步缩 */
@media (max-height: 480px) {
  .hud { font-size: 10px; line-height: 9px; }
  .hp { width: 8.5vw; height: 6px; }
  .mp { width: 8.5vw; height: 5px; }
  .exp { width: 8.5vw; height: 4px; }
  .hud__left { min-width: 5rem; }
  .events { top: 75px; font-size: 6px; padding: 3px 5px; max-width: 180px; }
  .btn--rotate { top: 80px; width: 28px; height: 28px; font-size: 14px; }
  .right-col { top: 34vh; }
  .minimap { width: 80px; }
  .minimap__cv { width: 80px; height: 80px; }
  .coord-box { min-width: 56px; padding: 3px 6px; font-size: 5px; }
  .scale-ruler { display: none; }     /* 比例尺让位给 minimap */
}

/* 极短（iframe < 380px，如 5175 横屏 iframe）：最关键操作保留，其余隐藏 */
@media (max-height: 380px) {
  .events { display: none; }          /* 事件提示让位 */
  .scale-ruler { display: none; }
  .coord-box { display: none; }
  .minimap__legend { display: none; } /* 仅留小地图本体 */
  .minimap { width: 60px; }
  .minimap__cv { width: 60px; height: 60px; }
  .btn--rotate { top: 70px; width: 24px; height: 24px; font-size: 12px; }
  .hud { font-size: 9px; }
  .hp { width: 8vw; height: 5px; }
  .mp { width: 8vw; height: 4px; }
  .exp { width: 8vw; height: 4px; }
  .hud__left { min-width: 8vw; }
}

/* ★ 车队路段：生成遮罩 / 岔路选择 */
.seg-loading {
  position: fixed; inset: 0; z-index: 3000;
  background: rgba(8, 10, 8, 0.82);
  display: flex; align-items: center; justify-content: center;
}
.seg-loading__box { text-align: center; color: #d8e4c8; }
.seg-loading__spin {
  width: 42px; height: 42px; margin: 0 auto 14px;
  border: 4px solid rgba(216, 228, 200, 0.25);
  border-top-color: #9fd06a;
  border-radius: 50%;
  animation: segspin 0.9s linear infinite;
}
@keyframes segspin { to { transform: rotate(360deg); } }
.seg-loading__txt { font-size: 18px; font-weight: bold; letter-spacing: 2px; }
.seg-loading__sub { margin-top: 8px; font-size: 12px; opacity: 0.6; }
.fork-pick {
  position: fixed; inset: 0; z-index: 3000;
  background: rgba(8, 10, 8, 0.7);
  display: flex; align-items: center; justify-content: center;
}
.fork-pick__box {
  background: #1c2416; border: 2px solid #5a7a3a; border-radius: 10px;
  padding: 22px 26px; min-width: 260px; text-align: center; color: #d8e4c8;
}
.fork-pick__title { font-size: 16px; font-weight: bold; margin-bottom: 16px; }
.fork-pick__opt {
  display: block; width: 100%; margin: 8px 0; padding: 10px 16px;
  background: #2a3a1e; color: #e4f0d0; border: 1px solid #5a7a3a; border-radius: 6px;
  font-size: 14px; cursor: pointer;
}
.fork-pick__opt:hover { background: #38502a; }
.fork-pick__cancel {
  margin-top: 12px; background: none; border: none; color: #8a9a78;
  font-size: 12px; cursor: pointer; text-decoration: underline;
}
</style>
