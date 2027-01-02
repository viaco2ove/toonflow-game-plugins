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
  gold: "var(--gold)",
  goldHi: "var(--gold-hi)",
  goldDim: "var(--gold-deep)",
  blood: "#b93a30",
};

/** applyTheme 换包时需要先清掉的行内 CSS 变量 */
const THEME_VARS = [
  "--gold", "--gold-hi", "--gold-deep", "--blood", "--accent",
  "--text", "--text2", "--muted", "--line", "--glass",
  "--font-body", "--font-heading", "--font-mono",
  "--heading-weight", "--heading-tracking",
  "--radius", "--btn-radius", "--card-radius", "--border-w", "--btn-height",
  "--panel-alpha", "--btn-fill", "--btn-active-fill", "--btn-cut",
];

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

function bytesToDataUrl(name: string, bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const mime = /\.png$/i.test(name) ? "image/png"
    : /\.webp$/i.test(name) ? "image/webp"
      : "image/jpeg";
  return `data:${mime};base64,${btoa(bin)}`;
}

function pickImage(files: Map<string, Uint8Array>, want: string[]): string {
  for (const w of want) {
    for (const [name, bytes] of files) {
      const low = name.toLowerCase();
      if (low === w || low.endsWith("/" + w)) return bytesToDataUrl(name, bytes);
    }
  }
  return "";
}

/** 按路径取文本（根目录或一级目录同名都行） */
function decodeText(files: Map<string, Uint8Array>, want: string): string {
  if (!want) return "";
  const hit = [...files.entries()].find(([name]) => name === want || name.endsWith("/" + want));
  return hit ? new TextDecoder("utf-8").decode(hit[1]) : "";
}

/**
 * 收集包内文本文件：mapset 显式指定路径优先；其余按后缀全量拼接（多份时按文件序）。
 * css / js 走同一条通道，避免地图集里放多份样式或脚本时丢内容。
 */
function collectText(files: Map<string, Uint8Array>, explicit: string | undefined, extRe: RegExp): string {
  const parts: string[] = [];
  if (explicit) {
    const picked = decodeText(files, explicit);
    if (picked) parts.push(`/* ${explicit} */\n` + picked);
  }
  for (const [name, bytes] of files) {
    if (explicit && (name === explicit || name.endsWith("/" + explicit))) continue;
    if (extRe.test(name)) parts.push(`/* ${name} */\n` + new TextDecoder("utf-8").decode(bytes));
  }
  return parts.join("\n");
}

/* ───────────── 解析 ───────────── */

export interface LoadedMapset {
  mapset: MapSet;
  /** 背景图画（data URL / 宿主路径），空 = 用内置 CSS 场景 */
  bgNight: string;
  bgDay: string;
  /** 法官/主持人立绘（data URL / 宿主路径），空 = 内置 judge.jpg */
  judgeImg: string;
  /** 地图集覆盖的场景卡图片：key=场景 id，value=data URL */
  sceneImages: Record<string, string>;
  /** 包内自定义 CSS 文本（注入到 <style id="mapset-custom-css">），空 = 无覆盖 */
  customCss: string;
  /** 包内自定义 JS 文本（一次安装执行，生命周期回调见 installMapset），空 = 无脚本 */
  customJs: string;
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
    let bgNight = pickImage(files, [mapset.background || "", "bg-night.jpg", "bg-night.png", "bg.jpg", "bg.png", "table.jpg"]);
    if (!bgNight) {
      for (const [name, bytes] of files) {
        if (/images\//.test(name) || /\.(jpe?g|png|webp)$/i.test(name)) { bgNight = bytesToDataUrl(name, bytes); break; }
      }
    }
    const judgeImg = pickImage(files, [mapset.judgeImage || "", "judge.jpg", "judge.png"]);
    const sceneImages: Record<string, string> = {};
    for (const [name, bytes] of files) {
      const m = name.match(/images\/scenes\/([^/.]+)\.(?:jpe?g|png|webp)$/i);
      if (m) sceneImages[m[1].toLowerCase()] = bytesToDataUrl(name, bytes);
    }
    const customCss = collectText(files, mapset.customCss, /\.css$/i);
    const customJs = collectText(files, mapset.customJs, /\.js$/i);
    return {
      mapset,
      bgNight,
      bgDay: pickImage(files, ["bg-day.jpg", "bg-day.png"]),
      judgeImg,
      sceneImages,
      customCss,
      customJs,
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
  const rawBg = String((v as any).bgNight || mapset.background || "");
  const bgNight = /^data:/i.test(rawBg) || /^https?:\/\//i.test(rawBg) ? rawBg : "";
  const rawJudge = String((v as any).judgeImg || mapset.judgeImage || "");
  const judgeImg = /^data:/i.test(rawJudge) || /^https?:\/\//i.test(rawJudge) ? rawJudge : "";
  const customCss = String((v as any).customCss || mapset.customCss || "");
  const customJs = String((v as any).customJs || mapset.customJs || "");
  return { mapset, bgNight, bgDay: String((v as any).bgDay || ""), judgeImg, sceneImages: {}, customCss, customJs, source };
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
        let hit: LoadedMapset | null = null;
        if (typeof raw === "string") {
          // 裸 base64（本地 dev 中间件 / localStorage 直读的 tbg 流）
          hit = await parseTbg(raw, key);
        } else if (raw.format === "tbg" && typeof raw.data === "string") {
          // 后端 CLI 上传的未解包信封：{ format:"tbg", encoding:"base64+zip", data:"<base64>", files, size, ... }
          // 必须先取 .data 再解 zip；直接当 mapset JSON 解析会拿不到字段 → 回退内置兜底。
          hit = await parseTbg(raw.data, key);
        } else {
          hit = parseJson(raw, key);
        }
        if (hit) {
          console.info(`[werewolf] 地图集来自 ${key}：${hit.mapset.name || "(未命名)"}`);
          return hit;
        }
      } catch {
        /* 通道不通就试下一个 */
      }
    }
  }
  return { mapset: DEFAULT_MAPSET, bgNight: "", bgDay: "", judgeImg: "", sceneImages: {}, customCss: "", customJs: "", source: "builtin" };
}

/* ───────────── 应用主题 ───────────── */

/** 把地图集画风落到 CSS 变量 + 背景层（只改 CSS 变量，不动组件结构） */
export function applyTheme(loaded: LoadedMapset): { buttonStyle: string; hasMapset: boolean } {
  if (typeof document === "undefined") return;
  // ★ 变量声明在 .frame 上，所以必须写到 .frame（写到 :root 会被 .frame 覆盖）
  const host = (document.querySelector(".frame") as HTMLElement | null) || document.documentElement;
  const t = loaded.mapset.theme || "night";
  host.dataset.theme = t;
  const pal = loaded.mapset.palette || {};
  const font = loaded.mapset.font || {};
  const ui = loaded.mapset.ui || {};
  const set = (k: string, v?: string | number) => { if (v !== undefined && v !== null && v !== "") host.style.setProperty(k, String(v)); };
  // 先清掉上一套地图集写下的行内变量，避免换包后残留旧画风
  for (const k of THEME_VARS) host.style.removeProperty(k);
  set("--gold", pal.gold || DEFAULT_THEME.gold);
  set("--gold-hi", pal.goldHi || DEFAULT_THEME.goldHi);
  set("--gold-deep", pal.goldDim || DEFAULT_THEME.goldDim);
  set("--blood", pal.blood || DEFAULT_THEME.blood);
  set("--accent", pal.accent);
  set("--text", pal.text);
  set("--text2", pal.text2);
  set("--muted", pal.muted);
  set("--line", pal.line);
  set("--glass", pal.glass);
  set("--font-body", font.family);
  set("--font-heading", font.heading);
  set("--font-mono", font.mono);
  set("--heading-weight", font.headingWeight);
  set("--heading-tracking", font.headingTracking);
  set("--radius", ui.radius);
  set("--btn-radius", ui.buttonRadius);
  set("--card-radius", ui.cardRadius);
  set("--border-w", ui.borderWidth);
  set("--btn-height", ui.buttonHeight);
  set("--btn-fill", ui.buttonFill);
  set("--btn-active-fill", ui.buttonActiveFill);
  set("--btn-cut", ui.cornerCut);
  if (typeof ui.panelAlpha === "number") set("--panel-alpha", ui.panelAlpha);
  // 按钮风格：cut 硬切角 / outline 描边 / flat 默认
  host.classList.toggle("btn-cut", ui.buttonStyle === "cut");
  host.classList.toggle("btn-outline", ui.buttonStyle === "outline");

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
    // 背景画滤镜 / 透明度 / 取景由地图集决定（行内优先于 CSS 兜底）
    bg.style.filter = ui.bgFilter || "";
    bg.style.opacity = typeof ui.bgOpacity === "number" ? String(ui.bgOpacity) : "";
    bg.style.backgroundPosition = ui.bgPosition || "";
  }
  const tag = document.getElementById("mapset-name");
  if (tag) {
    tag.textContent = loaded.source === "builtin" ? "" : `地图集 · ${loaded.mapset.name || ""}`;
  }
  return { buttonStyle: ui.buttonStyle || "flat", hasMapset: !!loaded.bgNight };
}

/* ───────────── 自定义 CSS / JS 运行时 ─────────────
 * 地图集除了配色 / 背景 / 立绘，还能带自己的样式与脚本：
 *   - CSS：注入 #mapset-custom-css，排在插件默认样式之后，可覆盖任意选择器；
 *   - JS：安装时执行一次，通过注入的 api 拿生命周期钩子与状态只读快照；
 *         换包 / 卸载时先跑 leave 钩子与返回的 destroy()，避免上一包脚本残留。
 */

export interface MapsetApi {
  /** 当前游戏状态只读快照（GameState），拿不到返回 null */
  getState(): any;
  /** 地图集配置（mapset.json 里除素材外的字段） */
  config: MapSet;
  /** 安装完成回调（只在安装时跑一次） */
  onMount(cb: (api: MapsetApi) => void): void;
  /** 换阶段回调：(phase, state) */
  onPhase(cb: (phase: string, state: any) => void): void;
  /** 离席 / 换包 / 卸载回调 */
  onLeave(cb: () => void): void;
  /** 读写 .frame 上的 CSS 变量 */
  setCssVar(key: string, value: string): void;
  getCssVar(key: string): string;
  log(...args: any[]): void;
}

interface MapsetRuntime {
  destroy(): void;
  notifyPhase(phase: string, state: any): void;
}

let runtime: MapsetRuntime | null = null;

function frameHost(): HTMLElement | null {
  return (document.querySelector(".frame") as HTMLElement | null) || document.documentElement;
}

function customStyleEl(): HTMLStyleElement {
  let el = document.getElementById("mapset-custom-css") as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = "mapset-custom-css";
    document.head.appendChild(el);
  }
  return el;
}

/** 卸载上一包脚本并清掉自定义样式（换包 / 组件卸载时调用） */
export function uninstallMapset(): void {
  if (runtime) {
    try { runtime.destroy(); } catch (err) { console.warn("[werewolf] 地图集脚本卸载异常", err); }
    runtime = null;
  }
  if (typeof document !== "undefined") {
    const el = document.getElementById("mapset-custom-css") as HTMLStyleElement | null;
    if (el) el.textContent = "";
  }
}

/**
 * 安装地图集自定义样式与脚本。
 * @param loaded 已解析的地图集
 * @param getState 返回当前游戏状态只读快照（闭包持有 getter，不持有响应式对象本体）
 */
export function installMapset(loaded: LoadedMapset, getState: () => any): void {
  uninstallMapset();
  if (typeof document === "undefined") return;
  customStyleEl().textContent = loaded.customCss || "";
  if (!loaded.customJs) return;

  const host = frameHost();
  const mounted: Array<(api: MapsetApi) => void> = [];
  const phaseHooks: Array<(p: string, s: any) => void> = [];
  const leaveHooks: Array<() => void> = [];
  let destroyFn: (() => void) | null = null;

  const api: MapsetApi = {
    getState: () => { try { return getState(); } catch { return null; } },
    config: loaded.mapset,
    onMount: (cb) => { if (typeof cb === "function") mounted.push(cb); },
    onPhase: (cb) => { if (typeof cb === "function") phaseHooks.push(cb); },
    onLeave: (cb) => { if (typeof cb === "function") leaveHooks.push(cb); },
    setCssVar: (k, v) => host?.style.setProperty(k, String(v)),
    getCssVar: (k) => host?.style.getPropertyValue(k).trim() || "",
    log: (...args: any[]) => console.log("[mapset:js]", ...args),
  };

  let factory: (...a: any[]) => any;
  try {
    // 脚本体在独立函数作用域内执行；允许末尾 return { destroy, onMount, onPhase, onLeave }
    factory = new Function("api", `"use strict";\n` + loaded.customJs) as (...a: any[]) => any;
  } catch (err) {
    console.warn("[werewolf] 地图集脚本编译失败", err);
    return;
  }

  let returned: any = null;
  try {
    returned = factory(api);
  } catch (err) {
    console.warn("[werewolf] 地图集脚本执行失败", err);
    return;
  }

  if (returned && typeof returned === "object") {
    if (typeof returned.destroy === "function") destroyFn = returned.destroy;
    if (typeof returned.onMount === "function") mounted.push(returned.onMount);
    if (typeof returned.onPhase === "function") phaseHooks.push(returned.onPhase);
    if (typeof returned.onLeave === "function") leaveHooks.push(returned.onLeave);
  }

  for (const cb of mounted) {
    try { cb(api); } catch (err) { console.warn("[werewolf] 地图集 onMount 异常", err); }
  }

  runtime = {
    destroy() {
      for (const cb of leaveHooks) { try { cb(); } catch (err) { console.warn("[werewolf] 地图集 onLeave 异常", err); } }
      if (destroyFn) { try { destroyFn(); } catch (err) { console.warn("[werewolf] 地图集 destroy 异常", err); } }
    },
    notifyPhase(phase, state) {
      for (const cb of phaseHooks) { try { cb(phase, state); } catch (err) { console.warn("[werewolf] 地图集 onPhase 异常", err); } }
    },
  };
}

/** 阶段变化时通知当前地图集脚本（LOBBY 也会上报，脚本自行忽略） */
export function notifyMapsetPhase(phase: string, state: any): void {
  if (runtime) runtime.notifyPhase(phase, state);
}
