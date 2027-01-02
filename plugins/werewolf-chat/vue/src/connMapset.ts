/**
 * `--conn` 调试：从 vite 中间件 `/__conn/mapset?story=<故事名>` 读本故事的本地地图集 tbg。
 *
 * 中间件（vite.config.ts 的 connPlugin）直接读 workshops/.../map_design/<故事>.tbg，
 * 回裸 base64（与宿主上传 .tbg 存进 localStorage 的形态一致），mapset.ts 会按 parseTbg 解包。
 *
 * 非 --conn（普通 dev / 宿主内）→ 接口 404 → 返回 null，调用方照旧走宿主桥接或内置默认。
 */

const cache = new Map<string, string | null>();
let tried = false;

export function storyFromKey(key: string): string {
  // key 形态：`map_visual:<故事名>` / `mapset:<故事名>`，去掉前缀即可
  const idx = key.indexOf(":");
  return idx >= 0 ? key.slice(idx + 1) : key;
}

/** 取本地故事地图集 tbg 的裸 base64；取不到返回 null。 */
export async function fetchConnMapset(story: string): Promise<string | null> {
  if (!story) return null;
  if (tried) return cache.get(story) ?? null;
  tried = true;
  try {
    const r = await fetch(`/__conn/mapset?story=${encodeURIComponent(story)}`, { cache: "no-store" });
    if (!r.ok) return null;
    const b64 = (await r.text() || "").trim();
    if (!b64) return null;
    cache.set(story, b64);
    return b64;
  } catch {
    return null;
  }
}
