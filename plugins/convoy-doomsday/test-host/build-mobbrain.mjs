/**
 * build-mobbrain.mjs —— 把 vue/src/ai/mobBrain.ts 打成可在 node 里直接 import 的 ESM
 * ====================================================
 * mobBrain.ts 依赖 vue 的 ref 与 bridge 的 sendTick，
 * 直接在 node 里 import 会被解析器卡住（TS + 无扩展名 + 浏览器 API）。
 * 这里用 esbuild 打包，并把这两个依赖替换成桩。
 *
 * 运行：node test-host/build-mobbrain.mjs
 * 产物：test-host/.mobbrain.mjs（已被 .gitignore 忽略）
 */
import { fileURLToPath } from "url";
import { dirname, resolve, join } from "path";
import { pathToFileURL } from "url";
import { existsSync, mkdirSync, writeFileSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(__dirname, "..");
const stubDir = join(__dirname, ".stubs");

/* ---- 桩：vue 的 ref / computed / watch ---- */
mkdirSync(stubDir, { recursive: true });
writeFileSync(join(stubDir, "vue.js"), `export const ref = (v) => ({ value: v });
export const computed = (fn) => ({ get value() { return fn(); } });
export const watch = () => {};
export const onMounted = () => {};
export const onBeforeUnmount = () => {};
export default {};
`);

/* ---- 桩：bridge 的 sendTick（记录下发，便于断言） ---- */
writeFileSync(join(stubDir, "bridge.js"), `export const sent = [];
export const sendTick = (action, params) => { sent.push({ action, params }); };
export const sendToHost = () => {};
export const onHostState = () => {};
export const notifyLoaded = () => {};
export const sendChat = () => {};
export const toCloneable = (o) => JSON.parse(JSON.stringify(o));
export const isTurnBased = () => false;
export const getHostResponseSeq = () => 0;
export const getLastHostResponse = () => null;
`);

const esbuildPath = resolve(pluginRoot, "vue/node_modules/esbuild/lib/main.js");
if (!existsSync(esbuildPath)) {
  console.error("找不到 esbuild：", esbuildPath);
  process.exit(1);
}
const esbuild = await import(pathToFileURL(esbuildPath).href);
const build = esbuild.build;

// ---- mobBrain.ts（依赖 vue/bridge，需打桩）----
await esbuild.build({
  entryPoints: [join(pluginRoot, "vue/src/ai/mobBrain.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: join(__dirname, ".mobbrain.mjs"),
  alias: { vue: join(stubDir, "vue.js") },
  plugins: [{
    name: "stub-bridge",
    setup(b) {
      b.onResolve({ filter: /bridge$/ }, () => ({ path: join(stubDir, "bridge.js") }));
    },
  }],
});
console.log("✓ test-host/.mobbrain.mjs 已生成");

// ---- hostMerge.ts（纯函数，无外部依赖）----
await esbuild.build({
  entryPoints: [join(pluginRoot, "vue/src/convoy/hostMerge.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: join(__dirname, ".hostmerge.mjs"),
});
console.log("✓ test-host/.hostmerge.mjs 已生成");
