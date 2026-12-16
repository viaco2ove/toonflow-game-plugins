---
name: browser-skill-canvas
description: 用 browser-skill（bsk CLI）驱动浏览器里的 canvas 游戏/应用做实机验证：注入调试句柄、hidden 标签页冻结应对、模拟按键真实行走、手动渲染一帧、像素级取证、canvas 导出 PNG 截图。当需要在 hidden 标签页验证 canvas 画面、对游戏内 UI/指示器截图留证、驱动角色真实行走测试、或 canvas 截图全黑需要取证时使用。本文件是项目内指针，实体内容在 .workbuddy-ai/skills/browser-skill-canvas。
location: user
agent_created: true
tags:
  - browser-skill-canvas
---

[browser-skill-canvas](../../../.workbuddy-ai/skills/browser-skill-canvas)

> 相对路径以本 SKILL.md 所在目录为基准：`<项目根>/.workbuddy/skills/browser-skill-canvas` → 上三级到项目根 → `.workbuddy-ai/skills/browser-skill-canvas`。
> 若环境会解析符号链接（.workbuddy / .workbuddy-ai 均为指向 .aispace/ 的软链），请直接用绝对路径：
> `D:\Users\viaco\tools\Toonflow-game\toonflow-game-plugins\.workbuddy-ai\skills\browser-skill-canvas`

使用例子
- /browser-skill-canvas  在 5175 宿主里验证野外生存插件的传送门：注入调试句柄，走到门口截图留证
- /browser-skill-canvas  截图全黑，按技能里的隐藏标签页流程处理并导出 canvas PNG
- /browser-skill-canvas  用 bsk 模拟按键让角色往后走一段，导出两帧做像素对比
- /browser-skill-canvas  检查宿主 state 和前端 state 是否一致（双读取证）
