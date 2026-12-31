import { defineConfig, loadEnv, Plugin } from "vite";
import { resolve, join } from "path";
import { readFileSync, existsSync, statSync, readdirSync, writeFileSync, unlinkSync, rmdirSync } from "fs";
import http from "http";
import { spawnSync } from "child_process";
import { deflateRawSync } from "node:zlib";
import { transformSync as esbuildTransformSync } from "esbuild";
// @ts-ignore
import vue from "@vitejs/plugin-vue";
import { viteSingleFile } from "vite-plugin-singlefile";

// 解析 ../.env（不在 vue/ 子目录）里的 game_app_service_url / auth_token / sessionId
// 不引入 dotenv 依赖（vue/package.json 没有），手写一个轻量解析
function loadDotenvLight(envPath: string): void {
  if (!existsSync(envPath)) return;
  try {
    const content = readFileSync(envPath, "utf-8");
    for (const raw of content.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 0) continue;
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      // 去引号
      if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!(k in process.env)) process.env[k] = v;
    }
  } catch {}
}
// ★ ESM 模式下 __dirname 不可用，用 import.meta.url 算
import { fileURLToPath } from "url";
const __filename = fileURLToPath(import.meta.url);
const __dirname = fileURLToPath(new URL(".", import.meta.url));
// .env 在 toonflow-game-plugins/ 根目录（vue → convoy-doomsday → plugins → toonflow-game-plugins）
{
  const envPath = resolve(__dirname, "../../../.env");
  loadDotenvLight(envPath);
}

/* ============================================================
   ★ .tbg 现场打包（dev 免安装调试，2026-10-25）
   ------------------------------------------------------------
   背景：dev-host 的 seedStoryVisualMap() 只认磁盘上的 <故事>.tbg；
   地图集是「目录」形态（maps/ + images/ + compiled_dawnlike.json …）时
   没有 .tbg → 模板 map_visual:<故事> 播种失败 → 前端 bundle=null →
   listLevelNames() 空 → 地图面板「全部地图」只剩当前关（实测）。
   原先只能靠 python -m toon_plugins … -build 手动打包，违背
   「npm run debug 不需要安装就能直接调试地图集」。

   做法：story-data 中间件收到 .tbg 请求时，用同目录的源目录现场打成 zip
   （规则与 cli.py build_tbg_file 完全一致：ZIP_DEFLATED、跳过
   test_data/__pycache__/node_modules/.git、arcname 相对源目录）。
   写盘策略（零破坏）：
     · 磁盘上没有 <故事>.tbg → 写 <故事>.tbg（与 CLI -build 同名同位置）；
     · 磁盘上已有但源目录更新 → 写 <故事>.tbg.devcache 旁路包，不覆盖已有 .tbg。
   源目录有文件更新（mtime 比包新）时自动重打，保证「地图编辑器改完 → 刷新即见」不回退。
   ============================================================ */
// 运行时只消费 maps/ images/ events/ data/ overrides/ 等正式素材；
// .cache（切片/渲染临时图）、bak（历史备份）、previews（概念参考稿）不随包分发，
// 否则临时大图会把包撑到上百 MB，触发服务端 413 Payload Too Large。
const TBG_SKIP_DIRS = new Set(["test_data", "__pycache__", "node_modules", ".git", ".cache", "bak", "previews"]);

/** 单文件跳过：原图 master、历史备份、已生成的包本体、文档表（与 CLI build_tbg_file 口径一致） */
function tbgSkipFile(fn: string): boolean {
  const low = fn.toLowerCase();
  if (fn === "data.xlsx") return true;
  if (low.endsWith(".original.png") || low.endsWith(".tbg") || low.endsWith(".tbg.devcache") || low.endsWith(".bak")) return true;
  if (fn.includes(".pre-")) return true;
  return false;
}

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 目录 → zip Buffer（local file header + 数据 + 中央目录 + EOCD；store/deflate-raw 自选） */
function zipDirToBuffer(dir: string): Buffer {
  const entries: { name: string; data: Buffer }[] = [];
  const walk = (rel: string): void => {
    const abs = rel ? join(dir, rel) : dir;
    for (const fn of readdirSync(abs)) {
      if (TBG_SKIP_DIRS.has(fn)) continue;
      const childRel = rel ? rel + "/" + fn : fn;
      if (statSync(join(dir, childRel)).isDirectory()) walk(childRel);
      else if (!tbgSkipFile(fn)) entries.push({ name: childRel, data: readFileSync(join(dir, childRel)) });
    }
  };
  walk("");
  // DOS 时间戳固定为 2024-01-01 00:00（解析方不依赖真实 mtime）
  const dosTime = 0;
  const dosDate = ((2024 - 1980) << 9) | (1 << 5) | 1;
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const crc = crc32(e.data);
    const comp = deflateRawSync(e.data, { level: 6 });
    const store = comp.length >= e.data.length;
    const method = store ? 0 : 8;
    const payload = store ? e.data : comp;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, payload);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += 30 + nameBuf.length + payload.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

/** 目录内最新文件 mtime（ms）；空目录返回 0 */
function dirNewestMtimeMs(dir: string): number {
  let newest = 0;
  const walk = (rel: string): void => {
    const abs = rel ? join(dir, rel) : dir;
    for (const fn of readdirSync(abs)) {
      if (TBG_SKIP_DIRS.has(fn)) continue;
      const childRel = rel ? rel + "/" + fn : fn;
      const st = statSync(join(dir, childRel));
      if (st.isDirectory()) walk(childRel);
      else if (!tbgSkipFile(fn) && st.mtimeMs > newest) newest = st.mtimeMs;
    }
  };
  walk("");
  return newest;
}

/**
 * 确保 <故事>.tbg 可用：不存在 / 源目录比它新（地图改过）→ 用同目录源现场打包。
 * 仅当同目录源存在且含 maps/ 子目录（确认是地图集）时才动手，其余返回 false
 * （调用方按 404 处理，行为与改造前一致）。
 *
 * ★ 写盘策略（2026-10-25 修正）：
 *   ① 磁盘上**没有** <故事>.tbg → 写 <故事>.tbg（与 python -m toon_plugins … -build 同名同位置，
 *      后续 CLI 操作照常识别它）。
 *   ② 磁盘上**已有** <故事>.tbg 但源目录比它新 → **不动它**，改写 <故事>.tbg.devcache
 *      （dev 专用旁路文件），HTTP 返回这个最新包。
 *      原因：已有 .tbg 是用户手工/CLI 打的产物（可能含手工调整），dev 调试不该静默覆盖；
 *      旁路文件保证「改完地图刷新即见」的新鲜度，同时零破坏。
 * @returns true = 现在有可用的包（原始 .tbg 或 dev 旁路包）
 */
function ensureTbgBuilt(tbgPath: string): { ok: boolean; servedPath: string } {
  const fail = { ok: false, servedPath: tbgPath };
  try {
    const srcDir = tbgPath.replace(/\.tbg$/i, "");
    if (!existsSync(srcDir) || !statSync(srcDir).isDirectory()) return fail;
    if (!existsSync(join(srcDir, "maps")) || !statSync(join(srcDir, "maps")).isDirectory()) return fail;
    const devCache = tbgPath.replace(/\.tbg$/i, "") + ".tbg.devcache";
    const hasTbg = existsSync(tbgPath);
    if (hasTbg && dirNewestMtimeMs(srcDir) <= statSync(tbgPath).mtimeMs) {
      return { ok: true, servedPath: tbgPath };   // 已有 .tbg 且新鲜 → 直接用它
    }
    if (!hasTbg) {
      // ① 首次：写标准 .tbg（与 CLI -build 同名同位置）
      const buf = zipDirToBuffer(srcDir);
      writeFileSync(tbgPath, buf);
      console.log(
        `[story-data] 已现场打包 .tbg：${tbgPath}（${(buf.length / 1048576).toFixed(1)}MB，首次自动打包；` +
        `等同 python -m toon_plugins … -build）`,
      );
      return { ok: true, servedPath: tbgPath };
    }
    // ② 已有 .tbg 但源更新 → 写 dev 旁路包，不覆盖用户产物
    if (existsSync(devCache) && dirNewestMtimeMs(srcDir) <= statSync(devCache).mtimeMs) {
      return { ok: true, servedPath: devCache };  // 旁路包已新鲜
    }
    const buf = zipDirToBuffer(srcDir);
    writeFileSync(devCache, buf);
    console.log(
      `[story-data] 源目录有更新 → 现场打包到 dev 旁路包（不覆盖已有 .tbg）：${devCache}` +
      `（${(buf.length / 1048576).toFixed(1)}MB）；原 .tbg 保持不变`,
    );
    return { ok: true, servedPath: devCache };
  } catch (e) {
    console.warn("[story-data] .tbg 现场打包失败：", e);
    return fail;
  }
}

/** esbuild 剥 TS 类型：只转译不打包（import type 行由引擎侧剥除） */
function transformSyncEsbuild(_unused: unknown, code: string): string {
  return esbuildTransformSync(code, {
    loader: "ts",
    format: "esm",
    target: "es2020",
    charset: "utf8",
  }).code;
}

/** 故事目录读取中间件：/story-data/<storyName>/... → 读取对应文件 */
function storyDataPlugin(workshopsRoot: string): Plugin {
  return {
    name: "story-data",
    configureServer(server) {
      server.middlewares.use("/story-data", (req, res) => {
        // ★ 必须先剥掉查询串：客户端会带 cache-busting 参数（?_=<时间戳>），
        //   连进路径里 existsSync 永远 false → 404。
        //   （connect 的 use("/story-data") 已剥掉挂载前缀，req.url 形如 "/<故事>/..."）
        const urlPath = (req.url || "").split("?")[0].split("#")[0];
        const filePath = resolve(workshopsRoot, decodeURIComponent(urlPath.replace(/^\//, "")));
        if (!filePath.startsWith(workshopsRoot)) {
          res.statusCode = 403;
          res.end("Forbidden");
          return;
        }
        // ★ dev 免安装调试：.tbg 请求 → 若磁盘上没有、或源目录比它新（地图改过），
        //   就用同目录源现场打包（见 ensureTbgBuilt），再走下面的二进制分支返回。
        //   必须放在 existsSync 判断之前，否则旧 .tbg 永远命中、源目录改动不生效。
        //   servedPath 可能是 dev 旁路包（<故事>.tbg.devcache）——读它、不读原始 .tbg。
        let readPath = filePath;
        if (/\.tbg$/i.test(filePath)) {
          const r = ensureTbgBuilt(filePath);
          if (!r.ok) {
            res.statusCode = 404;
            res.end("Not found: " + filePath);
            return;
          }
          readPath = r.servedPath;
        } else if (!existsSync(filePath)) {
          res.statusCode = 404;
          res.end("Not found: " + filePath);
          return;
        }
        // ★ 二进制资源（.tbg 是 base64+zip 的视觉地图包）必须按 Buffer 原样回，
        //   不能 readFileSync(...,"utf-8") —— 非法字节会被替换成 U+FFFD，zip 直接损坏。
        if (/\.(tbg|zip|png|jpg|jpeg|webp|tmx|tsx|bin)$/i.test(filePath)) {
          try {
            const buf = readFileSync(readPath);
            // ★ 图片必须给正确的 Content-Type，否则浏览器 <img> 解码失败，
            //   canvas 画不出图集（表现为「游戏里没图」而非报错）。
            //   2026-10-22：dev 图集走 /story-data 实时读本地最新，必须 image/png。
            const ext = readPath.slice(readPath.lastIndexOf(".") + 1).toLowerCase();
            const mime: Record<string, string> = {
              png: "image/png",
              jpg: "image/jpeg",
              jpeg: "image/jpeg",
              webp: "image/webp",
              gif: "image/gif",
              tmx: "application/xml",
              tsx: "application/xml",
            };
            res.setHeader("Content-Type", mime[ext] || "application/octet-stream");
            res.setHeader("Content-Length", String(buf.length));
            // ★ 不缓存：编辑器改完图集后刷新页面必须拿到最新字节
            res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
            // ★ .tbg 附带包文件 mtime（dev-host seedStoryVisualMap 据此判断「磁盘包已更新，
            //   localStorage 里的旧播种必须重打」——旧实现见 key 存在就跳过，地图改了
            //   重打包后 dev 里永远用旧包，表现为「新加的假人/地图内容不出现」）。
            if (/\.tbg$/i.test(filePath)) {
              try { res.setHeader("X-Tbg-Mtime", String(Math.round(statSync(readPath).mtimeMs))); } catch { /* ignore */ }
            }
            res.end(buf);
          } catch (e) {
            res.statusCode = 500;
            res.end(String(e));
          }
          return;
        }
        try {
          // ★ .ts 脚本请求（事件引擎 run_script 动态加载）：必须先转译成纯 JS 再回——
          //   引擎侧用 new Function 执行，浏览器不吃 TS 类型标注（ctx: Ctx 会 SyntaxError）。
          //   转译 = 仅剥类型（strip-types），不做模块化：import type 行由引擎侧剥除。
          //   用 esbuild transform（vite 自带依赖）；失败则原样回 .ts（引擎侧会报编译错误）。
          if (/\.ts$/i.test(filePath)) {
            try {
              const src = readFileSync(filePath, "utf-8");
              const out = transformSyncEsbuild(null, src);
              res.setHeader("Content-Type", "application/javascript; charset=utf-8");
              res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
              res.end(out);
              return;
            } catch (e) {
              console.warn("[story-data] .ts 转译失败，回退原文:", filePath, e);
              // 失败继续走下面的原文分支
            }
          }
          const content = readFileSync(filePath, "utf-8");
          res.setHeader("Content-Type", "application/json");
          res.end(content);
        } catch (e) {
          res.statusCode = 500;
          res.end(String(e));
        }
      });
    },
  };
}

/** dev-host 中间件：当 CONN=1 时，提供一个内嵌 iframe + JS 模拟宿主的 HTML。
 *  关键：dev-host 通过 /story-data/<storyName>/... 读取真实 test_state.json（和插件本体同一份数据）。
 *  如果 STORY 没传 / 文件不存在 → 直接报错，连不上。 */
function devHostPlugin(conn: string, story: string): Plugin {
  return {
    name: "dev-host",
    configureServer(server) {
      if (!conn || conn === "0" || conn === "false") return;
      const STORY = story || "";
      // test_state.json 仍由 legacy field-survival 故事数据目录维护；视觉地图包 / .tbg
      // 则由 convoy-doomsday 目录维护，二者不能共用同一个 story-data 根。
      const storyUrl = STORY
        ? `/story-data/toonflow-field-survival/map_design/${encodeURIComponent(STORY)}/test_data/test_state.json`
        : "";
      // ★ 服务器代理：/toon-api/* → {SERVICE_URL}/*（避免浏览器跨域）
      //   并把 auth_token 注入到 Authorization header
      const SERVICE_URL = process.env.game_app_service_url || "http://localhost:60002";
      const AUTH_TOKEN = process.env.auth_token || "";
      // ★ 真实插件入口文件：--conn 拟真宿主桩直接加载它执行（薄宿主策略）。
      //   桩只负责「网络代理 + 传参 + 回推 state」，游戏/系统面板全部逻辑走 entry.js，
      //   保证 --conn 调试链路与「插件安装后」链路行为一致。
      const ENTRY_PATH = resolve(__dirname, "../entry.js");
      /* ★★ 2026-12-27 端点 /dev-entry.js：**直读磁盘**返回 entry.js 源码（不走 vite 的 transform）。
       *   为什么必须有这个端点（真因，踩坑实测）：
       *   vite 对 /@fs/*.js 的 transform 结果按**文件路径**缓存，而 server.watch.ignored
       *   忽略了 entry.js → 这份缓存**永不失效** → 页面无论怎么加 ?v= 参数重新 import，
       *   拿到的都是**首次 transform 的旧内容** → 「重编 entry.ts 后改了不生效」，
       *   且热更新日志会打印「已热更新」但行为没变（假成功）。
       *   这里绕开 vite 的模块图：中间件每次请求都读磁盘原文 → 永远是最新构建。
       *   不影响 vite 的 watcher / full-reload 行为（entry.js 仍被 server.watch.ignored 忽略，
       *   保持「重编不杀对局」这条承重不变量）。
       *   桩页面改用它：import("/dev-entry.js?v=" + bust)。 */
      server.middlewares.use("/dev-entry.js", (_req, res) => {
        try {
          const code = readFileSync(ENTRY_PATH, "utf8");
          res.setHeader("Content-Type", "application/javascript; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          // ETag：桩的热更新轮询靠 HEAD 比对版本（mtime+size），变了就换新模块
          try {
            const st = statSync(ENTRY_PATH);
            res.setHeader("ETag", '"' + String(st.mtimeMs) + "-" + String(st.size) + '"');
          } catch { /* stat 失败就不给 ETag（轮询会跳过） */ }
          res.end(code);
        } catch (e: any) {
          res.statusCode = 500;
          res.end("// dev-entry.js 读取失败: " + String(e?.message || e));
        }
      });
      // ★ 一致性保证（2026-10-08 优化方案）：vite 启动时调后端 /plugin/rebuild
      //   触发 esbuild 现编 entry.ts → 清 entryModuleCache。
      //   失败仅 log，不阻塞 vite 启动。
      //   补：仓库侧的 entry.js 也要现编（dev-host 直接 import 它，不重编就
      //   跟 user-side 的安装副本脱节）。失败仅 log，不阻塞 vite 启动。
      try {
        const repoEntryTs = resolve(__dirname, "../entry.ts");
        const repoEntryJs = resolve(__dirname, "../entry.js");
        if (existsSync(repoEntryTs)) {
          // ★ 2026-10-19：原 spawnSync("npx", ...) 在 dev-host 子进程 PATH 下 ENOENT。
          //   优先级：① node + esbuild/bin/esbuild（真 CLI；★ 不能走 lib/main.js——
          //            那是库入口不是 CLI，跑它 exit 0 但什么都不写，曾让这里的
          //            「现编」静默变 no-op）→
          //            ② 项目内 .bin/esbuild.cmd + shell:true → ③ spawnSync("npx") 兜底
          //   校验：只看 exit code 不够（main.js 就是 exit 0 不干活），必须确认
          //   entry.js 的 mtime 真的前进过，否则换下一个候选。
          const esbuildCands: Array<{ cmd: string; args: string[]; shell?: boolean }> = [
            { cmd: process.execPath, args: [resolve(__dirname, "node_modules/esbuild/bin/esbuild"), repoEntryTs, "--outfile=" + repoEntryJs, "--bundle=true", "--format=esm", "--target=es2020", "--charset=utf8"] },
            { cmd: resolve(__dirname, "node_modules/.bin/esbuild.cmd"), args: [repoEntryTs, "--outfile=" + repoEntryJs, "--bundle=true", "--format=esm", "--target=es2020", "--charset=utf8"], shell: true },
            { cmd: "npx", args: ["--no-install", "esbuild", repoEntryTs, "--outfile=" + repoEntryJs, "--bundle=true", "--format=esm", "--target=es2020", "--charset=utf8"], shell: process.platform === "win32" },
          ];
          const before = existsSync(repoEntryJs) ? statSync(repoEntryJs).mtimeMs : 0;
          let built = false;
          let lastErr = "";
          for (const c of esbuildCands) {
            if (!existsSync(c.cmd) && c.cmd !== "npx") continue;
            try {
              const r: { status: number | null; stderr?: Buffer | null; error?: Error } =
                spawnSync(c.cmd, c.args, { stdio: ["ignore", "pipe", "pipe"], timeout: 30000, shell: !!c.shell });
              const after = existsSync(repoEntryJs) ? statSync(repoEntryJs).mtimeMs : 0;
              if (r.status === 0 && after > before) { built = true; break; }
              lastErr = r.stderr?.toString().slice(0, 200) ?? r.error?.message ?? ("exit=" + r.status + " mtime未变");
            } catch (e: any) { lastErr = e?.message ?? String(e); }
          }
          if (built) console.log("[dev-host] 仓库 entry.js 现编完成（" + repoEntryJs + "）");
          else console.log("[dev-host] 仓库 entry.js 现编失败（不影响启动）: " + lastErr);
        }
      } catch (e: any) {
        console.log("[dev-host] 仓库 entry.js 现编异常（不影响启动）: " + (e?.message ?? e));
      }
      try {
        const u = new URL("/plugin/rebuild", SERVICE_URL);
        const body = JSON.stringify({
          userId: 0,            // 后端 60002 路由会从 req.user 取（CLI 装的回退路径）
          pluginId: "com.toonflow.convoy-doomsday",
          reason: "vite:dev-host:startup",
        });
        const req = http.request({
          method: "POST",
          hostname: u.hostname,
          port: u.port || 80,
          path: u.pathname,
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
            ...(AUTH_TOKEN ? { Authorization: "Bearer " + AUTH_TOKEN } : {}),
          },
          timeout: 15000,
        }, (res) => {
          if (res.statusCode === 200) console.log("[dev-host] 插件入口一致性已保证（esbuild + 清缓存）");
          else console.log("[dev-host] /plugin/rebuild 返回 " + res.statusCode + "（不影响启动）");
        });
        req.on("error", (e) => console.log("[dev-host] rebuild 失败（不影响启动）: " + e.message));
        req.write(body); req.end();
      } catch (e: any) {
        console.log("[dev-host] rebuild 异常（不影响启动）: " + (e?.message ?? e));
      }
      // 通用代理：/toon-asset/<path> → {SERVICE_URL}/<path>（图片/音频等静态资源）
      server.middlewares.use("/toon-asset", (req, res, next) => {
        try {
          const targetPath = (req.url || "/").replace(/^\//, "");
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers[k] = v;
            else if (Array.isArray(v)) headers[k] = v.join(", ");
          }
          if (AUTH_TOKEN) headers["authorization"] = "Bearer " + AUTH_TOKEN;
          const proxyReq = http.request(
            {
              hostname: new URL(SERVICE_URL).hostname,
              port: new URL(SERVICE_URL).port || 80,
              method: req.method,
              path: "/" + targetPath,
              headers,
            },
            (proxyRes) => {
              res.statusCode = proxyRes.statusCode || 502;
              for (const [k, v] of Object.entries(proxyRes.headers)) {
                if (v) res.setHeader(k, v as any);
              }
              proxyRes.pipe(res);
            },
          );
          proxyReq.on("error", (err) => { res.statusCode = 502; res.end("proxy error: " + err.message); });
          req.pipe(proxyReq);
        } catch (e) { next(e as any); }
      });
      server.middlewares.use("/toon-api", (req, res, next) => {
        try {
          const u = new URL(req.url || "/", SERVICE_URL);
          const targetPath = u.pathname + u.search;
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") headers[k] = v;
            else if (Array.isArray(v)) headers[k] = v.join(", ");
          }
          // 注入 auth token
          if (AUTH_TOKEN) {
            headers["authorization"] = "Bearer " + AUTH_TOKEN;
          }
          // node fetch in vite middleware: 用 http module
          const proxyReq = http.request(
            {
              hostname: new URL(SERVICE_URL).hostname,
              port: new URL(SERVICE_URL).port || 80,
              method: req.method,
              path: targetPath,
              headers,
            },
            (proxyRes) => {
              res.statusCode = proxyRes.statusCode || 502;
              for (const [k, v] of Object.entries(proxyRes.headers)) {
                if (v) res.setHeader(k, v as any);
              }
              proxyRes.pipe(res);
            },
          );
          proxyReq.on("error", (err) => {
            res.statusCode = 502;
            res.end("proxy error: " + err.message);
          });
          req.pipe(proxyReq);
        } catch (e) {
          next(e as any);
        }
      });
      const PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>dev-host（拟真宿主桩）— ${STORY || "(no story)"}</title>
<style>
  html,body{height:100%;margin:0;padding:0;font-family:system-ui,sans-serif;background:#1a1a1a;color:#eee}
  #wrap{position:fixed;inset:0}
  iframe{width:100%;height:100%;border:0;display:block}
  #log{position:fixed;left:8px;bottom:8px;background:#000a;padding:0;border-radius:6px;font:12px monospace;max-width:60%;max-height:60vh;overflow:hidden;z-index:9;line-height:1.5;box-shadow:0 2px 12px #0006;user-select:none}
  #log-header{display:flex;align-items:center;gap:6px;padding:4px 8px;background:#111;border-radius:6px 6px 0 0;cursor:move}
  #log-header .log-title{color:#888;font-size:11px;flex:1}
  #log-toggle{background:none;border:1px solid #444;color:#888;padding:0 5px;border-radius:3px;font-size:11px;cursor:pointer;line-height:1.4}
  #log-body{padding:6px 10px;max-height:calc(30vh - 28px);overflow:auto;white-space:pre-wrap}
  #log.collapsed #log-body{display:none}
  #log.collapsed{max-height:none}
  #log.collapsed #log-header{border-radius:6px}
  #badge{position:fixed;right:34%;top:8px;background:#ff3e334d;color:#fff;padding:4px 10px;border-radius:4px;font:0.5rem monospace;z-index:9;max-width:60%;text-align:right}
  #error{position:fixed;inset:30px;display:none;align-items:center;justify-content:center;background:#1a1a1a;color:#f88;font:14px monospace;z-index:10;text-align:center;padding:40px;line-height:2}
</style>
</head>
<body>
<div id="wrap"><iframe id="game" src="/?__inner=1&pluginId=com.toonflow.convoy-doomsday&sessionId=dev-host&story=${encodeURIComponent(STORY)}"></iframe></div>
<div id="badge">dev-host (--conn ${STORY})</div>
<div id="error"></div>
<div id="log"><div id="log-header"><span class="log-title">📋 log</span><button id="log-toggle">−</button></div><div id="log-body"></div></div>
<script>
// ★ #log 可拖动 + 可折叠
(function () {
  const logEl = document.getElementById("log");
  const logBody = document.getElementById("log-body");
  const logToggle = document.getElementById("log-toggle");
  const logHeader = document.getElementById("log-header");

  // --- 折叠 ---
  let collapsed = false;
  logToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    collapsed = !collapsed;
    logEl.classList.toggle("collapsed", collapsed);
    logToggle.textContent = collapsed ? "+" : "−";
  });

  // --- 拖动 ---
  let dragging = false, dragOffX = 0, dragOffY = 0;
  logHeader.addEventListener("mousedown", (e) => {
    if (e.target === logToggle) return;
    dragging = true;
    const rect = logEl.getBoundingClientRect();
    dragOffX = e.clientX - rect.left;
    dragOffY = e.clientY - rect.top;
    logHeader.style.cursor = "grabbing";
  });
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    logEl.style.left = (e.clientX - dragOffX) + "px";
    logEl.style.top = (e.clientY - dragOffY) + "px";
    logEl.style.bottom = "auto";
    logEl.style.right = "auto";
  });
  document.addEventListener("mouseup", () => {
    if (dragging) { dragging = false; logHeader.style.cursor = "move"; }
  });
  logHeader.style.cursor = "move";
})();
const STORY = ${JSON.stringify(STORY)};
const STORY_URL = ${JSON.stringify(storyUrl)};
const SERVICE_URL = ${JSON.stringify(SERVICE_URL)};
// ★ 注入 auth token（从 ../.env 读），浏览器 fetch /toon-api 时自动带上
const AUTH_TOKEN = ${JSON.stringify(AUTH_TOKEN)};
// ★ 真实插件入口（绝对路径）——桩通过 vite /@fs 动态 import 它，执行与安装后一致的逻辑
const ENTRY_PATH = ${JSON.stringify(ENTRY_PATH.replace(/\\/g, "/"))};
window.__AUTH_TOKEN__ = AUTH_TOKEN;
window.__SERVICE_URL__ = SERVICE_URL;
// ★ 让 iframe 里能读到 window.__CONN__ / window.__STORY__（define 注入的是局部 const，运行时读不到）
window.__CONN__ = ${JSON.stringify(conn)};
window.__STORY__ = ${JSON.stringify(story)};
// ★ dev 模式：让游戏用「本地最新图集」（workshops/<故事>/images/compiled_tileset_32x32.png，
//   经 /story-data 中间件实时读盘）。地图编辑器改完贴图，重跑 npm run debug 立即可见，
//   无需任何复制/构建步骤。iframe 的 window 与 top 不同 → 下面还要往 iframe 注入一份。
window.__DEV_TILESET__ = "1";
let lastState = null;
// ============================================================
// ★ V2（2026-11-13）dev-host 桩的 V2 规则（与真机 entry.ts 逐条对齐）
//   —— 头顶徽章（仇恨感叹号 / 受击血滴+圆圈 / buff 血滴+圆圈）
//   —— 攻击范围指示区（circle=粉红圆形 / cone=粉红扇形）
//   —— 攻击形状判定（cone 只打面前）
//   ⚠️ 本段是**浏览器侧**代码（PAGE 模板里），不能用 TS 语法、不能 import
//      → 与 src/v2Stub.ts 是两份实现，改动必须**同步**。
//      （设计文档：md/curr_design/convoy-doomsday/技能特效设计/V2/技能特效设计V2.md）
// ============================================================
const V2_HURT_PLAYER_COLOR = "#ff8fc8";   // 玩家受击（粉红）
const V2_HURT_ENEMY_COLOR = "#ff4d4d";    // 敌怪受击（红）
const V2_BUFF_COLOR = "#5fe57a";          // buff 生效中（绿）
const V2_HURT_LABEL = "伤";
const V2_BUFF_LABEL = "buff";
const V2_SKILL_RANGE_M = 4;               // 远程攻击射程（米）
// ★ V2_2 射程分离（2026-11-14，与 entry.ts attackRangeOf 同口径）：近战 2m / 远程 4m
const V2_MELEE_RANGE_M = 2;
function v2AttackRangeOf(src) {
  return String((src && src.range) || "") === "ranged" ? V2_SKILL_RANGE_M : V2_MELEE_RANGE_M;
}
const V2_CONE_HALF_ANGLE_DEG = 30;        // 扇形半角（度）
const V2_RANGE_INDICATOR_TICKS = 12;      // 指示区存活 1.2s
const V2_HURT_BADGE_TICKS = 15;           // hurt 徽章存活 1.5s

function v2AngleDiffDeg(a, b) { return (((a - b) % 360) + 540) % 360 - 180; }

function v2InAttackRange(shape, fx, fy, facing, halfAngleDeg, tx, ty, radius) {
  const dx = tx - fx, dy = ty - fy;
  const d = Math.hypot(dx, dy);
  if (d > radius) return false;
  if (shape !== "cone") return true;
  if (d < 0.0001) return true;
  const targetAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return Math.abs(v2AngleDiffDeg(targetAngle, facing)) <= halfAngleDeg;
}

function v2AttackShape(src) { return String((src && src.attack_shape) || "") === "cone" ? "cone" : "circle"; }

function v2SetHeadBadge(st, ent, badge) {
  if (!ent) return;
  const list = Array.isArray(ent.headBadges) ? ent.headBadges.slice() : [];
  const idx = list.findIndex(b => b.kind === badge.kind);
  if (idx >= 0) list[idx] = badge; else list.push(badge);
  ent.headBadges = list.slice(-2);
}

function v2ClearHeadBadge(ent, kind) {
  if (!ent || !Array.isArray(ent.headBadges)) return;
  ent.headBadges = ent.headBadges.filter(b => b.kind !== kind);
}

function v2ApplyHurt(st, target, amount, src) {
  if (!target) return;
  const color = target.side === "enemy" ? V2_HURT_ENEMY_COLOR : V2_HURT_PLAYER_COLOR;
  st.floaters.push({
    id: "f" + st.tick + "_h" + Math.random().toString(36).slice(2, 6),
    text: "-" + Math.round(amount), x: target.x, y: target.y - 1.2,
    life: 20, kind: "damage", color,
  });
  v2SetHeadBadge(st, target, {
    kind: "hurt", color,
    icon: (src && src.icon) || undefined,
    label: (src && src.label) || V2_HURT_LABEL,
    bornTick: st.tick, expireTick: st.tick + V2_HURT_BADGE_TICKS,
  });
}

function v2ApplyBuff(st, ent, opts) {
  if (!ent || !opts || !opts.name) return;
  // ★ 验收修复（2026-11-14）：主计时改真实时间戳 buffUntilMs（挂机档 1Hz 下
  //   300tick=5 分钟「一直存在不消失」）；徽章 expireTick 仅作前端渐隐参考
  const durMs = opts.durationMs != null ? Math.max(1000, Math.round(opts.durationMs))
    : opts.durationTicks != null ? Math.max(1000, Math.round(opts.durationTicks * 100))
    : 30000;
  const durTicks = Math.max(1, Math.round(durMs / 100));
  const list = Array.isArray(ent.buffs) ? ent.buffs.slice() : [];
  if (!list.includes(opts.name)) list.push(opts.name);
  ent.buffs = list;
  ent.buffName = opts.name;
  ent.buffUntilTick = st.tick + durTicks;
  ent.buffUntilMs = Date.now() + durMs;
  v2SetHeadBadge(st, ent, {
    kind: "buff", color: V2_BUFF_COLOR,
    icon: opts.icon || undefined, label: V2_BUFF_LABEL,
    bornTick: st.tick, expireTick: st.tick + durTicks,
  });
}

function v2PushRangeIndicator(st, opts) {
  if (!Array.isArray(st.rangeIndicators)) st.rangeIndicators = [];
  const life = Math.max(1, Math.round(opts.lifeTicks || V2_RANGE_INDICATOR_TICKS));
  st.rangeIndicators.push({
    id: "ri_" + st.tick + "_" + Math.random().toString(36).slice(2, 6),
    shape: opts.shape, x: opts.x, y: opts.y, radius: opts.radius,
    facing: opts.facing, halfAngleDeg: opts.halfAngleDeg, life, total: life,
  });
  if (st.rangeIndicators.length > 8) st.rangeIndicators = st.rangeIndicators.slice(-8);
}

function v2TickCleanup(st, dec) {
  if (Array.isArray(st.rangeIndicators) && st.rangeIndicators.length) {
    st.rangeIndicators = st.rangeIndicators.filter(r => { r.life -= dec; return r.life > 0; });
  }
  for (const e of st.entities) {
    // ★ 验收修复（2026-11-14）：主判断改真实时间戳 buffUntilMs；buffUntilTick 保留兼容
    const _nowMs = Date.now();
    const buffExpired = (e.buffUntilMs != null && _nowMs >= e.buffUntilMs)
      || (e.buffUntilMs == null && e.buffUntilTick != null && st.tick >= e.buffUntilTick);
    if (buffExpired) {
      e.buffUntilMs = undefined;
      e.buffUntilTick = undefined;
      const bn = e.buffName || "";
      if (bn && Array.isArray(e.buffs)) e.buffs = e.buffs.filter(n => n !== bn);
      e.buffName = undefined;
      v2ClearHeadBadge(e, "buff");
    }
    if (Array.isArray(e.headBadges) && e.headBadges.length) {
      const keep = e.headBadges.filter(b => b.expireTick == null || b.expireTick > st.tick);
      if (keep.length !== e.headBadges.length) e.headBadges = keep;
    }
  }
}

// ★ V2_2（2026-11-13）改造5/6：特效密度裁剪 —— 与 entry.ts pushVfx 内联逻辑逐条对齐
//   （改动必须两处同步）：每实体最多 3 个（第 4 个挤掉最旧）、野怪（side=enemy）
//   特效全局最多 5 个。dev-host 在每 tick 衰减后调用一次（push 散装无统一入口）。
function vfxPruneDensity(st) {
  const arr = st.vfx;
  if (!Array.isArray(arr) || !arr.length) return;
  const sideOf = new Map();
  for (const e of st.entities) sideOf.set(String(e.id), e.side);
  const MAX_PER_ENTITY = 3;
  const MAX_MOB_TOTAL = 5;
  const perEnt = new Map();
  let mobCount = 0;
  const keep = [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    const entKey = v.entityId != null ? String(v.entityId) : null;
    if (entKey != null) {
      const cnt = perEnt.get(entKey) || 0;
      if (cnt >= MAX_PER_ENTITY) continue;
      perEnt.set(entKey, cnt + 1);
    }
    if (entKey != null && sideOf.get(entKey) === "enemy") {
      if (mobCount >= MAX_MOB_TOTAL) continue;
      mobCount += 1;
    }
    keep.push(v);
  }
  keep.reverse();
  st.vfx = keep;
}
let storyData = null;
// ★ 当前关卡名（由客户端每帧 tick 上报；null = 未知 → 默认 RUINS 不安全，见 currentTheme）
let currentLevelName = null;
// ★ 外部可调用的 state 修改器（bsk evaluate / browser console 直接调用）
// 用法示例：window.__devHostModify({ hp: 999, exp: 5000, level: 20 })
window.__devHostModify = (patch) => {
  if (!lastState || !lastState.entities) return "no state";
  let applied = 0;
  for (const [k, v] of Object.entries(patch)) {
    const ent = lastState.entities.find(e => e.side === "player");
    if (ent && k in ent) { ent[k] = v; applied++; }
  }
  return "applied " + applied + " to player";
};
// ★ 外部可调用的 state 注入器（bsk evaluate 用）：
//   把任意字段写进**宿主活状态**（entryState）→ 之后每一拍都会随 state 推给前端。
//   用途：验证「宿主每帧全量回写」类前端 bug（如副本结算/剧情弹窗被反复弹回）。
//   用法示例：window.__devHostInject({ dungeonResult: { rank: "S", ... } })
window.__devHostInject = (patch) => {
  if (!entryState) return "no entry state";
  Object.assign(entryState, patch || {});
  post(entryState, "");
  return "injected " + Object.keys(patch || {}).join(",");
};
// ★ 外部可调用的 state 探针：返回玩家/敌怪摘要（bsk evaluate 用）
window.__devHostState = () => {
  if (!lastState) return { error: "no state" };
  const enemies = (lastState.entities || []).filter(e => e.side === "enemy");
  // ★ V2_2：vfx 摘要（特效堆积排查用）——每 entityId 计数 + 总数 + 各 kind 计数
  const vfxByEntity = {};
  const vfxByKind = {};
  for (const v of (lastState.vfx || [])) {
    const k = v.entityId != null ? String(v.entityId) : "(none)";
    vfxByEntity[k] = (vfxByEntity[k] || 0) + 1;
    vfxByKind[v.kind] = (vfxByKind[v.kind] || 0) + 1;
  }
  return {
    phase: lastState.phase,
    tick: lastState.tick,
    mobLevel: lastState._mobLevel,
    mobEpoch: lastState._mobEpoch,
    totalEntities: (lastState.entities || []).length,
    enemyCount: enemies.length,
    enemies: enemies.slice(0, 20).map(e => ({ id: e.id, name: e.name, level: e.level, hp: e.hp, alive: e.alive, x: e.x, y: e.y })),
    // ★ AI 探针（2026-12-11 排查「召唤怪定在原地不追击」）：暴露宿主内部 AI 字段
    aiProbe: enemies.slice(0, 20).map(e => ({ id: e.id, aiState: e.aiState || null, aiOwner: e._aiOwner || null, intent: e._mobIntent || null, homeX: e.homeX, homeY: e.homeY, isLocal: e.isLocal === true, alive: e.alive !== false, hp: e.hp, x: Math.round(e.x * 100) / 100, y: Math.round(e.y * 100) / 100 })),
    vfxTotal: (lastState.vfx || []).length,
    vfxByEntity,
    vfxByKind,
    // ★ V2_2 卡顿排查：快捷栏物品摘要（找干粮的真实 index 用）
    items: (lastState.items || []).slice(0, 12).map((it, i) => ({ i, name: it.name, count: it.count, heal: it.heal })),
    cardItems: (((lastState.playerCard || {}).items || [])).slice(0, 12).map((it) => ({ name: typeof it === "string" ? it.split("×")[0] : (it && it.name), count: typeof it === "object" ? it.count : undefined })),
    // ★ 字段级体积探针（2026-11-14）：定位「state 回推 13MB」的膨胀字段
    fieldSizes: (() => {
      try {
        return Object.keys(lastState)
          .map(k => ({ k, n: JSON.stringify(lastState[k] ?? null).length }))
          .sort((a, b) => b.n - a.n).slice(0, 10);
      } catch (e) { return [{ k: "err", n: 0 }]; }
    })(),
    totalStateSize: (() => { try { return JSON.stringify(lastState).length; } catch (e) { return 0; } })(),
  };
};
// ★ dev-host 模式下，模拟 t_plugin_session_data（real host 不在，standalone 必须自己应答）
//   数据存 window.__devHostPluginData，跨用户/跨会话共享 (sessionId="all")
window.__devHostPluginData = new Map();
window.__devHostPluginListeners = new Set();
window.__devHostPluginEmit = (key) => {
  for (const cb of window.__devHostPluginListeners) {
    try { cb(key); } catch (e) { console.warn("[devHost] listener err", e); }
  }
};
window.addEventListener("message", (e) => {
  const d = e?.data;
  if (!d || d.type !== "tf_plugin_data") return;
  const { reqId, op, dataKey, value, pluginId, sessionId, story } = d;
  // ★ 命名空间归一：game iframe 的 SDK（toonflowJsApi）postMessage 时不带 pluginId，
  //   若直接用 undefined 组 key，会与 entry.js 侧（entryCtx 显式带 ENTRY_PLUGIN_ID）
  //   落到两个不同的 key —— dev-host 下「后端写 flag / 前端读 flag」就永远对不上。
  //   真实宿主是同一张 t_plugin_session_data（维度含 pluginId），故此处补默认值对齐。
  const pid = pluginId || ENTRY_PLUGIN_ID;
  // ★ 会话归一：真实宿主 POST /plugin/data 的 sessionId 是必填（z.string()，缺了直接 400），
  //   由宿主按「当前故事会话」注入 —— 即 entry.js 的 ctx.sessionId，**不是** "all"。
  //   而 iframe 侧 SDK 的 request() 默认不带 sessionId，dev-host 若兜底成 "all"，
  //   就会与 entry.js 写/读的会话 scope 分家（player_flags 一个写 gs_xxx、一个读 all）。
  //   故此处默认取故事会话，与 entryCtx 口径一致；显式传入的 sessionId（如 getTemplate 的 "all"）照旧生效。
  const sid = sessionId || (typeof window !== "undefined" && window.__STORY_SESSION_ID__) || "all";
  const k = JSON.stringify({ p: pid, s: sid, k: dataKey || "" });
  let result = null;
  let asyncFallback = false;
  if (op === "get") {
    // ★ 2026-11-22 重构：--conn 模式（有 token）下后端为权威——localStorage 只做
    //   「后端 miss 时的兜底 + 命中后的缓存」。此前「本地命中就不回退」会让陈旧/空
    //   快照（实测：{conversations:[],version:2}）挡住后端真数据 → 群聊消失、裂图。
    //   后端数据带 sessionId 维度：先试真实故事会话（gs_xxx），再试 "all"。
    //   纯本地模式（无 token，无 --conn）维持纯 localStorage 读写。
    const local = window.__pdGet(k);
    if (!window.__AUTH_TOKEN__) {
      result = { dataKey, value: local ? local.value : null, updatedAt: local ? local.updatedAt : 0 };
    } else if (window.__pdMissHas(k)) {
      // ★ 后端确认过「没有这个 key」→ 记住 miss，直到任意 set/remove 清掉。
      //   事件脚本 1.2s 轮询空 flag 时，不再每秒重发两条 /plugin/data。
      result = { dataKey, value: local ? local.value : null, updatedAt: local ? local.updatedAt : 0 };
    } else {
      asyncFallback = true;
      const gw = document.getElementById("game")?.contentWindow;
      const reply = (r) => (gw || window.parent).postMessage({ type: "tf_plugin_data_result", reqId, ok: true, dataKey, ...r }, "*");
      (async () => {
        let val = null;
        let updated = 0;
        let fromBackend = false;
        let anyOk = false;
        const headers = { "Content-Type": "application/json" };
        headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
        const tries = [ (window.__STORY_SESSION_ID__ || sid), "all" ];
        for (const trySid of tries) {
          try {
            const r2 = await fetch("/toon-api/plugin/data", {
              method: "POST", headers,
              body: JSON.stringify({ pluginId: pid, sessionId: trySid, op: "get", dataKey: dataKey || "" })
            });
            const j = await r2.json();
            anyOk = true;
            const data = j && j.data;
            const hit = (data && typeof data === "object" && ("value" in data)) ? data.value : data;
            if (hit != null) {
              val = hit;
              updated = Number(data && data.updatedAt) || Date.now();
              fromBackend = true;
              break;
            }
          } catch (e) { /* 下一个 sessionId / 最终落回本地 */ }
        }
        if (val == null && local) { val = local.value; updated = local.updatedAt; }  // 后端没有 → 本地兜底
        if (val == null) { if (anyOk) window.__pdMissAdd(k); } else window.__pdMissClear(k);
        // ★ 2026-12-12 配额保护：后端命中的值若超过 512KB（如 map_visual 故事视觉包 4.7MB）
        //   **不缓存进 localStorage**（每 origin 约 5MB，一个包就撑爆 → 之后所有写入全抛
        //   QuotaExceededError → AI 生图回包/资产落库全失败）。用时直读后端即可。
        if (val != null && fromBackend) {
          try {
            const size = typeof val === "string" ? val.length : JSON.stringify(val).length;
            if (size <= 512 * 1024) window.__pdSet(k, val);
          } catch (e) { /* 缓存失败不影响返回 */ }
        }                       // 缓存后端命中
        reply({ value: val, updatedAt: updated });
      })();
    }
  } else if (op === "set") {
    // ★ 2026-12-12 配额满容错：写失败不再抛（会卡死前端 request 的 10s 超时），
    //   改为记日志 + 仍回 ok（后端双写不受影响；本地 miss 时 get 会回源后端）
    try {
      window.__pdSet(k, value);
    } catch (e) {
      console.warn("[dev-host] pluginData 本地写失败（配额满？）：" + dataKey + " → 仅后端");
      try { localStorage.removeItem(k); } catch (e2) { /* ignore */ }
    }
    result = { dataKey, value: null, ok: true };
    // ★ --conn 模式双写后端（异步，2026-11-22）：3000 生成的图（sprite_asset）/数据
    //   此前只落桩 localStorage，5175/安装态（读后端）永远看不到 → 存储割裂。
    //   双写后失败不影响本地（本地已写）。
    if (window.__AUTH_TOKEN__) {
      const gwSet = document.getElementById("game")?.contentWindow;
      (async () => {
        try {
          const headers = { "Content-Type": "application/json" };
          headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
          await fetch("/toon-api/plugin/data", {
            method: "POST", headers,
            body: JSON.stringify({ pluginId: pid, sessionId: (window.__STORY_SESSION_ID__ || sid), op: "set", dataKey: dataKey || "", value: value })
          });
        } catch (e) { /* 本地已写成功，后端双写失败仅留痕 */ }
      })();
    }
  } else if (op === "list") {
    const keys = [];
    for (const key of window.__devHostPluginData.keys()) {
      const parsed = JSON.parse(key);
      if (parsed.p === pid && parsed.s === sid) keys.push(parsed.k);
    }
    result = { keys, dataKey: "", value: null };
  } else if (op === "remove") {
    window.__pdRemove(k);
    result = { dataKey, value: null, ok: true };
  }
  if (result) {
    // ★ 回包要发到 game iframe（不是 dev-host 顶层本身的 parent）
    const gameWin = document.getElementById("game")?.contentWindow;
    (gameWin || window.parent).postMessage({ type: "tf_plugin_data_result", reqId, ok: true, ...result }, "*");
  }
  // ★ get miss 的后端回退是异步自回包（asyncFallback），不走这里的同步回包
});
const log = (m) => {
  const el = document.getElementById("log-body");
  if (!el) return;
  el.textContent = m + '\\n' + el.textContent.slice(0, 4000);
};
const post = (state, response) => {
  if (state && typeof state === "object") state.response = response || "";
  // ★ 2026-12-20：带上**动作队列指标**（waitMs 排队等待 / execMs 执行 / depth 积压数量）
  //   → 前端 HUD 在网络延迟旁边显示「积压」三项（占比% / 秒数 / 数量）。
  const __rt = { waitMs: rtLastWaitMs, execMs: rtLastExecMs, depth: rtLastDepth, at: Date.now() };
  document.getElementById("game").contentWindow.postMessage({ type: "tf_plugin_state", state, actions: ["init","start","tick","skill","item","page","exit","revive","sys","sys_sell","sys_use_item","sys_sort","sys_ring_move","sys_use_skill","sys_shop_refresh","sys_shop_buy","sys_party","sys_teleport","sys_travel","ai_command","sys_brain"], response: response || "", __rt }, "*");
};
// ★ 插件侧 agent 调用通道（App.vue 直接调，不走 entry.js）
// ★ 写入 window.top（跨 iframe boundary）：Vue 在 iframe 内，dev-host PAGE 在 top，
//   App.vue 的 Object.defineProperty getter 从 window.top.__agentRun_impl 读取。
const __impl = async (agentName, args) => {
  const n = String(agentName || "");
  if (n.indexOf("shop") >= 0) {
    await new Promise((r) => setTimeout(r, 240));
    return runMockShopAgent(args);
  }
  // ★ 任务生成：直接发 /toon-api/plugin/agentRun（与 PAGE 模板内 ctx.tsApi.agent.run 同源），
  //   失败/无后端时再退到本文件末尾的 runMockQuestGener（hoisting 可达）。
  if (n.indexOf("quest") >= 0 && n.indexOf("gener") >= 0) {
    try {
      const headers = { "Content-Type": "application/json" };
      if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
        headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
      }
      const r = await fetch("/toon-api/plugin/agentRun", {
        method: "POST", headers,
        body: JSON.stringify({ agentName: n, input: args || {}, aiConfigKey: "storyMiniGameModel" }),
      });
      const j = await r.json();
      if (j && j.code === 200 && j.data) return j.data;
    } catch { /* fallthrough → 本地兜底 */ }
    return await runMockQuestGener(args);
  }
  // ★ v6 AI 托管大脑：走真实后端 /toon-api/plugin/agentRun（与 quest 同源），
  //   让 dev-host（--conn）下也能拿到 LLM 决策 JSON；失败退本地兜底（保证链路通）。
  //   注意：entry.ts case "sys_brain" 已自己拼 systemPrompt（插件常量），这里只透传 input。
  if (n.indexOf("ai-brain") >= 0 || n === "field-survival-ai-brain") {
    try {
      const headers = { "Content-Type": "application/json" };
      if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
        headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
      }
      const r = await fetch("/toon-api/plugin/agentRun", {
        method: "POST", headers,
        body: JSON.stringify({ agentName: "field-survival-ai-brain", input: args || {}, aiConfigKey: "storyMiniGameModel" }),
      });
      const j = await r.json();
      if (j && j.code === 200 && j.data) return j.data;
      // 后端明确拒绝（如 agent 未注册）→ 也走兜底，别把错误抛给前端
    } catch { /* fallthrough → 本地兜底 */ }
    return runMockAiBrain(args);
  }
  // ★ task-speaker-agent mock（dev-host 专用，返回 3 个选项 + 角色发言）
  if (n.indexOf("speaker") >= 0 || n.indexOf("task-speaker") >= 0) {
    await new Promise((r) => setTimeout(r, 600));
    const npcId = String(args?.npcId || "").toLowerCase();
    const mode = String(args?.mode || "options");
    // ★ 支持前缀匹配：npc_ally_huo_kui → huokui 组；npc_ally_ → 通用盟友
    const isAllyPrefix = npcId.startsWith("npc_ally_huo_kui") || npcId === "huokui";
    const isAlly = npcId.startsWith("npc_ally_");
    const DIALOGUE_MAP = {
    };
    // ★ 前缀兜底：npc_ally_huo_kui → huokui 组；npc_ally_* → 通用盟友组
    let dialogue = DIALOGUE_MAP[npcId];
    if (!dialogue) {
      if (isAllyPrefix) dialogue = DIALOGUE_MAP.huokui;
      else if (isAlly) dialogue = { options: ["（警觉地压低声音）…", "（拍了拍你的肩膀）…", "（若有所思）…"], speaker: "霍魁" };
    }
    dialogue = dialogue || {
      options: ["（点头）…", "（摇头）…", "（微笑）…"],
      speaker: "???",
    };
    if (mode === "options") {
      return { ok: true, output: { text: JSON.stringify(dialogue.options) } };
    }
    // ★ chosenText 优先（AI选项），其次 text（自定义输入）
    const chosenText = String(args?.chosenText ?? args?.text ?? "");
    return { ok: true, output: { text: dialogue.speaker + "：" + (chosenText || "（沉默）") } };
  }
  throw new Error("dev-host 桩无 agent 通道（" + n + "）");
};
(window.top ?? window).__agentRun_impl = __impl;

/* ================= 真实插件 entry.js 执行器（薄宿主） =================
 * 桩不再自己模拟游戏逻辑：loadStoryData() 拿到服务器参数卡后，
 * 所有 action（init/start/tick/skill/item/page/exit/revive/sys*）都转交 entry.js，
 * 与「插件安装后」由宿主 PluginExecutor 执行的路径一致。
 * pluginData（t_plugin_session_data 的模拟）与前端 SDK 的 tf_plugin_data 请求共用同一份存储。
 */
let entryMod = null;
let entryCtx = null;
let entryState = null;
let entryBroken = false;
/* ★ 2026-12-21 entry.js 热更新（修「重编后守卫永不上线」）：
 *   模块一经 import 即被浏览器 module map + entryMod 双重缓存，页面不刷新就永远跑旧构建。
 *   实锤案例：安全区守卫写进 entry.ts 并重编后，本页面全程只经历 SFC HMR（不整页刷新），
 *   运行中的宿主一直是没有守卫的旧 entry.js → BOSS 在安全区里把玩家打死
 *   （performance 时间线取证：页面 fetch entry.js 比重编早 36+ 分钟）。
 *   方案：HEAD 轮询磁盘版本（ETag/Last-Modified），变化 → 带 cache-bust 参数预加载新模块，
 *   成功后**原子替换** entryMod（失败沿用旧版，下一轮重试），并复位判死状态、重放 walkGrid。 */
const ENTRY_HOT_POLL_MS = 3000;
let entryHotBust = 0;                 // cache-bust 查询参数（0 = 首次加载不带）
let entryHotLastVer = null;           // 当前已加载版本的 ETag/Last-Modified（首次轮询校准）
let entryHotChecking = false;
let entryHotNeedNavReplay = false;    // 热替换后新模块 enemyNav 为空 → 用暂存的 walkGrid 重放
let lastWalkGridStash = null;         // 最近一次客户端上报的 walkGrid 载荷（切图才发一次，需暂存）
window.__devHostPluginState = () => (entryState ? { phase: entryState.phase, tick: entryState.tick, card: entryState.playerCard, bag: (entryState.playerCard || {}).items, ring: entryState.ring, entities: (entryState.entities || []).map(e => ({ id: e.id, name: e.name, side: e.side, hasCS: !!e.customSprite, customSprite: e.customSprite || null })), spriteBinds: entryState.spriteBinds || {}, spriteGallery: entryState.spriteGallery || [], convoy: entryState.convoy || null, fleet: entryState.fleet || null, convoyDb: entryState.__convoyDb || null } : null);

// 插件会话数据（模拟 t_plugin_session_data）：内存 Map + localStorage 双写，刷新不丢
const __PD_PREFIX = "devhost_pd_v1_";
window.__pdKey = (pluginId, sessionId, dataKey) => JSON.stringify({ p: pluginId || "", s: sessionId || "all", k: dataKey || "" });
window.__pdGet = (k) => {
  if (window.__devHostPluginData.has(k)) return window.__devHostPluginData.get(k);
  try {
    const raw = localStorage.getItem(__PD_PREFIX + k);
    if (raw) { const rec = JSON.parse(raw); window.__devHostPluginData.set(k, rec); return rec; }
  } catch { /* ignore */ }
  return null;
};
window.__pdMiss = new Map();
window.__pdMissKey = (pluginId, sessionId, dataKey) => JSON.stringify({ p: pluginId || "", s: sessionId || "all", k: dataKey || "" });
/** ★ miss 缓存的时间窗（毫秒）：后端确认「没有这个 key」后的免回源窗口。
 *  ★ 2026-12-12 修「后端后来写了、前端却永远读不到」：
 *   entry 侧 fire-and-forget 的回包（如 ai_vehicle_image 的
 *   convoy_vehicle_img_status:<reqId>）是**后端**在生成完成后才写的，
 *   而前端此前已经轮询过一次、拿到 miss → miss 被永久记住 → set 不是前端做的，
 *   没人清这个 miss → 前端永远读不到回包 → 「生成中…」卡死（实测 12:44 那次）。
 *   改为：miss 只免回源 3 秒，之后强制回源（回源成本可接受：一次 HTTP）。 */
const __PD_MISS_TTL_MS = 3000;
window.__pdMissHas = (k) => {
  const t = window.__pdMiss.get(k);
  if (!t) return false;
  if (Date.now() - t > __PD_MISS_TTL_MS) { window.__pdMiss.delete(k); return false; }
  return true;
};
window.__pdMissAdd = (k) => { window.__pdMiss.set(k, Date.now()); };
window.__pdMissClear = (k) => { window.__pdMiss.delete(k); };
window.__pdSet = (k, value) => {
  const rec = { value, updatedAt: Date.now() };
  window.__devHostPluginData.set(k, rec);
  window.__pdMissClear(k);
  try { localStorage.setItem(__PD_PREFIX + k, JSON.stringify(rec)); } catch { /* ignore */ }
  window.__devHostPluginEmit(JSON.parse(k).k);
  return rec;
};
window.__pdRemove = (k) => {
  window.__devHostPluginData.delete(k);
  window.__pdMissClear(k);
  try { localStorage.removeItem(__PD_PREFIX + k); } catch { /* ignore */ }
  window.__devHostPluginEmit(JSON.parse(k).k);
};

const ENTRY_PLUGIN_ID = "com.toonflow.convoy-doomsday";
/* ★ 拟真宿主：把故事自带的任务表播种进插件会话数据（等价于 CLI 上传 quest_defs）
 *   仅在 quest_defs 为空时播种，不覆盖用户 / CLI 已上传的数据。
 *   候选路径优先级：map_design（运行时故事目录）→ map_design_pre（设计目录）。
 *   真实宿主（安装后）由 CLI 的 plugin_session_data 上传同一份 quests.json
 *   （toon_plugins plugin_session_data --set -k quest_defs），两边口径一致。 */
async function seedQuestDefs() {
  // ★ 双 scope 写入：entry.js 的 ctx 用 __STORY_SESSION_ID__||"all"，iframe 侧 SDK 用 "all"，
  //   并发 tf_plugin_loaded 可能让两者读到不同 session —— 两个 scope 都写，任何读取方都能拿到。
  const scopes = new Set(["all"]);
  if (window.__STORY_SESSION_ID__) scopes.add(window.__STORY_SESSION_ID__);
  const cands = [
    "/story-data/convoy-doomsday/map_design/" + encodeURIComponent(STORY) + "/events/任务事件/quests.json",
    "/story-data/convoy-doomsday/map_design_pre/" + encodeURIComponent(STORY) + "/events/任务事件/quests.json",
  ];
  for (const u of cands) {
    try {
      const r = await fetch(u);
      if (!r.ok) continue;
      const j = await r.json();
      const arr = Array.isArray(j) ? j : Array.isArray(j && j.quests) ? j.quests : [];
      if (!arr.length) continue;
      // ★ 合并补齐（不是「已存在就整体跳过」）：
      //   之前只要 key 存在就 return，导致 ①故事任务表改了坐标/新增委托后 dev-host 永远用旧数据
      //   ②测试脚本往 quest_defs 注入过占位任务后，真实故事任务表再也播不进来。
      //   规则：既有条目优先（不覆盖 AI 新增 / 手工调整），缺的按 id 补上。
      let added = 0;
      for (const sc of scopes) {
        const key = window.__pdKey(ENTRY_PLUGIN_ID, sc, "quest_defs");
        const rec = window.__pdGet(key);
        // __pdGet 返回 {value, updatedAt} 包装体（与真宿主 pluginData.get 语义不同），先解包
        const old = rec && typeof rec === "object" && "value" in rec ? rec.value : rec;
        const oldArr = Array.isArray(old) ? old
          : Array.isArray(old && old.quests) ? old.quests
          : Array.isArray(old && old.defs) ? old.defs
          : [];
        if (!oldArr.length) {
          window.__pdSet(key, j);
          added += arr.length;
          continue;
        }
        const seen = new Set(oldArr.map(function (x) { return String((x && x.id) || ""); }));
        const merged = oldArr.slice();
        for (const q of arr) {
          if (seen.has(String(q && q.id))) continue;
          seen.add(String(q && q.id));
          merged.push(q);
          added++;
        }
        if (merged.length !== oldArr.length) {
          window.__pdSet(key, { version: (j && j.version) || 1, quests: merged });
        }
      }
      log("✓ 任务表已播种：" + u + "（故事 " + arr.length + " 条，新增 " + added + " 条，scope: " + [...scopes].join(",") + "）");
      return;
    } catch (e) { log("! 任务表播种失败 " + u + ": " + (e && e.message ? e.message : e)); }
  }
  log("⚠ 未找到故事任务表 quests.json（任务板为空，可点「AI 生成委托」）");
}
/* ★ 拟真宿主：把故事自带的主线任务链播种进插件会话数据（等价于 CLI 上传 chain_defs）
 *   候选路径优先级：map_design（运行时故事目录）→ map_design_pre（设计目录）。
 *   真实宿主（安装后）由 CLI 的 plugin_session_data 上传同一份 main-quests.json
 *   （toon_plugins plugin_session_data --set -k "chain_defs:<故事名>"），两边口径一致。
 *
 *   ★★ 存储 key 按故事隔离（2026-11-09 修复）：
 *     原来固定写全局 "chain_defs"，而每个故事的主线链 id 都从 MC1 开始
 *     （MC1..MC6 / MS1 / MS2）→ 同一浏览器先后跑两个故事时，
 *     后播的故事因「链 id 已存在」被「只补不覆盖」跳过 → 跑的是**另一个故事的主线链**。
 *     改为 "chain_defs:<故事名>"（与 map_visual:<故事名> 同口径），entry.ts 侧同 key 读取。
 *   链定义只补不覆盖：同一 chain id 已存在则保留既有（用户 / CLI 手工调整优先）。 */
async function seedChainDefs() {
  const scopes = new Set(["all"]);
  if (window.__STORY_SESSION_ID__) scopes.add(window.__STORY_SESSION_ID__);
  const dataKey = STORY ? "chain_defs:" + STORY : "chain_defs";
  const cands = [
    "/story-data/convoy-doomsday/map_design/" + encodeURIComponent(STORY) + "/events/任务事件/main-quests.json",
    // ★ 设计目录的目录名不统一（有 event/ 单数也有 events/ 复数）——两种都试
    "/story-data/convoy-doomsday/map_design_pre/" + encodeURIComponent(STORY) + "/events/任务事件/main-quests.json",
    "/story-data/convoy-doomsday/map_design_pre/" + encodeURIComponent(STORY) + "/event/任务事件/main-quests.json",
  ];
  for (const u of cands) {
    try {
      const r = await fetch(u);
      if (!r.ok) continue;
      const j = await r.json();
      const arr = Array.isArray(j) ? j : Array.isArray(j && j.chains) ? j.chains : [];
      if (!arr.length) continue;
      let added = 0;
      for (const sc of scopes) {
        const key = window.__pdKey(ENTRY_PLUGIN_ID, sc, dataKey);
        const rec = window.__pdGet(key);
        const old = rec && typeof rec === "object" && "value" in rec ? rec.value : rec;
        const oldArr = Array.isArray(old) ? old
          : Array.isArray(old && old.chains) ? old.chains
          : Array.isArray(old && old.defs) ? old.defs
          : [];
        if (!oldArr.length) {
          window.__pdSet(key, j);
          added += arr.length;
          continue;
        }
        // ★ 2026-12-12 改口径：**同 id 覆盖**（dev 下本地 main-quests.json 就是唯一真相源）。
        //   旧口径「同 id 保留既有」会让改完 main-quests.json 里的任务目标后，
        //   dev 仍跑旧链（实测：主线仍是别的故事的「拜师大罗宗」链，目标根本不存在）。
        //   跨故事串链的问题早已由「按故事隔离 key」解决，这里覆盖不会串。
        const seen = new Set(oldArr.map(function (x) { return String((x && x.id) || ""); }));
        const merged = oldArr.slice();
        let replaced = 0;
        for (const c of arr) {
          const cid = String((c && c.id) || "");
          if (!cid) continue;
          if (seen.has(cid)) {
            const idx = merged.findIndex(function (x) { return String((x && x.id) || "") === cid; });
            if (idx >= 0) { merged[idx] = c; replaced++; }
            continue;
          }
          seen.add(cid);
          merged.push(c);
          added++;
        }
        if (merged.length !== oldArr.length || replaced > 0) {
          window.__pdSet(key, { version: (j && j.version) || 1, chains: merged });
        }
        if (replaced > 0) log("  ↻ 覆盖同 id 旧链 " + replaced + " 条（dev 以本地 main-quests.json 为准）");
      }
      log("✓ 主线任务链已播种：" + u + "（故事 " + arr.length + " 条链，新增 " + added + "，key: " + dataKey + "，scope: " + [...scopes].join(",") + "）");
      return;
    } catch (e) { log("! 主线任务链播种失败 " + u + ": " + (e && e.message ? e.message : e)); }
  }
  log("⚠ 未找到故事主线任务链 main-quests.json（主线页为空）");
}
/* ★ 拟真视觉地图包：把 map_design/<story>.tbg 播种成插件模板数据
 *   dataKey = "map_visual:<story>"（sessionId="all"）—— 与真宿主机上
 *   python -m toon_plugins plugin_session_data -u ... -story <story> 写的是同一个 key。
 *   不播种的后果（2026-10-17 实测）：dev-host 下 storyMap.loadStoryMapBundle() 取不到模板 →
 *   bundle=null → mapConfig.listLevelNames() 返回空（LEVEL_FILES 已清空）→
 *   上报关卡的兜底分支把「当前关 + 后端回显的 mapNodes」当列表，而 mapNodes 又是前端上报产生的
 *   → 每轮自增，地图面板出现 4 个一模一样的「森林」。 */
async function seedStoryVisualMap() {
  const tplKey = "map_visual:" + STORY;
  const scopes = new Set(["all"]);
  if (window.__STORY_SESSION_ID__) scopes.add(window.__STORY_SESSION_ID__);
  const pdKeyOf = (sc) => window.__pdKey(ENTRY_PLUGIN_ID, sc, tplKey);
  // ★ 旧播种的新鲜度检查（2026-11-07）：localStorage 里已播种的包不一定是当前磁盘包——
  //   地图改过 + 重新打包后，旧实现「见 key 存在就跳过」会让 dev 里永远用旧包
  //   （表现为「地图 JSON 加了假人/新物件，游戏里就是不出现」）。
  //   /story-data 响应带 X-Tbg-Mtime（磁盘包文件 mtime）；播种记录里存上一次的 mtime，
  //   两者不一致 → 把旧播种整个删掉重播。
  let diskMtime = "";
  try {
    const head = await fetch(cands_url_first(), { method: "HEAD" });
    diskMtime = head.headers.get("x-tbg-mtime") || "";
  } catch { /* ignore：拿不到 mtime 就按「无旧包」走 */ }
  function cands_url_first() {
    return "/story-data/convoy-doomsday/map_design/" + encodeURIComponent(STORY) + ".tbg";
  }
  if (diskMtime) {
    for (const sc of scopes) {
      const old = window.__pdGet(pdKeyOf(sc));
      const ov = old && old.value;
      // 过期判定：① 播种时记录的 mtime 与当前磁盘 mtime 不一致；
      //           ② 旧播种根本没有 mtime 记录（2026-11-07 之前播的）→ 无法证明新鲜，一律重播。
      const stale = ov && (!ov.__seededFromMtime || String(ov.__seededFromMtime) !== diskMtime);
      if (stale) {
        window.__pdRemove(pdKeyOf(sc));
        log("↻ 磁盘 .tbg 已更新（seeded=" + (ov.__seededFromMtime || "无记录") + " → disk=" + diskMtime + "），清除旧播种重播");
      }
    }
  }
  for (const sc of scopes) {
    if (window.__pdGet(pdKeyOf(sc))) { log("✓ 视觉地图模板已存在（磁盘包未变化），跳过播种: " + tplKey); return; }
  }
  const cands = [
    "/story-data/convoy-doomsday/map_design/" + encodeURIComponent(STORY) + ".tbg",
    "/story-data/convoy-doomsday/map_design_pre/" + encodeURIComponent(STORY) + ".tbg",
  ];
  for (const u of cands) {
    try {
      const r = await fetch(u);
      if (!r.ok) continue;
      const buf = await r.arrayBuffer();
      let bin = "";
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const b64 = btoa(bin);
      const value = { format: "tbg", encoding: "base64+zip", data: b64, story: STORY };
      // ★ 记录磁盘包 mtime（下次启动对比，变了就重播——见上方新鲜度检查）
      if (diskMtime) value.__seededFromMtime = diskMtime;
      // 播种时间（排查用）
      value.__seededAt = new Date().toISOString();
      for (const sc of scopes) window.__pdSet(pdKeyOf(sc), value);
      log("✓ 视觉地图模板已播种：" + u + " → " + tplKey + "（" + bytes.length + "B → base64 " + b64.length + "，scope: " + [...scopes].join(",") + "）");
      return;
    } catch (e) { log("! 视觉地图模板播种失败 " + u + ": " + (e && e.message ? e.message : e)); }
  }
  log("⚠ 未找到 " + STORY + " 的 .tbg 视觉地图包（地图面板会退化成只有当前关；可用 -build 命令重新打包）");
}
/* ★ 拟真世界书摘要：dev-host 桩没有真实世界书服务，用 test_state.json 的
 *   description / materials / monsters 拼一份与真实宿主同口径的「常驻世界书条目 + 故事物资」，
 *   否则商城 agent 读到的 worldBookDigest 恒为空串，生成结果等同降级。 */
function buildWorldBookDigest() {
  const d = storyData || {};
  const lines = [];
  lines.push("[世界观]" + String(d.description || STORY || ""));
  const mats = (d.materials || []).slice(0, 24).map((m) =>
    "- " + String(m.name || "") + "（" + String(m.subType || m.type || "") +
    "，官方价" + Number(m.priceOfficial || 0) + "）" + String(m.effect || m.description || "").slice(0, 60));
  if (mats.length) lines.push("[常驻物资/世界书条目]\\n" + mats.join("\\n"));
  const mons = (d.monsters || []).slice(0, 12).map((m) => String(m.name || m.id || ""));
  if (mons.length) lines.push("[常驻威胁]" + mons.join("/"));
  return lines.join("\\n\\n").slice(0, 4000);
}

/* 拟真商城 agent（dev-host 专用）：真实宿主走 runPluginAgent 调大模型，
 *  桩里没有 LLM 通道 —— 改为按「世界书物资 + 用户参数卡」确定性生成，
 *  返回结构与宿主一致（{ ok, output:{ goods:[{name,price,kind,rarity,heal,desc}] } }），
 *  保证「商城 agent → 生成物资类别 → 购买 → 落 t_plugin_session_data」可端到端拟真测试。 */
let __localMatsCache = null;
/** ★ 世界书补全：服务端 storyInfo 只回 inventory（玩家现有物品，无 type/价格），
 *  而「常驻世界书条目」应该是故事的完整物资录 —— 合并本地 test_data/test_state.json 的 materials。 */
async function mergeLocalMaterials() {
  const local = await loadLocalMaterials();
  if (!local || !local.length || !storyData) return;
  const have = new Set((storyData.materials || []).map((m) => String(m.name || "")));
  const add = local.filter((m) => !have.has(String(m.name || "")));
  if (add.length) {
    storyData.materials = (storyData.materials || []).concat(add);
    log("✓ 世界书物资合并：服务端 " + have.size + " + 本地 " + add.length + " = " + storyData.materials.length + " 条");
  }
}
/** 拉本地 test_data/test_state.json 的完整故事物资（41 条，带 type/priceOfficial/effect）。
 *  服务端 storyInfo 只回 inventory（自由文本、无价格），不足以支撑商城 agent，
 *  因此当服务端物资缺价格字段时回退到本地世界书物资池。 */
async function loadLocalMaterials() {
  if (__localMatsCache) return __localMatsCache;
  try {
    const r = await fetch("/story-data/convoy-doomsday/map_design/" + encodeURIComponent(STORY) + "/test_data/test_state.json");
    if (!r.ok) return null;
    const d = await r.json();
    const m = (d && d.materials) || [];
    __localMatsCache = m.length ? m : null;
  } catch { __localMatsCache = null; }
  return __localMatsCache;
}

async function runMockShopAgent(args) {
  const serverMats = ((storyData && storyData.materials) || []).filter((m) => m && m.name);
  const usable = serverMats.filter((m) => Number(m.priceOfficial ?? m.priceBlack ?? 0) > 0);
  let mats = usable.length >= 6 ? usable : null;
  if (!mats) mats = (await loadLocalMaterials()) || serverMats;
  mats = mats.filter((m) => m && m.name);
  const card = (args && args.playerCard) || window.__STORY_PLAYER_CARD__ || {};
  const KIND_OF = { weapon: "equipment", armor: "equipment", tool: "equipment", light: "equipment", consumable: "consumable", resource: "material" };
  const rarityOf = (p) => (p >= 400 ? "legend" : p >= 180 ? "epic" : p >= 60 ? "rare" : p >= 22 ? "fine" : "common");
  const pool = mats.slice().sort(() => Math.random() - 0.5);
  const goods = pool.slice(0, 12).map((m) => {
    // 物品名归一：剥离「×N」与括号尾注（服务端 inventory 是自由文本，如「银鲤×4（…）」）
    let rawName = String(m.name || "").replace(/[（(][^）)]*[）)]/g, " ").replace(/[×xX*]\\s*\\d+/g, " ").trim();
    if (!rawName) rawName = String(m.name || "物资");
    const kind = KIND_OF[String(m.type || "")] || "material";
    const price = Math.max(1, Math.round(Number(m.priceOfficial ?? m.priceBlack ?? 0) || 50));
    const stats = m.stats || {};
    let heal = 0;
    if (kind === "consumable") {
      heal = Number(stats.heal ?? stats.hp ?? 0);
      if (!heal) heal = /8\\d|强效|大补/.test(String(m.effect || m.name || "")) ? 60 : 30;
      heal = Math.max(0, Math.round(heal));
    }
    return {
      name: rawName.slice(0, 20),
      price,
      kind,
      rarity: rarityOf(price),
      heal,
      desc: String(m.effect || m.description || m.subType || "").replace(/[（(][^）)]*[）)]/g, " ").slice(0, 28),
    };
  });
  log("✓ 商城agent（拟真）：世界书 " + mats.length + " 条 → 生成 " + goods.length + " 件故事物资（玩家 lv" + Number(card.level || 1) + "）");
  return { ok: true, output: { goods } };
}

function buildEntryCtx() {
  const sessionId = (typeof window !== "undefined" && window.__STORY_SESSION_ID__) || "all";
  entryCtx = {
    pluginId: ENTRY_PLUGIN_ID,
    userId: 1,
    sessionId,
    // ★ 世界身份：entry.ensureStoryVisualMap 靠 worldName 去查 "map_visual:<story>" 模板，
    //   缺失时会直接 SKIP → 会话里永远没有视觉地图包（地图面板只剩当前关）。
    worldName: STORY,
    // ★ 注意：本函数在 PAGE 模板的 <script> 里，是原样下发浏览器的裸 JS —— 严禁 TS 语法（as any / 类型标注），
    //   否则运行时 Uncaught SyntaxError: Unexpected identifier 'as'。
    worldId: (typeof window !== "undefined" && window.__STORY_WORLD_ID__) || undefined,
    storyId: (typeof window !== "undefined" && window.__STORY_WORLD_ID__) || undefined,
    roles: (storyData && storyData.roles) || [],
    playerCard: (window.__STORY_PLAYER_CARD__ || {}),
    worldBookDigest: buildWorldBookDigest(),
    // ★ 2026-11-23：故事全局/动态背景（插件编排器/发言器的发言上下文）
    globalBackground: ((storyData && (storyData.globalBackground || storyData.dynamicGlobalBackground)) || ""),
    tsApi: {
      pluginData: {
        get: async (k) => {
          const pk = window.__pdKey(ENTRY_PLUGIN_ID, sessionId, k);
          const rec = window.__pdGet(pk);
          if (rec) { window.__pdMissClear(pk); return rec.value; }
          // ★ 后端确认过的 miss 不再反复回源（set 时 __pdSet 会清掉）
          if (window.__pdMissHas(pk)) return null;
          // ★ 本地 miss → 读后端（--conn 模式）：新会话 restoreSys / 切图后读旧数据
          //   必须在后端那份权威数据里找（本地只有本浏览器玩出来的）。
          if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
            let backendOk = false;
            try {
              const headers = { "Content-Type": "application/json" };
              headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
              const r = await fetch("/toon-api/plugin/data", {
                method: "POST", headers,
                body: JSON.stringify({ pluginId: ENTRY_PLUGIN_ID, sessionId: sessionId, op: "get", dataKey: k })
              });
              const j = await r.json();
              backendOk = true;
              const data = j && j.data;
              const v = (data && typeof data === "object" && ("value" in data)) ? data.value : data;
              if (v != null) { window.__pdSet(pk, v); return v; }
            } catch (e) { /* 后端不可达 → 返回 null（本地也没有） */ }
            if (backendOk) window.__pdMissAdd(pk);
          }
          return null;
        },
        // ★ 2026-11-22：set 双写后端（--conn 模式）。此前 entry 侧（图生成/图库/绑定等
        //   所有 entry.ts 落库）只写桩 localStorage → 刷新即丢、5175/安装态读不到
        //   （实测：AI 生成的图 sp_15/sp_259 只活在内存/本地，后端库查无此图）。
        //   与 iframe 侧 tf_plugin_data 的 set 保持同一策略：本地写 + 后端异步写。
        set: async (k, v) => {
          // ★ 2026-12-12 localStorage 配额满容错：浏览器每 origin 约 5MB，
          //   写满后 setItem 抛 QuotaExceededError → 这里若不接住，**所有** pluginData 写入
          //   （entry 的生图回包键 / sprite_asset 落库 / quest_defs）全失败 →
          //   前端永远等不到回包，表现成「AI 生成一直失败」（厂商其实已经出图了）。
          //   现在：本地写失败就只记一条提示，**继续走后端双写**（桩的 get 本地 miss 会回源后端）。
          try {
            window.__pdSet(window.__pdKey(ENTRY_PLUGIN_ID, sessionId, k), v);
          } catch (e) {
            log("! 本地 pluginData 写入失败（localStorage 配额满？" + k + "）→ 降级为仅后端存储");
            try { localStorage.removeItem(window.__pdKey(ENTRY_PLUGIN_ID, sessionId, k)); } catch (e2) { /* ignore */ }
          }
          if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
            try {
              const headers = { "Content-Type": "application/json" };
              headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
              fetch("/toon-api/plugin/data", {
                method: "POST", headers,
                body: JSON.stringify({ pluginId: ENTRY_PLUGIN_ID, sessionId: sessionId, op: "set", dataKey: k, value: v })
              }).then(async function (r) {
                log("[dev-host] entry 数据双写后端 " + k + " → HTTP " + r.status + " (" + (await r.text()).slice(0, 80) + ")");
              }).catch(function (e) { log("[dev-host] entry 数据双写失败 " + k + ": " + e); });
            } catch (e) { /* ignore */ }
          }
          return null;
        },
        remove: async (k) => { window.__pdRemove(window.__pdKey(ENTRY_PLUGIN_ID, sessionId, k)); return null; },
        // ★ 模板读取（sessionId="all" 跨会话共享）：真实宿主 toonflowTsApi 提供同名方法。
        //   缺它会让 entry.ensureStoryVisualMap 打印「SKIP: getTemplate 不存在（旧后端）」。
        getTemplate: async (k) => { const rec = window.__pdGet(window.__pdKey(ENTRY_PLUGIN_ID, "all", k)); return rec ? rec.value : null; },
        list: async () => {
          const out = [];
          for (const key of window.__devHostPluginData.keys()) {
            try { const p = JSON.parse(key); if (p.p === ENTRY_PLUGIN_ID && p.s === sessionId) out.push(p.k); } catch { /* ignore */ }
          }
          return out;
        },
      },
      // 3001 桩没有插件 agent 的 LLM 通道（真实宿主走 runPluginAgent）：
      //   · 商城 agent → 走上面的拟真实现（世界书物资确定性生成），保证商城可端到端测试
      //   · 其它 agent（如 map-gener）→ 抛错让 entry.js 落到内置兜底，并在事件里提示「降级」
        agent: {
          run: async (agentName, args, aiConfigKey) => {
            const n = String(agentName || "");
            // ★ 角色发言器：--conn 拟真宿主必须走真实大模型，否则调不出真台词。
            //   桩在浏览器里没有 LLM 通道 → 由后端 /plugin/agentRun 代跑 runPluginAgent，
            //   与「插件安装后」entry.ts 里 ctx.tsApi.agent.run 是同一条执行链（同提示词、同模型配置）。
            if (n.indexOf("speaker") >= 0 || n.indexOf("task-speaker") >= 0) {
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ agentName: n, input: args || {}, aiConfigKey: "storyMiniGameModel" }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data) {
                  const txt = String((j.data.output && j.data.output.text) || "").slice(0, 120);
                  log("✓ 角色发言器(真LLM) " + n + " mode=" + String((args||{}).mode || "response") + " → " + (j.data.ok ? txt : "失败 " + (j.data.error || "")));
                  return j.data;
                }
                const msg = (j && (j.msg || j.message)) || "后端 agentRun 返回异常";
                log("! 角色发言器调用失败：" + msg);
                return { ok: false, error: String(msg) };
              } catch (err) {
                const msg = String((err && err.message) || err);
                log("! 角色发言器请求异常：" + msg);
                return { ok: false, error: msg };
              }
            }
            // ★ 通用 plugin-llm 文本 agent（2026-12-12）：桩原先只认名字含
            //   sprite/quest/terrain/seg/ai-brain/shop 的 agent，其余一律 throw
            //   「dev-host 桩无插件 agent 通道」——插件用 PLUGIN_LLM_AGENT_NAME="plugin-llm"
            //   调文本 agent（如新鲜实体信息生成）时**必挂**，安装态却正常。
            //   这里补一条：plugin-llm → 后端 /toon-api/plugin/agentRun 代跑（宿主按 input.channel 路由）。
            //   禁止反引号（同 PAGE 模板）。
            if (n === "plugin-llm" || n.indexOf("plugin-llm") >= 0) {
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ agentName: n, input: args || {}, aiConfigKey: (args && args.aiConfigKey) || "storyMiniGameModel" }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data) {
                  log("✓ plugin-llm(真LLM) " + n + " → " + (j.data.ok ? "成功" : "失败 " + (j.data.error || "")));
                  return j.data;
                }
                const msg = (j && (j.msg || j.message)) || "后端 agentRun 返回异常";
                log("! plugin-llm 调用失败：" + msg);
                return { ok: false, error: String(msg) };
              } catch (err) {
                const msg = String((err && err.message) || err);
                log("! plugin-llm 请求异常：" + msg);
                return { ok: false, error: msg };
              }
            }
            // ★ 任务板委托生成 agent：与 speaker 同路——桩无 LLM 通道，由后端 /plugin/agentRun 代跑
            //   runPluginAgent（field-survival-quest-gener），与安装后 ctx.tsApi.agent.run 同一条执行链。
            //   2026-10-18：fetch 失败 / 后端无此 agent → 退到本页内的 runMockQuestGener
            //   兜底（function 声明在 PAGE 模板内，与本 agent.run 共享同个 <script> 闭包）。
            //   禁止反引号（同 PAGE 模板）。
            if (n.indexOf("quest") >= 0) {
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ agentName: n, input: args || {}, aiConfigKey: "storyMiniGameModel" }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data) {
                  const cnt = Array.isArray(j.data.output && j.data.output.quests) ? j.data.output.quests.length : 0;
                  log("✓ 任务生成 agent(真LLM) " + n + " → " + (j.data.ok ? cnt + " 条委托" : "失败 " + (j.data.error || "")));
                  return j.data;
                }
                log("! 任务生成 agent(真LLM) " + n + " 失败 → 退到本地兜底");
              } catch (err) {
                log("! 任务生成 agent(真LLM) " + n + " 异常：" + String((err && err.message) || err) + " → 退到本地兜底");
              }
              const out = await runMockQuestGener(args);
              if (out && out.ok && Array.isArray(out.output && out.output.quests) && out.output.quests.length) {
                log("✓ 任务生成 agent(本地兜底) " + n + " → " + out.output.quests.length + " 条委托");
                return out;
              }
              return out || { ok: false, error: "本地任务生成器未产出" };
            }
            // ★ 实体形象生图 agent：与 speaker/quest 同路——后端 /plugin/agentRun 代跑
            //   runPluginAgent（field-survival-sprite-gener）→ u.ai.image（storyImageModel 配置）。
            //   ★ 2026-10-20：按用户要求删除 mock 兜底——失败直接报错，不再假装生成成功。
            //   免费出图改走「程序生成」按钮（entry.ts 本地画图，不经此链路）。
            if (n === "field-survival-sprite-gener" || n.indexOf("sprite") >= 0) {
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ agentName: n, input: args || {}, aiConfigKey: "storyImageModel" }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data && j.data.ok && j.data.output && (j.data.output.image || j.data.output.url)) {
                  log("✓ 生图 agent(真LLM) " + n + " → " + (j.data.output.image || j.data.output.url).slice(0, 24) + "…");
                  return j.data;
                }
                const errMsg = (j && j.data && j.data.error) || "后端生图 agent 返回失败";
                log("✗ 生图 agent 失败：" + errMsg + "（mock 兜底已移除，请检查后端/模型配置，或用「程序生成」）");
                return { ok: false, error: errMsg };
              } catch (err) {
                const errMsg = String((err && err.message) || err);
                log("✗ 生图 agent 异常：" + errMsg + "（mock 兜底已移除；后端未启动时请先启动，或用「程序生成」）");
                return { ok: false, error: errMsg };
              }
            }
            // ★ 2026-12-04：M7 路段背景生图 agent（convoy-doomsday-seg-img）——
            //   名字不含 "sprite"，此前不进上面生图分支 → 落到末尾 throw「桩无插件 agent 通道」
            //   → 段图永远生成不出来（画布一片黑占位渐变）。按 input.channel==="image" 契约
            //   路由（与整改后的通用通道同口径），storyImageModel 配置。
            // ★ 2026-12-04：路段地形生成 agent（convoy-doomsday-terrain，文本）——
            //   真模型出 Tiled 图块层 JSON；与 seg-img 同路（/plugin/agentRun），用文本模型。
            if (n.indexOf("terrain") >= 0) {
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ agentName: n, input: args || {}, aiConfigKey: (args && args.aiConfigKey) || "storyMiniGameModel" }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data && j.data.ok && j.data.output) {
                  const out = j.data.output;
                  const text = typeof out === "string" ? out : (typeof out.text === "string" ? out.text : JSON.stringify(out));
                  log("✓ 地形 agent(真LLM) " + n + " → " + text.slice(0, 60) + "…");
                  return { ok: true, output: { text } };
                }
                const errMsg = (j && j.data && j.data.error) || (j && (j.msg || j.message)) || "后端地形 agent 返回失败";
                log("✗ 地形 agent 失败：" + errMsg);
                return { ok: false, error: errMsg };
              } catch (err) {
                const errMsg = String((err && err.message) || err);
                log("✗ 地形 agent 异常：" + errMsg + "（确定性拼装兜底，玩法不受阻断）");
                return { ok: false, error: errMsg };
              }
            }
            if (n.indexOf("seg-img") >= 0 || (args && args.channel === "image")) {
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ agentName: n, input: args || {}, aiConfigKey: (args && args.aiConfigKey) || "storyImageModel" }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data && j.data.ok && j.data.output && (j.data.output.image || j.data.output.url)) {
                  log("✓ 段生图 agent(真LLM) " + n + " → " + String(j.data.output.image || j.data.output.url).slice(0, 24) + "…");
                  return j.data;
                }
                const errMsg = (j && j.data && j.data.error) || "后端段生图 agent 返回失败";
                log("✗ 段生图 agent 失败：" + errMsg);
                return { ok: false, error: errMsg };
              } catch (err) {
                const errMsg = String((err && err.message) || err);
                log("✗ 段生图 agent 异常：" + errMsg + "（后端 60002 未启动时属于预期失败，玩法不受阻断）");
                return { ok: false, error: errMsg };
              }
            }
            // ★ 2026-12-10 载具图纸 agent（convoy-doomsday-vehicle-blueprint 及其 -pool/-img 后缀）：
            //   名字既不含 "sprite" 也不含 "terrain"/"seg-img" → 此前落到末尾 throw
            //   「dev-host 桩无插件 agent 通道」（即截图里的那条红字），图纸池永远生成不出来。
            //   按通用通道口径处理：
            //     · channel==="image"（-img 后缀）→ 走 /plugin/agentRun（storyImageModel）
            //     · 文本（参数/图纸池）→ /plugin/agentRun（storyMiniGameModel）
            if (n.indexOf("vehicle-blueprint") >= 0) {
              const isImg = n.indexOf("-img") >= 0 || (args && args.channel === "image");
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    agentName: n,
                    input: args || {},
                    aiConfigKey: (args && args.aiConfigKey) || (isImg ? "storyImageModel" : "storyMiniGameModel"),
                  }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data && j.data.ok && j.data.output) {
                  log("✓ 载具图纸 agent(真LLM) " + n + " → " + JSON.stringify(j.data.output).slice(0, 60) + "…");
                  return j.data;
                }
                const errMsg = (j && j.data && j.data.error) || (j && (j.msg || j.message)) || "后端载具图纸 agent 返回失败";
                log("✗ 载具图纸 agent 失败：" + errMsg);
                return { ok: false, error: errMsg };
              } catch (err) {
                const errMsg = String((err && err.message) || err);
                log("✗ 载具图纸 agent 异常：" + errMsg + "（后端 60002 未启动时属于预期失败）");
                return { ok: false, error: errMsg };
              }
            }
            if (n === "plugin-llm") {
              // ★ 2026-11-22 通用插件 LLM 通道（宿主不认识插件业务）：
              //   插件给 systemPrompt + userPrompt + 想要的模型 key，宿主只负责调模型、返回 JSON。
              //   群聊编排器（插件业务）就走这条。
              const llmKey = String(aiConfigKey || args?.aiConfigKey || "storyMiniGameModel");
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    agentName: "plugin-llm",
                    input: args || {},
                    aiConfigKey: llmKey,
                  }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data) {
                  log("✓ plugin-llm(" + llmKey + ") → " + JSON.stringify(j.data.output || j.data.error || "").slice(0, 100));
                  return j.data;
                }
                const msg = (j && (j.msg || j.message)) || "后端 agentRun 返回异常";
                log("! plugin-llm 调用失败：" + msg);
                return { ok: false, error: String(msg) };
              } catch (err) {
                const msg = String((err && err.message) || err);
                log("! plugin-llm 请求异常：" + msg);
                return { ok: false, error: msg };
              }
            }
            if (n.indexOf("ai-brain") >= 0 || n === "field-survival-ai-brain") {
              // ★ AI 托管大脑（短信回复/决策）：与 speaker/quest 同路——
              //   由后端 /plugin/agentRun 代跑 runPluginAgent（field-survival-ai-brain）。
              //   2026-10-31 修复：之前漏了这个分支 → 落到末尾 throw → sys_brain 必失败
              //   → 玩家发短信永远「等待对方回复…」。
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ agentName: "field-survival-ai-brain", input: args || {}, aiConfigKey: "storyMiniGameModel" }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data) {
                  const okFlag = j.data.ok ? "✓" : "✗";
                  log(okFlag + " AI大脑 agent(真LLM) → " + (j.data.ok ? "决策JSON " + JSON.stringify(j.data.output).slice(0, 80) : "失败 " + (j.data.error || "")));
                  return j.data;
                }
                const msg = (j && (j.msg || j.message)) || "后端 agentRun 返回异常";
                log("! AI大脑 agent 调用失败：" + msg);
                return { ok: false, error: String(msg) };
              } catch (err) {
                const msg = String((err && err.message) || err);
                log("! AI大脑 agent 请求异常：" + msg);
                return { ok: false, error: msg };
              }
            }
            if (n.indexOf("shop") >= 0) {
              await new Promise((r) => setTimeout(r, 240)); // 拟真网络 + 推理耗时
              return runMockShopAgent(args);
            }
            // ★ 2026-12-16：插件的**文本 agent**（副本设计 convoy-doomsday-dungeon /
            //   AI 骰子 convoy-doomsday-dungeon-dice / 副本对话 …）此前落到末尾 throw
            //   「桩无插件 agent 通道」→ 本地永远没有 AI（用户实测：AI 骰子必失败）。
            //   这些 agent 都带 systemPrompt+userPrompt → 与 plugin-llm 同路转发真 LLM
            //   （后端按 input 里的 systemPrompt/userPrompt 调模型）。
            if (args && typeof args.systemPrompt === "string" && args.systemPrompt) {
              try {
                const headers = { "Content-Type": "application/json" };
                if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
                  headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
                }
                const r = await fetch("/toon-api/plugin/agentRun", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    agentName: "plugin-llm",
                    input: args || {},
                    aiConfigKey: String((args && args.aiConfigKey) || "storyMiniGameModel"),
                  }),
                });
                const j = await r.json();
                if (j && j.code === 200 && j.data) {
                  if (j.data.ok) {
                    log("✓ 插件文本 agent(真LLM) " + n + " → " + String(j.data.output && j.data.output.text || "").slice(0, 60) + "…");
                  } else {
                    log("✗ 插件文本 agent 失败 " + n + "：" + String(j.data.error || "未知原因"));
                  }
                  return j.data;
                }
                const msg = String((j && (j.msg || j.message)) || "后端 agentRun 返回异常");
                log("! 插件文本 agent 调用失败 " + n + "：" + msg);
                return { ok: false, error: msg };
              } catch (err) {
                const msg = String((err && err.message) || err);
                log("! 插件文本 agent 请求异常 " + n + "：" + msg);
                return { ok: false, error: msg };
              }
            }
            log("⚠ entry.agent.run(" + n + ") 在 dev-host 桩不可用 → 使用内置兜底");
            throw new Error("dev-host 桩无插件 agent 通道");
          },
        },
    },
  };
  return entryCtx;
}

async function loadEntryModule() {
  if (entryMod) return entryMod;
  /* ★ 热更新：走 /dev-entry.js 端点（直读磁盘，绕开 vite transform 缓存）+ cache-bust 参数。
   *   两层缓存都要破：
   *   ① 浏览器 module map（同 URL 不重新取）→ 用 ?v=<时间戳> 破；
   *   ② vite 对 /@fs/*.js 的 transform 缓存（按文件路径、watch.ignored 致永不失效）
   *      → 换用 dev-host 中间件 /dev-entry.js，每次请求都读磁盘原文。
   *   否则「重编 entry.ts → 改了不生效」（实测：热更新日志显示成功但行为没变）。 */
  const url = "/dev-entry.js?v=" + (entryHotBust || ("boot" + Date.now()));
  // ★ 优先尝试 ESM 原生加载
  try {
    const mod = await import(/* @vite-ignore */ url);
    if (mod && typeof mod.handle_action === "function") {
      entryMod = mod;
      // ★ 版本标记（2026-12-27）：把实际加载到的源码特征打进日志 —— 用来判定
      //   「运行时跑的是不是磁盘最新构建」（此前热更新日志显示成功但行为没变，
      //   根因是 vite 的 transform 缓存 + watch.ignored）。
      try {
        const src = await fetch(url).then((r) => r.text());
        const tag = src.includes("pendingCut") ? "含 pendingCut(新)" : "旧版(无 pendingCut)";
        window.__entryVerTag = tag;
        log("✓ 已加载真实插件入口 entry.js（ESM 原生路径）· 版本标记:" + tag);
      } catch { window.__entryVerTag = "未知"; log("✓ 已加载真实插件入口 entry.js（ESM 原生路径）"); }
      return mod;
    }
    throw new Error("entry.js 未导出 handle_action");
  } catch (e) {
    log("! ESM import failed (" + (e && e.message ? e.message : String(e)) + ") → 尝试 CJS 兼容加载");
  }
  // ★ CJS-shim fallback：浏览器里没有 module.exports，用 Function 构造一个
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const code = await res.text();
    const module = { exports: {} };
    // 注意：code 末尾用 "\\n" 转义 —— 模板字符串会把单反斜杠转义字面替换成真实换行，
    // 真实换行把注释切碎会让后面的 return 语句变成顶层语句 → SyntaxError: 'return' outside of function
    const fn = new Function("module", "exports", "require", code + "\\n;module.exports = exports;");
    fn(module, module.exports, () => ({}));
    if (!module.exports || typeof module.exports.handle_action !== "function") {
      throw new Error("CJS-shim 加载后仍无 handle_action");
    }
    entryMod = module.exports;
    log("✓ 已加载真实插件入口 entry.js（薄宿主模式/CJS-shim）");
    return entryMod;
  } catch (e2) {
    throw new Error("CJS-shim 加载失败：" + (e2 && e2.message ? e2.message : String(e2)));
  }
}

/* ★ entry.js 磁盘热更新轮询：HEAD 探测 ETag/Last-Modified，变化 → cache-bust 预加载新模块。
 *   原子替换：import 成功才赋值 entryMod，失败沿用旧版（文件写一半时下一轮重试）。
 *   副产物：entry.js 因代码 bug 判死后，修好重编即可自愈（判死状态随热更新复位）。 */
async function pollEntryHot() {
  if (entryHotChecking) return;
  entryHotChecking = true;
  try {
    const res = await fetch("/dev-entry.js", { method: "HEAD", cache: "no-store" });
    const ver = res.headers.get("etag") || res.headers.get("last-modified");
    if (!ver) return;
    // ★ 2026-12-27 修「重编后不生效」的第二个形态：
    //   页面首载用的是**不带 ?v 的 URL** → vite 会命中它对 entry.js 的 transform 缓存
    //   （server.watch.ignored 让这份缓存不失效）→ 页面可能实际加载了**磁盘重编前的旧内容**；
    //   而首次校准又把「磁盘当前 ETag」记成基线 → 之后磁盘再不变就**永远不替换**（本次实测踩中：
    //   重编→开页面→生成仍走旧逻辑，直到再重编一次才热更新）。
    //   对策：首次校准**强制走一次 cache-bust 预加载 + 原子替换**（幂等、无副作用），
    //   保证 entryMod 一定等于磁盘最新版本；之后仍按 ETag 变化做增量替换。
    const isFirstCalib = entryHotLastVer == null;
    if (!isFirstCalib && ver === entryHotLastVer) return;
    const bust = Date.now();
    const mod = await import(/* @vite-ignore */ "/dev-entry.js?v=" + bust);
    if (!mod || typeof mod.handle_action !== "function") throw new Error("新构建未导出 handle_action");
    entryMod = mod;
    entryHotBust = bust;
    entryHotLastVer = ver;
    entryHotNeedNavReplay = true;
    if (entryBroken) { entryBroken = false; entryFailCount = 0; }
    log(isFirstCalib
      ? "⟳ entry.js 已对齐磁盘版本（首次校准强制 cache-bust 替换，避免 vite transform 缓存导致旧版常驻）"
      : "⟳ entry.js 已热更新（检测到磁盘重编，无需刷新页面；碰撞网格下一拍自动重放）");
  } catch (err) {
    log("! entry.js 热更新失败（文件可能正在写入），沿用旧版：" + (err && err.message ? err.message : err));
  } finally {
    entryHotChecking = false;
  }
}
setInterval(pollEntryHot, ENTRY_HOT_POLL_MS);
// 手动触发口（调试用）：window.__devHostReloadEntry()
window.__devHostReloadEntry = () => pollEntryHot();

/** 从 workshops 读 levelName 对应的地图 JSON，解析 SPAWN_POINT/PLAYER 对象，
 *  把 { x, y, mapName } 写入 entryCtx.tiledSpawn（被 entry.ts 的 case "start" 读）。
 *  ★ 关卡名 → 文件名不做任何硬编码表：从编辑器后端动态拉地图清单，
 *    按文件名 / display_name（= Tiled JSON 的 name 字段）匹配；
 *    编辑器后端不在时回退英文 slug 推导。
 */
let __mapListCache = null;   // [{ name, display_name }]
async function fetchMapList() {
  if (__mapListCache) return __mapListCache;
  try {
    const r = await fetch("http://127.0.0.1:8000/api/collections/" + encodeURIComponent(STORY));
    if (r.ok) {
      const j = await r.json();
      __mapListCache = Array.isArray(j.maps) ? j.maps : null;
    }
  } catch { __mapListCache = null; }
  return __mapListCache;
}
async function loadTiledSpawn(levelName) {
  if (!levelName || !entryCtx) return;
  const want = String(levelName).trim();
  // 1) 动态解析：编辑器后端的地图清单（name=文件名，display_name=Tiled name 中文名）
  let file = "";
  const list = await fetchMapList();
  if (list) {
    const hit = list.find(m => m.name === want) || list.find(m => m.display_name === want);
    if (hit) file = hit.name;
  }
  // 2) 回退：英文命名规则推导（"Mulberry Forest" → mulberryForest）
  if (!file) {
    const slug = want.replace(/[^0-9A-Za-z]+(.)/g, (_m, c) => c.toUpperCase()).replace(/[^0-9A-Za-z]/g, "");
    if (slug) file = slug.charAt(0).toLowerCase() + slug.slice(1);
  }
  if (!file) return;
  try {
    const r = await fetch("/story-data/convoy-doomsday/map_design/" + encodeURIComponent(STORY) + "/maps/" + file + ".json");
    if (!r.ok) return;
    const j = await r.json();
    const W = j.width || 0, H = j.height || 0;
    const actor = (j.layers || []).find(l => l.type === "objectgroup");
    if (!actor) return;
    // 优先取 SPAWN_POINT（旧地图没有就回退到 PLAYER）
    let hit = (actor.objects || []).find(o => (o.properties || []).find(p => p.name === "entity_type" && p.value === "SPAWN_POINT"));
    if (!hit) hit = (actor.objects || []).find(o => (o.properties || []).find(p => p.name === "entity_type" && p.value === "PLAYER"));
    if (!hit) return;
    // Tiled 对象坐标 (x,y 单位像素) → 世界坐标（米）：mapConfig.ts 已确认是 obj.x/32 - W/2
    entryCtx.tiledSpawn = {
      x: hit.x / 32 - W / 2,
      y: hit.y / 32 - 1 - H / 2,
      mapName: levelName,
    };
    log("✓ tiledSpawn 解析（" + levelName + "）→ (" + entryCtx.tiledSpawn.x.toFixed(2) + ", " + entryCtx.tiledSpawn.y.toFixed(2) + ")");
  } catch (e) {
    log("! tiledSpawn 解析失败（" + levelName + "）：" + (e && e.message ? e.message : String(e)));
  }
}

/** 把 action 交给 entry.js 执行；成功返回 true，失败（只报一次）返回 false 交给旧逻辑兜底 */
let entryFailCount = 0;
async function tryEntryAction(action, params) {
  // ★ 2026-12-11 自愈改造：旧实现一次异常就 entryBroken=true 永久禁用 → 之后所有
  //   skill/item/tick 走旧桩模拟：物品→假 buff_ring(#FFCC55) 不回血、tick→无野怪 AI。
  //   用户表现为「治疗无效、技能/物品全是黄色六边形、野怪不追击」且无任何提示。
  //   改为：连续 3 次失败才判死（偶发异常——网络抖动/竞态——下一拍自动恢复），
  //   判死时 showError 醒目提示，不再静默退化。
  if (entryBroken) return false;
  // ★ entry.js 热替换后的第一拍：重放暂存的 walkGrid —— 新模块 enemyNav 为空，
  //   而前端只在切图那一次发送 walkGrid（epoch 未变不再发），不重放则怪一直穿墙到下次切图。
  if (action === "tick" && entryHotNeedNavReplay && lastWalkGridStash && !(params && params.walkGrid)) {
    params = { ...(params || {}), walkGrid: lastWalkGridStash };
    entryHotNeedNavReplay = false;
  }
  try {
    const mod = await loadEntryModule();
    if (!entryCtx) buildEntryCtx();
    // ★ start / sys_travel 之前：解析目标关卡地图的 SPAWN_POINT/PLAYER 对象 → ctx.tiledSpawn。
    //   start 的 params 往往不带 levelName（选人阶段还不知道关卡），所以依次取
    //   params.levelName → entryState.levelName（上局恢复）→ "Mulberry Town" 兜底。
    //   sys_travel 的 params.mapName 就是目标图（地图面板「传送」按钮）。
    if (action === "start" || action === "start_init") {
      const lv = String(((params || {})).levelName || (entryState && entryState.levelName) || "Mulberry Town").trim();
      if (lv) await loadTiledSpawn(lv);
    }
    if (action === "sys_travel") {
      const lv = String(((params || {})).mapName || "").trim();
      if (lv) await loadTiledSpawn(lv);
    }
    if (!entryState && action !== "init" && action !== "start_init" && action !== "start") {
      await mod.handle_action("init", {}, null, entryCtx);
    }
    log("[dev-host] handle_action: " + action + " " + JSON.stringify(Object.keys(params || {})).slice(0, 80));
    const res = await mod.handle_action(action, params || {}, entryState, entryCtx);
    if (!res || !res.state) return false;
    entryFailCount = 0;
    entryState = res.state;
    // 反向同步参数卡：entry 内部 patchCard 改过的 card 要成为后续 tick 的 ctx 来源，
    // 否则下一个 tick 的 syncCardFromContext 会用旧 card 覆盖（卖出/购买结果丢失）
    if (entryState.playerCard) entryCtx.playerCard = entryState.playerCard;
    lastState = entryState;
    post(entryState, res.response || "");
    log("entry→ " + action + " ok" + (res.response ? " / " + res.response : ""));
    return true;
  } catch (err) {
    // ★ 2026-12-12 判死只统计核心链路 action：进段 30% fresh chain 会对多个新实体
    //   **连发** ai_fresh_sprite 生图请求，其中防重入被拒/参数缺失等本属「丢一张形象、
    //   图集兜底」的静默设计；它们此前也计入 entryFailCount → 3 连败判死 →
    //   tick 走旧桩无野怪 AI → 全场不追击（用户实测「进段后长时间不追击」真因之一，
    //   配合 entry.ts spKey TDZ 一起爆发）。生成类 action 失败不再计入判死。
    const CORE_ACTIONS = new Set(["tick", "skill", "item", "start", "start_init", "sys_travel"]);
    if (CORE_ACTIONS.has(action)) entryFailCount++;
    log("! entry.js 执行失败(" + entryFailCount + "/3) action=" + action + "：" + (err && err.message ? err.message : err));
    if (entryFailCount >= 3) {
      entryBroken = true;
      log("!! entry.js 连续失败已判死：skill/item 无真实结算、tick 无野怪 AI（不再静默退化）。");
      try { showError("entry.js 连续执行失败：" + (err && err.message ? err.message : err)); } catch { /* ignore */ }
    }
    return false;
  }
}

/* 串行队列：真宿主是串行处理 action 的，桩这里也必须串行，
   否则「每帧 tick + 并发的 sys_* 操作」会并发写 entryState 造成状态互相覆盖。
   tick 积压时直接丢弃（下一帧还会再来），避免队列越滚越长。 */
let entryChain = Promise.resolve();
let entryTickPending = false;

/* ★ 2026-12-20（用户要求「在延迟旁边显示积压」）：**动作队列指标**
   —— 延迟（网络 RTT）与积压（宿主动作排队）是两个维度：
      · waitMs = 本次 action 入队 → 开始执行的等待时长（积压造成的排序等待）
      · execMs = 开始执行 → 完成的执行时长
      · depth  = 执行时队列里还排着几个（积压数量）
   占比 = waitMs / (waitMs + execMs) = 「这次操作有多少时间花在排队上」。 */
let rtQueueDepth = 0;
let rtLastWaitMs = 0;
let rtLastExecMs = 0;
let rtLastDepth = 0;

function queueEntryAction(action, params) {
  // ★ 网络延迟 ping（2026-12-20）：**插队立即执行**。
  //   本桩的 action 是严格串行的（entryChain），队列里常堆着 LLM 类慢动作
  //   （短信/剧情/弹幕）→ ping 排在后面要等好几秒 → 测出 6 秒的**假延迟**。
  //   ping 零状态改动、几微秒完成，插队不影响任何逻辑（真宿主那边是 fast 锁，本来就不排队）。
  if (action === "sys_net_ping") {
    return tryEntryAction(action, params);
  }
  if (action === "tick") {
    if (entryTickPending) return Promise.resolve(true);
    entryTickPending = true;
  }
  const enqueuedAt = Date.now();
  rtQueueDepth++;
  const run = () => {
    const startedAt = Date.now();
    rtLastWaitMs = startedAt - enqueuedAt;   // ★排队等待（积压造成的排序等待）
    rtLastDepth = rtQueueDepth;              // ★执行时的队列深度（积压数量）
    const t0 = Date.now();
    return tryEntryAction(action, params).finally(() => {
      rtLastExecMs = Date.now() - t0;        // ★执行时长
      rtQueueDepth--;
      if (action === "tick") entryTickPending = false;
    });
  };
  const p = entryChain.then(run, run);
  entryChain = p.catch(() => {});
  return p;
}
const showError = (msg) => {
  const el = document.getElementById("error");
  el.textContent = msg;
  el.style.display = "flex";
  document.getElementById("wrap").style.display = "none";
  log("ERROR: " + msg);
};

// 启动时拉服务器 story runtime state。流程：
//   1) 从本地 workshops/.../${STORY}/story.json 读 sessionId/worldId（4 字段，不经常变）
//   2) 用 sessionId 调 POST {SERVICE_URL}/game/storyInfo（通过 /toon-api 走 vite 代理，避免 CORS）
//   3) 把 server response.state.player + .npcs 转为 test_state.json 的 roles 数组格式
//   4) 失败回退到本地 test_state.json（不打断开发）
async function loadStoryData() {
  if (!STORY) {
    showError("未指定 STORY：\\nnpm run debug -- --story=你的故事名 --conn");
    return false;
  }
  // 1) 读本地 story.json 拿 sessionId/worldId
  let sessionId = "";
  let worldId = 0;
  try {
    // 浏览器里没 node 的 resolve/existsSync/readFileSync，用 fetch 走 vite 静态服务
    const storyMetaUrl = "/story-data/convoy-doomsday/map_design/" + encodeURIComponent(STORY) + "/story.json";
    const metaR = await fetch(storyMetaUrl);
    if (metaR.ok) {
      const meta = await metaR.json();
      sessionId = String(meta.sessionId || "");
      worldId = Number(meta.worldId || 0);
    } else {
      log("! story.json HTTP " + metaR.status + " → fallback local");
      return await loadStoryFromLocal();
    }
  } catch (e) {
    log("! read story.json failed: " + e.message + " → fallback local");
    return await loadStoryFromLocal();
  }
  if (!sessionId) {
    log("! story.json 缺 sessionId → fallback local");
    return await loadStoryFromLocal();
  }
// 2) 调服务器（通过 /toon-api 代理）
  try {
    const headers = { "Content-Type": "application/json" };
    // dev-host 页面 fetch 时直接带 token（vite.config.ts 注入了 window.__AUTH_TOKEN__）
    if (typeof window !== "undefined" && window.__AUTH_TOKEN__) {
      headers["Authorization"] = "Bearer " + window.__AUTH_TOKEN__;
    }
    const r = await fetch("/toon-api/game/storyInfo", {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId }),
    });
    if (!r.ok) {
      log("! server storyInfo HTTP " + r.status + " → fallback local");
      return await loadStoryFromLocal();
    }
    const resp = await r.json();
    if (resp?.code !== 200 || !resp?.data) {
      log("! server response invalid (code=" + resp?.code + ") → fallback local");
      return await loadStoryFromLocal();
    }
    const srvData = resp.data;
    const srvState = srvData.state || {};
    // 3) 转换：state.player + state.npcs → roles[]
    //    ★ 参数卡（parameterCardJson）必须完整带出：entry.js 用它构建背包/技能/等级，
    //      前端系统面板直接读 state.playerCard → 与服务器数据一致。
    const roles = [];
    const numOr = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    // 角色在地图上的位置（角色卡「传送到」用）：兼容多种字段命名
    const posOf = (n) => {
      const p = n.position || n.pos || {};
      return {
        mapName: n.mapName || n.map || n.levelName || n.sceneName || p.mapName || "",
        x: numOr(n.x ?? p.x, 0),
        y: numOr(n.y ?? p.y, 0),
      };
    };
    if (srvState.player) {
      const p = srvState.player;
      const card = p.parameterCardJson || p.parameter_card_json || {};
      window.__STORY_PLAYER_CARD__ = JSON.parse(JSON.stringify(card));
      const lv = numOr(card.level, p.attributes?.cultivationInsight || 1);
      const pos = posOf(p);
      roles.push({
        id: p.id || "player",
        name: p.name || "玩家",
        roleType: p.roleType || "player",
        // ★ server avatarPath "/1/..." 改写到 /toon-asset/1/... 走 vite 代理
        avatarPath: (p.avatarPath && p.avatarPath.startsWith("/")) ? "/toon-asset" + p.avatarPath : (p.avatarPath || ""),
        description: p.description || "",
        initial_level: lv,
        level: lv,
        hp: numOr(card.hp, 100),
        maxHp: numOr(card.hp, 100),
        mp: numOr(card.mp, 0),
        exp: numOr(card.exp, 0),
        skills: Array.isArray(card.skills) ? card.skills : [],
        items: Array.isArray(card.items) ? card.items : [],
        parameterCardJson: card,
        mapName: pos.mapName,
        x: pos.x,
        y: pos.y,
      });
    }
    for (const [npcId, npc] of Object.entries(srvState.npcs || {})) {
      const n = npc;
      const card = n.parameterCardJson || n.parameter_card_json || {};
      const lv = numOr(card.level, n.initial_level || 1);
      const pos = posOf(n);
      roles.push({
        id: n.id || npcId,
        name: n.name || npcId,
        roleType: n.roleType || "npc",
        avatarPath: (n.avatarPath && n.avatarPath.startsWith("/")) ? "/toon-asset" + n.avatarPath : (n.avatarPath || ""),
        description: n.description || "",
        initial_level: lv,
        level: lv,
        hp: numOr(card.hp, 100),
        maxHp: numOr(card.hp, 100),
        mp: numOr(card.mp, 0),
        exp: numOr(card.exp, 0),
        skills: Array.isArray(card.skills) ? card.skills : [],
        items: Array.isArray(card.items) ? card.items : [],
        parameterCardJson: card,
        mapName: pos.mapName,
        x: pos.x,
        y: pos.y,
      });
    }
    // materials 占位：用 server inventory 转成 materials 格式（dev-host 后续转 items）
    const materials = (srvState.inventory || []).map((it, idx) => ({
      name: it.name || ("物品" + (idx + 1)),
      count: 1,
      effectType: "heal_hp",
      stats: { heal: 0 },
    }));
    // ★ 2026-11-23：故事全局背景 + 动态背景（给插件 agent 当发言上下文 —— 之前
    //   编排器/发言器拿到的背景是"（无）"，模型只能空洞敷衍）
    const __wSrv = srvData.world || {};
    const __wSettings = (typeof __wSrv.settings === "string")
      ? (function () { try { return JSON.parse(__wSrv.settings || "{}"); } catch (e) { return {}; } })()
      : (__wSrv.settings || {});
    storyData = {
      description: srvData.chapterTitle || STORY,
      world: { name: __wSrv.name || STORY },
      roles,
      monsters: [],
      materials,
      // 全局背景：world.settings.globalBackground（宿主同口径），回退 intro
      globalBackground: String(
        __wSettings.globalBackground || __wSrv.globalBackground || __wSrv.intro || "",
      ).slice(0, 2000),
      // 动态背景：storyInfo 顶层 dynamicGlobalBackground（记忆管理器维护）
      dynamicGlobalBackground: String(srvData.dynamicGlobalBackground || "").slice(0, 1500),
    };
    // ★ 把 sessionId 暴露给 game iframe（系统面板买/卖物品要发请求到服务器）
    if (typeof window !== "undefined") window.__STORY_SESSION_ID__ = sessionId;
    // ★ worldId 暴露出来：buildEntryCtx 要拼进 ctx（entry.ensureStoryVisualMap 用 worldName 查模板）
    if (typeof window !== "undefined") window.__STORY_WORLD_ID__ = worldId || undefined;
    log("✓ loaded story from server: " + STORY + " (roles: " + roles.length + ", materials: " + materials.length + ", session: " + sessionId + ")");
    return true;
  } catch (e) {
    log("! server fetch failed: " + e.message + " → fallback local");
    return await loadStoryFromLocal();
  }
}

// 回退：读本地 test_state.json
async function loadStoryFromLocal() {
  try {
    const r = await fetch(STORY_URL);
    if (!r.ok) {
      showError("无法读取 story 数据：" + STORY_URL + "\\nHTTP " + r.status + "\\n请确认 --story 名称正确");
      return false;
    }
    storyData = await r.json();
    if (typeof window !== "undefined") window.__STORY_SESSION_ID__ = "";
    log("✓ loaded story (local fallback): " + STORY + " (roles: " + (storyData.roles?.length || 0) + ", monsters: " + (storyData.monsters?.length || 0) + ", materials: " + (storyData.materials?.length || 0) + ")");
    return true;
  } catch (e) {
    showError("读取 story 失败：" + e.message + "\\n" + STORY_URL);
    return false;
  }
}

// ★ entity_types.json（Rotten-Soup 怪物权威数据，按 theme 加权刷怪）
let entityTypes = null;
async function loadEntityTypes() {
  const urls = ["/entity_types.json", "./entity_types.json", "../entity_types.json"];
  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (r.ok) {
        entityTypes = await r.json();
        log("✓ loaded entity_types.json (enemies: " + (entityTypes.enemies?.length || 0) +
            ", themes: " + Object.keys(entityTypes.dungeon_themes || {}).length + ")");
        return;
      }
    } catch { /* try next */ }
  }
  log("⚠ entity_types.json not found, falling back to story monsters");
}

// 当前关卡 → dungeon theme 映射（与 mockHost/mapConfig.THEME_BY_MAPNAME 对齐）
const THEME_BY_MAPNAME = {
  "Mulberry Town": null,
  "Mulberry Forest": "RUINS",
  "Mulberry Graveyard": "CATACOMBS",
  "Lich Lair": "CATACOMBS",
  "Loot Goblin Lair": "RUINS",
  "Mulberry Dungeon": "RUINS", "Mulberry Dungeon 2": "RUINS", "Mulberry Dungeon 3": "RUINS",
  "Mulberry Dungeon 4": "RUINS", "Mulberry Dungeon 5": "RUINS",
  "Forest Dungeon": "RUINS", "Forest Dungeon 2": "RUINS", "Forest Dungeon 3": "RUINS",
  "Forest Dungeon 4": "RUINS", "Forest Dungeon 5": "RUINS",
  "Kingdom": null,
  "Lich Boss": "CATACOMBS",
};
function currentTheme(levelName) {
  if (!levelName) return "RUINS";
  if (THEME_BY_MAPNAME[levelName] !== undefined) return THEME_BY_MAPNAME[levelName];
  if (/graveyard|lich|crypt|catacomb|tomb/i.test(levelName)) return "CATACOMBS";
  if (/mine|cave/i.test(levelName)) return "MINE";
  if (/ice|frost|snow/i.test(levelName)) return "ICE";
  return "RUINS";
}

// 按 theme 权重从 entity_types 抽一个敌人
function pickMonsterByWeight(theme) {
  if (!entityTypes || !theme || !entityTypes.dungeon_themes) return null;
  const t = entityTypes.dungeon_themes[theme];
  if (!t || t._deprecated) return null;
  const dist = t.mob_distribution || {};
  const total = Object.values(dist).reduce((a, b) => a + (typeof b === "number" ? b : 0), 0);
  if (total <= 0) return null;
  let r = Math.random() * total;
  for (const [type, w] of Object.entries(dist)) {
    r -= w;
    if (r <= 0) return entityTypes.enemies.find((e) => e.entity_type === type)
      || entityTypes.special_enemies?.find((e) => e.entity_type === type) || null;
  }
  return null;
}

// 把 test_state.json 的 materials 映射成 ItemSlot
function materialsToItems(materials) {
  if (!Array.isArray(materials)) return [];
  return materials.map((m) => {
    let slotType = "utility";
    if (m.effectType === "heal_hp") slotType = "hp";
    else if (m.effectType === "heal_mp" || m.effectType === "heal_sp") slotType = "mp";
    else if (m.effectType === "attack") slotType = "atk";
    else if (m.effectType === "buff" || m.effectType === "defense") slotType = "buff";
    const heal = (m.stats && typeof m.stats.heal === "number") ? m.stats.heal : 0;
    return {
      name: m.name,
      count: m.count ?? 1,
      heal: (m.effectType === "heal_mp" || m.effectType === "heal_sp") ? 0 : heal,
      mp:    (m.effectType === "heal_mp" || m.effectType === "heal_sp") ? heal : 0,
      type: slotType,
      matId: m.matId,
      matType: m.type,
      description: m.description,
      priceBlack: m.priceBlack,
      stats: m.stats,
      singleUse: m.singleUse,
    };
  });
}

// 默认 4 个技能（和插件 mockHost 默认对齐：近战/远程/治疗/护盾）
const DEFAULT_SKILLS = [
  { name: "冲斩", power: 20, cost: 0, cd: 24, cdLeft: 0, type: "atk", range: "melee" },
  { name: "火球", power: 25, cost: 0, cd: 30, cdLeft: 0, type: "atk", range: "ranged" },
  { name: "治疗", power: 30, cost: 0, cd: 40, cdLeft: 0, type: "heal", range: "melee" },
  { name: "护盾", power: 0, cost: 0, cd: 60, cdLeft: 0, type: "buff", range: "melee" },
];

/* ★ 2026-12-21 安全区判定/推出（旧桩 AI 兜底分支专用，与 entry.ts inSafeZone /
 *   pushOutOfSafeZones / mockHost.pushOutOfSafeZones 同语义——「三处同语义」补齐第三处）：
 *   entry.js 连续 3 次核心动作失败判死后 tick 落到本桩 AI，此前这条路径完全没有
 *   安全区概念 → 降级期间野怪在圈内照样追杀玩家（守卫静默消失）。 */
function __devInSafeZone(x, y) {
  const zs = lastState && lastState.safeZones;
  if (!Array.isArray(zs) || !zs.length) return false;
  for (const z of zs) {
    if (!z || !Number.isFinite(Number(z.x)) || !Number.isFinite(Number(z.y))) continue;
    if (z.rx != null && z.ry != null) {
      if (Math.abs(Number(z.x) - x) <= Number(z.rx) && Math.abs(Number(z.y) - y) <= Number(z.ry)) return true;
    } else {
      const r = Number(z.r);
      if (Number.isFinite(r) && r > 0 && Math.hypot(Number(z.x) - x, Number(z.y) - y) <= r) return true;
    }
  }
  return false;
}
function __devPushOutOfSafeZones(x, y) {
  let px = x, py = y;
  const zs = (lastState && lastState.safeZones) || [];
  if (!Array.isArray(zs)) return { x: px, y: py };
  for (const z of zs) {
    if (!z || !Number.isFinite(Number(z.x)) || !Number.isFinite(Number(z.y))) continue;
    if (z.rx != null && z.ry != null) {
      const rx = Number(z.rx), ry = Number(z.ry);
      if (Math.abs(Number(z.x) - px) > rx || Math.abs(Number(z.y) - py) > ry) continue;
      const dx = px - Number(z.x), dy = py - Number(z.y);
      if (rx + 2 - Math.abs(dx) < ry + 2 - Math.abs(dy)) px = Number(z.x) + Math.sign(dx || 1) * (rx + 2);
      else py = Number(z.y) + Math.sign(dy || 1) * (ry + 2);
    } else {
      const r = (Number(z.r) || 30) + 2;
      const dd = Math.hypot(px - Number(z.x), py - Number(z.y));
      if (dd <= r) {
        const k = (r + 0.01) / (dd || 0.01);
        px = Number(z.x) + (px - Number(z.x)) * k;
        py = Number(z.y) + (py - Number(z.y)) * k;
      }
    }
  }
  return { x: px, y: py };
}

window.addEventListener("message", async (e) => {
  const d = e?.data;
  if (!d || typeof d !== "object") return;
  log("iframe→ " + JSON.stringify(d).slice(0, 240));
  if (d.type === "tf_plugin_tick") {
    log("[tick] action=" + d.action + " from=" + (e.source === window ? "self" : "iframe"));
  }
  if (d.type === "tf_plugin_loaded") {
    log("HOST: tf_plugin_loaded received, loading story...");
    const ok = await loadStoryData();
    if (!ok) { log("HOST: loadStoryData failed"); return; }
    await loadEntityTypes();
    await mergeLocalMaterials(); // ★ 世界书补全：服务端只回 inventory，本地 test_state.json 才是完整物资条录
    await seedQuestDefs();        // ★ 任务表播种：故事目录 quests.json → 插件会话数据 quest_defs
    await seedChainDefs();        // ★ 主线链播种：故事目录 main-quests.json → 插件会话数据 chain_defs
    await seedStoryVisualMap();   // ★ 视觉地图包播种：map_design/<story>.tbg → 模板 map_visual:<story>
    log("HOST: story+entityTypes loaded, pushing select state");
    // ★ 直接同步推 select state（不用 setTimeout，background tab 上不可靠）
    lastState = {
      phase: "select", version: 5, tick: 0,
      world: { w: 3000, h: 3000 },
      roles: storyData.roles || [],
      selections: { participants: [], spectators: [], enemies: [] },
      entities: [], chests: [], potions: [], floaters: [],
      skills: DEFAULT_SKILLS,
      items: materialsToItems(storyData.materials || []),
      skillPage: 0, itemPage: 0,
      exp: 0, money: 0, drops: [], kills: 0,
      events: ["dev-host 已推送 select 状态（" + STORY + "）"],
      result: null,
      map: null, mapSource: "fallback",
    };
    // ★ 真实插件 entry.js 接管（薄宿主）：init 返回带服务器参数卡的 select state
    if (await queueEntryAction("init", {})) {
      log("HOST: entry.js 已接管（init → select state）");
      return;
    }
    post(lastState);
    log("host→ pushed select state (roles: " + lastState.roles.length + ", items: " + lastState.items.length + ")");
  }
  // ★ 薄宿主：--conn 桩下所有动作优先交给真实插件 entry.js 执行（与「安装后」路径一致）
  if (d.type === "tf_plugin_tick" && typeof d.action === "string") {
    // ★ 暂存最近的 walkGrid 载荷（前端只在切图那一次发送）：entry.js 热替换后
    //   新模块 enemyNav 为空，tryEntryAction 会在下一拍把它重放给新模块。
    if (d.action === "tick" && d.params && d.params.walkGrid && d.params.walkGrid.grid) {
      lastWalkGridStash = d.params.walkGrid;
    }
    log("[dev-host] → entry " + d.action);
    if (await queueEntryAction(d.action, d.params || {})) return;
  }
  // ★ 2026-12-04：tf_plugin_action 同样转发（与真机宿主协议对齐）——
  //   segImage.mjs 的 ai_generate_segment_img 走 tf_plugin_action（M7 设计：真机由
  //   PluginAiChannel/插件后端处理），此前 dev-host 只认 tf_plugin_tick → 段生图请求
  //   被静默丢弃 → imageUrl 永远 null → 画布永远画占位渐变（用户看到的一片黑）。
  if (d.type === "tf_plugin_action" && typeof d.action === "string") {
    log("[dev-host] → entry(action) " + d.action);
    if (await queueEntryAction(d.action, d.params || {})) return;
  }
  if (d.type === "tf_plugin_tick" && d.action === "start") {
    if (!storyData) { showError("storyData 未加载"); return; }
    const sel = d.params?.selections || {};
    const roles = storyData.roles || [];
    const playerRole = roles.find((r) => r.roleType === "player") || roles[0];
    const ents = [];
    if (playerRole) {
      const lv = playerRole.initial_level || 10;
      const s = 1 + (lv - 1) * 0.3;
      ents.push({
        id: playerRole.id || "p1", name: playerRole.name || "玩家", side: "player",
        x: 0, y: 0, vx: 0, vy: 0,
        hp: Math.floor(100 * s), maxHp: Math.floor(100 * s),
        mp: Math.floor(30 + lv * 5), maxMp: Math.floor(30 + lv * 5),
        exp: 0, expToNext: Math.floor(50 * Math.pow(1.5, lv - 1)),
        level: lv, atk: 30, def: 10, facing: 0, cooldown: 0, alive: true,
        avatarPath: playerRole.avatarPath,
      });
    }
    (sel.participants || []).forEach((id, i) => {
      // participants 可能是 id(r02) 也可能是 name(裴勇)，两种都尝试匹配
      const r = roles.find((x) => x.id === id) || roles.find((x) => x.name === id);
      // ★ 不再自动生成"莫名奇妙"的 NPC ally——
      //   participants 必须在选人面板由用户显式勾选才生成实体；空数组 / 全是玩家本人 → 0 ally
      if (!r) return;
      if (playerRole && r.id === playerRole.id) return;
      const lv = r.initial_level || 10;
      const s = 1 + (lv - 1) * 0.3;
      // ★ 玩家中心 50 米半径随机（避开 5 米内）
      const ang = Math.random() * Math.PI * 2;
      const dist = -20 + Math.random() * 20;
      ents.push({
        id: r.id, name: r.name, side: "ally",
        x: Math.cos(ang) * dist, y: Math.sin(ang) * dist, vx: 0, vy: 0,
        hp: Math.floor(100 * s), maxHp: Math.floor(100 * s),
        mp: Math.floor(30 + lv * 5), maxMp: Math.floor(30 + lv * 5),
        exp: 0, expToNext: Math.floor(50 * Math.pow(1.5, lv - 1)),
        level: lv, atk: 25, def: 8, facing: 0, cooldown: 0, alive: true, avatarPath: r.avatarPath,
      });
    });
    // ★ 直接同步推 playing state（用 setTimeout(200) 在 background tab 上不可靠，
    //   bsk 控制台时整个 setTimeout 队列被节流到 1Hz，start action 永远到不了）
    lastState = {
      phase: "playing", version: 5, tick: 0,
      world: { w: 3000, h: 3000 },
      // ★ 保留 roles：playing 推空 roles → onHostState 整份替换 → 选人阶段无角色可选
      roles: storyData.roles || [],
      selections: { participants: sel.participants || [], spectators: sel.spectators || [], enemies: sel.enemies || [] },
      entities: ents, chests: [], potions: [], floaters: [],
      skills: DEFAULT_SKILLS,
      items: materialsToItems(storyData.materials || []),
      skillPage: 0, itemPage: 0,
      exp: 0, money: 0, drops: [], kills: 0,
      events: ["dev-host: 游戏开始（" + STORY + "）"],
      result: null,
      map: null, mapSource: "fallback",
    };
    post(lastState);
    log("host→ pushed playing state (ents: " + ents.length + ")");
  }
  if (d.type === "tf_plugin_tick" && d.action === "tick") {
    if (!lastState) return;
    // ★ 用 50ms 间隔的"服务器 tick"——每次客户端发 tf_plugin_tick，
    //   把请求参数合并到 lastPendingTick，由服务器定时器自己驱动 AI。
    //   这避免了 background tab 上 setTimeout/RAF 被节流导致 AI 不跑。
    if (!window._devHostInterval) {
      window._devHostInterval = setInterval(() => {
        const p = window._devHostPending || {};
        window._devHostPending = null;
        // ★ 客户端上报的当前关卡名（跨 frame 传值的唯一通道是 tick 消息）
        if (p.levelName) currentLevelName = p.levelName;
        // ★ 安全区随 localEnemies 每 tick 上报（与 entry.ts tick case 同口径：
        //   空数组照收清残留；载荷不带该字段则保持原值）。entry.js 判死降级到本桩 AI 时
        //   守卫数据源不能断——否则降级期间安全区完全失效。
        const __szArr = p.localEnemies && p.localEnemies.safeZones;
        if (Array.isArray(__szArr)) {
          lastState.safeZones = __szArr
            .filter((z) => z && Number.isFinite(Number(z.x)) && Number.isFinite(Number(z.y)))
            .map((z) => ({
              name: z.name || "",
              x: Number(z.x),
              y: Number(z.y),
              r: z.r != null && Number.isFinite(Number(z.r)) ? Number(z.r) : undefined,
              rx: z.rx != null && Number.isFinite(Number(z.rx)) ? Number(z.rx) : undefined,
              ry: z.ry != null && Number.isFinite(Number(z.ry)) ? Number(z.ry) : undefined,
            }));
        }
        // ★ 玩家已死（over）→ 结算画面，停跑战斗 AI / 刷怪（客户端 loop 也已停发）
        if (lastState.phase === "over") return;
        // ★ 自己计数 tick（p.tick 是客户端的，可能为 0）
        lastState.tick = (lastState.tick || 0) + 1;
        // ★ V2 修复（2026-11-13，同步 entry.ts）：时间基准提前到敌人 AI 之前算——
        //   实体 e.cooldown（攻击间隔）必须按真实时间折算衰减，否则玩家站桩 3 秒后
        //   前端降到 1Hz 时，45 tick 的攻击间隔从 4.5s 拉长成 45s（怪打一下就停很久）。
        //   ⚠️ 只能在这里算一次（写 _tickAtMs 有副作用），后面的飘字/vfx 衰减段直接复用。
        const _nowMs = Date.now();
        const _lastMs = Number(lastState._tickAtMs || 0);
        lastState._tickAtMs = _nowMs;
        const _dec = _lastMs > 0
          ? Math.max(1, Math.min(100, Math.round((_nowMs - _lastMs) / 100)))
          : 1;
        // ★ 必须每次重新读 lastState.entities —— 之前 const ents = ... 会把旧数组引用
        //   冻结，野怪同步段重建 lastState.entities 后下面的逻辑仍改旧数组，
        //   导致 server push 出去的仍然是旧 11 只野怪（dev-host 永远在用切关前的引用）。
        const ents = lastState.entities;
        // ★ P1 打击感衰减（dev-host 桩同步 entry.ts / mockHost.ts）：
        //   震屏/顿帧每 tick -1 帧；击退速度 ×0.75 衰减并积分到位置；死亡淡出 -100ms
        if (lastState.screenShake > 0) {
          lastState.screenShake -= 1;
          if (lastState.screenShake === 0) lastState.screenShakeIntensity = 0;
        }
        if (lastState.hitStopFrames > 0) lastState.hitStopFrames -= 1;
        for (const e of ents) {
          if (e.knockbackVx != null || e.knockbackVy != null) {
            // ★ NaN 防护：任一轴缺省按 0 处理（单轴击退时另一轴不能被 undefined 污染成 NaN）
            e.x += e.knockbackVx || 0; e.y += e.knockbackVy || 0;
            e.knockbackVx = (e.knockbackVx || 0) * 0.75;
            e.knockbackVy = (e.knockbackVy || 0) * 0.75;
            if (Math.abs(e.knockbackVx) < 0.001) delete e.knockbackVx;
            if (Math.abs(e.knockbackVy) < 0.001) delete e.knockbackVy;
          }
          if (e.deathMs != null && e.deathMs > 0) {
            e.deathMs = Math.max(0, e.deathMs - 100);
          }
        }
        // 1. 镜像玩家位姿（前端权威）
        const me = ents.find((e) => e.side === "player");
        if (me) {
          const playerInfo = p.player || {};
          if (Number.isFinite(playerInfo.x)) me.x = playerInfo.x;
          if (Number.isFinite(playerInfo.y)) me.y = playerInfo.y;
          if (Number.isFinite(playerInfo.facing)) me.facing = playerInfo.facing;
          me.vx = 0; me.vy = 0;
          // 自然回复
          if (lastState.tick % 10 === 0) me.mp = Math.min(me.maxMp, (me.mp || 0) + 3);
          if (lastState.tick % 30 === 0) me.hp = Math.min(me.maxHp, me.hp + 1);
        }
      // 2. 敌人 AI（game.md 62-69）：
      //    ① 侦测/发起攻击距离 4m —— 4m 内才追击
      //    ② 伤害判定：近战 0.5m / 远程 4m
      //    ③ 玩家逃出 4m → 野怪停止追击、走回出生点（拴绳）
      const target = me;
      for (const e of ents) {
        if (e.side !== "enemy" || !e.alive || !target || !target.alive) { continue; }
        // ★ 安全区守卫（与 entry.ts 敌怪 AI 同语义）：玩家在圈内 → 圈内怪立即推出 +
        //   本拍冻结（不追不攻；巢点在圈内一并推出，防止脱战归位又把它拉回来）。
        //   不改 aiState——出圈后按原状态恢复（与宿主守卫口径一致）。
        if (__devInSafeZone(target.x, target.y)) {
          if (__devInSafeZone(e.x, e.y)) {
            const __out = __devPushOutOfSafeZones(e.x, e.y);
            e.x = __out.x; e.y = __out.y;
            if (e.homeX != null && e.homeY != null && __devInSafeZone(e.homeX, e.homeY)) {
              const __h = __devPushOutOfSafeZones(e.homeX, e.homeY);
              e.homeX = __h.x; e.homeY = __h.y;
            }
          }
          continue;
        }
        const dx = target.x - e.x;
        const dy = target.y - e.y;
        const d2 = Math.hypot(dx, dy) || 0.001;
        const isRanged = e.isRanged === true;
        const home = e.homeX !== undefined ? e : null;
        // ── 拴绳：离开出生点 > 4m 且玩家不在 4m 攻击圈内 → 回出生点 ──
        const homeD = home ? Math.hypot(e.x - e.homeX, e.y - e.homeY) : 0;
        if (d2 > 4) {
          // 脱战：走向出生点
          if (home && homeD > 0.3) {
            const hx = e.homeX - e.x;
            const hy = e.homeY - e.y;
            const hd = Math.hypot(hx, hy) || 0.001;
            const sp = 2.0 * 0.1;
            e.x += (hx / hd) * sp; e.y += (hy / hd) * sp;
            e.facing = hx > 0 ? 0 : 180;
          }
          // ★ V2 修复：按 _dec（真实时间）衰减，1Hz 挂机档下攻击间隔不再拉长 10 倍
          e.cooldown = Math.max(0, (e.cooldown || 0) - _dec);
          // ★ V2：脱战 → 无仇恨（前端据此隐藏感叹号）
          e.aiState = "idle";
          continue;
        }
        // ── 4m 内：追击 + 攻击 ──
        // ★ V2：进入 4m 探测半径 → 有仇恨（前端据此显示红色感叹号）
        e.aiState = "chase";
        if (isRanged) {
          if (d2 > 4) {
            const sp = 2.0 * 0.1;
            e.x += (dx / d2) * sp; e.y += (dy / d2) * sp;
          } else if (d2 < 2.5) {
            const sp = 1.5 * 0.1;
            e.x -= (dx / d2) * sp; e.y -= (dy / d2) * sp;
          }
        } else {
          if (d2 > 0.4) {
            const sp = 2.0 * 0.1;
            e.x += (dx / d2) * sp; e.y += (dy / d2) * sp;
          }
        }
        e.facing = dx > 0 ? 0 : 180;
        // ★ V2 修复：按 _dec（真实时间）衰减，同 entry.ts
        e.cooldown = Math.max(0, (e.cooldown || 0) - _dec);
        // 伤害判定距离：近战 0.5m / 远程 4m（game.md 63-64）
        const attackRange = isRanged ? 4 : 0.5;
        if (d2 < attackRange && e.cooldown <= 0) {
          const dmg = Math.max(1, (e.atk || 5) - (target.def || 0));
          target.hp = Math.max(0, target.hp - dmg);
          target.hitFlashMs = 250;
          // ★ V2：带色飘字 + 头顶 hurt 徽章（玩家受击=粉红，与 entry.ts 一致）
          v2ApplyHurt(lastState, target, dmg);
          e.cooldown = 40;
          // ★ P1 打击感（dev-host 桩同步 entry.ts）：怪打玩家 → 震屏 + 顿帧 + 玩家被击退
          lastState.screenShake = 6; lastState.screenShakeIntensity = 4;
          lastState.hitStopFrames = 3;
          const kdx = target.x - e.x, kdy = target.y - e.y;
          const kd = Math.hypot(kdx, kdy) || 1;
          target.knockbackVx = (kdx / kd) * 0.4;
          target.knockbackVy = (kdy / kd) * 0.4;
          if (target.hp <= 0) {
            target.alive = false;
            lastState.events.push("[mock] 玩家被 " + e.name + " 击倒");
            lastState.phase = "over";
            lastState.result = { reason: "death", exp: lastState.exp, money: lastState.money, drops: lastState.drops, kills: lastState.kills, survivedTicks: lastState.tick };
          }
        }
      }
      // 3. 玩家自动攻击（每 30 tick）：近战 0.5m / 远程 4m（game.md 63）
      if (me && me.alive && lastState.tick % 30 === 0) {
        let closest = null, minD = Infinity;
        for (const e of ents) {
          if (e.side !== "enemy" || !e.alive) continue;
          const dd = Math.hypot(e.x - me.x, e.y - me.y);
          const reach = 0.5;
          if (dd < reach && dd < minD) { minD = dd; closest = e; }
        }
        if (closest) {
          const dmg = Math.max(1, (me.atk || 30) - (closest.def || 0));
          closest.hp = Math.max(0, closest.hp - dmg);
          closest.hitFlashMs = 250;
          me.actionBobMs = 300;
          // ★ V2：带色飘字 + 头顶 hurt 徽章（敌怪受击=红色）
          v2ApplyHurt(lastState, closest, dmg);
          // ★ P1 打击感（dev-host 桩同步 entry.ts）：打中怪 → 震屏 + 顿帧 + 怪被击退
          lastState.screenShake = 6; lastState.screenShakeIntensity = 4;
          lastState.hitStopFrames = 3;
          const kdx = closest.x - me.x, kdy = closest.y - me.y;
          const kd = Math.hypot(kdx, kdy) || 1;
          closest.knockbackVx = (kdx / kd) * 0.4;
          closest.knockbackVy = (kdy / kd) * 0.4;
          // ★ 默认攻击特效：红色火花 + 命中爆炸
          if (!lastState.vfx) lastState.vfx = [];
          lastState.vfx.push({ id: "vfx_" + lastState.tick + "_" + Math.random().toString(36).slice(2, 6), kind: "spark", entityId: closest.id, x: closest.x, y: closest.y, life: 8, total: 8, color: "#ff5a5a" });
          lastState.vfx.push({ id: "vfx_" + lastState.tick + "_" + Math.random().toString(36).slice(2, 6), kind: "explosion", entityId: closest.id, x: closest.x, y: closest.y, life: 6, total: 6, color: "#ff8c3a" });
          if (closest.hp <= 0) {
            closest.alive = false;
            closest.deathMs = 400;   // ★ P1：死亡淡出 400ms（alive=false 但 deathMs>0 仍渲染渐隐）
            lastState.kills++;
            lastState.money = (lastState.money || 0) + 3;
            me.exp = (me.exp || 0) + (closest.level || 1) * 5;
            lastState.events.push("[mock] 击杀 " + closest.name + " (+" + ((closest.level || 1) * 5) + "exp +3money)");
          }
        }
      }
      // 4. 盟友 AI：跟随玩家 + 自动攻击最近敌人（每 30 tick）
      for (const a of ents) {
        if (a.side !== "ally" || !a.alive) continue;
        const target2 = ents.filter((e) => e.side === "enemy" && e.alive).sort((x, y) => Math.hypot(x.x - a.x, x.y - a.y) - Math.hypot(y.x - a.x, y.y - a.y))[0];
        if (target2) {
          const dd = Math.hypot(target2.x - a.x, target2.y - a.y);
          if (dd < 1.5 && (a.cooldown || 0) <= 0) {
            const dmg = Math.max(1, (a.atk || 25) - (target2.def || 0));
            target2.hp = Math.max(0, target2.hp - dmg);
            target2.hitFlashMs = 250;
            a.actionBobMs = 300;
            // ★ V2：带色飘字 + 头顶 hurt 徽章（敌怪受击=红色）
            v2ApplyHurt(lastState, target2, dmg);
            // ★ P1 打击感（dev-host 桩同步 entry.ts）：盟友击中 → 震屏 + 击退（不加顿帧，避免盟友打怪频繁冻结玩家操作）
            lastState.screenShake = 6; lastState.screenShakeIntensity = 3;
            const kdx = target2.x - a.x, kdy = target2.y - a.y;
            const kd = Math.hypot(kdx, kdy) || 1;
            target2.knockbackVx = (kdx / kd) * 0.4;
            target2.knockbackVy = (kdy / kd) * 0.4;
            a.cooldown = 30;
            if (target2.hp <= 0) {
              target2.alive = false;
              target2.deathMs = 400;   // ★ P1：死亡淡出
              lastState.kills++;
              lastState.money = (lastState.money || 0) + 3;
              lastState.events.push("[mock] 盟友 " + a.name + " 击杀 " + target2.name);
            }
          }
        }
      }
      // 5. 野怪生成（game.md 67-69）：出生点/等级/类型来自地图 json（mulberryForest.json
      //    Actors 层），由客户端切关时生成 mapmob_* 并经 tick.localEnemies 上报。
      //    dev-host 不随机刷怪！只做两件事：
      //    ① 收到 localEnemies 清单（epoch 变化 = 切图/补怪）→ 以它为准重建 server 侧敌怪表
      //    ② 死亡的地图怪记 respawnAt；玩家离开该地图 30 秒后重新生成（game.md：离开当前地图30秒后重新生成野怪）
      const le = p.localEnemies;
      if (le && Array.isArray(le.list) && le.epoch !== lastState._mobEpoch) {
        console.log("[devHost] 收到新清单 epoch=" + le.epoch + " list=" + le.list.length + " (之前=" + lastState._mobEpoch + ")");
        lastState._mobEpoch = le.epoch;
        // 保留玩家/盟友，删除 server 侧全部敌怪（客户端是权威）
        const keep = ents.filter((e) => e.side !== "enemy");
        const bounds = le.bounds || { lx: 29, ly: 19 };
        for (const m of le.list) {
          keep.push({
            id: m.id, name: m.name, side: "enemy",
            x: m.x, y: m.y, vx: 0, vy: 0,
            hp: m.hp, maxHp: m.maxHp || m.hp,
            mp: 0, maxMp: 0, exp: m.exp || 0, expToNext: 0,
            level: m.level || 1, atk: m.atk, def: m.def,
            facing: 180, cooldown: 0, alive: m.alive !== false,
            avatarPath: m.avatarPath, isRanged: m.isRanged === true,
            homeX: m.x, homeY: m.y,            // ★ 拴绳出生点 = 地图 json 的出生点
            mapMob: true,                      // ★ 标记：地图怪（离开地图 30s 重生）
            _deadAt: m.alive === false ? 0 : undefined,
          });
        }
        lastState.entities = keep;
        lastState.events.push("[mock] 地图野怪同步（" + le.list.length + " 只）");
      }
      // 关卡名跟踪（仅日志用，不做刷怪控制）
      if (currentLevelName !== lastState._mobLevel) {
        lastState._mobLevel = currentLevelName;
      }
      // 6. 飘字/vfx/cd 衰减
      //    ★ 时间基准（2026-11-10）：按**真实经过时间**折算递减，不是每 tick 减 1。
      //      宿主 tick 频率不恒定 —— 前端 3 秒无输入后把上报降到 1Hz（挂机档），
      //      「每 tick 减 1」会让冷却/特效慢 10 倍（表现：冷却不像秒、特效不消失）。
      //      与 entry.ts tickDeltaMs / mockHost mockTickDec 同一口径。
      //    ★ 2026-11-13：_dec 已提前到 tick 开头算（敌人 AI 的 cooldown 也要用），
      //      这里直接复用 —— _tickAtMs 写入有副作用，全 tick 只能算一次。
      lastState.floaters = lastState.floaters.filter((f) => { f.life -= _dec; return f.life > 0; });
      if (lastState.vfx) lastState.vfx = lastState.vfx.filter((v) => { v.life -= _dec; return v.life > 0; });
      // ★ V2_2（2026-11-13）改造5/6：特效密度裁剪（与 entry.ts pushVfx 同规则：每实体≤3、野怪全局≤5）
      vfxPruneDensity(lastState);
      // ★ V2（2026-11-13）：过期徽章清理 + buff 到期 + 指示区衰减（与 entry.ts step() 一致）
      v2TickCleanup(lastState, _dec);
      // ★ 技能 cd 按真实时间折算递减（castSkill 时 dev-host 已设 cdLeft=cd）
      for (const sk of lastState.skills || []) {
        if (sk.cdLeft && sk.cdLeft > 0) sk.cdLeft = Math.max(0, sk.cdLeft - _dec);
      }
      for (const e of ents) {
        if (e.hitFlashMs && e.hitFlashMs > 0) e.hitFlashMs = Math.max(0, e.hitFlashMs - 100);
        if (e.actionBobMs && e.actionBobMs > 0) e.actionBobMs = Math.max(0, e.actionBobMs - 100);
      }
      // 7. 回推
        post(lastState);
      }, 100);
      return;
    }
    // 客户端发来 tick：缓存到 pending，由服务器定时器自己取
    window._devHostPending = d.params || {};
  }
  // 处理 skill / item 等其他 action
  if (d.type === "tf_plugin_tick" && (d.action === "skill" || d.action === "item" || d.action === "page" || d.action === "exit")) {
    if (!lastState) return;
    // ★ exit：模拟 entry.js handle_action("exit") 的结算：
    //   phase=over，result={reason:"exit", exp, money, drops, kills, survivedTicks}
    if (d.action === "exit" && lastState.phase === "playing") {
      lastState.phase = "over";
      lastState.result = {
        reason: "exit",
        exp: lastState.exp || 0,
        money: lastState.money || 0,
        drops: [...(lastState.drops || [])],
        kills: lastState.kills || 0,
        survivedTicks: lastState.tick || 0,
      };
      lastState.events.push("[mock] 玩家主动退出（末日车队结束）");
    }
    // ★ 2026-12-11：entry.js 失败时不再走旧桩假结算——旧桩技能只认
    //   「冲斩/火球/治疗/护盾」四个硬编码名，其余技能无任何反馈；且旧桩
    //   物品假结算让用户看到「治疗无效、全是黄色六边形」的错误反馈。
    //   改为仅回推现状（UI 无反应好过错误反馈），真实结算等 entry.js
    //   自愈（tryEntryAction 连续 3 次失败才判死，偶发异常下一拍自动恢复）。
    if (d.action === "skill") {
      log("[dev-host] entry.js 未接管，skill 已跳过旧桩假结算");
      post(lastState);
      return;
    }
    post(lastState);
  }
  // ★ item（2026-12-11）：entry.js 失败时不再走旧桩假结算——旧桩把所有物品
  //   推成 buff_ring(#FFCC55) 且不回血，表现为「治疗无效、黄色六边形」。
  //   改为仅回推现状，真实结算等 entry.js 自愈恢复。
  if (d.type === "tf_plugin_tick" && d.action === "item") {
    if (!lastState) return;
    log("[dev-host] entry.js 未接管，item 已跳过旧桩假结算");
    post(lastState);
    return;
  }
  // ★ revive：复活玩家（半血回场），清空周围敌人给玩家喘息空间
  if (d.type === "tf_plugin_tick" && d.action === "revive") {
    if (!lastState) return;
    const me2 = lastState.entities.find((e) => e.side === "player");
    if (me2) {
      me2.alive = true;
      me2.hp = Math.max(1, Math.floor(me2.maxHp / 2));
      me2.cooldown = 0;
    }
    lastState.entities = lastState.entities.filter((e) => e.side !== "enemy");
    lastState.phase = "playing";
    lastState.result = null;
    lastState._waveTimer = 0;
    lastState.events.push("[mock] 复活成功（半血回归）");
    post(lastState);
    log("host→ revive → phase=playing");
  }
});

/* ── 任务生成 agent 本地兜底（dev-host 专用）────────────────────────
 *  真实宿主走 ctx.tsApi.agent.run("field-survival-quest-gener") → 走真 LLM。
 *  dev-host 桩里没有 LLM 通道，调用本函数按现有标题去重 + 故事模板产出 N 条
 *  不同类型委托（与 entry.ts normalizeQuestDef 接收的字段对齐）。
 *  ★ 严禁使用反引号模板字符串（同 PAGE 模板 <script>）。 */
const QUEST_GENER_TEMPLATES = [
  {
    type: "kill",
    titleFn: (lv, m) => "清剿" + (m || "周边") + "湮物（lv" + lv + "）",
    desc: "最近有湮物出没，清理一下。",
    build: (lv) => ({ kind: "kill", target: "湮物", count: 3 + Math.min(5, Math.max(0, Math.floor(lv / 2))) }),
  },
  {
    type: "gather",
    titleFn: () => "采集应急物资",
    desc: "药圃里能采到不少东西。",
    build: () => ({ kind: "gather", target: "夜合花", count: 3 }),
  },
  {
    type: "gather",
    titleFn: () => "再攒一份木材",
    desc: "木材堆就在镇口。",
    build: () => ({ kind: "gather", target: "木材", count: 4 }),
  },
  {
    type: "deliver",
    titleFn: () => "送药到药铺",
    desc: "药铺老板催了好几趟。",
    build: (lv, m) => ({
      objectives: [
        { kind: "gather", target: "药瓶", count: 1 },
        { kind: "arrive", map: m || "Mulberry Town", x: 8, y: 11, radius: 3, confirm: true },
      ],
      reward: { exp: 60 + lv * 5, money: 50 },
    }),
  },
  {
    type: "explore",
    titleFn: (lv, m) => "探查" + (m || "附近") + "异动",
    desc: "去看一眼。",
    build: (lv, m) => ({
      kind: "explore",
      map: m || "Mulberry Town",
      x: 0, y: 0, radius: 6, confirm: true,
      reward: { exp: 40 + lv * 4, money: 30 },
    }),
  },
  {
    type: "escort",
    titleFn: () => "护送商队过镇",
    desc: "商队去桑林，路上不太平。",
    build: (lv) => ({
      kind: "arrive", map: "Mulberry Forest", x: 22, y: 12, radius: 3, confirm: true,
      reward: { exp: 80 + lv * 6, money: 60 },
      cargo: { name: "货车", hp: 50, gid: 0 },
    }),
  },
];

/** ★ v6 AI 托管大脑兜底：后端 /toon-api/plugin/agentRun 不可用时（无后端 / 未登录），
 *  从 userPrompt 里**正则提取真实感知数据**再产出合法决策 JSON——
 *  不是随机返回，而是按「有敌人打最近、没敌人去最近资源、都没有就等待」的程序化规则，
 *  与插件 brain.ts 的 fallbackDecision 同口径，保证 dev-host 下链路可跑通。 */
async function runMockAiBrain(args) {
  const up = String((args || {}).userPrompt || "");
  const num = (re) => { const m = up.match(re); return m ? m[1] : ""; };

  // ① 周围敌人：哥布林 HP:14/30 距2.8米
  // ★ 本函数位于 PAGE 模板字符串内：正则里的反斜杠会被模板吞成裸字符
  //   （s→s、d→d、斜杠→斜杠），必须改用 new RegExp 字符串形式。
  const enemyRe = new RegExp("([^\\\\s（(,，]+)\\\\s+HP:(\\\\d+)/(\\\\d+)\\\\s+距([\\\\d.]+)米", "g");
  let best = null;
  for (let m; (m = enemyRe.exec(up)) !== null;) {
    const d = parseFloat(m[4]);
    if (!best || d < best.dist) best = { name: m[1], hp: +m[2], maxHp: +m[3], dist: d };
  }
  // ② 背包物品数
  const bagN = parseInt(num(new RegExp("背包物品数（队伍\\\\+私藏）:\\\\s*(\\\\d+)")) || "0", 10);
  // ③ HP 百分比：HP: 26/80 (33%)
  const hpPct = parseInt(num(new RegExp("HP:\\\\s*\\\\d+/\\\\d+\\\\s*\\\\((\\\\d+)%\\\\)")) || "100", 10);
  // ④ 最近资源：可达资源: 2个 (最近: 木材堆, 8米)
  const resName = num(new RegExp("最近:\\\\s*([^,，]+?)\\\\s*,"));
  const resDist = parseFloat(num(new RegExp("最近:\\\\s*[^,，]+?,\\\\s*([\\\\d.]+)米")) || "0");

  let out;
  if (hpPct < 15) {
    out = { reasoning: "血量危急", goal: "撤退保命", action: { type: "flee", context: "HP " + hpPct + "%，强制撤退" } };
  } else if (best && hpPct >= 30) {
    out = {
      reasoning: "附近有敌人",
      goal: "清理身边的敌人",
      action: {
        type: "attack",
        target: { id: "e_mock_01", x: 0, y: 0, name: best.name },
        context: "攻击 " + best.dist + " 米内的" + best.name,
      },
    };
  } else if (resName && bagN < 8) {
    out = {
      reasoning: "威胁解除，去采集",
      goal: "采集资源",
      action: {
        type: "gather",
        target: { x: 0, y: 0, name: resName },
        zoneName: resName,
        context: "前往" + resName + "采集（" + resDist + "米）",
      },
    };
  } else {
    out = { reasoning: "无事可做", goal: "待命", action: { type: "wait", duration: 3000, context: "原地待命" } };
  }
  return { ok: true, output: { text: JSON.stringify(out) } };
}

async function runMockQuestGener(args) {
  const a = args || {};
  const count = Math.max(1, Math.min(6, Math.round(Number(a.count || 3))));
  const mapName = String(a.mapName || "Mulberry Town");
  const lv = Math.max(1, Math.round(Number(a.playerLevel || 1)));
  const existing = Array.isArray(a.existingTitles) ? a.existingTitles.map((x) => String(x || "")).filter(Boolean) : [];
  const have = new Set(existing);
  const out = [];
  // ★ 与 entry.ts generateQuestsByAI 对齐：去重标题（即便同模板也只出一次），最多 count 条
  const shuffled = QUEST_GENER_TEMPLATES.slice().sort(() => Math.random() - 0.5);
  for (let i = 0; i < shuffled.length && out.length < count; i++) {
    const t = shuffled[i];
    const title = t.titleFn(lv, mapName);
    if (have.has(title)) continue;
    have.add(title);
    const body = t.build(lv, mapName);
    const def = {
      id: "QAI" + String(Date.now() % 1000000) + "_" + (out.length + 1),
      title,
      type: t.type,
      giver: "任务板",
      desc: t.desc,
      level: lv,
      objectives: [],
      reward: { exp: 50 + lv * 5, money: 30 + lv * 2 },
    };
    if (body.kind) {
      def.objectives = [body];
    } else if (Array.isArray(body.objectives)) {
      def.objectives = body.objectives;
      if (body.reward) def.reward = Object.assign({}, def.reward, body.reward);
    }
    if (body.cargo) def.cargo = body.cargo;
    out.push(def);
  }
  // ★ 若所有模板都撞已有标题（极端情况：任务板很满），仍保证至少 1 条
  if (!out.length) {
    out.push({
      id: "QAI" + String(Date.now() % 1000000) + "_fallback",
      title: "清剿周边湮物（追加）",
      type: "kill",
      giver: "任务板",
      desc: "刚冒头的湮物。",
      level: lv,
      objectives: [{ kind: "kill", target: "湮物", count: 3 }],
      reward: { exp: 50, money: 30 },
    });
  }
  return { ok: true, output: { quests: out } };
}

/* ★ 2026-10-20：dev-host 生图 mock 已删除（用户要求：AI 生成失败直接报错，不再假装成功）。
 *   免费出图走插件「程序生成」按钮（entry.ts renderSpriteProgrammatically，本地画图）。 */
</script>
</body>
</html>`;
      server.middlewares.use("/__dev_host", (_req, res) => {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(PAGE);
      });
      // --conn 模式下根路径直接进拟真宿主桩（用户不用记 /__dev_host）
      server.middlewares.use("/", (req, res, next) => {
        const u = req.url || "/";
        // ?__inner=1 是 dev-host 内嵌 iframe 的标记，加载真正的游戏本体（不再重定向）
        // ?__standalone=1 是地图编辑器「独立预览」标记：同样直接加载游戏本体，
        //   但强制 standalone（mock 宿主）模式，从 URL 的 story/map 参数读本地地图，无需 storyInfo/鉴权。
        if (u.includes("__inner=1") || u.includes("__standalone")) return next();
        // /@fs/*、/src/* 等模块路径和静态资源透传（让 vite 自己处理）
        if (u.includes("/@fs") || u.includes("/src/") || u.includes("/node_modules/")) return next();
        // 静态资源 / 资源路径透传
        if (u !== "/" && !u.startsWith("/?")) return next();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(PAGE);
      });
    },
  };
}

/**
 * 构建为单个自包含 HTML（内联 JS/CSS），
 * 输出到插件 ui/game.html，由后端 /plugin/getAsset 提供给 iframe 加载。
 *
 * --story 参数通过 cross-env 传入，VITE_STORY/VITE_CONN 由 Vite 注入到前端
 * （只有 VITE_ 前缀的 env 变量才会注入）。
 *
 * --conn 模式会额外注册 /__dev_host 拟真宿主桩页面：
 *   访问 http://localhost:3000/__dev_host 即可在浏览器内选人、开始游戏（无需另启服务）。
 */
/* ============================================================
   ★ 2026-12-12 构建前「ui/ 对齐 vue/public」清理
   ------------------------------------------------------------
   问题：vite build 只覆盖不删除（见下方 build.emptyOutDir:false），从
   vue/public 里删掉的文件会**永远**留在 ui/ 里；而
   `python -m toon_plugins plugins -i` 的打包是 os.walk(插件目录)、只跳过
   vue/public，不跳过 ui/ —— 幽灵文件会被一直打进 .tpg 上传。
   实测：convoy 0.2.0 包里有 23 张地图 JSON + 20 个 events JSON，源侧删掉后
   ui/ 仍留着；field-survival 至今还有 20 个 events/maps/*.events.json 在包里
   （eventEngine 的故事包兜底通道可能读到**别的故事**的事件）。

   做法：buildStart 阶段删掉「ui/ 有、vue/public 没有」且不属于构建产物的文件，
   并清掉因此变空的目录。publicDir 不存在时整体跳过（绝不误删）。
   产物白名单：game.html（CLI 改名后的入口）、index.html（vite 原始产物）、
   *.tbg / *.devcache（dev 打包缓存）。
   ============================================================ */
function syncUiWithPublic(publicDir: string, outDir: string): Plugin {
  const KEEP = (rel: string): boolean =>
    rel === "game.html" || rel === "index.html" ||
    rel.endsWith(".tbg") || rel.endsWith(".devcache");
  const listRel = (dir: string, base = ""): string[] => {
    const out: string[] = [];
    let ents: any[] = [];
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of ents) {
      const rel = base ? base + "/" + e.name : e.name;
      if (e.isDirectory()) out.push(...listRel(join(dir, e.name), rel));
      else out.push(rel);
    }
    return out;
  };
  return {
    name: "sync-ui-with-public",
    apply: "build",
    buildStart() {
      if (!existsSync(publicDir) || !existsSync(outDir)) return;
      const want = new Set(listRel(publicDir));
      const removed: string[] = [];
      const prune = (dir: string, base = ""): void => {
        let ents: any[] = [];
        try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          const rel = base ? base + "/" + e.name : e.name;
          const abs = join(dir, e.name);
          if (e.isDirectory()) {
            prune(abs, rel);
            try { if (!readdirSync(abs).length) rmdirSync(abs); } catch { /* 非空/占用 → 保留 */ }
          } else if (!KEEP(rel) && !want.has(rel)) {
            try { unlinkSync(abs); removed.push(rel); } catch { /* 占用 → 下次再删 */ }
          }
        }
      };
      prune(outDir);
      if (removed.length) {
        console.log("[sync-ui] ui/ 清理幽灵文件 " + removed.length + " 个（vue/public 中已不存在）: "
          + removed.slice(0, 3).join(", ") + (removed.length > 3 ? " …" : ""));
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  // 加载 .env.<mode> 文件（debug 模式下走 .env.debug）
  // loadEnv 只读 .env.<mode> 文件，不会读到 subprocess 传入的 process.env
  // 所以同时 fallback 到 process.env（编辑器启动 dev-host 时由后端通过 env 传入）
  const env = loadEnv(mode, process.cwd(), "");
  const STORY = env.STORY ?? process.env.STORY ?? "";
  const CONN = env.CONN ?? process.env.CONN ?? "";
  // workshops 目录在 vue/ 的 ../../workshops/
  const workshopsRoot = resolve(__dirname, "..", "..", "..", "workshops");
  return {
    plugins: [
      vue(),
      // ★ 2026-12-12 构建前把 ui/ 对齐 vue/public（删幽灵文件，防旧文件被打进 .tpg）
      syncUiWithPublic(resolve(__dirname, "public"), resolve(__dirname, "..", "ui")),
      // ★ viteSingleFile 只在生产构建时启用。
      //   原因：它会把 <script type="module" src="/src/main.ts"> 内联进 HTML
      //   并把原 script 标签替换成注释（<!-- built files will be auto injected -->），
      //   在 dev 模式下 JS 完全不执行 → 页面空白、控制台无报错（看起来像"加载失败"）。
      //   dev 必须保留外链 script 才能跑 HMR + 调试。
      ...(mode === "production" ? [viteSingleFile()] : []),
      // 仅在非生产模式注册中间件
      ...(mode === "production" ? [] : [storyDataPlugin(workshopsRoot), devHostPlugin(CONN, STORY)]),
    ],
    server: {
      port: 3000,
      host: true, // ★ 监听所有接口（包括 127.0.0.1 和 ::1），确保 bsk CDP 能连接
      // ★ dev 模式的 HTML 入口：必须用根目录的 index.html（带 <script src="/src/main.ts">），
      //   不能用 public/index.html —— public 目录的文件会**覆盖**同名根文件，
      //   而 public/index.html 是 Rotten Soup 遗留模板（无 script 标签），
      //   导致 dev 环境 JS 完全不执行、页面空白且控制台无报错。
      //   Vite 没有「public 同名文件不覆盖 root」的开关，只能靠 build.rollupOptions.input 区分：
      //   dev 用根 index.html（默认行为），生产显式指定 public/index.html 作为模板。
      // ★ 允许 --conn 拟真宿主桩通过 /@fs/ 动态 import 插件入口 entry.js
      //   （vite 默认只允许 workspace root=vue/ 目录，entry.js 在其上一级）
      fs: {
        allow: [
          resolve(__dirname),              // vue/
          resolve(__dirname, ".."),        // plugins/convoy-doomsday/
          resolve(__dirname, "../../.."),  // toonflow-game-plugins/
        ],
      },
      // ★ 2026-12-22 实机验证：entry.js 被 /@fs/ import 后进入 vite 模块图 →
      //   esbuild 重编 entry.js 的瞬间 vite watcher 广播 full-reload →
      //   带 @vite/client 的前端 iframe 整页重载（外层桩页无 client 不动）→
      //   对局被清空 → 热更新「保游戏状态」的设计被 vite 自己的 reload 破坏。
      //   这里把 entry.js 从 watcher 里排除：服务照常（import/HEAD 均走 vite），
      //   但变更检测完全交给桩内 pollEntryHot（HEAD ETag 轮询 + cache-bust 原子替换）。
      watch: {
        ignored: ["**/convoy-doomsday/entry.js"],
      },
    },
    define: {
      // Vite 默认不注入非 VITE_ 前缀的变量到客户端，这里显式暴露
      __STORY__: JSON.stringify(STORY),
      __CONN__: JSON.stringify(CONN),
      // ★ dev 模式（mode !== production）下让 assets.ts 把图集指向
      //   workshops/<故事>/images/compiled_tileset_32x32.png（本地最新，经 /story-data 实时读盘），
      //   这样地图编辑器改完贴图，`npm run debug` 立即生效，无需复制/构建。
      //   production 保持 false —— 单文件 game.html 必须自包含，不能依赖 /story-data 中间件。
      __DEV_TILESET__: JSON.stringify(mode !== "production"),
    },
    base: "./",
    build: {
      outDir: "../ui",
      emptyOutDir: false,
      assetsInlineLimit: 100 * 1024 * 1024,
      target: "es2020",
    },
  };
});