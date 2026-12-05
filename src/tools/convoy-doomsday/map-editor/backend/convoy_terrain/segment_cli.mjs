/**
 * segment_cli.mjs —— 路段拼装器 CLI（esbuild 入口，由 assembler.py 打包后交给 Node 执行）
 *
 * 数据源 = 插件游戏内的同一份拼装器 plugins/convoy-doomsday/vue/src/convoy/segmentMap.ts。
 * `@convoy-segment-map` 是占位包名：打包时由 assembler.py 用 esbuild --alias 指到上面的源文件，
 * 所以这里不写死跨目录的相对路径。
 *
 * IO 约定（spec 走 stdin 而不是 argv：避开 Windows 命令行参数的中文编码坑）：
 *   stdin  ← SegmentSpec JSON（UTF-8）
 *   stdout → 单行 JSON { levelName, tiled, width, height, chests, spec }
 *   出错   → stderr 输出 { error } 并以非 0 退出
 */
import { readFileSync } from "node:fs";
import { buildSegmentTiled } from "@convoy-segment-map";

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
  process.stdout.write(JSON.stringify(buildSegmentTiled(spec)));
} catch (e) {
  fail("buildSegmentTiled 失败: " + ((e && e.stack) || String(e)));
}
