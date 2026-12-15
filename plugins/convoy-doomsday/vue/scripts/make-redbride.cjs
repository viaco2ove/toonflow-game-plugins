/**
 * make-redbride.cjs —— 生成「红衣新娘」预制副本的图集 PNG + Tiled JSON
 * ------------------------------------------------------------
 * 用法：node make-redbride.cjs
 *   → public/maps/images/dungeon/redBride.png（1024×640 = 32×20 格）
 *   → public/maps/dungeon/redBride.json（Tiled 地图）
 *
 * 为什么用程序画而不是 AI 生图：
 *   预制图必须**逐格可控**（墙在哪、门在哪、宝箱在哪、禁区在哪）——
 *   AI 插画切出来的图没法保证这些坐标，也没法保证「喜帖/划痕/铜镜」这些线索
 *   真的落在设计好的位置上。程序画能一像素不差地对齐设计文档的坐标口径。
 *
 * 坐标口径（与 mapConfig / entry.ts 同一套）：
 *   worldX = tileX - W/2      （W=32 → tileX = worldX + 16）
 *   worldY = tileY - 1 - H/2  （H=20 → tileY = worldY + 11）
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const W = 32, H = 20, TS = 32;
const OUT_DIR = path.resolve(__dirname, "../public/maps/dungeon");
const IMG_DIR = path.resolve(__dirname, "../public/maps/images/dungeon");

/* ---------------- PNG 编码 ---------------- */
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0, 0);
  return Buffer.concat([len, td, crc]);
}
function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

/* ---------------- 调色 ---------------- */
const C = {
  wallOut: [56, 24, 25], wallOutHi: [82, 34, 32], wallOutLo: [34, 14, 15],
  wallIn: [72, 28, 26], wallInHi: [100, 40, 34], wallInLo: [46, 18, 18],
  floorA: [40, 28, 30], floorB: [46, 33, 35], floorC: [34, 24, 26],
  carpet: [96, 26, 32], carpetHi: [128, 36, 42], carpetLo: [52, 13, 19],
  paper: [216, 208, 196], paperSh: [148, 140, 130],
  gold: [196, 154, 72], goldHi: [232, 196, 120],
  candle: [255, 216, 120], candleDim: [198, 142, 66], wax: [226, 92, 84],
  mirror: [126, 142, 150], mirrorHi: [180, 196, 202],
  curtain: [116, 18, 26], curtainHi: [172, 32, 42], curtainLo: [74, 12, 18],
  bride: [148, 22, 34], brideHi: [214, 62, 72], veil: [222, 196, 200],
  black: [14, 9, 11],
};

/* ---------------- 画布 ---------------- */
const buf = Buffer.alloc(W * TS * H * TS * 4);
const Wpx = W * TS, Hpx = H * TS;

/* ---------------- ★ AI 原型底图（原型插画即图集）----------------
 * 链路：AI 生成原型插画（俯视横版整间厅堂）→ 切片脚本缩放到 1024×640
 *      → 导出 raw RGBA → 这里当**地面/氛围底**铺满 → 程序再叠玩法前景层。
 * ★ 为什么不是「整张图直接当地图」：AI 插画没法保证墙/门/箱/烛落在设计坐标上，
 *   而玩法几何（内堂禁区、可穿的红帘、交互点载体）必须一像素不差。
 *   所以分工是：**AI 负责氛围与质感，程序负责玩法几何**。
 *   底图整体压暗（--dim），让程序前景层更突出。
 */
const BASE_RAW = path.resolve(__dirname, "../../../../.cache/dungeon-art/redBride_base.rgba");
const argv = process.argv.slice(2);
const argOf = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const BASE_DIM = Number(argOf("--dim", "0.78"));   // 底图亮度系数（<1 → 压暗让前景突出）
let base = null;
if (fs.existsSync(BASE_RAW)) {
  const raw = fs.readFileSync(BASE_RAW);
  if (raw.length === Wpx * Hpx * 4) {
    base = raw;
    console.log("使用 AI 原型底图：%s（亮度 ×%s）", BASE_RAW, BASE_DIM);
  } else {
    console.warn("底图尺寸不符（%d ≠ %d），改用纯程序绘制", raw.length, Wpx * Hpx * 4);
  }
} else {
  console.warn("未找到底图 %s，改用纯程序绘制", BASE_RAW);
}
/** 铺一格底图（带亮度系数） */
function blitBase(ox, oy) {
  if (!base) return;
  for (let j = 0; j < TS; j++) {
    for (let i = 0; i < TS; i++) {
      const si = ((oy + j) * Wpx + ox + i) * 4;
      px(ox + i, oy + j, [
        Math.round(base[si] * BASE_DIM),
        Math.round(base[si + 1] * BASE_DIM),
        Math.round(base[si + 2] * BASE_DIM),
      ], 255);
    }
  }
}

function px(x, y, rgb, a = 255) {
  if (x < 0 || y < 0 || x >= Wpx || y >= Hpx) return;
  const i = (y * Wpx + x) * 4;
  if (a >= 255) {
    buf[i] = rgb[0]; buf[i + 1] = rgb[1]; buf[i + 2] = rgb[2]; buf[i + 3] = 255;
    return;
  }
  const t = a / 255;
  buf[i] = Math.round(buf[i] * (1 - t) + rgb[0] * t);
  buf[i + 1] = Math.round(buf[i + 1] * (1 - t) + rgb[1] * t);
  buf[i + 2] = Math.round(buf[i + 2] * (1 - t) + rgb[2] * t);
  buf[i + 3] = 255;
}
/** 噪声：确定性伪随机（不用 Math.random，保证每次生成同一张图） */
function rnd(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function rect(x, y, w, h, rgb, a = 255) {
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) px(x + i, y + j, rgb, a);
}
function disc(cx, cy, r, rgb, a = 255) {
  for (let j = -r; j <= r; j++) {
    for (let i = -r; i <= r; i++) {
      const d = Math.hypot(i, j);
      if (d <= r) px(cx + i, cy + j, rgb, a);
    }
  }
}
function ring(cx, cy, r, rgb, a = 255, w = 2) {
  for (let j = -r; j <= r; j++) {
    for (let i = -r; i <= r; i++) {
      const d = Math.hypot(i, j);
      if (d <= r && d >= r - w) px(cx + i, cy + j, rgb, a);
    }
  }
}

/* ---------------- 布局 ---------------- */
/** 内隔墙：col 9（门洞 rows 14-15）、col 20（门洞 rows 9-10） */
const PART = { 9: [14, 15], 20: [9, 10] };
/** 内堂帘门：col 25 rows 1-5 —— 一道**能穿过去**的红帘（不是墙）。
 *  ★ 为什么要有它：设计文档把「铜镜（真相 t3 + 心结点）」放在婚房里，又把
 *    「婚房」整间设为 p1/p2 禁区 —— 两件事互相打架：进不去婚房就拿不到 t3，
 *    拿不到 t3 就永远停在 p2，p3 打不死 boss → 副本无解（死锁）。
 *  ★ 解法：禁区收缩成「内堂」—— 婚房最里面挂红帘的那一间。
 *    铜镜挂在内堂**门外**的墙上（进得去、拿得到），boss 站在帘子后面。
 *    p1/p2 踩进帘子即违规；p3（真相收满）禁区失效 → 可以进去硬拼（A 结局）。 */
const CURTAIN = { col: 25, rows: [1, 2, 3, 4, 5] };
/** 内堂（禁区）覆盖的图块：cols 26-30, rows 1-5 */
const INNER = { c0: 26, c1: 30, r0: 1, r1: 5 };
function isOuterWall(c, r) { return c === 0 || r === 0 || c === W - 1 || r === H - 1; }
function isInnerWall(c, r) {
  const gap = PART[c];
  if (!gap) return false;
  return !gap.includes(r);
}
function isCurtain(c, r) { return c === CURTAIN.col && r >= CURTAIN.rows[0] && r <= CURTAIN.rows[1]; }
/** 内堂南墙（row 6, cols 26-30）：把内堂封成「只进得去帘门」的一间屋 */
function isInnerWallH(c, r) { return r === INNER.r1 + 1 && c >= INNER.c0 && c <= INNER.c1; }
/** 细节格（覆盖在地板上的物件） */
const DETAIL = {
  // 前厅：空轿子 / 纸人堆
  sedan: [[2, 16]],
  paper: [[3, 3], [4, 3], [5, 4], [3, 5], [4, 5]],
  // 喜铺：货架 / 嫁妆箱 / 红烛 / 喜帖 / 媒婆
  shelf: [[11, 2], [12, 2], [13, 2], [14, 2], [15, 2], [16, 2], [17, 2], [18, 2]],
  chest: [[12, 12], [17, 12]],
  candle: [[15, 8]],
  notice: [[10, 14]],
  matchmaker: [[16, 6]],
  // 前厅：守夜人
  watchman: [[6, 10]],
  // 婚房：铜镜 / 帘门 / 新娘
  mirror: [[27, 9]],
  bride: [[28, 3]],
};
const detailAt = new Map();
for (const k of Object.keys(DETAIL)) for (const [c, r] of DETAIL[k]) detailAt.set(`${c},${r}`, k);

/* ---------------- ★ 红毯动线 ----------------
 * 红毯不是「一条横贯全图的色带」，而是**从出生点通向新娘的一条路**：
 *   前厅(1,18) ─→ 门洞(col9,rows14-15) ─→ 中厅(cols10-19)
 *   ─→ 门洞(col20,rows9-10) ─→ 婚房(cols21-30)
 *   ─→ 红帘(col25,rows1-5) ─→ 内堂(cols26-30) ─→ 新娘(28,3)
 * 旧版把红毯画成 rows9-10 满行 32 格：横穿所有隔墙、盖掉底图质感，
 * 整张图被切成两半，看着像一堵墙而不是一条路。现在改成「格集合 + 自动描边」：
 * 只铺在真正走得到的那几格，轮廓由「邻格不是毯子」自动勾出，转角自然闭合。
 */
const CARPET_STRIPS = [
  { dir: "h", r: 14, c0: 1, c1: 19 },   // 前厅 → 中厅门洞
  { dir: "h", r: 15, c0: 1, c1: 19 },
  { dir: "v", c: 19, r0: 10, r1: 14 },  // 中厅内拐角
  { dir: "h", r: 9, c0: 19, c1: 30 },   // 中厅 → 婚房门洞
  { dir: "h", r: 10, c0: 19, c1: 30 },
  { dir: "v", c: 24, r0: 3, r1: 9 },    // 婚房内直抵红帘
  { dir: "h", r: 3, c0: 26, c1: 30 },   // 内堂：红毯直抵新娘
  { dir: "h", r: 4, c0: 26, c1: 30 },
];
/** "c,r" -> 方向集（h=横段 / v=纵段；转角两者都有） */
const carpetAt = new Map();
const addCarpet = (c, r, d) => {
  const k = `${c},${r}`;
  carpetAt.set(k, carpetAt.has(k) ? carpetAt.get(k) + d : d);
};
for (const s of CARPET_STRIPS) {
  if (s.dir === "h") for (let c = s.c0; c <= s.c1; c++) addCarpet(c, s.r, "h");
  else for (let r = s.r0; r <= s.r1; r++) addCarpet(s.c, r, "v");
}

/* ---------------- 画每一格 ---------------- */
for (let r = 0; r < H; r++) {
  for (let c = 0; c < W; c++) {
    const ox = c * TS, oy = r * TS;
    const R = rnd(c * 7919 + r * 104729 + 17);

    if (isOuterWall(c, r)) {
      // 外墙：红木 + 顶部阴影 + 竖向木板缝
      rect(ox, oy, TS, TS, C.wallOut);
      for (let i = 0; i < TS; i++) for (let j = 0; j < TS; j++) {
        const on = (i + j * 0.35 + R() * 2) | 0;
        if (on % 9 === 0) px(ox + i, oy + j, C.wallOutLo);
      }
      if (r === 0) rect(ox, oy, TS, 7, C.wallOutLo);
      if (r === H - 1) rect(ox, oy + TS - 4, TS, 4, C.wallOutLo);
      if (c === 0) rect(ox, oy, 3, TS, C.wallOutLo);
      if (c === W - 1) rect(ox + TS - 3, oy, 3, TS, C.wallOutLo);
      continue;
    }
    if (isInnerWall(c, r) || isInnerWallH(c, r)) {
      // 内隔墙：暗红木 + 门框（门洞两侧各一格加高）
      rect(ox, oy, TS, TS, C.wallIn);
      for (let i = 0; i < TS; i++) for (let j = 0; j < TS; j++) {
        const on = (i * 0.6 + j * 0.2 + R() * 2) | 0;
        if (on % 11 === 0) px(ox + i, oy + j, C.wallInLo);
      }
      rect(ox, oy, TS, 4, C.wallInHi);
      // 门洞：上下各一格做门框
      const gap = PART[c];
      if (gap && (r === gap[0] - 1 || r === gap[1] + 1)) {
        rect(ox + 2, oy, TS - 4, TS, C.wallInHi);
        rect(ox + 4, oy + 2, TS - 8, TS - 4, C.black);
      }
      // 划痕墙（col 20 的上半段）：墙上二十三道划痕 —— 数到二十三就断了
      if (c === 20 && r >= 2 && r <= 7) {
        for (let k = 0; k < 23; k++) {
          const sx = ox + 3 + (k % 7) * 4;
          const sy = oy + 4 + ((k / 7) | 0) * 9;
          for (let j = 0; j < 6; j++) px(sx + (j > 3 ? 1 : 0), sy + j, C.paperSh);
        }
      }
      continue;
    }
    if (isCurtain(c, r)) {
      // ★ 内堂帘门：一道能穿过去的红帘（踩进去 = 违规「别进内堂」）
      rect(ox, oy, TS, TS, C.curtain);
      for (let i = 0; i < TS; i += 6) {
        rect(ox + i, oy, 2, TS, C.curtainLo);
        rect(ox + i + 2, oy, 1, TS, C.curtainHi);
      }
      // 帘上贴的金色对联（「新人未至」）
      rect(ox + 12, oy + 5, 8, 22, C.gold);
      for (let j = 0; j < 4; j++) rect(ox + 14, oy + 9 + j * 5, 4, 2, C.wallOut);
      continue;
    }

    // 地板
    const kind = detailAt.get(`${c},${r}`);
    const baseCol = (c * 7 + r * 13) % 3 === 0 ? C.floorC : (c + r) % 2 === 0 ? C.floorA : C.floorB;
    if (base) {
      // ★ AI 底图：地面材质与光影氛围由原型插画承担
      blitBase(ox, oy);
    } else {
      rect(ox, oy, TS, TS, baseCol);
      // 地砖缝
      for (let i = 0; i < TS; i += 16) rect(ox + i, oy, 1, TS, C.floorC);
      for (let j = 0; j < TS; j += 16) rect(ox, oy + j, TS, 1, C.floorC);
      for (let i = 0; i < TS; i++) for (let j = 0; j < TS; j++) if (R() < 0.06) px(ox + i, oy + j, C.floorC);
    }

    // ★ 内堂地面：压暗（内堂 = 禁区，终点气氛更暗）
    if (c >= INNER.c0 && c <= INNER.c1 && r >= INNER.r0 && r <= INNER.r1) {
      rect(ox, oy, TS, TS, C.floorC, 165);
    }

    // ★ 红毯：按动线集合铺，**半透明**保留底图质感，轮廓自动描边
    const cd = carpetAt.get(`${c},${r}`);
    if (cd) {
      rect(ox, oy, TS, TS, C.carpet, 142);
      // 条纹：横段画竖纹、纵段画横纹（转角两种都画，接缝自然）
      if (cd.includes("h")) for (let i = 0; i < TS; i += 16) rect(ox + i, oy, 2, TS, C.carpetHi, 92);
      if (cd.includes("v")) for (let j = 0; j < TS; j += 16) rect(ox, oy + j, TS, 2, C.carpetHi, 92);
      // 描边：邻格不是毯子时才画 → 轮廓沿动线闭合（含转角与门口）
      const edge = (nx, ny, x, y, w, h) => {
        if (carpetAt.has(`${nx},${ny}`)) return;
        rect(x, y, w, h, C.carpetLo, 140);
      };
      edge(c, r - 1, ox, oy, TS, 2);
      edge(c, r + 1, ox, oy + TS - 2, TS, 2);
      edge(c - 1, r, ox, oy, 2, TS);
      edge(c + 1, r, ox + TS - 2, oy, 2, TS);
    }

    if (!kind) continue;

    if (kind === "sedan") {
      // 空轿子：暗红轿厢 + 弧顶 + 两根金扛杆
      rect(ox + 5, oy + 8, 22, 20, C.curtain);
      rect(ox + 7, oy + 10, 18, 16, C.curtainLo);
      rect(ox + 4, oy + 4, 24, 6, C.curtain);
      for (let i = 0; i < 24; i++) rect(ox + 4 + i, oy + 4, 1, 6, C.curtainHi);
      rect(ox + 2, oy + 16, 3, 3, C.gold);
      rect(ox + 27, oy + 16, 3, 3, C.gold);
      rect(ox + 12, oy + 12, 8, 2, C.gold);
    } else if (kind === "paper") {
      // 纸人：一堆白纸糊的童像（嘴上贴着「噤声」纸条）
      for (let k = 0; k < 3; k++) {
        const cx = ox + 8 + ((k * 7 + (R() * 4 | 0)) % 16);
        const cy = oy + 12 + ((k * 5) % 10);
        disc(cx, cy, 4, C.paper);
        disc(cx - 1, cy - 1, 1, C.black);
        disc(cx + 1, cy - 1, 1, C.black);
        rect(cx - 2, cy + 3, 4, 1, C.paperSh);
      }
      rect(ox + 12, oy + 22, 9, 4, C.paper);
    } else if (kind === "shelf") {
      // 货架：一排红漆嫁妆盒
      rect(ox + 2, oy + 6, 28, 16, C.wallInLo);
      rect(ox + 4, oy + 8, 24, 12, C.curtain);
      rect(ox + 4, oy + 8, 24, 2, C.gold);
      for (let i = 0; i < 24; i += 6) rect(ox + 4 + i, oy + 10, 1, 10, C.curtainLo);
    } else if (kind === "chest") {
      // 嫁妆箱：红漆箱 + 金包角
      rect(ox + 5, oy + 10, 22, 16, C.curtain);
      rect(ox + 5, oy + 10, 22, 3, C.curtainHi);
      rect(ox + 5, oy + 17, 22, 2, C.gold);
      rect(ox + 15, oy + 12, 3, 12, C.gold);
      rect(ox + 7, oy + 12, 2, 2, C.goldHi);
      rect(ox + 23, oy + 12, 2, 2, C.goldHi);
    } else if (kind === "candle") {
      // 红烛：一支没点的红烛 + 微弱暖光
      for (let i = 0; i < TS; i++) for (let j = 0; j < TS; j++) {
        const d = Math.hypot(i - 16, j - 14);
        if (d < 14) px(ox + i, oy + j, C.candleDim, Math.max(0, 34 - d * 2));
      }
      rect(ox + 13, oy + 10, 6, 16, C.wax);
      rect(ox + 13, oy + 10, 2, 16, C.candle);
      rect(ox + 14, oy + 6, 4, 5, C.goldHi);
    } else if (kind === "notice") {
      // 旧喜帖：贴在地上的红纸
      rect(ox + 8, oy + 10, 16, 13, C.curtain);
      rect(ox + 10, oy + 12, 12, 9, C.curtainHi);
      for (let j = 0; j < 4; j++) rect(ox + 12, oy + 13 + j * 2, 8, 1, C.gold);
    } else if (kind === "mirror") {
      // 铜镜：墙上的旧镜子
      ring(ox + 16, oy + 16, 12, C.gold, 255, 3);
      disc(ox + 16, oy + 16, 10, C.mirror);
      disc(ox + 13, oy + 13, 4, C.mirrorHi);
      rect(ox + 10, oy + 27, 12, 3, C.gold);
    } else if (kind === "watchman") {
      // 守夜人：提一盏灭着的灯
      rect(ox + 11, oy + 14, 10, 14, C.black);
      disc(ox + 16, oy + 10, 5, C.paperSh);
      rect(ox + 20, oy + 16, 2, 12, C.wallOutHi);
      rect(ox + 19, oy + 26, 5, 5, C.wallInLo);
    } else if (kind === "matchmaker") {
      // 媒婆：满面皱纹的老妪
      disc(ox + 16, oy + 12, 6, C.paperSh);
      rect(ox + 10, oy + 16, 13, 12, C.wallOut);
      rect(ox + 12, oy + 18, 9, 4, C.gold);
      disc(ox + 14, oy + 11, 1, C.black);
      disc(ox + 18, oy + 11, 1, C.black);
    } else if (kind === "bride") {
      // 红衣新娘：盖头遮脸的人形
      disc(ox + 16, oy + 11, 6, C.veil);
      rect(ox + 10, oy + 15, 13, 16, C.bride);
      rect(ox + 8, oy + 18, 17, 13, C.bride);
      for (let i = 0; i < 17; i += 5) rect(ox + 8 + i, oy + 18, 1, 13, C.brideHi);
      rect(ox + 12, oy + 9, 9, 6, C.veil);
    }
  }
}

/* ---------------- 写文件 ---------------- */
fs.mkdirSync(IMG_DIR, { recursive: true });
fs.writeFileSync(path.join(IMG_DIR, "redBride.png"), encodePng(Wpx, Hpx, buf));

/* ---------------- Tiled 地图 ---------------- */
const gidOf = (c, r) => 1 + r * W + c;
const obj = (c, r, extra) => Object.assign({
  id: 0, x: c * TS, y: (r + 1) * TS, width: TS, height: TS, rotation: 0, visible: true,
}, extra);
const prop = (name, type, value) => ({ name, type, value });

const objects = [
  obj(1, 18, {
    name: "出生点", point: true,
    properties: [prop("entity_type", "string", "SPAWN_POINT")],
  }),
  obj(30, 17, {
    name: "离开副本", gid: gidOf(30, 17),
    properties: [
      prop("entity_type", "string", "LEVEL_TRANSITION"),
      prop("portalID", "string", "exit:dungeon"),
      prop("full_name", "string", "离开副本"),
    ],
  }),
  // 嫁妆箱（loot / count 规则的载体）
  obj(12, 12, {
    name: "嫁妆箱", gid: gidOf(12, 12),
    properties: [prop("entity_type", "string", "CHEST"), prop("tier", "int", 1)],
  }),
  obj(17, 12, {
    name: "嫁妆箱2", gid: gidOf(17, 12),
    properties: [prop("entity_type", "string", "CHEST"), prop("tier", "int", 1)],
  }),
  // 交互点
  obj(2, 16, {
    name: "轿子",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "空轿子。轿杆是热的 —— 刚才还有人抬过。"),
      prop("dungeon_interact_action", "string", "story"),
      prop("dungeon_story_seq", "int", 0),
      prop("full_name", "string", "轿子"),
    ],
  }),
  obj(4, 4, {
    name: "纸人堆",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "一堆白纸糊的童像，嘴上都贴着「噤声」纸条。"),
      prop("dungeon_interact_action", "string", "explore"),
      prop("full_name", "string", "纸人堆"),
    ],
  }),
  obj(15, 8, {
    name: "红烛",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "一支还没点的红烛。烛台是热的。"),
      prop("dungeon_interact_action", "string", "toggle"),
      prop("init_state", "string", "off"),
      prop("full_name", "string", "红烛"),
    ],
  }),
  obj(10, 14, {
    name: "喜帖",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "烛灭之前，别让她看见光。——落款是一个时辰前"),
      prop("dungeon_interact_action", "string", "truth"),
      prop("full_name", "string", "喜帖"),
    ],
  }),
  obj(21, 4, {
    name: "划痕墙",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "墙上每隔一格一道划痕。你数到第二十三道，就数不下去了。"),
      prop("dungeon_interact_action", "string", "truth"),
      prop("full_name", "string", "划痕墙"),
    ],
  }),
  obj(27, 9, {
    name: "铜镜",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "镜里的人穿着同一件嫁衣。"),
      prop("dungeon_interact_action", "string", "truth"),
      prop("full_name", "string", "铜镜"),
    ],
  }),
  // NPC（给线索的旁观者）
  obj(6, 10, {
    name: "守夜人",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "他提着一盏灭着的灯，一直在看墙上的划痕。"),
      prop("dungeon_interact_action", "string", "talk"),
      prop("full_name", "string", "守夜人"),
    ],
  }),
  obj(16, 6, {
    name: "媒婆",
    properties: [
      prop("entity_type", "string", "NPC"),
      prop("dungeon_interact", "bool", true),
      prop("dungeon_interact_desc", "string", "一个满面皱纹的老妪，正在数货架上的嫁妆盒。"),
      prop("dungeon_interact_action", "string", "talk"),
      prop("full_name", "string", "媒婆"),
    ],
  }),
];
objects.forEach((o, i) => { o.id = i + 1; });

const ground = [];
for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) ground.push(gidOf(c, r));

/* ★ 碰撞掩码：地图级手工阻挡（row-major，1 = 不可通行）
 *   为什么不用图集属性：图集是 32×20 的整幅切图，没有 tile 属性表；
 *   而 gid → compiled_dawnlike 的属性表是完全错位的（gid 1..640 撞上公共图集），
 *   会凭空长出空气墙。★ 所以声明 ignoreTileFlags：碰撞只信这份掩码，
 *   与图集彻底脱钩 —— 换 AI 底图 / 换皮都不会破坏玩法几何。
 *   红帘（col 25, rows 1-5）**不阻挡**：它是「能穿过去的红帘」，
 *   踩进去 = 触发「别进内堂」违规规则，而不是撞墙。
 */
const blockedCells = [];
for (let r = 0; r < H; r++) {
  for (let c = 0; c < W; c++) {
    const b = (isOuterWall(c, r) || isInnerWall(c, r) || isInnerWallH(c, r)) ? 1 : 0;
    blockedCells.push(b);
  }
}
const blockedCount = blockedCells.reduce((a, b) => a + b, 0);

const tiled = {
  type: "map",
  version: 1,
  tiledversion: "1.10.2",
  orientation: "orthogonal",
  renderorder: "right-down",
  infinite: false,
  width: W,
  height: H,
  tilewidth: TS,
  tileheight: TS,
  nextlayerid: 4,
  nextobjectid: objects.length + 1,
  name: "喜鹊楼",
  ignoreTileFlags: true,
  blockedCells,
  tilesets: [{
    firstgid: 1,
    image: "../images/dungeon/redBride.png",
    imagewidth: Wpx,
    imageheight: Hpx,
    columns: W,
  }],
  layers: [
    { type: "tilelayer", name: "Ground", width: W, height: H, data: ground },
    { type: "tilelayer", name: "Props", width: W, height: H, data: new Array(W * H).fill(0) },
    { type: "objectgroup", name: "Actors", objects },
  ],
};
fs.writeFileSync(path.join(OUT_DIR, "redBride.json"), JSON.stringify(tiled, null, 1));
console.log("生成完成：redBride.png（%dx%d） + redBride.json（%d 个对象，阻挡格 %d/%d）",
  Wpx, Hpx, objects.length, blockedCount, W * H);
