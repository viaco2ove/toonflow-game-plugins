// movement.mjs - 末日车队 · 横版移动控制器（纯逻辑、无 Vue 依赖，可直接 node 单测）
//
// 操作形态（设计 §4.1）：4 方向移动 + 可跳跃。
//   水平：left/right；垂直：重力 + 跳跃，down 为快速下落。
//   单位：米 / 秒 / 秒。不含渲染与输入监听，只做状态推进。

export const MOVE_SPEED = 6;      // 水平速度 m/s
export const JUMP_VEL = 9;        // 跳跃初速 m/s
export const GRAVITY = 22;        // 重力 m/s²
export const FAST_FALL_GRAVITY = 34;
export const COYOTE_TIME = 0.1;   // 离地宽容时间 s
export const JUMP_BUFFER = 0.12;  // 跳跃输入缓冲 s

/**
 * @returns {{x:number,y:number,vx:number,vy:number,onGround:boolean,facing:1|-1,coyote:number,jumpBuf:number}}
 */
export function createActor(x = 0, y = 0) {
  return { x, y, vx: 0, vy: 0, onGround: true, facing: 1, coyote: 0, jumpBuf: 0 };
}

function approach(v, target, maxStep) {
  return v < target ? Math.min(v + maxStep, target) : Math.max(v - maxStep, target);
}

/**
 * @param {ReturnType<typeof createActor>} a
 * @param {{left:boolean,right:boolean,up:boolean,down:boolean,jump:boolean}} input
 * @param {number} dt 秒
 * @param {{minX:number,maxX:number,groundY:number}} bounds
 */
export function updateActor(a, input, dt, bounds) {
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  if (dir !== 0) a.facing = dir > 0 ? 1 : -1;

  const targetVx = dir * MOVE_SPEED;
  a.vx = approach(a.vx, targetVx, MOVE_SPEED * 4 * dt);

  // 重力（快速下落加重）
  const g = input.down ? FAST_FALL_GRAVITY : GRAVITY;
  a.vy -= g * dt;

  // 跳跃缓冲 + 土狼时间
  a.jumpBuf = input.jump ? JUMP_BUFFER : a.jumpBuf - dt;
  a.coyote = a.onGround ? COYOTE_TIME : a.coyote - dt;
  if (a.jumpBuf > 0 && a.coyote > 0) {
    a.vy = JUMP_VEL;
    a.onGround = false;
    a.coyote = 0;
    a.jumpBuf = 0;
  }

  a.x += a.vx * dt;
  a.y += a.vy * dt;

  // 地面与边界约束（y 向上为正：下落且触地才落地）
  if (a.vy <= 0 && a.y <= bounds.groundY) { a.y = bounds.groundY; a.vy = 0; a.onGround = true; }
  if (a.x < bounds.minX) { a.x = bounds.minX; a.vx = 0; }
  if (a.x > bounds.maxX) { a.x = bounds.maxX; a.vx = 0; }

  return a;
}
