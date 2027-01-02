import { defineConfig, type Plugin } from "vite";
import { resolve } from "path";
import { existsSync, mkdirSync, cpSync, readFileSync, statSync, readdirSync } from "fs";
import { execFileSync } from "child_process";
import http from "http";
import { fileURLToPath } from "url";
// @ts-ignore
import vue from "@vitejs/plugin-vue";
import { viteSingleFile } from "vite-plugin-singlefile";

// ESM 下 __dirname 不可用
const vueDir = fileURLToPath(new URL(".", import.meta.url));
const publicDir = resolve(vueDir, "public");
const outDir = resolve(vueDir, "../ui");

/** --conn：跑「像宿主一样」的调试模式（从运行时库读故事角色 + 直发宿主 uploads 里的立绘） */
const connEnabled = !!process.env.CONN && process.env.CONN !== "0" && process.env.CONN !== "false";

const RUN_DB =
  process.env.TOONFLOW_DB ||
  resolve(vueDir, "../../../../toonflow-app-run-db/db.sqlite");
const UPLOADS_ROOT =
  process.env.TOONFLOW_UPLOADS ||
  resolve(vueDir, "../../../../toonflow-app-run-db/uploads");
// 注意：环境里的 PYTHON 常常是 conda 安装目录（D:\...\miniconda3），不能直接当解释器用
const PYTHON = process.env.WEREWOLF_PYTHON || "python";

/**
 * `--conn` 的宿主替身（只做两件事，不做完整宿主桩）：
 *   /__conn/roles?story=<故事名>  → 跑 scripts/conn_roles.py 从 t_storyWorld 取「玩家 + 在场 NPC」
 *                                   并把 /1/game/... 改写成 /__conn/asset/1/game/...
 *   /__conn/asset/1/game/...      → 直接读运行时库 uploads 目录把立绘回流给浏览器
 * 这样 dev 页面的选人池就是**真实故事角色 + 真实立绘**，与装进宿主后的行为一致。
 */
function connPlugin(): Plugin {
  const cache = new Map<string, { at: number; body: string }>();
  const MAPSET_ROOT = resolve(vueDir, "../../../workshops/werewolf-chat/map_design");
  return {
    name: "werewolf-conn",
    configureServer(server) {
      if (!connEnabled) return;
      console.log(`[conn] 角色库 = ${RUN_DB}`);
      console.log(`[conn] 立绘根 = ${UPLOADS_ROOT}`);
      console.log(`[conn] 地图集根 = ${MAPSET_ROOT}`);

      server.middlewares.use("/__conn/roles", (req, res) => {
        const q = (req.url || "").split("?")[1] || "";
        const story = new URLSearchParams(q).get("story") || process.env.STORY || "";
        const send = (body: string) => {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(body);
        };
        if (!story) return send(JSON.stringify({ ok: false, error: "missing story", roles: [] }));
        const hit = cache.get(story);
        if (hit && Date.now() - hit.at < 5000) return send(hit.body);
        try {
          const raw = execFileSync(PYTHON, [resolve(vueDir, "scripts/conn_roles.py"), "--story", story, "--db", RUN_DB], {
            encoding: "utf8",
            maxBuffer: 32 * 1024 * 1024,
            env: { ...process.env, PYTHONIOENCODING: "utf-8", TOONFLOW_DB: RUN_DB },
          });
          const data = JSON.parse(raw);
          for (const r of data.roles || []) {
            for (const k of ["avatarPath", "avatarBgPath"]) {
              const v = r[k];
              if (typeof v === "string" && v.startsWith("/")) r[k] = "/__conn/asset" + v;
            }
          }
          if (data.roles?.length) console.log(`[conn] ${story} → ${data.roles.length} 个角色`);
          const body = JSON.stringify(data);
          cache.set(story, { at: Date.now(), body });
          send(body);
        } catch (e: any) {
          console.warn("[conn] 读角色失败：", e?.message || e);
          send(JSON.stringify({ ok: false, error: String(e?.message || e), roles: [] }));
        }
      });

      // 本地 --conn 调试：直接把 map_design/<故事>.tbg 读成 base64 回给浏览器，
      // 这样换 dev 端口 / 清过 localStorage 也能在本地预览故事地图集，不必先上传后端。
      server.middlewares.use("/__conn/mapset", (req, res) => {
        const q = (req.url || "").split("?")[1] || "";
        const story = new URLSearchParams(q).get("story") || "";
        res.setHeader("Cache-Control", "no-store");
        if (!story) { res.statusCode = 404; res.end("no story"); return; }
        const tbg = resolve(MAPSET_ROOT, story + ".tbg");
        if (!existsSync(tbg)) { res.statusCode = 404; res.end("no tbg"); return; }
        try {
          const buf = readFileSync(tbg);
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(buf.toString("base64"));
        } catch (e: any) {
          res.statusCode = 500;
          res.end(String(e?.message || e));
        }
      });

      server.middlewares.use("/__conn/asset", (req, res) => {
        const p = decodeURIComponent((req.url || "").split("?")[0]).replace(/^\/+/, "");
        const file = resolve(UPLOADS_ROOT, p);
        if (!file.startsWith(UPLOADS_ROOT) || !existsSync(file)) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }
        const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
        const mime: Record<string, string> = {
          png: "image/png",
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          webp: "image/webp",
          gif: "image/gif",
          mp4: "video/mp4",
        };
        try {
          const buf = readFileSync(file);
          res.setHeader("Content-Type", mime[ext] || "application/octet-stream");
          res.setHeader("Content-Length", String(buf.length));
          res.setHeader("Cache-Control", "no-store");
          res.end(buf);
        } catch (e: any) {
          res.statusCode = 500;
          res.end(String(e));
        }
      });
    },
  };
}

/**
 * 解析 toonflow-game-plugins/.env（vue → werewolf-chat → plugins → 仓库根），
 * 拿 game_app_service_url / auth_token。不引入 dotenv 依赖，手写轻量解析。
 */
function loadDotenvLight(envPath: string): void {
  if (!existsSync(envPath)) return;
  try {
    for (const raw of readFileSync(envPath, "utf-8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const i = line.indexOf("=");
      if (i <= 0) continue;
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  } catch {
    /* ignore */
  }
}
loadDotenvLight(resolve(vueDir, "../../../.env"));

/**
 * 转发到宿主后端的中间件工厂。
 * @param mount   挂载前缀（connect 会把前缀从 req.url 里剥掉）
 * @param strip   true = 转发时不再补回前缀（/toon-api → 后端根路径）
 *                false = 补回前缀（/voice/audioProxy 要原样打到后端 /voice/audioProxy）
 */
function makeProxy(mount: string, strip: boolean, serviceUrl: string, authToken: string) {
  return (req: http.IncomingMessage, res: http.ServerResponse, next: (e?: any) => void) => {
    try {
      const rawUrl = req.url || "/";
      const path = strip ? rawUrl : mount + rawUrl;
      const target = new URL(serviceUrl);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers[k] = v;
        else if (Array.isArray(v)) headers[k] = v.join(", ");
      }
      // 宿主后端只在没有自带 token 时才用 .env 里的（音频 URL 自带 token 时别覆盖成别人）
      if (authToken && !headers["authorization"]) headers["authorization"] = "Bearer " + authToken;
      const proxyReq = http.request(
        {
          hostname: target.hostname,
          port: target.port || 80,
          method: req.method,
          path,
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
    } catch (e: any) {
      next(e as any);
    }
  };
}

/**
 * ★ 1.3.2：dev 页也能真走宿主语音模型。
 *   插件 iframe 里没有宿主的鉴权上下文，所以 dev 下用 `/toon-api/*` → 宿主后端
 *   （默认 http://localhost:60002）的转发中间件注入 auth_token；安装态 iframe 与
 *   宿主同源，前端直接打 `/voice/preview`。这条通道与 convoy-doomsday 用的是同一套。
 */
function toonApiPlugin(): Plugin {
  return {
    name: "werewolf-toon-api",
    configureServer(server) {
      const SERVICE_URL = (process.env.game_app_service_url || "http://localhost:60002").replace(/\/+$/, "");
      const AUTH_TOKEN = process.env.auth_token || "";
      if (connEnabled) {
        console.log(`[toon-api] 代理 → ${SERVICE_URL}（${AUTH_TOKEN ? "已注入 auth_token" : "⚠ 没有 auth_token，/voice/preview 会被拒"}`);
      }
      server.middlewares.use("/toon-api", makeProxy("/toon-api", true, SERVICE_URL, AUTH_TOKEN));
      // 宿主合成回来的 audioUrl 是**绝对地址**（后端按请求 Host 生成，dev 下就成了
      // http://localhost:5286/voice/audioProxy?...），只代理 /toon-api 会 404 没声音，
      // 所以把 /voice/* 也一起转给宿主后端。
      server.middlewares.use("/voice", makeProxy("/voice", false, SERVICE_URL, AUTH_TOKEN));
    },
  };
}

/**
 * public/ → ../ui/ 同步。
 * 立绘/头像放 public/assets/，构建后按 `./assets/...` 相对路径被 iframe 直接取用
 * （vite-plugin-singlefile 只内联 JS/CSS，图片仍然走文件，所以必须同步过去）。
 */
function syncPublicToUi(): Plugin {
  return {
    name: "werewolf-sync-public-to-ui",
    apply: "build",
    closeBundle() {
      if (!existsSync(publicDir)) return;
      mkdirSync(outDir, { recursive: true });
      cpSync(publicDir, outDir, { recursive: true });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [
    vue(),
    connPlugin(),
    toonApiPlugin(),
    ...(process.env.CONN || process.env.NODE_ENV === "production" ? [viteSingleFile()] : []),
    syncPublicToUi(),
  ],
  // src/localEngine.ts 会 import 上一级的 entry.js（后端引擎），dev server 要放行这层目录
  server: {
    fs: { allow: [resolve(vueDir, ".."), resolve(vueDir, "../..")] },
  },
  build: {
    outDir,
    emptyOutDir: false,
    assetsInlineLimit: 4096,
    target: "es2020",
    cssCodeSplit: false,
  },
});


