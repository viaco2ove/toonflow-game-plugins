<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from "vue";
import { convoy } from "./convoyStore.mjs";
import { createActor, updateActor } from "./movement.mjs";
import { segImageState, syncSegmentImage } from "./segImage.mjs";

const canvasRef = ref(null);
const WORLD_WIDTH = 24; // 米
const actor = createActor(12, 0);
const input = { left: false, right: false, up: false, down: false, jump: false };

let raf = 0;
let last = 0;
let ctx = null;
/** 当前段背景图（agent 生成；未就绪/失败回落渐变天空） */
let bgImg = null;

function loadBg() {
  const src = segImageState.current;
  if (!src) { bgImg = null; return; }
  const img = new Image();
  img.onload = () => { bgImg = img; };
  img.onerror = () => { bgImg = null; };
  img.src = src;
}

watch(() => convoy.segment, () => { syncSegmentImage(); loadBg(); });
watch(() => segImageState.current, loadBg);

const KEYMAP = {
  ArrowLeft: "left", KeyA: "left",
  ArrowRight: "right", KeyD: "right",
  ArrowUp: "up", KeyW: "up",
  ArrowDown: "down", KeyS: "down",
  Space: "jump",
};

function onKey(e, down) {
  const k = KEYMAP[e.code];
  if (!k) return;
  input[k] = down;
  if (k === "jump") e.preventDefault();
}
const kd = (e) => onKey(e, true);
const ku = (e) => onKey(e, false);

function skyColor() {
  const seg = convoy.segment;
  if (!seg) return ["#171d25", "#0d1016"];
  if (seg.time === "夜") return ["#151a22", "#0c0f14"];
  if (seg.weather === "雨夜") return ["#1b252d", "#10151c"];
  if (seg.weather === "沙暴") return ["#3d3324", "#211b12"];
  return ["#2a2620", "#171410"];
}

function draw(now) {
  const dt = Math.min(0.032, (now - last) / 1000 || 0.016);
  last = now;
  const bounds = { minX: 0, maxX: WORLD_WIDTH, groundY: 0 };
  updateActor(actor, input, dt, bounds);

  const cv = canvasRef.value;
  if (cv && ctx) {
    const w = cv.width, h = cv.height;
    const groundY = h - 56;
    if (bgImg) {
      // 背景图层：cover 填满画布（agent 生成的 16:9 路段背景）
      const scale = Math.max(w / bgImg.width, h / bgImg.height);
      const dw = bgImg.width * scale, dh = bgImg.height * scale;
      ctx.drawImage(bgImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else {
      const [top, bottom] = skyColor();
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, top); g.addColorStop(1, bottom);
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }

    // 地面 + 公路
    ctx.fillStyle = "#15181d"; ctx.fillRect(0, groundY, w, h - groundY);
    ctx.strokeStyle = "rgba(184,146,95,.42)"; ctx.setLineDash([18, 14]);
    ctx.beginPath(); ctx.moveTo(0, groundY + 18); ctx.lineTo(w, groundY + 18); ctx.stroke();
    ctx.setLineDash([]);

    const mx = (x) => (x / WORLD_WIDTH) * w;
    const my = (y) => groundY - y;

    // 宝箱
    (convoy.segment?.chests || []).forEach((c, i) => {
      const cx = mx(4 + i * 6);
      ctx.fillStyle = "#b8925f";
      ctx.fillRect(cx - 10, groundY - 18, 20, 16);
    });

    // 敌人
    (convoy.segment?.enemies || []).forEach((e, i) => {
      const ex = mx(16 + i * 3);
      ctx.fillStyle = "#a85149";
      ctx.beginPath(); ctx.arc(ex, groundY - 16, 10, 0, Math.PI * 2); ctx.fill();
    });

    // 玩家
    ctx.fillStyle = "#4f4439";
    ctx.fillRect(mx(actor.x) - 14, my(actor.y) - 20, 28, 20);
    ctx.fillStyle = "#334052";
    ctx.fillRect(mx(actor.x) - 8, my(actor.y) - 30, 16, 12);
  }
  raf = requestAnimationFrame(draw);
}

onMounted(() => {
  const cv = canvasRef.value;
  if (cv) { cv.width = cv.clientWidth; cv.height = cv.clientHeight; ctx = cv.getContext("2d"); }
  window.addEventListener("keydown", kd);
  window.addEventListener("keyup", ku);
  syncSegmentImage();
  loadBg();
  raf = requestAnimationFrame(draw);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  window.removeEventListener("keydown", kd);
  window.removeEventListener("keyup", ku);
});

watch(() => convoy.segment, () => { /* 重绘由 rAF 循环兜底 */ });
</script>

<template>
  <div class="world">
    <canvas ref="canvasRef"></canvas>
    <div v-if="convoy.segment" class="narration">{{ convoy.segment.narration }}</div>
  </div>
</template>

<style scoped>
.world { position: relative; flex: 1; overflow: hidden; background: var(--cd-bg-deep); }
canvas { width: 100%; height: 100%; display: block; }
.narration {
  position: absolute; left: 18px; bottom: 16px; max-width: 60%;
  font-size: 12px; color: var(--cd-text-2); background: var(--cd-overlay);
  padding: 8px 12px; border-radius: 8px; line-height: 1.6; border: 1px solid var(--cd-border-soft);
}
</style>
