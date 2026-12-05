"""
convoy_terrain —— 末日车队「路段地形图」查看器后端（功能分层：地形路段编辑器专属业务）

地图集 maps/terrain/ 子目录下的 terrain-list.json + terrain.<id>.json 不是 Tiled 地图，而是给
「地形生成 agent」的说明书（调色板 gid / 可走带描述 / 硬性规则）。本包把它们变成可在
编辑器里查看的地形图，走与游戏内完全相同的两条链路：

  terrain_ref.py   读地形清单；按路段 meta 命中参考地形（= convoySegment.ts loadTerrainRef）
  meta.py          复用插件后端的 convoy_window / convoy_segment，离线拼出「游戏同款」路段 meta
  assembler.py     esbuild + Node 直跑游戏内 segmentMap.ts（确定性兜底拼装，逐格一致）
  agent.py         调地形 agent（同 PROMPT_CONVOY_TERRAIN / 同 RLE 校验 / 同图层合并）
  routes.py        FastAPI 路由（/api/convoy-terrain/*）
"""
