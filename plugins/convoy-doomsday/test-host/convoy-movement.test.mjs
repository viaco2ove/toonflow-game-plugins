// 移动控制器单测：node --test test-host/convoy-movement.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createActor, updateActor, MOVE_SPEED, JUMP_VEL } from "../vue/src/convoy/movement.mjs";

const BOUNDS = { minX: 0, maxX: 100, groundY: 0 };
const NO_INPUT = { left: false, right: false, up: false, down: false, jump: false };

test("水平向右移动，朝向与速度正确", () => {
  const a = createActor(0, 0);
  updateActor(a, { ...NO_INPUT, right: true }, 0.1, BOUNDS);
  assert.equal(a.facing, 1);
  assert.ok(a.x > 0);
  assert.ok(a.vx > 0 && a.vx <= MOVE_SPEED);
});

test("跳跃离开地面，重力下落回地面", () => {
  const a = createActor(0, 0);
  updateActor(a, { ...NO_INPUT, jump: true }, 0.01, BOUNDS);
  assert.equal(a.onGround, false);
  assert.ok(a.vy > 0);
  // 推足够长时间落回地面
  for (let i = 0; i < 120; i++) updateActor(a, NO_INPUT, 0.01, BOUNDS);
  assert.equal(a.onGround, true);
  assert.equal(a.y, BOUNDS.groundY);
});

test("跳跃初速受 coyote 限制：空中再按跳不二段跳", () => {
  const a = createActor(0, 0);
  updateActor(a, { ...NO_INPUT, jump: true }, 0.01, BOUNDS); // 起跳
  const vy1 = a.vy;
  updateActor(a, { ...NO_INPUT, jump: true }, 0.01, BOUNDS); // 空中按跳
  assert.ok(a.vy <= vy1 + 1e-6); // 不出现第二个正初速
});

test("左右边界钳制", () => {
  const a = createActor(-50, 0);
  updateActor(a, { ...NO_INPUT, left: true }, 0.2, BOUNDS);
  assert.equal(a.x, BOUNDS.minX);
  const b = createActor(150, 0);
  updateActor(b, { ...NO_INPUT, right: true }, 0.2, BOUNDS);
  assert.equal(b.x, BOUNDS.maxX);
});

test("快速下落重力更重", () => {
  const a = createActor(0, 10);
  const b = createActor(0, 10);
  updateActor(a, { ...NO_INPUT, down: true }, 0.1, BOUNDS);
  updateActor(b, NO_INPUT, 0.1, BOUNDS);
  assert.ok(a.vy < b.vy);
});
