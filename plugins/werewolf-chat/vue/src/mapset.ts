/**
 * 地图集（tbg）加载器。
 *
 * tbg = 一个 zip 包（`python -m toon_plugins plugin_session_data -u <目录> -story "<故事>"` 上传，
 * 落在 t_plugin_session_data 的 `map_visual:<故事>`，sessionId="all"）。
 *
 * 包内约定（狼人杀）：
 *   mapset.json        { name, theme, background, rules:{allowBadge,witchSelfSave,maxDays}, events:[] }
 *   images/bg-night.jpg 等   背景画（可选）
 *
 * 读取三级策略（与 convoy 同思路）：
 *   ① 宿主模板 `map_visual:<故事名>`（CLI -u 上传的正式包）
 *   ② 故事自己的兜底 key `mapset:<故事名>`
 *   ③ 代码内置默认地图集（暗夜牌桌 = 当前这套视觉，不依赖任何包）
 *
 * 解包用浏览器原生的 DecompressionStream("deflate-raw")，零依赖。
 */
import type { MapSet } from "./types";

const DEFAULT_MAPSET: MapSet = {
  name: "暗夜牌桌（默认）",
  theme: "night",
  rules: { allowBadge: true, witchSelfSave: true },
  events: [],
};

export const DEFAULT_THEME = {
  gold: "#d8b06a",
  goldHi: "#f4dcaa",
  goldDim: "#a97b34",
  blood: "#b93a30",
};

/* ───────────── zip 解包（stored / deflate） ───────────── */

function u16(b: DataView, o: number) { return b.getUint16(o, true); }
function u32(b: DataView, o: number) { return b.getUint32(o, true); }

/** 极简 zip 读取：只取目录里列出的文件名 → Uint8Array */
async function unzip(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const dv = new DataView(buf);
  // 找 End of Central Directory（0x06054b50）
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= 0 && i > buf.byteLength - 65557; i--) {
    if (u32(dv, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return out;
  const count = u16(dv, eocd + 10);
  let p = u32(dv, eocd + 16);
  for (let i = 0; i < count; i++) {
    if (u32(dv, p) !== 0x02014b50) break;
    const method = u16(dv, p + 10);
    const compSize = u32(dv, p + 20);
    const nameLen = u16(dv, p + 28);
    const extraLen = u16(dv, p + 30);
    const commentLen = u16(dv, p + 32);
    const localOff = u32(dv, p + 42);
    const name = new TextDecoder("utf-8").decode(new Uint8Array(buf, p + 46, nameLen));
    // 本地头：nameLen / extraLen 可能与中央目录不同，按本地头的来
    const lNameLen = u16(dv, localOff + 26);
    const lExtraLen = u16(dv, localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = new Uint8Array(buf, dataStart, compSize);
    if (method === 0) {
      out.set(name, raw);
    } else if (method === 8 && typeof (globalThis as any).DecompressionStream === "function") {
      try {
        const ds = new (globalThis as any).DecompressionStream("deflate-raw");
        const stream = new Blob([raw]).stream().pipeThrough(ds);
        out.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
      } catch {
        /* 解不开就跳过（不阻断开局） */
      }
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** base64 → ArrayBuffer */
function b64ToBuf(b64: string): ArrayBuffer {
  const clean = String(b64 || "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  const bin = atob(clean);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr.buffer;
}

function pickImage(files: Map<string, Uint8Array>, want: string[]): string {
  for (const w of want) {
    for (const [name, bytes] of files) {
      const low = name.toLowerCase();
      if (low === w || low.endsWith("/" + w)) {
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const mime = /\.png$/i.test(name) ? "image/png"
          : /\.webp$/i.test(name) ? "image/webp"
            : "image/jpeg";
        return `data:${mime};base64,${btoa(bin)}`;
      }
    }
  }
  return "";
}

/* ───────────── 解析 ───────────── */

export interface LoadedMapset {
  mapset: MapSet;
  /** 背景图画（data URL / 宿主路径），空 = 用内置 CSS 场景 */
  bgNight: string;
  bgDay: string;
  source: string;
}

async function parseTbg(b64: string, source: string): Promise<LoadedMapset | null> {
  try {
    const files = await unzip(b64ToBuf(b64));
    // mapset.json 可能在根，也可能在包内一级目录
    let jsonName = "";
    for (const name of files.keys()) {
      if (/(^|\/)mapset\.json$/i.test(name)) { jsonName = name; break; }
    }
    if (!jsonName) return null;
    const text = new TextDecoder("utf-8").decode(files.get(jsonName) || new Uint8Array());
    const mapset = JSON.parse(text) as MapSet;
    return {
      mapset,
      bgNight: pickImage(files, [mapset.background || "", "bg-night.jpg", "bg-night.png", "bg.jpg", "bg.png", "table.jpg"]),
      bgDay: pickImage(files, ["bg-day.jpg", "bg-day.png"]),
      source,
    };
  } catch (err) {
    console.warn("[werewolf] 地图集解析失败", source, err);
    return null;
  }
}

/** 纯 JSON 的地图集（不打包也能用：直接 set 一个 mapset json） */
function parseJson(v: any, source: string): LoadedMapset | null {
  if (!v || typeof v !== "object") return null;
  const mapset = (v.mapset && typeof v.mapset === "object" ? v.mapset : v) as MapSet;
  if (!mapset || typeof mapset !== "object") return null;
  return { mapset, bgNight: String((v as any).bgNight || ""), bgDay: String((v as any).bgDay || ""), source };
}

/**
 * 读地图集：故事专属 → 兜底 → 内置默认。
 * @param get  读当前会话 / 指定 scope
 * @param tpl  读 sessionId="all" 的模板（CLI -u 就写在这里）
 */
export async function loadMapset(
  story: string,
  get: (k: string, scope?: string) => Promise<any>,
  tpl: (k: string) => Promise<any>,
): Promise<LoadedMapset> {
  const keys = story ? [`map_visual:${story}`, `mapset:${story}`] : ["map_visual", "mapset"];
  for (const key of keys) {
    for (const reader of [() => tpl(key), () => get(key)]) {
      try {
        const v = await reader();
        const raw = v && typeof v === "object" && "value" in v ? (v as any).value : v;
        if (!raw) continue;
        const hit = typeof raw === "string"
          ? await parseTbg(raw, key)
          : parseJson(raw, key);
        if (hit) {
          console.info(`[werewolf] 地图集来自 ${key}：${hit.mapset.name || "(未命名)"}`);
          return hit;
        }
      } catch {
        /* 通道不通就试下一个 */
      }
    }
  }
  return { mapset: DEFAULT_MAPSET, bgNight: "", bgDay: "", source: "builtin" };
}

/* ───────────── 应用主题 ───────────── */

/** 把地图集画风落到 CSS 变量 + 背景层（只改 CSS 变量，不动组件结构） */
export function applyTheme(loaded: LoadedMapset): void {
  if (typeof document === "undefined") return;
  // ★ 变量声明在 .frame 上，所以必须写到 .frame（写到 :root 会被 .frame 覆盖）
  const host = (document.querySelector(".frame") as HTMLElement | null) || document.documentElement;
  const t = loaded.mapset.theme || "night";
  host.dataset.theme = t;
  const pal = (loaded.mapset as any).palette || {};
  const set = (k: string, v?: string) => { if (v) host.style.setProperty(k, v); };
  set("--gold", pal.gold || DEFAULT_THEME.gold);
  set("--gold-hi", pal.goldHi || DEFAULT_THEME.goldHi);
  set("--gold-deep", pal.goldDim || DEFAULT_THEME.goldDim);
  set("--blood", pal.blood || DEFAULT_THEME.blood);

  const bg = document.getElementById("mapset-bg");
  if (bg) {
    if (loaded.bgNight) {
      bg.style.backgroundImage = `url("${loaded.bgNight}")`;
      bg.classList.add("on");
      host.classList.add("has-mapset");
    } else {
      bg.style.backgroundImage = "";
      bg.classList.remove("on");
      host.classList.remove("has-mapset");
    }
  }
  const tag = document.getElementById("mapset-name");
  if (tag) {
    tag.textContent = loaded.source === "builtin" ? "" : `地图集 · ${loaded.mapset.name || ""}`;
  }
}
