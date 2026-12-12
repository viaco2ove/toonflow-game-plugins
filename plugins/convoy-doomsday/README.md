# 末日车队 (Convoy Doomsday)

> 末世公路生存 RPG 插件 · Toonflow Plugin v0.1.0（M0 骨架，从 toonflow-field-survival 复制裁剪而来）

## 快速开始

1. 将本插件目录打包为 `.tpg`（zip 格式）
2. 在 Toonflow 管理界面 → 插件管理 → 上传安装
3. 在聊天界面输入 `#末日车队` 或点击侧边栏按钮

## 插件结构

```
convoy-doomsday/
├── manifest.json          # 插件元数据（id: com.toonflow.convoy-doomsday）
├── entry.ts / entry.js    # 前端入口（选择面板 + 事件总线，ts 源码 / esbuild 产物）
├── entry.py               # 后端入口（路段编排、事件结算、奖励回写）
├── vue/                   # Vue 3 + Vite 工程（UI 源码，复制自 field-survival）
|   └──public              # 兜底（默认）地图集
├── ui/                    # 构建产物，不上传git
├── ui.tbg                 # 默认设定包（模板池 / 图鉴，待按方案 §7 改造）
├── locales/zh-CN.json
└── README.md
```

## 当前状态（M0）

- 工程骨架、构建配置、宿主通信桥、战斗结算链已从 field-survival 继承。
- 身份信息已改名：id / 名称 / 命令 / 横幅尺寸（960×540 横版）。
- **待裁剪**：迷宫大地图、锻造炼金、波次刷怪等与公路车队无关的系统（见设计文档里程碑）。
- **待新增**：路段轴 + 双向滑动窗口、载具状态机、车队编成、模板池拼装链路。

## 设计文档

- `md/curr_design/convoy-doomsday/design.convoy-doomsday.md` — 完整方案
- `md/curr_design/convoy-doomsday/references.md` — 参考成品与开源项目对照

## 打包命令

```bash
cd toonflow-game-plugins/plugins/convoy-doomsday
zip -r ../convoy-doomsday-0.1.0.tpg .
```

## 备注

- 源码中残留的 `field-survival-*` 后端 agent 名、`[field-survival]` 日志前缀、dev 故事数据路径，
  属于待裁剪/待对齐项，不影响骨架；后端对应 agent 落地前不要改 agent 调用名。
