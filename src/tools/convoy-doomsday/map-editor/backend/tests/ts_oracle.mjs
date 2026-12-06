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

  /** segmentMap.ts 整模块打包（纯模块无 DOM 依赖）→ 跑真实 buildSegmentTiled / segmentBlockedCells */
  let segModP = null;
  const segmentMapMod = () => (segModP ??= (async () => {
    const out = await esbuild.build({
      entryPoints: [path.join(pluginRoot, "vue/src/convoy/segmentMap.ts")],
      bundle: true, format: "esm", platform: "node", write: false,
    });
    return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
  })());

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
    // convoySegment.ts mergeAgentTerrain（built / imgKey / registerStoryMapFile / ALLOWED_GIDS 注入桩；
    //   碰撞掩码走 segmentMap.ts 真实实现，segmentRev 注入计数桩）
    const segMod = await segmentMapMod();
    const fn = new Function("built", "imgKey", "registerStoryMapFile", "ALLOWED_GIDS", "segmentBlockedCells", "segmentRev", "terrainAllowed",
      "persistSegmentMap", "terrainRefByKey", "degradeToMaterialA", `${ts2js(
      extractFn(segmentTs, /^function applyAnchors\(/m),
    )}
${ts2js(extractFn(segmentTs, /^async function mergeAgentTerrain\(/m))}
return mergeAgentTerrain;`);
    const results = [];
    for (const c of req.cases) {
      const built = new Map([
        ["distractor", { width: c.width, height: c.height, tiled: { layers: [] } }],
        [c.segKey, { width: c.width, height: c.height, tiled: structuredClone(c.tiled) }],
      ]);
      const merge = fn(built, (lv) => lv, () => {}, new Set([0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298]),
        segMod.segmentBlockedCells, { value: 0 }, new Map(),
        () => {}, new Map(), () => false);   // 存档/黑图守卫降级：合并等价性测试范围外，注入桩
      await merge(c.segKey, structuredClone(c.layers));
      results.push({ tiled: built.get(c.segKey).tiled, distractor: built.get("distractor").tiled });
    }
    emit({ ok: true, results });
  } else if (req.op === "seal") {
    // 密封不变量：真实 buildSegmentTiled 的 blockedCells 上洪泛 —— 可走带不得连通天空带/底边界
    const segMod = await segmentMapMod();
    const results = req.cases.map((c) => {
      const b = segMod.buildSegmentTiled(c.spec);
      const t = b.tiled;
      const w = t.width, h = t.height;
      const mask = Array.isArray(t.blockedCells) ? t.blockedCells : null;
      if (!mask) return { w, h, ignore: !!t.ignoreTileFlags, maskLen: -1 };
      const seen = new Uint8Array(w * h);
      const q = [];
      for (let r = 7; r <= Math.min(14, h - 1); r++) {
        for (let col = 0; col < w; col++) {
          const i = r * w + col;
          if (!mask[i] && !seen[i]) { seen[i] = 1; q.push(i); }
        }
      }
      for (let k = 0; k < q.length; k++) {
        const i = q[k], r = (i / w) | 0, col = i % w;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = col + dc, nr = r + dr;
          if (nc < 0 || nc >= w || nr < 0 || nr >= h) continue;
          const ni = nr * w + nc;
          if (mask[ni] || seen[ni]) continue;
          seen[ni] = 1; q.push(ni);
        }
      }
      let sky = 0, bottom = 0;
      for (let col = 0; col < w; col++) {
        for (let r = 0; r <= 3; r++) if (seen[r * w + col]) { sky++; break; }
        if (seen[(h - 1) * w + col]) bottom++;
      }
      let openRows = 0;
      for (let r = 7; r <= Math.min(14, h - 1); r++) {
        for (let col = 0; col < w; col++) if (!mask[r * w + col]) { openRows++; break; }
      }
      const actors = (t.layers || []).find((l) => l.type === "objectgroup");
      const entOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
      const objs = (actors?.objects || []);
      const spawn = objs.find((o) => entOf(o).entity_type === "SPAWN_POINT");
      const exit = objs.find((o) => entOf(o).entity_type === "LEVEL_TRANSITION");
      const freeAt = (o) => {
        const r = Math.round(o.y / 32 - 1), col = Math.round(o.x / 32);
        return r >= 0 && r < h && col >= 0 && col < w && !mask[r * w + col];
      };
      return {
        w, h, ignore: !!t.ignoreTileFlags, maskLen: mask.length, sky, bottom, openRows,
        spawnFree: spawn ? freeAt(spawn) : null, exitFree: exit ? freeAt(exit) : null,
      };
    });
    emit({ ok: true, results });
  } else if (req.op === "compose") {
    // 布局编译器 + A 包材质：stdin 入口同时导出两个模块（bundle 会带上 segmentMap 依赖）
    const convoyDir = path.join(pluginRoot, "vue", "src", "convoy");
    const esc = (p) => p.replace(/\\/g, "/");
    const out = await esbuild.build({
      stdin: {
        contents: `export * from "${esc(path.join(convoyDir, "terrainCompose.ts"))}";`
          + `export * from "${esc(path.join(convoyDir, "terrainMaterials.ts"))}";`,
        resolveDir: convoyDir, loader: "ts",
      },
      bundle: true, format: "esm", platform: "node", write: false,
    });
    const mod = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
    const results = req.cases.map((c) => {
      const bp = c.blueprint ?? mod.defaultBlueprint(c.terrainId, c.meta || {}, c.seed || 1);
      const bad = mod.validateBlueprint(bp, new Set(c.kinds || bp.landmarks.map((l) => l.kind)));
      let res = null, err = null, mats = null;
      try {
        res = mod.compose(bp, { width: c.width, height: c.height || 20, seed: c.seed || 1 });
        mats = mod.composeLayers(res, c, bp.road.surface, c.seed || 1);
      } catch (e) {
        err = String((e && e.message) || e);
      }
      return {
        bad, err,
        sem: res ? res.sem : null,
        blocked: res ? res.blocked : null,
        anchors: res ? res.anchors : null,
        landmarks: res ? res.landmarks.map((l) => ({ kind: l.kind, col: l.col, row: l.row, len: l.len, solid: l.solid })) : null,
        ground: mats ? mats.ground : null,
        props: mats ? mats.props : null,
        tileset: mats ? (mats.tilesetB ?? null) : null,
      };
    });
    emit({ ok: true, results });
  } else if (req.op === "walk") {
    // 运行时级验证：游戏自己的 collision.ts（buildWalkGrid + resolveMove）
    //   旧口径（无掩码、信图集标志）应漏；新口径（ignoreTileFlags + blockedCells）应封住且移动撞墙停
    const segMod = await segmentMapMod();
    // collision.ts 传递依赖 toonflowJsApi.ts（模块顶层 window.addEventListener）→ Node 里加最小桩
    if (typeof globalThis.window === "undefined") {
      globalThis.window = {
        addEventListener() {}, removeEventListener() {}, clearTimeout() {}, setTimeout: () => 0,
        postMessage() {}, parent: { postMessage() {} }, location: { search: "", href: "" },
      };
      globalThis.location = { search: "", href: "" };
    }
    // buildWalkGrid 会 console.info 统计 → 静默，避免污染单行 JSON 协议
    const realConsole = globalThis.console;
    globalThis.console = { info() {}, warn() {}, log() {}, error() {}, debug() {} };
    let col;
    const colOut = await esbuild.build({
      entryPoints: [path.join(pluginRoot, "vue/src/collision.ts")],
      bundle: true, format: "esm", platform: "node", write: false,
      loader: { ".png": "empty", ".jpg": "empty" },   // assets.ts 的 vite ?url 资源，测试里不需要
    });
    col = await import("data:text/javascript;base64," + Buffer.from(colOut.outputFiles[0].text).toString("base64"));
    // 图集标志桩：只有 tree 7356 / water 8298 blocked（与 compiled_dawnlike 实测一致；id = gid-1）
    const flags = { 7355: { blocked: true, vision: false, bed: false }, 8297: { blocked: true, vision: false, bed: false } };
    const R = req.radius || 0.35;
    const flood = (g, w, h) => {
      const seen = new Uint8Array(w * h);
      const q = [];
      for (let r = 7; r <= Math.min(14, h - 1); r++) {
        for (let c = 0; c < w; c++) {
          const i = r * w + c;
          if (!g.blocked[i] && !seen[i]) { seen[i] = 1; q.push(i); }
        }
      }
      for (let k = 0; k < q.length; k++) {
        const i = q[k], r = (i / w) | 0, c = i % w;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = c + dc, nr = r + dr;
          if (nc < 0 || nc >= w || nr < 0 || nr >= h) continue;
          const ni = nr * w + nc;
          if (g.blocked[ni] || seen[ni]) continue;
          seen[ni] = 1; q.push(ni);
        }
      }
      let sky = 0, bottom = 0;
      for (let c = 0; c < w; c++) {
        for (let r = 0; r <= 3; r++) if (seen[r * w + c]) { sky++; break; }
        if (seen[(h - 1) * w + c]) bottom++;
      }
      return { sky, bottom };
    };
    const results = req.cases.map((c) => {
      const b = segMod.buildSegmentTiled(c.spec);
      const t = b.tiled;
      const w = t.width, h = t.height;
      const oldT = structuredClone(t);
      delete oldT.ignoreTileFlags;
      delete oldT.blockedCells;
      const gOld = col.buildWalkGrid(oldT, flags, 1);
      const gNew = col.buildWalkGrid(t, flags, 1);
      const actors = (t.layers || []).find((l) => l.type === "objectgroup");
      const entOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
      const spawn = (actors?.objects || []).find((o) => entOf(o).entity_type === "SPAWN_POINT");
      const sx = spawn.x / 32 - w / 2;
      const sz = spawn.y / 32 - 1 - h / 2;
      // 逐步向上走 40 步（步长 0.5 米，目标天空带深处）
      const climb = (g, cx) => {
        let x = cx, z = sz;
        for (let i = 0; i < 40; i++) {
          const r = col.resolveMove(g, x, z, x, z - 0.5, R);
          x = r.x; z = r.z;
        }
        return z;
      };
      // 旧口径的竖直漏口列：行 4~6 全空 = 玩家能直着走出去的列（洪泛路径可能斜穿，不能直接用）
      let leakCol = -1;
      for (let c2 = 0; c2 < w && leakCol < 0; c2++) {
        if (!gOld.blocked[4 * w + c2] && !gOld.blocked[5 * w + c2] && !gOld.blocked[6 * w + c2]) leakCol = c2;
      }
      const leakX = leakCol >= 0 ? leakCol - w / 2 + 0.5 : sx;
      const out = {
        seg: c.spec?.seg ?? null,
        oldLeak: flood(gOld, w, h),
        newLeak: flood(gNew, w, h),
        spawnZ: sz,
        newClimbZ: climb(gNew, sx),
        leakCol,
        oldLeakClimbZ: leakCol >= 0 ? climb(gOld, leakX) : null,
        newLeakClimbZ: leakCol >= 0 ? climb(gNew, leakX) : null,
        newBlockedCount: gNew.blockedCount,
      };
      return out;
    });
    globalThis.console = realConsole;
    emit({ ok: true, results });
  } else if (req.op === "sample") {
    // 样例覆盖路径：真实 fitSampleLayer + applySampleTerrain（readTerrainFile / 注册 / 掩码注入）
    const segMod = await segmentMapMod();
    const docs = req.docs || {};
    const readTerrainFile = async (file) => (file in docs ? structuredClone(docs[file]) : null);
    const register = {};
    const registerStoryMapFile = (file, json) => { register[file] = json; };
    const fn = new Function("readTerrainFile", "registerStoryMapFile", "segmentBlockedCells", "NO_BLOCKING", "segmentRev", "console", "persistSegmentMap", `${ts2js(
      extractFn(segmentTs, /^function fitSampleLayer\(/m),
    )}
${ts2js(extractFn(segmentTs, /^async function applySampleTerrain\(/m))}
return applySampleTerrain;`)(readTerrainFile, registerStoryMapFile, segMod.segmentBlockedCells, new Set(), { value: 0 },
      { info() {}, warn() {}, log() {} },   // 静默：console 会污染单行 JSON 协议
      () => {});                            // 存档落库桩：样例掩码测试范围外
    const results = [];
    for (const c of req.cases) {
      const b = segMod.buildSegmentTiled(c.spec);
      const ok = await fn(c.levelName, b, c.key, c.terrainId);
      results.push({ ok, tiled: register[c.levelName] ?? null });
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
