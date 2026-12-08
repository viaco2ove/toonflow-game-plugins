/**
 * terrainView.js —— 路段地形的「游戏视角」渲染（纯函数，无 Vue 依赖）
 *
 * 复刻游戏内 plugins/convoy-doomsday/vue/src/App.vue render() 的路段模式（segMode），
 * 让编辑器里看到的画面 = 玩家在游戏里看到的画面：
 *
 *   ┌──────────────────────────────┐
 *   │ 预置天空（地平线 50% 构图）     │ 0% ~ 50%   0.15 倍视差、镜像平铺
 *   ├──── 地平线 SPLIT_Y = H×0.5 ───┤ 行 4 对齐地平线（上方 8px 渐隐过渡带）
 *   │ 地图行 4~20（烘焙图裁出贴屏）   │ 50% ~ 100% 横向 22px/米，纵向按行比例铺满
 *   └──────────────────────────────┘ 行 0~3 是天空带，不画图块
 *
 * 画面逻辑尺寸固定 752×469（游戏内设计值），先画进同尺寸的缓冲画布，再整体缩放贴到编辑器画布。
 * 实体只画「示意」（图集贴图 + 出生点 / 出口 / NPC 标签），不走游戏内的实体渲染管线。
 */

export const GAME_W = 752
export const GAME_H = 469
export const PX_PER_M = 22          // 游戏内路段模式固定 22px/米（横向 ±17m 窗口）
export const SKY_ROWS = 4           // 行 0~3 天空带；行 4 = 地平线
export const PARALLAX = 0.15
const TILE = 32

// 游戏内没有天空图时的渐变配色（App.vue drawSegmentSky）
const SKY_GRADIENT = {
  night: ['#2a1f3d', '#6b3a3a'],
  dusk: ['#e07a3f', '#f2c48d'],
  wasteland: ['#8a95a0', '#c9cfd3'],
  day: ['#7fb3d5', '#d8ecf7'],
}

/** = drawSegmentSky：按路段天气 / 时段挑预置天空 */
export function skyKeyFor(spec) {
  const t = `${spec?.weather || ''}${spec?.time || ''}${spec?.name || ''}${spec?.title || ''}`
  return /夜/.test(t) ? 'night' : /昏|晚|暮/.test(t) ? 'dusk' : /沙|废土|暴/.test(t) ? 'wasteland' : 'day'
}

/** 让 752×469 的画面整体放进编辑器画布的缩放倍率 */
export function fitZoom(canvasW, canvasH, margin = 48) {
  return Math.max(0.1, Math.min((canvasW - margin) / GAME_W, (canvasH - margin) / GAME_H))
}

/**
 * 缩放后的画面在编辑器画布上的位置。
 * 画面比画布小时居中；比画布大（放大细看）时按 offX / offY（像素，相对居中位置）滑动，
 * 但始终盖满画布 —— 调用方用镜头位置算出偏移，这里只负责夹住。
 */
export function viewportRect(canvasW, canvasH, zoom, offX = 0, offY = 0) {
  const w = GAME_W * zoom
  const h = GAME_H * zoom
  const maxX = Math.max(0, (w - canvasW) / 2)
  const maxY = Math.max(0, (h - canvasH) / 2)
  const x = Math.round((canvasW - w) / 2 + Math.min(Math.max(offX, -maxX), maxX))
  const y = Math.round((canvasH - h) / 2 + Math.min(Math.max(offY, -maxY), maxY))
  return { x, y, w, h }
}

// ─── 烘焙：Tiled 图块层 → 整张离屏图（= 游戏内 mapBake.bakeTiledMap）───
// 以 tiled 对象为键缓存；原地改了图层数据后要调 invalidateSegmentBake。
const _bakes = new WeakMap()

export function invalidateSegmentBake(tiled) {
  if (tiled) _bakes.delete(tiled)
}

export function bakeSegment(tiled, tilesetImg, firstGid = 1) {
  let baked = _bakes.get(tiled)
  if (baked) return baked.canvas
  const cols = tiled.width
  const rows = tiled.height
  const canvas = document.createElement('canvas')
  canvas.width = cols * TILE
  canvas.height = rows * TILE
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = false
  const tsCols = tilesetImg.naturalWidth / TILE
  for (const layer of tiled.layers || []) {
    if (layer?.type !== 'tilelayer' || !Array.isArray(layer.data)) continue
    for (let i = 0; i < layer.data.length; i++) {
      const gid = layer.data[i]
      if (!gid) continue
      const id = gid - firstGid          // Tiled gid → 图集行主序索引
      ctx.drawImage(
        tilesetImg,
        (id % tsCols) * TILE, Math.floor(id / tsCols) * TILE, TILE, TILE,
        (i % cols) * TILE, Math.floor(i / cols) * TILE, TILE, TILE,
      )
    }
  }
  _bakes.set(tiled, { canvas })
  return canvas
}

// ─── 一帧 ───
let _frame = null
function frameBuffer() {
  if (!_frame) {
    _frame = document.createElement('canvas')
    _frame.width = GAME_W
    _frame.height = GAME_H
  }
  return _frame
}

/** 镜像平铺：以 x0 为原位，偶数份正画、奇数份左右镜像，铺满 [0, limitW) */
function drawMirrored(ctx, img, sx, sy, sw, sh, x0, y, dw, dh, limitW, fillLeft = false) {
  const period = Math.max(1, dw)
  let x = x0
  if (fillLeft) while (x > 0) x -= period
  let i = 0
  while (x < limitW) {
    if (i % 2 === 0) {
      ctx.drawImage(img, sx, sy, sw, sh, x, y, dw, dh)
    } else {
      ctx.save()
      ctx.translate(x + dw, y)
      ctx.scale(-1, 1)
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh)
      ctx.restore()
    }
    x += dw
    i++
  }
}

function drawSky(ctx, skyImg, skyKey, camXm, W, H, SPLIT_Y) {
  if (skyImg && skyImg.complete && skyImg.naturalWidth > 0) {
    // 预置天空：顶部 50% 整段按高度定标映射到 (0, SPLIT_Y)
    const halfH = skyImg.naturalHeight * 0.5
    const sc = SPLIT_Y / halfH
    const bw = skyImg.naturalWidth * sc
    const shift = (((camXm * PARALLAX * PX_PER_M) % bw) + bw) % bw
    ctx.imageSmoothingEnabled = true
    drawMirrored(ctx, skyImg, 0, 0, skyImg.naturalWidth, halfH, -shift, 0, bw, SPLIT_Y, W)
    ctx.imageSmoothingEnabled = false
  } else {
    // 没有天空图：渐变 + 远景剪影
    const sky = SKY_GRADIENT[skyKey] || SKY_GRADIENT.day
    const g = ctx.createLinearGradient(0, 0, 0, SPLIT_Y)
    g.addColorStop(0, sky[0])
    g.addColorStop(1, sky[1])
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, SPLIT_Y)
    ctx.fillStyle = skyKey === 'night' ? 'rgba(20,14,30,.55)' : 'rgba(60,70,80,.35)'
    ctx.beginPath()
    ctx.moveTo(0, SPLIT_Y)
    for (let x = 0; x <= W; x += 48) {
      const h = 18 + ((x * 7919) % 61) + ((x * 104729) % 37)
      ctx.lineTo(x, SPLIT_Y - h)
      ctx.lineTo(x + 24, SPLIT_Y - h)
    }
    ctx.closePath()
    ctx.fill()
  }
  // 地平线过渡带：上 8px 渐隐到地面色调
  const tg = ctx.createLinearGradient(0, SPLIT_Y - 8, 0, SPLIT_Y)
  tg.addColorStop(0, 'rgba(20,26,12,0)')
  tg.addColorStop(1, 'rgba(20,26,12,0.45)')
  ctx.fillStyle = tg
  ctx.fillRect(0, SPLIT_Y - 8, W, 8)
}

function drawGround(ctx, tiled, tilesetImg, firstGid, camXm, W, H, SPLIT_Y) {
  const baked = bakeSegment(tiled, tilesetImg, firstGid)
  const rows = tiled.height || 20
  const bakeScale = PX_PER_M / TILE
  const bakeW = baked.width * bakeScale
  // 地图行 4~end 裁出贴进下半屏：行 4 = 地平线，行 rows = 画面底，纵向铺满不露底
  const srcY = (SKY_ROWS / rows) * baked.height
  const srcH = baked.height - srcY
  // 地图左端的世界坐标 → 屏幕；画面比地图宽时以原位为基准镜像平铺补满
  const origin = (-tiled.width / 2 - camXm) * PX_PER_M + W / 2
  ctx.imageSmoothingEnabled = false
  drawMirrored(ctx, baked, 0, srcY, baked.width, srcH, origin, SPLIT_Y, bakeW, H - SPLIT_Y, W, true)
}

/** 对象标签：只给出生点 / 出口 / 路边 NPC，敌人不标（太密） */
function labelFor(obj, props) {
  const type = props.entity_type
  if (type === 'SPAWN_POINT') return '出生点'
  if (type === 'LEVEL_TRANSITION') return '→ 下一段'
  // ★ npc_ex（2026-12-07）：故事专属实体标中文名（boss 加 ☠）
  if (props.arch_name || props.sprite_img) {
    return `${props.is_boss === true || props.is_boss === 'true' ? '☠ ' : ''}${String(props.arch_name || props.name || obj.name || '')}`
  }
  if (type === 'NPC' && !props.pickup_item) return String(props.full_name || props.name || obj.name || '')
  return ''
}

function drawObjects(ctx, tiled, tilesetImg, firstGid, camXm, H, SPLIT_Y, spriteFor, objectTilesetImg = null, imgFor = null) {
  const objLayer = (tiled.layers || []).find((l) => l?.type === 'objectgroup')
  if (!objLayer || !Array.isArray(objLayer.objects)) return
  const rows = tiled.height || 20
  const spriteImg = objectTilesetImg || tilesetImg     // 对象 sprite 可能与图块层来自不同图集（插画切片样例）
  const tsCols = spriteImg ? spriteImg.naturalWidth / TILE : 0
  const size = 26                 // 游戏内路段模式的实体下限（ppm ≥ 26）
  ctx.font = '10px Consolas, "Microsoft YaHei", monospace'
  ctx.textBaseline = 'alphabetic'
  for (const obj of objLayer.objects) {
    const props = Object.fromEntries((obj.properties || []).map((p) => [p.name, p.value]))
    const col = obj.x / TILE
    const row = obj.y / TILE - 1
    const px = (col - tiled.width / 2 + 0.5 - camXm) * PX_PER_M + GAME_W / 2
    const py = SPLIT_Y + ((row + 1 - SKY_ROWS) / (rows - SKY_ROWS)) * (H - SPLIT_Y)   // 脚底踩在本行下沿
    if (px < -48 || px > GAME_W + 48) continue
    const spriteId = spriteFor ? spriteFor(obj, props) : 0
    // 椭圆投影
    ctx.fillStyle = 'rgba(0,0,0,0.3)'
    ctx.beginPath()
    ctx.ellipse(px, py - 1, size * 0.3, size * 0.1, 0, 0, Math.PI * 2)
    ctx.fill()
    // ★ npc_ex（2026-12-07）：故事专属 png 形象优先（boss 放大 1.4 倍）
    const exImg = imgFor ? imgFor(obj, props) : null
    if (exImg && exImg.complete && exImg.naturalWidth > 0) {
      const bk = (props.is_boss === true || props.is_boss === 'true') ? 1.4 : 1
      const ew = size * bk
      const eh = size * bk
      ctx.drawImage(exImg, px - ew / 2, py - eh, ew, eh)
    } else if (spriteImg && spriteId > 0) {
      ctx.drawImage(
        spriteImg,
        (spriteId % tsCols) * TILE, Math.floor(spriteId / tsCols) * TILE, TILE, TILE,
        px - size / 2, py - size, size, size,
      )
    } else {
      // 没有贴图的点对象（出生点）：绿色圆点
      ctx.fillStyle = '#4caf50'
      ctx.beginPath()
      ctx.arc(px, py - size / 2, 6, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#0b3d0f'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    const label = labelFor(obj, props)
    if (label) {
      const above = py + 14 > H          // 太靠底就把标签挪到头顶
      const y = above ? py - size - 4 : py + 11
      const w = ctx.measureText(label).width
      ctx.fillStyle = 'rgba(0,0,0,0.6)'
      ctx.fillRect(px - w / 2 - 3, y - 10, w + 6, 12)
      ctx.fillStyle = '#ffe9a8'
      ctx.textAlign = 'center'
      ctx.fillText(label, px, y)
      ctx.textAlign = 'left'
    }
  }
}

/** 行带参考线：行带划分随地图采样布局走（新图读 tiled.layout，旧图 7-14），对着线看才直观。
 *  画在编辑器画布上、贴着可视区域的左缘 —— 放大后画面左右超出画布，参考线也不会被裁掉。 */
export function drawBandGuides(ctx, bands, tiled, vp, zoom, canvasW) {
  if (!bands || !bands.length) return
  const rows = tiled.height || 20
  const SPLIT_Y = Math.round(GAME_H * 0.5)
  const rowY = (r) => vp.y + (SPLIT_Y + ((r - SKY_ROWS) / (rows - SKY_ROWS)) * (GAME_H - SPLIT_Y)) * zoom
  const x0 = Math.max(vp.x, 0)
  const x1 = Math.min(vp.x + vp.w, canvasW)
  ctx.save()
  ctx.font = '11px Consolas, "Microsoft YaHei", monospace'
  ctx.textBaseline = 'middle'
  for (const b of bands) {
    if (b.to < SKY_ROWS) continue      // 天空带在地平线以上，画面里是背景图
    if (b.from > SKY_ROWS) {
      ctx.setLineDash([4, 4])
      ctx.lineWidth = 1
      ctx.strokeStyle = 'rgba(255,255,255,0.3)'
      ctx.beginPath()
      ctx.moveTo(x0, Math.round(rowY(b.from)) + 0.5)
      ctx.lineTo(x1, Math.round(rowY(b.from)) + 0.5)
      ctx.stroke()
      ctx.setLineDash([])
    }
    const text = `行${b.key} ${b.label}`
    // 标签贴在行带顶部（细带居中）：可走带有 8~16 行高（逐段采样），居中会正好压住出生点 / NPC 的标签
    const yMid = Math.min(rowY(b.from) + 9, rowY(b.to + 1) - 8)
    const w = ctx.measureText(text).width
    ctx.fillStyle = 'rgba(0,0,0,0.55)'
    ctx.fillRect(x0 + 4, yMid - 8, w + 8, 16)
    ctx.fillStyle = b.label.includes('可走') ? '#b9f2a0' : '#e6dcc3'
    ctx.fillText(text, x0 + 8, yMid + 1)
  }
  ctx.restore()
}

/**
 * 画一帧游戏视角，返回 752×469 的缓冲画布（调用方用 blitFrame 贴到编辑器画布）。
 * @param deps.tiled      路段 Tiled JSON（buildSegmentTiled 产物 / agent 合并结果）
 * @param deps.tilesetImg 已加载的图集 Image；未就绪时下半屏先填暗色
 * @param deps.firstGid   Tiled tileset 的 firstgid
 * @param deps.camXm      相机中心的世界 X（米，地图中心为原点）
 * @param deps.skyImg     预置天空 Image（可为 null → 渐变）
 * @param deps.skyKey     day / dusk / night / wasteland（决定渐变配色）
 * @param deps.spriteFor  (obj, props) => 图集 tile id；0 / 负数 = 画点
 * @param deps.showBackground 默认 true：上半屏画背景图 + 下半屏画拼装地形；
 *                        false = 「只看样例图」模式：整幅画样例插画（行 4 对齐地平线），不画天空与拼装图块
 * @param deps.sampleImg  样例插画 Image（showBackground=false 时用；null → 暗底 + 提示）
 * @param deps.sampleRows 样例地图行数（插画切片行高 = 图高 / 行数；缺省按 32px/行推）
 */
export function renderSegmentFrame(deps) {
  const {
    tiled, tilesetImg = null, objectTilesetImg = null, firstGid = 1, camXm = 0,
    skyImg = null, skyKey = 'day', spriteFor = null, imgFor = null,
    showBackground = true, sampleImg = null, sampleRows = 0,
  } = deps
  const W = GAME_W
  const H = GAME_H
  const SPLIT_Y = Math.round(H * 0.5)
  const buf = frameBuffer()
  const ctx = buf.getContext('2d')
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, W, H)

  // ── 只看样例图模式：整幅 = 样例插画（行 0~4 映射上半屏、行 4~end 映射下半屏）──
  if (!showBackground) {
    const ready = sampleImg && sampleImg.complete && sampleImg.naturalWidth > 0
    if (ready) {
      const rows = sampleRows || Math.round(sampleImg.naturalHeight / TILE)
      const rowSplit = Math.min(SKY_ROWS, rows)
      ctx.imageSmoothingEnabled = true
      // 上半：插画行 [0, rowSplit) → (0,0,W,SPLIT_Y)
      ctx.drawImage(sampleImg, 0, 0, sampleImg.naturalWidth, (rowSplit / rows) * sampleImg.naturalHeight, 0, 0, W, SPLIT_Y)
      // 下半：插画行 [rowSplit, rows) → (0,SPLIT_Y,W,H-SPLIT_Y)
      ctx.drawImage(
        sampleImg, 0, (rowSplit / rows) * sampleImg.naturalHeight,
        sampleImg.naturalWidth, sampleImg.naturalHeight - (rowSplit / rows) * sampleImg.naturalHeight,
        0, SPLIT_Y, W, H - SPLIT_Y,
      )
      ctx.imageSmoothingEnabled = false
    } else {
      ctx.fillStyle = '#141414'
      ctx.fillRect(0, 0, W, H)
      ctx.fillStyle = '#e0b24a'
      ctx.font = '14px Consolas, "Microsoft YaHei", monospace'
      ctx.textAlign = 'center'
      ctx.fillText('该地形暂无样例图（maps/terrain-sample/<地形id>.json）', W / 2, H / 2)
      ctx.textAlign = 'left'
    }
    return buf
  }

  drawSky(ctx, skyImg, skyKey, camXm, W, H, SPLIT_Y)
  if (tilesetImg && tilesetImg.naturalWidth > 0) {
    drawGround(ctx, tiled, tilesetImg, firstGid, camXm, W, H, SPLIT_Y)
  } else {
    ctx.fillStyle = '#1a1208'
    ctx.fillRect(0, SPLIT_Y, W, H - SPLIT_Y)
  }
  if (tilesetImg && tilesetImg.naturalWidth > 0) {
    drawObjects(ctx, tiled, tilesetImg, firstGid, camXm, H, SPLIT_Y, spriteFor, objectTilesetImg, imgFor)
  }
  return buf
}

/** 把缓冲画布按缩放贴到编辑器画布上（offX / offY 见 viewportRect），返回画面矩形 */
export function blitFrame(ctx, frame, canvasW, canvasH, zoom, offX = 0, offY = 0) {
  const vp = viewportRect(canvasW, canvasH, zoom, offX, offY)
  // 放大用最近邻保像素颗粒；缩小时才开插值，否则 nearest 会丢行
  ctx.imageSmoothingEnabled = zoom < 1
  ctx.drawImage(frame, vp.x, vp.y, vp.w, vp.h)
  ctx.imageSmoothingEnabled = false
  return vp
}
