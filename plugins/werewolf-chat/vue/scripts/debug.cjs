#!/usr/bin/env node
/**
 * 本地调试启动器：解析 --story / --conn，起 vite dev，并把参数拼进默认打开的地址。
 *
 *   npm run debug                                    → 空故事 + 本地引擎（能真打一整局）
 *   npm run debug -- --story "xxx"                   → 带上故事名（透传给 ?story=）
 *   npm run debug -- --story "xxx" --conn            → CONN=1（输出形态同宿主，单文件内联）
 *   npm run debug -- --demo table                    → 只对版式的静态假场景
 *
 * 说明：狼人杀是 iframe 小游戏，没有宿主时前端会直接 import ../entry.js 当后端跑，
 * 所以 dev 页面本身就能点「开始发牌 → 发言 → 投票 → 结算」走完整一局。
 */
const { spawn } = require("child_process");
const path = require("path");
const net = require("net");

const args = process.argv.slice(2);
let story = process.env.STORY || "";
let conn = process.env.CONN || "";
let demo = process.env.DEMO || "";
let port = Number(process.env.PORT || 5273);
let open = true;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--story" && args[i + 1]) { story = args[i + 1]; i++; }
  else if (a.startsWith("--story=")) { story = a.slice("--story=".length); }
  else if (a === "--conn") { conn = "1"; }
  else if (a.startsWith("--conn=")) { conn = a.slice("--conn=".length) || "1"; }
  else if (a === "--demo" && args[i + 1]) { demo = args[i + 1]; i++; }
  else if (a.startsWith("--demo=")) { demo = a.slice("--demo=".length); }
  else if (a === "--port" && args[i + 1]) { port = Number(args[i + 1]); i++; }
  else if (a.startsWith("--port=")) { port = Number(a.slice("--port=".length)); }
  else if (a === "--no-open") { open = false; }
}

function freePort(p, cb) {
  const srv = net.createServer();
  srv.once("error", () => freePort(p + 1, cb));
  srv.once("listening", () => srv.close(() => cb(p)));
  srv.listen(p, "127.0.0.1");
}

const qs = new URLSearchParams();
if (demo) qs.set("demo", demo);
if (story) qs.set("story", story);
const suffix = qs.toString() ? `?${qs.toString()}` : "";

freePort(port, (p) => {
  console.log("[debug] STORY =", story || "(空)");
  console.log("[debug] CONN  =", conn ? conn : "(空 → 不内联单文件)");
  console.log("[debug] MODE  =", demo ? `静态场景 demo=${demo}` : "本地引擎直跑（能打完整一局）");
  if (conn && !demo) {
    console.log("[debug] --conn 会从运行时库读故事角色（含玩家 + NPC 立绘）：");
    console.log("[debug]   db      =", process.env.TOONFLOW_DB || "../../../../toonflow-app-run-db/db.sqlite");
    console.log("[debug]   uploads =", process.env.TOONFLOW_UPLOADS || "../../../../toonflow-app-run-db/uploads");
    console.log("[debug]   选人池来自 /__conn/roles?story=<STORY>；立绘来自 /__conn/asset/1/game/...");
  }
  console.log(`[debug] 打开    http://127.0.0.1:${p}/${suffix}`);
  console.log("[debug] 启动 vite …");

  const child = spawn("npx", ["vite", "--mode", "debug", "--port", String(p), ...(open ? ["--open", `/${suffix}`] : [])], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, STORY: story, CONN: conn, DEMO: demo },
    stdio: "inherit",
    shell: true,
  });
  child.on("exit", (code) => process.exit(code ?? 0));
  process.on("SIGINT", () => { try { child.kill("SIGINT"); } catch {} });
  process.on("SIGTERM", () => { try { child.kill("SIGTERM"); } catch {} });
});

