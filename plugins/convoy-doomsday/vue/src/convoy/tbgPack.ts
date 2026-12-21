/**
 * tbgPack.ts - 末日车队 · 故事专属 tbg 设定包加载（M5）
 *
 * 数据源：/story-data/convoy-doomsday/map_design/<story>/convoy/pack.json
 *   （dev 由 vite story-data 中间件直读 workshops 目录；安装后从 .tbg 内读）
 * 结构：{ version, story, style.prefix, maps.templates, entities.enemy_archetypes,
 *         entities.npc_archetypes, vehicles }
 *
 * 兜底原则：pack 缺失 / 字段缺失 / fetch 失败 → 返回 null，上层继续用内置兜底
 * （Python SegmentAssembler BUILTIN_TEMPLATES / FALLBACK_ARCHETYPES，convoyMock 同构表）。
 */

const STORY_BASE = "/story-data/convoy-doomsday/map_design";

/** 当前故事名：?story= 参数优先，否则 window.__STORY__（dev-host 注入） */
function storyName(): string {
  try {
    const q = new URLSearchParams(location.search).get("story");
    if (q) return q;
  } catch { /* ignore */ }
  return (window as any).__STORY__ || "";
}

export interface ConvoyPack {
  version: number;
  story: string;
  style: { prefix?: string };
  maps: { prefabDir?: string; templates: any[] };
  entities: { enemy_archetypes: any[]; npc_archetypes?: any[]; boss_archetypes?: any[] };
  vehicles: any[];
}

let cache: ConvoyPack | null | undefined;

/** 加载故事专属设定包；失败返回 null（走内置兜底）。结果进程内缓存。 */
export async function loadConvoyPack(): Promise<ConvoyPack | null> {
  if (cache !== undefined) return cache;
  const story = storyName();
  if (!story) { cache = null; return cache; }
  const url = `${STORY_BASE}/${encodeURIComponent(story)}/convoy/pack.json`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const pack = await res.json();
    if (pack?.version !== 1 || !Array.isArray(pack?.maps?.templates)) throw new Error("结构不合法");
    cache = pack as ConvoyPack;
    console.info(`[convoy] tbg 设定包已加载：${story}（模板 ${pack.maps.templates.length} 类）`);
  } catch (e) {
    console.warn("[convoy] tbg 设定包加载失败，回落内置兜底：", e);
    cache = null;
  }
  return cache;
}

/** 供 convoy_init / convoy_assemble 把专属模板带给后端（Python 端注入 SegmentAssembler） */
export function packToBackendParams(pack: ConvoyPack | null): Record<string, any> {
  if (!pack) return {};
  return {
    templates: pack.maps?.templates || [],
    archetypes: pack.entities?.enemy_archetypes || [],
    // ★ npc_ex（2026-12-07）：路边 NPC 图鉴也透传（mock 的 NPC 遭遇/路段 NPC 对象吃它，含 sprite 形象）
    npcArchetypes: pack.entities?.npc_archetypes || [],
    // ★ 剧情·路段·发言（2026-12-07）：boss 图鉴透传（进段 30% 刷 boss 的池之一）
    bossArchetypes: pack.entities?.boss_archetypes || [],
    stylePrefix: pack.style?.prefix || undefined,
    vehicles: pack.vehicles || undefined,
  };
}

/**
 * 已加载的 convoy 设定包快照（只读缓存，不发网络请求）。
 *
 * ★ 2026-12-21：环境条要显示「装了多少内容」。
 *   本故事的地图是**程序化路段**——map_visual 包里 maps/*.json 关卡图 0 张，
 *   真正的内容规模是 convoy/pack.json 里的路段模板数（每个模板是一条可生成的路段）。
 *   之前环境条只数 mapFiles → 永远显示「已安装（0 关）」，属于口径误导。
 */
export function convoyPackSnapshot(): { loaded: boolean; segmentCount: number } {
  const pack = cache ?? null;
  const templates = pack && Array.isArray(pack.maps?.templates) ? pack.maps.templates : [];
  return { loaded: !!pack, segmentCount: templates.length };
}
