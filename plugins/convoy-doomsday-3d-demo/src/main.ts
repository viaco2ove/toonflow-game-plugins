import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import "./style.css";

import mapUrl from "./assets/map/wasteland.png";
import jeepUrl from "./assets/vehicles/jeep.png";
import pickupUrl from "./assets/vehicles/pickup.png";
import busUrl from "./assets/vehicles/bus.png";
import motorbikeUrl from "./assets/vehicles/motorbike.png";
import mobXugouUrl from "./assets/monsters/mob_xugou.png";
import mobZhuoshiUrl from "./assets/monsters/mob_zhuoshi.png";
import mobShiwenUrl from "./assets/monsters/mob_shiwen.png";
import mobLuxianUrl from "./assets/monsters/mob_luxian.png";

/* ============================================================
   convoy-doomsday · 单图驱动 3D 小样
   - 地图：现有路段单图（terrain-sample/wasteland.png）贴水平地面
   - 实体：现有 3/4 俯视单图 → 连续朝相机的贴图立牌（俯视时平躺、低角时竖立，任何角度都正对镜头不被压扁）
     + 可选暗色厚度背板 / 体素浮雕
   - 朝向：单图在平面内旋转即得任意方向（不需要 8 张图）
   - 其余：程序化低模道具 / 程序化动画，全部零生成成本
   ============================================================ */

const GROUND_W = 31.36;
const GROUND_D = 13.44;
const SAND = 0xb29672; // 近侧底色，对齐地图下缘
const HORIZON = 0xccb89a; // 远景/雾色，对齐地图上缘
// 现有 sprite 的车头/鸟喙都朝画面左下（-X, +Z），换算成贴地平面里的前向角
const FRONT_RAD = THREE.MathUtils.degToRad(135);
const BOUND_X = GROUND_W / 2 - 1.4;
const BOUND_Z = 4.9;

// ---------------- renderer / scene / camera ----------------
const stage = document.getElementById("stage")!;
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(HORIZON);
const fog = new THREE.Fog(HORIZON, 16, 42);
scene.fog = fog;

const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 300);
const playerStart = new THREE.Vector2(-2.5, 0.4);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(playerStart.x, 0.3, playerStart.y);
camera.position.set(playerStart.x, 14.5, playerStart.y + 10.8);
controls.enableDamping = true;
controls.dampingFactor = 0.09;
controls.enablePan = false;
controls.minDistance = 7;
controls.maxDistance = 34;
controls.minPolarAngle = 0.08;
controls.maxPolarAngle = Math.PI / 2 - 0.1;
controls.mouseButtons = {
  LEFT: THREE.MOUSE.ROTATE,
  MIDDLE: THREE.MOUSE.DOLLY,
  RIGHT: THREE.MOUSE.ROTATE,
};
controls.update();

// 光照只作用于程序化低模道具；单图薄板用 MeshBasicMaterial 不加光照，保持原画颜色
scene.add(new THREE.HemisphereLight(0xfff1d6, 0x5a4a33, 1.5));
const sun = new THREE.DirectionalLight(0xffdfae, 1.8);
sun.position.set(-10, 14, 8);
scene.add(sun);

// ---------------- utils ----------------
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadTex(url: string, pixel = false): THREE.Texture {
  const tex = new THREE.TextureLoader().load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (pixel) {
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
  } else {
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  }
  return tex;
}

// 共享的柔和接触阴影贴图（径向渐变，中心实边缘透明）
let _shadowTex: THREE.CanvasTexture | null = null;
function getShadowTex(): THREE.CanvasTexture {
  if (_shadowTex) return _shadowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 3, 32, 32, 32);
  g.addColorStop(0, "rgba(0,0,0,0.9)");
  g.addColorStop(0.5, "rgba(0,0,0,0.6)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  _shadowTex = new THREE.CanvasTexture(c);
  return _shadowTex;
}

function turnTowards(cur: number, target: number, alpha: number): number {
  const diff = Math.atan2(Math.sin(target - cur), Math.cos(target - cur));
  return cur + diff * alpha;
}

function clampPos(p: THREE.Vector2): void {
  p.x = THREE.MathUtils.clamp(p.x, -BOUND_X, BOUND_X);
  p.y = THREE.MathUtils.clamp(p.y, -BOUND_Z, BOUND_Z);
}

// ---------------- 地面：单图地图 ----------------
// 大底面用同一张地图做镜像平铺：低角时相机经常在地图矩形之外，纯色底会和地图边缘出现硬接缝
const BASE_SIZE = 260;
const baseMat = new THREE.MeshBasicMaterial({ color: SAND });
const baseGround = new THREE.Mesh(new THREE.PlaneGeometry(BASE_SIZE, BASE_SIZE), baseMat);
baseGround.rotation.x = -Math.PI / 2;
baseGround.position.y = -0.04;
scene.add(baseGround);
{
  const repX = BASE_SIZE / GROUND_W;
  const repY = BASE_SIZE / GROUND_D;
  // 让贴图在地图矩形处正好是 1:1，向外镜像延展
  const offX = -((BASE_SIZE - GROUND_W) / 2) / GROUND_W;
  const offY = -((BASE_SIZE - GROUND_D) / 2) / GROUND_D;
  const bgImg = new Image();
  bgImg.onload = () => {
    // 镜像平铺会把路面/残骸重复出来：把地图内部压淡成沙色渐变，只留边缘带原样，
    // 这样与地图矩形边缘 1:1 连续，远处重复的路面只剩隐约纹理
    const cv = document.createElement("canvas");
    cv.width = 784;
    cv.height = 336;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(bgImg, 0, 0, cv.width, cv.height);
    const id = ctx.getImageData(0, 0, cv.width, cv.height);
    const px = id.data;
    const sand = [0xb2, 0x96, 0x72];
    const horizon = [0xcc, 0xb8, 0x9a];
    for (let y = 0; y < cv.height; y++) {
      const v = 1 - (y + 0.5) / cv.height; // y=0 是图上缘(v=1)
      const dv = Math.min(v, 1 - v) * GROUND_D;
      for (let x = 0; x < cv.width; x++) {
        const u = (x + 0.5) / cv.width;
        const du = Math.min(u, 1 - u) * GROUND_W;
        const d = Math.min(du, dv);
        const k = THREE.MathUtils.smoothstep(d, 0.4, 1.8) * 0.86;
        if (k <= 0) continue;
        const i = (y * cv.width + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const base = sand[ch] + (horizon[ch] - sand[ch]) * v;
          px[i + ch] = Math.round(px[i + ch] + (base - px[i + ch]) * k);
        }
      }
    }
    ctx.putImageData(id, 0, 0);
    const bgTex = new THREE.CanvasTexture(cv);
    bgTex.colorSpace = THREE.SRGBColorSpace;
    bgTex.wrapS = THREE.MirroredRepeatWrapping;
    bgTex.wrapT = THREE.MirroredRepeatWrapping;
    bgTex.repeat.set(repX, repY);
    bgTex.offset.set(offX, offY);
    bgTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    baseMat.map = bgTex;
    baseMat.color.set(0xffffff);
    baseMat.needsUpdate = true;
  };
  bgImg.src = mapUrl;
}

const mapMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(GROUND_W, GROUND_D),
  new THREE.MeshBasicMaterial({ map: loadTex(mapUrl) })
);
mapMesh.rotation.x = -Math.PI / 2;
scene.add(mapMesh);

// ---------------- 程序化低模道具（零资产成本的那一半） ----------------
const propGroup = new THREE.Group();
scene.add(propGroup);
{
  const rand = mulberry32(20270101);
  const rockGeos = [
    new THREE.IcosahedronGeometry(0.5, 0),
    new THREE.DodecahedronGeometry(0.5, 0),
    new THREE.OctahedronGeometry(0.5, 0),
  ];
  const rockMats = [0x8f7e65, 0x7e6e58, 0x9c8a70, 0x6f6250].map(
    (c) => new THREE.MeshLambertMaterial({ color: c, flatShading: true })
  );

  const propShadowGeo = new THREE.PlaneGeometry(1, 1);
  const propShadowMat = new THREE.MeshBasicMaterial({
    map: getShadowTex(),
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });

  // 路边碎石（避开路面 |z| < 3.6；地图上缘约 z < -3.7 是原画自带的雾化远景，
  // 石头放那里在俯视下会像浮在雾里，所以北侧只放路沿到雾带之间的实景条，主洒在南侧）
  for (let i = 0; i < 70; i++) {
    const x = (rand() * 2 - 1) * (GROUND_W / 2 - 1);
    const z = rand() < 0.7 ? 3.6 + rand() * 2.3 : -(3.3 + rand() * 0.4);
    const r = 0.2 + rand() * 0.55;
    const mesh = new THREE.Mesh(
      rockGeos[Math.floor(rand() * rockGeos.length)],
      rockMats[Math.floor(rand() * rockMats.length)]
    );
    mesh.position.set(x, r * 0.3, z);
    mesh.scale.set(r * (0.8 + rand() * 0.7), r * (0.5 + rand() * 0.6), r * (0.8 + rand() * 0.7));
    mesh.rotation.set(rand() * 0.5, rand() * Math.PI * 2, rand() * 0.5);
    propGroup.add(mesh);

    const sh = new THREE.Mesh(propShadowGeo, propShadowMat);
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(x + 0.16 * r, 0.012, z - 0.12 * r);
    sh.scale.set(r * 2.6, r * 1.9, 1);
    propGroup.add(sh);
  }

  // 路沿水泥墩
  const barrierGeo = new THREE.BoxGeometry(1.3, 0.42, 0.3);
  const barrierMat = new THREE.MeshLambertMaterial({ color: 0xa49a87, flatShading: true });
  for (let i = 0; i < 12; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const mesh = new THREE.Mesh(barrierGeo, barrierMat);
    mesh.position.set(-12 + i * 2.15 + rand() * 1.0, 0.21, side * (2.75 + rand() * 0.35));
    mesh.rotation.y = (rand() - 0.5) * 0.3;
    propGroup.add(mesh);

    const sh = new THREE.Mesh(propShadowGeo, propShadowMat);
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(mesh.position.x + 0.14, 0.012, mesh.position.z - 0.12);
    sh.scale.set(1.75, 0.8, 1);
    propGroup.add(sh);
  }
}

// ---------------- 单图实体（连续朝相机立牌主模式 + 可选体素浮雕） ----------------
type ActionKind = "idle" | "walk" | "jump" | "attack1" | "attack2" | "attack3";
interface ActionState {
  kind: ActionKind;
  t: number;
  dur: number;
  fired: number; // 已触发的关键帧事件计数（避免每帧重复生成特效）
}

interface SlabParts {
  root: THREE.Group;
  body: THREE.Group; // 实体朝向 + 弹跳（体素模式时影响 flat）
  flat: THREE.Group; // 体素浮雕（贴地）
  pivot: THREE.Group; // 立牌支架：yaw 朝相机
  tilt: THREE.Group; // 俯仰：rotation.x = -π/2 + 倾角，俯视时平躺、低角时竖立
  spin: THREE.Group; // 面内翻滚（动作动画用）
  face: THREE.Mesh; // 立牌正面
  back: THREE.Mesh; // 厚度背板（暗色剪影）
  shadow: THREE.Mesh;
  thickness: number;
  size: number;
  bottomFrac: number; // 图片 alpha 最底行的比例（立牌底边贴地点）
  facing: number; // 实体朝向（弧度，前进方向 = (cos, sin) in (x, z)）
  backSide: boolean; // 镜头在实体背后 → 显示背面（镜像 + 压暗），带滞回防抖
  moving: boolean; // 当前是否在移动（行走动画）
  isMonster: boolean;
  animPhase: number;
  anim: ActionState;
  autoTimer: number; // 怪物发呆多久后自动做动作
  voxel: THREE.Mesh | null;
}

let thicknessOn = true;
let voxelMode = false;

/** 单图 → 像素浮雕：按 alpha、边缘距离和亮度把每个像素抬成高低不同的小柱 */
function buildVoxelGeometry(
  img: { width: number; height: number } & CanvasImageSource,
  size: number,
  heightScale: number
): THREE.BufferGeometry | null {
  const S = 64;
  const cv = document.createElement("canvas");
  cv.width = S;
  cv.height = S;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, S, S);
  const data = ctx.getImageData(0, 0, S, S).data;

  const W = S;
  const H = S;
  const mask = new Uint8Array(W * H);
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const a = data[i * 4 + 3];
    if (a > 115) {
      mask[i] = 1;
      lum[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
    }
  }

  // 边缘距离场（BFS）：越靠轮廓越矮，越靠中心越高
  const dist = new Int16Array(W * H).fill(-1);
  const queue: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      const edge =
        x === 0 || y === 0 || x === W - 1 || y === H - 1 ||
        !mask[i - 1] || !mask[i + 1] || !mask[i - W] || !mask[i + W];
      if (edge) {
        dist[i] = 1;
        queue.push(i);
      }
    }
  }
  for (let qi = 0; qi < queue.length; qi++) {
    const i = queue[qi];
    const x = i % W;
    const y = (i / W) | 0;
    const nd = dist[i] + 1;
    if (x > 0 && mask[i - 1] && dist[i - 1] === -1) { dist[i - 1] = nd; queue.push(i - 1); }
    if (x < W - 1 && mask[i + 1] && dist[i + 1] === -1) { dist[i + 1] = nd; queue.push(i + 1); }
    if (y > 0 && mask[i - W] && dist[i - W] === -1) { dist[i - W] = nd; queue.push(i - W); }
    if (y < H - 1 && mask[i + W] && dist[i + W] === -1) { dist[i + W] = nd; queue.push(i + W); }
  }
  let maxD = 1;
  for (let i = 0; i < W * H; i++) if (dist[i] > maxD) maxD = dist[i];

  const heights = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (!mask[i]) continue;
    const dn = dist[i] / maxD;
    heights[i] = 0.04 + heightScale * Math.pow(dn, 0.8) * (0.62 + 0.38 * lum[i]);
  }

  const cell = size / W;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tmpColor = new THREE.Color();

  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    r: number, g: number, b: number
  ): void => {
    const base = positions.length / 3;
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 4; k++) colors.push(r, g, b);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  const EPS = 0.004;
  // 主光方向（局部坐标：x 向右、y 向上、z 朝天），用于坡度光照和侧壁明暗
  const LX = -0.5;
  const LY = 0.5;
  const LZ = 0.7;
  const LLEN = Math.hypot(LX, LY, LZ);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      const h = heights[i];
      tmpColor.setRGB(
        data[i * 4] / 255,
        data[i * 4 + 1] / 255,
        data[i * 4 + 2] / 255,
        THREE.SRGBColorSpace
      );
      const r = tmpColor.r;
      const g = tmpColor.g;
      const b = tmpColor.b;
      const x0 = (x - W / 2) * cell;
      const x1 = x0 + cell;
      const y1 = (H / 2 - y) * cell;
      const y0 = y1 - cell;

      const hLeft = x > 0 && mask[i - 1] ? heights[i - 1] : 0;
      const hRight = x < W - 1 && mask[i + 1] ? heights[i + 1] : 0;
      const hUp = y > 0 && mask[i - W] ? heights[i - W] : 0;
      const hDown = y < H - 1 && mask[i + W] ? heights[i + W] : 0;

      // 坡度光照：用相邻高度差估法线，让顶面浮雕有明暗起伏
      const dhdx = (hRight - hLeft) / (2 * cell);
      const dhdy = (hUp - hDown) / (2 * cell);
      const nx = -dhdx;
      const ny = -dhdy;
      const nz = 1;
      const nlen = Math.hypot(nx, ny, nz);
      const diff = Math.max(0, (nx * LX + ny * LY + nz * LZ) / (nlen * LLEN));
      const shade = Math.min(1.35, 0.42 + 0.8 * diff);

      // 顶面
      pushQuad(
        x0, y0, h, x1, y0, h, x1, y1, h, x0, y1, h,
        Math.min(1, r * shade), Math.min(1, g * shade), Math.min(1, b * shade)
      );

      // 侧面：按朝向分配明暗（左/上朝光，右/下背光）
      if (h > hLeft + EPS) {
        pushQuad(x0, y0, hLeft, x0, y1, hLeft, x0, y1, h, x0, y0, h, r * 0.72, g * 0.72, b * 0.72);
      }
      if (h > hRight + EPS) {
        pushQuad(x1, y0, hRight, x1, y1, hRight, x1, y1, h, x1, y0, h, r * 0.4, g * 0.4, b * 0.4);
      }
      if (h > hUp + EPS) {
        pushQuad(x0, y1, hUp, x1, y1, hUp, x1, y1, h, x0, y1, h, r * 0.72, g * 0.72, b * 0.72);
      }
      if (h > hDown + EPS) {
        pushQuad(x0, y0, hDown, x1, y0, hDown, x1, y0, h, x0, y0, h, r * 0.4, g * 0.4, b * 0.4);
      }
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return geo;
}

function createSlab(url: string, size: number, thickness: number): SlabParts {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  // flat：贴地坐标系（体素浮雕模式用；局部 x=图右、y=图上、z=世界向上）
  const flat = new THREE.Group();
  flat.rotation.x = -Math.PI / 2;
  flat.position.y = 0.035;
  flat.visible = voxelMode;
  body.add(flat);

  const tex = new THREE.TextureLoader().load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;

  // 连续朝相机立牌：pivot 绕 Y 朝相机，tilt 绕 X 俯仰（= 相机相对实体的极角）。
  // 俯视时几乎平躺（就是贴地单图观感），低角时竖立，中间角度倾斜 —— 任何角度都正对镜头，不会被透视压扁
  const pivot = new THREE.Group();
  root.add(pivot);
  const tilt = new THREE.Group();
  tilt.rotation.x = -Math.PI / 2;
  pivot.add(tilt);
  const spin = new THREE.Group(); // 面内翻滚（动作动画）
  tilt.add(spin);

  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.45, side: THREE.DoubleSide })
  );
  spin.add(face);

  // 厚度背板：比面略大的暗色剪影，向后偏移 thickness，形成纸板厚度感
  const back = new THREE.Mesh(
    new THREE.PlaneGeometry(size * 1.06, size * 1.06),
    new THREE.MeshBasicMaterial({ map: tex, color: 0x3a2c1f, alphaTest: 0.45, side: THREE.DoubleSide })
  );
  back.position.z = -thickness;
  back.visible = thicknessOn;
  spin.add(back);

  // 地面假阴影（不随 body 弹跳）：柔和径向渐变 + 沿光向偏移（光从左上→影子落向右下），俯视时能看出离地高度
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(size * 1.0, size * 0.68),
    new THREE.MeshBasicMaterial({ map: getShadowTex(), transparent: true, opacity: 0.62, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(size * 0.13, 0.02, -size * 0.1);
  root.add(shadow);

  const parts: SlabParts = {
    root,
    body,
    flat,
    pivot,
    tilt,
    spin,
    face,
    back,
    shadow,
    thickness,
    size,
    bottomFrac: 0.85,
    facing: 0,
    backSide: false,
    moving: false,
    isMonster: false,
    animPhase: Math.random() * 6,
    anim: { kind: "idle", t: 0, dur: 0, fired: 0 },
    autoTimer: 1.5 + Math.random() * 2.5,
    voxel: null,
  };

  // 底边贴地与体素浮雕单独用 Image 载入后计算（parts 已就绪，避免回调早于赋值）
  const img = new Image();
  img.onload = () => {
    // 找到不透明像素最底行：立牌这块板的锚点就落在该行，保证贴地点在脚下
    const cvA = document.createElement("canvas");
    cvA.width = img.width;
    cvA.height = img.height;
    const c2d = cvA.getContext("2d");
    if (c2d) {
      c2d.drawImage(img, 0, 0);
      const d = c2d.getImageData(0, 0, img.width, img.height).data;
      let lastRow = img.height - 1;
      outer: for (let yy = img.height - 1; yy >= 0; yy--) {
        for (let xx = 0; xx < img.width; xx++) {
          if (d[(yy * img.width + xx) * 4 + 3] > 115) {
            lastRow = yy;
            break outer;
          }
        }
      }
      const b = (lastRow + 1) / img.height;
      parts.bottomFrac = b;
      // 把图片最底行挪到 tilt 组原点：之后绕原点俯仰，底边永远钉在脚下这一点
      const yc = (b - 0.5) * size;
      face.position.y = yc;
      back.position.y = yc;
    }

    const vgeo = buildVoxelGeometry(img, size, size * 0.22);
    if (vgeo) {
      const voxel = new THREE.Mesh(
        vgeo,
        new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })
      );
      voxel.visible = voxelMode;
      flat.add(voxel);
      parts.voxel = voxel;
    }
  };
  img.src = url;

  return parts;
}

// ---------------- 车辆实体 ----------------
interface VehicleEntity extends SlabParts {
  pos: THREE.Vector2;
  facing: number;
  speed: number;
  maxSpeed: number;
  target: THREE.Vector2 | null;
  trailDist: number;
}

function createVehicle(
  url: string,
  size: number,
  thickness: number,
  pos: THREE.Vector2,
  facing: number,
  maxSpeed: number,
  trailDist = 0
): VehicleEntity {
  // 直接复用 createSlab 返回的对象（不要展开拷贝，否则异步回调里赋的 voxel 属性会丢）
  const v = createSlab(url, size, thickness) as unknown as VehicleEntity;
  v.pos = pos.clone();
  v.facing = facing;
  v.speed = 0;
  v.maxSpeed = maxSpeed;
  v.target = null;
  v.trailDist = trailDist;
  v.root.position.set(pos.x, 0, pos.y);
  v.body.rotation.y = FRONT_RAD - facing;
  scene.add(v.root);
  return v;
}

const player = createVehicle(jeepUrl, 1.85, 0.16, playerStart, 0, 5.4);

const followers: VehicleEntity[] = [
  createVehicle(pickupUrl, 1.9, 0.16, new THREE.Vector2(playerStart.x - 2.7, playerStart.y), 0, 5.6, 2.7),
  createVehicle(busUrl, 2.55, 0.22, new THREE.Vector2(playerStart.x - 5.7, playerStart.y), 0, 4.8, 5.7),
  createVehicle(motorbikeUrl, 1.5, 0.12, new THREE.Vector2(playerStart.x - 8.3, playerStart.y), 0, 6.4, 8.3),
];

// ---------------- 怪物实体（单图薄板 + 程序化蹦跳/游荡） ----------------
interface MonsterEntity extends SlabParts {
  pos: THREE.Vector2;
  facing: number;
  home: THREE.Vector2;
  target: THREE.Vector2;
  wait: number;
  phase: number;
  speed: number;
}

function createMonster(url: string, size: number, x: number, z: number): MonsterEntity {
  const m = createSlab(url, size, 0.18) as unknown as MonsterEntity;
  const home = new THREE.Vector2(x, z);
  m.pos = home.clone();
  m.facing = 0;
  m.home = home;
  m.target = home.clone();
  m.wait = 0.4;
  m.phase = Math.random() * 10;
  m.speed = 1.0 + Math.random() * 0.5;
  m.root.position.set(x, 0, z);
  m.body.rotation.y = FRONT_RAD - m.facing;
  m.isMonster = true;
  scene.add(m.root);
  return m;
}

const monsters: MonsterEntity[] = [
  createMonster(mobZhuoshiUrl, 1.5, -9, 2.3),
  createMonster(mobXugouUrl, 1.6, 2.5, -2.6),
  createMonster(mobShiwenUrl, 1.5, 8.5, 2.2),
  createMonster(mobLuxianUrl, 1.6, 10.5, -1.8),
];

const allEntities: SlabParts[] = [player, ...followers, ...monsters];

// ---------------- 输入：点击移动 / WASD / 拖拽旋转 ----------------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const keys = new Set<string>();

interface MarkerFx {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  geo: THREE.BufferGeometry;
  age: number;
  life: number;
  s0: number;
  s1: number;
}
const markers: MarkerFx[] = [];

/** 地面环形特效：arcHalf 给了就是朝 yaw 方向的一段弧（yaw = -实体朝向），否则整圈 */
function spawnFx(
  x: number,
  z: number,
  color: number,
  s0: number,
  s1: number,
  life: number,
  yaw?: number,
  arcHalf?: number
): void {
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const geo =
    arcHalf !== undefined
      ? new THREE.RingGeometry(0.72, 0.98, 28, 1, -arcHalf, arcHalf * 2)
      : new THREE.RingGeometry(0.86, 0.98, 40);
  const mesh = new THREE.Mesh(geo, mat);
  if (yaw !== undefined) mesh.rotation.y = yaw;
  mesh.rotateX(-Math.PI / 2);
  mesh.position.set(x, 0.06, z);
  mesh.scale.setScalar(s0);
  scene.add(mesh);
  markers.push({ mesh, mat, geo, age: 0, life, s0, s1 });
}

function spawnRing(p: THREE.Vector2): void {
  spawnFx(p.x, p.y, 0xffe3a0, 0.2, 1.05, 0.6);
}

let downInfo: { x: number; y: number; button: number } | null = null;
renderer.domElement.addEventListener("pointerdown", (e) => {
  downInfo = { x: e.clientX, y: e.clientY, button: e.button };
});
renderer.domElement.addEventListener("pointerup", (e) => {
  if (!downInfo) return;
  const { x, y, button } = downInfo;
  downInfo = null;
  // 左键短按才视为"点击移动"，拖拽交给 OrbitControls
  if (button !== 0 || Math.hypot(e.clientX - x, e.clientY - y) > 6) return;

  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(groundPlane, hit)) return;
  const dest = new THREE.Vector2(hit.x, hit.z);
  clampPos(dest);
  player.target = dest;
  spawnRing(dest);
});

const moveKeys = ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
let attackCycle = 0;
window.addEventListener("keydown", (e) => {
  if (moveKeys.includes(e.code)) {
    keys.add(e.code);
    e.preventDefault();
  }
  // 空格：主角跳跃；F：主角攻击（依次循环 ①冲撞 → ②跃砸 → ③旋风斩）
  if (e.code === "Space") {
    e.preventDefault();
    if (!e.repeat) playAction(player, "jump");
  } else if (e.code === "KeyF") {
    if (!e.repeat) {
      attackCycle = (attackCycle % 3) + 1;
      playAction(player, `attack${attackCycle}` as ActionKind);
    }
  }
});
window.addEventListener("keyup", (e) => keys.delete(e.code));
window.addEventListener("blur", () => keys.clear());

// ---------------- 车队轨迹（跟随） ----------------
const trail: THREE.Vector2[] = [];
for (let d = 0; d < 16; d += 0.1) {
  trail.push(new THREE.Vector2(playerStart.x - d, playerStart.y));
}

function sampleTrail(dist: number): THREE.Vector2 {
  let acc = 0;
  for (let i = 0; i < trail.length - 1; i++) {
    const seg = trail[i].distanceTo(trail[i + 1]);
    if (acc + seg >= dist) {
      const t = seg > 0 ? (dist - acc) / seg : 0;
      return trail[i].clone().lerp(trail[i + 1], t);
    }
    acc += seg;
  }
  return trail[trail.length - 1].clone();
}

function updateTrail(): void {
  if (trail[0].distanceTo(player.pos) > 0.12) {
    trail.unshift(player.pos.clone());
    if (trail.length > 260) trail.length = 260;
  }
}

// ---------------- 运动更新 ----------------
function updatePlayer(dt: number): void {
  const p = player;
  const kx =
    (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) -
    (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
  const kz =
    (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0) -
    (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0);

  if (kx !== 0 || kz !== 0) {
    p.target = null;
    const dir = new THREE.Vector2(kx, kz).normalize();
    p.facing = turnTowards(p.facing, Math.atan2(dir.y, dir.x), 1 - Math.exp(-10 * dt));
    p.speed += (p.maxSpeed - p.speed) * (1 - Math.exp(-8 * dt));
    p.pos.addScaledVector(dir, p.speed * dt);
    clampPos(p.pos);
  } else if (p.target) {
    const delta = p.target.clone().sub(p.pos);
    const dist = delta.length();
    if (dist < 0.12) {
      p.target = null;
      p.speed += (0 - p.speed) * (1 - Math.exp(-10 * dt));
    } else {
      const dir = delta.divideScalar(dist);
      p.facing = turnTowards(p.facing, Math.atan2(dir.y, dir.x), 1 - Math.exp(-9 * dt));
      const desired = Math.min(p.maxSpeed, dist * 2.2);
      p.speed += (desired - p.speed) * (1 - Math.exp(-6 * dt));
      p.pos.addScaledVector(dir, Math.min(p.speed * dt, dist));
      clampPos(p.pos);
    }
  } else {
    p.speed += (0 - p.speed) * (1 - Math.exp(-8 * dt));
  }
}

function updateFollower(e: VehicleEntity, dt: number): void {
  const goal = sampleTrail(e.trailDist);
  const dx = goal.x - e.pos.x;
  const dz = goal.y - e.pos.y;
  const dist = Math.hypot(dx, dz);
  const desired = dist > 0.08 ? Math.min(e.maxSpeed * 0.92, dist * 3.0) : 0;
  e.speed += (desired - e.speed) * (1 - Math.exp(-5 * dt));
  if (dist > 0.02) {
    const dirx = dx / dist;
    const dirz = dz / dist;
    const step = Math.min(e.speed * dt, dist);
    e.pos.x += dirx * step;
    e.pos.y += dirz * step;
    e.facing = turnTowards(e.facing, Math.atan2(dirz, dirx), 1 - Math.exp(-7 * dt));
  }
}

function syncVehicle(e: VehicleEntity, t: number): void {
  e.root.position.set(e.pos.x, 0, e.pos.y);
  e.body.rotation.y = FRONT_RAD - e.facing;
  e.body.position.y = e.speed > 0.3 ? Math.sin(t * 26 + e.pos.x * 2.1) * 0.012 : 0;
  e.moving = e.speed > 0.3;
}

const monsterRng = mulberry32(77);
function updateMonster(m: MonsterEntity, dt: number, t: number): void {
  const dx = m.target.x - m.pos.x;
  const dz = m.target.y - m.pos.y;
  const dist = Math.hypot(dx, dz);
  const moving = dist > 0.08;
  m.moving = moving;

  if (moving) {
    const dirx = dx / dist;
    const dirz = dz / dist;
    const step = Math.min(m.speed * dt, dist);
    m.pos.x += dirx * step;
    m.pos.y += dirz * step;
    m.facing = turnTowards(m.facing, Math.atan2(dirz, dirx), 1 - Math.exp(-8 * dt));
  } else {
    m.wait -= dt;
    if (m.wait <= 0) {
      const a = monsterRng() * Math.PI * 2;
      const r = 0.6 + monsterRng() * 2.2;
      m.target.set(
        THREE.MathUtils.clamp(m.home.x + Math.cos(a) * r, -BOUND_X, BOUND_X),
        THREE.MathUtils.clamp(m.home.y + Math.sin(a) * r, -BOUND_Z, BOUND_Z)
      );
      m.wait = 0.3 + monsterRng() * 1.2;
    }
  }

  const hop = moving
    ? Math.abs(Math.sin(t * 7 + m.phase)) * 0.08
    : Math.sin(t * 2.1 + m.phase) * 0.012;
  m.root.position.set(m.pos.x, 0, m.pos.y);
  m.body.rotation.y = FRONT_RAD - m.facing;
  m.body.position.y = hop;
}

function updateMarkers(dt: number): void {
  for (let i = markers.length - 1; i >= 0; i--) {
    const fx = markers[i];
    fx.age += dt;
    const k = fx.age / fx.life;
    if (k >= 1) {
      scene.remove(fx.mesh);
      fx.geo.dispose();
      fx.mat.dispose();
      markers.splice(i, 1);
    } else {
      const e = 1 - (1 - k) * (1 - k); // 先快后慢
      fx.mesh.scale.setScalar(fx.s0 + (fx.s1 - fx.s0) * e);
      fx.mat.opacity = (1 - k) * 0.95;
    }
  }
}

// ---------------- 动作系统：行走 / 跳跃 / 攻击①冲撞 ②跃砸 ③旋风斩 ----------------
const ACT_DUR: Record<Exclude<ActionKind, "idle">, number> = {
  walk: 2.4,
  jump: 0.85,
  attack1: 0.6,
  attack2: 0.95,
  attack3: 1.0,
};
type MovingEntity = { pos: THREE.Vector2; facing: number; target: THREE.Vector2 | null };

function playAction(ent: SlabParts, kind: ActionKind): void {
  if (kind === "idle") {
    ent.anim = { kind: "idle", t: 0, dur: 0, fired: 0 };
    return;
  }
  ent.anim = { kind, t: 0, dur: ACT_DUR[kind], fired: 0 };
  if (kind === "walk") {
    // 让实体朝当前朝向走一段：车辆主角/怪物各自的目标点，车队沿轨迹自动跟随
    const ae = ent as unknown as MovingEntity;
    if (ae.pos && typeof ae.facing === "number") {
      const d = 2.6 + ent.size * 0.8;
      const dest = new THREE.Vector2(
        ae.pos.x + Math.cos(ae.facing) * d,
        ae.pos.y + Math.sin(ae.facing) * d
      );
      clampPos(dest);
      ae.target = dest;
    }
  }
}

/** 触发动作：ent 为空时作用于全部实体 */
function triggerAction(kind: ActionKind, ent?: SlabParts): void {
  if (ent) {
    playAction(ent, kind);
    return;
  }
  for (const e of allEntities) playAction(e, kind);
}

function updateActions(dt: number): void {
  for (const ent of allEntities) {
    const a = ent.anim;
    if (a.kind !== "idle") {
      a.t += dt;
      const ae = ent as unknown as MovingEntity;
      const S = ent.size;
      const fx = Math.cos(ent.facing);
      const fz = Math.sin(ent.facing);
      if (a.kind === "attack1") {
        // 冲撞：0.16~0.34s 沿朝向前冲一小段
        if (a.t >= 0.16 && a.t < 0.34 && ae.pos) {
          const v = (S * 0.95) / 0.18;
          ae.pos.x += fx * v * dt;
          ae.pos.y += fz * v * dt;
          clampPos(ae.pos);
          ent.root.position.set(ae.pos.x, 0, ae.pos.y);
        }
        if (a.fired === 0 && a.t >= 0.16) {
          a.fired = 1;
          spawnFx(ae.pos.x + fx * S * 0.55, ae.pos.y + fz * S * 0.55, 0xffc46a, S * 0.55, S * 1.15, 0.32, -ent.facing, 0.95);
        }
      } else if (a.kind === "attack2") {
        // 跃砸：落地瞬间两圈冲击波
        if (a.fired === 0 && a.t >= 0.6) {
          a.fired = 1;
          spawnFx(ae.pos.x, ae.pos.y, 0xffe9a8, S * 0.25, S * 1.35, 0.45);
          spawnFx(ae.pos.x, ae.pos.y, 0xffb45a, S * 0.18, S * 0.95, 0.55);
        }
      } else if (a.kind === "attack3") {
        // 旋风斩：起手一圈冷色环，半程再补一圈暖色
        if (a.fired === 0 && a.t >= 0.04) {
          a.fired = 1;
          spawnFx(ae.pos.x, ae.pos.y, 0x9fd8ff, S * 0.35, S * 1.2, 0.5);
        } else if (a.fired === 1 && a.t >= 0.4) {
          a.fired = 2;
          spawnFx(ae.pos.x, ae.pos.y, 0xffe9a8, S * 0.3, S * 1.05, 0.45);
        }
      } else if (a.kind === "jump") {
        if (a.fired === 0 && a.t >= 0.64) {
          a.fired = 1;
          spawnFx(ae.pos.x, ae.pos.y, 0xd8c7a8, S * 0.22, S * 0.8, 0.35);
        }
      }
      if (a.t >= a.dur) ent.anim = { kind: "idle", t: 0, dur: 0, fired: 0 };
    } else if (ent.isMonster && !ent.moving) {
      // 怪物待机时自己随机做动作（不点按钮也有动作可看）；车辆不动时保持待机
      ent.autoTimer -= dt;
      if (ent.autoTimer <= 0) {
        ent.autoTimer = 2.2 + monsterRng() * 2.8;
        const pool: ActionKind[] = ["jump", "attack1", "attack2", "attack3"];
        playAction(ent, pool[Math.floor(monsterRng() * pool.length)]);
      }
    }
  }
}

// ---------------- UI：视角预设 / 开关 / 素材缩略图 / FPS ----------------
function setViewPreset(polar: number, dist: number): void {
  const off = camera.position.clone().sub(controls.target);
  const sph = new THREE.Spherical().setFromVector3(off);
  sph.phi = THREE.MathUtils.clamp(polar, controls.minPolarAngle, controls.maxPolarAngle);
  sph.radius = THREE.MathUtils.clamp(dist, controls.minDistance, controls.maxDistance);
  off.setFromSpherical(sph);
  camera.position.copy(controls.target).add(off);
  controls.update();
}

const viewPresets: Record<string, { polar: number; dist: number }> = {
  top: { polar: 0.1, dist: 21 },
  default: { polar: 0.62, dist: 18.5 },
  low: { polar: 1.08, dist: 15.5 },
};

const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("#controls-bar [data-view]"));
let activeViewKey = "default";
function syncViewButton(key: string): void {
  if (key === activeViewKey) return;
  activeViewKey = key;
  for (const b of viewButtons) b.classList.toggle("active", b.dataset.view === key);
}
for (const btn of viewButtons) {
  btn.addEventListener("click", () => {
    const key = btn.dataset.view ?? "default";
    const preset = viewPresets[key];
    if (!preset) return;
    setViewPreset(preset.polar, preset.dist);
    syncViewButton(key);
  });
}

// 动作按钮：作用于全部实体（每个实体都能行走 / 跳跃 / 三种攻击）
const actButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("#controls-bar [data-act]"));
for (const btn of actButtons) {
  btn.addEventListener("click", () => {
    const kind = btn.dataset.act as ActionKind | undefined;
    if (kind) triggerAction(kind);
  });
}

function applyEntityVisibility(): void {
  for (const ent of allEntities) {
    ent.pivot.visible = !voxelMode;
    ent.back.visible = thicknessOn;
    ent.flat.visible = voxelMode;
    if (ent.voxel) ent.voxel.visible = voxelMode;
  }
}

const _bbOff = new THREE.Vector3();
function updateBillboards(): void {
  _bbOff.copy(camera.position).sub(controls.target);
  const len = _bbOff.length();
  const phi = Math.acos(THREE.MathUtils.clamp(len > 0 ? _bbOff.y / len : 0, -1, 1));
  // 高亮当前所处的视角档位（拖拽/滚轮/调试切换后也保持一致）
  syncViewButton(phi <= 0.35 ? "top" : phi <= 0.85 ? "default" : "low");
  // 俯视拉远时按镜头距离放宽雾，避免高处往下看整幅画面被雾洗白；低角/默认距离下保持原区间
  fog.near = Math.max(16, len - 2);
  fog.far = Math.max(42, len * 2.2);
  // 每个实体：立牌绕 Y 朝向相机，倾角 = 相机相对该实体的极角（在任何视角都正对镜头，不被透视压扁）
  const now = simTime;
  for (const ent of allEntities) {
    const p = ent.root.position;
    const dx = camera.position.x - p.x;
    const dz = camera.position.z - p.z;
    const r = Math.hypot(dx, dz);
    const hop = ent.body.position.y;
    const beta = Math.atan2(r, Math.max(0.001, camera.position.y - (p.y + hop)));
    // 动作动画：缩放围绕脚底锚点（压扁/拉长自然），再叠加面内翻滚与绕 Y 旋转
    let yOff = 0;
    let sx = 1;
    let sy = 1;
    let roll = 0;
    let yawOff = 0;
    const S = ent.size;
    const a = ent.anim;
    const tt = a.t;
    if (a.kind === "jump") {
      if (tt < 0.14) {
        const w = Math.sin((tt / 0.14) * (Math.PI / 2));
        sy = 1 - 0.16 * w;
        sx = 1 + 0.1 * w;
      } else if (tt < 0.64) {
        const k = (tt - 0.14) / 0.5;
        yOff = S * 1.05 * 4 * k * (1 - k);
        sy = 1.06;
        sx = 0.97;
        roll = Math.sin(Math.PI * k) * 0.16;
      } else {
        const k = Math.min(1, (tt - 0.64) / 0.21);
        const w = Math.sin(Math.PI * k);
        sy = 1 - 0.2 * w;
        sx = 1 + 0.12 * w;
      }
    } else if (a.kind === "attack1") {
      if (tt < 0.16) {
        const w = Math.sin((tt / 0.16) * (Math.PI / 2));
        sy = 1 - 0.14 * w;
        sx = 1 + 0.12 * w;
        roll = -0.16 * w;
      } else if (tt < 0.34) {
        const k = (tt - 0.16) / 0.18;
        sy = 1.08;
        sx = 0.95;
        roll = 0.2;
        yOff = S * 0.08 * Math.sin(Math.PI * k);
      } else {
        const k = Math.min(1, (tt - 0.34) / 0.26);
        const e = 1 - k;
        roll = 0.2 * e * e;
      }
    } else if (a.kind === "attack2") {
      if (tt < 0.16) {
        const w = Math.sin((tt / 0.16) * (Math.PI / 2));
        sy = 1 - 0.2 * w;
        sx = 1 + 0.14 * w;
      } else if (tt < 0.6) {
        const k = (tt - 0.16) / 0.44;
        yOff = S * 1.5 * 4 * k * (1 - k);
        sy = 1.1;
        sx = 0.95;
      } else {
        const k = Math.min(1, (tt - 0.6) / 0.35);
        const w = Math.sin(Math.PI * k);
        sy = 1 - 0.26 * w;
        sx = 1 + 0.16 * w;
      }
    } else if (a.kind === "attack3") {
      const k = Math.min(1, tt / 0.9);
      const e = k * k * (3 - 2 * k);
      yawOff = Math.PI * 4 * e; // 旋风斩：绕竖轴两整圈
      yOff = S * 0.14 * Math.sin(Math.PI * Math.min(1, tt / 1.0));
      if (tt < 0.9) {
        sy = 1.05;
        sx = 1.05;
      }
      roll = Math.sin(tt * 18) * 0.05 * (1 - k);
    }
    if (ent.moving && (a.kind === "idle" || a.kind === "walk")) {
      // 行走循环：上下颠 + 左右摇
      const w = now * 9 + ent.animPhase;
      yOff += Math.abs(Math.sin(w)) * 0.035 * S;
      roll += Math.sin(w) * 0.055;
    }
    ent.pivot.position.y = hop + yOff;
    ent.pivot.rotation.y = Math.atan2(dx, dz) + yawOff;
    ent.pivot.scale.set(sx, sy, 1);
    ent.spin.rotation.z = roll;
    ent.tilt.rotation.x = -Math.PI / 2 + beta;
    // 背面：镜头绕到实体行进方向背后时，不再显示同一张正面图 —— 水平镜像 + 压暗，
    // 带滞回（±0.12）避免实体朝向在正侧面附近时来回翻面
    const cn = r > 0.0001 ? (Math.cos(ent.facing) * dx + Math.sin(ent.facing) * dz) / r : 0;
    if (!ent.backSide && cn < -0.12) ent.backSide = true;
    else if (ent.backSide && cn > 0.12) ent.backSide = false;
    const sxFlip = ent.backSide ? -1 : 1;
    ent.face.scale.x = sxFlip;
    ent.back.scale.x = sxFlip;
    (ent.face.material as THREE.MeshBasicMaterial).color.setHex(ent.backSide ? 0xa99b8a : 0xffffff);
    // 阴影跟随立牌中心落地的位置（立牌底边钉在实体点上，中心沿远离相机方向偏移）；离地越高影子越小
    const d = (ent.bottomFrac - 0.5) * S * Math.cos(beta);
    const inv = 1 / (r || 1);
    ent.shadow.position.set(-dx * inv * d + 0.13 * S, 0.02, -dz * inv * d - 0.1 * S);
    const shk = 1 / (1 + yOff * 0.8);
    ent.shadow.scale.set(shk, shk, 1);
  }
}

const thicknessInput = document.getElementById("toggle-thickness") as HTMLInputElement | null;
thicknessInput?.addEventListener("change", () => {
  thicknessOn = thicknessInput.checked;
  applyEntityVisibility();
});

const voxelInput = document.getElementById("toggle-voxel") as HTMLInputElement | null;
voxelInput?.addEventListener("change", () => {
  voxelMode = voxelInput.checked;
  applyEntityVisibility();
});

const propsInput = document.getElementById("toggle-props") as HTMLInputElement | null;
propsInput?.addEventListener("change", () => {
  propGroup.visible = propsInput.checked;
});

const sourceList = document.getElementById("source-list");
if (sourceList) {
  const sources: { name: string; url: string; wide?: boolean }[] = [
    { name: "jeep", url: jeepUrl },
    { name: "pickup", url: pickupUrl },
    { name: "bus", url: busUrl },
    { name: "motorbike", url: motorbikeUrl },
    { name: "mob_zhuoshi", url: mobZhuoshiUrl },
    { name: "mob_xugou", url: mobXugouUrl },
    { name: "mob_shiwen", url: mobShiwenUrl },
    { name: "mob_luxian", url: mobLuxianUrl },
    { name: "路段地图 (wasteland)", url: mapUrl, wide: true },
  ];
  for (const s of sources) {
    const fig = document.createElement("figure");
    if (s.wide) fig.className = "wide";
    const img = document.createElement("img");
    img.src = s.url;
    img.alt = s.name;
    const cap = document.createElement("figcaption");
    cap.textContent = s.name;
    fig.append(img, cap);
    sourceList.appendChild(fig);
  }
}

const fpsEl = document.getElementById("fps");
let fpsFrames = 0;
let fpsAcc = 0;

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------------- 主循环 ----------------
const clock = new THREE.Clock();
const tmpFocus = new THREE.Vector3();
let simTime = 0; // 仿真时间（advance() 确定性步进时也会前进，动作/行走循环靠它）

function stepSimulation(dt: number): void {
  simTime += dt;
  const t = simTime;

  updatePlayer(dt);
  updateTrail();
  for (const f of followers) updateFollower(f, dt);

  for (const v of [player, ...followers]) syncVehicle(v, t);
  for (const m of monsters) updateMonster(m, dt, t);
  updateActions(dt);
  updateMarkers(dt);

  // 镜头平滑跟随主角（保持用户当前的环绕角度/距离）
  tmpFocus.set(player.pos.x, 0.3, player.pos.y);
  const k = 1 - Math.exp(-4.2 * dt);
  const shift = tmpFocus.sub(controls.target).multiplyScalar(k);
  controls.target.add(shift);
  camera.position.add(shift);
}

function animate(): void {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  stepSimulation(dt);

  controls.update();
  updateBillboards();
  renderer.render(scene, camera);

  fpsFrames++;
  fpsAcc += dt;
  if (fpsAcc >= 0.5 && fpsEl) {
    fpsEl.textContent = `${Math.round(fpsFrames / fpsAcc)} fps · ${allEntities.length} 个单图实体 · 生成成本 ¥0`;
    fpsFrames = 0;
    fpsAcc = 0;
  }
}
animate();

// 调试钩子：后台标签页下 rAF 会被浏览器节流，用确定性步进做交互验证
(window as unknown as { __convoy3d: unknown }).__convoy3d = {
  advance(seconds: number, steps = 60): void {
    const step = seconds / steps;
    for (let i = 0; i < steps; i++) stepSimulation(step);
    controls.update();
    updateBillboards();
    renderer.render(scene, camera);
  },
  press(code: string, down: boolean): void {
    if (down) keys.add(code);
    else keys.delete(code);
  },
  clickGround(x: number, z: number): void {
    const dest = new THREE.Vector2(x, z);
    clampPos(dest);
    player.target = dest;
    spawnRing(dest);
  },
  view(polar: number, dist: number): void {
    setViewPreset(polar, dist);
  },
  act(kind: ActionKind, index?: number): void {
    if (index !== undefined && allEntities[index]) playAction(allEntities[index], kind);
    else triggerAction(kind);
  },
  debug(): unknown {
    return allEntities.map((e) => ({
      voxel: e.voxel
        ? {
            visible: e.voxel.visible,
            verts: e.voxel.geometry.attributes.position?.count ?? 0,
            idx: e.voxel.geometry.index?.count ?? 0,
            color: !!e.voxel.geometry.attributes.color,
          }
        : null,
      pivotVisible: e.pivot.visible,
      backVisible: e.back.visible,
      backSide: e.backSide,
      bottomFrac: +e.bottomFrac.toFixed(3),
      leanDeg: +((e.tilt.rotation.x + Math.PI / 2) * 180 / Math.PI).toFixed(1),
      action: e.anim.kind,
      actionT: +e.anim.t.toFixed(2),
      moving: e.moving,
      yOff: +e.pivot.position.y.toFixed(3),
      scaleY: +e.pivot.scale.y.toFixed(3),
    }));
  },
  state(): {
    player: { x: number; z: number; facing: number; speed: number };
    followers: { x: number; z: number }[];
    monsters: { x: number; z: number }[];
  } {
    return {
      player: { x: player.pos.x, z: player.pos.y, facing: player.facing, speed: player.speed },
      followers: followers.map((f) => ({ x: f.pos.x, z: f.pos.y })),
      monsters: monsters.map((m) => ({ x: m.pos.x, z: m.pos.y })),
    };
  },
};
