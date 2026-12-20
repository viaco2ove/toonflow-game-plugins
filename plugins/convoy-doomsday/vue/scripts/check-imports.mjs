/**
 * check-imports.mjs —— 导入自检（2026-12-19）
 * ================================================================
 * 为什么需要它：**vite build（esbuild）不做作用域检查** ——
 *   · 从 A 模块 import 了一个 A 里并不存在的导出 → 构建照样通过，运行时 ReferenceError
 *   · 用了某个函数却忘了 import → 构建照样通过，运行时才炸
 *   本轮就踩了两次：
 *     ① App.vue 用了 loadDungeonEditData 却漏了 import → 「摆放物件」点了没反应
 *     ② dungeonFlow.ts 调了不存在的 readExternalAtlas → 「重新生成地图 json」直接炸
 *   tsc --noEmit 能抓，但本项目存量类型错误太多（ai/types 不一致），不能当门禁。
 *   所以这里做**精准检查**（只查运行时相关的值导入）：
 *     A. 相对路径 import 的具名符号 → 目标文件是否真的导出
 *     B. 本文件调用了「本仓其它模块导出过的符号」但没 import → 疑似漏 import（仅警告）
 *     C. ★ 未定义名字（tsc 的 TS2304 / TS2552「Cannot find name」）→ **硬门禁**
 *        正则扫不出「调了一个根本不存在的函数」——2026-12-19 一轮就被它抓出 4 个真 bug：
 *          dungeonFlow 的 str / design、App.vue 的 consumeFuelForSegment / discoverPlacesForSegment /
 *          TILE_ROCK_ID（常量根本不存在）。tsc 全量类型错误虽多，但这一类是精准的，只拦这一类。
 *
 * 用法：node scripts/check-imports.mjs
 * 退出码：0 = 通过；1 = 有问题（列出文件/行/符号）
 */
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, unlinkSync } from "fs";
import { spawnSync } from "child_process";
import { join, dirname, resolve, relative, basename } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(__dirname, "..", "src");
const ROOT = resolve(__dirname, "..");

function collect(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collect(p, out);
    else if (/\.(ts|vue)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** 某文件导出的具名符号 */
function exportsOf(file) {
  const src = readFileSync(file, "utf8");
  const names = new Set();
  const re1 = /export\s+(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re1.exec(src))) names.add(m[1]);
  const re2 = /export\s*\{([^}]*)\}/g;
  while ((m = re2.exec(src))) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t || t.startsWith("//")) continue;
      const as = t.split(/\s+as\s+/);
      names.add((as[1] || as[0]).trim());
    }
  }
  return names;
}

/** 某文件的值导入（跳过 import type —— 编译后被擦除，运行时无风险） */
function importsOf(file) {
  const src = readFileSync(file, "utf8");
  const out = [];
  const re = /import\s+(type\s+)?(\{([^}]*)\}|[\w$]+)\s+from\s+["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) continue;                                  // import type → 跳过
    const clause = (m[2] || "").trim();
    const spec = m[4];
    if (!clause.startsWith("{")) continue;               // default import 不查
    const names = (m[3] || "")
      .split(",")
      // ★ 每段先剥掉**行内注释**（`foo,  // 说明` 与下一段会被逗号连在一起）：
      //   不剥的话「注释 + 下一个名字」整段以 // 开头 → 那个名字被当成注释丢掉
      //   → 误报「用了却没 import」（2026-12-19 实测：consumeFuelForSegment / discoverPlacesForSegment）
      .map((s) => s.replace(/\/\/[^\n]*/g, ""))
      .map((s) => s.replace(/\/\*[\s\S]*?\*\//g, ""))
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("//") && !s.startsWith("/*") && !s.startsWith("*"))
      .map((s) => s.split(/\s+as\s+/)[0].trim())
      .map((s) => s.replace(/^type\s+/, ""))
      .filter((s) => s && s !== "type");
    if (!names.length) continue;
    out.push({ spec, names, index: m.index });
  }
  return out;
}

function resolveSpec(fromFile, spec) {
  if (!spec.startsWith(".")) return null;               // 只查相对路径
  const base = resolve(dirname(fromFile), spec);
  const cands = [base, `${base}.ts`, `${base}.vue`, join(base, "index.ts"), join(base, "index.vue")];
  for (const c of cands) {
    try { if (statSync(c).isFile()) return c; } catch { /* next */ }
  }
  return null;
}

const files = collect(SRC);

/* ── A. import 的符号在目标里必须真的存在 ── */
const badImports = [];
for (const file of files) {
  for (const imp of importsOf(file)) {
    const target = resolveSpec(file, imp.spec);
    if (!target) continue;
    const exp = exportsOf(target);
    if (!exp.size) continue;
    for (const n of imp.names) {
      if (!exp.has(n)) {
        const line = readFileSync(file, "utf8").slice(0, imp.index).split("\n").length;
        badImports.push({ file: relative(ROOT, file), line, name: n, target: relative(SRC, target) });
      }
    }
  }
}

/* ── B. 疑似漏 import ── */
const WHITELIST = new Set([
  "if", "for", "while", "switch", "catch", "return", "typeof", "function",
  "await", "new", "Boolean", "String", "Number", "Object", "Array", "JSON",
  "Math", "Date", "Promise", "Set", "Map", "Error", "RegExp", "parseInt",
  "parseFloat", "isNaN", "encodeURIComponent", "decodeURIComponent", "console",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "require",
  "fetch", "alert", "confirm", "structuredClone", "queueMicrotask",
]);

const globalExports = new Map();
for (const file of files) {
  for (const n of exportsOf(file)) {
    if (!globalExports.has(n)) globalExports.set(n, file);
  }
}

function localDefs(src) {
  const names = new Set();
  const re = /(?:^|[\s;{}(,])((?:async\s+)?function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(src))) names.add(m[2]);
  // ★ 动态 import 的解构：const { callBrain } = await import("./brain")
  const re2 = /const\s*\{([^}]*)\}\s*=\s*await\s+import\(/g;
  while ((m = re2.exec(src))) {
    for (const part of m[1].split(",")) {
      const t = part.trim().split(/\s+as\s+/)[0].trim();
      if (t) names.add(t);
    }
  }
  return names;
}

const missing = [];
for (const file of files) {
  const src = readFileSync(file, "utf8");
  const known = new Set(localDefs(src));
  for (const imp of importsOf(file)) for (const n of imp.names) known.add(n);
  const re = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(src))) {
    const n = m[1];
    if (known.has(n) || WHITELIST.has(n) || seen.has(n)) continue;
    seen.add(n);
    const def = globalExports.get(n);
    if (!def || def === file) continue;
    missing.push({
      file: relative(ROOT, file),
      line: src.slice(0, m.index).split("\n").length,
      name: n,
      target: relative(SRC, def),
    });
  }
}

/* ── C. 未定义名字（tsc TS2304 / TS2552）—— 硬门禁 ── */
let failed = false;
const undef = [];
{
  const tscJs = resolve(ROOT, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tscJs)) {
    console.warn("⚠ 跳过 C 项（未安装 typescript）：无法检查未定义名字");
  } else {
    const tmpFiles = [];
    const inputs = [];
    const lineOffset = new Map();            // 临时文件 → 原 .vue 的行号偏移（script 标签之前有多少行）
    const realName = new Map();              // 临时文件 → 原 .vue 路径
    const t0 = Date.now();
    try {
      for (const file of files) {
        if (file.endsWith(".ts")) { inputs.push(file); continue; }
        // .vue → 把 <script setup lang="ts"> 抽成**同目录**的临时 .ts（相对 import 才解析得到）
        const src = readFileSync(file, "utf8");
        const m = /<script[^>]*lang=["']ts["'][^>]*>([\s\S]*?)<\/script>/.exec(src);
        if (!m) continue;
        const tmp = join(dirname(file), `.ci-tmp-${process.pid}-${basename(file)}.ts`);
        writeFileSync(tmp, m[1]);
        tmpFiles.push(tmp);
        inputs.push(tmp);
        realName.set(tmp.split("\\").join("/"), relative(ROOT, file).split("\\").join("/"));
        lineOffset.set(tmp.split("\\").join("/"), src.slice(0, m.index).split("\n").length);
      }
      const r = spawnSync(process.execPath, [
        tscJs, "--noEmit", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler",
        "--skipLibCheck", "--esModuleInterop", "--allowImportingTsExtensions", "--resolveJsonModule",
        ...inputs,
      ], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
      const out = String(r.stdout || "") + String(r.stderr || "");
      const seenU = new Set();
      for (const rawLine of out.split("\n")) {
        const mm = /^(.+?)\((\d+),(\d+)\): error TS(2304|2552): (.*)$/.exec(rawLine.trim());
        if (!mm) continue;
        // "Cannot find name '__CONN__'." → 取引号里的名字（TS2552 是 "Cannot find name 'x'. Did you mean 'y'?"）
        const name = mm[5].replace(/^Cannot find name /, "").replace(/^['"]/, "").replace(/['"].*$/, "");
        if (/^__[A-Za-z_]+__$/.test(name)) continue;        // vite define 的全局（__CONN__ / __STORY__ …）
        const fKey = mm[1].split("\\").join("/");
        const shown = realName.get(fKey) || fKey;
        const off = lineOffset.get(fKey) || 0;
        const key = `${shown}:${mm[2]}:${name}`;
        if (seenU.has(key)) continue;
        seenU.add(key);
        undef.push({ file: shown, line: Number(mm[2]) + off, name, msg: mm[5] });
      }
    } finally {
      for (const t of tmpFiles) { try { unlinkSync(t); } catch { /* 已清理 */ } }
    }
    if (undef.length) {
      failed = true;
      console.error(`✗ 调用了不存在的名字（运行时必然 ReferenceError）：${undef.length} 处`);
      for (const p of undef) console.error(`  ${p.file}:${p.line}  ${p.msg}`);
    } else {
      console.log(`✓ C 项通过：没有未定义的名字（tsc，${Math.round((Date.now() - t0) / 1000)}s）`);
    }
  }
}

if (badImports.length) {
  failed = true;
  console.error(`✗ 引用了目标模块里不存在的导出：${badImports.length} 处`);
  for (const p of badImports) {
    console.error(`  ${p.file}:${p.line}  导入了「${p.name}」，但 ${p.target} 没有导出它`);
  }
}
if (missing.length) {
  // ★ 只警告、不拦门禁：正则扫不准作用域（动态 import / 局部遮蔽 / 模板内标识符），
  //   误报率不低。A 项（import 了目标里不存在的导出）才是精准门禁。
  console.warn(`⚠ 疑似漏 import（用了但没导入）：${missing.length} 处（仅提示，不拦构建）`);
  for (const p of missing) {
    console.warn(`  ${p.file}:${p.line}  调用了「${p.name}」——它在 ${p.target} 里有导出，但本文件没 import`);
  }
}
if (failed) process.exit(1);
console.log(`✓ 导入自检通过（扫描 ${files.length} 个源文件）`);
