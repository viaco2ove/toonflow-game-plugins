// protoSlice.ts - 原型插画运行时切片（V2 2026-12-08：agent 先原型后切图）
//
// 口径与技能脚本 slice_terrain_sample.py 一致：插画即图集（每格 = 插画对应位置），
// Ground 层 gid = 1 + row*cols + col，Props 留空（插画自带细节）。
// 游戏宿主是 node 无 PIL → 缩放对齐网格在浏览器 canvas 完成（OffscreenCanvas，
// 不可用时回落 <canvas> 元素）；失败返回 null，调用方静默回落 agent 设计单路径。

/** 原型图集网格：43 列 × 24 行（与预置 B 包同列数；24 行含天空带，游戏取中间 20 行） */
export const PROTO_COLS = 43;
export const PROTO_ROWS = 24;
const TILE = 32;

export interface ProtoSliceResult {
  cols: number;
  rows: number;
  /** 缩放对齐网格后的图集 dataUrl（png） */
  atlasDataUrl: string;
  /** Ground 层网格映射（cols*rows，gid=1+r*cols+c），供 fitSampleLayer 适配段宽 */
  ground: number[];
}

function loadImg(dataUrl: string): Promise<HTMLImageElement | ImageBitmap | null> {
  return new Promise((resolve) => {
    // ★ 超时兜底（2026-12-17）：后台标签页里 createImageBitmap 可能长时间不 resolve
    //   → 副本生成链卡死。20s 拿不到就当失败（调用方回落兜底外观）。
    let settled = false;
    const finish = (v: HTMLImageElement | ImageBitmap | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), 20000);
    if (typeof createImageBitmap === "function") {
      fetch(dataUrl)
        .then((r) => r.blob())
        .then((b) => createImageBitmap(b))
        .then((bm) => { clearTimeout(timer); finish(bm); })
        .catch(() => { clearTimeout(timer); finish(null); });
      return;
    }
    const im = new Image();
    im.onload = () => { clearTimeout(timer); finish(im); };
    im.onerror = () => { clearTimeout(timer); finish(null); };
    im.src = dataUrl;
  });
}

/** 把 16:9 原型插画缩放到 cols*32 × rows*32 并回读 dataUrl；浏览器无 canvas 能力返回 null */
export async function sliceProtoImage(dataUrl: string, cols = PROTO_COLS, rows = PROTO_ROWS): Promise<ProtoSliceResult | null> {
  if (!/^data:|^https?:|^blob:/.test(String(dataUrl || ""))) return null;
  const src = await loadImg(dataUrl);
  if (!src) return null;
  const w = cols * TILE;
  const h = rows * TILE;
  try {
    let canvas: OffscreenCanvas | HTMLCanvasElement;
    let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (typeof OffscreenCanvas !== "undefined") {
      canvas = new OffscreenCanvas(w, h);
      ctx = canvas.getContext("2d");
    } else {
      canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      ctx = canvas.getContext("2d");
    }
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(src as CanvasImageSource, 0, 0, w, h);
    let atlasDataUrl = "";
    if (canvas instanceof HTMLCanvasElement) {
      // ★ 2026-12-17：图集用 JPEG（q0.82）——PNG 几百 KB 经 pluginData 传要几十秒
      //   （dev-host 桩 localStorage 5MB 配额 → 走后端往返），JPEG 体积小一个量级。
      atlasDataUrl = canvas.toDataURL("image/jpeg", 0.82);
    } else {
      const blob = await (canvas as OffscreenCanvas).convertToBlob({ type: "image/jpeg", quality: 0.82 });
      atlasDataUrl = await new Promise<string>((resolve) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ""));
        fr.onerror = () => resolve("");
        fr.readAsDataURL(blob);
      });
    }
    if (!atlasDataUrl.startsWith("data:")) return null;
    const ground = new Array<number>(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) ground[r * cols + c] = 1 + r * cols + c;
    }
    return { cols, rows, atlasDataUrl, ground };
  } catch (e) {
    console.warn("[convoy][proto] 切片失败（回落 agent 设计单）:", e);
    return null;
  }
}
