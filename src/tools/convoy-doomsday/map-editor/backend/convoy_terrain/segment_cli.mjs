/**
 * segment_cli.mjs —— 路段拼装器 / 布局编译器 CLI（esbuild 入口，由 assembler.py 打包后交给 Node 执行）
 *
 * 数据源 = 插件游戏内同一份 TS（segmentMap.ts / terrainCompose.ts / terrainMaterials.ts）。
 * `@convoy-*` 是占位包名：打包时由 assembler.py 用 esbuild --alias 指到源文件，
 * 所以这里不写死跨目录的相对路径。
 *
 * IO 约定（spec 走 stdin 而不是 argv：避开 Windows 命令行参数的中文编码坑）：
 *   stdin  ← SegmentSpec JSON（UTF-8）；或 { op:"compose", blueprint, palette, width, height, seed, meta, kinds }
 *   stdout → 单行 JSON：拼装 = { levelName, tiled, width, height, chests, spec }；
 *            compose = { bad, ground, props, blocked, anchors, landmarks }（bad 非空 = 设计单不合规）
 *   出错   → stderr 输出 { error } 并以非 0 退出
 */
import { readFileSync } from "node:fs";
import { buildSegmentTiled } from "@convoy-segment-map";
import { alignBeats, compose, defaultBlueprint, validateBlueprint, repairBlueprint } from "@convoy-terrain-compose";
import { applyMaterialB, composeLayers, makeTilesetB } from "@convoy-terrain-materials";

function fail(message) {
  process.stderr.write(JSON.stringify({ error: message }));
  process.exit(1);
}

let spec;
try {
  spec = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch (e) {
  fail("spec JSON 解析失败: " + e.message);
}
try {
  if (spec && spec.op === "default") {
    // 默认设计单（与游戏内 L0 同一份 defaultBlueprint）
    process.stdout.write(JSON.stringify(defaultBlueprint(
      String(spec.terrainId || ""), spec.meta || {}, Number(spec.seed) || 1)));
    process.exit(0);
  }
  if (spec && spec.op === "compose") {
    const kinds = new Set(Array.isArray(spec.kinds) ? spec.kinds.map(String) : []);
    // ★ 2026-12-08：先修 LLM 高频笔误（beat near 漏写/越界等）再校验，与游戏宿主同口径
    const bp = repairBlueprint(spec.blueprint);
    const bad = validateBlueprint(bp, kinds);
    if (bad.length) {
      process.stdout.write(JSON.stringify({ bad }));
      process.exit(0);
    }
    const seed = Number(spec.seed) || 1;
    const bpr = { ...bp, beats: alignBeats(bp.beats || [], spec.meta || {}, seed) };
    const res = compose(bpr, { width: Number(spec.width) || 0, height: Number(spec.height) || 20, seed });
    // ★ 2026-12-08：材质默认 A 包像素砖（B 插画条带切自样例插画，观感≈样例图）；
    //   显式 spec.material==="B" 或调用方塞了 materialB（routes 仅在请求 B 时塞）才走 B
    const matMode = spec.material === "B" || (!spec.material && spec.materialB) ? "B" : "A";
    const mats = composeLayers(res, spec, String(bpr.road?.surface || "dirt"), seed, matMode);
    process.stdout.write(JSON.stringify({
      bad: [], ground: mats.ground, props: mats.props,
      blocked: res.blocked, layout: res.layout, anchors: res.anchors, landmarks: res.landmarks,
      tileset: mats.tilesetB ?? null,
    }));
    process.exit(0);
  }
  process.stdout.write(JSON.stringify(buildSegmentTiled(spec)));
} catch (e) {
  fail("segment_cli 执行失败: " + ((e && e.stack) || String(e)));
}
