/**
 * 构建后把 vite 产出的 ui/index.html 改名成 manifest 里声明的 ui/game.html。
 * （vite-plugin-singlefile 固定输出 index.html，而 iframe 取的是 game.html）
 */
import { existsSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const vueDir = fileURLToPath(new URL("..", import.meta.url));
const src = resolve(vueDir, "../ui/index.html");
const dst = resolve(vueDir, "../ui/game.html");

if (!existsSync(src)) {
  console.error("[rename-entry] 没找到 ui/index.html，构建可能失败了");
  process.exit(1);
}
if (existsSync(dst)) rmSync(dst);
renameSync(src, dst);
console.log("[rename-entry] ui/index.html → ui/game.html");
