/**
 * `--conn` 调试：从 vite 中间件 `/__conn/roles?story=<故事名>` 取真实故事角色。
 *
 * 中间件（vite.config.ts 的 connPlugin）跑 scripts/conn_roles.py 读运行时库
 * t_storyWorld（playerRole + settings.roles）→ 返回 { ok, story, worldId, roles[] }，
 * 并把 avatarPath / avatarBgPath 改写成 /__conn/asset/1/game/...（立绘由同一 dev server 直发）。
 *
 * 非 --conn（普通 dev / 宿主内）→ 接口 404 → 返回 null，调用方照旧走宿主 ctx.roles 或内置牌面。
 */
export interface ConnRolesResult {
  ok: boolean;
  story?: string;
  worldId?: number | string;
  roles: any[];
  error?: string;
}

let cache: ConnRolesResult | null = null;
let tried = false;

export function storyFromUrl(): string {
  try {
    return new URLSearchParams(location.search).get("story") || "";
  } catch {
    return "";
  }
}

export async function fetchConnRoles(story = storyFromUrl()): Promise<ConnRolesResult | null> {
  if (!story) return null;
  if (tried) return cache;
  tried = true;
  try {
    const r = await fetch(`/__conn/roles?story=${encodeURIComponent(story)}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as ConnRolesResult;
    if (!j || !j.ok) {
      if (j?.error) console.warn("[conn] 角色读取失败：", j.error);
      return null;
    }
    cache = j;
    console.info(`[conn] ${j.roles.length} 个故事角色（story=${j.story}）`);
    return j;
  } catch {
    return null;
  }
}
