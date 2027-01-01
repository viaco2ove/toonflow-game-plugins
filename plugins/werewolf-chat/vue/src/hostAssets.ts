/**
 * 宿主资源路径解析（立绘 / 角色背景）。
 *
 * 宿主下发给插件的 avatarPath / avatarBgPath 有两类：
 *   ① 站内绝对路径：`/1/game/scene/xxx.webp`（文件由宿主 uploads 目录托管，不在插件包内）
 *      → 必须直取宿主 origin，不能拼到 getAsset 后面（服务端会按插件目录解析 → 404）
 *   ② 插件自身资源：`./ui/...` 或 `images/...`
 *      → 宿主环境走 /plugin/getAsset?token=…；dev / 本地引擎走相对路径
 *
 * 兜底：设备上取不到（dev 裸跑、宿主未托管）时返回空串，调用方回落到插件内置 01..10.jpg。
 */

/** 宿主 getAsset 环境下的插件资源前缀（iframe URL 里带 token） */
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

/** dev 裸跑时可选指定宿主 origin：`?host=http://127.0.0.1:60002` */
function devHostOrigin(): string {
  try {
    return new URLSearchParams(location.search).get("host") || "";
  } catch {
    return "";
  }
}

/** 插件自身资源（相对路径）→ 可用 URL */
export function pluginAsset(rel: string): string {
  const r = String(rel || "").replace(/^\.\//, "");
  if (!r) return "";
  const base = pluginBase();
  return base ? base + r : `./${r}`;
}

/** 解析宿主下发的图片路径；解析不出来返回空串（调用方回落内置图） */
export function resolveAssetPath(p?: string): string {
  const s = String(p || "").trim();
  if (!s) return "";
  if (/^(https?:)?\/\//i.test(s) || s.startsWith("data:") || s.startsWith("blob:")) return s;
  // --conn 调试：立绘由 dev server 自己直发（/__conn/asset/1/game/...），同源取用
  if (s.startsWith("/__conn/")) return location.origin + s;
  if (s.startsWith("/")) {
    const host = pluginBase() ? location.origin : devHostOrigin();
    return host ? `${host}${s}` : "";
  }
  return pluginAsset(s);
}
