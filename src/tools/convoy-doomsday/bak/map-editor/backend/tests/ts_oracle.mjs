/**
 * ts_oracle.mjs —— convoy_terrain 移植端的「原函数对照」执行器（仅测试用）
 *
 * 做法：不重新抄一遍 TS 逻辑（那样测的只是抄写），而是直接从插件源码里按函数签名
 * 抠出原函数 → esbuild 去类型 → 在 Node 里执行，把结果交给 Python 测试逐值比对。
 * 源码改了，对照实现自动跟着变。
 *
 * 用法：node ts_oracle.mjs <插件根目录 plugins/convoy-doomsday>
 *   stdin  : { op, ...cases }   op ∈ validate | pick | merge | prompt | agentInput
 *   stdout : 单行 JSON：{ ok: true, results|value } 或 { ok: false, error }
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const pluginRoot = process.argv[2];
if (!pluginRoot) {
  process.stdout.write(JSON.stringify({ ok: false, error: "缺少插件根目录参数" }));
  process.exit(0);
}

const emit = (value) => process.stdout.write(JSON.stringify(value));

try {
  // esbuild 从插件自己的 node_modules 里取（与游戏构建同一份）
  const require = createRequire(path.join(pluginRoot, "vue", "package.json"));
  const esbuild = require("esbuild");

  const read = (rel) => readFileSync(path.join(pluginRoot, rel), "utf8");
  const entryTs = read("entry.ts");
  const segmentTs = read("vue/src/convoy/convoySegment.ts");

  /** 从 startRe 命中处截到第一个行首 "}"（顶层函数的结尾）。 */
  function extractFn(src, startRe) {
    const m = startRe.exec(src);
    if (!m) throw new Error(`源码里找不到：${startRe}`);
    const end = src.indexOf("\n}", m.index);
    if (end < 0) throw new Error(`找不到函数结尾：${startRe}`);
    return src.slice(m.index, end + 2);
  }

  const ts2js = (ts) => esbuild.transformSync(ts, { loader: "ts", target: "es2022" }).code;

  const req = JSON.parse(readFileSync(0, "utf8") || "{}");

  if (req.op === "validate") {
    // entry.ts validateTerrainLayers
    const fn = new Function(`${ts2js(extractFn(entryTs, /^function validateTerrainLayers\(/m))}
return validateTerrainLayers;`)();
    emit({ ok: true, results: req.cases.map((c) => fn(c.tiled, c.width, c.height)) });
  } else if (req.op === "pick") {
    // convoySegment.ts loadTerrainRef（terrainCache / readTerrainFile 是它的自由变量，注入桩）
    const cache = { list: null, refs: {} };
    let docs = {};
    const readTerrainFile = async (file) => (file in docs ? structuredClone(docs[file]) : null);
    const fn = new Function("terrainCache", "readTerrainFile", `${ts2js(
      extractFn(segmentTs, /^export async function loadTerrainRef\(/m).replace(/^export\s+/, ""),
    )}
return loadTerrainRef;`)(cache, readTerrainFile);
    const results = [];
    for (const c of req.cases) {
      cache.list = null;
      cache.refs = {};
      docs = c.docs;
      results.push(await fn({ type: c.type, weather: c.weather }));
    }
    emit({ ok: true, results });
  } else if (req.op === "merge") {
    // convoySegment.ts mergeAgentTerrain（built / imgKey / registerStoryMapFile / ALLOWED_GIDS 注入桩）
    const fn = new Function("built", "imgKey", "registerStoryMapFile", "ALLOWED_GIDS", `${ts2js(
      extractFn(segmentTs, /^async function mergeAgentTerrain\(/m),
    )}
return mergeAgentTerrain;`);
    const results = [];
    for (const c of req.cases) {
      const built = new Map([
        ["distractor", { width: c.width, height: c.height, tiled: { layers: [] } }],
        [c.segKey, { width: c.width, height: c.height, tiled: structuredClone(c.tiled) }],
      ]);
      const merge = fn(built, (lv) => lv, () => {}, new Set([0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298]));
      await merge(c.segKey, structuredClone(c.layers));
      results.push({ tiled: built.get(c.segKey).tiled, distractor: built.get("distractor").tiled });
    }
    emit({ ok: true, results });
  } else if (req.op === "prompt") {
    // plugins.prompts.ts 无 import：整文件打包后直接取常量（= 游戏运行时的真实提示词）
    const out = await esbuild.build({
      entryPoints: [path.join(pluginRoot, "src/agents/plugins.prompts.ts")],
      bundle: true, format: "esm", platform: "node", write: false,
    });
    const mod = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
    emit({ ok: true, value: mod.PROMPT_CONVOY_TERRAIN });
  } else if (req.op === "agentInput") {
    // entry.ts generateSegmentTerrainAI 里拼 meta / userPrompt 的原始语句 + str 助手
    const caseAt = entryTs.indexOf('case "ai_generate_segment_terrain":');
    if (caseAt < 0) throw new Error('entry.ts 里找不到 case "ai_generate_segment_terrain"');
    const metaStart = entryTs.indexOf("const meta = {", caseAt);
    const metaEnd = entryTs.indexOf("\n      };", metaStart);
    const metaSrc = entryTs.slice(metaStart, metaEnd + "\n      };".length);
    const upStart = entryTs.indexOf("const userPrompt = [", entryTs.indexOf("async function generateSegmentTerrainAI("));
    const upEnd = entryTs.indexOf('].join("\\n\\n");', upStart);
    if (metaStart < 0 || upStart < 0 || upEnd < 0) throw new Error("entry.ts 里找不到 meta / userPrompt 语句");
    const userPromptSrc = entryTs.slice(upStart, upEnd + '].join("\\n\\n");'.length);
    const strFn = new Function(`${ts2js(extractFn(entryTs, /^function str\(/m))}
return str;`)();
    const build = new Function("str", ts2js(`return function (segKey, spec, terrainRef, width, height) {
${metaSrc}
${userPromptSrc}
return { meta, userPrompt };
};`))(strFn);
    emit({
      ok: true,
      results: req.cases.map((c) => build(c.segKey, c.spec, c.terrainRef, c.width, c.height)),
    });
  } else if (req.op === "numberText") {
    // JSON.stringify 的数字写法：入参用最短可往返文本，避免传输过程再舍入
    emit({ ok: true, results: req.values.map((s) => JSON.stringify(Number(s))) });
  } else {
    emit({ ok: false, error: `未知 op: ${req.op}` });
  }
} catch (e) {
  emit({ ok: false, error: String((e && e.stack) || e) });
}
