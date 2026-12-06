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
import { alignBeats, compose, defaultBlueprint, validateBlueprint } from "@convoy-terrain-compose";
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
    const bad = validateBlueprint(spec.blueprint, kinds);
    if (bad.length) {
      process.stdout.write(JSON.stringify({ bad }));
      process.exit(0);
    }
    const seed = Number(spec.seed) || 1;
    const bp = { ...spec.blueprint, beats: alignBeats(spec.blueprint.beats || [], spec.meta || {}, seed) };
    const res = compose(bp, { width: Number(spec.width) || 0, height: Number(spec.height) || 20, seed });
    const mats = composeLayers(res, spec, String(bp.road?.surface || "dirt"), seed);
    process.stdout.write(JSON.stringify({
      bad: [], ground: mats.ground, props: mats.props,
      blocked: res.blocked, anchors: res.anchors, landmarks: res.landmarks,
      tileset: mats.tilesetB ?? null,
    }));
    process.exit(0);
  }
  process.stdout.write(JSON.stringify(buildSegmentTiled(spec)));
} catch (e) {
  fail("segment_cli 执行失败: " + ((e && e.stack) || String(e)));
}
