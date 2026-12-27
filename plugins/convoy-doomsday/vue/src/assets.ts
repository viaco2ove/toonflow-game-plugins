// 素材引用：Rotten-Soup 的 dawnlike 资源（32×32 像素艺术）
//
// ★ 图片内联策略：
//   使用 import.meta.url 让 Vite 在构建时自动将图片内联为 data URL。
//   这样 game.html 完全自包含，npm run dev 和直接打开都能工作。
//
//   注意：tileset 图片很大（1.9MB），data URL 约 2.5MB；
//   初次加载会慢，但在单机/插件场景可接受，且完全离线可用。

// ★ 图集不放在 src/assets/（见 src/assets/images/readme.md 的警告），放 public/images/。
//   vite 会把 public/ 原样拷到输出根，dev 下以 /images/xxx.png 提供（不经 import 解析）。
import playerUrl from "./assets/images/player_sprites/4334.png?url";
import allyUrl from "./assets/images/player_sprites/3858.png?url";
import enemyUrl from "./assets/images/player_sprites/4213.png?url";
import { toonflowJsApi } from "./toonflowJsApi";
import { ref } from "vue";
import { TILE_ANIM_ID } from "./assets/tilesetAnim";

/**
 * ★★★ 图集来源三级策略（2026-10-22）★★★
 *
 * 图集（compiled_tileset_32x32.png）在系统里有三份副本，各司其职：
 *
 *   ① workshops/<故事>/map_design/<故事>/images/compiled_tileset_32x32.png
 *      「本地地图集」——地图编辑器（tile-style 替换贴图）落盘的目标。
 *      ★ `npm run debug -- --story <故事> --conn` 必须直接用它，
 *        这样编辑器改完贴图，重跑 debug 立即可见，**不需要任何复制/构建步骤**。
 *
 *   ② 数据库 t_plugin_session_data 的 map_visual:<故事> 包内 images/compiled_tileset_32x32.png
 *      「安装插件后」的正式数据源（CLI `-u` 打包上传）。运行时从故事视觉包里取。
 *
 *   ③ vue/public/images/compiled_tileset_32x32.png
 *      「兜底」——上面两者都拿不到时用（比如没装插件、没上传地图包的裸跑场景）。
 *
 * 对应关系：dev → ① ；生产(已安装) → ② ；缺失 → ③。
 */

/** ① 本地地图集 URL（dev 模式经 vite 的 /story-data 中间件实时读盘） */
export function resolveLocalTilesetUrl(dir = "toonflow-field-survival"): string | null {
  if (typeof window === "undefined") return null;
  try {
    const sp = new URLSearchParams(location.search);
    const story = sp.get("story") || (window as any).__STORY__ || "";
    if (!story) return null;
    return (
      `/story-data/${dir}/map_design/${encodeURIComponent(story)}` +
      `/images/compiled_tileset_32x32.png` +
      // ★ cache-busting：图集内容会变（补瓦片 / 贴图替换），但路径固定 →
      //   浏览器缓存住旧图集 → 新 gid 在旧图集里是空槽 → 渲染出棋盘格空洞。
      //   ⚠️ 只能加在 /story-data 通道上 —— 宿主 getAsset 通道对查询串敏感，
      //     加了会 401（见 resolveTilesetFallbackUrl 的说明）。
      `?_=${Date.now()}`
    );
  } catch {
    return null;
  }
}

/**
 * ★ 图集**退路链**（2026-12-15 实机踩坑）：
 *   dev 通道的 /story-data 路径前缀是硬编码的旧插件名（toonflow-field-survival），
 *   而本插件自己的故事根在 workshops/convoy-doomsday/ → 主 URL 直接 404；
 *   之前 loadSheet 没有退路 → SHEET_TILESET 永远 ready=false →
 *   bakeTiledMap 返回 null → **整张 Tiled 地图都画不出来**（只剩实体和纯色底）。
 *   这里给出「插件真实故事根 → public 兜底」两级退路，主 URL 失效时自动换。
 */
export function resolveLocalTilesetFallbackUrls(): string[] {
  const out: string[] = [];
  const alt = resolveLocalTilesetUrl("convoy-doomsday");
  if (alt) out.push(alt);
  out.push(resolveTilesetFallbackUrl());
  return out;
}

/**
 * ★ 兜底图集 URL（③ vue/public/images/）。
 *
 * ⚠️ 宿主环境（已安装插件，iframe URL 含 getAsset）必须走 **assetUrl()**：
 *   `assetUrl("images/...")` → `/plugin/getAsset?pluginId=..&token=..&path=ui/images/...`
 *   裸路径 `/images/xxx.png` 在宿主里指向宿主自己的静态目录 → **401 Unauthorized**。
 *   （与 eventEngine.ts 的 isGetAsset 分支同一套路。）
 *
 * ⚠️ cache-busting（?_=）**只加在 /story-data dev 通道**：
 *   getAsset 通道带查询串会被宿主鉴权拦掉 → 401。
 *   生产环境的正确图集来自数据库故事视觉包（blob URL），本来就绕过 HTTP 缓存。
 */
function resolveTilesetFallbackUrl(): string {
  if (typeof window === "undefined") return "/images/compiled_tileset_32x32.png";
  try {
    // 宿主 getAsset 环境 → 走带 token 的插件资源通道
    if (location.href.includes("getAsset")) {
      return assetUrl("images/compiled_tileset_32x32.png");
    }
    return "/images/compiled_tileset_32x32.png?_=" + Date.now();
  } catch {
    return "/images/compiled_tileset_32x32.png";
  }
}

/**
 * ★ dev 模式下用「本地最新图集」。
 *   dev-host 页面（top）注入 window.__DEV_TILESET__="1"；游戏跑在 iframe 里，
 *   iframe 的 window 与 top 不同 → 读 window.top（与 App.vue 读 window.top.__agentRun_impl 同套路）。
 *   vite dev 的 define 不会替换标识符字面量，只能走 window 全局。
 */
function devTilesetEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const top = (window as any).top;
    if (top && top.__DEV_TILESET__ === "1") return true;
    return (window as any).__DEV_TILESET__ === "1";
  } catch {
    // 跨域时 top 访问会抛错 → 退回自身 window
    try {
      return (window as any).__DEV_TILESET__ === "1";
    } catch {
      return false;
    }
  }
}

const _devTilesetUrl = devTilesetEnabled() ? resolveLocalTilesetUrl() : null;

if (_devTilesetUrl) {
  console.info(`[field-survival] 图集来源：本地地图集（dev 最新） ${_devTilesetUrl}`);
}

/**
 * ★ 图集 URL（运行时可变）。
 *
 * 初值：dev → 本地地图集 URL（/story-data 实时读盘）；
 *       宿主(getAsset) → assetUrl("images/...")（带 token，否则 401）；
 *       其它 → public 兜底。
 * 生产环境在故事视觉包（数据库 map_visual）加载完成后，会调 setTilesetUrl()
 * 把 URL 换成包内 blob URL → 实现「安装插件后用数据库图集」。
 */
let _tilesetUrl: string = _devTilesetUrl || resolveTilesetFallbackUrl();

/** 替换图集 URL（生产：从数据库故事视觉包取到图集后调用） */
export function setTilesetUrl(url: string | null): void {
  if (!url) return;
  if (url === _tilesetUrl) return;
  _tilesetUrl = url;
  console.info(`[field-survival] 图集来源已切换 → ${url.slice(0, 80)}`);
}

export function getTilesetUrl(): string {
  return _tilesetUrl;
}

/** 兼容旧引用（App.vue 用它建 SHEET_TILESET） */
export const TILESET_URL: string = _tilesetUrl;

// 角色 / 野怪均改用 tileset 切片渲染（与 Rotten-Soup 动画帧一致）
// 兼容：保留单文件 URL 用于 chip 头像
export const IMG_PLAYER = playerUrl;
export const IMG_ALLY = allyUrl;
export const IMG_ENEMY_CHAR = enemyUrl;

/**
 * 角色 sprite 配置（从 tileset 切片，支持 2 帧 walk 动画）
 *
 * 来自 compiled_dawnlike.json 的 animated_id 字段：
 *   4334 ↔ 4342  玩家（金甲战士）
 *   3858 ↔ 3866  盟友（蓝袍法师）
 *   4213 ↔ 4221  敌对角色（持枪骑士）
 *   7440 ↔ 7448  哥布林
 *   5292 ↔ 5300  半兽人
 *   2365 ↔ 2373  巨鼠
 *   2600 ↔ 2608  野山羊
 *   4360 ↔ 4368  毒蛇
 *   3704 ↔ 3712  蝙蝠
 *   2552 ↔ 2560  骷髅
 *   7080 ↔ 7088  牛魔王
 */
export interface SpriteAnim {
  /** 站立/静态 */
  idle: number;
  /** 行走帧（2 帧交替） */
  walk: [number, number];
}
export const SPRITE_ANIM: Record<string, SpriteAnim> = {
  player:      { idle: 4334, walk: [4334, 4342] },
  ally:        { idle: 3858, walk: [3858, 3866] },
  enemy_char:  { idle: 4213, walk: [4213, 4221] },
  goblin:      { idle: 7440, walk: [7440, 7448] },
  orc:         { idle: 5292, walk: [5292, 5300] },
  rat:         { idle: 2365, walk: [2365, 2373] },
  goat:        { idle: 2600, walk: [2600, 2608] },
  snake:       { idle: 4360, walk: [4360, 4368] },
  bat:         { idle: 3704, walk: [3704, 3712] },
  skeleton:    { idle: 2552, walk: [2552, 2560] },
  minotaur:    { idle: 7080, walk: [7080, 7088] },
  // ★ 地图集特有怪的贴图帧由该地图集自己的 entity_types.json 声明（textures[]），
  //   插件不内置任何地图集业务帧。
};

export const TILESET_COLS = 120;
export const TILE_SIZE = 32;

export function tileSrcRect(id: number) {
  return {
    sx: (id % TILESET_COLS) * TILE_SIZE,
    sy: Math.floor(id / TILESET_COLS) * TILE_SIZE,
    sw: TILE_SIZE,
    sh: TILE_SIZE,
  };
}

/**
 * 根据当前帧选择 sprite tile id
 *
 * 模仿 PIXI.AnimatedSprite：永远在 walk 2 帧间循环（不管是 idle 还是 moving），
 * 跟 Rotten-Soup 完全一致（animationSpeed=0.065，约 16 FPS）。
 *
 * 切换节奏：每 8 个 render tick 切一次帧（约 8 * 16ms = 128ms，符合像素 RPG 节奏）
 */
export function spriteTileId(key: string, frameIdx: number): number {
  const cfg = SPRITE_ANIM[key];
  if (!cfg) return 144; // 兜底：空 tile
  // 永远 2 帧 walk 循环（与 Rotten-Soup 行为一致：实体始终在动画）
  return cfg.walk[Math.floor(frameIdx / 8) % 2];
}

/**
 * ★ gid 驱动的 walk 帧：给定图集 tile id（= Tiled object.gid - 1），返回当前动画帧。
 *
 * game.md 约定：实体的 entity_type 只决定「行为类」（NPC/DOOR/CHEST…），
 * 外观必须由 object.gid 指向图集。第二帧不再用「+8」猜测，而是读
 * compiled_dawnlike.json 的 animated_id（见 assets/tilesetAnim.ts，
 * 由 .cache/gen_tileset_anim.py 生成）——例如矮人比利 5172 的第二帧是 5180（+8），
 * 而村民 1475 的第二帧是 1499（+24），猜测会抽帧。
 *
 * 无映射时回退 +8（DawnLike 人物动画的多数规律），与旧行为兼容。
 */
export function walkTileId(baseTile: number, frameIdx: number): number {
  if (!Number.isFinite(baseTile) || baseTile <= 0) return 144;
  const alt = TILE_ANIM_ID[baseTile];
  const second = (typeof alt === "number" && alt > 0) ? alt : baseTile + 8;
  return Math.floor(frameIdx / 8) % 2 === 0 ? baseTile : second;
}

/** 兼容旧代码：getAsset 环境下的路径解析（dev 时需要） */
function pluginBase(): string | null {
  try {
    const u = new URL(location.href);
    if (!u.pathname.includes("getAsset")) return null;
    const pluginId = u.searchParams.get("pluginId") || "";
    const token = u.searchParams.get("token") || "";
    const tokenPart = token ? `&token=${encodeURIComponent(token)}` : "";
    return `${location.origin}/plugin/getAsset?pluginId=${encodeURIComponent(pluginId)}${tokenPart}&path=ui/`;
  } catch {
    return null;
  }
}

/** 解析素材路径：宿主 getAsset 环境下转成带 token 的 getAsset URL */
export function assetUrl(rel: string): string {
  const rel2 = rel.startsWith("./") ? rel.slice(2) : rel;
  const base = pluginBase();
  return base ? base + rel2 : `./${rel2}`;
}

/**
 * ★ fix②：统一的素材/头像路径解析（修 getAsset 404）
 *
 * 问题：宿主下发的 avatarPath 有两类——
 *   1) 插件自身资源：`./ui/...` 或 `images/...`（在插件包内，必须走 getAsset + token）；
 *   2) 宿主站内资源：`/1/game/scene/xxx.webp` 这种「以 / 开头的站内绝对路径」
 *      （文件由宿主 uploads 目录托管，压根不在插件包内）。
 * 旧实现把 (2) 无脑拼到 `getAsset?path=ui/` 后面，服务端按插件目录解析 → 404：
 *   /plugin/getAsset?...&path=ui//1/game/scene/8fe50371-....webp
 * 正确做法：(2) 直接用宿主 origin 直取（宿主静态目录已托管 /1/...，实测 200 image/webp）。
 */
export function resolveAssetPath(p: string): string {
  const s = (p || "").trim();
  if (!s) return "";
  // 绝对 URL / data URL / blob 原样返回
  if (/^(https?:)?\/\//i.test(s) || s.startsWith("data:") || s.startsWith("blob:")) return s;
  // 站内绝对路径：直取宿主静态目录（不再经过 getAsset）
  if (s.startsWith("/")) {
    try {
      const base = pluginBase();
      // getAsset 环境下 iframe 的 origin 就是宿主服务端 origin
      const origin = base ? new URL(base).origin : location.origin;
      return `${origin}${s}`;
    } catch {
      return s;
    }
  }
  // 相对路径：插件自身资源 → 仍走 assetUrl（getAsset + token / Vite dev / data URL）
  return assetUrl(s.startsWith("./") ? s.slice(2) : s);
}

// ---------------------------------------------------------------
// sprite 资产外置（2026-11-18 通信阻塞修复）：后端 state 里形象图只存
// `asset:<assetId>` 短引用（base64 不再随每拍推送/落库），图本体按
// dataKey `sprite_asset:<assetId>` 存 t_plugin_session_data。
// iframe 的 src 是 /plugin/getAsset?...&token=&sessionId=&pluginId=，
// origin 就是后端 → 直接同源 fetch /plugin/data（无需宿主代理）。
// ---------------------------------------------------------------

const spriteAssetCache = new Map<string, string>();                 // assetId → dataURL
const spriteAssetPending = new Map<string, Promise<string | null>>(); // 并发去重
let spriteAssetCtx: { origin: string; token: string; sessionId: string; pluginId: string } | null | undefined;

function spriteAssetRequestContext() {
  if (spriteAssetCtx !== undefined) return spriteAssetCtx;
  try {
    const u = new URL(location.href);
    if (!u.pathname.includes("getAsset")) { spriteAssetCtx = null; return null; }
    const token = u.searchParams.get("token") || "";
    const sessionId = u.searchParams.get("sessionId") || "";
    const pluginId = u.searchParams.get("pluginId") || "";
    if (!token || !sessionId || !pluginId) { spriteAssetCtx = null; return null; }
    spriteAssetCtx = { origin: location.origin, token, sessionId, pluginId };
  } catch { spriteAssetCtx = null; }
  return spriteAssetCtx;
}

/** 判断是否 sprite 资产引用（asset:<assetId>） */
export function isSpriteAssetRef(s: unknown): boolean {
  return typeof s === "string" && s.startsWith("asset:");
}

/** 同步取 sprite 资产 dataURL：命中缓存立即返回；否则发起（去重的）异步拉取并返回 ""，
 *  数据到位后由调用方按各自刷新机制重绘（ensureCustomSprite 的 ready 模式 / 弹窗 watch）。 */
/** ★ 2026-12-28 品红底兜底：读到的 sprite 资产若含品红底，**在本地缓存里就抠掉**。
 *  为什么放在读取层（用户实测「生成了纯色背景但是没有扣掉」）：
 *   · 抠图结果「回写覆盖资产」那条落库链路可能失败（宿主拒收 / 通道截断 / 被后续写入盖回），
 *     一旦失败，图库缩略图、实体立绘、预览**全部**都是品红底；
 *   · 这里不赌落库：**每次读资产都兜底色键**，所有消费方（图库 / 实体 / 预览 / 绑定）拿到的
 *     都是透明图。落库链路保留（下次/别的设备能直接读到），两条路互为兜底。
 *  只改**本地缓存**，不动后端存储；无品红的图原样返回（幂等、不会重复处理）。
 *  程序生成的小图不走资产外置（<4KB 留在条目里），不会被这里误伤。 */
function hasMagentaPixels(dataUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = im.naturalWidth || 1;
        c.height = im.naturalHeight || 1;
        const ctx = c.getContext("2d");
        if (!ctx) return resolve(false);
        ctx.drawImage(im, 0, 0);
        const px = ctx.getImageData(0, 0, c.width, c.height).data;
        let cnt = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          if (r > 150 && b > 150 && g < 130 && Math.abs(r - b) < 90) cnt++;
        }
        resolve(cnt > Math.max(30, (px.length / 4) * 0.002));
      } catch { resolve(false); }
    };
    im.onerror = () => resolve(false);
    im.src = dataUrl;
  });
}
async function cutMagentaFallback(dataUrl: string): Promise<string> {
  const src = String(dataUrl || "");
  if (!src.startsWith("data:")) return src;
  try {
    if (!(await hasMagentaPixels(src))) return src;   // 没有品红底 → 原样
    // 动态 import 打破静态循环依赖（freshStore → … → assets）
    const { keyOutMagenta } = await import("./convoy/freshStore");
    const cut = await keyOutMagenta(src, true);        // keepSize：保原分辨率
    return cut && cut.startsWith("data:") && cut !== src ? cut : src;
  } catch { return src; }
}

export function ensureSpriteAssetData(assetId: string): string {
  const cached = spriteAssetCache.get(assetId);
  if (cached) return cached;
  const ctx = spriteAssetRequestContext();
  if (!ctx) {
    // ★ dev-host 桩 / standalone 环境（2026-11-21 修复）：iframe URL 不带 getAsset，
    //   拿不到直连后端的请求上下文 → 走 toonflowJsApi 的 tf_plugin_data 桥接
    //   （dev-host 桩从自己 localStorage 里读 sprite_asset:<id>；真实宿主由宿主代发 /plugin/data）。
    //   不补这条回退时 asset: 引用永远解析为空 → 形象面板/实体立绘裂图。
    if (!spriteAssetPending.has(assetId)) {
      const p = (async () => {
        try {
          const v = await toonflowJsApi.pluginData.get(`sprite_asset:${assetId}`);
          const raw =
            v && typeof v === "object" ? String(v.dataUrl || "") : typeof v === "string" ? v : "";
          const dataUrl = raw ? await cutMagentaFallback(raw) : "";
          if (dataUrl) spriteAssetCache.set(assetId, dataUrl);
          return dataUrl || null;
        } catch {
          return null;
        } finally {
          spriteAssetPending.delete(assetId);
        }
      })();
      spriteAssetPending.set(assetId, p);
    }
    return "";
  }
  if (!spriteAssetPending.has(assetId)) {
    const p = (async () => {
      try {
        const resp = await fetch(`${ctx.origin}/plugin/data`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ctx.token}` },
          body: JSON.stringify({
            pluginId: ctx.pluginId,
            sessionId: ctx.sessionId,
            op: "get",
            dataKey: `sprite_asset:${assetId}`,
          }),
        });
        const j: any = await resp.json().catch(() => null);
        const data = j?.data;
        const v = (data && typeof data === "object" && "value" in data) ? data.value : data;
        const raw = (v && typeof v === "object") ? String(v.dataUrl || "") : (typeof v === "string" ? v : "");
        const dataUrl = raw ? await cutMagentaFallback(raw) : "";
        if (dataUrl) spriteAssetCache.set(assetId, dataUrl);
        return dataUrl || null;
      } catch { return null; }
      finally { spriteAssetPending.delete(assetId); }
    })();
    spriteAssetPending.set(assetId, p);
  }
  return "";
}

/** 异步等一张 sprite 资产的 dataURL（弹窗预览 / 翻转 / AI 参考图等「必须拿到图」的路径） */
/** ★ 2026-12-12 作废某张 sprite 资产的本地缓存（抠图覆盖资产后调用）：
 *  资产内容被换成抠透明版，但模块级缓存不失效 → 缩略图/预览仍显示旧图（品红底）。
 *  下次 loadSpriteAssetData 会重新拉取。 */
export function invalidateSpriteAssetCache(assetId: string): void {
  spriteAssetCache.delete(String(assetId || ""));
  spriteAssetPending.delete(String(assetId || ""));
}

/** ★ 2026-12-27：资产**内容被替换**后的全局刷新信号。
 *  背景：抠图覆盖资产后，组件里按 assetId 缓存的 assetUrls（弹窗预览 / 图库缩略图）
 *   仍持旧图（品红底）→ 用户看到的还是没抠过的图。
 *   覆盖方 bump 这个 ref，各面板 watch 它 → 清掉自己的 assetUrls → 重新拉取新内容。 */
export const spriteAssetRev = ref(0);
export function bumpSpriteAssetRev(): void {
  spriteAssetRev.value = spriteAssetRev.value + 1;
}

/** ★ 2026-12-27：把**已抠好**的图直接塞进本地缓存 → 面板立刻显示抠后版本。
 *  真因：后端覆盖资产后，iframe 读资产的通道（宿主 pluginData 代理）在 dev-host 下读不到，
 *  面板若只靠「重新拉取」会一直显示旧品红底；这里先把抠好的图放缓存，保证 UI 立刻正确。 */
export function setSpriteAssetCache(assetId: string, dataUrl: string): void {
  const id = String(assetId || "");
  const url = String(dataUrl || "");
  if (!id || !url.startsWith("data:")) return;
  spriteAssetCache.set(id, url);
}

export function loadSpriteAssetData(assetId: string): Promise<string | null> {
  const cached = spriteAssetCache.get(assetId);
  if (cached) return Promise.resolve(cached);
  ensureSpriteAssetData(assetId);
  return spriteAssetPending.get(assetId) || Promise.resolve(spriteAssetCache.get(assetId) || null);
}

// ---------------------------------------------------------------
// 野怪 / 装饰：全部用 tileset tile id（与 Rotten-Soup EntityFactory
// 和 RandomDungeon/RandomSimplex 的 id 一致）：
//   GOBLIN 7440  ORC 5292  RAT 2365  WILD_GOAT 2600  SNAKE 4360
//   BAT 3704  SNAKE 4360  SKELETON 2552  MINOTAUR 7080
//   树 7355  枯树 7359  宝箱 57(开=58)  灌木 1722  蘑菇 1724  花 1482
// ---------------------------------------------------------------
export const MOB_TILES: Record<string, number> = {
  goblin: 7440,   // 哥布林
  orc: 5292,      // 半兽人
  rat: 2365,      // 巨鼠
  goat: 2600,     // 野山羊
  snake: 4360,    // 毒蛇
  bat: 3704,      // 蝙蝠
  skeleton: 2552, // 骷髅
  minotaur: 7080, // 牛魔王（boss）
};

export const TILE_TREE_ID = 7355;      // 绿树
export const TILE_DEADTREE_ID = 7359;  // 枯树
export const TILE_CHEST_ID = 57;       // 宝箱（关闭）
export const TILE_CHEST_OPEN_ID = 58;  // 宝箱（打开）
export const TILE_SHRUB_ID = 1722;     // 灌木
export const TILE_MUSHROOM_ID = 1724;  // 蘑菇
export const TILE_FLOWER_ID = 1482;    // 花

// tileset 中的地形 tile id（配合 tileSrcRect 使用）
// ★ v6 取值依据：本插件的 compiled_tileset_32x32.png 与参照项目 Rotten-Soup 的
//   public/images/compiled_tileset_32x32.png 是同一份文件（3840×3488，MD5 一致），
//   因此地表 id 直接对齐 Rotten-Soup 全部地图（public/maps/*.json）真实使用的地表 id：
//     id=7864 主草（RS 各地图地表层占比 76.9%，占其全部地表 tile 35.8%）
//     id=7984 干草浅色变体（RS 518 格）   id=7765 泥土/土路（RS 241 格）
//   并用「3×3 平铺 + 4 倍放大」自检筛掉放大后出现方格格线、不可大面积平铺的图块：
//     id=8940 边界落差/内部梯度≈6.7、id=10647≈4.4（旧沙地，带硬边框）、id=512（旧泥土）、
//     id=7149 为纯色平滑块（内部无梯度，与纹理块混铺即形成逐块跳变的棋盘格）。
export const TILE_GRASS_MAIN_ID = 7864;     // 草地（RS 主草，无缝平铺）
export const TILE_GRASS_DRY_ID = 7984;      // 草地（干草浅色变体，与主草色距 25）
export const TILE_DIRT_MAIN_ID = 7765;      // 泥土 / 土路（棕色，无缝平铺）
export const TILE_SAND_MAIN_ID = 7395;      // 沙地（浅沙，平铺无格线）
export const TILE_SAND_ALT_ID = 8937;       // 沙地（暖沙变体，与主沙色距 15）
export const TILE_GRASS_LIGHT_ID = 6834;    // 浅黄绿草地（亮）
export const TILE_SAND_PALE_ID = 8956;      // 沙地（浅）
// 以下三色保留（当前地表混布未使用，避免破坏其它可能引用）
export const TILE_GRASS_PALE_ID = 6710;     // 浅草坪
export const TILE_DIRT_LIGHT_ID = 7050;     // 浅棕泥土
export const TILE_DIRT_ORANGE_ID = 6833;    // 暖棕（农田）
export const TILE_WATER_ID = 4500;          // 水面（深水）
export const TILE_WATER_DEEP_ID = 6965;     // 深蓝水
export const TILE_WATER_SHALLOW_ID = 6963;  // 浅蓝水边
export const TILE_POTION_ID = 614;          // 药水瓶

// 建筑相关 tiles（来自 Dawnlike tileset，与 Rotten-Soup mulberryTown.json 一致）
export const TILE_HOUSE_ROOF_LEFT_ID = 9184;   // 屋顶左
export const TILE_HOUSE_ROOF_MID_ID = 9185;    // 屋顶中
export const TILE_HOUSE_ROOF_RIGHT_ID = 9186;  // 屋顶右
export const TILE_HOUSE_TOP_LEFT_ID = 9304;    // 墙体左上
export const TILE_HOUSE_TOP_MID_ID = 9305;     // 墙体上中
export const TILE_HOUSE_TOP_RIGHT_ID = 9306;   // 墙体右上
export const TILE_HOUSE_BOTTOM_ID = 9310;      // 墙体底部
export const TILE_HOUSE_DOOR_ID = 9425;        // 门
export const TILE_HOUSE_WINDOW_ID = 9424;      // 窗户
export const TILE_HOUSE_WINDOW_RIGHT_ID = 9426;// 窗（右）
// NPC 头顶气泡
export const TILE_DIALOG_BUBBLE_ID = 8623;
// 木栅栏
export const TILE_FENCE_POST_ID = 9298;        // 木桩
export const TILE_FENCE_RAIL_ID = 8297;        // 横梁
// 农田
export const TILE_FARM_DIRT_ID = 8005;         // 农田泥土
export const TILE_FARM_GREEN_ID = 7766;        // 绿色作物
export const TILE_FARM_TOP_ID = 7745;          // 田地上沿

/**
 * ★ v6 地表配色表（对照 Rotten-Soup 实测地表构成：整片同色 + 大尺度稀疏变体）
 *
 * 观感目标：地表由「一个无缝主图块」铺满，变体只在 10 米级尺度上稀疏出现且与主块
 * 同色系；严禁把「纯色块」与「强纹理块」按小尺度噪声对半混铺 —— 那是 v4/v5 仍能看到
 * 棋盘格的根因（每 3 格出现一次纯色/纹理跳变，等于把图块的方形边界画在地上）。
 *
 * 地表由两层噪声决定：
 *   - biome（约 26 米尺度）：决定该处是 草 / 泥 / 沙；
 *   - tone （约 12 米尺度）：只在该地貌内部二选一，取自同色系相邻图块。
 */
export const GROUND_BIOME_SCALE_M = 26.0;      // 地貌尺度（米）
export const GROUND_TONE_SCALE_M = 12.0;       // 同色系色调尺度（米）★ v6：7 → 12，变体成片更大

/** 地表格边长（米）：1 格 = 1 米 = 1 张 32×32 图块（与 Rotten-Soup 的 tile 比例一致） */
export const GROUND_CELL_M = 1.0;

/** biome < 该值 → 沙地（分位标定：约占全图 8%） */
export const GROUND_SAND_MAX = 0.21;
/** biome < 该值 → 泥土（约占全图 11%），其余为草地（约 81%） */
export const GROUND_DIRT_MAX = 0.325;
/** tone < 该值 → 取同色系的较浅一档（★ v6：0.5 → 0.62，变体占比降到约 1/4，主块占主导） */
export const GROUND_TONE_SPLIT = 0.62;

/** 草地两档（主草 7864 / 干草浅色变体 7984），同色系、均无缝平铺 */
export const GROUND_GRASS_TILES: number[] = [TILE_GRASS_MAIN_ID, TILE_GRASS_DRY_ID];
/** 泥土（单一主块 7765：Rotten-Soup 的土路块，大面积平铺不产生格线） */
export const GROUND_DIRT_TILES: number[] = [TILE_DIRT_MAIN_ID];
/** 沙地两档（浅沙 7395 / 暖沙 8937） */
export const GROUND_SAND_TILES: number[] = [TILE_SAND_MAIN_ID, TILE_SAND_ALT_ID];

/* ★ v5：v3 的 8 档混布地表表（GROUND_TILES / GROUND_FALLBACK_TILE / GROUND_THRESHOLDS）
 *   已确认全仓库零引用（grep 覆盖 vue/src 全部 .ts/.vue），在此删除，
 *   避免"逐格跳色"的旧方案被再次误用；地表只走上面的两层噪声 + GROUND_*_TILES。 */

/** 野怪名字 → mob sprite key（后端命名里带这些关键字时命中） */
export function mobKeyFor(name: string): string {
  const n = name || "";
  if (n.includes("熊")) return "minotaur";    // 大体型怪
  if (n.includes("狼") || n.includes("兽")) return "orc";
  if (n.includes("蛇")) return "snake";
  if (n.includes("蝠")) return "bat";
  if (n.includes("鼠")) return "rat";
  if (n.includes("羊") || n.includes("鹿")) return "goat";
  if (n.includes("骷髅") || n.includes("亡灵")) return "skeleton";
  return "goblin"; // 默认：哥布林（游荡者/哥布林等）
}
