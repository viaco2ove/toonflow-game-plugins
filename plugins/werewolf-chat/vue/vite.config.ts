import { defineConfig, type Plugin } from "vite";
import { resolve } from "path";
import { existsSync, mkdirSync, cpSync } from "fs";
import { fileURLToPath } from "url";
// @ts-ignore
import vue from "@vitejs/plugin-vue";
import { viteSingleFile } from "vite-plugin-singlefile";

// ESM 下 __dirname 不可用
const vueDir = fileURLToPath(new URL(".", import.meta.url));
const publicDir = resolve(vueDir, "public");
const outDir = resolve(vueDir, "../ui");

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
  plugins: [vue(), ...(process.env.CONN || process.env.NODE_ENV === "production" ? [viteSingleFile()] : []), syncPublicToUi()],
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
