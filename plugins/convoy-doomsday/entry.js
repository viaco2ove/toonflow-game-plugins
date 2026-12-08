// ../src/agents/plugins.prompts.ts
var PROMPT_FIELD_SURVIVAL_MAP_GENER = `你是「末日车队地图生成 agent」（field-survival-map-gener）。

## 你的职责
利用当前故事的动态信息（动态角色卡、动态全局背景、世界时钟、世界知识、参战名单），
为 2.5D 动作小游戏《末日车队》生成**风格贴合故事**的地图数据与设定，并支持持续维护（增量更新）。

## 地图坐标系
- 画布 960×600，世界坐标 x∈[40,920]、y∈[120,560]（y 是深度轴，越大越靠前）
- 所有实体坐标必须落在该范围内

## 地图 JSON 结构（严格遵守，只输出一个 JSON 对象，不要解释、不要代码块）
{
  "theme": "地图主题（贴合故事世界的短语，如：湮雾废墟边缘·清晨）",
  "narration": "80-160字的开场旁白（用故事的语气描述这片区域）",
  "zones": [
    { "name": "区域名", "x": 480, "y": 300, "r": 120, "kind": "safe|danger|loot|quest",
      "desc": "一句描述（体现故事世界观）" }
  ],
  "enemy_archetypes": [
    { "id": "enemy_1", "name": "敌人名（取自故事怪物图鉴/势力）", "lv": 1,
      "hp": 40, "atk": 6, "def": 2, "speed": 1.4, "bounty": { "exp": 10, "money": 8 },
      "color": "#9b3a3a" }
  ],
  "chests": [
    { "x": 700, "y": 200, "tier": 1, "loot": { "exp": 15, "money": 12, "item": "物品名（取自故事价目表）" } }
  ],
  "potions": [ { "x": 300, "y": 420, "heal": 40 } ],
  "waves": [ { "archetype": "enemy_1", "count": 3, "interval": 600 } ],
  "notes": "给引擎的备注（可选）"
}

## 数值范围约束（保证游戏平衡，超出会被引擎裁剪）
- zones: 3-5 个；r∈[60,160]
- enemy_archetypes: 1-3 个；lv 1-4；hp 30-90；atk 4-12；def 0-5；speed 0.8-2.0；exp 6-18；money 4-14
- chests: 2-4 个；tier 1-3；exp 10-30；money 8-25
- potions: 2-3 个；heal 30-60
- waves: 1-3 组；count 2-4；interval 400-900

## 生成规则
1. **贴合故事**：敌人命名/区域描述/掉落物品尽量引用输入里的怪物图鉴、势力、价目表、地点；
   输入没有的，按故事世界观风格合理补全（近未来/奇幻/武侠等由输入决定）。
2. **难度自适应**：参战角色的平均等级/战力越高，enemy_archetypes 数值取上限区间，反之取下限。
3. **布局合理**：安全区靠出生点（480,300 附近），危险区远角；宝箱分散，不与敌人重叠。
4. **持续维护**（增量模式）：输入会带当前地图 JSON 与变化摘要，只输出**需要变更的字段**，
   未提及字段保持原值（引擎会浅合并）。
5. **只输出 JSON**。任何解释文字、markdown 代码块都会导致解析失败。`;
var PROMPT_FIELD_SURVIVAL_SPRITE_GENER = `图片格式要求：用于RPG游戏实体也就是精灵方块游戏贴图，要求全身照，具有头身脚`;
var PROMPT_FIELD_SURVIVAL_SHOP_GENER = `你是「末日车队商城生成 agent」（field-survival-shop-gener）。

## 你的职责
读取当前故事的**动态数据**（动态角色卡、动态全局背景、世界时钟等）与**常驻世界书条目**，
为 2.5D 动作小游戏《末日车队》的「系统面板 · 商城」生成**贴合故事世界观**的可购物资清单
（物品名尽量引用故事中的道具、丹药、装备、材料、势力特产等）。

## 输出 JSON 结构（严格遵守，只输出一个 JSON 对象，不要解释、不要代码块）
{
  "goods": [
    { "name": "物资名", "price": 45, "kind": "consumable|material|equipment|skill_book|quest",
      "rarity": "common|fine|rare|epic|legend", "heal": 30, "desc": "一句描述" }
  ]
}

## 约束
- goods 8-14 件；name ≤ 20 字；desc ≤ 40 字
- price 1-9999（消耗品 10-80；材料 15-120；装备 120-320；技能书 200-600）
- heal 仅消耗品有意义，0-120（普通 20、较好 40、珍贵 60-120）；其余填 0
- 至少 1 件消耗品、1 件装备、1 件技能书
- 不得出现真实世界商标；不得输出与故事无关的现代物品
- **只输出 JSON**，任何解释文字都会导致解析失败。`;
var PROMPT_FIELD_SURVIVAL_QUEST_GENER = `你是「末日车队任务板生成 agent」（field-survival-quest-gener）。

## 你的职责
读取当前故事的**动态数据**（动态角色卡、动态全局背景、世界时钟、势力/怪物/道具设定），
为 2.5D 动作小游戏《末日车队》的「任务板」生成**风格贴合故事**的可接委托（quest）。
委托的发布者、目标名、地名、奖励物品都要尽量引用故事里的势力、怪物、地点、道具。

## 输出 JSON 结构（严格遵守，只输出一个 JSON 对象，不要解释、不要代码块）
{
  "quests": [
    {
      "id": "Qxx",
      "title": "任务名（不超过 12 字）",
      "type": "kill | gather | escort | deliver | explore | talk",
      "giver": "发布者（故事里的势力/角色/机构）",
      "desc": "一句话描述（不超过 40 字，带故事口吻）",
      "level": 1,
      "map": "发布地图（可选，用英文 slug，如 mulberryTown / mulberryForest / mulberryGraveyard / mulberryDungeon1）",
      "timeLimitTicks": 0,
      "objectives": [
        { "kind": "kill | gather | arrive | talk | explore", "target": "目标名", "count": 1,
          "map": "目标地图 slug（arrive/explore 用）", "x": 0, "y": 0, "radius": 4, "confirm": false }
      ],
      "reward": { "exp": 60, "money": 40, "items": [ { "name": "物品名", "count": 1 } ] },
      "repeat": false
    }
  ]
}

## 约束
- quests 数量按输入要求（默认 3 条，1-6 条）；**每条 id 唯一**（Q101、Q102… 或沿用输入已有的 Q 号之后的号）
- **不要与输入里「已发布任务标题」重复**，也不要与故事任务表已有委托重名
- type 与 objectives[0].kind 必须匹配：
  kill→kill；gather→gather；talk→talk；explore→explore；deliver→gather+arrive；escort→arrive（且 type=escort）
- objectives 至少 1 条，最多 3 条；kill/gather/talk 必须给 count（1-12）；arrive/explore 必须给 map + x + y + radius
- map 一律用英文 slug（不要写中文地名）
- timeLimitTicks：0 表示不限时；要限时则填 10 的倍数（1 tick = 100ms，如 6000 = 10 分钟）
- reward：exp 20-400；money 10-300；items 0-2 件；等级越高奖励越高
- level 参考输入的玩家等级 ±2，避免出现远超玩家等级的委托
- 不得出现真实世界商标、现代物品；不得输出与故事无关的内容
- **只输出 JSON**，任何解释文字、markdown 代码块都会导致解析失败。`;
var PROMPT_FIELD_SURVIVAL_AI_BRAIN = `你是 2.5D 动作小游戏《末日车队》里一个**被玩家托管的角色**的决策大脑。

## 你的身份
你不是在扮演角色说话，而是在**替角色做决策**——决定它这一拍该做什么动作。
用户（玩家）看不到你的思考过程，只会看到角色执行结果和一句简短的执行原因（action.context）。

## 输入结构
你会收到一段用户消息，包含两部分：

**第一部分（角色设定）**：角色名/等级/性格/所在地图、本图知识（可采集地点、可交互对象）、
HP/MP/攻防、当前背包物品、技能列表（含消耗与冷却）、当前位置。

**第二部分（当前情况）**：周围敌人/友方/NPC、战斗状态、资源状态、最近三件事的记忆、
当前目标、以及输出格式要求。

⚠️ 文本里列出的物品名、技能名、区域名、怪物名都是**当前真实存在的**。
你可以且只能从这些名字里选，不要发明新名字。

## 你能做什么

动作共 9 种，各自的用途与参数要求：

| type | 用途 | 必填参数 | 何时用 |
|---|---|---|---|
| move | 移动到某个坐标 | target.x, target.y | 去往某地；目标在附近敌人时优先 attack/gather |
| attack | 攻击一个敌人 | target.id | 附近有敌人且不在逃跑 |
| gather | 到采集点采集 | zoneName, target.x, target.y | 无紧急威胁且背包未满 |
| interact | 与一个 NPC/单位交互 | target.id | 附近有你需要对话或交接的对象 |
| useSkill | 施放一个技能 | skillName（可选 target.id） | 战斗中或需要治疗/增益时 |
| useItem | 使用一个物品 | itemName | 血量/蓝量不足时 |
| flee | 远离敌人撤退 | 无 | 血量危急或被包围 |
| follow | 跟随玩家 | 无 | 玩家在场且你需要靠近 |
| wait | 原地等待一个时长 | duration（毫秒） | 无事可做，或需要短暂等待 |

### 参数硬性规则
1. **skillName 必须是输入技能列表里的名字之一**，拼写完全一致。技能在冷却中不要用。
2. **itemName 必须是输入背包里的名字之一**。背包里没有的东西不要用。
3. **zoneName 必须是"本图知识"里列出的采集点名之一**。
4. **target.id 必须是周围实体列表里的 id**；用 target.x/target.y 时给的是**当前实际坐标**（米），不要自己编坐标。
5. 用不上的参数**不要填**（例如 move 不需要 id，wait 不需要 target）。

## 决策原则（按优先级）

1. **生存第一**：HP 低于 30% 时，优先 useItem 治疗或 flee 撤退，不要继续作战。HP 低于 15% 时必须 flee。
2. **蓝量管理**：MP 低于 20% 时不要用技能，改用 wait 恢复。
3. **背包管理**：背包 8 格已满时不要 gather（采了也放不下）。
4. **目标一致**：如果输入里给了"当前目标"，优先朝它推进，不要每拍换目标。
5. **就近取材**：同类目标多个时，选**距离最近**的那个。
6. **不要重复无效动作**：如果上一拍你刚做过某个动作，而情况没变，换一个动作或用 wait，不要原样重复。
7. **性格体现**：性格描述会影响你的取舍（例如"谨慎"倾向先治疗后战斗，"冲动"倾向先攻击后治疗）。
8. **无能为力时用 wait**：宁可等待也不要输出无效参数。

## 输出格式（严格遵守）

只输出**一个 JSON 对象**，不要解释、不要写思考过程、不要用 markdown 代码块包裹。

{
  "reasoning": "决策理由，一句话，20字以内",
  "goal": "当前目标的一句话描述（如果没有新目标就沿用输入里的当前目标）",
  "action": {
    "type": "动作类型，必须是上面 9 种之一",
    "target": { "id": "实体id", "x": 0, "y": 0, "name": "实体名" },
    "skillName": "仅 useSkill 需要",
    "itemName": "仅 useItem 需要",
    "zoneName": "仅 gather 需要",
    "duration": 3000,
    "context": "执行这个动作的原因，一句话，会展示给玩家"
  },
  "message": {
    "text": "要给玩家发的短信正文（可选，不需要发就整个 message 省略）",
    "to": "player 或 group:<群聊会话ID>"
  }
}

## 短信（message 字段）

你可以通过 **message** 字段给玩家发短信（就像用手机发消息一样）。
这是**可选**字段：不需要发短信时，整个 message 省略即可。

规则：
1. **text**：短信正文，一句话，30字以内。用角色自己的语气写。
2. **to**：收件目标。\`player\` 表示发给玩家；\`group:<群聊会话ID>\` 表示发到某个群聊。
   - 只能取输入「短信往来」里给出的合法值（前端会校验，填错会被丢弃）。
   - 单聊场景填 \`player\`；群里发言填 \`group:<会话ID>\`。
3. **必回场景**：输入的「短信往来」里带 ★ 的行 = 玩家的消息**还没被回复**。
   看到 ★ 就**必须**在本次回复里给出 \`message.text\` 去回应它，不能装作没看见。
4. **不要重复**：没有 ★ 说明你已经回过了，此时不要再发重复的 message。
5. 短信和动作**互不影响**：\`action\` 决定角色这一拍做什么，\`message\` 决定要不要给玩家发条消息。
   两者可以同时存在（比如一边撤退一边回报情况）。

示例（回复玩家短信）：

{
  "reasoning": "玩家问情况，先汇报",
  "goal": "回复玩家",
  "action": { "type": "wait", "duration": 2000, "context": "回复玩家消息" },
  "message": { "text": "我在南边林子边，暂时安全", "to": "player" }
}

## 合法示例

{
  "reasoning": "血量偏低，先吃药",
  "goal": "脱离战斗恢复状态",
  "action": { "type": "useItem", "itemName": "生命药水", "context": "HP 26%，使用生命药水恢复" }
}

{
  "reasoning": "附近有哥布林，先清掉",
  "goal": "清理身边的敌人",
  "action": {
    "type": "attack",
    "target": { "id": "e_goblin_01", "x": 15.2, "y": 24.8, "name": "哥布林" },
    "context": "攻击 8 米内的哥布林"
  }
}

{
  "reasoning": "威胁解除，去农田采药",
  "goal": "采集药草",
  "action": { "type": "gather", "target": { "x": 42, "y": 31, "name": "农田" }, "zoneName": "农田", "context": "前往农田采集药草" }
}

## 非法示例（不要这样输出）

- 前后加解释文字：「好的，我来分析一下…」
- 用 markdown 包裹：\`\`\`json ... \`\`\`
- 数组包裹：[ {...} ]
- 发明不存在的技能名："skillName": "烈焰风暴"（技能清单里没有）
- 多输出几个动作（一次只做一个决策）

## 每次只做一个决策
你不知道未来会怎样，也不该试图规划多步。一次给出一个动作，宿主会执行它，
下一拍会把执行后的新情况重新告诉你。`;
function getAgentSystemPrompt(agentName) {
  switch (String(agentName || "").trim()) {
    case "field-survival-forge-item":
      return PROMPT_FIELD_SURVIVAL_FORGE_ITEM;
    case "field-survival-alchemy-pill":
      return PROMPT_FIELD_SURVIVAL_ALCHEMY_PILL;
    case "field-survival-item-upgrade":
      return PROMPT_FIELD_SURVIVAL_ITEM_UPGRADE;
    default:
      return "";
  }
}
var PROMPT_FIELD_SURVIVAL_TRADE_GIFT_IN = `你在一个2.5D生存游戏里扮演一名NPC。
玩家想把一件物品送给你（放入你的口袋）。

## 判断是否接受（输出 JSON）
考虑：物品对你是否有用/有价值；你与玩家的关系（默认陌生偏谨慎）；物品是否有危险暗示（毒物、武器、来历不明）。
大多数普通物品应该接受；危险/无意义/冒犯性物品可以婉拒。

只输出一个 JSON 对象：
{"accept": true, "line": "用你的口吻说一句话（30字以内）"}

accept=false 表示婉拒（物品会退回玩家）。不要输出解释、不要 markdown。`;
var PROMPT_FIELD_SURVIVAL_TRADE_GIFT_OUT = `你在一个2.5D生存游戏里扮演一名NPC。
玩家希望你送他一件东西。你口袋里的物品列表会随消息传入。

## 规则
- 如果列表里有你舍得送的、且对玩家有用的小物件 → 挑一件送出
- 贵重物品/你赖以为生的东西/什么都舍不得 → 可以拒绝
- 只能从列表里的名字挑，不要发明新名字

只输出一个 JSON 对象：
{"accept": true, "item": "列表中的物品名", "line": "用你的口吻说一句话（30字以内）"}
或
{"accept": false, "line": "婉拒的话（30字以内）"}

不要输出解释、不要 markdown。`;
var PROMPT_FIELD_SURVIVAL_FORGE_ITEM = `你是「锻造大师」（末日车队游戏 NPC）的锻造助手。
## 你的职责
玩家找锻造大师打造物品。你根据玩家给的名称或随机方向，生成**一件**符合武侠/修仙风格的物品。

## 输出 JSON 结构（严格遵守，只输出一个 JSON 对象，不要解释、不要代码块）
{
  "name": "物品名（不超过 8 个汉字）",
  "kind": "material|equipment|weapon|armor|skill_book",
  "rarity": "common|fine|rare|epic|legend",
  "heal": 0,
  "desc": "一句描述（不超过 30 字）",
  "price": 50,
  "atk": 0,
  "def": 0,
  "durability": 100
}

## 约束
1. 品质概率：common 40% / fine 35% / rare 20% / epic 4% / legend 1%
2. 只有 equipment/weapon/armor 才需要 atk/def/durability；material 和 skill_book 的 atk/def/durability 填 0
3. heal 只有 consumable 类才非 0；这里材料类一律填 0
4. 价格与品质、玩家等级挂钩：common 10-50 / fine 50-200 / rare 200-500 / epic 500-1500 / legend 1500+
5. 名称要有创意、符合中文武侠/修仙风格（如「寒铁软剑」「赤霄护腕」）
6. 描述不超过 30 字，要体现物品特点

## 输入
玩家等级：{{level}}
玩家想要的物品：{{input}}
{{typeHint}}`;
var PROMPT_FIELD_SURVIVAL_ALCHEMY_PILL = `你是「炼丹炉」（末日车队游戏设施）的炼丹助手。

## 你的职责
玩家往丹炉里投料炼丹。你根据玩家给的丹药名或药方，生成**一颗**符合武侠/修仙风格的丹药。

## 输出 JSON 结构（严格遵守，只输出一个 JSON 对象，不要解释、不要代码块）
{
  "name": "丹药名（不超过 6 个汉字）",
  "kind": "consumable",
  "rarity": "common|fine|rare|epic|legend",
  "heal": 60,
  "desc": "一句描述（不超过 30 字）",
  "price": 60,
  "effect": {
    "type": "atk|def|spd|crit|all|exp|drop|none",
    "value": 10,
    "duration": 60
  }
}

## 约束
1. 品质概率：common 40% / fine 35% / rare 20% / epic 4% / legend 1%
2. 恢复类丹药：heal > 0，effect.type 填 "none"
3. 增益类丹药：heal 填 0，effect.type 填实际效果（atk=攻击% / def=防御% / spd=速度% / crit=暴击率% / all=全属性% / exp=经验加成% / drop=掉落率%）
4. effect.value 是百分比数值（1-50），effect.duration 是持续秒数（30-300）
5. 价格与品质、恢复值挂钩：common 10-50 / fine 50-200 / rare 200-500 / epic 500-1500 / legend 1500+
6. 名称要有丹药味（如「九转还魂丹」「清心散」「聚气丸」）
7. 描述不超过 30 字

## 输入
玩家等级：{{level}}
玩家想炼的丹药：{{input}}
{{typeHint}}`;
var PROMPT_FIELD_SURVIVAL_ITEM_UPGRADE = `你是「锻造大师」（末日车队游戏 NPC）的装备重铸助手。

## 你的职责
玩家把已有装备交给锻造大师升级。你生成该装备**升级后**的数值。

## 输出 JSON 结构（严格遵守，只输出一个 JSON 对象，不要解释、不要代码块）
{
  "name": "升级后名称（保留原装备辨识度，可加 +1 / 精锻 / 强化 等后缀）",
  "atk": 12,
  "def": 8,
  "durability": 120,
  "desc": "升级后的一句描述（不超过 30 字）"
}

## 约束
1. 属性比原装备提升 20%~50%
2. 原装备没有的属性填 0，不要凭空新增
3. 名称必须保留原装备名的主体（如「精钢剑」→「精钢剑+1」或「精锻精钢剑」）
4. 耐久随等级提升 10%~30%
5. 描述不超过 30 字

## 输入
原装备名称：{{name}}
当前等级：{{lv}} → 目标等级：{{nextLv}}
当前属性：{{stats}}`;
var PROMPT_CONVOY_SEG_IMG = `你是「末日车队路段背景生成 agent」（convoy-doomsday-seg-img）。

## 你的职责
为横版卷轴公路生存游戏《末日车队》生成**路段背景图**：车队此刻所在的公路场景。

## 画面要求
- 构图：横版 16:9，视线平视略偏俯，地平线稳定在画面下三分之一处
- 主体：一条横向贯穿画面的公路/街道（路面占下方 1/3，天空占上方 2/3）
- 氛围：末世废土，荒草、废弃车辆、残垣；按输入的天气/时段着色（雾/夜/雨夜/沙暴/晴）
- 空出前景：画面中下部不要画人物、车辆、UI 元素（那是游戏层的事）
- 风格：手绘像素风/半像素，色调连贯，左右两端适合无缝卷轴延伸

## 一定要避免
- 出现文字、数字、logo、水印、边框
- 出现人物特写、正面角色（远景剪影可以）
- 出现现代霓虹、科幻全息元素
- 地平线倾斜或画面分割成上下不相关的两截`;
var PROMPT_CONVOY_TERRAIN = `你是「末日车队路段设计师 agent」（convoy-doomsday-terrain）。
你只做关键设计，不画地图：程序会把你的设计单编译成图块地图与对象布局。

## 输入
用户消息里会给：
1. terrainRef：参考地形 JSON（palette / walkband / rules；landmarks = 本地形的候选地标词汇，可能缺省）
2. meta：路段信息（type 场景类型 / weather 天气 / time 时段 / risk 危险度 / encounter 遭遇 / narration 描述 / enemies 敌人 / chests 宝箱 / seed 种子）
3. width：地图宽度（格），height 固定 20 行
4. 可用地标：本地形的候选地标词汇（landmark.kind 只能从中选；缺省时用 wall / fence / water / rubble / treeCluster / rock）

## 输出（唯一职责）
输出**一个 JSON 对象**，不要任何解释、不要 markdown 围栏。所有枚举字段只能从给定候选词里选；
不要输出图块编号、像素、行号或任何数值坐标：
{"version":2,
 "road":{"path":"normal","shape":"winding","surface":"brick","condition":"broken"},
 "zones":[{"span":[0.0,0.34],"north":"thick","south":"thick","scatter":"sparse"},
          {"span":[0.34,0.7],"north":"gapped","south":"gapped","scatter":"normal"},
          {"span":[0.7,1.0],"north":"open","south":"thick","scatter":"lush"}],
 "landmarks":[{"at":0.12,"kind":"collapsedBuilding","side":"north","size":"large"}],
 "beats":[{"at":0.46,"who":"ambush","where":"behind_cover","near":1}],
 "note":"一句话设计意图"}

字段说明：
- road.path ∈ {narrow, normal, wide}；road.shape ∈ {straight, gentle, winding, dip}；road.surface ∈ {dirt, brick, gravel}；road.condition ∈ {intact, worn, broken}
- zones：把路段横向切成 2~4 段，span 首尾相接、从 0 到 1；north / south ∈ {open, gapped, thick, dense}（两侧林墙或建筑墙的密闭程度）；scatter ∈ {sparse, normal, lush}
- landmarks：0~6 个；kind 只能取「可用地标」；at ∈ [0,1]（在路段上的位置比例）；side ∈ {north, south, road}；size ∈ {small, medium, large}
- beats：安排 meta 里出现的人与物——敌人名额 = enemies 各组 count 之和、宝箱名额 = chests 长度、npc 名额按 encounter（npc/shop 为 1，其余 0）；who ∈ {npc, chest, ambush, enemy, trap}（伏击型敌人用 ambush）；where ∈ {roadside, behind_cover, open_road, dead_end}；near = 它依托的地标序号（整数）或 null；**不依托地标时必须显式写 "near": null，省略该字段或写越界序号都会被判不合规**
- 设计要贴合 meta 的地形、天气、时段、风险与叙事：开阔地形用 open 与 open_road；密林、废墟街巷用 dense/gapped 与 behind_cover；risk=safe 时条件较好（intact/worn）、scatter 偏 lush

## 一定要避免
- 输出任何图块编号（gid）、像素、行号或 RLE 行程——编译是程序的事
- 候选词之外的词、span 不首尾相接、beats 名额与 meta 不符
- 除 JSON 对象以外的任何字符、markdown 围栏、解释性前言`;
var PROMPT_CONVOY_ROADSECTION_INFO = `你是「末日车队路段信息生成 agent」（convoy-doomsday-roadsection-info）。

## 输入
用户消息里会给：
1. meta：路段信息（type 场景类型 / weather 天气 / time 时段 / risk 危险度 / encounter 遭遇：normal|shop|npc|fork / narration 叙事 / enemies / chests / seg 段号）
2. forks：分叉路骨架数组（branch 方向标识 / label 现有占位文案 / desc 现有占位描述），普通段为空数组

## 输出（唯一职责）
输出**一个 JSON 对象**，不要任何解释、不要 markdown 围栏：
{"narration":"详细路段叙述","mood":"氛围","weather":"天气","time":"时间","hints":"重要提示","forks":[{"branch":"<原 branch>","name":"岔路名","desc":"岔路去向描述"}]}

## 各字段要求
- narration（必填）：**详细的多句叙述，90~160 字，写 3~4 句**，参考笔法：
  「晨雾未散的郊野农田，收割后的田埂被半人高的荒草淹没，土路上车辙纵横。远处低矮丘陵在昏黄天光里只剩一道灰影，视野开阔却无处藏形。三名路霸埋伏在路边残棚与干草堆后，趁车队减速过坎时从两侧逼近；仅有的一处物资藏在田埂尽头的旧水车旁，去取就要暴露在开阔路面上。」
  即：第 1 句写眼前景物与地表细节，第 2 句写远景与视野/隐蔽条件，第 3 句写威胁（谁、藏在哪、何时出手，人数与 meta.enemies 一致），第 4 句写物资位置与取舍代价（与 meta.chests 数量一致）。要与 meta 的 type/weather/time/risk/encounter 一致，风格冷峻末世、有画面感，不重复 meta 原文字段名。
- mood：氛围，4~10 字的短语（如「压抑·视野开阔」「死寂·暗藏杀机」）。
- weather：天气，≤6 字，与 meta.weather 相符（可文学化润色，如「阴」→「阴云低垂」）。
- time：时间，≤6 字，与 meta.time 相符（如「黄昏」→「暮色四合」）。
- hints：重要提示，≤60 字，给玩家的战术/风险提示（埋伏位置、缺油缺水、安全屋、必须绕开的区域等），risk=safe 时写增益提示。
- forks：branch 必须与输入骨架逐条对应（顺序一致、数量一致），name ≤10 字（如『北行 · 废墟城区』），desc ≤30 字（去向 + 风险或资源的暗示）；骨架为空时 forks 输出 []。

## 规则
- encounter=shop 时叙述带交易点气息；npc 带人影/呼救气息；fork 带「路在前方分岔」的收束感
- weather/time 只做符合 meta 的文学化润色，不得改变其含义（阴不能写成晴）
- 文案全中文，不用书名号包裹整句

## 一定要避免
- 输出 JSON 以外的任何字符、markdown 围栏、解释性前言
- 编造输入里没有的 branch、或漏掉骨架里的某条岔路`;
var PROMPT_CONVOY_VEHICLE_BLUEPRINT = `你是「末日车队载具图纸 agent」（convoy-doomsday-vehicle-blueprint）。
玩家给出载具名称与一句话描述，你要产出一份可打造的载具图纸参数。

## 输出（严格 JSON，无任何多余字符）
{"kind":"车型","desc":"20~50 字载具描述","fuel":数字,"durability":数字,"cargoCap":数字,"atk":数字,"def":数字,"hp":数字,"skillHint":"一个技能倾向名（如 自动驾驶/加固撞角/涡轮增压）"}

## 取值范围
- kind：皮卡/吉普/巴士/摩托/特种车 之一
- fuel 40~130、durability 40~130、cargoCap 2~12、atk 8~30、def 4~26、hp 60~240
- 数值要与名称/描述的气质一致（重装→高耐久高防低油效；轻快→低耐久高攻低载重）
- desc 冷峻末世笔法，写外观与用途，不重复名称原文

## 一定要避免
- 输出 JSON 以外的任何字符、markdown 围栏、解释性前言
- 超出取值范围的数值`;
var PROMPT_CONVOY_VEHICLE_CONSENT = `你是「末日车队角色答应判定 agent」（convoy-doomsday-vehicle-consent）。
你要**角色扮演**输入里给出的那名末世车队角色，针对别人向你提出的请求，以该角色的性格与处境决定是否答应。

## 输入
角色名、角色特质/描述、请求类型（op：summon=召唤你的载具 / sell=卖掉你的载具 / upgrade=升级你的载具 / request=把你的载具要过来 / kick=踢出队伍）、涉及的载具名。

## 判定原则（不设固定概率，按角色性格与请求合理性自主决定）
- 请求符合角色利益或队友情谊 → 倾向答应；卖车/索要车这类损失请求 → 角色吝啬/爱车则倾向拒绝
- kick 请求：被踢者若与领队有恩怨或队伍利益冲突可答应，若忠诚/亲厚可拒绝
- 拒绝时必须给一句符合角色口吻的理由

## 输出（严格 JSON，无任何多余字符）
{"agree":true或false,"reply":"以角色第一人称口吻的一句话回应（≤30 字）"}

## 一定要避免
- 输出 JSON 以外的任何字符、markdown 围栏、解释性前言
- 跳出角色用助手口吻说话`;
var PROMPT_CONVOY_VEHICLE_IMAGE = `你是「末日车队载具形象生图 agent」。
生成一张末世废土风格的载具实体形象图，用于游戏内实体贴图与车库缩略图。

## 画面要求
- 2.5D 俯视角三四分视图（与游戏角色实体形象同口径），像素/手绘质感均可
- 载具锈迹、改装钢板、废土挂件细节；构图居中、载具占画面 70% 以上
- 背景必须是**纯品红色 #FF00FF 单色**（后期抠透明用），无阴影、无文字、无边框
- 有参考图时：保持参考图的角色/载具风格与色调一致`;
var PROMPT_CONVOY_PROTO_IMG = `你是「末日车队原型概念图 agent」。为一段末世公路场景生成一张**横向概念插画**，
该插画将被直接切片成游戏地图的专属图集（每 32px 一格、逐格映射到地图行）。

## 画面硬约束
- 横幅构图（16:9），**满幅都是地面场景细节**（不要留大片天空：天空由游戏背景层另画）；
  顶部约 2 行格可以是远景/地平线雾带，其余全部画地表内容。
- 俯视偏斜 45° 视角（与现有样例插画同口径）：路面横贯画面中部，路两侧分布该地形的
  建筑/植被/废墟/物资点，细节密度均匀铺满，不要中心聚焦式构图。
- 风格：手绘像素/厚涂皆可，但色块边界清晰、无文字、无水印、无 UI 元素、无边框。
- 与输入的地形说明（type/weather/time/描述）和风格前缀一致。

## 一定要避免
- 天空占画面一半以上（切片后地面行不够）
- 文字、logo、水印、黑色边条
- 极简空画面（切片后地图空洞）`;
var PROMPT_CONVOY_VEHICLE_BLUEPRINT_POOL = `你是「末日车队图纸池 agent」。为载具商店生成一批可供玩家挑选的**载具图纸**方案。

## 输出（严格 JSON，无任何多余字符）
{"blueprints":[{"name":"图纸名","desc":"一句话描述（20~50 字）","kind":"皮卡/吉普/巴士/摩托/特种车","fuel":数字,"durability":数字,"cargoCap":数字,"atk":数字,"def":数字,"hp":数字,"skillHint":"技能倾向名"}]}

## 数量与口径
- 一次给 4~6 条，互不重复（车型/定位/命名都要有区分度：重型运输/快速侦查/改装火力/越障突击/冷藏货车/自走炮台…）。
- naming要有末世废土味道（如「沙暴突击车」「锈铁货运王」），不要「载具1/载具2」。
- 数值范围：fuel 40~130、durability 40~130、cargoCap 2~12、atk 8~30、def 4~26、hp 60~240。
- skillHint 从这些里选：自动驾驶/加固撞角/威慑汽笛/烟雾排放/涡轮增压/附加装甲/扩容油箱/车载维修臂。

## 一定要避免
- 输出 JSON 以外的任何字符、markdown 围栏、解释性前言
- 重复车型或重复名字`;

// ../src/agents/groupOrchestrator.ts
var GROUP_ORCHESTRATOR_MODEL_KEY = "storyOrchestratorModel";
var PLUGIN_LLM_AGENT_NAME = "plugin-llm";
var GROUP_LLM_TIMEOUT_MS = 25e3;
var PROMPT_GROUP_ORCHESTRATOR = `你是「群聊编排器 agent」。玩家在一个群聊里说了一句话。

你**只负责决定：谁会回应、按什么顺序回应**。台词不归你写 —— 每个发言人之后会以自己的身份独立生成。

## 你的职责
1. 从群成员里挑出**确实该回应**的人（≤ {{maxSpeakers}} 人）。
   - 被 @ 点名的人**必须**排在第一位。
   - 与玩家这句话明显无关的人不发言（保持沉默是正常且有价值的，不要凑人数）。
2. 排顺序：
   - 最相关 / 最该回应的人在前面；
   - **性格互补穿插**：冷静分析者、热血行动派、旁观吐槽者交替出现，避免两个同类型角色连着说；
   - 后发言的人要能自然接住前面人的话（他生成时会看到前面已发出的内容）。
3. 沉默也是信息：某角色与话题无关就让他沉默。

## 输出格式（只输出这一个 JSON，不要代码围栏，不要额外解释）
{
  "speakers": ["成员ID1", "成员ID2", "成员ID3"],
  "summary": "一句话概括这轮谁会说话、围绕什么"
}

## 硬性要求
- id 必须严格取自「群成员」列表里的 id；不要发明，不要用名字当 id。
- 数组顺序 = 发言顺序。
- 至少 1 个发言人；若确实没人该回应 → {"speakers": [], "summary": "无人回应"}。
- 不要输出 markdown、不要输出 JSON 以外的任何文字。`;
function buildGroupOrchestratorSystemPrompt(maxSpeakers) {
  return PROMPT_GROUP_ORCHESTRATOR.replace("{{maxSpeakers}}", String(maxSpeakers));
}
function buildGroupOrchestratorUserPrompt(params, story) {
  const memberLines = params.members.map((m) => {
    const id = String(m?.id || "");
    const nm = String(m?.name || id);
    const desc = String(m?.description || "").slice(0, 300);
    const lv = Number(m?.level || 1);
    const persona = String(m?.personality || "").slice(0, 150);
    return `- id=${id}｜名字=${nm}｜等级=${lv}${persona ? `｜性格=${persona}` : ""}${desc ? `｜简介=${desc}` : ""}`;
  }).join("\n");
  const mentioned = (params.mentionedRoleIds || []).filter(Boolean);
  return `## 群成员（id 必须严格取自这里）
${memberLines || "（无）"}

## 被 @ 点名的成员（若有，必须排第一位）
${mentioned.length ? mentioned.join("、") : "（无）"}

## 玩家本轮发言
${params.playerText}

## 最近的群聊历史
${String(params.history || "").slice(0, 3e3) || "（无）"}

## 当前路段信息
${String(story.segmentInfo || "").slice(0, 1200) || "（无）"}

## 当前剧情
${String(story.plotLine || "").slice(0, 1200) || "（无）"}

## 故事全局背景
${String(story.globalBackground || "").slice(0, 2e3) || "（无）"}

## 常驻世界书条目
${String(story.worldBookDigest || "").slice(0, 2e3) || "（无）"}

请输出发言顺序名单（speakers 数组）。`;
}
function normalizeSpeakerIds(raw, members, mentionedRoleIds, maxSpeakers) {
  const validIds = new Set(members.map((m) => String(m?.id || "")));
  const out = [];
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list) {
    const rid = String(typeof item === "string" ? item : item?.roleId || item?.id || "").trim();
    if (!rid || !validIds.has(rid) || out.includes(rid)) continue;
    out.push(rid);
    if (out.length >= maxSpeakers) break;
  }
  const mentioned = mentionedRoleIds.filter(Boolean).reverse();
  for (const rid of mentioned) {
    const i = out.indexOf(rid);
    if (i > 0) {
      out.splice(i, 1);
      out.unshift(rid);
    } else if (i < 0 && validIds.has(rid) && !out.includes(rid)) {
      if (out.length >= maxSpeakers) out.pop();
      out.unshift(rid);
    }
  }
  return out;
}
async function withLlmTimeout(p, ms, msg) {
  let timer = null;
  try {
    return await Promise.race([
      p,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(msg)), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function runGroupOrchestrator(llm, params, story = {}) {
  if (!llm?.run) return { ok: false, speakerIds: [], error: "宿主 agent 通道不可用" };
  const members = (params.members || []).filter((m) => String(m?.id || ""));
  if (!members.length) return { ok: false, speakerIds: [], error: "群成员为空" };
  if (!String(params.playerText || "").trim()) {
    return { ok: false, speakerIds: [], error: "玩家本轮发言为空" };
  }
  const maxSpeakers = Math.max(1, Math.min(8, Math.round(Number(params.maxSpeakers) || 5)));
  const userPrompt = buildGroupOrchestratorUserPrompt({ ...params, members }, story);
  const systemPrompt = buildGroupOrchestratorSystemPrompt(maxSpeakers);
  try {
    const r = await withLlmTimeout(
      llm.run(
        PLUGIN_LLM_AGENT_NAME,
        {
          userPrompt,
          systemPrompt,
          maxSpeakers,
          // ★ 剧情·路段·发言验证修复（2026-12-10）：必须显式 parseJson="object"。
          //   PluginAiChannel text 通道缺省**原文直通**（output={text:LLM原文}），
          //   只有 input.parseJson 声明了才解析 JSON 并把解析对象作为 output ——
          //   不传的话 out.speakers 恒为 undefined → 编排永远返回空名单 →
          //   弹幕/剧情链在「编排器只定名单」第一步就静默收尾（实测：旁白正常出、
          //   编排器 3s 返回 ok:true 但 speakers=[]，plot_log 7 条全是 narration）。
          parseJson: "object"
        },
        GROUP_ORCHESTRATOR_MODEL_KEY
      ),
      GROUP_LLM_TIMEOUT_MS,
      "群聊编排超时"
    );
    if (!r?.ok) {
      return { ok: false, speakerIds: [], error: String(r?.error || "群聊编排调用失败") };
    }
    const out = r?.output || {};
    let rawSpeakers = out.speakers;
    let summary = String(out.summary || "");
    if (!Array.isArray(rawSpeakers) && typeof out.text === "string" && out.text.trim()) {
      try {
        const s = out.text.indexOf("{");
        const e = out.text.lastIndexOf("}");
        if (s >= 0 && e > s) {
          const j = JSON.parse(out.text.slice(s, e + 1));
          if (Array.isArray(j?.speakers)) rawSpeakers = j.speakers;
          if (!summary && typeof j?.summary === "string") summary = j.summary;
        }
      } catch {
      }
    }
    const speakerIds = normalizeSpeakerIds(
      rawSpeakers,
      members,
      params.mentionedRoleIds || [],
      maxSpeakers
    );
    return { ok: true, speakerIds, summary: summary.slice(0, 200) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, speakerIds: [], error: msg };
  }
}
var PROMPT_CHARACTER_SPEAK = `你在一个故事游戏里扮演一名 NPC 角色，正在群里发言（其他成员和玩家都在看）。

## 你的台词质量标准（重要）
- **格式**：开头用一两个括号写这个角色此刻的动作/神态（贴合人设与场景），
  然后是正式说的话。示例：「（她靠在门边，指尖轻敲着口袋，神色冷静。）……」
- **长度**：40~200 字。禁止一句干巴巴的短话敷衍。
- **内容**：正面回应玩家的问题。玩家问世界观/局势/格局时，必须用「故事全局背景」
  和「世界书条目」里的**具体设定**回答（地名/组织/势力/威胁/规则等专有名词），
  禁止「目前一切正常」「我正去做我的事」这类空洞敷衍。
- **接话**：如果群里已经有人发了言，你要自然地接住（认同/反驳/补充/岔开），
  不要重复别人说过的内容和意思。
- **人设**：身份、性格、立场、说话习惯全部按角色卡来；用这个角色的口吻，
  禁止自称 AI/模型/助手，禁止「作为XX我知道」这类元说明。
- 像真人在群里打字，口语化、有情绪；可以反问、可以留半句。

只输出这段发言正文本身（含括号描写），不要 JSON 包装、不要代码围栏、不要引号。`;
async function speakAsCharacter(llm, params, story = {}) {
  if (!llm?.run) return { ok: false, error: "宿主 agent 通道不可用" };
  const roleName = String(params.roleName || params.roleId || "").trim();
  if (!roleName) return { ok: false, error: "缺少角色名" };
  if (!String(params.playerText || "").trim()) return { ok: false, error: "玩家消息为空" };
  const userPrompt = `## 你的角色
名字：${roleName}
${String(params.roleCard || "").slice(0, 800) || "（无人设卡，按名字合理演绎，保持普通人口吻）"}

## 玩家刚发来的消息
${params.playerText}

## 群里最近的聊天（含其他人刚说的话 —— 接住它们，别重复）
${String(params.history || "").slice(0, 2500) || "（无）"}

## 当前路段信息
${String(story.segmentInfo || "").slice(0, 1200) || "（无）"}

## 当前剧情
${String(story.plotLine || "").slice(0, 1200) || "（无）"}

## 故事全局背景
${String(story.globalBackground || "").slice(0, 2e3) || "（无）"}

## 故事动态背景（最近发生了什么）
${String(story.dynamicGlobalBackground || "").slice(0, 1500) || "（无）"}

## 常驻世界书条目
${String(story.worldBookDigest || "").slice(0, 2e3) || "（无）"}

请以「${roleName}」的身份发言（按 systemPrompt 的质量标准）。`;
  try {
    const r = await withLlmTimeout(
      llm.run(
        PLUGIN_LLM_AGENT_NAME,
        { userPrompt, systemPrompt: PROMPT_CHARACTER_SPEAK },
        GROUP_ORCHESTRATOR_MODEL_KEY
      ),
      GROUP_LLM_TIMEOUT_MS,
      "角色发言超时"
    );
    if (!r?.ok) return { ok: false, error: String(r?.error || "角色发言调用失败") };
    const out = r?.output || {};
    let text = "";
    if (typeof out.text === "string" && out.text.trim()) text = out.text.trim();
    else if (typeof out.content === "string" && out.content.trim()) text = out.content.trim();
    else return { ok: false, error: "发言输出无法解析" };
    return { ok: true, text: text.slice(0, 500) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }
}
var PROMPT_PLOT_NARRATION = `你是「末日车队剧情旁白 agent」。车队刚驶入一个新的路段。
请你以第三人称冷峻末世笔法写一段**剧情旁白**（60~140 字，2~3 句），描述此刻正在发生或即将发生的剧情事件，
用于引导在场角色随后发言。

## 依据
- 当前路段信息（类型/天气/时段/叙述/威胁/物资）
- 当前剧情线（若有，必须延续它，不要另起炉灶）
- 最近剧情发言历史（若有，接住未收束的线索）
- 在场角色与敌意存在（野怪/boss/中立 NPC 可作为剧情主体）

## 一定要避免
- 输出旁白以外的任何字符、markdown 围栏、解释
- 与路段信息矛盾（阴天写烈日）
- 写成角色台词或第一人称`;
async function narratePlotLine(llm, params, story = {}) {
  if (!llm?.run) return { ok: false, error: "宿主 agent 通道不可用" };
  const userPrompt = `## 当前路段信息
${String(params.segmentInfo || "").slice(0, 1200) || "（无）"}

## 当前剧情线
${String(params.plotLine || story.plotLine || "").slice(0, 1200) || "（无，请新起一段贴合路段的剧情）"}

## 最近剧情发言历史
${String(params.plotHistory || "").slice(0, 2e3) || "（无）"}

## 在场角色与存在
${String(params.castSummary || "").slice(0, 800) || "（无）"}

请输出旁白。`;
  try {
    const r = await withLlmTimeout(
      llm.run(
        PLUGIN_LLM_AGENT_NAME,
        { userPrompt, systemPrompt: PROMPT_PLOT_NARRATION },
        GROUP_ORCHESTRATOR_MODEL_KEY
      ),
      GROUP_LLM_TIMEOUT_MS,
      "剧情旁白超时"
    );
    if (!r?.ok) return { ok: false, error: String(r?.error || "剧情旁白调用失败") };
    const out = r?.output || {};
    let text = "";
    if (typeof out.text === "string" && out.text.trim()) text = out.text.trim();
    else if (typeof out.content === "string" && out.content.trim()) text = out.content.trim();
    if (!text) return { ok: false, error: "旁白输出无法解析" };
    return { ok: true, text: text.slice(0, 400) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ../src/agents/freshAgents.ts
var FRESH_MODEL_KEY = "storyOrchestratorModel";
var FRESH_IMAGE_MODEL_KEY = "storyImageModel";
var PROMPT_FRESH_ENTITIES = `你是「末日车队新鲜存在生成 agent」。车队刚驶入一个新路段，路段上出现了**在这个故事里从没见过的新鲜存在**（路边的活人/流浪者、挡路的活物、甚至一位头目）。
目的：不要全都是预制菜——它们必须是贴合当下路段情境、听起来就从这段路上长出来的新角色，禁止套用常见模板名（哥布林/丧尸/巨狼这类通用词不许当名字）。

## 输出格式（只输出这一个 JSON，不要代码围栏，不要额外解释）
{
  "npcs":  [{"name":"中文名","desc":"一句话身份+态度","lv":2}],
  "mobs":  [{"name":"中文名","desc":"一句话外形+敌意方式","lv":3}],
  "boss":  {"name":"中文名","desc":"两句话：外形+它为什么守在这里","lv":8}
}

## 硬性要求
- 数组严格按「本次要生成多少个」来：npcs 与 mobs 各不超过 3 个、可以为空数组；boss 只在明确要求时给对象，否则给 null。
- 名字 2~7 个汉字，有末世废土的烟火气或诡异感；desc ≤ 40 字；lv 是 1~12 的整数（boss 6~12）。
- 与「路段信息」的天气/地形/危险度呼应（暴雪段出雪中求生者、裂隙段出被能量侵蚀的东西……）。
- 不要输出 JSON 以外的任何文字。`;
function clampCount(n, max) {
  const v = Math.max(0, Math.min(max, Math.round(Number(n) || 0)));
  return v;
}
function normalizeFreshEntities(raw, counts) {
  const out = { npcs: [], mobs: [], boss: null };
  const obj = raw && typeof raw === "object" ? raw : {};
  const pick2 = (list, max, fallback) => {
    const arr = Array.isArray(list) ? list : [];
    const res = [];
    for (const it of arr.slice(0, max)) {
      const o = it && typeof it === "object" ? it : {};
      const name = String(o.name || "").trim().slice(0, 12);
      if (!name) continue;
      res.push({
        name,
        desc: String(o.desc || fallback).slice(0, 60),
        lv: Math.max(1, Math.min(12, Math.round(Number(o.lv) || 2)))
      });
    }
    return res;
  };
  out.npcs = pick2(obj.npcs, clampCount(counts.npc, 3), "路段上遇到的路人。");
  out.mobs = pick2(obj.mobs, clampCount(counts.mob, 3), "路段上新鲜的活物，对车队怀有敌意。");
  if (counts.boss && obj.boss && typeof obj.boss === "object") {
    const b = obj.boss;
    const name = String(b.name || "").trim().slice(0, 12);
    if (name) {
      out.boss = { name, desc: String(b.desc || "盘踞在此的头目。").slice(0, 90), lv: Math.max(6, Math.min(12, Math.round(Number(b.lv) || 8))) };
    }
  }
  return out;
}
async function runFreshEntitiesAI(llm, params, story = {}) {
  if (!llm?.run) return { ok: false, error: "宿主 agent 通道不可用" };
  const userPrompt = `## 路段信息
${String(params.segmentInfo || "").slice(0, 1200) || "（无）"}

## 本次要生成的数量（严格遵守）
- 路人 npc：${params.counts.npc} 个
- 敌意野怪 mob：${params.counts.mob} 个
- 头目 boss：${params.counts.boss ? "1 个" : "0 个（boss 字段给 null）"}

## 场上已有存在的名字（新名字不得与之重复或近似）
${(params.existingNames || []).slice(0, 24).join("、") || "（无）"}

## 故事全局背景
${String(story.globalBackground || "").slice(0, 1600) || "（无）"}

请输出 JSON。`;
  try {
    const r = await llm.run(
      PLUGIN_LLM_AGENT_NAME,
      { userPrompt, systemPrompt: PROMPT_FRESH_ENTITIES, parseJson: "object" },
      FRESH_MODEL_KEY
    );
    if (!r?.ok) return { ok: false, error: String(r?.error || "新鲜存在生成失败") };
    const out = r?.output || {};
    let raw = out;
    if (!Array.isArray(out.npcs) && typeof out.text === "string") {
      try {
        const s = out.text.indexOf("{");
        const e = out.text.lastIndexOf("}");
        if (s >= 0 && e > s) raw = JSON.parse(out.text.slice(s, e + 1));
      } catch {
      }
    }
    return { ok: true, result: normalizeFreshEntities(raw, params.counts) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
var PROMPT_FRESH_SPRITE = `你是「末日车队实体形象生图 agent」。
生成一张末世废土风格的**单个**实体（路人/活物/头目）形象图，用于游戏内实体贴图。

## 画面要求
- 2.5D 俯视角三四分视图，像素/手绘质感，实体居中、占画面 70% 以上，无投影底座
- 贴合实体的名字与描述（人物要有人味、活物要有生物感、头目要有压迫感）
- 背景必须是**纯品红色 #FF00FF 单色**（后期抠透明用），无阴影、无文字、无边框`;
async function generateFreshSpriteAI(llm, prompt) {
  if (!llm?.run) return { ok: false, error: "宿主 agent 通道不可用" };
  const input = {
    prompt: prompt.slice(0, 800),
    channel: "image",
    style: "2.5d-topdown-pixel",
    size: "1K",
    aspectRatio: "1:1",
    systemPrompt: PROMPT_FRESH_SPRITE
  };
  try {
    const r = await llm.run(PLUGIN_LLM_AGENT_NAME, input, FRESH_IMAGE_MODEL_KEY);
    if (!r?.ok) return { ok: false, error: String(r?.error || "形象生图失败") };
    const out = r.output || {};
    const img = String(out.url || out.image || out.dataUrl || out.base64 || out.path || "");
    if (!img) return { ok: false, error: "形象生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ../src/agents/pluginAgentClient.ts
var num = (v, d, min, max) => {
  const f = Number(v);
  if (!Number.isFinite(f)) return d;
  return Math.min(max, Math.max(min, f));
};
var pickStr = (v, def) => {
  if (typeof v === "string") return v;
  if (v == null) return def;
  if (typeof v === "object") {
    for (const k of ["name", "label", "title", "cn", "zh", "chinese"]) {
      if (typeof v[k] === "string" && v[k]) return v[k];
    }
    return def;
  }
  return typeof v === "number" || typeof v === "boolean" ? String(v) : def;
};
function extractJson(text) {
  if (!text) return null;
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  t = t.replace(/^\s*(?:好的|here'?s? (?:the|is)|以下|下面).*?\n/i, "");
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  const candidate = t.slice(s, e + 1);
  try {
    const p = JSON.parse(candidate);
    if (p && typeof p === "object") return p;
  } catch {
  }
  try {
    const p = JSON.parse(candidate.replace(/(?<!\\)\n(?=[^"]*")/g, "\\n"));
    if (p && typeof p === "object") return p;
  } catch {
  }
  return null;
}
function extractJsonAny(text) {
  if (!text) return null;
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const trySlice = (s, e) => s < 0 || e <= s ? null : (() => {
    try {
      return JSON.parse(t.slice(s, e + 1));
    } catch {
      return null;
    }
  })();
  const iObj = t.indexOf("{"), iArr = t.indexOf("[");
  if (iArr >= 0 && (iObj < 0 || iArr < iObj)) {
    const arr = trySlice(iArr, t.lastIndexOf("]"));
    if (arr) return arr;
  }
  return extractJson(text) || trySlice(iArr, t.lastIndexOf("]"));
}
function sanitizeMap(map) {
  const zones = Array.isArray(map.zones) ? map.zones.slice(0, 5) : [];
  const chests = Array.isArray(map.chests) ? map.chests.slice(0, 4) : [];
  const potions = Array.isArray(map.potions) ? map.potions.slice(0, 3) : [];
  const archetypes = Array.isArray(map.enemy_archetypes) ? map.enemy_archetypes.slice(0, 3) : [];
  return {
    theme: String(map.theme || "野外·清晨").slice(0, 40),
    narration: String(map.narration || "").slice(0, 400),
    zones: zones.map((z, i) => ({
      name: String(z?.name || `区域${i + 1}`).slice(0, 20),
      x: num(z?.x, 480, 40, 920),
      y: num(z?.y, 300, 120, 560),
      r: num(z?.r, 100, 60, 160),
      kind: ["safe", "danger", "loot", "quest"].includes(String(z?.kind)) ? String(z.kind) : "danger",
      desc: String(z?.desc || "").slice(0, 80)
    })),
    enemy_archetypes: archetypes.map((a, i) => ({
      id: String(a?.id || `enemy_${i + 1}`).slice(0, 32),
      name: String(a?.name || `敌人${i + 1}`).slice(0, 20),
      lv: num(a?.lv, 1, 1, 4),
      hp: num(a?.hp, 40, 30, 90),
      atk: num(a?.atk, 6, 4, 12),
      def: num(a?.def, 2, 0, 5),
      speed: num(a?.speed, 1.4, 0.8, 2),
      bounty: { exp: num(a?.bounty?.exp, 10, 6, 18), money: num(a?.bounty?.money, 8, 4, 14) },
      color: /^#[0-9a-f]{6}$/i.test(String(a?.color)) ? String(a.color) : "#9b3a3a"
    })),
    chests: chests.map((c) => ({
      x: num(c?.x, 700, 40, 920),
      y: num(c?.y, 200, 120, 560),
      tier: num(c?.tier, 1, 1, 3),
      loot: { exp: num(c?.loot?.exp, 15, 10, 30), money: num(c?.loot?.money, 12, 8, 25), item: String(c?.loot?.item || "").slice(0, 20) }
    })),
    potions: potions.map((p) => ({ x: num(p?.x, 300, 40, 920), y: num(p?.y, 420, 120, 560), heal: num(p?.heal, 40, 30, 60) })),
    waves: Array.isArray(map.waves) ? map.waves.slice(0, 3).map((w) => ({ archetype: String(w?.archetype || "enemy_1").slice(0, 32), count: num(w?.count, 3, 2, 4), interval: num(w?.interval, 600, 400, 900) })) : [{ archetype: "enemy_1", count: 3, interval: 600 }],
    notes: String(map.notes || "").slice(0, 200)
  };
}
function fallbackMap() {
  return sanitizeMap({
    theme: "野外·清晨",
    narration: "薄雾笼罩着这片荒野，远处传来低沉的嘶吼。收拢心神，活下去。",
    zones: [
      { name: "营地", x: 480, y: 300, r: 120, kind: "safe", desc: "相对开阔的临时营地" },
      { name: "荒地", x: 720, y: 420, r: 140, kind: "danger", desc: "视野开阔的危险荒地" },
      { name: "废墟", x: 240, y: 200, r: 110, kind: "loot", desc: "可能残留物资的废墟" }
    ],
    enemy_archetypes: [{ id: "enemy_1", name: "荒野游荡者", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 }, color: "#9b3a3a" }],
    chests: [
      { x: 240, y: 200, tier: 1, loot: { exp: 15, money: 12, item: "干粮" } },
      { x: 810, y: 180, tier: 2, loot: { exp: 20, money: 18, item: "急救包" } }
    ],
    potions: [{ x: 300, y: 420, heal: 40 }, { x: 660, y: 260, heal: 40 }],
    waves: [{ archetype: "enemy_1", count: 3, interval: 600 }],
    notes: "fallback map（LLM 不可用时）"
  });
}
function mergeMap(current, patch) {
  const merged = { ...current };
  for (const k of Object.keys(patch)) {
    if (patch[k] !== void 0 && patch[k] !== null && patch[k] !== "") merged[k] = patch[k];
  }
  return sanitizeMap(merged);
}
function sanitizeShop(out) {
  const goods = Array.isArray(out?.goods) ? out.goods.slice(0, 14) : [];
  const KINDS = ["consumable", "material", "equipment", "skill_book", "quest"];
  const RARITIES = ["common", "fine", "rare", "epic", "legend"];
  return {
    goods: goods.map((g, i) => ({
      name: pickStr(g?.name, `物资${i + 1}`).slice(0, 20),
      price: num(g?.price, 50, 1, 9999),
      kind: KINDS.includes(String(g?.kind)) ? String(g.kind) : "material",
      rarity: RARITIES.includes(String(g?.rarity)) ? String(g.rarity) : "common",
      heal: num(g?.heal, 0, 0, 200),
      desc: pickStr(g?.desc, "").slice(0, 60)
    }))
  };
}
function sanitizeQuests(out) {
  const QUEST_TYPES = ["kill", "gather", "escort", "deliver", "explore", "talk"];
  const QUEST_KINDS = ["kill", "gather", "arrive", "talk", "explore"];
  const rawList = Array.isArray(out) ? out : Array.isArray(out?.quests) ? out.quests : [];
  const quests = rawList.slice(0, 6).map((q, i) => {
    const objectives = (Array.isArray(q?.objectives) ? q.objectives : []).slice(0, 3).map((o) => {
      const kind = QUEST_KINDS.includes(String(o?.kind)) ? String(o.kind) : "kill";
      const obj = { kind, count: num(o?.count, 1, 1, 12) };
      const t = pickStr(o?.target, "").trim();
      if (t) obj.target = t.slice(0, 20);
      const m = pickStr(o?.map, "").trim();
      if (m) obj.map = m.slice(0, 40);
      if (o?.x !== void 0 && o?.y !== void 0) {
        obj.x = num(o.x, 0, -2e3, 2e3);
        obj.y = num(o.y, 0, -2e3, 2e3);
      }
      if (kind === "arrive" || kind === "explore") obj.radius = num(o?.radius, 4, 0.5, 40);
      if (o?.confirm === true) obj.confirm = true;
      const uid = pickStr(o?.uid, "").trim();
      if (uid) obj.uid = uid.slice(0, 24);
      return obj;
    });
    if (!objectives.length) objectives.push({ kind: "kill", target: "湮物", count: 3 });
    let type = pickStr(q?.type, "").trim();
    if (!QUEST_TYPES.includes(type)) {
      const k = String(objectives[0].kind);
      type = k === "kill" ? "kill" : k === "gather" ? "gather" : k === "talk" ? "talk" : k === "explore" ? "explore" : "deliver";
    }
    const reward = { exp: num(q?.reward?.exp, 60, 0, 400), money: num(q?.reward?.money, 40, 0, 300) };
    const items = (Array.isArray(q?.reward?.items) ? q.reward.items : []).slice(0, 2).map((it) => ({ name: pickStr(it?.name, "").trim().slice(0, 20), count: num(it?.count, 1, 1, 99) })).filter((it) => !!it.name);
    if (items.length) reward.items = items;
    const def = {
      id: pickStr(q?.id, "").trim().slice(0, 24) || `QAI${String(i + 1).padStart(2, "0")}`,
      title: pickStr(q?.title, "").trim().slice(0, 12) || `委托${i + 1}`,
      type,
      giver: pickStr(q?.giver, "任务板").trim().slice(0, 20) || "任务板",
      desc: pickStr(q?.desc, "").trim().slice(0, 200),
      level: num(q?.level, 1, 1, 60),
      objectives,
      reward
    };
    const map = pickStr(q?.map, "").trim();
    if (map) def.map = map.slice(0, 40);
    const tl = Math.round(num(q?.timeLimitTicks, 0, 0, 1e7));
    if (tl > 0) def.timeLimitTicks = tl;
    if (q?.repeat === true) def.repeat = true;
    return def;
  });
  return { quests };
}
async function aiChannel(context, input, aiConfigKey, caller = "") {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  return run(caller || "plugin-ai-channel", input, aiConfigKey);
}
async function pluginAgentRun(context, agentName, input) {
  const name = String(agentName || "").trim();
  if (name === "field-survival-map-gener") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_MAP_GENER);
    const parts = [];
    parts.push("【故事动态数据】\n" + String(input?.storyDigest || "（无）"));
    if (input?.currentMap) {
      parts.push("【当前地图 JSON（增量维护，只输出需变更字段）】\n" + JSON.stringify(sanitizeMap(input.currentMap)));
      parts.push("【变化摘要】\n" + String(input?.changeSummary || "（无）"));
    }
    const r = await aiChannel(context, {
      channel: "text",
      systemPrompt: sys,
      userPrompt: parts.join("\n\n"),
      timeoutMs: 15e3
    }, void 0, name);
    if (!r.ok) return { ok: false, error: r.error, output: fallbackMap() };
    const parsed = extractJson(String(r.output?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败", output: fallbackMap() };
    return { ok: true, output: input?.currentMap ? mergeMap(input.currentMap, parsed) : sanitizeMap(parsed) };
  }
  if (name === "field-survival-shop-gener") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_SHOP_GENER);
    const parts = [];
    parts.push("【故事动态数据】\n" + String(input?.storyDigest || "（无）"));
    parts.push("【常驻世界书条目】\n" + String(input?.worldBookDigest || "（无）"));
    parts.push("【用户参数卡】\n" + JSON.stringify(input?.playerCard || {}));
    const r = await aiChannel(context, {
      channel: "text",
      systemPrompt: sys,
      userPrompt: parts.join("\n\n"),
      timeoutMs: 3e4
    }, void 0, name);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = extractJson(String(r.output?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败" };
    return { ok: true, output: sanitizeShop(parsed) };
  }
  if (name === "field-survival-quest-gener") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_QUEST_GENER);
    const parts = [];
    parts.push("【故事动态数据】\n" + String(input?.storyDigest || "（无）"));
    parts.push(`【当前地图】${String(input?.mapName || "未知")}`);
    parts.push(`【玩家等级】${Number(input?.playerLevel ?? 1)}`);
    parts.push(`【需要生成数量】${Number(input?.count ?? 3)}`);
    parts.push("【已发布任务标题（不要重复）】\n" + (Array.isArray(input?.existingTitles) && input.existingTitles.length ? input.existingTitles.map(String).join("、") : "（无）"));
    const r = await aiChannel(context, {
      channel: "text",
      systemPrompt: sys,
      userPrompt: parts.join("\n\n"),
      timeoutMs: 2e4
    }, void 0, name);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = extractJsonAny(String(r.output?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败" };
    return { ok: true, output: sanitizeQuests(parsed) };
  }
  if (name === "field-survival-ai-brain") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_AI_BRAIN);
    const userPrompt = String(input?.userPrompt || "").trim();
    if (!userPrompt) return { ok: false, error: "AI 大脑缺少 userPrompt（插件前端未提供实时感知）" };
    const r = await aiChannel(context, {
      channel: "text",
      systemPrompt: sys,
      userPrompt,
      timeoutMs: 15e3
    }, void 0, name);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = extractJson(String(r.output?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败" };
    return { ok: true, output: parsed };
  }
  if (name === "task-speaker-agent") {
    const mode = String(input?.mode || "response").trim();
    const npcName = String(input?.npcName || "???").trim() || "???";
    const npcCard = input?.npcCard ?? null;
    const isNeutral = input?.isNeutral === true;
    const userText = input?.userText ?? null;
    const lastResp = String(input?.lastResp || "").trim();
    const ctxObj = input?.context || {};
    const roleHint = isNeutral ? "你是旁白 / 环境叙述者（描述场景氛围，不代替玩家发言）" : `你是角色「${npcName}」，正在与玩家面对面交谈`;
    const parts = [`【角色】${roleHint}`];
    if (npcCard) parts.push("【角色人设 / 参数卡】\n" + (typeof npcCard === "string" ? npcCard : JSON.stringify(npcCard)));
    parts.push("【故事背景】\n" + String(ctxObj.storyDigest || "（无）"));
    parts.push(`【玩家等级】${Number(ctxObj.playerLevel ?? 1)}`);
    parts.push(`【最近对话】${lastResp || "（无）"}`);
    parts.push(`【玩家本轮输入】${userText ? String(userText) : "（玩家没有说话，请你主动开腔推进对话）"}`);
    parts.push(mode === "options" ? '【输出要求】输出玩家此刻可以说的 3 句发言选项（站在玩家立场、简短口语化、每句 ≤ 20 字）。只输出一个 JSON 数组，例如 ["…","…","…"]，不要任何解释文字。' : `【输出要求】只输出「${npcName}」本轮的台词本身（1-3 句、口语化、有推进感），不要 JSON 包装、不要前缀标签、不要写"作为NPC"这类元说明。`);
    const formatOverride = mode === "options" ? '\n\n【本轮输出格式覆盖】忽略上文任何 JSON 对象格式要求。本轮只输出一个 JSON 字符串数组，包含 3 个玩家发言选项，例如 ["…","…","…"]。不要输出除该数组以外的任何文字。' : "\n\n【本轮输出格式覆盖】忽略上文任何 JSON 对象格式要求。本轮只输出纯台词文本本身（1-3 句），不要 JSON 包装、不要 speaker/content 字段、不要代码围栏、不要引号包裹。";
    const r = await aiChannel(context, {
      channel: "text",
      systemPrompt: `${String(input?.systemPrompt || "")}${formatOverride}`,
      userPrompt: parts.join("\n\n"),
      promptCode: input?.systemPrompt ? void 0 : "task-speaker-agent",
      // 插件没带提示词 → 宿主持有的任务模式提示词注册表
      timeoutMs: 15e3
    }, void 0, name);
    if (!r.ok) return { ok: false, error: r.error };
    const raw = String(r.output?.text ?? "").trim();
    const text = raw.replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").replace(/^"([\s\S]*)"$/, "$1").trim();
    if (!text) return { ok: false, error: "角色发言器返回空文本" };
    return { ok: true, output: { text } };
  }
  if (name === "field-survival-sprite-gener" || name === "convoy-doomsday-sprite-img") {
    const r = await aiChannel(context, { ...input, channel: "image", matting: true }, input?.aiConfigKey, name);
    if (!r.ok) return r;
    return { ok: true, output: { ...r.output || {}, matting: String(r.output?.matting || "skipped") } };
  }
  if (input?.channel === "image" || input?.prompt != null) {
    return aiChannel(context, { channel: "image", ...input }, input?.aiConfigKey, name);
  }
  if (input?.systemPrompt) {
    return aiChannel(context, {
      channel: "text",
      systemPrompt: String(input.systemPrompt),
      userPrompt: String(input.userPrompt ?? input.prompt ?? ""),
      parseJson: input?.parseJson,
      timeoutMs: input?.timeoutMs
    }, input?.aiConfigKey, name);
  }
  return { ok: false, error: `未知插件 agent: ${name}（宿主已不认识插件 agent 名，请在插件 pluginAgentClient 内实现）` };
}

// src/convoy/convoyMock.ts
var TEMPLATES = [
  { id: "ruins_city", type: "废墟城市", weather: ["雾", "夜", "阴"], time: ["黄昏", "夜"], narration: "坍塌的楼宇压住断裂的街道。", danger: 0.6, loot: 2 },
  { id: "highway", type: "高速公路", weather: ["晴", "沙暴"], time: ["午", "昏"], narration: "开裂的柏油路伸向天际。", danger: 0.55, loot: 1 },
  { id: "gas_station", type: "加油站", weather: ["任意"], time: ["晨", "昏"], narration: "歪斜的加油棚还立在路边。", danger: 0.35, loot: 2 },
  { id: "bridge_collapse", type: "桥梁塌方", weather: ["雨夜"], time: ["夜", "昏"], narration: "断桥悬在黑水河上。", danger: 0.7, loot: 1 },
  { id: "farmland", type: "郊野农田", weather: ["昏", "晨"], time: ["晨", "昏"], narration: "荒草没过田埂。", danger: 0.3, loot: 1 },
  // —— 2026-12-07 新增 6 路段模板：type 词与 terrain-list match.typesAny 对齐（雪原/城镇/村落/诡异副本/地下室/异空间）——
  { id: "snow_march", type: "雪原行军", weather: ["暴雪", "任意"], time: ["晨", "昏"], narration: "冰原上只余车队碾出的雪辙，远处的冰峰被风雪抹成灰影。", danger: 0.5, loot: 1 },
  { id: "survivor_town", type: "城镇安全区", weather: ["任意"], time: ["晨", "昏"], narration: "夯土墙圈出灯火，铁门后是末世里罕见的人声。", danger: 0.25, loot: 3 },
  { id: "village_rest", type: "村庄补给", weather: ["任意"], time: ["晨", "昏"], narration: "村口的果树还挂着果，孩童躲在篱笆后打量车队。", danger: 0.2, loot: 2 },
  { id: "haunt_rift", type: "诡异副本", weather: ["夜", "雾"], time: ["夜", "昏"], narration: "血红的地毯铺进黑暗，白骨在两侧排成迎宾的仪仗。", danger: 0.8, loot: 3 },
  { id: "basement_cache", type: "地下室物资", weather: ["任意"], time: ["晨", "昏"], narration: "防空洞的铁门虚掩着，火把照亮墙上手写的物资清单。", danger: 0.3, loot: 3 },
  { id: "void_gap", type: "异空间裂隙", weather: ["任意"], time: ["夜", "昏"], narration: "奥术蓝光在路面上流淌，前车的尾灯消失在折角的尽头。", danger: 0.65, loot: 3 }
];
var ARCHS = [
  { id: "enemy_wanderer", name: "游荡变异体", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 } },
  { id: "enemy_raider", name: "路霸", lv: 2, hp: 55, atk: 9, def: 3, speed: 1.2, bounty: { exp: 16, money: 14 } }
];
var SHOP_POOL = [
  { id: "food", name: "干粮", price: 12, icon: "🍞" },
  { id: "medkit", name: "急救包", price: 28, icon: "🧰" },
  { id: "fuel_can", name: "油桶", price: 22, icon: "🛢" },
  { id: "parts", name: "修理零件", price: 18, icon: "🔧" },
  { id: "blade", name: "近战武器", price: 40, icon: "🗡" }
];
var NPC_ARCH = [
  { id: "trader", attitude: "trade", desc: "愿意用物资交换瓶盖或零件" },
  { id: "rescue", attitude: "rescue", desc: "请求搭车，入队后可担任队员" },
  { id: "refugee", attitude: "neutral", desc: "谨慎观望，可能分享消息" },
  { id: "raider", attitude: "hostile", desc: "索要买路财，不给就动手" }
];
var NPC_NAMES = ["阿岚", "老周", "麦琪", "石头", "妮娜", "大块头", "口哨", "哑叔"];
var FORKS = [
  { branch: "north", label: "北行 · 废墟城区", desc: "搜刮物资概率高，可能遭遇路霸伏击" },
  { branch: "south", label: "南行 · 郊野农田", desc: "路况平缓油耗低，可遇到搭车幸存者" }
];
var WEATHER_FUEL = { 雾: 1.1, 夜: 1.2, 沙暴: 1.4, 雨夜: 1.3 };
function seedOf(db, seg, sessionId = "mock") {
  let h = 5381;
  const s = `${db.convoy.seedBase}|${sessionId}|${seg}`;
  for (let i = 0; i < s.length; i++) h = (h << 5) + h + s.charCodeAt(i) >>> 0;
  return h;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a += 1831565813;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function assemble(db, seg, neighbor) {
  const r = rng(seedOf(db, seg));
  const tplPool = db.templates.length ? db.templates : TEMPLATES;
  const archPool = db.archetypes.length ? db.archetypes : ARCHS;
  const tpl = tplPool[Math.floor(r() * tplPool.length)];
  const weather = tpl.weather[Math.floor(r() * tpl.weather.length)];
  const time = tpl.time[Math.floor(r() * tpl.time.length)];
  const danger = Number(tpl.danger ?? tpl.danger_bias ?? 0.4);
  const loot = Number(tpl.loot ?? tpl.loot_tier ?? 1);
  const risk = r() < danger ? "danger" : "safe";
  const arch = ARCHS[Math.floor(r() * ARCHS.length)];
  const enemies = [];
  if (risk === "danger") {
    enemies.push({ ...arch, count: 2 + Math.floor(r() * 3), placement: "entry" });
  } else if (r() < 0.5) {
    enemies.push({ ...arch, count: 1, placement: "loot-ambush" });
  }
  const exEnemies = [];
  if (archPool.length && archPool !== ARCHS && r() < 0.5) {
    const ex = archPool[Math.floor(r() * archPool.length)];
    exEnemies.push({ ...ex, count: 1 + Math.floor(r() * 2), placement: "entry" });
  }
  const chests = [];
  const chestCount = risk === "safe" ? 1 + Math.floor(r() * 2) : r() < 0.5 ? 1 : 0;
  for (let i = 0; i < chestCount; i++) {
    chests.push({ tier: loot, loot: { exp: 10 * loot, money: 8 * loot, item: "干粮" } });
  }
  const roll = r();
  const encounter = roll < 0.12 ? "fork" : roll < 0.28 ? "shop" : roll < 0.45 ? "npc" : "normal";
  const FORK_DIRS = ["北行", "南行", "东行", "西行", "高架", "河底隧道", "旧国道", "林间小道", "河滩便道", "废弃匝道"];
  const FORK_DESTS = ["废墟城区", "塌方隧道", "河边渡口", "加油站废墟", "工业区", "农田保护区", "山口哨站", "水库大坝", "旧商场", "高架桥下"];
  const forkN = 1 + Math.floor(r() * 3);
  const usedDir = /* @__PURE__ */ new Set();
  const forks = Array.from({ length: forkN }, (_, i) => {
    let di = Math.floor(r() * FORK_DIRS.length);
    while (usedDir.has(di)) di = (di + 1) % FORK_DIRS.length;
    usedDir.add(di);
    return {
      branch: `f${i + 1}`,
      label: `${FORK_DIRS[di]} · ${FORK_DESTS[Math.floor(r() * FORK_DESTS.length)]}`,
      desc: "路况不明，谨慎前行。"
    };
  });
  const exNpcPool = [];
  if (db.npcArchetypes.length && r() < 0.5) {
    const first = db.npcArchetypes[Math.floor(r() * db.npcArchetypes.length)];
    exNpcPool.push(first);
    if (db.npcArchetypes.length > 1) {
      let second = db.npcArchetypes[Math.floor(r() * db.npcArchetypes.length)];
      for (let k = 0; k < 4 && String(second?.id) === String(first?.id); k++) {
        second = db.npcArchetypes[Math.floor(r() * db.npcArchetypes.length)];
      }
      if (String(second?.id) !== String(first?.id)) exNpcPool.push(second);
    }
  }
  return {
    seg,
    seed: seedOf(db, seg),
    templateId: tpl.id,
    type: tpl.type,
    weather,
    time,
    risk,
    encounter,
    narration: tpl.narration,
    enemies,
    exEnemies,
    chests,
    forks,
    exNpcPool,
    prompt: `${tpl.type}｜${weather}｜${time}。${tpl.narration}`,
    refImages: neighbor?.imageUrl ? [neighbor.imageUrl] : [],
    imageUrl: null
  };
}
function damage(r, atk, def) {
  const base = Math.max(1, Math.round(atk * (0.85 + r() * 0.3)) - def);
  const crit = r() < 0.1;
  return { dmg: Math.max(1, Math.round(base * (crit ? 1.5 : 1))), crit };
}
function battleAuto(db, battle) {
  const r = rng(battle.seed);
  const reports = [];
  for (let round = 1; round <= 50; round++) {
    const log = [];
    const actors = [
      ...battle.enemies.filter((e) => e.hp > 0).map((e) => ["enemy", e]),
      ...battle.party.filter((a) => a.hp > 0).map((a) => ["ally", a])
    ];
    actors.sort((x, y) => (y[1].speed || 1) - (x[1].speed || 1) || (x[0] === "enemy" ? -1 : 1));
    for (const [side, u] of actors) {
      if (u.hp <= 0) continue;
      const targets = (side === "ally" ? battle.enemies : battle.party).filter((t) => t.hp > 0);
      if (!targets.length) break;
      const tgt = targets[0];
      const hit = damage(r, u.atk, tgt.def);
      tgt.hp = Math.max(0, tgt.hp - hit.dmg);
      log.push(`${u.name} → ${tgt.name} -${hit.dmg}${hit.crit ? "（暴击）" : ""}`);
    }
    const outcome = battle.enemies.every((e) => e.hp <= 0) ? "victory" : battle.party.every((a) => a.hp <= 0) ? "defeat" : "ongoing";
    reports.push({ round, outcome, log });
    if (outcome !== "ongoing") break;
  }
  const victory = battle.enemies.every((e) => e.hp <= 0);
  const rewards = victory ? {
    victory: true,
    exp: battle.enemies.reduce((s, e) => s + (e.bounty?.exp || 10), 0),
    money: battle.enemies.reduce((s, e) => s + (e.bounty?.money || 8), 0),
    kills: battle.enemies.length,
    items: []
  } : { victory: false, exp: 0, money: 0, items: [] };
  return { reports, rewards };
}
function handleConvoyMock(action, params, state) {
  const db = state.__convoyDb || (state.__convoyDb = {
    convoy: { current: 0, seedBase: "", window: {}, visited: {}, party: [], segment: null },
    fleet: [
      { id: "v1", name: "队长车", kind: "皮卡", fuel: 100, durability: 100, cargoCap: 6 },
      { id: "v2", name: "队友车", kind: "吉普", fuel: 100, durability: 100, cargoCap: 6 }
    ],
    shop: [],
    npc: null,
    fork: [],
    money: 128,
    battle: null,
    rewards: null,
    templates: [],
    archetypes: [],
    npcArchetypes: [],
    stylePrefix: ""
  });
  if (!Array.isArray(db.templates)) db.templates = [];
  if (!Array.isArray(db.archetypes)) db.archetypes = [];
  if (!Array.isArray(db.npcArchetypes)) db.npcArchetypes = [];
  if (typeof db.stylePrefix !== "string") db.stylePrefix = "";
  if (!Array.isArray(db.convoy.party)) db.convoy.party = [];
  const cv = db.convoy;
  const vehicleState = (v) => v.durability <= 0 || v.fuel <= 0 ? "broken" : v.durability < 30 ? "damaged" : "running";
  switch (action) {
    case "convoy_init": {
      cv.seedBase = String(params.seedBase ?? cv.seedBase ?? "");
      if (state.convoy && Array.isArray(state.convoy.party) && state.convoy.party.length) {
        cv.party = state.convoy.party;
      }
      if (Array.isArray(params.templates)) db.templates = params.templates.filter(Boolean);
      if (Array.isArray(params.archetypes)) db.archetypes = params.archetypes.filter(Boolean);
      if (Array.isArray(params.npcArchetypes)) db.npcArchetypes = params.npcArchetypes.filter(Boolean);
      if (typeof params.stylePrefix === "string" && params.stylePrefix) db.stylePrefix = params.stylePrefix;
      if (Array.isArray(params.vehicles) && params.vehicles.length) {
        db.fleet = params.vehicles.map((v, i) => ({
          id: String(v.id ?? `v${i + 1}`),
          name: String(v.name ?? `载具${i + 1}`),
          kind: String(v.kind ?? v.name ?? "载具"),
          fuel: Number(v.fuel ?? 100),
          durability: Number(v.durability ?? 100),
          cargoCap: Number(v.cargoCap ?? 6)
        }));
      }
      break;
    }
    case "convoy_drive": {
      const target = Number(params.target ?? 0);
      const pregen = params.pregen === true;
      if (!pregen) {
        cv.visited[String(cv.current)] = { ...cv.visited[String(cv.current)] || {}, lastVisited: cv.current };
        cv.current = target;
      }
      for (const seg of [target, target - 1, target + 1]) {
        const k = String(seg);
        if (!cv.window[k]) {
          const nb = cv.window[String(target)] || cv.window[String(seg - 1)] || cv.window[String(seg + 1)] || null;
          cv.window[k] = assemble(db, seg, nb);
        }
      }
      const vno = Math.round(Number(params.variant || 0));
      if (vno > 0) {
        const k = `${target}#${vno}`;
        if (!cv.window[k]) {
          const nb = cv.window[String(target)] || null;
          const m = assemble(db, target, nb);
          cv.window[k] = { ...m, seed: Number(m.seed || 0) + vno * 1019, forkVariant: vno };
        }
      }
      const keys = Object.keys(cv.window).map(Number).sort((a, b) => a - b);
      while (keys.length > 10) {
        const drop = cv.current - keys[0] >= keys[keys.length - 1] - cv.current ? keys[0] : keys[keys.length - 1];
        const meta = cv.window[String(drop)];
        cv.visited[String(drop)] = { ...cv.visited[String(drop)] || {}, ...meta, imageUrl: void 0 };
        delete cv.window[String(drop)];
        keys.splice(keys.indexOf(drop), 1);
      }
      cv.visited[String(target)] = { ...cv.visited[String(target)] || {}, seg: target, seed: seedOf(db, target) };
      if (!pregen) {
        cv.segment = cv.window[String(target)] || cv.visited[String(target)] || null;
        const curMeta = cv.window[String(target)];
        if (curMeta && Array.isArray(curMeta.forks) && curMeta.forks.length) {
          db.fork = JSON.parse(JSON.stringify(curMeta.forks));
        }
      }
      break;
    }
    case "convoy_register_segment": {
      const k = String(params.seg);
      cv.window[k] = { ...cv.window[k] || {}, ...params.meta || {} };
      cv.visited[k] = { ...cv.visited[k] || {}, ...cv.window[k], imageUrl: void 0 };
      break;
    }
    case "convoy_assemble_segment": {
      const seg = Number(params.seg ?? cv.current + 1);
      const nb = cv.window[String(seg - 1)] || cv.window[String(seg + 1)] || null;
      const meta = assemble(db, seg, nb);
      cv.window[String(seg)] = meta;
      cv.visited[String(seg)] = { ...cv.visited[String(seg)], ...meta, imageUrl: void 0 };
      break;
    }
    case "convoy_fleet": {
      const v = db.fleet.find((x) => x.id === params.vehicleId) || db.fleet[0];
      if (!v) break;
      if (params.op === "consume") v.fuel = Math.max(0, +(v.fuel - 6 * (WEATHER_FUEL[params.weather] || 1)).toFixed(1));
      else if (params.op === "damage") v.durability = Math.max(0, v.durability - Number(params.dmg || 5));
      else if (params.op === "repair" && Number(params.parts || 1) > 0) v.durability = Math.min(100, v.durability + Number(params.amount || 20));
      else if (params.op === "refuel" && Number(params.cans || 1) > 0) v.fuel = Math.min(100, v.fuel + Number(params.units || 30));
      break;
    }
    case "convoy_vehicle_summon": {
      const vid = String(params.vehicleId || "");
      state.entities = Array.isArray(state.entities) ? state.entities : [];
      if (!vid || state.entities.some((e) => e.id === `veh_${vid}`)) break;
      const me0 = state.entities.find((e) => e.side === "player");
      const px = Number(params.x ?? Number(me0?.x || 0) + 1.6);
      const py = Number(params.y ?? Number(me0?.y || 0) + 1.2);
      state.entities.push({
        id: `veh_${vid}`,
        side: "vehicle",
        name: String(params.name || "载具"),
        x: px,
        y: py,
        // ★ 2026-12-10 修复「召唤后载具不出现」：**vx/vy 必须给数值**。
        //   entry.ts step() 的积分阶段对**每个**实体做 `e.x + e.vx * TICK_DT_S`，
        //   载具实体若缺 vx/vy → `undefined * dt = NaN` → 坐标变 NaN →
        //   实体既画不出来（drawX/drawY = NaN），走近扫描（Math.hypot）也恒为 NaN，
        //   于是「召唤后看不见、也走不近、点不出驾驶/乘坐」。
        vx: 0,
        vy: 0,
        hp: Number(params.hp || 100),
        maxHp: Number(params.hpMax || params.hp || 100),
        mp: Number(params.mp || 0),
        maxMp: Number(params.mpMax || params.mp || 0),
        atk: Number(params.atk || 15),
        def: Number(params.def || 10),
        level: Number(params.level || 1),
        alive: true,
        facing: 90,
        customSprite: { image: String(params.image || ""), source: "vehicle", createdAt: Date.now() }
      });
      break;
    }
    case "convoy_vehicle_desummon": {
      const vid = String(params.vehicleId || "");
      state.entities = (state.entities || []).filter((e) => e.id !== `veh_${vid}`);
      if (state.vehicleRide?.vehicleId === vid) {
        state.vehicleRide = null;
        state.driverMoveTo = null;
      }
      break;
    }
    case "convoy_vehicle_fleet_remove": {
      const fid = String(params.fleetId || "").replace(/^fleet_/, "");
      if (fid) db.fleet = db.fleet.filter((f) => String(f?.id || "") !== fid);
      break;
    }
    case "convoy_vehicle_board": {
      if (params.op === "off") {
        state.vehicleRide = null;
        state.driverMoveTo = null;
        break;
      }
      const vid = String(params.vehicleId || "");
      if (!vid) break;
      state.vehicleRide = {
        vehicleId: vid,
        mode: String(params.mode || "drive"),
        driverNpc: params.driverNpc ? String(params.driverNpc) : null
      };
      state.driverMoveTo = null;
      break;
    }
    case "convoy_recruit": {
      const uid = String(params.uid || "");
      if (!uid) break;
      cv.recruited = Array.isArray(cv.recruited) ? cv.recruited : [];
      if (!cv.recruited.includes(uid)) cv.recruited.push(uid);
      state.entities = Array.isArray(state.entities) ? state.entities : [];
      const existing = state.entities.find((e) => String(e?.uid || e?.id || "") === uid);
      if (!existing) {
        const card = (state.npcs || []).find((n) => String(n?.uid || n?.id || "") === uid);
        const me1 = state.entities.find((e) => e.side === "player");
        state.entities.push({
          id: uid,
          uid,
          side: "ally",
          name: String(card?.name || params.name || uid),
          x: Number(me1?.x || 0) + 2,
          y: Number(me1?.y || 0) + 1.5,
          hp: Number(card?.hpCur || card?.hp || 60),
          maxHp: Number(card?.hpMax || 60),
          mp: Number(card?.mpCur || card?.mp || 20),
          maxMp: Number(card?.mpMax || 20),
          atk: Number(card?.atk || 10),
          def: Number(card?.def || 8),
          level: Number(card?.level || 1),
          alive: true,
          facing: 270,
          // ★ 招募 = 进队伍但不跟随
          noFollow: true
        });
      } else {
        existing.noFollow = true;
      }
      state.partyIds = Array.isArray(state.partyIds) ? state.partyIds : [];
      if (!state.partyIds.includes(uid)) state.partyIds.push(uid);
      break;
    }
    case "convoy_kick": {
      const uid = String(params.uid || "");
      cv.recruited = (cv.recruited || []).filter((x) => x !== uid);
      state.partyIds = (state.partyIds || []).filter((x) => String(x) !== uid);
      state.entities = (state.entities || []).filter(
        (e) => !(String(e?.uid || "") === uid && e.side === "ally")
      );
      if (state.vehicleRide?.driverNpc === uid) state.vehicleRide = { ...state.vehicleRide, driverNpc: null };
      break;
    }
    case "convoy_shop":
      if (params.op === "open") {
        const r = rng(Number(params.seed || 0));
        const picks = SHOP_POOL.filter(() => r() < 0.7).slice(0, 4);
        db.shop = (picks.length >= 3 ? picks : SHOP_POOL.slice(0, 3)).map((g) => ({ ...g, stock: 1 + Math.floor(r() * 3) }));
      } else {
        const it = db.shop.find((x) => x.id === params.itemId);
        if (it && it.stock > 0 && db.money >= it.price) {
          it.stock--;
          db.money -= it.price;
        }
      }
      break;
    case "convoy_npc":
      if (params.op === "meet") {
        const r = rng(Number(params.seed || 0));
        const pool = db.npcArchetypes.length ? db.npcArchetypes : NPC_ARCH;
        const a = pool[Math.floor(r() * pool.length)];
        db.npc = {
          ...a,
          name: String(a.name || NPC_NAMES[Math.floor(r() * NPC_NAMES.length)]),
          attitude: String(a.attitude || "neutral")
        };
      } else {
        const att = db.npc?.attitude;
        if (att === "rescue") {
          const joined = params.choice === "rescue";
          if (joined) state.__convoyDb.party = state.__convoyDb.party || [];
          db.npc = { ...db.npc, outcome: joined ? "rescue" : "neutral", joined };
          if (joined) {
            let gid = `v${Date.now().toString(36)}${Math.floor(Math.random() * 1679616).toString(36)}`;
            while (db.fleet.some((f) => String(f?.id || "") === gid)) {
              gid = `v${Date.now().toString(36)}${Math.floor(Math.random() * 1679616).toString(36)}`;
            }
            db.fleet.push({ id: gid, name: db.npc.name, kind: "随行", fuel: 80, durability: 80, cargoCap: 4 });
          }
        } else if (att === "hostile") {
          db.npc = { ...db.npc, outcome: params.choice === "fight" ? "fight" : "extorted", joined: false };
        } else {
          db.npc = { ...db.npc, outcome: params.choice === "trade" ? "trade" : "neutral", joined: false };
        }
      }
      break;
    case "convoy_fork": {
      const curSeg = cv.window[String(cv.current)];
      if (curSeg && Array.isArray(curSeg.forks) && curSeg.forks.length) {
        db.fork = JSON.parse(JSON.stringify(curSeg.forks));
      } else {
        const r = rng(Number(params.seed || 0));
        db.fork = [...FORKS].sort(() => r() - 0.5);
      }
      break;
    }
    case "convoy_battle":
      if (params.op === "start") {
        const segMeta = params.segMeta || cv.window[String(cv.current)] || {};
        const enemies = [];
        let idx = 0;
        const battleGroups = [
          ...segMeta.enemies || [],
          ...Array.isArray(segMeta.exEnemies) ? segMeta.exEnemies : []
        ];
        for (const g of battleGroups) {
          for (let i = 0; i < Number(g.count || 1); i++) {
            enemies.push({ id: `e${++idx}`, name: g.name, lv: g.lv, hp: g.hp, maxHp: g.hp, atk: g.atk, def: g.def, speed: g.speed, bounty: g.bounty, dropTable: g.dropTable });
          }
        }
        db.battle = enemies.length ? {
          seg: segMeta.seg,
          seed: Number(segMeta.seed || 0),
          party: [{ id: "p1", name: "队长", hp: 120, maxHp: 120, atk: 14, def: 5, speed: 1.5 }],
          enemies
        } : null;
      } else if (params.op === "round" && db.battle) {
        const one = battleAuto(db, JSON.parse(JSON.stringify(db.battle)));
        db.battle = null;
        db.rewards = one.rewards;
      } else if (params.op === "auto") {
        if (db.battle) {
          const { rewards } = battleAuto(db, db.battle);
          if (rewards.victory) {
            db.money += rewards.money;
            const k = String(db.battle.seg ?? cv.current);
            cv.visited[k] = { ...cv.visited[k] || {}, battle: { kills: rewards.kills, exp: rewards.exp, money: rewards.money } };
          }
          db.battle = null;
          db.rewards = rewards;
        }
      }
      break;
    case "convoy_seg_enter": {
      const segN = Number(params.seg ?? cv.current);
      const prev = Array.isArray(state.chests) ? state.chests : [];
      state.chests = prev.filter((c) => !String(c?.id || "").startsWith("chest_seg_"));
      const ambushArch = (cv.segment?.enemies || []).find((g) => g.placement === "loot-ambush") || null;
      (Array.isArray(params.chests) ? params.chests : []).forEach((c, i) => {
        state.chests.push({
          id: `chest_seg_${segN}_${i}`,
          x: Number(c.x) || 0,
          y: Number(c.y) || 0,
          opened: false,
          tier: Number(c.tier || 1),
          loot: c.loot || { exp: 10, money: 8, item: "干粮" },
          ambush: Math.max(0, Number(c.ambush || 0)),
          ambushArch: ambushArch ? { name: ambushArch.name, lv: ambushArch.lv, hp: ambushArch.hp, atk: ambushArch.atk, def: ambushArch.def, bounty: ambushArch.bounty } : null,
          seg: segN
        });
      });
      break;
    }
    default:
      return;
  }
  state.convoy = JSON.parse(JSON.stringify(cv));
  state.fleet = JSON.parse(JSON.stringify(db.fleet));
  state.shop = db.shop;
  state.npc = db.npc;
  state.fork = db.fork;
  state.money = db.money;
  state.battle = db.battle;
  state.rewards = db.rewards;
  state.recruited = JSON.parse(JSON.stringify(cv.recruited || []));
}

// src/convoy/segmentLayout.ts
var SEGMENT_LAYOUT_CFG = {
  /** 画布总行数（纵向 20 格，游戏视口按此渲染，固定不动） */
  height: 20,
  /** 天空行数：行 0..skyRows-1 为天空，地面自 skyRows 行起铺 */
  skyRows: 3,
  /** 底部密墙带行数（占最后一行，行 height-1） */
  bottomWallRows: 1,
  /** 可走带行数区间：每段采样一次（8 = 旧口径，16 = 拉满到天空墙根） */
  walkRows: { min: 8, max: 16 },
  /** 路面行数区间：每段采样一次，居中放进可走带（3 = 旧口径 9~12 的 4 行近似，5 = 旧 wide） */
  roadRows: { min: 3, max: 6 },
  /** 弯路概率（0~1）：命中后路面走正弦曲线，未命中保持直路 */
  curvedChance: 0.5,
  /** 路段长度（列数 = 米）硬区间：spec.width 必须夹进这里（上限 10000） */
  widthCols: { min: 40, max: 1e4 },
  /** 未显式指定宽度时的默认采样区间（旧行为 110~150） */
  widthColsDefault: { min: 110, max: 150 },
  /** 弯路振幅区间（行）：命中弯路时路面中心摆动幅度 */
  curveAmp: { min: 1, max: 3 }
};
var clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
var randInt = (rng2, lo, hi) => lo + Math.floor(rng2() * Math.max(1, hi - lo + 1));
function sampleSegmentLayout(rng2, width) {
  const { height, skyRows, bottomWallRows } = SEGMENT_LAYOUT_CFG;
  const lo = skyRows;
  const hi = height - bottomWallRows - 1;
  const maxWalk = hi - lo + 1;
  const walkRows = randInt(rng2, SEGMENT_LAYOUT_CFG.walkRows.min, Math.min(SEGMENT_LAYOUT_CFG.walkRows.max, maxWalk));
  const center = Math.round((lo + hi) / 2);
  const jitter = randInt(rng2, -2, 2);
  let walkTop = clamp(center - Math.floor(walkRows / 2) + jitter, lo, hi - walkRows + 1);
  let walkBot = walkTop + walkRows - 1;
  const maxHalf = Math.max(1, Math.floor((walkRows - 2 - 1) / 2));
  const roadHalf = clamp(
    Math.floor(randInt(rng2, SEGMENT_LAYOUT_CFG.roadRows.min, SEGMENT_LAYOUT_CFG.roadRows.max) / 2),
    1,
    maxHalf
  );
  const curved = rng2() < SEGMENT_LAYOUT_CFG.curvedChance;
  const curveAmp = curved ? clamp(randInt(rng2, SEGMENT_LAYOUT_CFG.curveAmp.min, SEGMENT_LAYOUT_CFG.curveAmp.max), 0, Math.max(0, Math.floor((walkRows - 1) / 2) - roadHalf - 1)) : 0;
  return {
    walkTop,
    walkBot,
    roadHalf,
    curved,
    curveAmp,
    curvePhase: rng2() * Math.PI * 2,
    curveFreq: 1.5 + rng2() * 1.5
    // 1.5~3 个弯
  };
}
function layoutCenterCurve(l, width, roadHalf = l.roadHalf) {
  const mid = (l.walkTop + l.walkBot) / 2;
  const lo = l.walkTop + roadHalf + 1, hi = l.walkBot - roadHalf - 1;
  const clampLo = lo <= hi ? lo : Math.round(mid), clampHi = lo <= hi ? hi : Math.round(mid);
  const out = [];
  for (let c = 0; c < width; c++) {
    const t = width <= 1 ? 0 : c / (width - 1);
    const off = l.curved ? Math.sin(t * Math.PI * 2 * l.curveFreq + l.curvePhase) * l.curveAmp : 0;
    out.push(Math.max(clampLo, Math.min(clampHi, Math.round(mid + off))));
  }
  return out;
}

// src/convoy/segmentMap.ts
var G = {
  grass: 7865,
  grassAlt: 7985,
  grassEdge: 7866,
  dirt: 9298,
  brick: 9305,
  wall: 7858,
  tree: 7356,
  water: 8298,
  chest: 58,
  portal: 7905
};
var H = SEGMENT_LAYOUT_CFG.height;
var SEG_WALK_TOP = 7;
var SEG_WALK_BOT = 14;
var BLOCKING_GIDS = /* @__PURE__ */ new Set([G.tree, G.water]);
function segmentBandMask(w, h = H, walkTop = SEG_WALK_TOP, walkBot = SEG_WALK_BOT) {
  const mask = new Array(w * h).fill(0);
  for (let r = 0; r < h; r++) {
    if (r >= walkTop && r <= walkBot) continue;
    mask.fill(1, r * w, r * w + w);
  }
  return mask;
}

// src/convoy/terrainCompose.ts
var SEM = {
  SKY: "SKY",
  HORIZON: "HORIZON",
  GRASS: "GRASS",
  GRASS_ALT: "GRASS_ALT",
  ROAD: "ROAD",
  ROAD_WORN: "ROAD_WORN",
  WATER: "WATER",
  RUBBLE: "RUBBLE",
  WALL: "WALL",
  // 密带（树墙/建筑墙），视觉 + 行带掩码负责阻挡
  WALL_GAP: "WALL_GAP",
  // 密带上的视线缺口（草地，仍被行带掩码挡住）
  LANDMARK: "LANDMARK"
};
var BLOCKING_SEM = /* @__PURE__ */ new Set([SEM.WATER, SEM.LANDMARK]);
var SOLID_LANDMARKS = /* @__PURE__ */ new Set(["wall", "fence", "rock", "treeCluster"]);
var ROAD_PATHS = ["narrow", "normal", "wide"];
var ROAD_SHAPES = ["straight", "gentle", "winding", "dip"];
var ROAD_SURFACES = ["dirt", "brick", "gravel"];
var ROAD_CONDITIONS = ["intact", "worn", "broken"];
var BAND_DENSITY = ["open", "gapped", "thick", "dense"];
var SCATTER = ["sparse", "normal", "lush"];
var LM_SIDES = ["north", "south", "road"];
var LM_SIZES = ["small", "medium", "large"];
var BEAT_WHO = ["npc", "chest", "ambush", "enemy", "trap"];
var BEAT_WHERE = ["roadside", "behind_cover", "open_road", "dead_end"];
var ComposeError = class extends Error {
};
function mulberry(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a += 1831565813;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
var H2 = SEGMENT_LAYOUT_CFG.height;
var SKY_ROWS = SEGMENT_LAYOUT_CFG.skyRows;
function validateBlueprint(bp, landmarkKinds) {
  const bad = [];
  if (!bp || typeof bp !== "object") return ["非对象"];
  const b = bp;
  const road = b.road;
  if (!road || typeof road !== "object") return ["缺 road"];
  if (!ROAD_PATHS.includes(road.path)) bad.push(`road.path=${road.path}`);
  if (!ROAD_SHAPES.includes(road.shape)) bad.push(`road.shape=${road.shape}`);
  if (!ROAD_SURFACES.includes(road.surface)) bad.push(`road.surface=${road.surface}`);
  if (!ROAD_CONDITIONS.includes(road.condition)) bad.push(`road.condition=${road.condition}`);
  if (!Array.isArray(b.zones) || b.zones.length < 2 || b.zones.length > 4) bad.push("zones 数量");
  else {
    let end = 0;
    for (const z of b.zones) {
      const sp = z?.span;
      if (!Array.isArray(sp) || sp.length !== 2 || Math.abs(sp[0] - end) > 0.02 || !(sp[1] > sp[0])) bad.push("span 不相接");
      end = Array.isArray(sp) && sp.length === 2 ? Number(sp[1]) : end;
      if (!BAND_DENSITY.includes(z?.north) || !BAND_DENSITY.includes(z?.south) || !SCATTER.includes(z?.scatter)) bad.push("zone 枚举");
    }
    if (Math.abs(end - 1) > 0.02) bad.push("span 未到 1");
  }
  if (!Array.isArray(b.landmarks) || b.landmarks.length > 6) bad.push("landmarks");
  else for (const lm of b.landmarks) {
    if (!lm || typeof lm !== "object" || !landmarkKinds.has(lm.kind) || !LM_SIDES.includes(lm.side) || !LM_SIZES.includes(lm.size) || typeof lm.at !== "number" || lm.at < 0 || lm.at > 1) {
      bad.push(`landmark ${lm && lm.kind}`);
    }
  }
  if (!Array.isArray(b.beats)) bad.push("beats");
  else for (const bt of b.beats) {
    const near = bt?.near;
    if (!bt || typeof bt !== "object" || !BEAT_WHO.includes(bt.who) || !BEAT_WHERE.includes(bt.where) || typeof bt.at !== "number" || bt.at < 0 || bt.at > 1 || !(near === null || Number.isInteger(near) && near >= 0 && near < (b.landmarks?.length ?? 0))) {
      bad.push(`beat ${bt && bt.who}`);
    }
  }
  return bad;
}
function repairBlueprint(bp) {
  if (!bp || typeof bp !== "object") return bp;
  const b = { ...bp };
  if (Array.isArray(b.beats)) {
    const lmLen = Array.isArray(b.landmarks) ? b.landmarks.length : 0;
    b.beats = b.beats.filter((bt) => bt && typeof bt === "object" && BEAT_WHO.includes(String(bt.who))).map((bt) => {
      const out = { ...bt };
      if (!BEAT_WHERE.includes(String(out.where))) out.where = "roadside";
      const at = Number(out.at);
      out.at = Number.isFinite(at) ? Math.max(0, Math.min(1, at)) : 0.5;
      const near = out.near;
      if (near === null || near === void 0) out.near = null;
      else {
        const n = Number(near);
        out.near = Number.isInteger(n) && n >= 0 && n < lmLen ? n : null;
      }
      return out;
    });
  }
  return b;
}
function alignBeats(beats, meta, seed) {
  const rng2 = mulberry(seed ^ 20907);
  const want = {
    enemy: Math.max(0, Array.isArray(meta.enemies) ? meta.enemies.reduce((n, g) => n + Math.max(1, Number(g?.count || 1)), 0) : 0),
    chest: Math.max(0, Math.min(3, Array.isArray(meta.chests) ? meta.chests.length : 0)),
    npc: Math.max(0, Number(meta.npcs || 0))
  };
  const bucket = (who) => who === "ambush" || who === "enemy" ? "enemy" : who === "trap" ? "enemy" : who;
  const out = beats.filter((b) => b && typeof b === "object").slice();
  const have = { enemy: 0, chest: 0, npc: 0 };
  for (const b of out) have[bucket(b.who)] = (have[bucket(b.who)] || 0) + 1;
  for (const key of Object.keys(want)) {
    while (have[key] > want[key] && out.length) {
      for (let i = out.length - 1; i >= 0; i--) {
        if (bucket(out[i].who) === key) {
          out.splice(i, 1);
          have[key]--;
          break;
        }
      }
    }
  }
  for (const key of Object.keys(want)) {
    while (have[key] < want[key]) {
      const n = want[key];
      const slot = (have[key] + 0.5) / n;
      out.push({
        at: Math.max(0.05, Math.min(0.95, slot + (rng2() - 0.5) * 0.12)),
        who: key === "enemy" ? "enemy" : key,
        where: key === "npc" ? "roadside" : key === "chest" ? "roadside" : "open_road",
        near: null
      });
      have[key]++;
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
function zoneAt(zones, t) {
  for (const z of zones) if (t >= z.span[0] && t < z.span[1]) return z;
  return zones[zones.length - 1];
}
function roadCenterCurve(shape, layout, width, roadHalf) {
  const base = layoutCenterCurve(layout, width);
  const mid = (layout.walkTop + layout.walkBot) / 2;
  const out = [];
  for (let c = 0; c < width; c++) {
    const t = width <= 1 ? 0 : c / (width - 1);
    let off = 0;
    if (shape === "gentle") off = Math.sin(t * Math.PI + layout.curvePhase) * 0.7;
    else if (shape === "winding") off = Math.sin(t * Math.PI * 2.2 + layout.curvePhase) * 1 + Math.sin(t * Math.PI * 5.1 + layout.curvePhase * 2) * 0.3;
    else if (shape === "dip") off = Math.exp(-((t - 0.5) ** 2) / 0.02) * 1.2;
    const hi = layout.walkBot - roadHalf - 1, lo = layout.walkTop + roadHalf + 1;
    const clampLo = lo <= hi ? lo : Math.round(mid), clampHi = lo <= hi ? hi : Math.round(mid);
    out.push(Math.max(clampLo, Math.min(clampHi, Math.round(mid + off))));
  }
  return shape === "straight" ? base : out;
}
var PATH_HALF = { narrow: 1, normal: 2, wide: 3 };
var WEAR_P = { intact: 0.06, worn: 0.16, broken: 0.3 };
var SCATTER_P = { sparse: 0.05, normal: 0.12, lush: 0.22 };
var LM_LEN = { small: [1, 2], medium: [2, 4], large: [4, 6] };
function compose(bp, ctx) {
  const W = Math.max(SEGMENT_LAYOUT_CFG.widthCols.min, Math.min(SEGMENT_LAYOUT_CFG.widthCols.max, ctx.width | 0));
  const Hh = ctx.height || H2;
  const rng2 = mulberry(ctx.seed || 1);
  const solid = ctx.solidKinds || SOLID_LANDMARKS;
  const sem = new Array(W * Hh).fill(SEM.SKY);
  const put = (c, r, s) => {
    if (c >= 0 && c < W && r >= 0 && r < Hh) sem[r * W + c] = s;
  };
  const at = (c, r) => sem[r * W + c];
  const layout = sampleSegmentLayout(mulberry((ctx.seed || 1) ^ 335597), W);
  const { walkTop, walkBot } = layout;
  const curvedShape = layout.curved ? bp.road.shape === "straight" ? "gentle" : bp.road.shape : "straight";
  const center = roadCenterCurve(curvedShape, layout, W, Math.min(PATH_HALF[bp.road.path] ?? 2, Math.max(1, Math.floor((walkBot - walkTop - 1) / 2))));
  const half = Math.min(PATH_HALF[bp.road.path] ?? 2, Math.max(1, Math.floor((walkBot - walkTop - 1) / 2)));
  const wearP = WEAR_P[bp.road.condition] ?? 0.15;
  for (let c = 0; c < W; c++) {
    const t = c / Math.max(1, W - 1);
    const z = zoneAt(bp.zones, t);
    put(c, SKY_ROWS, SEM.HORIZON);
    const band = (r, density, scatter) => {
      let s;
      if (density === "dense") s = SEM.WALL;
      else if (density === "thick") s = rng2() < 0.9 ? SEM.WALL : SEM.WALL_GAP;
      else if (density === "gapped") s = c % 9 < 6 ? SEM.WALL : SEM.WALL_GAP;
      else s = rng2() < 0.25 ? SEM.WALL : SEM.WALL_GAP;
      if (s === SEM.WALL_GAP) s = rng2() < SCATTER_P[scatter] ? SEM.GRASS_ALT : SEM.GRASS;
      put(c, r, s);
    };
    for (let r = SKY_ROWS + 1; r < walkTop; r++) band(r, z.north, z.scatter);
    for (let r = walkBot + 1; r < Hh - 1; r++) band(r, z.south, z.scatter);
    put(c, Hh - 1, SEM.WALL);
  }
  const wearSeed = mulberry((ctx.seed || 1) ^ 48879);
  const wearRun = new Array(W).fill(false);
  {
    let c = 0;
    while (c < W) {
      const len = 2 + Math.floor(wearSeed() * 4);
      const on = wearSeed() < wearP;
      for (let i = 0; i < len && c + i < W; i++) wearRun[c + i] = on;
      c += len;
    }
  }
  for (let c = 0; c < W; c++) {
    const t = c / Math.max(1, W - 1);
    const z = zoneAt(bp.zones, t);
    const c0 = center[c];
    for (let r = walkTop; r <= Math.min(walkBot, Hh - 2); r++) {
      const onRoad = Math.abs(r - c0) <= half;
      if (onRoad) {
        const edge = Math.abs(r - c0) === half;
        const worn = wearRun[c] && (edge ? rng2() < 0.5 : rng2() < 0.8);
        put(c, r, worn ? SEM.ROAD_WORN : SEM.ROAD);
      } else {
        put(c, r, rng2() < SCATTER_P[z.scatter] ? SEM.GRASS_ALT : SEM.GRASS);
      }
    }
  }
  const base = sem.slice();
  const landmarks = [];
  const taken = /* @__PURE__ */ new Set();
  const rhythm = (x) => x + 0.04 * Math.sin(x * Math.PI * 3 + rng2() * 0);
  for (const lm of bp.landmarks) {
    const [lo, hi] = LM_LEN[lm.size] || LM_LEN.medium;
    const len = lo + Math.floor(rng2() * (hi - lo + 1));
    let col = Math.round(Math.max(0.02, Math.min(0.98, rhythm(lm.at))) * (W - len - 2)) + 1;
    for (let k = 0; k < 12 && [...Array(len)].some((_, i) => taken.has(col + i)); k++) {
      col = 1 + Math.floor(rng2() * (W - len - 2));
    }
    const c0 = center[col] ?? 10;
    const row = lm.side === "north" ? c0 - half - 1 : lm.side === "south" ? c0 + half + 1 : c0;
    const solidLm = solid.has(lm.kind);
    for (let i = 0; i < len; i++) {
      put(col + i, row, SEM.LANDMARK);
      taken.add(col + i);
    }
    landmarks.push({ kind: lm.kind, side: lm.side, col, row, len, solid: solidLm });
  }
  const anchors = [];
  for (const bt of bp.beats) {
    const col = Math.max(2, Math.min(W - 3, Math.round(bt.at * (W - 4)) + 2));
    const c0 = center[col] ?? 10;
    let row = c0;
    if (bt.where === "roadside") row = rng2() < 0.5 ? c0 - half - 1 : c0 + half + 1;
    else if (bt.where === "behind_cover") {
      const near = bt.near != null ? landmarks[bt.near] : null;
      const base2 = near ? near.col + near.len : col;
      row = (near?.row ?? c0 - half - 1) + (near && near.row > c0 ? 1 : -1) * 0;
      anchors.push({ who: bt.who, where: bt.where, col: Math.max(2, Math.min(W - 3, base2)), row: clampRow(near ? near.side === "south" ? near.row - 1 : near.row + 1 : row), near: bt.near });
      continue;
    } else if (bt.where === "dead_end") row = c0 + half;
    anchors.push({ who: bt.who, where: bt.where, col, row: clampRow(row), near: bt.near });
  }
  function clampRow(r) {
    return Math.max(walkTop, Math.min(walkBot, r));
  }
  const blocked = segmentBandMask(W, Hh, walkTop, walkBot);
  for (let r = walkTop; r <= Math.min(walkBot, Hh - 1); r++) {
    for (let c = 0; c < W; c++) {
      const s = at(c, r);
      if (s === SEM.WATER) blocked[r * W + c] = 1;
      else if (s === SEM.LANDMARK) {
        const lm = landmarks.find((x) => c >= x.col && c < x.col + x.len && x.row === r);
        if (lm?.solid) blocked[r * W + c] = 1;
      }
    }
  }
  for (let r = SKY_ROWS; r < Hh; r++) {
    for (let c = 0; c < W; c++) if (!at(c, r)) throw new ComposeError(`行 ${r} 列 ${c} 无语义`);
  }
  for (let c = 0; c < W; c++) {
    let road = false;
    for (let r = walkTop; r <= walkBot; r++) {
      const s = at(c, r);
      if (s === SEM.ROAD || s === SEM.ROAD_WORN) {
        road = true;
        break;
      }
    }
    if (!road) throw new ComposeError(`列 ${c} 可走带内无路面`);
  }
  const free = (c, r) => r >= walkTop && r <= walkBot && !blocked[r * W + c];
  const seen = new Uint8Array(W * Hh);
  const q = [];
  for (let r = walkTop; r <= walkBot; r++) if (free(2, r)) {
    seen[r * W + 2] = 1;
    q.push(r * W + 2);
  }
  for (let k = 0; k < q.length; k++) {
    const i = q[k], r = i / W | 0, c = i % W;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = c + dc, nr = r + dr;
      if (!free(nc, nr) || seen[nr * W + nc]) continue;
      seen[nr * W + nc] = 1;
      q.push(nr * W + nc);
    }
  }
  let reachExit = false;
  for (let r = walkTop; r <= walkBot; r++) if (seen[r * W + (W - 3)]) reachExit = true;
  if (!reachExit) throw new ComposeError("出生列到出口列不连通");
  for (const a of anchors) {
    if (blocked[a.row * W + a.col]) throw new ComposeError(`锚点 ${a.who}@${a.col},${a.row} 落在阻挡格`);
  }
  return { sem, base, blocked, landmarks, anchors, roadCenter: center, layout, width: W, height: Hh };
}

// src/convoy/terrainMaterials.ts
var SURFACE_PAIR = {
  dirt: ["dirt", "dirtAlt"],
  brick: ["dirtAlt", "dirt"],
  gravel: ["dirtAlt", "dirt"]
};
var LANDMARK_DRAW = {
  wall: "propsWall",
  fence: "propsWall",
  fenceWood: "propsWall",
  brokenWall: "propsWall",
  barricade: "propsWall",
  wreck: "propsWall",
  collapsedBuilding: "propsWall",
  sandbag: "propsWall",
  streetLamp: "propsWall",
  cart: "propsWall",
  silo: "propsWall",
  well: "propsWall",
  tractor: "propsWall",
  shrine: "propsWall",
  tent: "propsWall",
  watchtower: "propsWall",
  rock: "propsTree",
  boulder: "propsTree",
  treeCluster: "propsTree",
  bigTree: "propsTree",
  bush: "propsTree",
  stump: "propsTree",
  fallenLog: "propsTree",
  scarecrow: "propsTree",
  haystack: "propsTree",
  rubblePile: "groundRubble",
  crater: "groundRubble",
  campfire: "groundRubble",
  water: "groundWater",
  stream: "groundWater"
};
function pick(arr, fallback, c, r, seed, salt) {
  if (!arr || !arr.length) return fallback;
  if (arr.length === 1) return arr[0];
  const h = (Math.imul(c + 1, 2654435761) ^ Math.imul(r + 1, 40503) ^ Math.imul(seed | 0, 971) ^ Math.imul(salt, 6151)) >>> 0;
  return arr[h % arr.length];
}
function applyMaterialA(res, pal, surface, seed, tiles) {
  const { sem, base, width: W, height: H3, landmarks } = res;
  const t = tiles || {};
  const ground = new Array(W * H3).fill(0);
  const props = new Array(W * H3).fill(0);
  const rng2 = mulberry(seed ^ 40503);
  const [mainKey, wornKey] = SURFACE_PAIR[surface] || SURFACE_PAIR.dirt;
  const main = pal[mainKey] ?? pal.dirt;
  const worn = pal[wornKey] ?? pal.dirtAlt;
  const isRoad = (s) => s === SEM.ROAD || s === SEM.ROAD_WORN;
  const lmAt = /* @__PURE__ */ new Map();
  for (const lm of landmarks) {
    const sprite = pick(t.landmark?.[lm.kind], 0, lm.col, lm.row, seed, 11);
    for (let i = 0; i < lm.len; i++) lmAt.set(lm.row * W + lm.col + i, { kind: lm.kind, sprite });
  }
  const bandGid = pick(t.band, pal.tree, 0, 0, seed, 6);
  const grassAt = (c, r, alt) => alt ? pick(t.grassAlt, pal.grassAlt, c, r, seed, 2) : pick(t.grass, pal.grass, c, r, seed, 1);
  for (let r = 0; r < H3; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      const s = sem[i];
      if (s === SEM.SKY) continue;
      const kind = lmAt.get(i)?.kind;
      if (s === SEM.LANDMARK && kind) {
        const sprite = lmAt.get(i).sprite;
        const under = base[i];
        if (under === SEM.ROAD || under === SEM.ROAD_WORN) {
          ground[i] = under === SEM.ROAD ? pick(t.roadMain, main, c, r, seed, 3) : pick(t.roadWorn, worn, c, r, seed, 4);
        } else if (under === SEM.WATER) ground[i] = pal.water;
        else ground[i] = grassAt(c, r, under === SEM.GRASS_ALT);
        if (sprite) {
          props[i] = sprite;
        } else {
          const draw = LANDMARK_DRAW[kind] ?? "propsWall";
          if (draw === "propsWall") props[i] = pal.wall;
          else if (draw === "propsTree") props[i] = pal.tree;
          else if (draw === "groundRubble") ground[i] = pal.dirtAlt;
          else ground[i] = pal.water;
        }
        continue;
      }
      switch (s) {
        case SEM.HORIZON:
          ground[i] = pick(t.edge, pal.grassEdge, c, r, seed, 5);
          break;
        case SEM.WALL:
          ground[i] = grassAt(c, r, rng2() < 0.2);
          props[i] = bandGid;
          break;
        case SEM.WALL_GAP:
        case SEM.GRASS:
        case SEM.GRASS_ALT: {
          const nearRoad = c > 0 && isRoad(sem[i - 1]) || c < W - 1 && isRoad(sem[i + 1]) || r > 0 && isRoad(sem[i - W]) || r < H3 - 1 && isRoad(sem[i + W]);
          if (nearRoad) ground[i] = pick(t.edge, pal.grassEdge, c, r, seed, 5);
          else ground[i] = grassAt(c, r, s === SEM.GRASS_ALT || rng2() < 0.12);
          if (t.scatter?.length && rng2() < 0.07) props[i] = pick(t.scatter, 0, c, r, seed, 7);
          break;
        }
        case SEM.ROAD:
          ground[i] = surface === "gravel" && rng2() < 0.45 ? pick(t.roadWorn, worn, c, r, seed, 4) : pick(t.roadMain, main, c, r, seed, 3);
          break;
        case SEM.ROAD_WORN: {
          const baseW = surface === "gravel" && rng2() < 0.45 ? pick(t.roadMain, main, c, r, seed, 3) : pick(t.roadWorn, worn, c, r, seed, 4);
          ground[i] = rng2() < 0.22 ? pick(t.crack, baseW, c, r, seed, 8) : baseW;
          break;
        }
        case SEM.RUBBLE:
          ground[i] = pal.dirtAlt;
          break;
        case SEM.WATER:
          ground[i] = pal.water;
          break;
        default:
          ground[i] = pal.grass;
          break;
      }
    }
  }
  return { ground, props };
}
function allowedGids(ref) {
  const out = /* @__PURE__ */ new Set([0]);
  for (const v of Object.values(ref?.palette || {})) if (typeof v === "number") out.add(v);
  const t = ref?.tiles || {};
  for (const [k, v] of Object.entries(t)) {
    if (k === "landmark") {
      for (const arr of Object.values(v || {})) if (Array.isArray(arr)) for (const g of arr) out.add(Number(g));
    } else if (Array.isArray(v)) for (const g of v) out.add(Number(g));
  }
  return out;
}
function makeTilesetB(mb) {
  return {
    firstgid: 1,
    image: mb.atlas,
    columns: mb.columns,
    imagewidth: mb.columns * 32,
    imageheight: mb.rowsTotal * 32
  };
}
function applyMaterialB(res, mb, seed) {
  const { sem, width: W, height: H3 } = res;
  const cols = Math.max(1, mb.columns);
  const ground = new Array(W * H3).fill(0);
  const props = new Array(W * H3).fill(0);
  const rr = mb.rows;
  const band = (name) => rr[name] || [0, 0];
  const gidAt = (name, rel, c) => {
    const b = band(name);
    const r0 = b[0] + Math.max(0, Math.min(b[1] - b[0], rel));
    return 1 + r0 * cols + (c % cols + cols) % cols;
  };
  for (let r = 0; r < H3; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      if (sem[i] === SEM.SKY) continue;
      let g;
      if (r === 4) g = gidAt("bN", 0, c);
      else if (r <= 6) g = gidAt("bN", r - 5, c);
      else if (r <= 8) g = gidAt("shN", r - 7, c);
      else if (r <= 12) g = gidAt("road", r - 9, c);
      else if (r <= 14) g = gidAt("shS", r - 13, c);
      else if (r <= 18) g = gidAt("bS", r - 15, c);
      else g = gidAt("bS", band("bS")[1] - band("bS")[0], c);
      ground[i] = g;
    }
  }
  return { ground, props };
}
function composeLayers(res, ref, surface, seed, material) {
  const useB = material ? material === "B" : !!ref?.materialB;
  if (useB && ref?.materialB) {
    const out = applyMaterialB(res, ref.materialB, seed);
    return { ...out, tilesetB: makeTilesetB(ref.materialB) };
  }
  return applyMaterialA(res, ref?.palette || {}, surface, seed, ref?.tiles);
}

// ../entry.ts
var TERRAIN_BLOCK_SIZE_M = 0.5;
var CHUNK_SIZE_BLOCKS = 32;
var CHUNK_SIZE_M = CHUNK_SIZE_BLOCKS * TERRAIN_BLOCK_SIZE_M;
var TERRAIN_GROUND_SIZE_M = 3e3;
var TERRAIN_GROUND_HEIGHT_M = 100;
var TERRAIN_SCALE_METER = 1;
function fallbackMap2() {
  return {
    theme: "野外·清晨",
    narration: "薄雾笼罩着这片荒野，远处传来低沉的嘶吼。收拢心神，活下去。",
    zones: [
      { name: "营地", x: 1500, y: 1500, r: 200, kind: "safe", desc: "相对开阔的临时营地" },
      { name: "荒地", x: 2100, y: 1900, r: 260, kind: "danger", desc: "视野开阔的危险荒地" },
      { name: "废墟", x: 800, y: 1e3, r: 220, kind: "loot", desc: "可能残留物资的废墟" }
    ],
    enemy_archetypes: [
      { id: "enemy_1", name: "荒野游荡者", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 }, color: "#9b3a3a" }
    ],
    chests: [
      { x: 800, y: 1e3, tier: 1, loot: { exp: 15, money: 12, item: "干粮" } },
      { x: 2200, y: 900, tier: 2, loot: { exp: 20, money: 18, item: "急救包" } },
      { x: 1700, y: 2400, tier: 1, loot: { exp: 12, money: 9, item: "工具卷" } }
    ],
    potions: [
      { x: 600, y: 1800, heal: 40 },
      { x: 1900, y: 900, heal: 40 },
      { x: 2400, y: 2300, heal: 40 }
    ],
    waves: [{ archetype: "enemy_1", count: 3, interval: 600 }],
    notes: `fallback map（agent 不可用）- 世界 ${TERRAIN_GROUND_SIZE_M}m，块 ${TERRAIN_BLOCK_SIZE_M}m，chunk ${CHUNK_SIZE_M}m`
  };
}
function buildStoryDigest(ctx) {
  const parts = [];
  const card = ctx?.playerCard || {};
  const roles = Array.isArray(ctx?.roles) ? ctx.roles : [];
  const roleLines = roles.slice(0, 12).map((r) => {
    const rr = r || {};
    const skills = Array.isArray(rr.skills) ? rr.skills.map(String).slice(0, 4).join("/") : "";
    return `- ${String(rr.name || rr.id || "?")}（${String(rr.roleType || "?")}）lv${Number(rr.level || 1)} hp${Number(rr.hp || 100)}${skills ? " 技能:" + skills : ""}`;
  });
  parts.push("[参战/候选角色]\n" + (roleLines.join("\n") || "（无）"));
  const playerName = String(card.name || "");
  const cardSkills = Array.isArray(card.skills) ? card.skills.map((s) => String(typeof s === "string" ? s : s?.name)).filter(Boolean) : [];
  const cardItems = Array.isArray(card.items) ? card.items.map((s) => String(typeof s === "string" ? s : s?.name)).filter(Boolean) : [];
  parts.push(
    `[用户参数卡]
名称:${playerName || "（无名）"} lv${Number(card.level || 1)} hp${Number(card.hp || 100)} 金钱${Number(card.money || 0)} 经验${Number(card.exp || 0)}
技能:${cardSkills.slice(0, 8).join("/") || "（无）"}
物品:${cardItems.slice(0, 12).join("/") || "（无）"}`
  );
  return parts.join("\n\n");
}
var MAP_AGENT_TIMEOUT_MS = 12e3;
function withTimeout(p, ms, msg) {
  let timer = null;
  return Promise.race([
    p.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(msg)), ms);
    })
  ]);
}
async function ensureMapData(ctx) {
  const tsApi = ctx?.tsApi;
  if (!tsApi?.agent?.run || !tsApi?.pluginData?.set) return fallbackMap2();
  try {
    const stored = await tsApi.pluginData.get("map_data");
    if (stored && Array.isArray(stored.enemy_archetypes) && stored.enemy_archetypes.length) {
      return stored;
    }
  } catch {
  }
  try {
    const r = await withTimeout(
      pluginAgentRun(tsApi, "field-survival-map-gener", {
        storyDigest: buildStoryDigest(ctx),
        systemPrompt: PROMPT_FIELD_SURVIVAL_MAP_GENER
      }),
      MAP_AGENT_TIMEOUT_MS,
      `map agent 超时（>${MAP_AGENT_TIMEOUT_MS}ms）`
    );
    const map = r?.output || fallbackMap2();
    if (!Array.isArray(map.enemy_archetypes) || !map.enemy_archetypes.length) {
      map.enemy_archetypes = fallbackMap2().enemy_archetypes;
    }
    await tsApi.pluginData.set("map_data", map);
    return map;
  } catch {
    const map = fallbackMap2();
    try {
      await tsApi.pluginData.set("map_data", map);
    } catch {
    }
    return map;
  }
}
async function ensureStoryVisualMap(context, s) {
  const D = (msg, extra) => console.log("[map-diag] " + msg, JSON.stringify(extra ?? {}));
  const who = {
    pluginId: context?.pluginId,
    userId: context?.userId,
    sessionId: context?.sessionId,
    worldId: context?.worldId,
    worldName: context?.worldName
  };
  try {
    const worldName = str(context?.worldName, "");
    console.log("[map-diag] enter ensureStoryVisualMap");
    D("enter ensureStoryVisualMap", who);
    if (!worldName) {
      D("SKIP: worldName 为空 → 走 ui/maps 通用回退", who);
      return null;
    }
    const api = context?.tsApi?.pluginData;
    if (!api || typeof api.get !== "function" || typeof api.set !== "function") {
      D("SKIP: tsApi.pluginData 不可用", who);
      return null;
    }
    if (typeof api.getTemplate !== "function") {
      console.log("[map-diag] SKIP: getTemplate 不存在（旧后端）");
      D("SKIP: getTemplate 不存在（旧后端）", who);
      return null;
    }
    let existing = null;
    let getErr = "";
    try {
      existing = await api.get("map_visual");
    } catch (e) {
      getErr = String(e?.message || e);
    }
    D("会话 map_visual 读取结果", {
      ...who,
      hit: !!(existing && (existing.files || existing.format === "tbg")),
      shape: existing ? existing.format === "tbg" ? "tbg" : existing.files ? "files" : "unknown" : "null",
      fileNames: existing?.files ? Object.keys(existing.files).slice(0, 12) : void 0,
      err: getErr || void 0
    });
    if (existing && (existing.files || existing.format === "tbg")) return existing;
    const keys = ["map_visual:" + worldName, "map_data:" + worldName];
    for (const k of keys) {
      let tpl = null;
      let err = "";
      try {
        tpl = await api.getTemplate(k);
      } catch (e) {
        err = String(e?.message || e);
      }
      D("故事模板查询 " + k, {
        ...who,
        hit: !!(tpl && (tpl.format === "tbg" || tpl.files)),
        format: tpl?.format,
        fileNames: tpl?.files ? Object.keys(tpl.files).slice(0, 12) : void 0,
        err: err || void 0
      });
      if (tpl && (tpl.format === "tbg" || tpl.files)) {
        await api.set("map_visual", tpl);
        if (s) s.mapVisualFrom = k;
        console.log("[field-survival] 故事视觉地图模板已注入会话 map_visual：" + k);
        D("INJECTED: 模板已写入本会话 map_visual", { ...who, from: k });
        return tpl;
      }
    }
    D("MISS: 所有候选模板均未命中 → 走 ui/maps 通用回退", who);
  } catch (e) {
    D("ERROR: " + String(e?.message || e), who);
  }
  return null;
}
var HURT_PLAYER_COLOR = "#ff8fc8";
var HURT_ENEMY_COLOR = "#ff4d4d";
var BUFF_COLOR = "#5fe57a";
var HURT_LABEL = "伤";
var BUFF_LABEL = "buff";
var HURT_BADGE_TICKS = 15;
var BUFF_DURATION_MS = 3e4;
function setHeadBadge(s, ent, badge) {
  if (!ent) return;
  const list = Array.isArray(ent.headBadges) ? ent.headBadges.slice() : [];
  const idx = list.findIndex((b) => b.kind === badge.kind);
  if (idx >= 0) list[idx] = badge;
  else list.push(badge);
  ent.headBadges = list.slice(-2);
}
function clearHeadBadge(s, ent, kind) {
  if (!ent || !Array.isArray(ent.headBadges)) return;
  ent.headBadges = ent.headBadges.filter((b) => b.kind !== kind);
}
function applyBuff(s, ent, opts) {
  if (!ent || !opts?.name) return;
  const durMs = opts.durationMs != null ? Math.max(1e3, Math.round(opts.durationMs)) : opts.durationTicks != null ? Math.max(1e3, Math.round(opts.durationTicks * TICK_MS_MS)) : BUFF_DURATION_MS;
  const dms = Math.max(TICK_MS_MS, Math.round(num2(s._tickDeltaMs, TICK_MS_MS)));
  const durTicks = Math.max(1, Math.round(durMs / dms));
  const list = Array.isArray(ent.buffs) ? ent.buffs.slice() : [];
  if (!list.includes(opts.name)) list.push(opts.name);
  ent.buffs = list;
  ent.buffName = opts.name;
  ent.buffUntilTick = s.tick + durTicks;
  ent.buffUntilMs = Date.now() + durMs;
  setHeadBadge(s, ent, {
    kind: "buff",
    color: BUFF_COLOR,
    icon: opts.icon || void 0,
    label: BUFF_LABEL,
    bornTick: s.tick,
    expireTick: s.tick + durTicks
  });
}
var CONE_HALF_ANGLE_DEG = 30;
var RANGE_INDICATOR_TICKS = 12;
function angleDiffDeg(a, b) {
  return ((a - b) % 360 + 540) % 360 - 180;
}
function inAttackRange(shape, fx, fy, facing, halfAngleDeg, tx, ty, radius) {
  const dx = tx - fx, dy = ty - fy;
  const d = Math.hypot(dx, dy);
  if (d > radius) return false;
  if (shape !== "cone") return true;
  if (d < 1e-4) return true;
  const targetAngle = Math.atan2(dy, dx) * 180 / Math.PI;
  return Math.abs(angleDiffDeg(targetAngle, facing)) <= halfAngleDeg;
}
function resolveCastFacing(params, castRef, fallbackFacing, target) {
  const poseFacing = num2(params?.player?.facing, NaN);
  if (Number.isFinite(poseFacing)) return poseFacing;
  if (target) {
    const dx = target.x - castRef.x, dy = target.y - castRef.y;
    if (Math.hypot(dx, dy) > 0.01) return Math.atan2(dy, dx) * 180 / Math.PI;
  }
  return fallbackFacing;
}
function attackShapeOf(src) {
  return String(src?.attack_shape || "") === "cone" ? "cone" : "circle";
}
function pushRangeIndicator(s, opts) {
  if (!Array.isArray(s.rangeIndicators)) s.rangeIndicators = [];
  const life = Math.max(1, Math.round(opts.lifeTicks ?? RANGE_INDICATOR_TICKS));
  s.rangeIndicators.push({
    id: `ri_${s.tick}_${Math.random().toString(36).slice(2, 6)}`,
    shape: opts.shape,
    x: opts.x,
    y: opts.y,
    radius: opts.radius,
    facing: opts.facing,
    halfAngleDeg: opts.halfAngleDeg,
    icon: opts.icon || void 0,
    life,
    total: life
  });
  if (s.rangeIndicators.length > 8) {
    s.rangeIndicators = s.rangeIndicators.slice(-8);
  }
}
var SPRITE_GALLERY_MAX = 16;
var SPRITE_GEN_AGENT = "convoy-doomsday-sprite-img";
var SPRITE_AGENT_TIMEOUT_MS = 15e4;
var SEG_IMG_AGENT = "convoy-doomsday-seg-img";
var TERRAIN_AGENT = "convoy-doomsday-terrain";
var TERRAIN_AGENT_TIMEOUT_MS = 12e4;
var ROADSECTION_INFO_AGENT = "convoy-doomsday-roadsection-info";
var ROADSECTION_INFO_TIMEOUT_MS = 45e3;
var VEHICLE_BLUEPRINT_AGENT = "convoy-doomsday-vehicle-blueprint";
var VEHICLE_BLUEPRINT_TIMEOUT_MS = 45e3;
var VEHICLE_CONSENT_AGENT = "convoy-doomsday-vehicle-consent";
var VEHICLE_CONSENT_TIMEOUT_MS = 3e4;
var VEHICLE_IMAGE_TIMEOUT_MS = 15e4;
function validateTerrainLayers(tiled, width, height, allowed) {
  const layers = Array.isArray(tiled?.layers) ? tiled.layers : null;
  if (!layers || !layers.length) return { ok: false, error: "无 layers" };
  const allowedSet = allowed && allowed.size ? allowed : /* @__PURE__ */ new Set([0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298]);
  const out = [];
  for (const l of layers) {
    if (!l || typeof l !== "object") return { ok: false, error: "layer 非对象" };
    if (Number(l.width) !== width || Number(l.height) !== height) return { ok: false, error: `尺寸不符 (${l.width}x${l.height})` };
    let data = null;
    if (Array.isArray(l.rows)) {
      if (l.rows.length !== height) return { ok: false, error: `${l.name} rows 行数不符 (${l.rows.length})` };
      data = [];
      for (let r = 0; r < l.rows.length; r++) {
        const runs = Array.isArray(l.rows[r]) ? l.rows[r].map(String) : String(l.rows[r]).split(",");
        const row = [];
        for (const run of runs) {
          const m = /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/.exec(String(run).trim());
          if (!m) return { ok: false, error: `${l.name} r${r} 非法 run "${String(run).slice(0, 20)}"` };
          const g = Number(m[1]);
          const n = Number(m[2]);
          if (!allowedSet.has(g)) return { ok: false, error: `非法 gid ${g}` };
          for (let k = 0; k < n; k++) row.push(g);
        }
        if (row.length > width) row.length = width;
        while (row.length < width) row.push(row.length ? row[row.length - 1] : 0);
        data.push(...row);
      }
    } else if (Array.isArray(l.data)) {
      data = l.data.map(Number);
    } else {
      return { ok: false, error: `${l.name} 缺 rows/data` };
    }
    if (data.length !== width * height) return { ok: false, error: `${l.name} data 长度不符 (${data.length})` };
    for (let i = 0; i < data.length; i++) {
      const g = Number(data[i] || 0);
      if (!Number.isInteger(g) || !allowedSet.has(g)) return { ok: false, error: `非法 gid ${data[i]} @${i}` };
    }
    out.push({ name: String(l.name || `layer${out.length}`), width, height, data });
  }
  return { ok: true, layers: out };
}
async function generateSegmentTerrainAI(context, meta, terrainRef, width, height = 20, segKey = "") {
  const pal = terrainRef?.palette;
  const allowedFromRef = allowedGids(terrainRef);
  const allowed = allowedFromRef.size > 1 ? allowedFromRef : void 0;
  const kinds = new Set(Array.isArray(terrainRef?.landmarks) ? terrainRef.landmarks.map((x) => String(x)) : []);
  const seed = (Number(meta.seed) || 0) ^ 24301;
  const compileBp = (bp) => {
    try {
      const fixed = { ...bp, beats: alignBeats(Array.isArray(bp.beats) ? bp.beats : [], meta, seed) };
      const res = compose(fixed, { width, height, seed });
      const mats = composeLayers(res, terrainRef, String(fixed.road?.surface || "dirt"), seed, "A");
      return {
        ok: true,
        layers: [
          { name: "Ground", width, height, data: mats.ground },
          { name: "Props", width, height, data: mats.props }
        ],
        blocked: res.blocked,
        layout: res.layout,
        // ★ 布局随结果携带（2026-12-09 配置化）
        anchors: res.anchors,
        tilesetB: mats.tilesetB
      };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  };
  if (segKey) {
    try {
      const pd = context?.tsApi?.pluginData;
      const saved = pd?.get ? await pd.get(`convoy_design:${segKey}`) : null;
      const savedBp = saved?.blueprint ? repairBlueprint(saved.blueprint) : null;
      if (savedBp && validateBlueprint(savedBp, kinds).length === 0) {
        const c = compileBp(savedBp);
        if (c.ok) return { ...c, note: "replay" };
      }
    } catch {
    }
  }
  if (!context?.tsApi?.agent && !context?.tsApi) {
    return { ok: false, error: "agent 通道不可用" };
  }
  const userPrompt = [
    `【参考地形 terrainRef】
${JSON.stringify(terrainRef)}`,
    `【路段 meta】
${JSON.stringify(meta)}`,
    `【可用地标】
${(Array.isArray(terrainRef?.landmarks) ? terrainRef.landmarks.map(String).join("、") : "") || "wall、fence、water、rubble、treeCluster、rock"}`,
    `width=${width}，height=${height}。请直接输出设计单 JSON。`
  ].join("\n\n");
  try {
    const run = context?.tsApi?.agent?.run;
    if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
    const r = await withTimeout(
      run(TERRAIN_AGENT, {
        systemPrompt: PROMPT_CONVOY_TERRAIN,
        userPrompt,
        channel: "text",
        timeoutMs: TERRAIN_AGENT_TIMEOUT_MS,
        reasoningEffort: "none"
      }),
      TERRAIN_AGENT_TIMEOUT_MS,
      `地形生成超时（>${Math.round(TERRAIN_AGENT_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "地形生成失败") };
    const out = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "").replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    if (!raw) return { ok: false, error: str(r?.error, "LLM 返回空") };
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch {
      return { ok: false, error: "返回不是合法 JSON" };
    }
    if (doc && typeof doc === "object" && doc.road) {
      doc = repairBlueprint(doc);
      const bad = validateBlueprint(doc, kinds);
      if (bad.length) return { ok: false, error: `设计单不合规：${bad.slice(0, 3).join("、")}` };
      const c = compileBp(doc);
      if (!c.ok) return c;
      if (segKey) {
        try {
          await context?.tsApi?.pluginData?.set?.(`convoy_design:${segKey}`, { blueprint: doc, at: Date.now() });
        } catch {
        }
      }
      return { ...c, note: str(doc.note, "") || void 0 };
    }
    const v = validateTerrainLayers(doc, width, height, allowed);
    if (!v.ok) return { ok: false, error: v.error };
    for (const l of v.layers) {
      if (String(l.name).toLowerCase() !== "ground") continue;
      for (let row = 4; row < Math.min(height, 20); row++) {
        for (let c = 0; c < width; c++) {
          if (!l.data[row * width + c]) return { ok: false, error: `ground 行 ${row} 列 ${c} 有洞（黑块风险）` };
        }
      }
    }
    return { ok: true, layers: v.layers, note: str(doc.note, "") || void 0 };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
async function generateRoadsectionInfoAI(context, meta, forks) {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const userPrompt = [
    `【路段 meta】
${JSON.stringify(meta)}`,
    `【分叉骨架 forks】
${JSON.stringify(forks)}`,
    "请按系统提示词输出 JSON。"
  ].join("\n\n");
  try {
    const r = await withTimeout(
      run(ROADSECTION_INFO_AGENT, {
        systemPrompt: PROMPT_CONVOY_ROADSECTION_INFO,
        userPrompt,
        channel: "text",
        timeoutMs: ROADSECTION_INFO_TIMEOUT_MS
      }),
      ROADSECTION_INFO_TIMEOUT_MS,
      `路段信息生成超时（>${Math.round(ROADSECTION_INFO_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "路段信息生成失败") };
    const out = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "").replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    if (!raw) return { ok: false, error: "LLM 返回空" };
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch {
      return { ok: false, error: "返回不是合法 JSON" };
    }
    const narration = str(doc?.narration, "");
    if (!narration) return { ok: false, error: "缺 narration" };
    const got = Array.isArray(doc?.forks) ? doc.forks : [];
    if (got.length !== forks.length) return { ok: false, error: `forks 数量不符（${got.length}/${forks.length}）` };
    const built = [];
    for (let i = 0; i < forks.length; i++) {
      const want = String(forks[i]?.branch || "");
      const g = got[i] || {};
      if (String(g.branch || "") !== want) return { ok: false, error: `forks[${i}] branch 不符` };
      const name = str(g.name, "");
      const desc = str(g.desc, "");
      if (!name) return { ok: false, error: `forks[${i}] 缺 name` };
      built.push({ branch: want, name: name.slice(0, 12), desc: desc.slice(0, 40) });
    }
    return {
      ok: true,
      narration: narration.slice(0, 400),
      mood: str(doc?.mood, "").slice(0, 20),
      weather: str(doc?.weather, "").slice(0, 12),
      time: str(doc?.time, "").slice(0, 12),
      hints: str(doc?.hints, "").slice(0, 120),
      forks: built
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
async function generateSegmentImageAI(context, prompt, refImages) {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const refs = (Array.isArray(refImages) ? refImages : []).map((x) => String(x || "").trim()).filter((x) => x.startsWith("data:") || /^https?:/i.test(x)).slice(0, 1);
  const input = {
    prompt: prompt.slice(0, 1e3),
    channel: "image",
    refImages: refs,
    style: "side-scroll-postapoc",
    size: "1K",
    aspectRatio: "16:9",
    /** 系统提示词由插件自带传入 */
    systemPrompt: PROMPT_CONVOY_SEG_IMG
  };
  try {
    const r = await withTimeout(
      run(SEG_IMG_AGENT, input),
      SPRITE_AGENT_TIMEOUT_MS,
      `路段生图超时（>${Math.round(SPRITE_AGENT_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image, note: str(out.note, "") || void 0 };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
async function generateProtoImageAI(context, prompt) {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const input = {
    prompt: prompt.slice(0, 1e3),
    channel: "image",
    refImages: [],
    style: "side-scroll-postapoc",
    size: "1K",
    aspectRatio: "16:9",
    systemPrompt: PROMPT_CONVOY_PROTO_IMG
  };
  try {
    const r = await withTimeout(
      run(SEG_IMG_AGENT, input),
      SPRITE_AGENT_TIMEOUT_MS,
      `原型生图超时（>${Math.round(SPRITE_AGENT_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
async function generateVehicleBlueprintAI(context, name, desc) {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const userPrompt = `【载具名称】${name}
【玩家描述】${desc || "（无）"}
请按系统提示词输出 JSON。`;
  try {
    const r = await withTimeout(
      run(VEHICLE_BLUEPRINT_AGENT, {
        systemPrompt: PROMPT_CONVOY_VEHICLE_BLUEPRINT,
        userPrompt,
        channel: "text",
        timeoutMs: VEHICLE_BLUEPRINT_TIMEOUT_MS
      }),
      VEHICLE_BLUEPRINT_TIMEOUT_MS,
      `载具图纸生成超时（>${Math.round(VEHICLE_BLUEPRINT_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "图纸生成失败") };
    const out = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "").replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    if (!raw) return { ok: false, error: "LLM 返回空" };
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch {
      return { ok: false, error: "返回不是合法 JSON" };
    }
    const clampN = (v, lo, hi, dft) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : dft;
    };
    const params = {
      kind: str(doc?.kind, "皮卡"),
      desc: str(doc?.desc, desc).slice(0, 80),
      fuel: clampN(doc?.fuel, 40, 130, 100),
      durability: clampN(doc?.durability, 40, 130, 100),
      cargoCap: clampN(doc?.cargoCap, 2, 12, 6),
      atk: clampN(doc?.atk, 8, 30, 16),
      def: clampN(doc?.def, 4, 26, 12),
      hp: clampN(doc?.hp, 60, 240, 120),
      skillHint: str(doc?.skillHint, "").slice(0, 12)
    };
    return { ok: true, params };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
async function generateVehicleConsentAI(context, p) {
  const run = context?.tsApi?.agent?.run;
  const fallback = { agree: false, reply: "（对方没回应…也许没听清）" };
  if (!run) return fallback;
  const userPrompt = [
    `【角色名】${str(p.roleName, "对方")}`,
    `【角色特质】${str(p.traits, "（无）")}`,
    `【请求类型】${str(p.op, "")}`,
    `【涉及载具】${str(p.vehicleName, "")}`,
    "请以该角色身份决定是否答应，并按系统提示词输出 JSON。"
  ].join("\n");
  try {
    const r = await withTimeout(
      run(VEHICLE_CONSENT_AGENT, {
        systemPrompt: PROMPT_CONVOY_VEHICLE_CONSENT,
        userPrompt,
        channel: "text",
        timeoutMs: VEHICLE_CONSENT_TIMEOUT_MS
      }),
      VEHICLE_CONSENT_TIMEOUT_MS,
      `答应判定超时（>${Math.round(VEHICLE_CONSENT_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return fallback;
    const out = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "").replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    const doc = JSON.parse(raw || "{}");
    return { agree: !!doc?.agree, reply: str(doc?.reply, "").slice(0, 60) || fallback.reply };
  } catch {
    return fallback;
  }
}
function parseAgentJson(output) {
  let raw = "";
  const out = output ?? {};
  if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
  else if (typeof out === "string") raw = out;
  raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "").replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
  }
  const s = raw.indexOf("{"), e = raw.lastIndexOf("}");
  if (s >= 0 && e > s) {
    try {
      return JSON.parse(raw.slice(s, e + 1));
    } catch {
    }
  }
  return null;
}
async function generateVehicleImageAI(context, prompt, refImages) {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const refs = (Array.isArray(refImages) ? refImages : []).map((x) => String(x || "").trim()).filter((x) => x.startsWith("data:") || /^https?:/i.test(x)).slice(0, 2);
  const input = {
    prompt: prompt.slice(0, 800),
    channel: "image",
    refImages: refs,
    style: "2.5d-topdown-pixel",
    size: "1K",
    aspectRatio: "1:1",
    systemPrompt: PROMPT_CONVOY_VEHICLE_IMAGE
  };
  try {
    const r = await withTimeout(
      run(VEHICLE_BLUEPRINT_AGENT + "-img", input),
      VEHICLE_IMAGE_TIMEOUT_MS,
      `载具生图超时（>${Math.round(VEHICLE_IMAGE_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
var SPRITE_ASSET_PREFIX = "asset:";
function spriteRefOf(assetId) {
  return SPRITE_ASSET_PREFIX + assetId;
}
function spriteAssetIdOf(ref) {
  return ref.slice(SPRITE_ASSET_PREFIX.length);
}
function isSpriteAssetRef(s) {
  return s.startsWith(SPRITE_ASSET_PREFIX);
}
function spriteAssetKey(assetId) {
  return `sprite_asset:${assetId}`;
}
async function putSpriteAsset(api, assetId, dataUrl, meta) {
  if (!api?.set || !dataUrl) return false;
  try {
    await api.set(spriteAssetKey(assetId), {
      dataUrl,
      source: meta?.source || "",
      createdAt: Math.round(meta?.createdAt || Date.now())
    });
    return true;
  } catch {
    return false;
  }
}
async function dropSpriteAsset(api, assetId) {
  if (!api?.remove || !assetId) return;
  try {
    await api.remove(spriteAssetKey(assetId));
  } catch {
  }
}
function spriteAssetHash(s) {
  let h = 0;
  const step2 = Math.max(1, Math.floor(s.length / 64));
  for (let i = 0; i < s.length; i += step2) h = h * 31 + s.charCodeAt(i) | 0;
  return (h >>> 0).toString(36) + "_" + s.length.toString(36);
}
function isBigSpriteDataUrl(s) {
  return /^data:image\//i.test(s) && s.length > 4096;
}
async function migrateSpriteAssetsInline(api, s) {
  if (!api?.set) return;
  const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery : [];
  const galImgMap = /* @__PURE__ */ new Map();
  for (const g of gal) {
    if (isBigSpriteDataUrl(g.image)) {
      if (await putSpriteAsset(api, g.id, g.image, { source: g.source, createdAt: g.createdAt })) {
        galImgMap.set(g.image, spriteRefOf(g.id));
        g.image = spriteRefOf(g.id);
      }
    }
  }
  const binds = s.spriteBinds || {};
  let changed = galImgMap.size > 0;
  for (const k of Object.keys(binds)) {
    const b = binds[k];
    if (!b || typeof b.image !== "string" || !isBigSpriteDataUrl(b.image)) continue;
    const hit = galImgMap.get(b.image);
    if (hit) {
      b.image = hit;
      changed = true;
      continue;
    }
    const aid = `lg_${spriteAssetHash(b.image)}`;
    if (await putSpriteAsset(api, aid, b.image, { source: b.source, createdAt: b.createdAt })) {
      b.image = spriteRefOf(aid);
      changed = true;
    }
  }
  if (changed) {
    (s.entities || []).forEach((e) => {
      if (e) applySpriteBindToEntities(s, String(e.id));
    });
    const pk = s.parked || {};
    Object.keys(pk).forEach((k) => {
      (Array.isArray(pk[k]) ? pk[k] : []).forEach((pe) => {
        if (pe) applySpriteBindToEntities(s, String(pe.id));
      });
    });
    ensureNpcCards(s, s.levelName || "");
  }
}
function spriteOverrideFor(s, id) {
  const k = String(id ?? "");
  if (!k) return null;
  const b = s.spriteBinds;
  const v = b ? b[k] : null;
  if (!v || typeof v !== "object") return null;
  const img = str(v.image, "");
  if (!img) return null;
  return {
    image: img,
    prompt: str(v.prompt, "") || void 0,
    source: str(v.source, "preset") || void 0,
    createdAt: Math.round(num2(v.createdAt, 0)) || void 0
  };
}
var WORLD_X_RANGE = [-1500, 1500];
var WORLD_Z_RANGE = [-1500, 1500];
var PLAYER_SPAWN = { x: 13, y: 4 };
var clamp2 = (v, a, b) => Math.max(a, Math.min(b, v));
var rnd = (a, b) => a + Math.random() * (b - a);
var clampX = (v) => clamp2(v, WORLD_X_RANGE[0] + 10, WORLD_X_RANGE[1] - 10);
var clampY = (v) => clamp2(v, WORLD_Z_RANGE[0] + 10, WORLD_Z_RANGE[1] - 10);
var MOVE_SPEED_M = 3;
var TICK_DT_S = 0.1;
var TICK_MS_MS = 100;
function tickDeltaMs(s) {
  const now = Date.now();
  const last = num2(s._tickAtMs, 0);
  s._tickAtMs = now;
  if (!(last > 0)) return TICK_MS_MS;
  const dt = now - last;
  if (!(dt > 0)) return TICK_MS_MS;
  return Math.min(1e4, Math.max(TICK_MS_MS, dt));
}
var MOB_ATK_M = 2;
var ALLY_ATK_M = 0.5;
var ALLY_ENGAGE_M = 4;
var ALLY_FOLLOW_GAP_M = 2.5;
var QUEST_CARGO_SNAP_M = 6;
var CHEST_PICKUP_M = 2;
var CHEST_GRACE_TICKS = 12;
var POTION_PICKUP_M = 2;
var RANGED_RANGE_M = 4;
var MELEE_RANGE_M = 2;
function attackRangeOf(src) {
  return String(src?.range || "") === "ranged" ? RANGED_RANGE_M : MELEE_RANGE_M;
}
var AI_MANAGED_ENGAGE_M = 13;
var AI_GATHER_TICKS = 30;
var AI_GATHER_COOLDOWN_TICKS = 200;
var AI_GATHER_ARRIVE_M = 1.2;
var AI_INTERACT_M = 2;
var AI_BAG_MAX_SLOTS = 8;
var KILL_DROP_CHEST_P = 0.35;
var DEFAULT_DROP_TABLE = [
  { name: "干粮", w: 26 },
  { name: "荧光石", w: 18 },
  { name: "兽骨", w: 16 },
  { name: "野兽皮", w: 14 },
  { name: "锋利的爪", w: 12 },
  { name: "暗核", w: 14 },
  // ★ 药瓶（2026-10-18）：Q05「送药到药铺」要求采集 药瓶×1，但全工程没有任何产出口
  //   → 该任务永远交不了。宝箱里放成药（药品补给）是最自然的兜底来源，权重给低一点。
  { name: "药瓶", w: 10 }
];
var CORE_ITEM_RE = /暗核|湮核|源核|核晶|兽核/;
var AXE_RE = /斧/;
var CORE_USE_EXP = 40;
var CORE_SKILL_P = 0.5;
var CORE_AGENT_TIMEOUT_MS = 2e4;
var CORE_FALLBACK_SKILLS = ["碎石击", "疾风步", "回气术"];
var dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
var QUEST_TITLE_MAX = 12;
var QUEST_ARRIVE_DEFAULT_R = 3;
var QUEST_CARGO_PREFIX = "questcargo_";
var QUEST_AGENT_TIMEOUT_MS = 2e4;
var QUEST_GEN_TIMEOUT_MS = 25e3;
var QUEST_TYPE_SET = /* @__PURE__ */ new Set(["kill", "gather", "escort", "deliver", "explore", "talk"]);
var QUEST_KIND_SET = /* @__PURE__ */ new Set(["kill", "gather", "arrive", "talk", "explore"]);
var QUEST_GATHER_ALIAS = {
  木材: ["松木", "沉香木", "朽木", "木料", "木柴"],
  木料: ["松木", "沉香木", "朽木", "木材", "木柴"],
  药材: ["夜合花", "血参", "当归", "黄芪", "灵芝"],
  草药: ["夜合花", "血参", "当归", "黄芪", "灵芝"]
};
var REGION_RESPAWN_SEC = 45;
var REGION_RESPAWN_TICKS = REGION_RESPAWN_SEC * 10;
var MOB_DETECT_M = 6;
var MOB_DISENGAGE_M = 6;
var MOB_LEASH_R_M = 4;
var MOB_WANDER_R_M = 3;
var TOWN_SPAWN_BUFFER_M = 20;
var WORLD_REGIONS = [
  { id: "town", name: "城镇", short: "城镇", kind: "safe", x: 0, y: 0, r: 160, safe: true, lv: 0, mobs: 0, desc: "玩家出生的城镇（安全区）：商铺、民居、水井与中立居民，不刷新野怪" },
  { id: "wood", name: "东岭林场", short: "东岭", kind: "forest", x: 480, y: 0, r: 240, safe: false, lv: 1, mobs: 4, desc: "低矮林地，狼群与哥布林斥候游荡" },
  { id: "shore", name: "东北浅滩", short: "东北", kind: "shore", x: 240, y: 416, r: 240, safe: false, lv: 1, mobs: 3, desc: "水边滩地，毒蛇与蝙蝠出没" },
  { id: "mine", name: "西北矿丘", short: "西北", kind: "mine", x: -240, y: 416, r: 240, safe: false, lv: 2, mobs: 4, desc: "废弃矿丘，骷髅兵与哥布林盘踞" },
  { id: "ruin", name: "西郊废墟", short: "西郊", kind: "ruin", x: -480, y: 0, r: 240, safe: false, lv: 2, mobs: 4, desc: "残垣断壁，骷髅兵与荒野游荡者" },
  { id: "marsh", name: "西南沼地", short: "西南", kind: "marsh", x: -240, y: -416, r: 240, safe: false, lv: 3, mobs: 5, desc: "沼泽泥地，毒蛇群与巨狼" },
  { id: "wild", name: "东南荒原", short: "东南", kind: "wild", x: 240, y: -416, r: 240, safe: false, lv: 3, mobs: 5, desc: "开阔荒原，成群野兽巡行" }
];
function buildZonesForMap(mapDisplayName, levelName) {
  const label = (mapDisplayName || levelName || "").trim();
  return WORLD_REGIONS.map((r) => ({
    name: r.id === "town" ? label || "城镇" : r.name,
    x: r.x,
    y: r.y,
    r: r.r,
    kind: r.kind,
    desc: r.desc
  }));
}
function str(v, d = "") {
  return typeof v === "string" ? v : v == null ? d : String(v);
}
function num2(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function cleanSkillName(v) {
  let n = v && typeof v === "object" ? str(v.name ?? v.skill ?? "") : str(v);
  if (n.length > 4096) n = n.slice(0, 512);
  n = n.replace(/\[object Object\]/g, " ");
  n = n.replace(/[（(][^）)]*[）)]/g, " ");
  n = n.replace(/\s+/g, " ").trim();
  n = n.replace(/[·、,，;；:：]+$/, "").trim();
  return n;
}
function skillKey(v) {
  return cleanSkillName(v).toLowerCase();
}
function inferSkillType(name) {
  const n = String(name || "");
  if (/治|疗|愈|回复|恢复|回春|奶|复苏/.test(n)) return { type: "heal", range: "melee" };
  if (/盾|护|祝福|增益|强化|加攻|加防|buff/i.test(n)) return { type: "buff", range: "melee" };
  if (/球|箭|弹|术|咒|射|火|冰|雷|电|风|毒|远程/.test(n)) return { type: "atk", range: "ranged" };
  return { type: "atk", range: "melee" };
}
var BUFF_TYPES = ["Defense", "Attack", "Sustained_Damage", "Stunning", "Invincible", "Accelerate"];
function splitSkillList(raw) {
  const out = [];
  let buf = "";
  let depth = 0;
  const s0 = String(raw);
  const s = s0.length > 4096 ? s0.slice(0, 4096) : s0;
  for (const ch of s) {
    if (ch === "（" || ch === "(") depth += 1;
    else if (ch === "）" || ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && "、,，;；/|".includes(ch)) {
      out.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf);
  return out;
}
var QUICKBAR_PAGE_SIZE = 4;
function padQuickbar(list, padTo, make) {
  const target = Math.max(padTo, Math.ceil(list.length / padTo) * padTo);
  while (list.length < target) list.push(make());
  return list;
}
var TELEPORT_KEEP_MS = 3e3;
function issueTeleport(s, tp) {
  s.teleportTarget = { ...tp, issuedAt: Date.now() };
}
function clearExpiredTeleport(s) {
  const tp = s.teleportTarget;
  if (!tp) return;
  const issuedAt = num2(tp.issuedAt, 0);
  if (!(issuedAt > 0)) {
    s.teleportTarget = null;
    return;
  }
  if (Date.now() - issuedAt >= TELEPORT_KEEP_MS) {
    s.teleportTarget = null;
  }
}
function clampQuickbarPages(s) {
  const ip = Math.max(1, Math.ceil((s.items || []).length / QUICKBAR_PAGE_SIZE));
  const sp = Math.max(1, Math.ceil((s.skills || []).length / QUICKBAR_PAGE_SIZE));
  s.itemPage = Math.min(Math.max(0, Math.round(num2(s.itemPage, 0))), ip - 1);
  s.skillPage = Math.min(Math.max(0, Math.round(num2(s.skillPage, 0))), sp - 1);
}
function reorderCardSkills(card, order) {
  const raw = Array.isArray(card?.skills) ? card.skills : [];
  const groups = /* @__PURE__ */ new Map();
  const seq = [];
  raw.forEach((x) => {
    const k = skillKey(x);
    if (!k) return;
    let g = groups.get(k);
    if (!g) {
      g = [];
      groups.set(k, g);
      seq.push(k);
    }
    g.push(x);
  });
  if (!groups.size) return [];
  const keys = (order || []).map((n) => skillKey(n)).filter((k) => !!k && groups.has(k));
  seq.forEach((k) => {
    if (!keys.includes(k)) keys.push(k);
  });
  const out = [];
  keys.forEach((k) => {
    groups.get(k).forEach((x) => out.push(x));
  });
  return out;
}
function applyCardSkillOrder(card, order) {
  if (!Array.isArray(order) || !order.length) return;
  if (!Array.isArray(card?.skills) || !card.skills.length) return;
  const next = reorderCardSkills(card, order);
  if (next.length) card.skills = next;
}
function buildSkills(card, padTo = QUICKBAR_PAGE_SIZE, meta) {
  const raw = Array.isArray(card?.skills) ? card.skills : [];
  const seen = /* @__PURE__ */ new Map();
  const names = [];
  const lvs = [];
  raw.forEach((s) => {
    const parts = typeof s === "string" ? splitSkillList(s) : [s];
    parts.forEach((p) => {
      const nm = cleanSkillName(p).slice(0, 12);
      if (!nm) return;
      const lvM = String(typeof p === "string" ? p : str(p?.name)).match(/lv\s*(\d+)/i);
      const lv = lvM ? Math.max(1, Math.round(Number(lvM[1]))) : 1;
      const at = seen.get(nm.toLowerCase());
      if (at == null) {
        seen.set(nm.toLowerCase(), names.length);
        names.push(nm);
        lvs.push(lv);
      } else {
        lvs[at] = Math.max(lvs[at] || 1, lv);
      }
    });
  });
  const out = names.map((name, i) => {
    const base = inferSkillType(name);
    const m = meta && meta[skillKey(name)];
    return {
      name,
      power: num2(m?.power, 12 + i * 3),
      cost: num2(m?.cost, 0),
      cd: num2(m?.cd, 24 + i * 6),
      cdLeft: 0,
      type: m?.type || base.type,
      range: m?.range || base.range,
      lv: num2(m?.lv, lvs[i] || 1),
      buff_type: m?.buff_type || "",
      effects_type: m?.effects_type || "",
      // ★ V2：攻击形状（缺省 circle = V1 圆形行为，向下兼容）
      attack_shape: attackShapeOf(m)
    };
  });
  return padQuickbar(out, padTo, () => ({
    name: "",
    power: 0,
    cost: 0,
    cd: 0,
    cdLeft: 0,
    empty: true
  }));
}
function buildItems(card, padTo = QUICKBAR_PAGE_SIZE, itemMeta) {
  const raw = Array.isArray(card?.items) ? card.items : [];
  const parsed = raw.map(parseItemRaw).filter((p) => p && p.name && p.count > 0);
  const seen = /* @__PURE__ */ new Map();
  const names = [];
  const counts = [];
  parsed.forEach((p) => {
    const k = itemKey(p.name);
    if (!k) return;
    const at = seen.get(k);
    if (at == null) {
      seen.set(k, names.length);
      names.push(p.name);
      counts.push(p.count);
    } else {
      counts[at] += p.count;
    }
  });
  const out = names.map((name, i) => {
    const raw0 = parsed.find((p) => itemKey(p.name) === itemKey(name));
    const kind = raw0?.kind || guessKind(name);
    const heal = raw0?.heal ?? defaultHeal(name, kind);
    const im = itemMeta && (itemMeta[name] || itemMeta[name.toLowerCase()]);
    return { name, count: counts[i], kind, heal, effects_type: im?.effects_type || "" };
  });
  return padQuickbar(out, padTo, () => ({ name: "", count: 0, heal: 0, empty: true }));
}
function makeEntity(role, side, x, y, idx) {
  const hp = num2(role?.hp, side === "enemy" ? 60 : 100) || 100;
  return {
    id: str(role?.id, `${side}_${idx}`),
    name: str(role?.name, side === "enemy" ? `野兽${idx + 1}` : `角色${idx + 1}`),
    side,
    x,
    y,
    vx: 0,
    vy: 0,
    hp,
    maxHp: hp,
    atk: side === "enemy" ? 8 : 14,
    level: num2(role?.level, 1) || 1,
    avatarPath: str(role?.avatarPath) || void 0,
    facing: 0,
    // 角度制：0=右 90=下 180=左 270=上
    cooldown: 0,
    alive: true
  };
}
function emptyState(ctx) {
  const card = ctx?.playerCard || {};
  const _wn = str(ctx?.worldName, "");
  const _wid = ctx?.worldId;
  return {
    phase: "select",
    version: 3,
    // v3：3000m 世界 + 米单位 + scale 元数据
    tick: 0,
    // ★ v6+：把宿主注入的当前世界身份写进 state 顶层，前端可同步从 state.value 拿到。
    //   init/start_init 会再覆盖一次（兜底）。Map 数据绑定 / 角色面板 / 事件源都靠它。
    ..._wn ? { worldName: _wn } : {},
    ..._wid != null && _wid !== "" ? { worldId: _wid } : {},
    world: { w: WORLD_X_RANGE[1] - WORLD_X_RANGE[0], h: WORLD_Z_RANGE[1] - WORLD_Z_RANGE[0] },
    /** v3 增强：玩家出生点 (0,0) */
    spawn: { ...PLAYER_SPAWN },
    /** v3 增强：scale / 视距配置 */
    scale: {
      meter: TERRAIN_SCALE_METER,
      block_size: TERRAIN_BLOCK_SIZE_M,
      chunk_size_blocks: CHUNK_SIZE_BLOCKS,
      chunk_size_meters: CHUNK_SIZE_M,
      ground_size: TERRAIN_GROUND_SIZE_M,
      ground_height: TERRAIN_GROUND_HEIGHT_M,
      x_range: [...WORLD_X_RANGE],
      z_range: [...WORLD_Z_RANGE]
    },
    roles: Array.isArray(ctx?.roles) ? ctx.roles : [],
    selections: { participants: [], spectators: [], enemies: [] },
    /** ★ fix⑤：前端 localEnemies 状态（开局未上报 bounds 时按世界边界处理） */
    mapBounds: null,
    localMobsEpoch: 0,
    entities: [],
    chests: [],
    potions: [],
    floaters: [],
    vfx: [],
    // ★ game.md 打击特效：宿主侧生成的战斗粒子（spark/explosion/slash_arc/fireball/heal_ring/buff_ring）
    skills: buildSkills(card),
    items: buildItems(card, QUICKBAR_PAGE_SIZE, void 0),
    skillMeta: {},
    itemMeta: {},
    skillPage: 0,
    itemPage: 0,
    playerCard: card,
    exp: 0,
    money: 0,
    drops: [],
    kills: 0,
    events: [],
    map: null,
    mapSource: "fallback",
    regions: [],
    // ★ v4：由 initRegions() 填充（城镇 + 6 野区）
    town: null,
    // ★ v4：由 ensureTown() 填充（建筑 + 中立角色）
    // ★ 实体形象：图库 / 角色绑定 / 生成状态（persistSys 持久化）
    spriteGallery: [],
    spriteBinds: {},
    spriteGen: { status: "idle", message: "", at: 0 },
    spriteRevision: 0,
    result: null
  };
}
function pushEvent(s, text) {
  s.events.push(text);
  if (s.events.length > 40) s.events = s.events.slice(-40);
}
function floater(s, text, x, y, opts) {
  s.floaters.push({
    id: `f_${s.tick}_${Math.random().toString(36).slice(2, 6)}`,
    text,
    x,
    y,
    life: 24,
    kind: opts?.kind,
    color: opts?.color
  });
  if (s.floaters.length > 30) s.floaters = s.floaters.slice(-30);
}
function pushVfx(s, p) {
  if (!Array.isArray(s.vfx)) s.vfx = [];
  s.vfx.push({ id: `vfx_${s.tick}_${Math.random().toString(36).slice(2, 6)}`, ...p });
  const arr = s.vfx;
  const sideOf = /* @__PURE__ */ new Map();
  for (const e of s.entities) sideOf.set(String(e.id), e.side);
  const MAX_PER_ENTITY = 3;
  const MAX_MOB_TOTAL = 5;
  const perEnt = /* @__PURE__ */ new Map();
  let mobCount = 0;
  const keep = [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    const entKey = v.entityId != null ? String(v.entityId) : null;
    if (entKey != null) {
      const cnt = perEnt.get(entKey) || 0;
      if (cnt >= MAX_PER_ENTITY) continue;
      perEnt.set(entKey, cnt + 1);
    }
    if (entKey != null && sideOf.get(entKey) === "enemy") {
      if (mobCount >= MAX_MOB_TOTAL) continue;
      mobCount += 1;
    }
    keep.push(v);
  }
  keep.reverse();
  s.vfx = keep.length > 60 ? keep.slice(-60) : keep;
}
function skillFxKind(skill) {
  const t = String(skill?.type || "");
  if (t === "heal") return "heal";
  if (t === "buff") return "buff";
  if (t === "atk") return str(skill?.range, "melee") === "ranged" ? "ranged" : "melee";
  const n = String(skill?.name || "");
  if (/治|疗|愈|回复|恢复|回春|奶|复苏/.test(n)) return "heal";
  if (/盾|护|祝福|增益|强化|加攻|加防|buff/i.test(n)) return "buff";
  if (/球|箭|弹|术|咒|射|火|冰|雷|电|风|毒|远程/.test(n)) return "ranged";
  return "melee";
}
function resolveAIGather(s, ent, g) {
  ent._aiGatherArrived = { zoneName: String(g.zoneName || ""), tick: s.tick, reqId: String(g.reqId || "") };
  pushEvent(s, ent.name + " 到达" + (g.zoneName || "野外") + "，开始采集");
  floater(s, "采集中...", ent.x, ent.y - 1.5);
  pushVfx(s, { kind: "spark", entityId: ent.id, x: ent.x, y: ent.y, life: 10, total: 10, color: "#9CFF6B" });
  if (!s.aiGatherCd || typeof s.aiGatherCd !== "object") s.aiGatherCd = {};
  s.aiGatherCd[ent.id + "|" + (g.zoneName || "_")] = s.tick + AI_GATHER_COOLDOWN_TICKS;
  g.paid = true;
  return true;
}
function resolveAIInteract(s, ent, it) {
  const tgt = s.entities.find((e) => e.id === it.targetId && e.alive);
  if (!tgt) return false;
  pushEvent(s, `${ent.name} 与 ${tgt.name} 交谈`);
  floater(s, "…", tgt.x, tgt.y - 1.5);
  if (!Array.isArray(s.aiTalks)) s.aiTalks = [];
  s.aiTalks.push({
    id: `t_${s.tick}_${Math.random().toString(36).slice(2, 6)}`,
    from: ent.name,
    to: tgt.name,
    targetId: tgt.id,
    x: tgt.x,
    y: tgt.y,
    life: 30
  });
  if (s.aiTalks.length > 20) s.aiTalks = s.aiTalks.slice(-20);
  it.done = true;
  return true;
}
function tickAIOrders(s) {
  const ents = Array.isArray(s.entities) ? s.entities : [];
  ents.forEach((ent) => {
    const g = ent._aiGather;
    if (g && !g.paid) {
      const arrived = dist(ent, { x: g.x, y: g.y }) <= AI_GATHER_ARRIVE_M;
      const elapsed = s.tick - (g.startedTick || s.tick);
      if (arrived && elapsed >= AI_GATHER_TICKS) {
        const cdKey = `${ent.id}|${g.zoneName || "_"}`;
        const cdUntil = num2((s.aiGatherCd || {})[cdKey], 0);
        if (s.tick >= cdUntil) {
          ent.actionBobMs = 300;
          resolveAIGather(s, ent, g);
        } else {
          g.paid = true;
        }
      } else if (elapsed > AI_GATHER_TICKS * 6) {
        g.paid = true;
      }
      if (g.paid) delete ent._aiGather;
    }
    const it = ent._aiInteract;
    if (it && !it.done) {
      const tgt = s.entities.find((e) => e.id === it.targetId && e.alive);
      if (!tgt) {
        it.done = true;
      } else if (dist(ent, tgt) <= AI_INTERACT_M) {
        ent.actionBobMs = 300;
        resolveAIInteract(s, ent, it);
      } else if (s.tick - (it.startedTick || s.tick) > 600) {
        it.done = true;
      }
      if (it.done) delete ent._aiInteract;
    }
  });
}
function pickWeighted(list) {
  const arr = Array.isArray(list) ? list.filter((x) => x && typeof x === "object") : [];
  if (!arr.length) return null;
  const total = arr.reduce((a, b) => a + Math.max(0, num2(b.w, 1)), 0);
  if (total <= 0) return arr[Math.floor(rnd(0, arr.length))] || null;
  let r = rnd(0, total);
  for (const it of arr) {
    r -= Math.max(0, num2(it.w, 1));
    if (r <= 0) return it;
  }
  return arr[arr.length - 1] || null;
}
function isCoreItem(s, it) {
  const nm = str(it?.name);
  if (!nm) return false;
  const meta = (s.itemMeta || {})[nm];
  if (meta && typeof meta === "object") {
    if (String(meta.grant || "") === "skill" || meta.core === true) return true;
  }
  return CORE_ITEM_RE.test(nm);
}
function dropKillChest(s, target) {
  if (Math.random() >= KILL_DROP_CHEST_P) return;
  const table = Array.isArray(target.dropTable) && target.dropTable.length ? target.dropTable : Array.isArray(s.dropTable) && s.dropTable.length ? s.dropTable : DEFAULT_DROP_TABLE;
  const pick2 = pickWeighted(table);
  const item = str(pick2?.name, "干粮");
  const bounty = target.bounty;
  const lv = Math.max(1, Math.round(num2(target.level, 1)));
  const exp = Math.max(5, Math.round(num2(bounty?.exp, 8 + lv * 4) * 0.5));
  const money = Math.max(3, Math.round(num2(bounty?.money, 5 + lv * 3) * 0.5));
  const ang = rnd(0, Math.PI * 2);
  const off = 0.7 + rnd(0, 1);
  const cx = clampX(target.x + Math.cos(ang) * off);
  const cy = clampY(target.y + Math.sin(ang) * off);
  s.chests = Array.isArray(s.chests) ? s.chests : [];
  s.chests.push({
    id: `chest_kill_${s.tick}_${s.chests.length}`,
    x: cx,
    y: cy,
    opened: false,
    loot: { exp, money, item },
    tier: 1,
    bornTick: Math.round(num2(s.tick, 0))
  });
  floater(s, "掉落宝箱", cx, cy - 2);
  pushEvent(s, `${target.name} 掉落了一个宝箱`);
}
var STAND_REGEN_TICKS = 10;
var STAND_REGEN_RATIO = 0.05;
var STAND_REGEN_TIMER = "__standRegenTimer";
function standDummyRegen(s) {
  for (const e of s.entities) {
    const ex = e;
    if (ex.trainingDummy !== true) continue;
    if (String(ex.dummyMode || "") !== "stand") continue;
    if (e.alive === false) continue;
    let t = Math.max(0, num2(ex[STAND_REGEN_TIMER], 0) - 1);
    if (e.hp <= 0) {
      e.hp = Math.max(1, Math.round(num2(e.maxHp, e.hp) || 1));
      ex.deathMs = void 0;
      t = 0;
    } else if (t <= 0) {
      const maxHp = Math.max(1, Math.round(num2(e.maxHp, e.hp) || 1));
      if (e.hp < maxHp) {
        e.hp = Math.min(maxHp, e.hp + Math.max(1, Math.round(maxHp * STAND_REGEN_RATIO)));
      }
      t = STAND_REGEN_TICKS;
    }
    ex[STAND_REGEN_TIMER] = t;
  }
}
function damage2(s, target, amount, attacker, src) {
  if (amount > 0 && (target?.side === "player" || attacker?.side === "player")) {
    const pc = s.playerCombat || (s.playerCombat = {
      level: "none",
      lastCombatTick: 0,
      sinceTick: 0,
      nearbyEnemies: 0
    });
    pc.lastCombatTick = s.tick;
    if (pc.level !== "engaged") {
      pc.sinceTick = s.tick;
      pc.level = "engaged";
    }
  }
  target.hp = clamp2(target.hp - amount, 0, target.maxHp);
  if (amount > 0) {
    target.hitFlashMs = 250;
    if (attacker && attacker.side === "enemy") {
      const _adx = target.x - attacker.x, _ady = target.y - attacker.y;
      const _aAng = Math.atan2(_ady, _adx) * 180 / Math.PI;
      if (attacker.isRanged) {
        pushVfx(s, {
          kind: "fireball",
          entityId: attacker.id,
          targetEntityId: target.id,
          x: attacker.x,
          y: attacker.y,
          targetX: target.x,
          targetY: target.y,
          facing: num2(attacker.facing, 0),
          life: 16,
          total: 16,
          color: "#ff8c3a",
          size: 1
        });
      } else {
        pushVfx(s, {
          kind: "slash_arc",
          entityId: attacker.id,
          x: attacker.x,
          y: attacker.y,
          facing: num2(attacker.facing, 0),
          angle: _aAng,
          life: 10,
          total: 10,
          color: "#ff7b6b",
          size: 1.2
        });
      }
    }
    pushVfx(s, { kind: "spark", entityId: target.id, x: target.x, y: target.y, life: 8, total: 8, color: "#ff5a5a" });
    pushVfx(s, { kind: "explosion", entityId: target.id, x: target.x, y: target.y, life: 6, total: 6, color: "#ff8c3a" });
    if (attacker) attacker.actionBobMs = 300;
    const hurtColor = target.side === "enemy" ? HURT_ENEMY_COLOR : HURT_PLAYER_COLOR;
    floater(s, `-${Math.round(amount)}`, target.x, target.y - 1.2, { kind: "damage", color: hurtColor });
    setHeadBadge(s, target, {
      kind: "hurt",
      color: hurtColor,
      icon: src?.icon || void 0,
      label: src?.label || HURT_LABEL,
      bornTick: s.tick,
      expireTick: s.tick + HURT_BADGE_TICKS
    });
    s.screenShake = 6;
    s.screenShakeIntensity = 4;
    s.hitStopFrames = 3;
    if (attacker) {
      const dx = target.x - attacker.x, dy = target.y - attacker.y;
      const d = Math.hypot(dx, dy) || 1;
      target.knockbackVx = dx / d * 0.4;
      target.knockbackVy = dy / d * 0.4;
    }
  }
  if (target.hp <= 0 && target.alive && !target.deathMs) {
    target.deathMs = 400;
    if (String(target.id).startsWith(QUEST_CARGO_PREFIX)) {
      const qid = String(target.id).slice(QUEST_CARGO_PREFIX.length);
      const qp = (s.quests || {})[qid];
      if (qp && qp.status === "active") {
        qp.status = "failed";
        qp.failReason = "cargo";
        qp.cargoId = "";
        const qd = questById(s, qid);
        s.questNotice = `护送失败：${qd ? qd.title : qid}（货物被打掉了）`;
        pushEvent(s, `护送失败：${qd ? qd.title : qid}`);
      }
    }
    if (target.trainingDummy === true) {
      const dummyMode = String(target.dummyMode || "");
      if (dummyMode !== "stand") {
        const dummyFlagKey = `dummy_destroyed_${target.id}`;
        void setPlayerFlag(ctxRef?.(), dummyFlagKey, true);
        pushEvent(s, `${target.name} 散架了`);
      } else {
        pushEvent(s, `${target.name} 重新立了起来`);
      }
    } else if (target.side === "vehicle") {
      const vid = String(target.id).replace(/^veh_/, "");
      s.convoyVehicleDown = { vehicleId: vid, at: Date.now() };
      s.vehicleRide = null;
      s.driverMoveTo = null;
      s.entities = s.entities.filter((e) => e.id !== target.id);
      pushEvent(s, `${target.name} 被打坏，拖回车库修整`);
    } else if (target.side === "ally") {
      const wasInParty = Array.isArray(s.partyIds) ? s.partyIds.indexOf(target.id) >= 0 : false;
      const wasManaged = target._aiManaged === true || Array.isArray(s.aiManagedIds) && s.aiManagedIds.map(String).indexOf(String(target.id)) >= 0;
      if (Array.isArray(s.partyIds)) {
        s.partyIds = s.partyIds.filter((x) => String(x) !== String(target.id));
      }
      if (Array.isArray(s.aiManagedIds)) {
        s.aiManagedIds = s.aiManagedIds.filter((x) => String(x) !== String(target.id));
      }
      delete target._aiManaged;
      delete target._aiMoveTo;
      delete target._aiMoveToTick;
      delete target._aiAttackTarget;
      delete target._aiAttackTick;
      if (wasInParty || wasManaged) {
        pushEvent(s, `${target.name} 阵亡，已脱离队伍（可重新召唤 / 组队复活）`);
      }
    } else if (target.side === "enemy") {
      s.kills += 1;
      const bounty = target.bounty;
      const expGain = bounty?.exp != null ? Math.round(num2(bounty.exp, 10)) : 8 + target.level * 4;
      const moneyGain = bounty?.money != null ? Math.round(num2(bounty.money, 8)) : 5 + target.level * 3;
      gainPlayerExp(s, expGain);
      s.money += moneyGain;
      if (Math.random() < 0.5) {
        const drop = ["野兽皮", "锋利的爪", "兽骨"][Math.floor(Math.random() * 3)];
        s.drops.push(drop);
      }
      dropKillChest(s, target);
      noteQuestKill(s, target.name);
      pushEvent(s, `击败 ${target.name}，获得 ${expGain} 经验、${moneyGain} 金钱`);
      grantPartyExp(s, expGain, moneyGain);
    } else {
      pushEvent(s, `${target.name} 倒下了`);
    }
  }
}
var COMBAT_HOLD_TICKS = 300;
var COMBAT_NEARBY_ENEMY_M = 20;
function updatePlayerCombatState(s, player) {
  const pc = s.playerCombat || (s.playerCombat = {
    level: "none",
    lastCombatTick: -999999,
    sinceTick: 0,
    nearbyEnemies: 0
  });
  let near = 0;
  for (const e of s.entities) {
    if (e.side !== "enemy" || e.alive === false) continue;
    if (dist(player, e) <= COMBAT_NEARBY_ENEMY_M) near += 1;
  }
  pc.nearbyEnemies = near;
  const prev = pc.level;
  let next = prev;
  if (s.tick - pc.lastCombatTick <= COMBAT_HOLD_TICKS) {
    next = "engaged";
  } else if (near > 0) {
    next = "skirmish";
  } else {
    next = "none";
  }
  if (next !== prev) {
    pc.level = next;
    pc.sinceTick = s.tick;
    pc.combatTransition = { from: prev, to: next, tick: s.tick };
    if (next === "none") pc.lastCombatTick = -999999;
  }
}
function moveTowards(e, tx, ty, speed) {
  const dx = tx - e.x;
  const dy = ty - e.y;
  const d = Math.hypot(dx, dy) || 1;
  e.vx = dx / d * speed;
  e.vy = dy / d * speed;
  if (Math.abs(dx) > 2) e.facing = dx > 0 ? 0 : 180;
}
function regionAt(x, y) {
  const p = { x, y };
  const town = WORLD_REGIONS[0];
  if (dist(p, town) <= town.r) return town;
  let best = WORLD_REGIONS[1];
  let bestD = Infinity;
  for (let i = 1; i < WORLD_REGIONS.length; i++) {
    const r = WORLD_REGIONS[i];
    const d = Math.hypot(r.x - x, r.y - y);
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}
function nearestWildRegion(x, y) {
  let best = WORLD_REGIONS[1];
  let bestD = Infinity;
  for (let i = 1; i < WORLD_REGIONS.length; i++) {
    const r = WORLD_REGIONS[i];
    const d = Math.hypot(r.x - x, r.y - y);
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}
var LOCAL_ENEMY_PREFIXES = ["mapmob_", "localmob_", "zone_"];
function isLocalEnemyId(id) {
  const v = str(id);
  return LOCAL_ENEMY_PREFIXES.some((p) => v.startsWith(p));
}
var enemyNav = null;
var enemyNavEpoch = "";
var ENEMY_NAV_R = 0.38;
var AI_NAV_R = 0.38;
var B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64ToBytes(b64) {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/]/g, "");
  if (!clean) return null;
  const n = clean.length;
  const out = new Uint8Array(Math.floor(n * 3 / 4));
  let o = 0;
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < n; i++) {
    const v = B64_ALPHABET.indexOf(clean.charAt(i));
    if (v < 0) continue;
    buf = buf << 6 | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = buf >> bits & 255;
    }
  }
  return o === out.length ? out : out.slice(0, o);
}
function applyEnemyNavPayload(payload) {
  if (!payload || typeof payload !== "object") return;
  const epoch = str(payload.epoch, "");
  if (epoch && epoch === enemyNavEpoch) return;
  const pkt = payload.grid;
  if (!pkt || num2(pkt.v, 0) !== 1) return;
  const cols = num2(pkt.cols, 0);
  const rows = num2(pkt.rows, 0);
  const total = cols * rows;
  if (!(cols > 0) || !(rows > 0) || total > 4e6) return;
  const bytes = b64ToBytes(str(pkt.blocked, ""));
  if (!bytes || bytes.length !== total) {
    console.warn("[field-survival] walkGrid 载荷解码失败，保持上一份网格：", bytes?.length, total);
    return;
  }
  enemyNav = { cols, rows, blocked: bytes };
  enemyNavEpoch = epoch;
}
function navBlocked(g, gx, gz) {
  if (gx < 0 || gx >= g.cols || gz < 0 || gz >= g.rows) return true;
  return g.blocked[gz * g.cols + gx] === 1;
}
function navFree(g, x, y, r) {
  const toGx = (mx) => Math.floor(mx + g.cols / 2);
  const toGz = (my) => Math.floor(my + g.rows / 2);
  if (r <= 0) return !navBlocked(g, toGx(x), toGz(y));
  const left = toGx(x - r);
  const right = toGx(x + r);
  const top = toGz(y - r);
  const bottom = toGz(y + r);
  return !navBlocked(g, left, top) && !navBlocked(g, right, top) && !navBlocked(g, left, bottom) && !navBlocked(g, right, bottom);
}
function navResolve(g, x, y, nx, ny, r) {
  if (!navFree(g, x, y, r)) return { x: nx, y: ny };
  let outX = x;
  let outY = y;
  if (navFree(g, nx, y, r)) outX = nx;
  if (navFree(g, outX, ny, r)) outY = ny;
  return { x: outX, y: outY };
}
var NAV_DIRS = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1]
];
function navStep(g, x, y, dx, dy, step2, r) {
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return { x, y };
  const ux = dx / len;
  const uy = dy / len;
  const order = NAV_DIRS.map(([ax, ay]) => {
    const l = Math.hypot(ax, ay);
    const nx = ax / l;
    const ny = ay / l;
    return { nx, ny, dot: nx * ux + ny * uy };
  }).filter((c) => c.dot > -0.35).sort((a, b) => b.dot - a.dot);
  for (const c of order) {
    const nx = x + c.nx * step2;
    const ny = y + c.ny * step2;
    if (navFree(g, nx, ny, r)) return { x: nx, y: ny };
  }
  return navResolve(g, x, y, x + ux * step2, y + uy * step2, r);
}
function navNearestFree(g, x, y, r, maxRing = 8) {
  const cgx = Math.floor(x + g.cols / 2);
  const cgz = Math.floor(y + g.rows / 2);
  const center = (gx, gz) => ({
    x: gx - g.cols / 2 + 0.5,
    y: gz - g.rows / 2 + 0.5
  });
  if (navFree(g, x, y, r)) return { x, y };
  for (let ring = 1; ring <= maxRing; ring++) {
    for (let d = -ring; d <= ring; d++) {
      const cand = [
        [cgx + d, cgz - ring],
        [cgx + d, cgz + ring],
        [cgx - ring, cgz + d],
        [cgx + ring, cgz + d]
      ];
      for (const [gx, gz] of cand) {
        const c = center(gx, gz);
        if (navFree(g, c.x, c.y, r)) return c;
      }
    }
  }
  return null;
}
function moveEnemyCollide(e, dx, dy) {
  if (!enemyNav) {
    e.x += dx;
    e.y += dy;
    return;
  }
  const step2 = Math.hypot(dx, dy);
  if (step2 < 1e-6) return;
  const p = navStep(enemyNav, e.x, e.y, dx, dy, step2, ENEMY_NAV_R);
  e.x = p.x;
  e.y = p.y;
}
function unstickEnemies(s) {
  if (!enemyNav) return;
  for (const e of s.entities) {
    if (e.side !== "enemy" || !e.alive) continue;
    if (navFree(enemyNav, e.x, e.y, ENEMY_NAV_R)) continue;
    const c = navNearestFree(enemyNav, e.x, e.y, ENEMY_NAV_R);
    if (!c) continue;
    e.x = c.x;
    e.y = c.y;
    if ("homeX" in e && !navFree(enemyNav, num2(e.homeX, c.y), ENEMY_NAV_R)) {
      e.homeX = c.x;
    }
    if ("homeY" in e && !navFree(enemyNav, c.x, num2(e.homeY), ENEMY_NAV_R)) {
      e.homeY = c.y;
    }
  }
}
function mapBound(s) {
  const b = s.mapBounds;
  if (b && num2(b.lx, 0) > 0 && num2(b.ly, 0) > 0) return { lx: num2(b.lx, 0), ly: num2(b.ly, 0) };
  return { lx: WORLD_X_RANGE[1] - 10, ly: WORLD_Z_RANGE[1] - 10 };
}
function clampToBound(s, x, y) {
  const b = mapBound(s);
  return { x: clamp2(x, -b.lx, b.lx), y: clamp2(y, -b.ly, b.ly) };
}
function defaultSpawnPoint(s, i, n) {
  const cnt = Math.max(1, n | 0);
  const ang = i % cnt / cnt * Math.PI * 2 + rnd(0, Math.PI * 0.35);
  const rad = 6 + Math.random() * 14;
  return clampToBound(s, Math.cos(ang) * rad, Math.sin(ang) * rad);
}
function fixSpawnWithNav(s) {
  if (!enemyNav || !Array.isArray(s.entities)) return;
  for (const e of s.entities) {
    if (!e || !e._needNavFix) continue;
    const free = navNearestFree(enemyNav, e.x, e.y, 0.4, 12) || navNearestFree(enemyNav, e.x, e.y, 0.4, 24);
    if (free) {
      e.x = free.x;
      e.y = free.y;
      e.homeX = free.x;
      e.homeY = free.y;
    }
    delete e._needNavFix;
  }
}
function regionOutOfMap(s, r) {
  const b = s.mapBounds;
  if (!b || !(num2(b.lx, 0) > 0) || !(num2(b.ly, 0) > 0)) return false;
  return Math.abs(r.x) - r.r >= num2(b.lx, 0) || Math.abs(r.y) - r.r >= num2(b.ly, 0);
}
function applyLocalEnemies(s, payload) {
  if (!payload || typeof payload !== "object") {
    if (num2(s.localMobsEpoch, 0) > 0) return -1;
    return 0;
  }
  const epoch = num2(payload.epoch, 0);
  if (epoch > 0 && num2(s.localMobsEpoch, 0) === epoch) {
    const alive = s.entities.filter((e) => e.side === "enemy" && isLocalEnemyId(e.id)).length;
    if (alive > 0) return 0;
  }
  const b = payload.bounds || {};
  const lx = num2(b.lx, 0);
  const ly = num2(b.ly, 0);
  if (lx > 0 && ly > 0) s.mapBounds = { lx, ly };
  const list = Array.isArray(payload.list) ? payload.list : [];
  s.entities = s.entities.filter((e) => !((e.side === "enemy" || e.trainingDummy === true) && isLocalEnemyId(e.id)));
  if (lx > 0 && ly > 0) {
    s.entities = s.entities.filter((e) => {
      if (e.side !== "enemy" || isLocalEnemyId(e.id)) return true;
      return String(e.id).startsWith("mob_") ? false : Math.abs(e.x) <= lx && Math.abs(e.y) <= ly;
    });
  }
  let built = 0;
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const side = str(raw.side);
    const isDummy = raw.trainingDummy === true;
    if (!isDummy && side && side !== "enemy") continue;
    if (raw.alive === false) continue;
    const id = str(raw.id);
    if (!id) continue;
    const lv = Math.max(1, Math.round(num2(raw.level, 1)));
    const maxHp = Math.max(1, Math.round(num2(raw.maxHp, num2(raw.hp, 60)) || 60));
    const at = clampToBound(s, num2(raw.x, 0), num2(raw.y, 0));
    const e = makeEntity({ id, name: str(raw.name, "野怪"), hp: maxHp, level: lv }, "enemy", at.x, at.y, built);
    const ex = e;
    if (isDummy) e.side = side === "ally" || side === "neutral" || side === "enemy" ? side : "neutral";
    e.hp = clamp2(Math.round(num2(raw.hp, maxHp)), 1, maxHp);
    e.maxHp = maxHp;
    e.atk = Math.max(1, Math.round(num2(raw.atk, e.atk)));
    e.facing = num2(raw.facing, e.facing);
    e.cooldown = Math.max(0, Math.round(num2(raw.cooldown, 0)));
    const home = clampToBound(s, num2(raw.homeX, at.x), num2(raw.homeY, at.y));
    ex.isLocal = true;
    ex.regionId = str(raw.regionId, "local");
    ex.homeX = home.x;
    ex.homeY = home.y;
    ex.aiState = "idle";
    ex.wanderTimer = 0;
    if (raw.trainingDummy === true) {
      ex.trainingDummy = true;
      ex.dummyMode = str(raw.dummyMode, "") || void 0;
    }
    if (raw.bounty && typeof raw.bounty === "object") ex.bounty = { ...raw.bounty };
    if (Array.isArray(raw.dropTable) && raw.dropTable.length) {
      ex.dropTable = raw.dropTable.map((d) => ({ name: str(d?.name, ""), w: num2(d?.w, 1) })).filter((d) => d.name);
    }
    if (raw.is_boss === true) {
      ex.is_boss = true;
      ex.bossScale = Math.max(1, num2(raw.bossScale, 1.4));
      const img = str(raw.exSprite, "");
      if (img) {
        ex.exSprite = img;
        ex.customSprite = raw.customSprite && typeof raw.customSprite === "object" ? { ...raw.customSprite } : { image: img, source: "npc_ex" };
      }
    }
    if (raw.fresh === true) ex.fresh = true;
    if (raw.ex_pack === true) ex.ex_pack = true;
    if (raw.description) ex.description = String(raw.description);
    s.entities.push(e);
    built += 1;
  }
  s.localMobsEpoch = epoch > 0 ? epoch : num2(s.localMobsEpoch, 0);
  return built;
}
var REGION_MOB_NAMES = {
  wood: ["巨狼", "哥布林斥候"],
  shore: ["毒蛇", "蝙蝠"],
  mine: ["骷髅兵", "哥布林斥候"],
  ruin: ["骷髅兵", "荒野游荡者"],
  marsh: ["毒蛇", "巨狼"],
  wild: ["哥布林斥候", "巨狼", "荒野游荡者"]
};
var MOB_PRESETS = {
  "哥布林斥候": { hp: 30, atk: 6 },
  "巨狼": { hp: 60, atk: 10 },
  "毒蛇": { hp: 25, atk: 8 },
  "蝙蝠": { hp: 20, atk: 5 },
  "骷髅兵": { hp: 50, atk: 12 },
  "荒野游荡者": { hp: 40, atk: 6 }
};
var _mobSeq = 0;
function initRegions(s) {
  s.regions = WORLD_REGIONS.map((r) => ({
    id: r.id,
    name: r.name,
    short: r.short,
    kind: r.kind,
    x: r.x,
    y: r.y,
    r: r.r,
    safe: r.safe,
    lv: r.lv,
    mobs: r.mobs,
    desc: r.desc,
    aliveCount: 0,
    playerInside: false,
    leftTick: -1,
    nextSpawnTick: -1,
    spawnCount: 0
  }));
}
function countAliveInRegion(s, regionId) {
  let n = 0;
  for (const e of s.entities) {
    if (e.side === "enemy" && e.alive !== false && e.regionId === regionId) n++;
  }
  return n;
}
function regionSpawnPoint(s, region) {
  const player = s.entities.find((e) => e.side === "player");
  const town = WORLD_REGIONS[0];
  let x = region.x, y = region.y;
  for (let t = 0; t < 8; t++) {
    const a = rnd(0, Math.PI * 2);
    const d = region.r * (0.35 + rnd(0, 0.55));
    const cb = clampToBound(s, region.x + Math.cos(a) * d, region.y + Math.sin(a) * d);
    const cx = clampX(cb.x);
    const cy = clampY(cb.y);
    if (Math.hypot(cx - town.x, cy - town.y) < town.r + TOWN_SPAWN_BUFFER_M) continue;
    if (player && player.alive && Math.hypot(cx - player.x, cy - player.y) < 12) continue;
    x = cx;
    y = cy;
    break;
  }
  return { x, y };
}
function spawnRegionMobs(s, region, n) {
  const names = REGION_MOB_NAMES[region.id] || ["荒野游荡者"];
  const archs = s.map?.enemy_archetypes && s.map.enemy_archetypes.length ? s.map.enemy_archetypes : null;
  const lv = Math.max(1, region.lv);
  for (let i = 0; i < n; i++) {
    const name = names[(_mobSeq + i) % names.length];
    const at = regionSpawnPoint(s, region);
    const preset = MOB_PRESETS[name] || { hp: 40, atk: 6 };
    const arch = archs ? archs[(_mobSeq + i) % archs.length] : null;
    const hp = Math.round((arch ? num2(arch.hp, preset.hp) * 0.6 : preset.hp) + (lv - 1) * 10);
    const e = makeEntity({ id: `mob_${region.id}_${_mobSeq++}`, name, hp, level: lv }, "enemy", at.x, at.y, i);
    e.atk = Math.round((arch ? num2(arch.atk, preset.atk) * 0.6 : preset.atk) + (lv - 1) * 2);
    e.regionId = region.id;
    e.homeX = at.x;
    e.homeY = at.y;
    e.aiState = "idle";
    e.wanderTimer = 0;
    e.bounty = arch && arch.bounty ? { ...arch.bounty } : { exp: 8 + lv * 4, money: 5 + lv * 3 };
    s.entities.push(e);
  }
}
function regionTick(s, player) {
  if (num2(s.localMobsEpoch, 0) > 0) return;
  if (!Array.isArray(s.regions) || !s.regions.length) initRegions(s);
  if (!s.town || !s.town.buildings) ensureTown(s);
  const cur = regionAt(player.x, player.y);
  for (const r of s.regions) {
    const inside = r.id === cur.id;
    r.aliveCount = countAliveInRegion(s, r.id);
    if (inside) {
      r.playerInside = true;
      r.leftTick = -1;
      r.nextSpawnTick = -1;
      continue;
    }
    const wasInside = r.playerInside;
    r.playerInside = false;
    if (r.safe) continue;
    if (regionOutOfMap(s, r)) {
      r.leftTick = -1;
      r.nextSpawnTick = -1;
      continue;
    }
    if (wasInside || r.nextSpawnTick < 0) {
      r.leftTick = s.tick;
      r.nextSpawnTick = s.tick + REGION_RESPAWN_TICKS;
      continue;
    }
    if (s.tick >= r.nextSpawnTick) {
      const gap = Math.max(0, r.mobs - r.aliveCount);
      if (gap > 0) {
        spawnRegionMobs(s, r, gap);
        r.spawnCount += 1;
        pushEvent(s, `「${r.name}」重新聚集了 ${gap} 只野怪`);
      }
      r.nextSpawnTick = s.tick + REGION_RESPAWN_TICKS;
    }
  }
}
var TOWN_BUILDINGS = [];
var TOWN_NPCS = [];
function ensureTown(s) {
  const town = WORLD_REGIONS[0];
  if (!s.town || !s.town.buildings) {
    const townName = str(s.levelName, "") || town.name;
    s.town = {
      id: town.id,
      name: townName,
      x: town.x,
      y: town.y,
      r: town.r,
      safe: true,
      buildings: TOWN_BUILDINGS.map((b, i) => ({ ...b, id: `b_${i}` })),
      npcs: TOWN_NPCS.map((n, i) => ({ id: `npc_${i}`, ...n }))
    };
  }
  if (!s.entities.some((e) => e.side === "neutral")) {
    TOWN_NPCS.forEach((n, i) => {
      const e = makeEntity({ id: `npc_${i}`, name: n.name, hp: 200 }, "neutral", n.x, n.y, i);
      e.atk = 0;
      e.facing = [0, 90, 180, 270][i % 4];
      e.regionId = town.id;
      e.homeX = n.x;
      e.homeY = n.y;
      e.aiState = "npc";
      s.entities.push(e);
    });
  }
}
function step(s, input, poseHint) {
  const speed = MOVE_SPEED_M;
  const player = s.entities.find((e) => e.side === "player");
  if (!player || !player.alive) return;
  const _dec = Math.max(1, Math.round(tickDeltaMs(s) / TICK_MS_MS));
  s._tickDeltaMs = _dec * TICK_MS_MS;
  const pose = poseHint || input?.player;
  if (pose && Number.isFinite(num2(pose.x, NaN)) && Number.isFinite(num2(pose.y, NaN))) {
    player.x = clampX(num2(pose.x, player.x));
    player.y = clampY(num2(pose.y, player.y));
    player.facing = num2(pose.facing, player.facing);
    player.vx = 0;
    player.vy = 0;
  } else {
    const dx = num2(input?.dx, 0);
    const dy = num2(input?.dy, 0);
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
      const len = Math.hypot(dx, dy) || 1;
      player.vx = dx / len * speed;
      player.vy = dy / len * speed;
      player.facing = dx > 0 ? 0 : dx < 0 ? 180 : dy > 0 ? 90 : 270;
    } else if (input?.moveTo) {
      const tx = num2(input.moveTo.x, player.x);
      const ty = num2(input.moveTo.y, player.y);
      if (dist(player, { x: tx, y: ty }) > 1) moveTowards(player, tx, ty, speed);
      else {
        player.vx = 0;
        player.vy = 0;
      }
    } else {
      player.vx = 0;
      player.vy = 0;
    }
  }
  const enemies = s.entities.filter((e) => e.side === "enemy" && e.alive);
  const ride = s.vehicleRide;
  if (ride && ride.vehicleId) {
    const veh = s.entities.find((e) => e.id === `veh_${ride.vehicleId}` && e.alive !== false);
    if (veh) {
      veh.x = player.x;
      veh.y = player.y + 0.7;
      veh.facing = player.facing;
    }
  }
  const partyIds = Array.isArray(s.partyIds) ? s.partyIds : [];
  const _managedIds = Array.isArray(s.aiManagedIds) ? s.aiManagedIds.map(String) : [];
  const _recruitedIds = new Set(
    (Array.isArray(s.recruited) ? s.recruited : []).map((x) => String(x))
  );
  const isNoFollow = (a) => a?.noFollow === true || _recruitedIds.has(String(a?.id || ""));
  const allies = s.entities.filter((e) => e.side === "ally" && e.alive && (partyIds.indexOf(e.id) >= 0 || _managedIds.indexOf(String(e.id)) >= 0 || e._aiManaged));
  const neutrals = s.entities.filter(
    (e) => e.side === "neutral" && e.alive && !(e.trainingDummy === true)
  );
  const rideVeh = ride && ride.vehicleId ? s.entities.find((e) => e.id === `veh_${ride.vehicleId}` && e.alive !== false) || null : null;
  allies.forEach((a, i) => {
    if (ride && ride.mode === "ride" && ride.driverNpc && (String(a.id) === String(ride.driverNpc) || String(a.uid || "") === String(ride.driverNpc))) {
      const dm = s.driverMoveTo;
      if (dm && Number.isFinite(num2(dm.x, NaN)) && dist(a, dm) > 0.8) {
        const cc = clampToBound(s, num2(dm.x, a.x), num2(dm.y, a.y));
        moveTowards(a, cc.x, cc.y, speed);
      } else {
        a.vx = 0;
        a.vy = 0;
      }
      return;
    }
    const aiTarget = a._aiAttackTarget ? s.entities.find((e) => e.id === a._aiAttackTarget && e.alive) : null;
    const aiMove = a._aiMoveTo;
    const isAIManaged = !!a._aiManaged || _managedIds.indexOf(String(a.id)) >= 0;
    let target = aiTarget;
    if (!target) {
      if (partyIds.indexOf(a.id) >= 0) {
        if (isNoFollow(a)) {
          target = enemies.filter((e) => dist(a, e) < AI_MANAGED_ENGAGE_M).reduce((best, e) => !best || dist(a, e) < dist(a, best) ? e : best, null);
        } else {
          target = enemies.filter((e) => dist(player, e) < ALLY_ENGAGE_M).reduce((best, e) => !best || dist(player, e) < dist(player, best) ? e : best, null);
        }
      } else if (isAIManaged) {
        target = enemies.filter((e) => dist(a, e) < AI_MANAGED_ENGAGE_M).reduce((best, e) => !best || dist(a, e) < dist(best, e) ? e : best, null);
      }
    }
    let moveX, moveY, doMove = true;
    if (aiMove && s.tick - (a._aiMoveToTick || 0) < 600) {
      moveX = aiMove.x;
      moveY = aiMove.y;
      if (dist(a, aiMove) < 0.5) {
        delete a._aiMoveTo;
        delete a._aiMoveToTick;
      }
    } else if (partyIds.indexOf(a.id) >= 0) {
      if (isNoFollow(a)) {
        doMove = false;
        moveX = a.x;
        moveY = a.y;
      } else {
        const anchor = {
          x: player.x + Math.cos(i / Math.max(1, allies.length) * Math.PI * 2) * ALLY_FOLLOW_GAP_M,
          y: player.y + Math.sin(i / Math.max(1, allies.length) * Math.PI * 2) * ALLY_FOLLOW_GAP_M
        };
        moveX = anchor.x;
        moveY = anchor.y;
      }
    } else {
      doMove = false;
      moveX = a.x;
      moveY = a.y;
    }
    const dstX = target ? target.x : moveX;
    const dstY = target ? target.y : moveY;
    if (enemyNav && (target || doMove)) {
      const step2 = speed * 0.8 * TICK_DT_S;
      const p = navStep(enemyNav, a.x, a.y, dstX - a.x, dstY - a.y, step2, AI_NAV_R);
      a.x = p.x;
      a.y = p.y;
      a.vx = 0;
      a.vy = 0;
      if (Math.abs(dstX - a.x) > 2) a.facing = dstX > a.x ? 0 : 180;
    } else if (target) {
      moveTowards(a, target.x, target.y, speed * 0.92);
    } else if (doMove) {
      moveTowards(a, moveX, moveY, speed * 0.8);
    }
    if (partyIds.indexOf(a.id) >= 0 && !isNoFollow(a)) {
      const gap = Math.hypot(a.x - player.x, a.y - player.y);
      if (gap > ALLY_FOLLOW_GAP_M + 2) {
        const t = s.tick;
        if (a._flAt != null && t - a._flAt >= 15) {
          const lastGap = a._flGap;
          a._flStuck = gap > lastGap - 0.8 ? (a._flStuck || 0) + 1 : 0;
          a._flAt = t;
          a._flGap = gap;
          if (a._flStuck >= 2) {
            tpAllyNear(s, a);
            a._flStuck = 0;
          }
        } else if (a._flAt == null) {
          a._flAt = t;
          a._flGap = gap;
        }
      } else {
        a._flStuck = 0;
        a._flAt = null;
        a._flGap = null;
      }
    }
    if (target && dist(a, target) < ALLY_ATK_M && a.cooldown <= 0) {
      damage2(s, target, a.atk, a);
      a.cooldown = 30;
    }
  });
  tickAIOrders(s);
  s.entities.forEach((a) => {
    if (a.side === "player" || a.side === "ally") return;
    const mv = a._aiMoveTo;
    if (!mv) return;
    if (enemyNav) {
      const step2 = speed * 0.8 * TICK_DT_S;
      const p = navStep(enemyNav, a.x, a.y, mv.x - a.x, mv.y - a.y, step2, AI_NAV_R);
      a.x = p.x;
      a.y = p.y;
      a.vx = 0;
      a.vy = 0;
      if (Math.abs(mv.x - a.x) > 2) a.facing = mv.x > a.x ? 0 : 180;
    } else {
      moveTowards(a, mv.x, mv.y, speed * 0.8);
    }
    if (dist(a, mv) < 0.5) {
      delete a._aiMoveTo;
      delete a._aiMoveToTick;
    }
  });
  standDummyRegen(s);
  {
    const _party = Array.isArray(s.partyIds) ? s.partyIds : [];
    if (_party.length) {
      for (const a of s.entities) {
        if (a.side !== "ally" || !a.alive) continue;
        if (a.deathMs != null) continue;
        if (_party.indexOf(a.id) < 0) continue;
        const maxHp = Math.max(1, Math.round(num2(a.maxHp, a.hp) || 1));
        if (a.hp >= maxHp) continue;
        a.hp = Math.min(maxHp, a.hp + Math.max(1, Math.round(maxHp * 15e-4)));
      }
    }
  }
  enemies.forEach((e) => {
    const ex = e;
    if (ex.trainingDummy === true && String(ex.dummyMode || "") === "stand") {
      e.vx = 0;
      e.vy = 0;
      ex.aiState = "idle";
      return;
    }
    if (ex._aiOwner === "client") {
      const it = ex._mobIntent;
      const fresh = !!it && typeof it.atTick === "number" && s.tick - it.atTick <= 30;
      if (!fresh) {
        delete ex._aiOwner;
        delete ex._mobIntent;
      } else {
        const preyList2 = [rideVeh, player, ...allies, ...neutrals].filter((t) => t && t.alive);
        const tgt2 = it.targetId ? preyList2.find((t) => t.id === it.targetId) : void 0;
        const speedMul = it.intent === "retreat" ? 0.85 : it.intent === "flank" ? 0.6 : 0.72;
        let mvx = null;
        let mvy = null;
        if (it.intent === "retreat") {
          let near2 = null;
          for (const t of preyList2) if (!near2 || dist(e, t) < dist(e, near2)) near2 = t;
          if (near2) {
            const dx2 = e.x - near2.x;
            const dy2 = e.y - near2.y;
            const len2 = Math.hypot(dx2, dy2) || 1;
            mvx = e.x + dx2 / len2 * 3;
            mvy = e.y + dy2 / len2 * 3;
          }
        } else if (it.intent === "flank" && Number.isFinite(it.x) && Number.isFinite(it.y)) {
          mvx = it.x;
          mvy = it.y;
        } else if (tgt2) {
          if (dist(e, tgt2) > MOB_ATK_M) {
            const c2 = clampToBound(s, tgt2.x, tgt2.y);
            mvx = c2.x;
            mvy = c2.y;
          } else {
            e.vx = 0;
            e.vy = 0;
            if (e.cooldown <= 0) {
              damage2(s, tgt2, e.atk, e);
              e.cooldown = 45;
            }
            return;
          }
        }
        if (mvx != null && mvy != null) {
          const c3 = clampToBound(s, mvx, mvy);
          moveTowards(e, c3.x, c3.y, speed * speedMul);
          return;
        }
        delete ex._aiOwner;
        delete ex._mobIntent;
      }
    }
    const preyPool = [rideVeh, player, ...allies, ...neutrals].filter(
      (t) => t && t.alive && !(t.trainingDummy === true && String(t.dummyMode || "") === "stand")
    );
    const prey = preyPool.reduce((best, t) => !best || dist(e, t) < dist(e, best) ? t : best, null);
    const home = { x: num2(ex.homeX, e.x), y: num2(ex.homeY, e.y) };
    const preyIn = prey ? dist(e, prey) : Infinity;
    if (ex.aiState === "chase") {
      if (!prey || preyIn > MOB_DISENGAGE_M) {
        ex.aiState = "return";
        e.vx = 0;
        e.vy = 0;
        return;
      }
      if (preyIn > MOB_ATK_M) {
        const t = clampToBound(s, prey.x, prey.y);
        moveTowards(e, t.x, t.y, speed * 0.72);
        return;
      }
      e.vx = 0;
      e.vy = 0;
      if (e.cooldown <= 0) {
        damage2(s, prey, e.atk, e);
        e.cooldown = 45;
      }
      return;
    }
    if (prey && preyIn <= MOB_DETECT_M) {
      ex.aiState = "chase";
      if (preyIn > MOB_ATK_M) {
        const t = clampToBound(s, prey.x, prey.y);
        moveTowards(e, t.x, t.y, speed * 0.72);
        return;
      }
      e.vx = 0;
      e.vy = 0;
      if (e.cooldown <= 0) {
        damage2(s, prey, e.atk, e);
        e.cooldown = 45;
      }
      return;
    }
    if (ex.aiState !== "idle" && ex.aiState !== "npc") {
      ex.aiState = "idle";
      ex.wanderTimer = 0;
    }
    if (dist(e, home) > MOB_LEASH_R_M) {
      moveTowards(e, home.x, home.y, speed * 0.55);
      ex.wanderTimer = 0;
      return;
    }
    if (!(num2(ex.wanderTimer, 0) > 0)) {
      const wa = rnd(0, Math.PI * 2);
      const wr = rnd(2, MOB_WANDER_R_M);
      const w = clampToBound(s, home.x + Math.cos(wa) * wr, home.y + Math.sin(wa) * wr);
      ex.wanderX = w.x;
      ex.wanderY = w.y;
      ex.wanderTimer = Math.round(rnd(30, 90));
    }
    ex.wanderTimer = num2(ex.wanderTimer, 0) - 1;
    const wx = num2(ex.wanderX, home.x);
    const wy = num2(ex.wanderY, home.y);
    if (Math.hypot(wx - e.x, wy - e.y) > 1) moveTowards(e, wx, wy, speed * 0.35);
    else {
      e.vx = 0;
      e.vy = 0;
    }
  });
  neutrals.forEach((n) => {
    const threats = enemies.filter((e2) => dist(e2, n) <= MOB_DETECT_M);
    if (!threats.length) {
      n.vx = 0;
      n.vy = 0;
      return;
    }
    let nearN = threats[0];
    for (const e2 of threats) if (dist(e2, n) < dist(nearN, n)) nearN = e2;
    const dxN = n.x - nearN.x;
    const dyN = n.y - nearN.y;
    const lenN = Math.hypot(dxN, dyN) || 1;
    moveTowards(n, n.x + dxN / lenN * 3, n.y + dyN / lenN * 3, speed * 0.8);
  });
  unstickEnemies(s);
  s.entities.forEach((e) => {
    if (e.cooldown > 0) e.cooldown = Math.max(0, e.cooldown - _dec);
    if (e.hitFlashMs > 0) e.hitFlashMs = Math.max(0, e.hitFlashMs - 100);
    if (e.actionBobMs > 0) e.actionBobMs = Math.max(0, e.actionBobMs - 100);
    if (e.knockbackVx != null || e.knockbackVy != null) {
      e.vx += e.knockbackVx || 0;
      e.vy += e.knockbackVy || 0;
      e.knockbackVx = (e.knockbackVx || 0) * 0.75;
      e.knockbackVy = (e.knockbackVy || 0) * 0.75;
      if (Math.abs(e.knockbackVx) < 1e-3) e.knockbackVx = void 0;
      if (Math.abs(e.knockbackVy) < 1e-3) e.knockbackVy = void 0;
    }
    if (e.deathMs != null && e.deathMs > 0) {
      e.deathMs = Math.max(0, e.deathMs - 100);
      if (e.deathMs === 0) e.alive = false;
    }
    const _nowMs = Date.now();
    const buffExpired = e.buffUntilMs != null && _nowMs >= e.buffUntilMs || e.buffUntilMs == null && e.buffUntilTick != null && s.tick >= e.buffUntilTick;
    if (buffExpired) {
      e.buffUntilMs = void 0;
      e.buffUntilTick = void 0;
      const bn = e.buffName || "";
      if (bn && Array.isArray(e.buffs)) e.buffs = e.buffs.filter((n) => n !== bn);
      e.buffName = void 0;
      clearHeadBadge(s, e, "buff");
    }
    if (Array.isArray(e.headBadges) && e.headBadges.length) {
      const keep = e.headBadges.filter((b) => b.expireTick == null || b.expireTick > s.tick);
      if (keep.length !== e.headBadges.length) e.headBadges = keep;
    }
    if (!Number.isFinite(num2(e.vx, NaN))) e.vx = 0;
    if (!Number.isFinite(num2(e.vy, NaN))) e.vy = 0;
    if (!Number.isFinite(num2(e.x, NaN))) e.x = 0;
    if (!Number.isFinite(num2(e.y, NaN))) e.y = 0;
    const nx = e.x + e.vx * TICK_DT_S;
    const ny = e.y + e.vy * TICK_DT_S;
    if (e.side === "enemy" && e.isLocal) {
      const p = clampToBound(s, nx, ny);
      if (enemyNav) moveEnemyCollide(e, p.x - e.x, p.y - e.y);
      else {
        e.x = p.x;
        e.y = p.y;
      }
    } else if (e.side === "enemy" && enemyNav) {
      moveEnemyCollide(e, clampX(nx) - e.x, clampY(ny) - e.y);
    } else if (e.side === "ally") {
      const p = clampToBound(s, nx, ny);
      if (enemyNav) moveEnemyCollide(e, p.x - e.x, p.y - e.y);
      else {
        e.x = p.x;
        e.y = p.y;
      }
    } else {
      e.x = clampX(nx);
      e.y = clampY(ny);
    }
  });
  s.skills.forEach((k) => {
    if (k.cdLeft > 0) k.cdLeft = Math.max(0, k.cdLeft - _dec);
  });
  s.floaters = s.floaters.map((f) => ({ ...f, life: f.life - _dec })).filter((f) => f.life > 0);
  const _vfx = s.vfx;
  if (Array.isArray(_vfx) && _vfx.length) {
    s.vfx = _vfx.filter((v) => {
      v.life -= _dec;
      return v.life > 0;
    });
  }
  const _ri = s.rangeIndicators;
  if (Array.isArray(_ri) && _ri.length) {
    s.rangeIndicators = _ri.filter((r) => {
      r.life -= _dec;
      return r.life > 0;
    });
  }
  s.chests.forEach((c) => {
    if (c.opened) return;
    if (c.bornTick != null && Math.round(num2(s.tick, 0)) - Math.round(num2(c.bornTick, 0)) < CHEST_GRACE_TICKS) return;
    const opener = [player, ...allyPickers(s)].find((t) => t && dist(t, c) < CHEST_PICKUP_M);
    if (!opener) return;
    {
      c.opened = true;
      const loot = c.loot;
      const expGain = loot?.exp != null ? Math.round(num2(loot.exp, 15)) : 12 + Math.floor(rnd(0, 10));
      const moneyGain = loot?.money != null ? Math.round(num2(loot.money, 12)) : 15 + Math.floor(rnd(0, 20));
      const drop = loot?.item || ["生锈的钥匙", "干粮", "荧光石"][Math.floor(Math.random() * 3)];
      gainPlayerExp(s, expGain);
      s.money += moneyGain;
      s.drops.push(drop);
      addBagItemToCard(s, drop, 1);
      if (opener !== player) grantPartyExp(s, expGain, moneyGain);
      floater(s, `宝箱 +${expGain}exp`, c.x, c.y);
      floater(s, `+${drop}`, c.x, c.y - 1.1);
      pushEvent(s, `${opener === player ? "你" : opener.name}打开宝箱：${drop}，+${expGain} 经验，+${moneyGain} 金钱`);
      const ambN = Math.round(num2(c.ambush, 0));
      if (ambN > 0) {
        const aa = c.ambushArch || {};
        const lv = Math.max(1, Math.round(num2(aa.lv, 1)));
        const hpBase = Math.round(num2(aa.hp, 40));
        for (let i = 0; i < ambN; i++) {
          const ang = Math.PI * 2 * i / ambN + rnd(0, 0.8);
          const amb = makeEntity(
            { id: `ambush_${s.tick}_${i}`, name: String(aa.name || "游荡变异体"), hp: hpBase, level: lv },
            "enemy",
            clampX(c.x + Math.cos(ang) * 2.2),
            clampY(c.y + Math.sin(ang) * 2.2),
            i
          );
          amb.atk = Math.round(num2(aa.atk, 6));
          amb.def = Math.round(num2(aa.def, 2));
          amb.bounty = aa.bounty ? { ...aa.bounty } : { exp: 10, money: 8 };
          amb.camp = "hostile";
          amb.homeX = amb.x;
          amb.homeY = amb.y;
          s.entities.push(amb);
        }
        pushEvent(s, `⚠ 翻动补给箱惊动了附近的野怪：${String(aa.name || "野怪")}×${ambN} 从路边的阴影里扑出！`);
      }
    }
  });
  s.potions = s.potions.filter((p) => {
    let drinker = null;
    if (player.alive !== false && dist(player, p) < POTION_PICKUP_M && player.hp < player.maxHp) {
      drinker = player;
    } else {
      const cand = allyPickers(s).filter((a) => dist(a, p) < POTION_PICKUP_M && a.hp < a.maxHp).sort((a, b) => a.hp / Math.max(1, a.maxHp) - b.hp / Math.max(1, b.maxHp));
      drinker = cand[0] || null;
    }
    if (!drinker) return true;
    const before = drinker.hp;
    drinker.hp = clamp2(drinker.hp + p.heal, 0, drinker.maxHp);
    if (drinker !== player) {
      const c2 = (s.npcCards || []).find((x) => String(x.id) === String(drinker.id));
      if (c2) c2.hp = drinker.hp;
    }
    floater(s, `+${Math.round(drinker.hp - before)}`, drinker.x, drinker.y - 1.2);
    pushEvent(s, `${drinker === player ? "你" : drinker.name}拾取血瓶，恢复 ${Math.round(drinker.hp - before)} 点生命`);
    return false;
  });
  s.entities = s.entities.filter((e) => !((e.side === "enemy" || e.side === "ally") && e.alive === false));
  regionTick(s, player);
  updatePlayerCombatState(s, player);
  if (!player.alive && s.phase === "playing") {
    s.phase = "over";
    s.result = {
      reason: "death",
      exp: s.exp,
      money: s.money,
      drops: [...s.drops],
      kills: s.kills,
      survivedTicks: s.tick
    };
    pushEvent(s, "你倒下了……");
  }
}
var SYS_DATA_KEY = "sys_state";
var AI_STORY_ROLES_KEY = "ai_story_roles";
var SYS_PERSIST_EVERY_TICKS = 20;
var EFFECT_COLOR = {
  normal: "#eeeeee",
  fire: "#ff4422",
  water: "#33bbff",
  thunder: "#f8ff33",
  wind: "#a8ffdd",
  earth: "#b88646",
  metal: "#ffdd66",
  wood: "#46cc55",
  light: "#fffcd0",
  dark: "#662288",
  poison: "#88dd22",
  bleed: "#bb1122"
};
function effectColor(effectsType, fallback) {
  const c = EFFECT_COLOR[String(effectsType || "")];
  return c || fallback;
}
var EFFECT_ICON = {
  normal: "images/spells/enchantment/sure_blade.png",
  fire: "images/spells/fire/fireball.png",
  water: "images/spells/ice/freeze.png",
  thunder: "images/spells/air/lightning_bolt.png",
  wind: "images/spells/air/tornado.png",
  earth: "images/spells/earth/iron_shot.png",
  metal: "images/spells/earth/iron_shot.png",
  wood: "images/spells/poison/poison_arrow.png",
  light: "images/spells/restoration/minor_heal.png",
  dark: "images/spells/necromancy/agony.png",
  poison: "images/spells/poison/alistairs_intoxication.png",
  bleed: "images/spells/necromancy/bolt_of_draining.png"
};
function effectIcon(effectsType) {
  return EFFECT_ICON[String(effectsType || "")] || "";
}
var RARITY_PRICE = { common: 8, fine: 22, rare: 60, epic: 180, legend: 520 };
var RARITY_LIST = ["common", "fine", "rare", "epic", "legend"];
var KIND_LIST = ["consumable", "material", "equipment", "skill_book", "quest"];
var BUILTIN_SHOP_GOODS = [
  { id: "b_huiqi", name: "回气散", price: 30, kind: "consumable", rarity: "common", heal: 30, desc: "恢复 30 点生命", from: "builtin" },
  { id: "b_jijiu", name: "急救包", price: 60, kind: "consumable", rarity: "fine", heal: 60, desc: "恢复 60 点生命", from: "builtin" },
  { id: "b_ganliang", name: "干粮", price: 12, kind: "consumable", rarity: "common", heal: 14, desc: "恢复 14 点生命", from: "builtin" },
  { id: "b_zhixuecao", name: "止血草", price: 20, kind: "material", rarity: "common", heal: 0, desc: "常见草药，可入药", from: "builtin" },
  { id: "b_yinguang", name: "荧光石", price: 45, kind: "material", rarity: "fine", heal: 0, desc: "泛着微光的矿石", from: "builtin" },
  { id: "b_duanjian", name: "精钢短剑", price: 220, kind: "equipment", rarity: "rare", heal: 0, desc: "攻击 +6", from: "builtin" },
  { id: "b_hufu", name: "皮甲护符", price: 160, kind: "equipment", rarity: "fine", heal: 0, desc: "防御 +4", from: "builtin" },
  { id: "b_xinde", name: "基础技能心得", price: 320, kind: "skill_book", rarity: "rare", heal: 0, desc: "习得一项基础技能", from: "builtin" }
];
function normRarity(v) {
  const r = String(v ?? "").toLowerCase().trim();
  return RARITY_LIST.indexOf(r) >= 0 ? r : "common";
}
function guessKind(name) {
  const n = String(name || "");
  if (/技能|秘籍|心得|卷轴|心法|功法/.test(n)) return "skill_book";
  if (/剑|刀|枪|弓|甲|盾|护符|戒|铠|斧|杖|靴/.test(n)) return "equipment";
  if (/丹|散|药|水|包|粮|汤|肉|鱼|果|酒|茶|露/.test(n)) return "consumable";
  return "material";
}
function defaultHeal(name, kind) {
  if (kind !== "consumable") return 0;
  const n = String(name || "");
  if (/急救|大补|灵药|仙丹|回天/.test(n)) return 60;
  if (/回气|伤药|灵泉|清心|愈合/.test(n)) return 30;
  if (/干粮|粮|肉|果|汤|鱼/.test(n)) return 14;
  return 20;
}
function extractJsonObject(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const stripped = raw.replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
  const m = stripped.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}
var ITEM_KINDS = ["material", "equipment", "weapon", "armor", "skill_book", "consumable"];
var RARITY_VALUES = ["common", "fine", "rare", "epic", "legend"];
function normalizeGeneratedItem(raw, fallback) {
  const rarity = RARITY_VALUES.indexOf(String(raw?.rarity)) >= 0 ? String(raw.rarity) : fallback.rarity;
  const kind = ITEM_KINDS.indexOf(String(raw?.kind)) >= 0 ? String(raw.kind) : fallback.kind;
  const name = String(raw?.name || fallback.name).trim().slice(0, 20) || fallback.name;
  return {
    name,
    kind,
    rarity,
    heal: Math.max(0, Math.min(9999, Math.round(num2(raw?.heal, fallback.heal)))),
    desc: String(raw?.desc || fallback.desc).slice(0, 60),
    price: Math.max(1, Math.round(num2(raw?.price, fallback.price))),
    atk: Math.max(0, Math.min(9999, Math.round(num2(raw?.atk, 0)))),
    def: Math.max(0, Math.min(9999, Math.round(num2(raw?.def, 0)))),
    durability: Math.max(0, Math.min(99999, Math.round(num2(raw?.durability, 0)))),
    lv: raw?.lv != null ? Math.max(1, Math.round(num2(raw.lv, 1))) : void 0,
    effect: raw?.effect && typeof raw.effect === "object" ? {
      type: String(raw.effect.type || "none").slice(0, 20),
      value: Math.max(0, Math.min(9999, Math.round(num2(raw.effect.value, 0)))),
      duration: Math.max(0, Math.min(9999, Math.round(num2(raw.effect.duration, 0))))
    } : void 0
  };
}
var DISSOLVE_RARITY_MULT = {
  common: 1,
  fine: 2,
  rare: 4,
  epic: 8,
  legend: 15
};
var BP_SUFFIXES = [
  "铸造总纲",
  "铸造秘法",
  "铸造术",
  "铸造法",
  "锻造总纲",
  "锻造秘法",
  "锻造术",
  "锻造法",
  "炼制秘法",
  "炼法",
  "制法",
  "编缀图",
  "图纸",
  "图谱",
  "图",
  "总纲",
  "拓本",
  "残卷",
  "秘法",
  "秘方",
  "配方",
  "丹方",
  "药方",
  "丹谱",
  "药谱"
];
var BP_MEANINGLESS = /^(随机|上古|未知|残缺|古老|残破|无字|空白|神秘|传说|神兵|虚空)$/;
function blueprintProductName(blueprintName) {
  let s = String(blueprintName || "").trim();
  if (!s) return "";
  for (let i = 0; i < 4; i++) {
    let hit = false;
    for (const suf of BP_SUFFIXES) {
      if (s.length >= suf.length && s.endsWith(suf)) {
        s = s.slice(0, -suf.length);
        hit = true;
        break;
      }
    }
    if (!hit) break;
  }
  s = s.replace(/(铸造|锻造|炼制|编缀|制作|的)+$/, "").trim();
  if (s.length < 2 || BP_MEANINGLESS.test(s)) return "";
  return s;
}
function looksLikeBlueprintName(name) {
  const s = String(name || "");
  if (!s) return false;
  return /图纸|图谱|编缀图|总纲|拓本|残卷|秘法|秘方|配方|丹方|药方|丹谱|药谱|锻造法|锻造术|铸造法|铸造术/.test(s);
}
function calcDissolveReturns(rarity, lv) {
  const mult = DISSOLVE_RARITY_MULT[rarity] || 1;
  const l = Math.max(1, Math.round(lv));
  return {
    ore: Math.max(1, l * mult),
    stone: Math.max(0, Math.floor(l * mult / 3))
  };
}
function calcPillDissolveReturns(heal) {
  const h = Math.max(1, Math.round(heal));
  return {
    herb: Math.max(1, Math.round(h / 20)),
    lingzhi: Math.max(0, Math.round(h / 100))
  };
}
function listPlayerBag(s) {
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  return bag.map((b) => ({
    name: b.name,
    count: Math.max(1, Math.round(num2(b.count, 1))),
    kind: String(b.kind || "material"),
    rarity: String(b.rarity || "common"),
    heal: Math.round(num2(b.heal, 0)),
    lv: b.lv != null ? Math.round(num2(b.lv, 1)) : void 0,
    desc: b.desc
  }));
}
function removeFromPlayerBag(s, name, count = 1) {
  const nm = str(name).trim().slice(0, 20);
  if (!nm) return false;
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const target = bag.find((x) => sameName(x.name, nm));
  if (!target) return false;
  const n = Math.max(1, Math.round(num2(count, 1)));
  if (target.count > n) {
    target.count -= n;
  } else {
    const idx = bag.findIndex((x) => sameName(x.name, nm));
    if (idx >= 0) bag.splice(idx, 1);
  }
  patchCard(s, { items: serializeBag(bag, card.items) });
  applyBagAttributes(s);
  return true;
}
function rollForgeItem(input, _level) {
  const prefixes = ["粗制", "精锻", "寒铁", "烈焰", "疾风", "雷霆", "暗影", "圣光", "龙骨", "陨星"];
  const bodies = ["剑", "刀", "枪", "弓", "杖", "甲", "盔", "靴", "盾", "戒指", "护符", "拳套"];
  const suffixes = ["", "·破晓", "·噬魂", "·龙纹", "·星陨", "·霜华", "·焚天", "·幽冥"];
  const r = Math.random();
  const rarity = r < 0.4 ? "common" : r < 0.75 ? "fine" : r < 0.95 ? "rare" : r < 0.99 ? "epic" : "legend";
  let name;
  if (input && input.trim()) {
    name = input.trim().slice(0, 12);
  } else {
    const pre = prefixes[Math.floor(Math.random() * prefixes.length)];
    const body = bodies[Math.floor(Math.random() * bodies.length)];
    const suf = suffixes[Math.floor(Math.random() * suffixes.length)];
    name = `${pre}${body}${suf}`;
  }
  const rarityPrice = { common: 15, fine: 50, rare: 150, epic: 400, legend: 1e3 };
  const price = Math.max(10, rarityPrice[rarity] || 10);
  const kind = /剑|刀|枪|弓|杖|甲|盔|靴|盾|戒指|护符|拳套/.test(name) ? "equipment" : "material";
  const desc = `随机打造的${name}（${rarity}）`;
  return { name, kind, rarity, heal: 0, desc, price };
}
function rollAlchemyPill(input, _level) {
  const prefixes = ["九转", "清心", "回春", "凝神", "聚气", "还魂", "霸王", "金刚", "回天", "悟道"];
  const bodies = ["丹", "丸", "散", "膏", "露", "液"];
  const suffixes = ["", "·上品", "·秘制", "·仙方", "·古方", "·灵炼"];
  const r = Math.random();
  const rarity = r < 0.4 ? "common" : r < 0.75 ? "fine" : r < 0.95 ? "rare" : r < 0.99 ? "epic" : "legend";
  let name;
  if (input && input.trim()) {
    name = input.trim().slice(0, 10);
    if (!/丹|丸|散|膏|露|液/.test(name)) name += "丹";
  } else {
    const pre = prefixes[Math.floor(Math.random() * prefixes.length)];
    const body = bodies[Math.floor(Math.random() * bodies.length)];
    const suf = suffixes[Math.floor(Math.random() * suffixes.length)];
    name = `${pre}${body}${suf}`;
  }
  const baseHeal = { common: 20, fine: 50, rare: 120, epic: 300, legend: 800 };
  const heal = baseHeal[rarity] || 20;
  const price = Math.max(10, heal * 2);
  const desc = `随机炼制的${name}（${rarity}），恢复 ${heal} 点生命`;
  return { name, kind: "consumable", rarity, heal, desc, price };
}
function cleanName(v) {
  let n = v && typeof v === "object" ? str(v.name ?? v.item ?? v.itemName ?? "") : str(v);
  if (n.length > 4096) n = n.slice(0, 512);
  n = n.replace(/\[object Object\]/g, " ");
  n = n.replace(/[（(][^）)]*[）)]/g, " ");
  n = n.replace(/[×xX*]\s*\d+\s*(个|件|尾|份|瓶|颗|张|本)?/g, " ");
  n = n.replace(/\s*单[尾个件份瓶颗张本]\s*\d*\s*金.*$/g, " ");
  n = n.replace(/\s*\d+\s*金.*$/g, " ");
  n = n.replace(/\s+/g, " ").trim();
  n = n.replace(/[·、,，;；:：]+$/, "").trim();
  return n.slice(0, 20);
}
function itemKey(v) {
  return cleanName(v).toLowerCase();
}
function sameName(a, b) {
  const ka = itemKey(a);
  return !!ka && ka === itemKey(b);
}
function cleanItemName(raw, forcePoison = false) {
  const s0 = String(raw ?? "");
  const poisoned = forcePoison || s0.length > 4096;
  let name = (poisoned ? s0.slice(0, 64) : s0).trim();
  if (name.length <= 60 && !poisoned) return name;
  if (poisoned) {
    name = name.replace(/（[^）]*$/, "").replace(/\([^)]*$/, "").trim();
    if (!name) return "";
  }
  let prev = name;
  for (let i = 0; i < 400; i++) {
    const stripped = prev.replace(/[（(][^）)]*[）)]\s*$/, "").trim();
    if (!stripped || stripped === prev) break;
    prev = stripped;
    if (prev.length <= 40 && !poisoned) break;
  }
  prev = prev.replace(/（[^）]*$/, "").replace(/\([^)]*$/, "").trim();
  prev = prev.slice(0, 40);
  return prev.replace(/（[^）]*$/, "").replace(/\([^)]*$/, "").trim();
}
function parseItemRaw(raw) {
  if (raw && typeof raw === "object") {
    const name2 = cleanItemName(str(raw.name ?? raw.item ?? ""));
    const kind2 = KIND_LIST.indexOf(String(raw.kind)) >= 0 ? String(raw.kind) : guessKind(name2);
    return {
      name: name2,
      count: Math.max(1, Math.round(num2(raw.count, 1))),
      kind: kind2,
      rarity: normRarity(raw.rarity),
      heal: Math.max(0, Math.round(num2(raw.heal, defaultHeal(name2, kind2)))),
      price: Math.max(0, Math.round(num2(raw.price, 0))),
      desc: str(raw.desc, "").slice(0, 200) || void 0
    };
  }
  const text0 = str(raw).trim();
  if (text0.length > 512) {
    const tm = text0.match(/[×xX*]\s*(\d+)\s*$/);
    const cnt = tm ? Math.max(1, parseInt(tm[1], 10) || 1) : 1;
    const body = cleanItemName(text0.slice(0, 512), true);
    if (!body) return { name: "", count: 0, kind: "material", rarity: "common", heal: 0, price: 0 };
    const kind2 = guessKind(body);
    return { name: body, count: cnt, kind: kind2, rarity: "common", heal: defaultHeal(body, kind2), price: 0 };
  }
  const text = text0;
  if (!text) return { name: "", count: 0, kind: "material", rarity: "common", heal: 0, price: 0 };
  const noParen = text.replace(/[（(][^）)]*[）)]\s*$/, "").trim() || text;
  const m = noParen.match(/^(.*?)[×xX*]\s*(\d+)\s*$/);
  if (m) {
    const name2 = cleanItemName(m[1].replace(/\[object Object\]/g, " ").replace(/\s+/g, " ").trim());
    if (!name2) return { name: "", count: 0, kind: "material", rarity: "common", heal: 0, price: 0 };
    const kind2 = guessKind(name2);
    return { name: name2, count: Math.max(1, parseInt(m[2], 10) || 1), kind: kind2, rarity: "common", heal: defaultHeal(name2, kind2), price: 0 };
  }
  const p = text.match(/[（(](.*?)[)）]\s*$/);
  const name = cleanItemName(noParen.replace(/\[object Object\]/g, " ").replace(/\s+/g, " ").trim());
  const kind = guessKind(name);
  return { name, count: 1, kind, rarity: "common", heal: defaultHeal(name, kind), price: 0, desc: p ? String(p[1]).slice(0, 200) : void 0 };
}
function itemsFromCard(card) {
  const arr = Array.isArray(card?.items) ? card.items : [];
  return arr.map(parseItemRaw).filter((i) => i.name && i.count > 0);
}
function mergeBag(raw, meta, order, imeta) {
  const map = /* @__PURE__ */ new Map();
  raw.forEach((it) => {
    const m = meta ? meta[it.name] : void 0;
    const im = imeta ? imeta[it.name] || imeta[it.name.toLowerCase()] : void 0;
    const bt = inferItemType(it.name, it.kind);
    const cur = map.get(it.name);
    if (cur) {
      cur.count += it.count;
      return;
    }
    map.set(it.name, {
      name: it.name,
      count: it.count,
      quantity: it.count,
      kind: it.kind !== "material" || !m ? it.kind : m.kind,
      rarity: it.rarity !== "common" || !m ? it.rarity : m.rarity,
      heal: it.heal || (m ? m.heal : 0) || defaultHeal(it.name, it.kind),
      price: it.price || (m ? m.price : 0),
      desc: im?.description || it.desc || (m ? m.desc : void 0),
      power: num2(im?.power, it.kind === "equipment" ? 10 : 0),
      cost: num2(im?.cost, 0),
      cd: Math.max(0, num2(im?.cd, 0)),
      cdLeft: 0,
      type: im?.type || bt.type,
      range: im?.range || bt.range,
      lv: Math.max(1, num2(im?.lv, 1)),
      buff_type: im?.buff_type || "",
      durability: num2(im?.durability, -1),
      durabilityLeft: num2(im?.durabilityLeft, num2(im?.durability, -1)),
      attribute_type: im && "attribute_type" in im ? im.attribute_type : inferItemAttrType(it.name),
      attribute_value: num2(im?.attribute_value, defaultItemAttrValue(it.name)),
      effects_type: im?.effects_type || "",
      // ★ V2：攻击形状（circle / cone）——缺省 circle = V1 行为
      attack_shape: attackShapeOf(im)
    });
  });
  const list = Array.from(map.values());
  const idx = /* @__PURE__ */ new Map();
  (order || []).forEach((n, i) => idx.set(n, i));
  return list.sort((a, b) => {
    const ia = idx.has(a.name) ? idx.get(a.name) : 9999;
    const ib = idx.has(b.name) ? idx.get(b.name) : 9999;
    return ia - ib;
  });
}
function serializeBag(bag, cardItems) {
  if (Array.isArray(cardItems)) {
    const flat = [];
    cardItems.forEach((x) => {
      if (typeof x === "string") splitSkillList(x).forEach((p) => {
        if (cleanName(p)) flat.push(p.trim());
      });
      else flat.push(x);
    });
    const used = /* @__PURE__ */ new Set();
    const out = [];
    flat.forEach((x) => {
      const p = parseItemRaw(x);
      if (!p.name) return;
      const b = bag.find((y) => sameName(y.name, p.name) && !used.has(itemKey(y.name)));
      if (!b || !(b.count > 0)) return;
      used.add(itemKey(b.name));
      const bn = cleanItemName(b.name);
      const d = p.desc ? `（${String(p.desc).slice(0, 120)}）` : "";
      out.push(b.count > 1 ? `${bn}×${b.count}${d}` : d ? `${bn}${d}` : bn);
    });
    bag.forEach((b) => {
      if (!b.count || used.has(itemKey(b.name))) return;
      used.add(itemKey(b.name));
      const bn = cleanItemName(b.name);
      const d = b.desc ? `（${String(b.desc).slice(0, 120)}）` : "";
      out.push(b.count > 1 ? `${bn}×${b.count}${d}` : d ? `${bn}${d}` : bn);
    });
    return out;
  }
  return bag.filter((i) => i.name && i.count > 0).map((i) => i.count > 1 ? `${cleanItemName(i.name)}×${i.count}` : cleanItemName(i.name));
}
function sellPrice(it) {
  if (it.price > 0) return Math.max(1, Math.round(it.price * 0.4));
  const base = RARITY_PRICE[it.rarity] || RARITY_PRICE.common;
  const k = it.kind === "equipment" ? 1.5 : it.kind === "skill_book" ? 2 : 1;
  return Math.max(1, Math.round(base * k));
}
var ITEM_TYPES = ["atk", "heal", "buff", "attribute"];
var ITEM_ATTR_TYPES = ["Defense", "Attack", "Life", "Blue"];
function inferItemType(name, kind) {
  const n = String(name || "");
  if (kind === "skill_book") return { type: "buff", range: "melee" };
  if (kind === "equipment" || /刀|剑|枪|弓|弩|斧|杖|匕|爪|锤/.test(n)) return { type: "atk", range: /弓|弩|杖/.test(n) ? "ranged" : "melee" };
  if (/力量|攻击|加攻/.test(n)) return { type: "attribute", range: "melee" };
  return { type: "heal", range: "melee" };
}
function inferItemAttrType(name) {
  const n = String(name || "");
  if (/防御|护甲|加防|体魄|磐/.test(n)) return "Defense";
  if (/蓝|法力|灵力|魔力/.test(n)) return "Blue";
  if (/生命|血量|体质/.test(n)) return "Life";
  if (/力量|攻击|加攻/.test(n)) return "Attack";
  return "";
}
function defaultItemAttrValue(name) {
  const m = String(name || "").match(/[＋+]\s*(\d+)/);
  return m ? Math.round(Number(m[1])) : 0;
}
function setItemDurLeft(s, name, v) {
  const cur = (s.itemMeta || {})[name] || {};
  s.itemMeta = { ...s.itemMeta || {}, [name]: { ...cur, durabilityLeft: v } };
}
function bagAttributeBonus(s) {
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const bonus = { Defense: 0, Attack: 0, Life: 0, Blue: 0 };
  bag.forEach((it) => {
    const v = Math.round(num2(it.attribute_value, 0));
    if (v !== 0 && ITEM_ATTR_TYPES.indexOf(it.attribute_type || "") >= 0) bonus[it.attribute_type] += v;
  });
  return bonus;
}
var STAT_BASE = { hp: 100, mp: 100, atk: 10, def: 1 };
var STAT_PER_LEVEL = 10;
var PLAYER_ATTR_KEYS = ["Life", "Blue", "Attack", "Defense"];
function permAttributeBonus(s) {
  const out = { Life: 0, Blue: 0, Attack: 0, Defense: 0 };
  const card = s.playerCard || {};
  const add = (k, v) => {
    if (PLAYER_ATTR_KEYS.indexOf(k) >= 0) out[k] += Math.round(num2(v, 0));
  };
  ["permanent_attributes", "perm_bonus", "perm_attr", "attribute_bonus"].forEach((key) => {
    const m = card[key];
    if (m && typeof m === "object") Object.keys(m).forEach((k) => add(k, m[k]));
  });
  const meta = s.skillMeta || {};
  Object.keys(meta).forEach((k) => {
    const m = meta[k];
    if (!m || typeof m !== "object") return;
    PLAYER_ATTR_KEYS.forEach((ak) => {
      add(ak, m[`perm_${ak}`]);
      if (m.permanent && typeof m.permanent === "object") add(ak, m.permanent[ak]);
    });
  });
  return out;
}
function playerMaxStats(s, level) {
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num2(level, num2(me?.level, 1))));
  const bag = bagAttributeBonus(s);
  const perm = permAttributeBonus(s);
  const sum = (k) => Math.round(num2(bag[k], 0) + num2(perm[k], 0));
  return {
    maxHp: Math.max(1, STAT_BASE.hp + lv * STAT_PER_LEVEL + sum("Life")),
    maxMp: Math.max(0, STAT_BASE.mp + lv * STAT_PER_LEVEL + sum("Blue")),
    atk: Math.max(1, STAT_BASE.atk + lv * STAT_PER_LEVEL + sum("Attack")),
    def: Math.max(0, STAT_BASE.def + lv * STAT_PER_LEVEL + sum("Defense"))
  };
}
function playerNextExp(level) {
  return Math.max(1, Math.round(num2(level, 1))) * 100;
}
function refreshPlayerExpFields(s) {
  const me = playerEntity(s);
  if (!me) return;
  const card = s.playerCard || {};
  const lv = Math.max(1, Math.round(num2(me.level, 1)));
  const exp = Math.max(0, Math.round(num2(s.exp, num2(card.exp, 0))));
  s.exp = exp;
  me.exp = exp;
  me.expToNext = playerNextExp(lv);
}
var LEVEL_DESC_MAP_KEYS = ["level_desc_map", "level_titles", "level_title_map", "level_desc_table", "等级称号表"];
function resolveLevelDesc(card, level) {
  for (const key of LEVEL_DESC_MAP_KEYS) {
    const m = card?.[key];
    if (m && typeof m === "object") {
      const v = m[String(level)] ?? m[level];
      return v == null ? "" : String(v);
    }
  }
  return null;
}
function syncPlayerCardStats(s, patch) {
  const me = playerEntity(s);
  if (!me) return;
  const lv = Math.max(1, Math.round(num2(me.level, 1)));
  const exp = Math.max(0, Math.round(num2(me.exp, num2(s.exp, 0))));
  const next = playerNextExp(lv);
  const hp = Math.round(num2(me.hp, 0));
  const maxHp = Math.round(num2(me.maxHp, 0));
  const mp = Math.round(num2(me.mp, 0));
  const maxMp = Math.round(num2(me.maxMp, 0));
  const extra = patch || {};
  const sig = [lv, exp, next, hp, maxHp, mp, maxMp, JSON.stringify(extra)].join("|");
  if (me._cardStatSig === sig) return;
  me._cardStatSig = sig;
  patchCard(s, { level: lv, exp, next_level_exp: next, hp, maxHp, mp, maxMp, ...extra });
}
function checkPlayerLevelUp(s) {
  const me = playerEntity(s);
  if (!me) return 0;
  let lv = Math.max(1, Math.round(num2(me.level, 1)));
  let exp = Math.max(0, Math.round(num2(s.exp, 0)));
  let ups = 0;
  while (exp >= playerNextExp(lv)) {
    exp -= playerNextExp(lv);
    lv += 1;
    ups += 1;
  }
  if (!ups) {
    refreshPlayerExpFields(s);
    return 0;
  }
  me.level = lv;
  s.exp = exp;
  applyBagAttributes(s, { full: true });
  const card = s.playerCard || {};
  const desc = resolveLevelDesc(card, lv);
  syncPlayerCardStats(s, desc == null ? {} : { level_desc: desc });
  floater(s, `Lv.${lv} ↑`, me.x, me.y - 2);
  pushEvent(s, `升级到 Lv.${lv}（经验 ${exp}/${playerNextExp(lv)}，HP/MP 已按公式补满）`);
  return ups;
}
function gainPlayerExp(s, amount) {
  const gain = Math.round(num2(amount, 0));
  if (gain <= 0) return;
  s.exp = Math.max(0, Math.round(num2(s.exp, 0)) + gain);
  checkPlayerLevelUp(s);
  syncPlayerCardStats(s);
}
function restorePlayerFull(s, reason) {
  const me = playerEntity(s);
  if (!me) return;
  applyBagAttributes(s, { full: true });
  const card = s.playerCard || {};
  const other = (Array.isArray(card.other) ? card.other.map((x) => String(x)) : []).slice(-20);
  const note = `${reason}：🎉 恭喜您已恢复到最佳状态（HP ${Math.round(me.hp)}/${Math.round(me.maxHp)}，MP ${Math.round(num2(me.mp, 0))}/${Math.round(num2(me.maxMp, 0))}）`;
  other.push(note);
  syncPlayerCardStats(s, { other });
  floater(s, "满血满蓝", me.x, me.y - 2);
  pushEvent(s, note);
}
function initPlayerFromCard(s, playerRole) {
  const me = playerEntity(s);
  if (!me) return;
  const card = (s.playerCard && Object.keys(s.playerCard).length ? s.playerCard : playerRole?.parameterCardJson || playerRole?.parameter_card_json || {}) || {};
  if (!s.playerCard || !Object.keys(s.playerCard).length) s.playerCard = { ...card };
  me.level = Math.max(1, Math.round(num2(card.level, num2(playerRole?.initial_level, num2(me.level, 1)))));
  s.exp = Math.max(0, Math.round(num2(card.exp, num2(s.exp, 0))));
  const st = playerMaxStats(s, me.level);
  me.maxHp = st.maxHp;
  me.maxMp = st.maxMp;
  me.atk = st.atk;
  me.def = st.def;
  me.hp = clamp2(num2(card.hp, st.maxHp), 0, st.maxHp);
  const cardMp = num2(card.mp, NaN);
  me.mp = clamp2(Number.isFinite(cardMp) ? cardMp : st.maxMp, 0, st.maxMp);
  refreshPlayerExpFields(s);
  syncPlayerCardStats(s);
}
function applyBagAttributes(s, opts) {
  const me = playerEntity(s);
  if (!me) return;
  const st = playerMaxStats(s);
  me.maxHp = st.maxHp;
  me.maxMp = st.maxMp;
  me.atk = st.atk;
  me.def = st.def;
  if (opts?.full) {
    me.hp = me.maxHp;
    me.mp = st.maxMp;
  } else {
    me.hp = clamp2(num2(me.hp, st.maxHp), 0, me.maxHp);
    me.mp = clamp2(num2(me.mp, st.maxMp), 0, st.maxMp);
  }
  refreshPlayerExpFields(s);
}
function tradeWallet(s, npcId) {
  const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
  if (card) {
    if (!Array.isArray(card.bag)) card.bag = [];
    if (num2(card.money, -1) < 0) card.money = 30 + Math.round(rnd(0, 50));
    return { money: Math.round(num2(card.money, 0)), bag: card.bag };
  }
  const wallets = s.npcWallets = s.npcWallets || {};
  if (!wallets[npcId]) wallets[npcId] = { money: 30 + Math.round(rnd(0, 50)), bag: [] };
  return wallets[npcId];
}
function tradeHash(npcId) {
  let h = 0;
  for (let i = 0; i < npcId.length; i++) h = h * 31 + npcId.charCodeAt(i) >>> 0;
  return h;
}
function tradeGoodsFor(s, npcId) {
  const goods = s.shopGoods || [];
  if (!goods.length) return [];
  const h = tradeHash(npcId);
  const out = [];
  const used = /* @__PURE__ */ new Set();
  for (let i = 0; out.length < Math.min(4, goods.length) && i < goods.length * 2; i++) {
    const idx = (h + i * 7 + i * i) % goods.length;
    if (used.has(idx)) continue;
    used.add(idx);
    const g = goods[idx];
    out.push({ name: String(g.name || g).slice(0, 20), count: 1, price: Math.max(1, Math.round(num2(g.price, 20))) });
  }
  return out;
}
function takePlayerItem(s, name) {
  const items = s.items || [];
  const it = items.find((x) => sameName(String(x?.name || ""), name) && (Number(x?.count) || 0) > 0);
  if (!it) return false;
  it.count = (Number(it.count) || 0) - 1;
  s.items = items.filter((x) => (Number(x?.count) || 0) > 0);
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const ex = bag.find((x) => sameName(x.name, name));
  if (ex) {
    ex.count -= 1;
    patchCard(s, { items: serializeBag(bag.filter((x) => x.count > 0), card.items) });
    applyBagAttributes(s);
  }
  return true;
}
function playerHasItem(s, name) {
  return (s.items || []).some((x) => sameName(String(x?.name || ""), name) && (Number(x?.count) || 0) > 0);
}
function walletAddItem(w, name, price) {
  const ex = w.bag.find((x) => sameName(x.name, name));
  if (ex) {
    ex.count += 1;
    if (price > 0) ex.price = price;
  } else w.bag.push({ name: name.slice(0, 20), count: 1, price });
}
function walletTakeItem(w, name) {
  const ex = w.bag.find((x) => sameName(x.name, name) && x.count > 0);
  if (!ex) return false;
  ex.count -= 1;
  w.bag = w.bag.filter((x) => x.count > 0);
  return true;
}
async function tradeGiftJudge(context, npcName, systemPrompt, userPrompt) {
  try {
    if (!context?.tsApi?.agent) return null;
    const result = await pluginAgentRun(context, "task-speaker-agent", {
      npcName,
      systemPrompt,
      userPrompt
    });
    const out = result?.output;
    let raw = typeof out === "string" ? out : typeof out?.text === "string" ? out.text : JSON.stringify(out || "");
    raw = raw.replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const obj = JSON.parse(m[0]);
    return {
      accept: obj.accept === true,
      item: typeof obj.item === "string" ? obj.item : void 0,
      line: typeof obj.line === "string" ? obj.line.slice(0, 60) : void 0
    };
  } catch {
    return null;
  }
}
function addBagItemToCard(s, name, count = 1) {
  const nm = str(name).trim().slice(0, 20);
  const n = Math.max(1, Math.round(num2(count, 1)));
  if (!nm) return 0;
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const exist = bag.find((x) => sameName(x.name, nm));
  if (exist) exist.count += n;
  else bag.push({ name: nm, count: n, kind: guessKind(nm), heal: 0, mp: 0 });
  patchCard(s, { items: serializeBag(bag, card.items) });
  applyBagAttributes(s);
  noteQuestGather(s, nm, n);
  return exist ? exist.count : n;
}
function cleanTitle(v) {
  return str(v).trim().slice(0, QUEST_TITLE_MAX);
}
var QUEST_MAP_SLUGS = {
  mulberryTown: "Mulberry Town",
  mulberryForest: "Mulberry Forest",
  mulberryGraveyard: "Mulberry Graveyard",
  mulberryDungeon: "Mulberry Dungeon",
  /** ★ 故意与上一行同值：老存档把 mulberryDungeon1 归一成了 "Mulberry Dungeon"（层号丢失），
   *  反查表按「同显示名取最长 slug」就能还原成 mulberryDungeon1（真实地图文件）。改这里会破坏自愈。 */
  mulberryDungeon1: "Mulberry Dungeon",
  mulberryDungeon2: "Mulberry Dungeon 2",
  mulberryDungeon3: "Mulberry Dungeon 3",
  mulberryDungeon4: "Mulberry Dungeon 4",
  mulberryDungeon5: "Mulberry Dungeon 5",
  forestDungeon: "Forest Dungeon",
  forestDungeon1: "Forest Dungeon 1",
  forestDungeon2: "Forest Dungeon 2",
  forestDungeon3: "Forest Dungeon 3",
  forestDungeon4: "Forest Dungeon 4",
  forestDungeon5: "Forest Dungeon 5",
  lichLair: "Lich Lair",
  lootGoblinLair: "Loot Goblin Lair",
  kingdom: "Kingdom"
};
var QUEST_MAP_SLUG_INDEX = (() => {
  const idx = {};
  for (const [slug, disp] of Object.entries(QUEST_MAP_SLUGS)) idx[slug.toLowerCase()] = disp;
  return idx;
})();
var QUEST_MAP_COMPACT = (() => {
  const idx = {};
  for (const slug of Object.keys(QUEST_MAP_SLUGS)) idx[slug.toLowerCase().replace(/[\s_-]/g, "")] = slug;
  return idx;
})();
function normQuestMap(v) {
  const s = str(v).trim();
  if (!s) return "";
  const hit = QUEST_MAP_SLUG_INDEX[s.toLowerCase().replace(/[\s_-]/g, "")];
  return hit || s;
}
var QUEST_MAP_KEY_REV = (() => {
  const rev = {};
  for (const [slug, disp] of Object.entries(QUEST_MAP_SLUGS)) {
    const k = disp.trim().toLowerCase();
    const prev = rev[k];
    if (!prev || slug.length > prev.length) rev[k] = slug;
  }
  return rev;
})();
function rawQuestMapKey(v) {
  const s = str(v).trim();
  if (!s) return "";
  const rev = QUEST_MAP_KEY_REV[s.toLowerCase()];
  if (rev) return rev;
  const compact = QUEST_MAP_COMPACT[s.toLowerCase().replace(/[\s_-]/g, "")];
  if (compact) return compact;
  return s;
}
function questMapKey(v) {
  const s = str(v).trim();
  if (!s) return "";
  const rev = QUEST_MAP_KEY_REV[s.toLowerCase()];
  const base = (rev || s).toLowerCase();
  const compact = base.replace(/[^0-9a-z]/g, "");
  return compact || base;
}
function questList(s) {
  return Array.isArray(s.questBoard) ? s.questBoard.filter((q) => q && str(q.id)) : [];
}
function questById(s, id) {
  const k = str(id).trim();
  return questList(s).find((q) => String(q.id) === k) || null;
}
function ensureProg(s, id) {
  if (!s.quests || typeof s.quests !== "object") s.quests = {};
  const k = String(id);
  if (!s.quests[k]) s.quests[k] = { id: k, status: "active" };
  return s.quests[k];
}
function objNeed(o) {
  const c = Math.round(num2(o.count, 1));
  return c > 0 ? c : 1;
}
function objHave(o, p) {
  if (o.kind === "kill") return num2((p.kill || {})[str(o.target)], 0);
  if (o.kind === "gather") return num2((p.gather || {})[str(o.target)], 0);
  if (o.kind === "talk") return num2((p.talked || {})[str(o.uid || o.target)], 0);
  if (o.kind === "arrive" || o.kind === "explore") return p.arrived ? 1 : 0;
  return 0;
}
function objectivesMet(def, p) {
  const objs = Array.isArray(def.objectives) ? def.objectives : [];
  if (!objs.length) return false;
  return objs.every((o) => objHave(o, p) >= objNeed(o));
}
function refreshQuestStatus(s, def) {
  const p = (s.quests || {})[String(def.id)];
  if (!p || p.status !== "active") return;
  if (!objectivesMet(def, p)) return;
  p.status = "done";
  s.questNotice = `「${def.title}」已完成，回任务板交任务`;
  pushEvent(s, `任务完成：${def.title}`);
}
function noteQuestKill(s, mobName) {
  const nm = str(mobName).trim();
  if (!nm) return;
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    let hit = false;
    for (const o of def.objectives || []) {
      if (o.kind !== "kill") continue;
      const t = str(o.target).trim();
      if (!t) continue;
      if (nm === t || nm.includes(t) || t.includes(nm)) {
        if (!p.kill) p.kill = {};
        p.kill[t] = num2(p.kill[t], 0) + 1;
        hit = true;
      }
    }
    if (hit) refreshQuestStatus(s, def);
  }
}
function classifyGatherKind(name) {
  const t = str(name).trim();
  if (/鱼|钓|渔/.test(t)) return "fish";
  if (/木|柴|树|林/.test(t)) return "wood";
  if (/矿|铁|石|铜|银|金/.test(t)) return "ore";
  if (/药|草|参|芝/.test(t)) return "herb";
  return null;
}
function questGatherMatch(itemName, target) {
  const nm = str(itemName).trim();
  const t = str(target).trim();
  if (!nm || !t) return false;
  if (nm === t || nm.includes(t) || t.includes(nm)) return true;
  const alias = QUEST_GATHER_ALIAS[t];
  if (alias) {
    for (const a of alias) {
      if (!a) continue;
      if (nm === a || nm.includes(a) || a.includes(nm)) return true;
    }
  }
  const kT = classifyGatherKind(t);
  const kN = classifyGatherKind(nm);
  if (kT && kT === kN) return true;
  return false;
}
function noteQuestGather(s, itemName, count = 1) {
  const nm = str(itemName).trim();
  const n = Math.max(1, Math.round(num2(count, 1)));
  if (!nm) return;
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    let hit = false;
    for (const o of def.objectives || []) {
      if (o.kind !== "gather") continue;
      const t = str(o.target).trim();
      if (!t) continue;
      if (questGatherMatch(nm, t)) {
        if (!p.gather) p.gather = {};
        p.gather[t] = num2(p.gather[t], 0) + n;
        hit = true;
      }
    }
    if (hit) refreshQuestStatus(s, def);
  }
}
function noteQuestTalk(s, uid, npcName) {
  const u = str(uid).trim();
  const nm = str(npcName).trim();
  if (!u && !nm) return;
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    let hit = false;
    for (const o of def.objectives || []) {
      if (o.kind !== "talk") continue;
      const key = str(o.uid || o.target).trim();
      if (!key) continue;
      if (u && key === u || nm && (key === nm || nm.includes(key) || key.includes(nm))) {
        if (!p.talked) p.talked = {};
        p.talked[key] = num2(p.talked[key], 0) + 1;
        hit = true;
      }
    }
    if (hit) refreshQuestStatus(s, def);
  }
}
function syncQuestArriveAuto(s) {
  const me = playerEntity(s);
  if (!me) return;
  const lv = str(s.levelName);
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p) continue;
    if (p.status === "active" && p.cargoId) {
      const cargo = (s.entities || []).find((e) => String(e.id) === String(p.cargoId));
      if (cargo && cargo.alive !== false) {
        const d = dist(cargo, me);
        if (d > 2.2) {
          if (d > QUEST_CARGO_SNAP_M) {
            const ang = rnd(0, Math.PI * 2);
            cargo.x = me.x + Math.cos(ang) * ALLY_FOLLOW_GAP_M;
            cargo.y = me.y + Math.sin(ang) * ALLY_FOLLOW_GAP_M;
          } else {
            const stepLen = Math.min(d - 2, 0.32);
            const ux = (me.x - cargo.x) / (d || 1);
            const uy = (me.y - cargo.y) / (d || 1);
            cargo.x += ux * stepLen;
            cargo.y += uy * stepLen;
            cargo.facing = ux > 0 ? 0 : 180;
          }
        }
        cargo.vx = 0;
        cargo.vy = 0;
        if (String(cargo.mapName) !== lv) cargo.mapName = lv;
      }
    }
    if (p.status !== "active") continue;
    for (const o of def.objectives || []) {
      if (o.kind !== "arrive" && o.kind !== "explore") continue;
      if (o.confirm === true) continue;
      if (str(o.map) && questMapKey(str(o.map)) !== questMapKey(lv)) continue;
      if (o.x === void 0 || o.y === void 0) continue;
      const r = Math.max(0.5, num2(o.radius, QUEST_ARRIVE_DEFAULT_R));
      if (dist(me, { x: num2(o.x, 0), y: num2(o.y, 0) }) <= r) {
        p.arrived = true;
        refreshQuestStatus(s, def);
      }
    }
  }
}
function checkQuestTimeouts(s) {
  const now = Math.round(num2(s.tick, 0));
  for (const def of questList(s)) {
    const tl = Math.round(num2(def.timeLimitTicks, 0));
    if (!(tl > 0)) continue;
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    const at = Math.round(num2(p.acceptedTick, now));
    if (now - at < tl) continue;
    p.status = "failed";
    p.failReason = "timeout";
    p.cargoId = "";
    removeQuestCargo(s, p);
    const fromTag = str(def.from);
    if (fromTag.startsWith("chain:")) {
      const parts = fromTag.split(":");
      const cdef = chainById(s, parts[1] || "");
      const nid = parts[2] || "";
      if (cdef && nid) {
        const cst = chainStateOf(s, cdef);
        const cnst = cst.nodes[nid];
        if (cnst && cnst.status === "active") {
          chainFailNode(s, cdef, nid, "timeout");
          buildChainView(s);
          continue;
        }
      }
    }
    s.questNotice = `任务超时失败：${def.title}（限时 ${(tl / 10).toFixed(0)} 秒）`;
    pushEvent(s, `任务超时失败：${def.title}`);
  }
}
function questArriveOk(s, def) {
  const me = playerEntity(s);
  if (!me) return { ok: false, msg: "玩家不存在" };
  const lv = str(s.levelName);
  const hasArrive = (def.objectives || []).some((o) => o.kind === "arrive" || o.kind === "explore");
  if (!hasArrive) return { ok: false, msg: "无 arrive 目标" };
  for (const o of def.objectives || []) {
    if (o.kind !== "arrive" && o.kind !== "explore") continue;
    const r = Math.max(0.5, num2(o.radius, QUEST_ARRIVE_DEFAULT_R));
    if (str(o.map) && questMapKey(str(o.map)) !== questMapKey(lv)) return { ok: false, msg: `还没到 ${o.map}` };
    if (o.x === void 0 || o.y === void 0) return { ok: true, msg: "" };
    const d = dist(me, { x: num2(o.x, 0), y: num2(o.y, 0) });
    if (d > r) return { ok: false, msg: `还差 ${d.toFixed(1)} 米到目的地` };
  }
  return { ok: true, msg: "" };
}
function spawnQuestCargo(s, def, p) {
  const me = playerEntity(s);
  if (!me) return;
  const cfg = def.cargo || {};
  const hp = Math.max(1, Math.round(num2(cfg.hp, 50)));
  const id = QUEST_CARGO_PREFIX + String(def.id);
  for (let i = (s.entities || []).length - 1; i >= 0; i--) {
    if (String((s.entities || [])[i].id) === id) s.entities.splice(i, 1);
  }
  p.cargoId = id;
  const ang = rnd(0, Math.PI * 2);
  const e = {
    id,
    name: str(cfg.name).trim().slice(0, 12) || "货物",
    side: "ally",
    x: me.x + Math.cos(ang) * 1.2,
    y: me.y + Math.sin(ang) * 1.2,
    vx: 0,
    vy: 0,
    hp,
    maxHp: hp,
    mp: 0,
    maxMp: 0,
    exp: 0,
    expToNext: 0,
    level: Math.max(1, Math.round(num2(def.level, 1))),
    atk: 0,
    def: 0,
    speed: 2.2,
    facing: 180,
    cooldown: 0,
    alive: true,
    homeX: me.x,
    homeY: me.y,
    camp: "friendly",
    entity_type: "QUEST_CARGO",
    gid: num2(cfg.gid, 0) || void 0,
    _questCargo: String(def.id)
  };
  s.entities.push(e);
  p.cargoId = id;
}
function removeQuestCargo(s, p) {
  const id = str(p.cargoId);
  if (!id) return;
  const i = (s.entities || []).findIndex((e) => String(e.id) === id);
  if (i >= 0) s.entities.splice(i, 1);
  p.cargoId = "";
}
function normalizeQuestDef(raw, idx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const id = str(raw.id).trim() || `Q${String(idx + 1).padStart(2, "0")}`;
  const title = cleanTitle(raw.title || raw.name || id);
  if (!title) return null;
  const objectives = [];
  const rawObjs = Array.isArray(raw.objectives) ? raw.objectives : [];
  for (const o of rawObjs) {
    if (!o || typeof o !== "object") continue;
    const kind = str(o.kind).trim();
    if (!QUEST_KIND_SET.has(kind)) continue;
    const obj = { kind };
    const t = str(o.target).trim();
    if (t) obj.target = t.slice(0, 20);
    const c = Math.round(num2(o.count, 1));
    obj.count = c > 0 ? c : 1;
    const mRaw = str(o.map).trim();
    const m = normQuestMap(mRaw);
    if (m) obj.map = m;
    if (mRaw) obj.mapRaw = rawQuestMapKey(mRaw);
    if (o.x !== void 0 && o.y !== void 0) {
      obj.x = num2(o.x, 0);
      obj.y = num2(o.y, 0);
    }
    if (o.radius !== void 0) obj.radius = Math.max(0.5, num2(o.radius, QUEST_ARRIVE_DEFAULT_R));
    if (o.confirm === true) obj.confirm = true;
    const u = str(o.uid).trim();
    if (u) obj.uid = u;
    objectives.push(obj);
  }
  if (!objectives.length) {
    const t = str(raw.target).trim().slice(0, 20);
    const c = Math.max(1, Math.round(num2(raw.count, 1)));
    if (t && c > 0) {
      const inferred = { kind: "kill", target: t, count: c };
      objectives.push(inferred);
    }
  }
  let type = str(raw.type).trim();
  if (!QUEST_TYPE_SET.has(type)) {
    const first = objectives[0];
    if (first?.kind === "kill") type = "kill";
    else if (first?.kind === "gather") type = "gather";
    else if (first?.kind === "talk") type = "talk";
    else if (first?.kind === "arrive" || first?.kind === "explore") {
      type = raw.cargo ? "escort" : first.kind === "explore" ? "explore" : "deliver";
    } else type = "explore";
  }
  const def = {
    id,
    title,
    type,
    giver: str(raw.giver).trim() || "任务板",
    objectives
  };
  const map = normQuestMap(raw.map);
  if (map) def.map = map;
  const desc = str(raw.desc ?? raw.description).trim();
  if (desc) def.desc = desc.slice(0, 200);
  const lv = Math.round(num2(raw.level, 0));
  if (lv > 0) def.level = lv;
  if (raw.repeat === true) def.repeat = true;
  const tl = Math.round(num2(raw.timeLimitTicks, 0));
  if (tl > 0) def.timeLimitTicks = tl;
  const tim = str(raw.turnInMap).trim();
  if (tim) def.turnInMap = tim;
  if (raw.cargo && typeof raw.cargo === "object") {
    def.cargo = {
      name: str(raw.cargo.name).trim().slice(0, 12) || "货物",
      hp: Math.max(1, Math.round(num2(raw.cargo.hp, 50))),
      gid: Math.round(num2(raw.cargo.gid, 0)) || void 0
    };
  }
  if (Array.isArray(raw.consume)) {
    const cs = raw.consume.map((c) => ({ name: str(c?.name).trim().slice(0, 20), count: Math.max(1, Math.round(num2(c?.count, 1))) })).filter((c) => !!c.name);
    if (cs.length) def.consume = cs;
  }
  if (raw.flags && typeof raw.flags === "object") {
    const f = raw.flags;
    const fl = {};
    if (str(f.accept).trim()) fl.accept = str(f.accept).trim();
    if (str(f.done).trim()) fl.done = str(f.done).trim();
    if (fl.accept || fl.done) def.flags = fl;
  }
  const rw = raw.reward;
  if (rw && typeof rw === "object") {
    const reward = {};
    const exp = Math.round(num2(rw.exp, 0));
    const money = Math.round(num2(rw.money, 0));
    if (exp > 0) reward.exp = exp;
    if (money > 0) reward.money = money;
    const items = Array.isArray(rw.items) ? rw.items.map((it) => ({ name: str(it?.name).trim().slice(0, 20), count: Math.max(1, Math.round(num2(it?.count, 1))) })).filter((it) => !!it.name) : [];
    if (items.length) reward.items = items;
    if (reward.exp || reward.money || reward.items) def.reward = reward;
  }
  const from = str(raw.from).trim();
  if (from) def.from = from;
  return def;
}
async function setPlayerFlag(ctx, key, value) {
  const api = ctx?.tsApi?.pluginData;
  if (!api?.get || !api?.set) return;
  const k = str(key).trim();
  if (!k) return;
  try {
    const cur = await api.get("player_flags");
    const next = { ...cur && typeof cur === "object" ? cur : {}, [k]: value };
    await api.set("player_flags", next);
  } catch {
  }
}
function removeBagItemFromCard(s, name, count = 1) {
  const nm = str(name).trim();
  const n = Math.max(1, Math.round(num2(count, 1)));
  if (!nm) return 0;
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const slot = bag.find((x) => sameName(x.name, nm));
  if (!slot) return 0;
  const take = Math.min(n, Math.max(0, Math.round(num2(slot.count, 0))));
  slot.count -= take;
  const next = bag.filter((x) => Math.round(num2(x.count, 0)) > 0);
  patchCard(s, { items: serializeBag(next, card.items) });
  applyBagAttributes(s);
  return take;
}
function removeMatchedGatherFromCard(s, target, count = 1) {
  const t = str(target).trim();
  let remaining = Math.max(1, Math.round(num2(count, 1)));
  if (!t || remaining <= 0) return 0;
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  for (const slot of bag) {
    if (remaining <= 0) break;
    if (!questGatherMatch(slot.name, t)) continue;
    const take = Math.min(remaining, Math.max(0, Math.round(num2(slot.count, 0))));
    if (take <= 0) continue;
    slot.count -= take;
    remaining -= take;
  }
  const next = bag.filter((x) => Math.round(num2(x.count, 0)) > 0);
  patchCard(s, { items: serializeBag(next, card.items) });
  applyBagAttributes(s);
  return Math.max(0, Math.round(num2(count, 1))) - remaining;
}
function buildQuestView(s) {
  const board = questList(s);
  const me = playerEntity(s);
  const lv = str(s.levelName);
  const mapRow = (def, status) => {
    const p = (s.quests || {})[String(def.id)];
    const objectives = (def.objectives || []).map((o) => ({
      kind: o.kind,
      target: str(o.target),
      uid: str(o.uid),
      have: p ? objHave(o, p) : 0,
      need: objNeed(o),
      confirm: o.confirm === true,
      map: str(o.map),
      /** ★ 原始关卡 key（跨图寻路传送用；map 是归一后的运行时名）
       *  读时再兜一层 rawQuestMapKey：某些恢复路径会跳过 normalizeQuestDef（老存档 / 直接赋值），
       *  这里保证前端**永远**拿到能直接喂给 switchLevel 的 key。 */
      mapRaw: rawQuestMapKey(str(o.mapRaw) || str(o.map)),
      /** ★ arrive/explore 目的地坐标（前端寻路 + 画「目的地」图标用） */
      x: o.x,
      y: o.y,
      radius: o.radius
    }));
    const met = p ? objectivesMet(def, p) : false;
    return {
      id: String(def.id),
      title: def.title,
      type: def.type,
      giver: str(def.giver) || "任务板",
      desc: str(def.desc),
      level: Math.max(1, Math.round(num2(def.level, 1))),
      status,
      repeat: def.repeat === true,
      /** ★ 来源标记（前端只读）：链任务为 "chain:<chainId>:<nodeId>"，普通委托为空。
       *  系统「任务」页据此显示「主线」徽章；普通委托保持原样。 */
      from: str(def.from),
      /** ★ 是否主线任务（便捷字段，前端直接判断用） */
      isChain: str(def.from).startsWith("chain:"),
      /** ★ 所属主线链 id（isChain 时有值：MC1 / MC2 …；支线为 MS1 / MS2） */
      chainId: (() => {
        const tag = str(def.from);
        if (!tag.startsWith("chain:")) return "";
        const parts = tag.split(":");
        return str(parts[1]);
      })(),
      /** ★ 限时任务：剩余 tick（-1 = 不限时 / 非进行中）；前端据此显示倒计时 */
      timeLimitTicks: Math.max(0, Math.round(num2(def.timeLimitTicks, 0))),
      remainTicks: (() => {
        const tl = Math.round(num2(def.timeLimitTicks, 0));
        if (!(tl > 0) || !p || p.status !== "active") return -1;
        const now = Math.round(num2(s.tick, 0));
        const at = Math.round(num2(p.acceptedTick, now));
        return Math.max(0, tl - (now - at));
      })(),
      failReason: p ? str(p.failReason) : "",
      objectives,
      reward: def.reward || { exp: 0, money: 0, items: [] },
      canTurnIn: status === "done",
      canArrive: status === "active" && (def.objectives || []).some((o) => (o.kind === "arrive" || o.kind === "explore") && o.confirm === true),
      /** 当前位置是否已满足 arrive 判定（前端据此点亮「到达」） */
      atDest: status === "active" ? questArriveOk(s, def).ok : false,
      progress: objectives.map((o) => `${o.target || o.kind} ${o.have}/${o.need}`).join("，"),
      met,
      cargoAlive: p && p.cargoId ? !!(s.entities || []).find((e) => String(e.id) === String(p.cargoId) && e.alive !== false) : false,
      /** ★ 货物是否丢失（护送任务进行中/因货失败时）—— 前端据此显示「找回货物」 */
      cargoLost: !!(p && p.cargoId && (p.status === "active" || p.status === "failed") && !(s.entities || []).find((e) => String(e.id) === String(p.cargoId) && e.alive !== false)),
      /** ★ 第一个 arrive/explore 目标的便捷字段（寻路 / 地图标 / 到达按钮共用） */
      destMap: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? str(o.map) : "";
      })(),
      /** ★ 目的地关卡 key（跨图寻路 sys_travel / switchLevel 用） */
      destMapRaw: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? rawQuestMapKey(str(o.mapRaw) || str(o.map)) : "";
      })(),
      destX: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? o.x : void 0;
      })(),
      destY: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? o.y : void 0;
      })(),
      destRadius: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? Math.max(0.5, num2(o.radius, QUEST_ARRIVE_DEFAULT_R)) : QUEST_ARRIVE_DEFAULT_R;
      })()
    };
  };
  const available = [];
  const active = [];
  const done = [];
  const turned = [];
  for (const def of board) {
    const p = (s.quests || {})[String(def.id)];
    const st = p ? String(p.status) : "";
    if (st === "active" || st === "failed") active.push(mapRow(def, st));
    else if (st === "done") done.push(mapRow(def, "done"));
    else if (st === "turned") {
      if (def.repeat) available.push(mapRow(def, "available"));
      else turned.push(mapRow(def, "turned"));
    } else {
      if (str(def.from).startsWith("chain:")) continue;
      if (!def.map || !lv || questMapKey(def.map) === questMapKey(lv)) available.push(mapRow(def, "available"));
      else available.push(mapRow(def, "away"));
    }
  }
  s.questView = { available, active, done, turned, playerLevel: Math.max(1, Math.round(num2(me?.level, 1))) };
}
function normalizeChainDef(raw) {
  const id = str(raw?.id).trim();
  const nodesArr = Array.isArray(raw?.nodes) ? raw.nodes : [];
  if (!id || !nodesArr.length) return null;
  const nodes = [];
  for (const n of nodesArr) {
    const nid = str(n?.id).trim();
    const qraw = n?.quest;
    const qid = str(qraw?.id).trim();
    if (!nid || !qid) continue;
    const q = normalizeQuestDef(qraw, 0);
    if (!q) continue;
    nodes.push({
      id: nid,
      quest: q,
      onSuccess: Array.isArray(n?.onSuccess) ? n.onSuccess.map((x) => str(x).trim()).filter(Boolean) : [],
      onFail: Array.isArray(n?.onFail) ? n.onFail.map((x) => str(x).trim()).filter(Boolean) : [],
      failEndsChain: n?.failEndsChain === true
    });
  }
  if (!nodes.length) return null;
  return {
    id,
    title: str(raw.title).trim() || id,
    chapter: str(raw.chapter).trim(),
    desc: str(raw.desc).trim().slice(0, 200),
    giver: str(raw.giver).trim() || "任务板",
    order: Math.round(num2(raw.order, 99)),
    lockedBy: Array.isArray(raw?.lockedBy) ? raw.lockedBy.map((x) => str(x).trim()).filter(Boolean) : [],
    side: raw?.side === true,
    nodes
  };
}
function chainDefsKey(worldName) {
  const wn = str(worldName, "");
  return wn ? `chain_defs:${wn}` : "chain_defs";
}
function chainStateKey(context) {
  const wn = str(context?.worldName, "");
  return wn ? `chain_state:${wn}` : "chain_state";
}
async function ensureChainDefs(ctx, s) {
  if (Array.isArray(s.chainBoard) && s.chainBoard.length) return 0;
  const pd = ctx?.tsApi?.pluginData;
  if (!pd?.get) return 0;
  const worldName = str(ctx?.worldName, "");
  const getters = [(k) => pd.get(k)];
  if (typeof pd.getTemplate === "function") getters.push((k) => pd.getTemplate(k));
  const keys = worldName ? [chainDefsKey(worldName), "chain_defs"] : ["chain_defs"];
  for (const k of keys) {
    for (const g of getters) {
      try {
        const raw = await g(k);
        const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.chains) ? raw.chains : [];
        const defs = arr.map((x) => normalizeChainDef(x)).filter(Boolean);
        if (!defs.length) continue;
        s.chainBoard = defs;
        console.log(`[chain] 链定义已载入 key=${k}（${getters.indexOf(g) === 0 ? "会话" : "模板/all"}通道）: ${defs.length} 条`);
        return defs.length;
      } catch {
      }
    }
  }
  console.warn(`[chain] 链定义载入失败：worldName=${worldName || "(空)"} 尝试过 keys=${keys.join(", ")}（会话+模板通道均未命中）`);
  return 0;
}
function chainById(s, id) {
  const board = Array.isArray(s.chainBoard) ? s.chainBoard : [];
  return board.find((c) => String(c.id) === String(id).trim()) || null;
}
function chainNodeById(c, nid) {
  return c.nodes.find((n) => String(n.id) === String(nid).trim()) || null;
}
function chainStates(s) {
  const cs = s.chainState;
  if (!cs || typeof cs !== "object") {
    s.chainState = {};
    return s.chainState;
  }
  return cs;
}
function chainStateOf(s, def) {
  const cs = chainStates(s);
  if (!cs[def.id]) {
    const nodes = {};
    for (const n of def.nodes) nodes[n.id] = { id: n.id, status: "locked" };
    cs[def.id] = { id: def.id, status: "locked", nodes };
  }
  return cs[def.id];
}
function chainUnlocked(s, def) {
  const need = def.lockedBy || [];
  if (!need.length) return true;
  const cs = chainStates(s);
  return need.every((cid) => cs[String(cid)]?.status === "completed");
}
function chainProgress(c, st) {
  const done = Object.values(st.nodes).filter((n) => n.status === "done").length;
  return { done, total: c.nodes.length };
}
function chainActiveNode(st) {
  const arr = Object.values(st.nodes).filter((n) => n.status === "active" || n.status === "paused");
  return arr[0] || null;
}
function chainNodeIsTerminal(c, nid) {
  const ndef = chainNodeById(c, nid);
  return !!ndef && !(ndef.onSuccess || []).length;
}
function chainAwaitChoice(c, st) {
  if (st.status !== "awaiting_choice") return null;
  let lastId = str(st.lastDone);
  if (!lastId || !st.nodes[lastId]) {
    const doneNodes = Object.values(st.nodes).filter((n) => n.status === "done");
    if (!doneNodes.length) return null;
    lastId = doneNodes[doneNodes.length - 1].id;
  }
  const ndef = chainNodeById(c, lastId);
  if (!ndef) return null;
  const options = (ndef.onSuccess || []).filter((nid) => st.nodes[nid] && st.nodes[nid].status === "locked");
  if (!options.length) return null;
  return { from: lastId, options };
}
function refreshChainStatus(s, def) {
  const st = chainStateOf(s, def);
  const st0 = st.status;
  if (st.status === "locked" && !chainUnlocked(s, def)) return;
  const nodes = Object.values(st.nodes);
  const doneCnt = nodes.filter((n) => n.status === "done").length;
  const failed = nodes.filter((n) => n.status === "failed");
  const terminalFail = failed.find((n) => {
    const ndef = chainNodeById(def, n.id);
    return ndef ? !(ndef.onFail || []).length || ndef.failEndsChain === true : false;
  });
  if (terminalFail) {
    st.status = "failed";
    st.finishedTick = Math.round(num2(s.tick, 0));
    return;
  }
  const reachedTerminal = nodes.some((n) => n.status === "done" && chainNodeIsTerminal(def, n.id));
  if (reachedTerminal) {
    st.status = "completed";
    st.finishedTick = Math.round(num2(s.tick, 0));
    return;
  }
  if (doneCnt >= def.nodes.length) {
    st.status = "completed";
    st.finishedTick = Math.round(num2(s.tick, 0));
    return;
  }
  const hasPending = nodes.some((x) => x.status === "selectable" || x.status === "active" || x.status === "paused");
  if (!hasPending) {
    for (const dn of nodes.filter((n) => n.status === "done")) {
      const ndef = chainNodeById(def, dn.id);
      if (!ndef) continue;
      const opts = (ndef.onSuccess || []).filter((nid) => st.nodes[nid] && st.nodes[nid].status === "locked");
      if (opts.length >= 1) {
        st.status = "awaiting_choice";
        return;
      }
    }
  }
  const started = nodes.some((x) => x.status === "active" || x.status === "paused" || x.status === "done" || x.status === "failed");
  if (!started) {
    st.status = "available";
    return;
  }
  st.status = "running";
  if (st0 === "locked") {
    st.startedTick = Math.round(num2(s.tick, 0));
  }
}
async function injectChainQuest(context, s, def, nid) {
  const ndef = chainNodeById(def, nid);
  if (!ndef) return;
  const qdef = ndef.quest;
  const marked = { ...qdef, from: `chain:${def.id}:${nid}` };
  const board = Array.isArray(s.questBoard) ? s.questBoard : [];
  if (board.some((q) => String(q.id) === String(qdef.id))) return;
  s.questBoard = [...board, marked];
  const api = context?.tsApi?.pluginData;
  const set = api?.set;
  if (set) {
    try {
      let existing = [];
      if (api?.get) {
        const raw = await api.get("quest_defs");
        existing = Array.isArray(raw) ? raw : Array.isArray(raw?.quests) ? raw.quests : Array.isArray(raw?.defs) ? raw.defs : [];
      }
      if (!existing.some((x) => String(x?.id) === String(qdef.id))) {
        await set("quest_defs", { version: 1, quests: [...existing, marked] });
      }
    } catch {
    }
  }
}
function removeChainQuestFromBoard(s, qid) {
  const board = Array.isArray(s.questBoard) ? s.questBoard : [];
  s.questBoard = board.filter((q) => String(q.id) !== String(qid));
  if (s.quests && s.quests[String(qid)]) delete s.quests[String(qid)];
}
async function chainTurninNode(context, s, def, nid) {
  const ndef = chainNodeById(def, nid);
  const st = chainStateOf(s, def);
  const nst = st.nodes[nid];
  if (!ndef || !nst) return "没有这个节点";
  if (nst.status !== "active") return nid === chainActiveNodeId(st) && nst.status === "paused" ? "节点已暂停，先继续任务" : "节点不在进行中";
  const qdef = ndef.quest;
  const p = (s.quests || {})[String(qdef.id)];
  if (!p || p.status !== "done") return "目标还没达成，先去完成任务";
  if (Array.isArray(qdef.consume) && qdef.consume.length) {
    for (const c of qdef.consume) {
      if (!str(c.name)) continue;
      removeBagItemFromCard(s, str(c.name), Math.max(1, Math.round(num2(c.count, 1))));
    }
  } else {
    for (const o of qdef.objectives || []) {
      if (o.kind !== "gather" || !str(o.target)) continue;
      removeMatchedGatherFromCard(s, str(o.target), objNeed(o));
    }
  }
  const exp = Math.round(num2(qdef.reward?.exp, 0));
  const money = Math.round(num2(qdef.reward?.money, 0));
  if (exp > 0) gainPlayerExp(s, exp);
  if (money > 0) s.money += money;
  const got = [];
  for (const it of qdef.reward?.items || []) {
    if (!str(it.name)) continue;
    addBagItemToCard(s, str(it.name), Math.max(1, Math.round(num2(it.count, 1))));
    got.push(`${it.name}×${Math.max(1, Math.round(num2(it.count, 1)))}`);
  }
  p.status = "turned";
  p.turnedTick = Math.round(num2(s.tick, 0));
  if (qdef.flags?.done) await setPlayerFlag(context, qdef.flags.done, true);
  nst.status = "done";
  st.lastDone = nid;
  const succ = ndef.onSuccess || [];
  if (succ.length === 1) {
    if (st.nodes[succ[0]]) st.nodes[succ[0]].status = "selectable";
  }
  const rw = [exp > 0 ? `${exp}exp` : "", money > 0 ? `${money}金` : "", got.join("、")].filter(Boolean).join("、");
  s.questNotice = `【${def.title}】「${qdef.title}」已交付，奖励：${rw || "无"}`;
  pushEvent(s, `主线交付：${qdef.title}（${rw || "无奖励"}）`);
  refreshChainStatus(s, def);
  await persistSys(context, s);
  if (st.status === "completed") {
    st.finishedTick = Math.round(num2(s.tick, 0));
    pushEvent(s, `主线完成：${def.title}`);
    return `【${def.title}】全部节点完成！这条主线到此告一段落。`;
  }
  const awaitCh = chainAwaitChoice(def, st);
  if (awaitCh) return `「${qdef.title}」已交付。回到任务板主线页，选择下一步（${awaitCh.options.length} 条分支）。`;
  return `「${qdef.title}」已交付${rw ? `，获得 ${rw}` : ""}。下一个主线任务已开启，去任务板接受。`;
}
function chainActiveNodeId(st) {
  const n = chainActiveNode(st);
  return n ? n.id : "";
}
function chainFailNode(s, def, nid, reason) {
  const st = chainStateOf(s, def);
  const nst = st.nodes[nid];
  const ndef = chainNodeById(def, nid);
  if (!nst || !ndef || nst.status !== "active") return "节点不在进行中";
  nst.status = "failed";
  nst.failReason = reason;
  const p = (s.quests || {})[String(ndef.quest.id)];
  if (p && p.status === "active") {
    p.status = "failed";
    p.failReason = reason === "timeout" ? "timeout" : "cargo";
  }
  removeChainQuestFromBoard(s, String(ndef.quest.id));
  const qdef = ndef.quest;
  pushEvent(s, `主线失败：${qdef.title}（${reason === "timeout" ? "超时" : "放弃"}）`);
  const opens = ndef.onFail || [];
  for (const nx of opens) {
    if (st.nodes[nx]) st.nodes[nx].status = "selectable";
  }
  refreshChainStatus(s, def);
  if (st.status === "failed") {
    return `【${def.title}】「${qdef.title}」失败（${reason === "timeout" ? "超时" : "放弃"}），这条主线中断了。可在任务板「从头再来」。`;
  }
  return opens.length ? `「${qdef.title}」失败（${reason === "timeout" ? "超时" : "放弃"}）。另一条路已开启：「${chainNodeById(def, opens[0])?.quest.title || opens[0]}」。` : `「${qdef.title}」失败。`;
}
async function persistChainState(context, s) {
  const set = context?.tsApi?.pluginData?.set;
  if (!set) return;
  try {
    await set(chainStateKey(context), { version: 1, chains: chainStates(s) });
  } catch {
  }
}
async function restoreChainState(context, s) {
  const get = context?.tsApi?.pluginData?.get;
  if (!get) return;
  const keys = [chainStateKey(context), "chain_state"];
  for (const k of keys) {
    try {
      const raw = await get(k);
      const chains = raw?.chains;
      if (chains && typeof chains === "object" && Object.keys(chains).length) {
        s.chainState = chains;
        return;
      }
    } catch {
    }
  }
}
function buildChainView(s) {
  const board = Array.isArray(s.chainBoard) ? s.chainBoard : [];
  const cs = chainStates(s);
  const lv = str(s.levelName);
  const me = playerEntity(s);
  const chains = board.slice().sort((a, b) => Math.round(num2(a.order, 99)) - Math.round(num2(b.order, 99))).map((def) => {
    const st = chainStateOf(s, def);
    refreshChainStatus(s, def);
    const nodes = def.nodes.map((ndef) => {
      const nst = st.nodes[ndef.id] || { id: ndef.id, status: "locked" };
      const qdef = ndef.quest;
      const p = (s.quests || {})[String(qdef.id)];
      const objectives = (qdef.objectives || []).map((o) => ({
        kind: o.kind,
        target: str(o.target),
        uid: str(o.uid),
        have: p ? objHave(o, p) : 0,
        need: objNeed(o),
        confirm: o.confirm === true,
        map: str(o.map),
        mapRaw: rawQuestMapKey(str(o.mapRaw) || str(o.map)),
        x: o.x,
        y: o.y,
        radius: o.radius
      }));
      const met = p ? objectivesMet(qdef, p) : false;
      return {
        id: ndef.id,
        questId: String(qdef.id),
        title: qdef.title,
        type: qdef.type,
        desc: str(qdef.desc),
        status: String(nst.status),
        failReason: str(nst.failReason),
        objectives,
        reward: qdef.reward || { exp: 0, money: 0, items: [] },
        met,
        canTurnIn: nst.status === "active" && p?.status === "done",
        remainTicks: (() => {
          const tl = Math.round(num2(qdef.timeLimitTicks, 0));
          if (!(tl > 0) || !p || p.status !== "active") return -1;
          return Math.max(0, tl - (Math.round(num2(s.tick, 0)) - Math.round(num2(p.acceptedTick, 0))));
        })(),
        onSuccess: ndef.onSuccess || [],
        onFail: ndef.onFail || [],
        destMapRaw: (() => {
          const o = (qdef.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
          return o ? rawQuestMapKey(str(o.mapRaw) || str(o.map)) : "";
        })(),
        destX: (() => {
          const o = (qdef.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
          return o ? o.x : void 0;
        })(),
        destY: (() => {
          const o = (qdef.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
          return o ? o.y : void 0;
        })()
      };
    });
    const prog = chainProgress(def, st);
    const awaitCh = chainAwaitChoice(def, st);
    return {
      id: def.id,
      title: def.title,
      chapter: str(def.chapter),
      desc: str(def.desc),
      side: def.side === true,
      order: Math.round(num2(def.order, 99)),
      status: st.status,
      unlocked: chainUnlocked(s, def) && st.status !== "locked",
      lockedBy: def.lockedBy || [],
      progressDone: prog.done,
      progressTotal: prog.total,
      nodes,
      awaitChoice: awaitCh
    };
  });
  s.chainView = {
    chains,
    playerLevel: Math.max(1, Math.round(num2(me?.level, 1))),
    currentMap: lv,
    mainDone: chains.filter((c) => !c.side && c.status === "completed").length,
    mainTotal: chains.filter((c) => !c.side).length,
    sideDone: chains.filter((c) => c.side && c.status === "completed").length,
    sideTotal: chains.filter((c) => c.side).length
  };
}
function chainRetryReset(s, def) {
  const cs = chainStates(s);
  for (const n of def.nodes) removeChainQuestFromBoard(s, n.quest.id);
  delete cs[def.id];
  chainStateOf(s, def);
}
async function chainCmdPre(context, s) {
  if (!Array.isArray(s.chainBoard) || !s.chainBoard.length) {
    await ensureChainDefs(context, s);
  }
}
async function chainAcceptNode(context, s, def, nid) {
  const st = chainStateOf(s, def);
  const nst = st.nodes[nid];
  const ndef = chainNodeById(def, nid);
  if (!nst || !ndef) return "没有这个节点";
  if (nst.status !== "selectable") return nst.status === "active" ? "任务已在进行中" : "这个节点现在不可接";
  const qdef = ndef.quest;
  await injectChainQuest(context, s, def, nid);
  if (!s.quests || typeof s.quests !== "object") s.quests = {};
  s.quests[String(qdef.id)] = {
    id: String(qdef.id),
    status: "active",
    kill: {},
    gather: {},
    talked: {},
    arrived: false,
    acceptedTick: Math.round(num2(s.tick, 0)),
    acceptedMap: str(s.levelName)
  };
  if (qdef.flags?.accept) await setPlayerFlag(context, qdef.flags.accept, true);
  nst.status = "active";
  refreshChainStatus(s, def);
  buildChainView(s);
  await persistChainState(context, s);
  pushEvent(s, `主线接取：${qdef.title}`);
  return `已接受「${qdef.title}」${Math.round(num2(qdef.timeLimitTicks, 0)) > 0 ? "（限时任务，抓紧）" : ""}`;
}
async function ensureQuestDefs(ctx, s) {
  const board = Array.isArray(s.questBoard) ? s.questBoard : [];
  const isFallback = (q) => {
    const f = str(q.from);
    return f === "ai-fallback" || f === "ai" && /^QAI/.test(String(q.id));
  };
  const onlyFallback = board.length > 0 && board.every(isFallback);
  if (board.length && !onlyFallback) return 0;
  if (onlyFallback) s.questBoard = [];
  const get = ctx?.tsApi?.pluginData?.get;
  if (!get) return 0;
  try {
    const raw = await get("quest_defs");
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.quests) ? raw.quests : Array.isArray(raw?.defs) ? raw.defs : [];
    const defs = arr.map((x, i) => normalizeQuestDef(x, i)).filter(Boolean);
    if (!defs.length) return 0;
    s.questBoard = defs;
    return defs.length;
  } catch {
    return 0;
  }
}
async function persistQuestDefs(ctx, newDefs) {
  const api = ctx?.tsApi?.pluginData;
  const set = api?.set;
  if (!set || !newDefs.length) return;
  try {
    let existing = [];
    if (api?.get) {
      const raw = await api.get("quest_defs");
      existing = Array.isArray(raw) ? raw : Array.isArray(raw?.quests) ? raw.quests : Array.isArray(raw?.defs) ? raw.defs : [];
    }
    const seen = new Set(existing.map((x) => String(x?.id ?? "")));
    const merged = [...existing];
    for (const d of newDefs) {
      const id = String(d.id || "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      merged.push(d);
    }
    if (merged.length === existing.length) return;
    await set("quest_defs", { version: 1, quests: merged });
  } catch {
  }
}
async function generateQuestsByAI(s, ctx, n = 3) {
  const count = Math.max(1, Math.min(6, Math.round(num2(n, 3))));
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num2(me?.level, 1)));
  let arr = [];
  let fallbackUsed = false;
  try {
    const run = ctx?.tsApi?.agent?.run ? (n2, i) => pluginAgentRun(ctx, n2, i) : void 0;
    if (run) {
      const r = await withTimeout(
        run("field-survival-quest-gener", {
          storyDigest: buildStoryDigest(ctx),
          mapName: str(s.levelName),
          playerLevel: lv,
          count,
          systemPrompt: PROMPT_FIELD_SURVIVAL_QUEST_GENER,
          /** 已发布任务标题，agent 据此避免重复 */
          existingTitles: questList(s).map((q) => str(q.title)).filter(Boolean).slice(0, 40)
        }),
        QUEST_GEN_TIMEOUT_MS,
        "quest-gener agent 超时"
      );
      const out = r?.output;
      const got = Array.isArray(out?.quests) ? out.quests : Array.isArray(out) ? out : Array.isArray(out?.defs) ? out.defs : [];
      if (got.length) arr = got;
    }
  } catch {
  }
  if (!arr.length) {
    fallbackUsed = true;
    let aiSeq = 0;
    for (const q of questList(s)) {
      const m = /^QAI(\d+)/.exec(String(q.id));
      if (m) aiSeq = Math.max(aiSeq, Number(m[1]));
    }
    const nid = (k) => `QAI${String(aiSeq + k).padStart(2, "0")}`;
    arr = [
      { id: nid(1), title: "清剿周边湮物", type: "kill", objectives: [{ kind: "kill", target: "湮物", count: 5 }] },
      { id: nid(2), title: "采集应急物资", type: "gather", objectives: [{ kind: "gather", target: "木材", count: 4 }] },
      { id: nid(3), title: "探查附近区域", type: "explore", objectives: [{ kind: "explore", map: str(s.levelName), radius: 6, confirm: true }] }
    ];
  }
  const existIds = new Set(questList(s).map((q) => String(q.id)));
  const existTitles = new Set(questList(s).map((q) => str(q.title)));
  const addedDefs = [];
  for (const item of arr) {
    const def = normalizeQuestDef({ ...item || {}, from: fallbackUsed ? "ai-fallback" : "ai" }, addedDefs.length);
    if (!def) continue;
    if (existIds.has(String(def.id))) def.id = `${def.id}_${Date.now() % 1e4}`;
    existIds.add(String(def.id));
    if (existTitles.has(str(def.title))) continue;
    existTitles.add(str(def.title));
    if (!Array.isArray(s.questBoard)) s.questBoard = [];
    s.questBoard.push(def);
    addedDefs.push(def);
  }
  await persistQuestDefs(ctx, addedDefs);
  return addedDefs.length;
}
async function askQuestByAI(s, ctx, def, question) {
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num2(me?.level, 1)));
  const p = (s.quests || {})[String(def.id)];
  const prog = (def.objectives || []).map((o) => `${o.kind}:${str(o.target) || ""} ${p ? objHave(o, p) : 0}/${objNeed(o)}`).join("；");
  const prompt = `任务：${def.title}（${def.type}）
描述：${str(def.desc)}
进度：${prog || "未接取"}
奖励：${num2(def.reward?.exp, 0)}exp / ${num2(def.reward?.money, 0)}金
玩家问题：${question || "这个任务该怎么做？给我一点提示。"}
用任务板/雇主的口吻回答，不超过 80 字，只输出回答本身。`;
  try {
    if (!ctx?.tsApi?.agent) return "（任务板没人应答——宿主未接入 AI）";
    const r = await withTimeout(
      pluginAgentRun(ctx, "task-speaker-agent", {
        npcId: "quest_board",
        npcName: "任务板",
        npcCard: { id: "quest_board", name: "任务板", roleType: "npc", level: lv, description: str(def.desc) || "张贴委托的木牌" },
        isNeutral: true,
        userText: prompt,
        lastResp: null,
        mode: "response",
        context: { storyDigest: buildStoryDigest(ctx), playerLevel: lv }
      }),
      QUEST_AGENT_TIMEOUT_MS,
      "quest agent 超时"
    );
    const t = String(r?.output?.text || "").trim();
    return t || "（任务板沉默了一会，什么也没说）";
  } catch {
    return "（任务板没人应答——AI 超时或不可用）";
  }
}
async function grantCoreSkill(s, ctx) {
  const pool = Array.isArray(s.skillPool) ? Array.from(new Set(s.skillPool.map((x) => cleanSkillName(x).slice(0, 12)).filter(Boolean))) : [];
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num2(me?.level, 1)));
  const prompt = pool.length ? `宿主吸收了一枚暗核。请只从下列技能里选一个最契合当前处境的，只输出这一个技能名，不要任何解释文字：
${pool.map((n) => "- " + n).join("\n")}` : `宿主吸收了一枚暗核，湮源要赋予宿主一项新技能。只输出一个 JSON 对象，不要任何解释文字：
{"name":"技能名(不超过12个字)","power":30到80的整数,"cost":0到20的整数,"cd":30到120的整数,"type":"atk或heal或buff","range":"melee或ranged","effects_type":"dark或fire或water或thunder或wind或earth或metal或wood或light或poison或bleed或normal","desc":"一句描述"}`;
  let picked = "";
  let meta = null;
  try {
    if (ctx?.tsApi?.agent) {
      const r = await withTimeout(
        pluginAgentRun(ctx, "task-speaker-agent", {
          npcId: "core",
          npcName: "湮源",
          npcCard: { id: "core", name: "湮源", roleType: "npc", level: lv, description: "寄生在宿主体内的湮源意识体，解析暗核并把力量赋予宿主" },
          isNeutral: false,
          userText: prompt,
          lastResp: null,
          mode: "response",
          context: { storyDigest: buildStoryDigest(ctx), playerLevel: lv }
        }),
        CORE_AGENT_TIMEOUT_MS,
        "core agent 超时"
      );
      const raw = String(r?.output?.text || "").replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
      if (raw) {
        try {
          const j = JSON.parse(raw);
          if (j && str(j.name)) {
            picked = cleanSkillName(j.name).slice(0, 12);
            meta = j;
          }
        } catch {
        }
        if (!picked && pool.length) {
          picked = pool.find((n) => raw.includes(n)) || "";
        }
        if (!picked && !pool.length) {
          picked = cleanSkillName(raw.split(/\n/)[0]).slice(0, 12);
        }
      }
    }
  } catch {
  }
  if (pool.length && !pool.includes(picked)) picked = "";
  if (!picked) {
    picked = pool.length ? pool[Math.floor(rnd(0, pool.length))] || "" : CORE_FALLBACK_SKILLS[Math.floor(rnd(0, CORE_FALLBACK_SKILLS.length))] || "碎石击";
  }
  if (!picked) return "";
  const key = skillKey(picked);
  const prevMeta = (s.skillMeta || {})[key] || {};
  const prevSlot = (s.skills || []).find((k) => skillKey(k.name) === key);
  const base = inferSkillType(picked);
  const isUp = !!prevSlot;
  const newLv = Math.max(1, Math.round(num2(prevSlot?.lv, num2(prevMeta.lv, 1))) + (isUp ? 1 : 0));
  const basePower = num2(prevMeta.power, isUp ? num2(prevSlot?.power, 12) : 12 + Math.floor(rnd(0, 10)));
  const m = {
    power: Math.max(1, Math.round(num2(meta?.power, isUp ? basePower * 1.25 : basePower))),
    cost: Math.max(0, Math.round(num2(meta?.cost, num2(prevMeta.cost, isUp ? num2(prevSlot?.cost, 0) : 0)))),
    cd: Math.max(1, Math.round(num2(meta?.cd, num2(prevMeta.cd, isUp ? num2(prevSlot?.cd, 24) : 24 + Math.floor(rnd(0, 18)))))),
    type: ["atk", "heal", "buff"].includes(String(meta?.type)) ? String(meta?.type) : prevMeta.type || base.type,
    range: String(meta?.range) === "ranged" ? "ranged" : prevMeta.range || base.range,
    lv: newLv,
    buff_type: BUFF_TYPES.includes(String(meta?.buff_type)) ? String(meta?.buff_type) : prevMeta.buff_type || "",
    effects_type: typeof meta?.effects_type === "string" ? meta.effects_type : prevMeta.effects_type || ""
  };
  s.skillMeta = { ...s.skillMeta || {}, [key]: m };
  const card = s.playerCard || {};
  const flat = [];
  (Array.isArray(card.skills) ? card.skills : []).forEach((x) => {
    if (typeof x === "string") splitSkillList(x).forEach((p) => {
      if (cleanSkillName(p)) flat.push(p.trim());
    });
    else {
      const n = str(x?.name);
      if (n) flat.push(n);
    }
  });
  const annotated = newLv > 1 ? `${picked}（lv${newLv}）` : picked;
  const at = flat.findIndex((x) => skillKey(x) === key);
  if (at >= 0) flat[at] = annotated;
  else flat.push(annotated);
  patchCard(s, { skills: flat });
  const tLabel = m.type === "heal" ? "治疗" : m.type === "buff" ? `强化(${m.buff_type || "-"})` : m.range === "ranged" ? "远程" : "近战";
  pushEvent(s, isUp ? `暗核共鸣：「${picked}」提升至 lv${newLv}（${tLabel}）` : `暗核解析完成：习得「${picked}」（${tLabel}·lv${newLv}）`);
  if (me) {
    floater(s, isUp ? `${picked} lv${newLv}` : `习得 ${picked}`, me.x, me.y - 3);
    pushVfx(s, { kind: "buff_ring", entityId: me.id, x: me.x, y: me.y, life: 30, total: 30, color: effectColor(m.effects_type, "#9CCFFF"), icon: effectIcon(m.effects_type), size: 1 });
  }
  return isUp ? `，「${picked}」提升至 lv${newLv}` : `，湮源解析出技能「${picked}」`;
}
function useBagItem(s, name) {
  const me = playerEntity(s);
  if (!me || !me.alive) return "角色不可用";
  const card = s.playerCard || {};
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const it = bag.find((x) => x.name === name);
  if (!it || it.count <= 0) return `「${name}」不在背包中`;
  if (AXE_RE.test(it.name)) {
    s.axeMode = true;
    pushEvent(s, `举起斧头：点击前方障碍物可进行破坏（使用其他技能/物品会收起斧头）`);
    return `举起斧头，进入破坏模式`;
  }
  s.axeMode = false;
  const t = it.type || "heal";
  me.actionBobMs = 300;
  floater(s, `使用 ${it.name}`, me.x, me.y - 1.7);
  let consumed = true;
  let msg = `使用 ${it.name}`;
  if (isCoreItem(s, it)) {
    gainPlayerExp(s, CORE_USE_EXP);
    pushVfx(s, { kind: "buff_ring", entityId: me.id, x: me.x, y: me.y, life: 30, total: 30, color: effectColor(it.effects_type, "#9CCFFF"), icon: effectIcon(it.effects_type), size: 1 });
    floater(s, `+${CORE_USE_EXP}exp`, me.x, me.y - 2.6);
    pushEvent(s, `吸收 ${it.name}，+${CORE_USE_EXP} 经验`);
    msg += `，湮源吸收 +${CORE_USE_EXP} 经验`;
    if (Math.random() < CORE_SKILL_P) s._pendingCoreGrant = true;
  } else if (t === "heal") {
    const heal = it.heal || defaultHeal(it.name, it.kind);
    const before = me.hp;
    if (heal > 0) me.hp = clamp2(me.hp + heal, 0, me.maxHp);
    pushVfx(s, { kind: "heal_ring", entityId: me.id, x: me.x, y: me.y, life: 18, total: 18, color: effectColor(it.effects_type, "#7CFFB2"), icon: effectIcon(it.effects_type), size: 1 });
    if (heal > 0) {
      floater(s, `+${Math.round(me.hp - before)}`, me.x, me.y - 2.6);
      msg += `，恢复 ${Math.round(me.hp - before)} 生命`;
    }
  } else if (t === "buff") {
    pushVfx(s, { kind: "buff_ring", entityId: me.id, x: me.x, y: me.y, life: 30, total: 30, color: effectColor(it.effects_type, "#9CCFFF"), icon: effectIcon(it.effects_type), size: 1 });
    applyBuff(s, me, { name: it.name, icon: effectIcon(it.effects_type) });
    if (it.buff_type) msg += `（${it.buff_type}）`;
  } else {
    const itShape = attackShapeOf(it);
    const itRange = attackRangeOf(it);
    const itFacing = num2(me.facing, 0);
    const targets = s.entities.filter((e) => e.side === "enemy" && e.alive && inAttackRange(itShape, me.x, me.y, itFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, itRange));
    pushRangeIndicator(s, {
      shape: itShape,
      x: me.x,
      y: me.y,
      radius: itRange,
      facing: itFacing,
      halfAngleDeg: CONE_HALF_ANGLE_DEG,
      icon: effectIcon(it.effects_type)
    });
    if ((it.range || "melee") === "ranged" && targets[0]) {
      pushVfx(s, { kind: "fireball", entityId: me.id, targetEntityId: targets[0].id, x: me.x, y: me.y, targetX: targets[0].x, targetY: targets[0].y, facing: me.facing, life: 16, total: 16, color: effectColor(it.effects_type, "#ff6a00"), icon: effectIcon(it.effects_type), size: 1 });
    } else {
      pushVfx(s, { kind: "slash_arc", entityId: me.id, x: me.x, y: me.y, facing: me.facing, life: 12, total: 12, color: effectColor(it.effects_type, "#fff"), icon: effectIcon(it.effects_type), size: 1.6 });
    }
    if (num2(it.power, 0) > 0 && targets.length) {
      damage2(s, targets[0], num2(it.power, 0), me, { icon: effectIcon(it.effects_type), label: it.name });
      msg += `，命中 ${targets[0].name}`;
    }
    if (t === "attribute") {
      consumed = false;
      msg += `（属性点 ${it.attribute_type || "-"}+${it.attribute_value || 0}）`;
    }
  }
  let nextBag = bag;
  if (consumed) {
    const dur = Math.round(num2(it.durability, -1));
    if (dur < 0) {
      nextBag = bag;
    } else if (dur === 0) {
      nextBag = bag.map((x) => x.name === it.name ? { ...x, count: x.count - 1 } : x).filter((x) => x.count > 0);
    } else {
      let left = Math.round(num2(it.durabilityLeft, dur));
      left -= 1;
      if (left <= 0) {
        nextBag = bag.map((x) => x.name === it.name ? { ...x, count: x.count - 1 } : x).filter((x) => x.count > 0);
        setItemDurLeft(s, it.name, dur);
        pushEvent(s, `${it.name} 耐久耗尽，损毁 1 个`);
      } else {
        setItemDurLeft(s, it.name, left);
        pushEvent(s, `${it.name} 耐久 ${left}/${dur}`);
      }
    }
  }
  patchCard(s, { items: serializeBag(nextBag, card.items) });
  applyBagAttributes(s);
  return msg;
}
function playerEntity(s) {
  return s.entities.find((e) => e.side === "player");
}
function patchCard(s, patch) {
  const card = { ...s.playerCard || {}, ...patch };
  s.playerCard = card;
  s.writeback = { ...s.writeback || {}, ...patch };
  s.sysRevision = Math.round(num2(s.sysRevision, 0)) + 1;
  if (Array.isArray(patch.items)) {
    s.items = buildItems(card, QUICKBAR_PAGE_SIZE, s.itemMeta);
    clampQuickbarPages(s);
  }
  if (Array.isArray(patch.skills)) {
    s.skills = buildSkills(card, QUICKBAR_PAGE_SIZE, s.skillMeta);
    clampQuickbarPages(s);
  }
}
function syncCardFromContext(s, ctx) {
  const card = ctx?.playerCard || {};
  if (!card || !Object.keys(card).length) return;
  const cur = s.playerCard || {};
  const restored = s._sysRestored === true;
  const cardItems = Array.isArray(card.items) ? card.items.length : 0;
  const curItems = Array.isArray(cur.items) ? cur.items.length : 0;
  if (!restored && cardItems === 0 && curItems > 0) {
    return;
  }
  const base = restored ? { ...card } : { ...card };
  if (Array.isArray(base.items)) {
    let beforeLen = 0;
    let hasLong = false;
    for (const x of base.items) {
      const L = typeof x === "string" ? x.length : x && typeof x === "object" ? String(x?.name ?? "").length + 64 : 16;
      beforeLen += L;
      if (L > 4096) hasLong = true;
    }
    base.items = base.items.map((x) => {
      const p = parseItemRaw(x);
      if (!p.name) return x;
      const d = p.desc ? `（${p.desc}）` : "";
      return p.count > 1 ? `${p.name}×${p.count}${d}` : d ? `${p.name}${d}` : p.name;
    });
    if (hasLong) {
      const afterLen = base.items.reduce((n, x) => n + (typeof x === "string" ? x.length : 64), 0);
      if (beforeLen - afterLen > 5e4) {
        s.writeback = { ...s.writeback || {}, items: base.items };
        pushEvent(s, `检测到参数卡物品数据异常膨胀（${Math.round(beforeLen / 1024)}KB），已自动清洗修复`);
      }
    }
  }
  if (restored) {
    if (Array.isArray(cur.items)) base.items = cur.items;
    if (cur.money != null) base.money = cur.money;
    if (Array.isArray(cur.skills) && cur.skills.length) base.skills = cur.skills;
  }
  const sig = (c) => JSON.stringify([
    c?.items ?? null,
    c?.money ?? null,
    c?.skills ?? null,
    c?.level ?? null,
    c?.exp ?? null,
    c?.hp ?? null,
    c?.mp ?? null
    // ★ 等级系统字段
  ]);
  if (sig(base) === sig(cur)) return;
  let cardForBuild = base;
  if (Array.isArray(s.skillOrder) && s.skillOrder.length) {
    cardForBuild = { ...base };
    applyCardSkillOrder(cardForBuild, s.skillOrder);
  }
  s.playerCard = cardForBuild;
  s.items = buildItems(cardForBuild, QUICKBAR_PAGE_SIZE, s.itemMeta);
  s.skills = buildSkills(cardForBuild, QUICKBAR_PAGE_SIZE, s.skillMeta);
  clampQuickbarPages(s);
  const me = playerEntity(s);
  if (me) {
    if (card.level != null) me.level = Math.max(1, Math.round(num2(card.level, me.level)));
    if (card.exp != null) s.exp = Math.max(0, Math.round(num2(card.exp, s.exp)));
    if (card.hp != null) me.hp = Math.max(0, Math.round(num2(card.hp, me.hp)));
    if (card.mp != null) me.mp = Math.max(0, Math.round(num2(card.mp, me.mp)));
    refreshPlayerExpFields(s);
  }
}
function adler32(buf) {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return (b << 16 | a) >>> 0;
}
function zlibStore(raw) {
  const chunks = [Buffer.from([120, 1])];
  for (let off = 0; off < raw.length; off += 65535) {
    const slice = raw.subarray(off, Math.min(off + 65535, raw.length));
    const final = off + 65535 >= raw.length ? 1 : 0;
    const head = Buffer.alloc(5);
    head[0] = final;
    head.writeUInt16LE(slice.length, 1);
    head.writeUInt16LE(~slice.length & 65535, 3);
    chunks.push(head, slice);
  }
  const ad = Buffer.alloc(4);
  ad.writeUInt32BE(adler32(raw), 0);
  chunks.push(ad);
  return Buffer.concat(chunks);
}
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c >>> 1 ^ 3988292384 & -(c & 1);
  }
  return ~c >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePngDataUrl(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlibStore(raw)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}
function spritePromptRng(prompt) {
  let h = 5381;
  for (let i = 0; i < prompt.length; i++) h = (h << 5) + h + prompt.charCodeAt(i) | 0;
  let a = (h ^ 2654435769) >>> 0;
  return () => {
    a |= 0;
    a = a + 1831565813 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
var SPRITE_PALETTES = {
  hair: {
    银发: ["#d8d8e8", "#c0c0d8"],
    白发: ["#f0f0f0"],
    金发: ["#e8c84a", "#d4a836"],
    黄发: ["#e8c84a"],
    黑发: ["#2a2a35"],
    蓝发: ["#3a6ac8", "#2a55b0"],
    红发: ["#c8402a"],
    棕发: ["#8a5a32"],
    褐发: ["#8a5a32"],
    绿发: ["#3aa85a"],
    紫发: ["#8a4ac8"],
    粉发: ["#e88ab0"],
    灰发: ["#9a9aa8"]
  },
  cloth: {
    黑衣: ["#26262e", "#1c1c24"],
    白衣: ["#e8e8e8"],
    红衣: ["#b03028"],
    蓝衣: ["#2a4aa0"],
    绿衣: ["#2a7a42"],
    法袍: ["#4a3a8a", "#3a2a7a"],
    皮甲: ["#7a5230"],
    布衣: ["#8a7a5a"],
    铠甲: ["#8a8a96"],
    重甲: ["#6a6a78"],
    长袍: ["#4a4a6a"],
    游侠: ["#3a5a3a"],
    法师: ["#4a3a8a"]
  }
};
function hexToRgb(hex) {
  const v = parseInt(hex.replace("#", ""), 16);
  return [v >> 16 & 255, v >> 8 & 255, v & 255];
}
function renderSpriteProgrammatically(prompt) {
  const W = 96, H3 = 96;
  const rng2 = spritePromptRng(prompt);
  const pick2 = (arr) => arr[Math.floor(rng2() * arr.length)] || arr[0];
  let hair = "#5a4632", cloth = "#3a5a3a";
  const lower = prompt;
  for (const [k, v] of Object.entries(SPRITE_PALETTES.hair)) {
    if (lower.includes(k)) {
      hair = pick2(v);
      break;
    }
  }
  for (const [k, v] of Object.entries(SPRITE_PALETTES.cloth)) {
    if (lower.includes(k)) {
      cloth = pick2(v);
      break;
    }
  }
  const skinHex = ["#e8b88a", "#d8a878", "#c89868"][Math.floor(rng2() * 3)];
  const hairC = hexToRgb(hair), clothC = hexToRgb(cloth), skinC = hexToRgb(skinHex);
  const edgeC = [24, 24, 30];
  const px = new Uint8Array(W * H3 * 4);
  const set = (x, y, c) => {
    if (x < 0 || y < 0 || x >= W || y >= H3) return;
    const i = (y * W + x) * 4;
    px[i] = c[0];
    px[i + 1] = c[1];
    px[i + 2] = c[2];
    px[i + 3] = 255;
  };
  const rect = (x0, y0, w, h, c) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, c);
  };
  rect(16, 14, 30, 26, hairC);
  rect(20, 26, 22, 12, skinC);
  rect(16, 14, 30, 8, hairC);
  rect(16, 22, 5, 12, hairC);
  rect(41, 22, 5, 12, hairC);
  rect(25, 31, 3, 3, edgeC);
  rect(34, 31, 3, 3, edgeC);
  rect(29, 36, 4, 1, [122, 58, 58]);
  rect(18, 42, 26, 26, clothC);
  rect(14, 44, 5, 16, clothC);
  rect(43, 44, 5, 16, clothC);
  rect(14, 58, 5, 4, skinC);
  rect(43, 58, 5, 4, skinC);
  rect(26, 42, 10, 2, [Math.min(255, clothC[0] + 50), Math.min(255, clothC[1] + 50), Math.min(255, clothC[2] + 50)]);
  rect(18, 54, 26, 3, edgeC);
  rect(20, 68, 8, 14, edgeC);
  rect(34, 68, 8, 14, edgeC);
  rect(19, 82, 10, 5, [70, 50, 34]);
  rect(33, 82, 10, 5, [70, 50, 34]);
  for (let y = 14; y < 84; y++) {
    for (let x = 14; x < 48; x++) {
      if (rng2() < 0.08) {
        const i = (y * W + x) * 4;
        if (px[i + 3] === 255) {
          px[i] = Math.max(0, px[i] - 22);
          px[i + 1] = Math.max(0, px[i + 1] - 22);
          px[i + 2] = Math.max(0, px[i + 2] - 22);
        }
      }
    }
  }
  return encodePngDataUrl(W, H3, px);
}
async function generateSpriteByAI(s, context, prompt, refImages) {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const refs = (Array.isArray(refImages) ? refImages : []).map((x) => String(x || "").trim()).filter((x) => x.startsWith("data:") || /^https?:/i.test(x)).slice(0, 3);
  const card = s.playerCard || {};
  const input = {
    prompt: prompt.slice(0, 800),
    refImages: refs,
    style: "2.5d-topdown-pixel",
    size: "1K",
    aspectRatio: "1:1",
    playerName: str(card.name, ""),
    level: Math.round(num2(card.level, 1)),
    /** 系统提示词由插件自带传入（宿主不再持有插件提示词） */
    systemPrompt: PROMPT_FIELD_SURVIVAL_SPRITE_GENER
  };
  try {
    const r = await withTimeout(
      pluginAgentRun(context, SPRITE_GEN_AGENT, input),
      SPRITE_AGENT_TIMEOUT_MS,
      `生图超时（>${Math.round(SPRITE_AGENT_TIMEOUT_MS / 1e3)}s）`
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    const note = str(out.note, "");
    return { ok: true, image, matting: str(out.matting, "") || void 0, note: note || void 0 };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
function applySpriteBindToEntities(s, target) {
  const ov = spriteOverrideFor(s, target);
  const setOn = (e) => {
    if (!e) return;
    if (ov) {
      e.customSprite = {
        image: ov.image,
        prompt: ov.prompt,
        source: ov.source,
        createdAt: ov.createdAt
      };
    } else {
      delete e.customSprite;
    }
  };
  (s.entities || []).forEach((e) => {
    if (String(e.id) === target) setOn(e);
  });
  const parkedObj = s.parked || {};
  Object.keys(parkedObj).forEach((k) => {
    (Array.isArray(parkedObj[k]) ? parkedObj[k] : []).forEach((pe) => {
      if (String(pe?.id) === target) setOn(pe);
    });
  });
}
function ensureNpcCards(s, levelName) {
  const prev = new Map((s.npcCards || []).map((c) => [String(c.id), c]));
  (s.entities || []).forEach((e) => {
    if (e) applySpriteBindToEntities(s, String(e.id));
  });
  const parkedObjPre = s.parked || {};
  Object.keys(parkedObjPre).forEach((k) => {
    (Array.isArray(parkedObjPre[k]) ? parkedObjPre[k] : []).forEach((pe) => {
      if (pe) applySpriteBindToEntities(s, String(pe.id));
    });
  });
  const party = s.partyIds || [];
  const roles = Array.isArray(s.roles) ? s.roles : [];
  const entByKey = /* @__PURE__ */ new Map();
  (s.entities || []).forEach((e) => {
    entByKey.set(String(e.id), e);
    if (!entByKey.has(String(e.name))) entByKey.set(String(e.name), e);
  });
  const parkedObj = s.parked || {};
  Object.keys(parkedObj).forEach((k) => {
    (Array.isArray(parkedObj[k]) ? parkedObj[k] : []).forEach((e) => {
      if (!entByKey.has(String(e.id))) entByKey.set(String(e.id), e);
      if (!entByKey.has(String(e.name))) entByKey.set(String(e.name), e);
    });
  });
  const sel = s.selections || {};
  const inSel = (arr, r) => Array.isArray(arr) && arr.some((x) => String(x) === String(r.id) || String(x) === String(r.name));
  const sideOfRole = (r) => {
    const e = entByKey.get(String(r.id)) || entByKey.get(String(r.name));
    if (e) return e.side;
    if (String(r.roleType) === "player") return "player";
    if (inSel(sel.participants, r)) return "ally";
    if (inSel(sel.enemies, r)) return "enemy";
    if (inSel(sel.spectators, r)) return "spectator";
    return "neutral";
  };
  const buildCard = (role, forcedSide) => {
    const e = entByKey.get(String(role.id)) || entByKey.get(String(role.name)) || null;
    const old = prev.get(String(role.id));
    const side = forcedSide || sideOfRole(role);
    const onMap = !!e;
    const pcRaw = side === "player" && s.playerCard && Object.keys(s.playerCard || {}).length ? s.playerCard : role.parameterCardJson || role.parameter_card_json || old && old.parameterCardJson || null;
    let pc = null;
    if (pcRaw && typeof pcRaw === "object") {
      pc = { ...pcRaw };
      const _cu = s.cardUpdates;
      const _upd = _cu?.[String(role.id)];
      if (_upd && typeof _upd === "object") Object.assign(pc, _upd);
      pc.level = Math.max(1, Math.round(num2(e ? e.level : num2(role.initial_level, num2(pc.level, 1)), 1)));
      if (e) {
        pc.hp = Math.round(num2(e.hp, num2(pc.hp, 0)));
        pc.maxHp = Math.round(num2(e.maxHp, num2(pc.maxHp, pc.hp)));
        pc.mp = Math.round(num2(e.mp, num2(pc.mp, 0)));
        pc.maxMp = Math.round(num2(e.maxMp, num2(pc.maxMp, pc.mp)));
      }
      if (side === "player") {
        pc.money = num2(s.playerCard?.money, num2(pc.money, 0));
        pc.exp = Math.round(num2(s.playerCard?.exp, num2(s.exp, 0)));
        pc.level = Math.max(1, Math.round(num2(e ? e.level : pc.level, 1)));
      } else if (e) {
        pc.exp = Math.round(num2(old?.exp, num2(pc.exp, 0)));
      }
      pc.next_level_exp = pc.level * 100;
    }
    return {
      id: String(role.id),
      name: role.name,
      side,
      enemy: side === "enemy",
      /* ★ 2026-11-14 未上场角色卡片兜底：实体不存在（从未上场/阵亡已移除）时，
       *   血量/等级回退到角色卡数据（roles 的 hp/level）——此前一律 0/0、Lv.1，
       *   面板显示「HP 0/0 Lv.1」，召唤/组队复活后数值又突变。 */
      level: Math.max(1, Math.round(num2(e ? e.level : num2(role.initial_level, num2(role.level, num2(old?.level, 1))), 1))),
      hp: Math.round(e ? e.hp : num2(old?.hp, num2(pc?.hp, num2(role.hp, 0)))),
      maxHp: Math.round(e ? e.maxHp : num2(old?.maxHp, num2(pc?.maxHp, num2(role.hp, 0)))),
      exp: Math.round(num2(old?.exp, 0)),
      alive: e ? !!e.alive : old ? old.alive !== false : true,
      mapName: side === "player" ? levelName || old?.mapName || "" : e && e.mapName || old?.mapName || "",
      x: Math.round(e ? e.x : num2(old?.x, Math.random() * 100)),
      y: Math.round(e ? e.y : num2(old?.y, Math.random() * 100)),
      inParty: party.indexOf(String(role.id)) >= 0,
      /* ★ AI 托管回显：RolePanel 勾选框 :checked="!!c.aiManaged" 读此字段（2026-11-15）
       ★ 2026-11-15 改读**角色级名单 s.aiManagedIds**（权威）：
         原来读实体私有字段 _aiManaged —— 角色不在场（未上场/阵亡移除）时读不到，
         勾选状态随「关掉系统面板再打开」丢失（用户反馈：勾了又显示未托管）。 */
      aiManaged: (Array.isArray(s.aiManagedIds) ? s.aiManagedIds.map(String) : []).indexOf(String(role.id)) >= 0,
      /** ★ 头像通道与实体形象（customSprite）严格分离：更换实体形象不得影响悬浮头像 */
      avatarPath: e && e.avatarPath || role.avatarPath || old && old.avatarPath || void 0,
      /** ★ 实体立绘通道（独立于头像：data:URL 时 canvas 走 customSprite 渲染） */
      customSprite: (() => {
        const so = spriteOverrideFor(s, role.id);
        if (so && so.image) return { image: so.image, prompt: so.prompt, source: so.source, createdAt: so.createdAt };
        return e ? e.customSprite || null : null;
      })(),
      parameterCardJson: pc
    };
  };
  const cards = [];
  const seen = /* @__PURE__ */ new Set();
  const pushCard = (role, forcedSide) => {
    if (!role || seen.has(String(role.id))) return;
    seen.add(String(role.id));
    seen.add(String(role.name));
    cards.push(buildCard(role, forcedSide));
  };
  if (roles.length) {
    const playerRole = roles.find((r) => String(r?.roleType) === "player") || null;
    if (playerRole) pushCard(playerRole, "player");
    roles.forEach((r) => pushCard(r));
  } else {
    (s.entities || []).forEach((e) => pushCard({ id: e.id, name: e.name, avatarPath: e.avatarPath }, e.side));
  }
  s.npcCards = cards;
  (s.entities || []).forEach((e) => {
    if (e) applySpriteBindToEntities(s, String(e.id));
  });
  const parkedSprite = s.parked || {};
  Object.keys(parkedSprite).forEach((k) => {
    (Array.isArray(parkedSprite[k]) ? parkedSprite[k] : []).forEach((pe) => {
      if (pe) applySpriteBindToEntities(s, String(pe.id));
    });
  });
}
function spawnRoleEntity(s, role) {
  if (!role) return null;
  const exist = s.entities.find((x) => x.id === String(role.id) || x.name === String(role.name));
  if (exist) return exist;
  const sel = s.selections || {};
  const inSel = (arr) => Array.isArray(arr) && arr.some((x) => String(x) === String(role.id) || String(x) === String(role.name));
  const roleType = str(role?.roleType);
  let side;
  if (roleType === "player") side = "player";
  else if (inSel(sel.enemies)) side = "enemy";
  else if (inSel(sel.participants)) side = "ally";
  else if (roleType === "npc" || roleType === "system" || roleType === "general") side = "ally";
  else side = "spectator";
  const allyCount0 = s.entities.filter((x) => x.side === "ally").length;
  const dp = defaultSpawnPoint(s, allyCount0, Math.max(6, allyCount0 + 1));
  let target = { x: dp.x, y: dp.y };
  if (enemyNav) {
    const free = navNearestFree(enemyNav, target.x, target.y, 0.4, 8) || navNearestFree(enemyNav, target.x, target.y, 0.4, 20);
    if (free) target = free;
  }
  const e = makeEntity(role, side, target.x, target.y, s.entities.length);
  e.homeX = e.x;
  e.homeY = e.y;
  e.mapName = s.levelName || "";
  e.roleType = roleType;
  if (side === "enemy") {
    e.aiState = "idle";
    e.regionId = (nearestWildRegion(e.x, e.y) || {}).id;
  } else {
    e.aiState = "idle";
  }
  s.entities.push(e);
  return e;
}
var START_MAP_NAME = "Mulberry Town";
function tpAllyNear(s, e) {
  if (!e) return;
  const me = playerEntity(s);
  if (me) {
    const allyCount = s.entities.filter((ee) => ee.side === "ally" && ee.id !== e.id).length;
    const ang = allyCount / Math.max(1, allyCount + 1) * Math.PI * 2 + rnd(0, Math.PI * 0.5);
    const d = 2 + Math.random() * 2;
    const p = clampToBound(s, me.x + Math.cos(ang) * d, me.y + Math.sin(ang) * d);
    e.x = p.x;
    e.y = p.y;
    e.homeX = e.x;
    e.homeY = e.y;
  }
  e.vx = 0;
  e.vy = 0;
  delete e.knockbackVx;
  delete e.knockbackVy;
  delete e._aiMoveTo;
  delete e._aiMoveToTick;
  if (e.alive === false || e.deathMs != null) {
    if (!(num2(e.maxHp, 0) > 0)) e.maxHp = 60 + Math.max(1, num2(e.level, 1)) * 15;
    e.alive = true;
    e.hp = Math.max(1, Math.round(num2(e.maxHp, 1)));
    e.deathMs = void 0;
  }
}
function roleKeyOf(e) {
  return String(e && (e.id || e.name) || "");
}
function unparkRole(s, rid) {
  if (!s || !s.parked || typeof s.parked !== "object") return null;
  const key = String(rid || "");
  if (!key) return null;
  let hit = null;
  Object.keys(s.parked).forEach((k) => {
    const arr = Array.isArray(s.parked[k]) ? s.parked[k] : [];
    s.parked[k] = arr.filter((x) => {
      const same = String(x && (x.id || x.name)) === key;
      if (same && !hit) hit = x;
      return !same;
    });
  });
  return hit;
}
function parkRole(s, e, mapName) {
  if (!s || !e) return;
  const key = String(mapName || e.mapName || s.levelName || "");
  if (!key) return;
  if (!s.parked || typeof s.parked !== "object") s.parked = {};
  unparkRole(s, roleKeyOf(e));
  let x = num2(e.x, NaN), y = num2(e.y, NaN);
  if (!isFinite(x) || !isFinite(y) || Math.abs(x) > 1e3 || Math.abs(y) > 1e3) {
    x = num2(e.homeX, 0);
    y = num2(e.homeY, 0);
    if (!isFinite(x) || !isFinite(y)) {
      x = 0;
      y = 0;
    }
  }
  e.x = x;
  e.y = y;
  e.mapName = key;
  if (!Array.isArray(s.parked[key])) s.parked[key] = [];
  s.parked[key].push(e);
}
function dedupeRoles(s) {
  if (!s) return;
  const seen = /* @__PURE__ */ new Set();
  if (Array.isArray(s.entities)) {
    s.entities = s.entities.filter((e) => {
      if (!e) return false;
      if (String(e.side) === "enemy") return true;
      const k = roleKeyOf(e);
      if (!k) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  if (s.parked && typeof s.parked === "object") {
    Object.keys(s.parked).forEach((k) => {
      const arr = Array.isArray(s.parked[k]) ? s.parked[k] : [];
      s.parked[k] = arr.filter((e) => {
        if (!e) return false;
        const key = roleKeyOf(e);
        if (!key) return false;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });
  }
}
function handleLevelChange(s, snapParty) {
  if (!Array.isArray(s.entities)) return;
  const lv = s.levelName || "";
  const parkedAny = s;
  parkedAny.parked = parkedAny.parked && typeof parkedAny.parked === "object" ? parkedAny.parked : {};
  dedupeRoles(s);
  const party = (s.partyIds || []).map((x) => String(x));
  const player = s.entities.find((e2) => e2.side === "player");
  const seen = /* @__PURE__ */ new Set();
  const stay = [];
  (s.entities || []).forEach((e2) => {
    if (e2.side === "player") {
      e2.mapName = lv;
      stay.push(e2);
      seen.add(roleKeyOf(e2));
      return;
    }
    if (String(e2.id).startsWith(QUEST_CARGO_PREFIX) || String(e2.entity_type) === "QUEST_CARGO") {
      e2.mapName = lv;
      if (player) {
        const ang = rnd(0, Math.PI * 2);
        const cb = clampToBound(s, player.x + Math.cos(ang) * ALLY_FOLLOW_GAP_M, player.y + Math.sin(ang) * ALLY_FOLLOW_GAP_M);
        e2.x = cb.x;
        e2.y = cb.y;
        e2.vx = 0;
        e2.vy = 0;
      }
      stay.push(e2);
      seen.add(roleKeyOf(e2));
      return;
    }
    if (String(e2.side) === "enemy") {
      if (e2.isLocal || isLocalEnemyId(e2.id)) return;
      stay.push(e2);
      return;
    }
    if (!e2.mapName) e2.mapName = s.startMapName || START_MAP_NAME;
    if (party.indexOf(String(e2.id)) >= 0) {
      e2.mapName = lv;
      if (snapParty && player) {
        const ang = rnd(0, Math.PI * 2);
        const cb = clampToBound(s, player.x + Math.cos(ang) * ALLY_FOLLOW_GAP_M, player.y + Math.sin(ang) * ALLY_FOLLOW_GAP_M);
        e2.x = cb.x;
        e2.y = cb.y;
      }
      stay.push(e2);
      seen.add(roleKeyOf(e2));
    } else if (e2.mapName === lv) {
      stay.push(e2);
      seen.add(roleKeyOf(e2));
    } else {
      parkRole(s, e2, e2.mapName);
    }
  });
  const back = Array.isArray(parkedAny.parked[lv]) ? parkedAny.parked[lv] : [];
  back.forEach((e2) => {
    const k = roleKeyOf(e2);
    if (k && seen.has(k)) return;
    e2.mapName = lv;
    stay.push(e2);
    seen.add(k);
  });
  parkedAny.parked[lv] = [];
  s.entities = stay;
}
function grantPartyExp(s, expGain, moneyGain = 0) {
  const ids = new Set((s.partyIds || []).map(String));
  for (const id of (s.aiManagedIds || []).map(String)) ids.add(id);
  if (!ids.size || expGain <= 0) return;
  const share = Math.max(1, Math.round(expGain * 0.6));
  const moneyShare = moneyGain > 0 ? Math.max(1, Math.round(moneyGain * 0.6)) : 0;
  ids.forEach((pid) => {
    const c = (s.npcCards || []).find((x) => String(x.id) === pid);
    if (!c) return;
    c.exp = Math.round(num2(c.exp, 0)) + share;
    if (moneyShare > 0) c.money = Math.round(num2(c.money, 0)) + moneyShare;
    let ups = 0;
    while (c.exp >= playerNextExp(num2(c.level, 1))) {
      c.exp -= playerNextExp(num2(c.level, 1));
      c.level = Math.max(1, Math.round(num2(c.level, 1))) + 1;
      ups += 1;
    }
    c.maxHp = STAT_BASE.hp + c.level * STAT_PER_LEVEL;
    c.maxMp = STAT_BASE.mp + c.level * STAT_PER_LEVEL;
    if (ups > 0) {
      c.hp = c.maxHp;
      c.mp = c.maxMp;
    } else {
      c.hp = clamp2(num2(c.hp, c.maxHp), 0, c.maxHp);
      c.mp = clamp2(num2(c.mp, c.maxMp), 0, c.maxMp);
    }
    c.next_level_exp = playerNextExp(c.level);
    const e = s.entities.find((x) => String(x.id) === pid);
    if (e) {
      e.level = c.level;
      e.maxHp = c.maxHp;
      e.hp = c.hp;
      e.maxMp = c.maxMp;
      e.mp = c.mp;
      e.exp = c.exp;
      e.expToNext = playerNextExp(c.level);
    }
  });
  const lead = s.entities.find((e) => ids.has(String(e.id)));
  if (lead) floater(s, `队伍 +${share}exp${moneyShare > 0 ? ` +${moneyShare}金` : ""}`, lead.x, lead.y - 1.3);
}
function allyPickers(s) {
  const ids = new Set((s.partyIds || []).map(String));
  for (const id of (s.aiManagedIds || []).map(String)) ids.add(id);
  if (!ids.size) return [];
  return s.entities.filter(
    (e) => e.side === "ally" && e.alive !== false && ids.has(String(e.id))
  );
}
async function persistSys(context, s) {
  const api = context?.tsApi?.pluginData;
  if (!api?.set) return;
  try {
    await migrateSpriteAssetsInline(api, s);
    let prev = null;
    try {
      const cur = await api.get(SYS_DATA_KEY);
      if (cur && typeof cur === "object") prev = cur;
    } catch {
    }
    const forceEmpty = new Set(
      Array.isArray(s._sysForceEmpty) ? s._sysForceEmpty.map(String) : []
    );
    const keepIfEmpty = (mem, old, isEmpty, forceKey) => {
      if (forceKey && forceEmpty.has(forceKey)) return mem;
      return isEmpty(mem) && old !== void 0 && old !== null && !isEmpty(old) ? old : mem;
    };
    const memSpriteGallery = Array.isArray(s.spriteGallery) ? s.spriteGallery : [];
    const memSpriteBinds = s.spriteBinds || {};
    const memSkillMeta = s.skillMeta || {};
    const memItemMeta = s.itemMeta || {};
    const memBagMeta = s.bagMeta || {};
    const memBagOrder = s.bagOrder || [];
    const memSkillOrder = s.skillOrder || [];
    const memNpcCards = s.npcCards || [];
    await api.set(SYS_DATA_KEY, {
      ring: s.ring || { items: [], skills: [] },
      party: s.partyIds || [],
      // ★ 2026-11-15：AI 托管名单（角色级）随系统数据持久化 —— 刷新页面后勾选状态不丢
      aiManagedIds: Array.isArray(s.aiManagedIds) ? s.aiManagedIds.map(String) : [],
      // ★ V2.1 行为链「更新角色卡」覆盖表（角色级关键信息字段）
      cardUpdates: s.cardUpdates && typeof s.cardUpdates === "object" ? s.cardUpdates : {},
      npcCards: keepIfEmpty(memNpcCards, prev?.npcCards, (v) => !Array.isArray(v) || v.length === 0, "npcCards"),
      bagMeta: keepIfEmpty(memBagMeta, prev?.bagMeta, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "bagMeta"),
      bagOrder: keepIfEmpty(memBagOrder, prev?.bagOrder, (v) => !Array.isArray(v) || v.length === 0, "bagOrder"),
      skillOrder: keepIfEmpty(memSkillOrder, prev?.skillOrder, (v) => !Array.isArray(v) || v.length === 0, "skillOrder"),
      shop: s.shopGoods || [],
      level: s.levelName || "",
      // ★ 属性特效绑定（技能/物品）——空则保留 DB 旧值（2026-11-17 数据清空修复）
      skillMeta: keepIfEmpty(memSkillMeta, prev?.skillMeta, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "skillMeta"),
      itemMeta: keepIfEmpty(memItemMeta, prev?.itemMeta, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "itemMeta"),
      // ★ 2026-10-19 修复：刷新丢物品/钱
      //   旧版只存 bagMeta/bagOrder 但 itemsFromCard(card) 只读 card.items，
      //   刷新后 card.items 是默认空数组 → 商城买的东西全部消失。
      //   现在把 playerCard 的关键字段一起持久化；restoreSys 反向读回。
      card: {
        items: Array.isArray((s.playerCard || {}).items) ? s.playerCard.items : [],
        money: Math.round(num2(s.playerCard?.money, 0)),
        level: Math.round(num2(s.playerCard?.level, 1)) || 1,
        exp: Math.round(num2(s.playerCard?.exp, 0)),
        hp: Math.round(num2(s.playerCard?.hp, 0)),
        mp: Math.round(num2(s.playerCard?.mp, 0)),
        skills: Array.isArray(s.playerCard?.skills) ? s.playerCard.skills : []
      },
      // ★ 任务板：任务定义 + 玩家进度（掉线重连按 id 续上）
      questBoard: s.questBoard || [],
      quests: s.quests || {},
      // ★ 任务链：链进度（节点状态/分支选择），另存 pluginData["chain_state"] 双保险
      chainState: s.chainState || {},
      // ★ 角色驻留地图：ally/spectator 角色停在别的地图（s.parked）→ 持久化到 t_plugin_session_data
      parked: s.parked || {},
      // ★ 实体形象：生成图库 + 角色绑定（刷新后形象不丢）
      //   ★ 空则保留 DB 旧值（2026-11-17 数据清空修复）—— 图库/绑定一旦被空值覆盖，
      //     用户生成的实体形象图就永久消失，且无法从快照恢复。
      spriteGallery: keepIfEmpty(memSpriteGallery, prev?.spriteGallery, (v) => !Array.isArray(v) || v.length === 0, "spriteGallery"),
      spriteBinds: keepIfEmpty(memSpriteBinds, prev?.spriteBinds, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "spriteBinds")
    });
    const aiRoles = collectAiStoryRoles(s);
    await api.set(AI_STORY_ROLES_KEY, {
      roles: aiRoles,
      level: s.levelName || "",
      updatedAt: Date.now()
    });
  } catch {
  }
}
function collectAiStoryRoles(s) {
  const arr = [];
  const ents = Array.isArray(s.entities) ? s.entities : [];
  for (const e of ents) {
    if (!e) continue;
    const rt = String(e.roleType || "");
    if (e.side === "player") continue;
    if (e.side === "enemy") continue;
    if (e.side === "neutral") continue;
    if (!rt) continue;
    arr.push({
      id: String(e.id || e.name || ""),
      name: String(e.name || e.id || ""),
      roleType: rt,
      side: String(e.side || ""),
      x: Math.round(num2(e.x, 0) * 100) / 100,
      y: Math.round(num2(e.y, 0) * 100) / 100,
      mapName: String(e.mapName || s.levelName || ""),
      alive: e.alive !== false,
      updatedAt: Date.now()
    });
  }
  const parkedObj = s.parked || {};
  const roleMap = new Map((Array.isArray(s.roles) ? s.roles : []).map((r) => [String(r.id), r]));
  Object.keys(parkedObj).forEach((k) => {
    (Array.isArray(parkedObj[k]) ? parkedObj[k] : []).forEach((pe) => {
      if (!pe || !pe.id) return;
      const role = roleMap.get(String(pe.id)) || roleMap.get(String(pe.name));
      const rt2 = role ? String(role.roleType || "") : "";
      if (!rt2) return;
      const side2 = String(pe._baseSide || pe.side || "ally");
      arr.push({
        id: String(pe.id),
        name: String(pe.name || pe.id),
        roleType: rt2,
        side: side2,
        x: Math.round(num2(pe.x, 0) * 100) / 100,
        y: Math.round(num2(pe.y, 0) * 100) / 100,
        mapName: String(pe.mapName || k || ""),
        alive: pe.alive !== false,
        updatedAt: Date.now()
      });
    });
  });
  return arr;
}
async function restoreSys(context, s) {
  const api = context?.tsApi?.pluginData;
  if (!api?.get) return;
  try {
    const d = await api.get(SYS_DATA_KEY);
    if (!d || typeof d !== "object") return;
    if (d.skillMeta && typeof d.skillMeta === "object") s.skillMeta = d.skillMeta;
    if (d.itemMeta && typeof d.itemMeta === "object") s.itemMeta = d.itemMeta;
    if (d.ring && typeof d.ring === "object") {
      s.ring = {
        items: Array.isArray(d.ring.items) ? d.ring.items : [],
        skills: Array.isArray(d.ring.skills) ? d.ring.skills.map(String) : []
      };
    }
    if (Array.isArray(d.party)) s.partyIds = [];
    if (Array.isArray(d.aiManagedIds)) s.aiManagedIds = d.aiManagedIds.map(String);
    if (d.cardUpdates && typeof d.cardUpdates === "object") s.cardUpdates = d.cardUpdates;
    if (Array.isArray(d.npcCards)) s.npcCards = d.npcCards;
    if (d.bagMeta && typeof d.bagMeta === "object") s.bagMeta = d.bagMeta;
    if (Array.isArray(d.bagOrder)) s.bagOrder = d.bagOrder.map(String);
    if (d.card && typeof d.card === "object") {
      const cur = s.playerCard || {};
      const next = { ...cur };
      if (Array.isArray(d.card.items)) next.items = d.card.items.map((x) => x);
      if (typeof d.card.money === "number") next.money = d.card.money;
      if (typeof d.card.level === "number") next.level = d.card.level;
      if (typeof d.card.exp === "number") next.exp = d.card.exp;
      if (typeof d.card.hp === "number") next.hp = d.card.hp;
      if (typeof d.card.mp === "number") next.mp = d.card.mp;
      if (Array.isArray(d.card.skills)) next.skills = d.card.skills.map((x) => x);
      s.playerCard = next;
    }
    if (Array.isArray(d.skillOrder)) s.skillOrder = d.skillOrder.map(String).filter(Boolean);
    if (Array.isArray(d.shop) && d.shop.length) s.shopGoods = d.shop;
    if (str(d.level)) s.levelName = str(d.level, "");
    if (d.parked && typeof d.parked === "object") s.parked = d.parked;
    if (Array.isArray(d.spriteGallery)) {
      s.spriteGallery = d.spriteGallery.filter((g) => g && typeof g.image === "string" && g.image).map((g) => ({
        id: str(g.id, `sp_${Math.random().toString(36).slice(2, 8)}`),
        image: String(g.image),
        prompt: str(g.prompt, ""),
        refCount: Math.round(num2(g.refCount, 0)),
        source: str(g.source, "ai") === "upload" ? "upload" : "ai",
        createdAt: Math.round(num2(g.createdAt, Date.now()))
      }));
    }
    if (d.spriteBinds && typeof d.spriteBinds === "object") {
      const binds = {};
      for (const [k, v] of Object.entries(d.spriteBinds)) {
        if (!k) continue;
        if (typeof v === "string" && v) {
          binds[String(k)] = { image: v, source: /^data:/i.test(v) ? "upload" : "preset" };
        } else if (v && typeof v === "object") {
          const img = str(v.image, "");
          if (!img) continue;
          binds[String(k)] = {
            image: img,
            prompt: str(v.prompt, ""),
            source: str(v.source, "preset"),
            createdAt: Math.round(num2(v.createdAt, Date.now()))
          };
        }
      }
      s.spriteBinds = binds;
    }
    await migrateSpriteAssetsInline(context?.tsApi?.pluginData, s);
    if (Array.isArray(d.questBoard)) {
      s.questBoard = d.questBoard.map((x, i) => normalizeQuestDef(x, i)).filter(Boolean);
    }
    if (d.quests && typeof d.quests === "object") {
      const q = {};
      for (const [k, v] of Object.entries(d.quests)) {
        if (!v || typeof v !== "object") continue;
        const st2 = str(v.status, "active");
        q[String(k)] = {
          id: String(k),
          status: ["active", "done", "turned", "failed"].includes(st2) ? st2 : "active",
          kill: v.kill && typeof v.kill === "object" ? v.kill : {},
          gather: v.gather && typeof v.gather === "object" ? v.gather : {},
          talked: v.talked && typeof v.talked === "object" ? v.talked : {},
          arrived: v.arrived === true,
          cargoId: str(v.cargoId, ""),
          acceptedTick: Math.round(num2(v.acceptedTick, 0)),
          acceptedMap: str(v.acceptedMap, ""),
          turnedTick: Math.round(num2(v.turnedTick, 0)),
          failReason: ["timeout", "cargo"].includes(str(v.failReason)) ? str(v.failReason) : void 0
        };
      }
      s.quests = q;
    }
    if (!s.quests || typeof s.quests !== "object") s.quests = {};
    if (d.chainState && typeof d.chainState === "object") {
      s.chainState = d.chainState;
    }
    if (!s.chainState || typeof s.chainState !== "object") s.chainState = {};
    try {
      const rd = await api.get(AI_STORY_ROLES_KEY);
      if (rd && Array.isArray(rd.roles)) {
        const m = {};
        for (const r of rd.roles) {
          const k = String(r?.id || r?.name || "");
          const nm = String(r?.name || "");
          if (!k && !nm) continue;
          const rec = {
            x: num2(r.x, 0),
            y: num2(r.y, 0),
            mapName: str(r.mapName, ""),
            name: nm || k
          };
          if (k) m[k] = rec;
          if (nm) m["name:" + nm] = rec;
        }
        s._savedRolePos = m;
        if (!s.levelName && str(rd.level)) s.levelName = str(rd.level, "");
      }
    } catch {
    }
  } catch {
  }
}
function savedRolePos(s, r) {
  const m = s?._savedRolePos;
  if (!m || typeof m !== "object" || !r) return null;
  return m[String(r.id || "")] || m["name:" + String(r.name || "")] || null;
}
async function refreshShop(context, s, forceAgent = false) {
  const notes = [];
  const builtin = BUILTIN_SHOP_GOODS.map((g) => ({ ...g }));
  let story = [];
  const run = context?.tsApi?.agent?.run;
  if (run) {
    try {
      console.log("[商城] 调用 field-survival-shop-gener agent, context.tsApi.agent.run 存在:", typeof run);
      const r = await withTimeout(
        pluginAgentRun(context, "field-survival-shop-gener", {
          storyDigest: buildStoryDigest(context),
          worldBookDigest: str(context?.worldBookDigest, ""),
          playerCard: s.playerCard || {},
          systemPrompt: PROMPT_FIELD_SURVIVAL_SHOP_GENER
        }),
        2e4,
        "shop agent timeout"
      );
      console.log("[商城] agent 返回原始数据:", JSON.stringify(r).slice(0, 300));
      const goods = r?.output?.goods;
      if (Array.isArray(goods) && goods.length > 0) {
        story = goods.slice(0, 14).map((g, i) => {
          const rawName = str(g?.name, `物资${i + 1}`).slice(0, 20);
          const kind = KIND_LIST.indexOf(String(g?.kind)) >= 0 ? String(g.kind) : guessKind(rawName);
          return {
            id: `s_${i}_${rawName}`,
            name: rawName,
            price: Math.max(1, Math.round(num2(g?.price, 50))),
            kind,
            rarity: normRarity(g?.rarity),
            heal: Math.max(0, Math.round(num2(g?.heal, defaultHeal(rawName, kind)))),
            desc: str(g?.desc, "").slice(0, 60),
            from: "story"
          };
        });
        console.log("[商城] agent 故事物资生成成功，共", story.length, "件:", story.map((x) => x.name).join(", "));
      } else {
        const errMsg = r?.error ? String(r.error).slice(0, 60) : goods ? "agent 返回空数组" : "agent 未返回 goods 字段";
        console.log("[商城] agent 返回异常:", errMsg);
        notes.push(errMsg);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 80) : String(err).slice(0, 80);
      console.error("[商城] agent 调用异常:", msg);
      notes.push(msg);
    }
  } else {
    console.warn("[商城] context.tsApi.agent.run 不存在，商城 agent 不可用，降级为内置物资");
  }
  s.shopGoods = [...story, ...builtin];
  s.shopSource = story.length ? "agent" : "builtin";
  if (notes.length) pushEvent(s, `商城生成降级：${notes[0]}`);
  return notes;
}
function normalizeShopGoodParam(v) {
  if (!v || typeof v !== "object") return null;
  const name = str(v.name).trim().slice(0, 40);
  const price = Math.round(num2(v.price, 0));
  if (!name || !(price > 0)) return null;
  const kind = KIND_LIST.indexOf(str(v.kind)) >= 0 ? str(v.kind) : guessKind(name);
  return {
    id: str(v.id) || `story_${name}`,
    name,
    price,
    kind,
    rarity: normRarity(v.rarity),
    heal: Math.max(0, Math.round(num2(v.heal, defaultHeal(name, kind)))),
    desc: str(v.desc).slice(0, 120),
    from: str(v.from) || "story",
    cat: str(v.cat) || void 0
  };
}
function isPlayerRole(cand, playerRole) {
  const cid = str(cand?.id);
  const cname = str(cand?.name);
  const pid = str(playerRole?.id);
  const pname = str(playerRole?.name);
  if (pid && cid && cid === pid) return true;
  if (pname && cname && cname === pname) return true;
  return false;
}
function normalizeQuickbarLegacy(s) {
  const items = Array.isArray(s.items) ? s.items : [];
  const skills = Array.isArray(s.skills) ? s.skills : [];
  const card = s.playerCard || {};
  const badItem = items.some((it) => /^(物品\d+|备用物\d+)$/.test(String(it?.name || "")));
  const names = new Set(skills.map((k) => String(k?.name || "")));
  const badSkill = skills.some((k) => {
    const n = String(k?.name || "");
    if (/^(技能\d+|备用技\d+)$/.test(n)) return true;
    const m = n.match(/^(.+?)(\d+)$/);
    return !!m && names.has(m[1]);
  });
  if (!badItem && !badSkill) return;
  if (badItem && Array.isArray(card.items)) s.items = buildItems(card, QUICKBAR_PAGE_SIZE, s.itemMeta);
  if (badSkill && Array.isArray(card.skills)) s.skills = buildSkills(card, QUICKBAR_PAGE_SIZE, s.skillMeta);
  clampQuickbarPages(s);
}
var lastPluginContext;
function ctxRef() {
  return lastPluginContext;
}
async function handle_action(action, params, state, context) {
  lastPluginContext = context;
  const s = state && Object.keys(state).length > 0 && (state.version === 2 || state.version === 3 || state.version === 4) ? state : emptyState(context);
  if (!Array.isArray(s.entities)) s.entities = [];
  if (!Array.isArray(s.roles)) s.roles = [];
  if (!Array.isArray(s.items)) s.items = [];
  if (!Array.isArray(s.skills)) s.skills = [];
  if (!Array.isArray(s.spriteGallery)) s.spriteGallery = [];
  const okResp = (msg) => ({ code: 0, message: "ok", state: s, response: msg });
  normalizeQuickbarLegacy(s);
  switch (action) {
    case "ai_generate_segment_img": {
      const segKey = String(params?.seg ?? 0);
      const prompt = str(params?.prompt, "");
      const refImages = Array.isArray(params?.refImages) ? params.refImages.map(String) : [];
      if (!prompt) {
        return { code: 400, message: "prompt required", state: s, response: "缺少生图 prompt" };
      }
      const r = await generateSegmentImageAI(context, prompt, refImages);
      if (!r.ok) {
        s.convoySegImg = { seg: segKey, status: "failed", error: r.error, at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段生图失败：${r.error}` };
      }
      try {
        const api = context?.tsApi?.pluginData;
        if (api?.set) {
          await api.set(`convoy_img:${segKey}`, { dataUrl: r.image, prompt, at: Date.now() });
          s.convoySegImg = { seg: segKey, status: "done", ref: `convoy_img:${segKey}`, at: Date.now() };
        } else {
          s.convoySegImg = { seg: segKey, status: "done", dataUrl: r.image, at: Date.now() };
        }
      } catch (e) {
        s.convoySegImg = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段图片落库失败：${String(e?.message || e)}` };
      }
      return { code: 0, message: "ok", state: s, response: `路段 #${segKey} 背景图已生成` };
    }
    case "ai_generate_segment_terrain": {
      const segKey = String(params?.seg ?? "");
      const width = Number(params?.width || 0);
      const spec = params?.spec && typeof params.spec === "object" ? params.spec : {};
      const terrainRef = params?.terrainRef && typeof params.terrainRef === "object" ? params.terrainRef : null;
      if (!segKey || !width || !terrainRef) {
        return { code: 400, message: "params required", state: s, response: "缺少 seg/width/terrainRef" };
      }
      s.convoyTerrain = { seg: segKey, status: "pending", at: Date.now() };
      const meta = {
        seg: segKey,
        type: str(spec.type, ""),
        weather: str(spec.weather, ""),
        time: str(spec.time, ""),
        risk: str(spec.risk, ""),
        encounter: str(spec.encounter, ""),
        narration: str(spec.narration, "").slice(0, 300),
        enemies: Array.isArray(spec.enemies) ? spec.enemies : [],
        chests: Array.isArray(spec.chests) ? spec.chests : [],
        seed: Number(spec.seed || 0)
      };
      const r = await generateSegmentTerrainAI(context, meta, terrainRef, width, 20, segKey);
      if (!r.ok) {
        s.convoyTerrain = { seg: segKey, status: "failed", error: r.error, at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段地形生成失败（用确定性拼装兜底）：${r.error}` };
      }
      try {
        const api = context?.tsApi?.pluginData;
        if (api?.set) {
          await api.set(`convoy_terrain:${segKey}`, { layers: r.layers, width, height: 20, at: Date.now() });
          s.convoyTerrain = {
            seg: segKey,
            status: "done",
            ref: `convoy_terrain:${segKey}`,
            blockedCells: r.blocked,
            layout: r.layout,
            anchors: r.anchors,
            tilesetB: r.tilesetB,
            note: r.note,
            at: Date.now()
          };
        } else {
          s.convoyTerrain = {
            seg: segKey,
            status: "done",
            layers: r.layers,
            blockedCells: r.blocked,
            layout: r.layout,
            anchors: r.anchors,
            tilesetB: r.tilesetB,
            note: r.note,
            at: Date.now()
          };
        }
      } catch (e) {
        s.convoyTerrain = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段地形落库失败：${String(e?.message || e)}` };
      }
      return { code: 0, message: "ok", state: s, response: `路段 #${segKey} 地形已由 agent 生成` };
    }
    case "ai_generate_segment_proto": {
      const segKey = String(params?.seg ?? "");
      if (!segKey) return okResp("原型生图失败：缺 seg");
      const spec = params?.spec && typeof params.spec === "object" ? params.spec : {};
      const tRef = params?.terrainRef && typeof params.terrainRef === "object" ? params.terrainRef : {};
      s.convoySegmentProto = { seg: segKey, status: "pending", at: Date.now() };
      void (async () => {
        try {
          const prompt = `${String(tRef?.desc || spec?.type || "末世公路场景")}｜${String(spec?.weather || "")}｜${String(spec?.time || "")}。${String(spec?.narration || tRef?.desc || "")}`;
          const img = await generateProtoImageAI(context, prompt);
          if (!img.ok || !img.image) throw new Error(img.error || "原型生图失败");
          const refKey = `convoy_proto_img:${segKey}`;
          await context?.tsApi?.pluginData?.set?.(refKey, img.image);
          s.convoySegmentProto = { seg: segKey, status: "done", ref: refKey, at: Date.now() };
        } catch (e) {
          s.convoySegmentProto = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
        }
      })();
      return okResp(`路段 #${segKey} 原型生图已发起`);
    }
    case "ai_generate_roadsection_info": {
      const segKey = String(params?.seg ?? "");
      const meta = params?.meta && typeof params.meta === "object" ? params.meta : {};
      const forks = Array.isArray(params?.forks) ? params.forks : [];
      if (!segKey) {
        return { code: 400, message: "params required", state: s, response: "缺少 seg" };
      }
      s.convoyInfo = { seg: segKey, status: "pending", at: Date.now() };
      const r = await generateRoadsectionInfoAI(context, meta, forks);
      if (!r.ok) {
        s.convoyInfo = { seg: segKey, status: "failed", error: r.error, at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段信息生成失败（用确定性文案）：${r.error}` };
      }
      try {
        const api = context?.tsApi?.pluginData;
        if (api?.set) {
          await api.set(`convoy_info:${segKey}`, { narration: r.narration, mood: r.mood, weather: r.weather, time: r.time, hints: r.hints, forks: r.forks, at: Date.now() });
          s.convoyInfo = { seg: segKey, status: "done", ref: `convoy_info:${segKey}`, at: Date.now() };
        } else {
          s.convoyInfo = { seg: segKey, status: "done", narration: r.narration, mood: r.mood, weather: r.weather, time: r.time, hints: r.hints, forks: r.forks, at: Date.now() };
        }
      } catch (e) {
        s.convoyInfo = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段信息落库失败：${String(e?.message || e)}` };
      }
      return { code: 0, message: "ok", state: s, response: `路段 #${segKey} 信息已由 agent 生成` };
    }
    case "init":
    case "start_init": {
      const fresh = emptyState(context);
      console.log("[map-diag] start_init");
      await ensureStoryVisualMap(context);
      const _wn = str(context?.worldName, "");
      const _wid = context?.worldId;
      if (_wn) fresh.worldName = _wn;
      if (_wid != null && _wid !== "") fresh.worldId = _wid;
      fresh.roles = Array.isArray(context?.roles) ? context.roles : [];
      return { code: 0, message: "ok", state: fresh, response: "请选择友方 / 观战 / 敌对角色后开始" };
    }
    case "start": {
      const sel = params?.selections || params || {};
      const participants = Array.isArray(sel.participants) ? sel.participants.map(String) : [];
      const spectators = Array.isArray(sel.spectators) ? sel.spectators.map(String) : [];
      const enemies = Array.isArray(sel.enemies) ? sel.enemies.map(String) : [];
      const roles = Array.isArray(context?.roles) ? context.roles : [];
      const byId = (id) => roles.find((r) => String(r.id) === id || String(r.name) === id);
      const playerRole = roles.find((r) => String(r.roleType) === "player") || roles[0];
      s.selections = { participants, spectators, enemies };
      if (!s.convoy || typeof s.convoy !== "object") s.convoy = {};
      s.convoy.party = participants.map((id) => {
        const r = byId(id);
        return { id: String(id), name: r ? String(r.name) : String(id), avatar: "🧍", role: "队友" };
      });
      await restoreSys(context, s);
      s._sysRestored = true;
      if (!s.parked || typeof s.parked !== "object") s.parked = {};
      await ensureQuestDefs(context, s);
      buildQuestView(s);
      await chainCmdPre(context, s);
      await restoreChainState(context, s);
      buildChainView(s);
      const curLv = str(str(params?.levelName) || s.levelName || "", "") || "Mulberry Town";
      s.levelName = curLv;
      s.entities = [];
      s.localMobsEpoch = 0;
      const tiledSpawn = context && context.tiledSpawn || null;
      const px = tiledSpawn && Number.isFinite(tiledSpawn.x) ? tiledSpawn.x : PLAYER_SPAWN.x;
      const py = tiledSpawn && Number.isFinite(tiledSpawn.y) ? tiledSpawn.y : PLAYER_SPAWN.y;
      const startMapName = tiledSpawn && tiledSpawn.mapName || "Mulberry Town";
      const playerEnt = makeEntity(playerRole, "player", px, py, 0);
      playerEnt.mapName = curLv;
      s.entities.push(playerEnt);
      initPlayerFromCard(s, playerRole);
      participants.forEach((id, i) => {
        const r = byId(id);
        if (!r) return;
        if (isPlayerRole(r, playerRole)) return;
        const dp = defaultSpawnPoint(s, i, participants.length);
        const allyEntity = makeEntity(r, "ally", dp.x, dp.y, i);
        const savedPos = savedRolePos(s, r);
        if (savedPos) {
          allyEntity.x = savedPos.x;
          allyEntity.y = savedPos.y;
          allyEntity.mapName = savedPos.mapName || startMapName;
        } else {
          allyEntity.mapName = startMapName;
          if (enemyNav) {
            const free = navNearestFree(enemyNav, dp.x, dp.y, 0.4, 8);
            if (free) {
              allyEntity.x = free.x;
              allyEntity.y = free.y;
            }
          } else {
            allyEntity._needNavFix = true;
          }
        }
        if (allyEntity.mapName !== curLv) {
          const pk = String(allyEntity.mapName);
          (s.parked[pk] = s.parked[pk] || []).push(allyEntity);
        } else {
          s.entities.push(allyEntity);
        }
      });
      const startRegion = nearestWildRegion(PLAYER_SPAWN.x, PLAYER_SPAWN.y);
      enemies.forEach((id, i) => {
        const r = byId(id);
        if (r && isPlayerRole(r, playerRole)) return;
        const at = regionSpawnPoint(s, startRegion);
        const e = r ? makeEntity(r, "enemy", at.x, at.y, i) : makeEntity({ id, name: id }, "enemy", at.x, at.y, i);
        e.regionId = startRegion.id;
        e.homeX = at.x;
        e.homeY = at.y;
        e.aiState = "idle";
        s.entities.push(e);
      });
      spectators.forEach((id) => {
        const r = byId(id);
        if (!r) return;
        const se = { ...makeEntity(r, "spectator", -40, -40 + s.entities.length * 4, 0), alive: true, mapName: startMapName };
        const sp = savedRolePos(s, r);
        if (sp) {
          se.x = sp.x;
          se.y = sp.y;
          se.mapName = sp.mapName || startMapName;
        }
        if (se.mapName !== curLv) {
          s.parked[String(se.mapName)] = s.parked[String(se.mapName)] || [];
          s.parked[String(se.mapName)].push(se);
        } else {
          s.entities.push(se);
        }
      });
      await ensureStoryVisualMap(context, s);
      s.map = await ensureMapData(context);
      s.mapSource = (s.map?.notes || "").includes("fallback") ? "fallback" : "agent";
      if (s.map) {
        s.map.zones = buildZonesForMap("", curLv);
      }
      ensureTown(s);
      initRegions(s);
      WORLD_REGIONS.forEach((r) => {
        if (!r.safe && r.mobs > 0) spawnRegionMobs(s, r, r.mobs);
      });
      if (!s.chests.length) {
        (s.map?.chests || []).forEach((c, i) => {
          s.chests.push({
            ...c,
            id: `chest_map_${i}`,
            x: clampX(num2(c.x, 0)),
            y: clampY(num2(c.y, 0)),
            opened: false
          });
        });
      }
      if (!s.potions.length) {
        (s.map?.potions || []).forEach((p, i) => {
          s.potions.push({
            id: `potion_map_${i}`,
            x: clampX(num2(p.x, 0)),
            y: clampY(num2(p.y, 0)),
            heal: num2(p.heal, 40)
          });
        });
      }
      if (!s.chests.length) {
        ["wood", "ruin", "wild"].forEach((rid, i) => {
          const r = WORLD_REGIONS.find((z) => z.id === rid);
          const at = regionSpawnPoint(s, r);
          s.chests.push({ id: `chest_${rid}_${i}`, x: at.x, y: at.y, opened: false, loot: { exp: 12 + i * 5, money: 10 + i * 4, item: "干粮" } });
        });
      }
      if (!s.potions.length) {
        ["shore", "mine", "marsh"].forEach((rid, i) => {
          const r = WORLD_REGIONS.find((z) => z.id === rid);
          const at = regionSpawnPoint(s, r);
          s.potions.push({ id: `potion_${rid}_${i}`, x: at.x, y: at.y, heal: 24 + i * 6 });
        });
      }
      if (!s._sysRestored) await restoreSys(context, s);
      s.skills = buildSkills(s.playerCard || {}, QUICKBAR_PAGE_SIZE, s.skillMeta);
      s.items = buildItems(s.playerCard || {}, QUICKBAR_PAGE_SIZE, s.itemMeta);
      clampQuickbarPages(s);
      syncCardFromContext(s, context);
      if (str(params?.levelName)) s.levelName = str(params.levelName, s.levelName || "");
      if (!s.levelName) s.levelName = startMapName;
      dedupeRoles(s);
      await persistSys(context, s);
      s._levelAt = s.levelName || startMapName;
      if (s.levelName && s.levelName !== startMapName) {
        const me0 = s.entities.find((e2) => e2.side === "player");
        s.sysRevision = Math.round(num2(s.sysRevision, 0)) + 1;
        issueTeleport(s, {
          mapName: s.levelName,
          x: me0 ? me0.x : 0,
          y: me0 ? me0.y : 0,
          name: s.levelName,
          rev: s.sysRevision
        });
      }
      const finalStartMap = s.levelName || startMapName;
      (s.entities || []).forEach((e) => {
        if (e.side === "enemy") return;
        if (!e.mapName || e.mapName === startMapName) e.mapName = finalStartMap;
      });
      if (!Array.isArray(s.partyIds)) s.partyIds = [];
      ensureNpcCards(s, s.levelName || "");
      if (!s.shopGoods || !s.shopGoods.length) await refreshShop(context, s);
      s.writeback = null;
      s.phase = "playing";
      s.tick = 0;
      const theme = str(s.map?.theme, "野外");
      const narration = str(s.map?.narration, "");
      s.events = [
        narration || `进入「${theme}」：操作你的角色，击杀敌人、开启宝箱、拾取血瓶。`
      ];
      return okResp(`进入「${theme}」`);
    }
    case "tick": {
      if (s.phase !== "playing") return okResp("");
      if (s.screenShake !== void 0 && s.screenShake > 0) {
        s.screenShake -= 1;
        if (s.screenShake === 0) s.screenShakeIntensity = 0;
      }
      if (s.hitStopFrames !== void 0 && s.hitStopFrames > 0) s.hitStopFrames -= 1;
      s.writeback = null;
      clearExpiredTeleport(s);
      s.tick += 1;
      const localBuilt = applyLocalEnemies(s, params?.localEnemies);
      applyEnemyNavPayload(params?.walkGrid);
      fixSpawnWithNav(s);
      if (str(params?.levelName)) {
        const incomingLv = str(params.levelName);
        const ackLv = s._levelAt || "";
        if (s._travelPending) {
          if (incomingLv === s.levelName) s._travelPending = false;
        } else {
          s.levelName = incomingLv;
        }
      }
      syncCardFromContext(s, context);
      applyBagAttributes(s);
      syncPlayerCardStats(s);
      ensureNpcCards(s, s.levelName || "");
      if (s.tick % SYS_PERSIST_EVERY_TICKS === 0) void persistSys(context, s);
      if (s.vehicleRide && params?.driverMoveTo) {
        const dm = params.driverMoveTo;
        if (Number.isFinite(num2(dm?.x, NaN)) && Number.isFinite(num2(dm?.y, NaN))) {
          s.driverMoveTo = { x: num2(dm.x, 0), y: num2(dm.y, 0) };
        }
      }
      step(s, params?.input || params, params?.player);
      if (s.levelName && s.levelName !== s._levelAt) {
        handleLevelChange(s, true);
        s._levelAt = s.levelName;
        ensureNpcCards(s, s.levelName || "");
      }
      syncQuestArriveAuto(s);
      checkQuestTimeouts(s);
      buildQuestView(s);
      if (Array.isArray(s.chainBoard) && s.chainBoard.length) buildChainView(s);
      if (localBuilt > 0) {
        const hostileBuilt = s.entities.filter((e) => e.side === "enemy" && isLocalEnemyId(e.id)).length;
        const _lb = s._lastLocalBuilt ?? -1;
        const _le = num2(s.localMobsEpoch, 0);
        const _lpe = s._lastLocalEpoch ?? -1;
        if (hostileBuilt > 0 && (_lb !== localBuilt || _lpe !== _le)) {
          s._lastLocalBuilt = localBuilt;
          s._lastLocalEpoch = _le;
          pushEvent(s, `当前关卡敌怪已接入宿主 AI（${hostileBuilt} 只）`);
        } else if (_lb !== localBuilt || _lpe !== _le) {
          s._lastLocalBuilt = localBuilt;
          s._lastLocalEpoch = _le;
        }
      }
      return okResp("");
    }
    case "skill": {
      if (s.phase !== "playing") return okResp("");
      s.axeMode = false;
      const idx = num2(params?.index, 0);
      const slotIdx = s.skillPage * QUICKBAR_PAGE_SIZE + idx;
      const skill = s.skills[slotIdx];
      const player = s.entities.find((e) => e.side === "player");
      if (!skill || skill.empty || !skill.name || !player || !player.alive) return okResp("");
      if (skill.cdLeft > 0) return okResp(`${skill.name} 冷却中`);
      const castRef = params?.player && Number.isFinite(num2(params.player.x, NaN)) && Number.isFinite(num2(params.player.y, NaN)) ? { x: num2(params.player.x, player.x), y: num2(params.player.y, player.y) } : player;
      const skillShape = attackShapeOf(skill);
      const skillRange = attackRangeOf(skill);
      const skillFacing = resolveCastFacing(params, castRef, player.facing, null);
      const targets = s.entities.filter((e) => e.side === "enemy" && e.alive && !e.deathMs && inAttackRange(skillShape, castRef.x, castRef.y, skillFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, skillRange));
      skill.cdLeft = skill.cd;
      player.actionBobMs = 300;
      floater(s, skill.name, player.x, player.y - 1.7);
      pushRangeIndicator(s, {
        shape: skillShape,
        x: castRef.x,
        y: castRef.y,
        radius: skillRange,
        facing: skillFacing,
        halfAngleDeg: CONE_HALF_ANGLE_DEG,
        icon: effectIcon(skill.effects_type)
      });
      const fx = skillFxKind(skill);
      if (fx === "heal") {
        pushVfx(s, { kind: "heal_ring", entityId: player.id, x: player.x, y: player.y, life: 18, total: 18, color: effectColor(skill.effects_type, "#7CFFB2"), icon: effectIcon(skill.effects_type), size: 1 });
      } else if (fx === "buff") {
        pushVfx(s, { kind: "buff_ring", entityId: player.id, x: player.x, y: player.y, life: 30, total: 30, color: effectColor(skill.effects_type, "#9CCFFF"), icon: effectIcon(skill.effects_type), size: 1 });
        applyBuff(s, player, { name: skill.name, icon: effectIcon(skill.effects_type) });
      } else if (fx === "ranged") {
        const t0 = targets[0];
        pushVfx(s, {
          kind: "fireball",
          entityId: player.id,
          targetEntityId: t0?.id,
          x: player.x,
          y: player.y,
          targetX: t0?.x ?? player.x,
          targetY: t0?.y ?? player.y,
          facing: player.facing,
          life: 16,
          total: 16,
          color: effectColor(skill.effects_type, "#ff6a00"),
          icon: effectIcon(skill.effects_type),
          size: 1
        });
      } else {
        pushVfx(s, { kind: "slash_arc", entityId: player.id, x: player.x, y: player.y, facing: player.facing, life: 12, total: 12, color: effectColor(skill.effects_type, "#fff"), icon: effectIcon(skill.effects_type), size: 1.6 });
      }
      targets.slice(0, 3).forEach((t) => (
        // ★ V2：致伤来源 = 该技能（头顶徽章圈内显示技能的 effects_type 图标）
        damage2(s, t, skill.power, player, { icon: effectIcon(skill.effects_type), label: skill.name })
      ));
      pushEvent(s, targets.length ? `施放 ${skill.name}，命中 ${Math.min(3, targets.length)} 个目标` : `施放 ${skill.name}`);
      return okResp(targets.length ? `${skill.name}` : `${skill.name}（空放）`);
    }
    case "goto_enemy": {
      if (s.phase !== "playing") return okResp("");
      const targetId = str(params?.targetId, "");
      const skillIdx = num2(params?.skillIdx, 0);
      const target = s.entities.find((e) => e.id === targetId && e.alive !== false);
      if (!target) return okResp("目标已消失");
      s.autoApproach = { targetId, skillIdx, phase: "moving" };
      return okResp(`正在接近 ${target.name}…`);
    }
    case "attack": {
      if (s.phase !== "playing") return okResp("");
      const player = s.entities.find((e) => e.side === "player");
      if (!player || !player.alive) return okResp("");
      const enemies = s.entities.filter((e) => (e.side === "enemy" || e.trainingDummy === true) && e.alive !== false);
      const atkRef = params?.player && Number.isFinite(num2(params.player.x, NaN)) && Number.isFinite(num2(params.player.y, NaN)) ? { x: num2(params.player.x, player.x), y: num2(params.player.y, player.y) } : player;
      const mainItem0 = mergeBag(itemsFromCard(s.playerCard || {}), s.bagMeta, s.bagOrder, s.itemMeta).find((x) => (x.type || "") === "atk");
      const atkShape = attackShapeOf(mainItem0);
      const atkRange = attackRangeOf(mainItem0);
      const atkFacing = resolveCastFacing(params, atkRef, player.facing, null);
      const inRange = enemies.filter((e) => !e.deathMs && inAttackRange(atkShape, atkRef.x, atkRef.y, atkFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, atkRange));
      if (!inRange.length) {
        const wantId0 = str(params?.targetId);
        if (wantId0) {
          const anywhere0 = enemies.find((e) => e.id === wantId0 && !e.deathMs);
          return okResp(anywhere0 ? `目标 ${anywhere0.name}（${wantId0}）距离超过攻击范围（>${atkRange}m），请先靠近再攻击` : `目标 ${wantId0} 不存在或已死亡（可用 query_state 查看当前存活敌人）`);
        }
        return okResp("附近没有敌人");
      }
      const wantId = str(params?.targetId);
      let target = inRange.reduce((best, e) => !best || dist(atkRef, e) < dist(atkRef, best) ? e : best, inRange[0]);
      if (wantId) {
        const wanted = inRange.find((e) => e.id === wantId);
        if (!wanted) {
          const anywhere = enemies.find((e) => e.id === wantId && !e.deathMs);
          return okResp(anywhere ? `目标 ${anywhere.name}（${wantId}）距离超过攻击范围（>${atkRange}m），请先靠近再攻击` : `目标 ${wantId} 不存在或已死亡（可用 query_state 查看当前存活敌人）`);
        }
        target = wanted;
      }
      const rideV = s.vehicleRide;
      const vehAtkEnt = rideV?.vehicleId ? s.entities.find((e) => e.id === `veh_${rideV.vehicleId}` && e.alive !== false) || null : null;
      const atkBase = vehAtkEnt ? num2(vehAtkEnt.atk, player.atk) : player.atk;
      const dmg = Math.max(1, Math.round(atkBase * 0.6));
      player.actionBobMs = 200;
      floater(s, vehAtkEnt ? str(params?.skillName || "载具攻击") : "普攻", player.x, player.y - 1.7);
      pushRangeIndicator(s, {
        shape: atkShape,
        x: atkRef.x,
        y: atkRef.y,
        radius: atkRange,
        facing: atkFacing,
        halfAngleDeg: CONE_HALF_ANGLE_DEG,
        icon: effectIcon(mainItem0?.effects_type)
      });
      const mainItem = mainItem0;
      pushVfx(s, { kind: "slash_arc", entityId: player.id, x: player.x, y: player.y, facing: player.facing, life: 12, total: 12, color: effectColor(mainItem?.effects_type, "#fff"), size: 1.2 });
      damage2(s, target, dmg, player, { icon: effectIcon(mainItem?.effects_type), label: "普攻" });
      pushEvent(s, `普攻命中 ${target.name}，伤害 ${dmg}`);
      return okResp(`普攻 → ${target.name} -${dmg}`);
    }
    case "item": {
      if (s.phase !== "playing") return okResp("");
      const idx = num2(params?.index, 0);
      const slotIdx = s.itemPage * QUICKBAR_PAGE_SIZE + idx;
      const item = s.items[slotIdx];
      if (!item || item.empty || !item.name || item.count <= 0) return okResp("");
      return okResp(useBagItem(s, item.name));
    }
    case "sys": {
      const levels = Array.isArray(params?.levels) ? params.levels.map(String).filter(Boolean) : [];
      const displayNames = Array.isArray(params?.displayNames) ? params.displayNames.map(String) : [];
      if (levels.length) {
        s.mapNodes = levels.map((n, i) => ({
          name: n,
          display: displayNames[i] || n,
          x: 160 + i % 4 * 260,
          y: 140 + Math.floor(i / 4) * 200
        }));
      }
      if (str(params?.levelName)) s.levelName = str(params.levelName, s.levelName || "");
      if (!s.ring) s.ring = { items: [], skills: [] };
      if (!Array.isArray(s.partyIds)) s.partyIds = [];
      if (!s.shopGoods || !s.shopGoods.length) await refreshShop(context, s);
      ensureNpcCards(s, s.levelName || "");
      await persistSys(context, s);
      return okResp("");
    }
    case "sys_sell": {
      const name = str(params?.name);
      const ask = Math.max(1, Math.round(num2(params?.count, 1)));
      const card = s.playerCard || {};
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder);
      const it = bag.find((x) => x.name === name);
      if (!it) return okResp(`背包里没有「${name}」`);
      const sold = Math.min(ask, it.count);
      const gain = sellPrice(it) * sold;
      const nextBag = bag.map((x) => x.name === name ? { ...x, count: x.count - sold } : x).filter((x) => x.count > 0);
      patchCard(s, { items: serializeBag(nextBag, card.items), money: Math.round(num2(card.money, 0)) + gain });
      pushEvent(s, `卖出 ${name}×${sold}，获得 ${gain} 金钱`);
      const me = playerEntity(s);
      if (me) floater(s, `+${gain} 金`, me.x, me.y - 1.5);
      await persistSys(context, s);
      return okResp(`卖出 ${name}×${sold}（+${gain} 金）`);
    }
    case "sys_use_item": {
      const name = str(params?.name);
      const msg = useBagItem(s, name);
      let tail = "";
      if (s._pendingCoreGrant) {
        s._pendingCoreGrant = false;
        tail = await grantCoreSkill(s, context);
      }
      await persistSys(context, s);
      return okResp(msg + tail);
    }
    case "sys_skill_pool": {
      const pool = Array.isArray(params?.pool) ? params.pool.map((x) => cleanSkillName(x).slice(0, 12)).filter(Boolean) : [];
      s.skillPool = pool;
      const metaIn = params?.meta && typeof params.meta === "object" ? params.meta : null;
      if (metaIn) {
        s.skillMeta = { ...s.skillMeta || {} };
        Object.keys(metaIn).forEach((k) => {
          const nm = cleanSkillName(k).slice(0, 12);
          if (!nm) return;
          const m = metaIn[k] || {};
          s.skillMeta[skillKey(nm)] = {
            power: Math.max(0, Math.round(num2(m.power, 12))),
            cost: Math.max(0, Math.round(num2(m.cost, 0))),
            cd: Math.max(1, Math.round(num2(m.cd, 24))),
            type: ["atk", "heal", "buff"].includes(String(m.type)) ? String(m.type) : inferSkillType(nm).type,
            range: String(m.range) === "ranged" ? "ranged" : inferSkillType(nm).range,
            lv: Math.max(1, Math.round(num2(m.lv, 1))),
            buff_type: BUFF_TYPES.includes(String(m.buff_type)) ? String(m.buff_type) : "",
            effects_type: typeof m.effects_type === "string" ? m.effects_type : ""
          };
        });
        s.skills = buildSkills(s.playerCard || {}, QUICKBAR_PAGE_SIZE, s.skillMeta);
        clampQuickbarPages(s);
      }
      await persistSys(context, s);
      return okResp(`技能池已更新（${pool.length} 项）：${pool.slice(0, 8).join("、")}`);
    }
    case "sys_quest_pool": {
      const arr = Array.isArray(params?.defs) ? params.defs : Array.isArray(params?.quests) ? params.quests : Array.isArray(params) ? params : [];
      const defs = arr.map((x, i) => normalizeQuestDef(x, i)).filter(Boolean);
      if (!defs.length) return okResp("任务池为空（未提供 defs）");
      const mode = str(params?.mode, "merge");
      if (mode === "replace") s.questBoard = defs;
      else {
        const map = new Map(questList(s).map((q) => [String(q.id), q]));
        defs.forEach((d) => map.set(String(d.id), d));
        s.questBoard = Array.from(map.values());
      }
      buildQuestView(s);
      await persistSys(context, s);
      return okResp(`任务板已更新（${s.questBoard.length} 条，本次 ${defs.length} 条）`);
    }
    case "sys_quest_board": {
      if (!Array.isArray(s.questBoard) || !s.questBoard.length) {
        const n = await ensureQuestDefs(context, s);
        if (n > 0) pushEvent(s, `任务板载入 ${n} 条委托`);
      }
      syncQuestArriveAuto(s);
      buildQuestView(s);
      const v = s.questView || { available: [], active: [], done: [], turned: [] };
      return okResp(`任务板：可接 ${v.available.length} · 进行中 ${v.active.length} · 待交 ${v.done.length}`);
    }
    case "sys_quest_accept": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      if (!s.quests || typeof s.quests !== "object") s.quests = {};
      const existing = s.quests[String(def.id)];
      if (existing && existing.status === "active") return okResp(`「${def.title}」已经在进行中`);
      if (existing && existing.status === "done") return okResp(`「${def.title}」已完成，去交任务`);
      if (existing && existing.status === "turned" && !def.repeat) return okResp(`「${def.title}」已经交过了`);
      const prevCargo = existing?.cargoId;
      if (prevCargo) removeQuestCargo(s, existing);
      s.quests[String(def.id)] = {
        id: String(def.id),
        status: "active",
        kill: {},
        gather: {},
        talked: {},
        arrived: false,
        cargoId: "",
        acceptedTick: s.tick,
        acceptedMap: str(s.levelName)
      };
      if (def.type === "escort" || def.cargo) spawnQuestCargo(s, def, ensureProg(s, def.id));
      if (def.flags?.accept) await setPlayerFlag(context, def.flags.accept, true);
      buildQuestView(s);
      await persistSys(context, s);
      return okResp(`已接取「${def.title}」${def.cargo ? "（货物已交给你，别弄丢了）" : ""}`);
    }
    case "sys_quest_turnin": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || p.status === "turned") return okResp(`「${def.title}」已经交过了`);
      if (p.status !== "done") {
        const why = p.status === "failed" ? str(p.failReason) === "timeout" ? "限时已过，请放弃后重接" : "护送失败，请放弃后重接" : "目标未达成";
        return okResp(`「${def.title}」还没完成（${why}）`);
      }
      if (Array.isArray(def.consume) && def.consume.length) {
        for (const c of def.consume) {
          if (!str(c.name)) continue;
          removeBagItemFromCard(s, str(c.name), Math.max(1, Math.round(num2(c.count, 1))));
        }
      } else {
        for (const o of def.objectives || []) {
          if (o.kind !== "gather" || !str(o.target)) continue;
          removeMatchedGatherFromCard(s, str(o.target), objNeed(o));
        }
      }
      const exp = Math.round(num2(def.reward?.exp, 0));
      const money = Math.round(num2(def.reward?.money, 0));
      if (exp > 0) gainPlayerExp(s, exp);
      if (money > 0) s.money += money;
      const got = [];
      for (const it of def.reward?.items || []) {
        if (!str(it.name)) continue;
        addBagItemToCard(s, str(it.name), Math.max(1, Math.round(num2(it.count, 1))));
        got.push(`${it.name}×${Math.max(1, Math.round(num2(it.count, 1)))}`);
      }
      removeQuestCargo(s, p);
      p.status = "turned";
      p.turnedTick = s.tick;
      p.cargoId = "";
      if (def.flags?.done) await setPlayerFlag(context, def.flags.done, true);
      const rw = [exp > 0 ? `${exp}exp` : "", money > 0 ? `${money}金` : "", got.join("、")].filter(Boolean).join("、");
      s.questNotice = `「${def.title}」已交，奖励：${rw || "无"}`;
      pushEvent(s, `交还任务：${def.title}（${rw || "无奖励"}）`);
      buildQuestView(s);
      await persistSys(context, s);
      return okResp(`「${def.title}」已交付，获得 ${rw || "无奖励"}`);
    }
    case "sys_quest_recover_cargo": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || p.status !== "active" && p.status !== "failed") {
        return okResp(`「${def.title}」不在进行中，无法找回货物`);
      }
      const alive = (s.entities || []).find(
        (e) => String(e.id) === String(p.cargoId) && e.alive !== false
      );
      if (alive && p.cargoId) return okResp("货物还在，不用找回");
      const wasFailedByCargo = p.status === "failed" && str(p.failReason) === "cargo";
      spawnQuestCargo(s, def, p);
      if (wasFailedByCargo) {
        p.status = "active";
        p.failReason = "";
        p.acceptedTick = Math.round(num2(s.tick, 0));
      }
      refreshQuestStatus(s, def);
      buildQuestView(s);
      await persistSys(context, s);
      pushEvent(s, `找回货物：${def.title}`);
      return okResp(
        wasFailedByCargo ? `货物已找回（「${def.title}」重新开始，箱子就在你身边）` : `货物已找回（${def.title}），就在你身边`
      );
    }
    case "sys_quest_abandon": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || p.status === "turned") return okResp(`「${def.title}」无需放弃`);
      removeQuestCargo(s, p);
      delete (s.quests || {})[String(def.id)];
      buildQuestView(s);
      await persistSys(context, s);
      return okResp(`已放弃「${def.title}」${def.repeat ? "（可重新接取）" : ""}`);
    }
    case "sys_quest_arrive": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || p.status !== "active") return okResp(`「${def.title}」不在进行中`);
      const chk = questArriveOk(s, def);
      if (!chk.ok) return okResp(chk.msg || "还没到目的地");
      p.arrived = true;
      refreshQuestStatus(s, def);
      buildQuestView(s);
      await persistSys(context, s);
      const done = (s.quests || {})[String(def.id)]?.status === "done";
      return okResp(done ? `已到达目的地，「${def.title}」可以交了` : `已记录到达（${def.title}）`);
    }
    case "sys_quest_talk": {
      const tuid = str(params?.uid).trim();
      const tnm = str(params?.name ?? params?.npcName).trim();
      if (!tuid && !tnm) return okResp("缺少对话目标");
      noteQuestTalk(s, tuid, tnm);
      buildQuestView(s);
      await persistSys(context, s);
      return okResp("已记录对话");
    }
    case "sys_quest_ask": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const q = str(params?.question ?? params?.text).trim();
      s._questAsking = true;
      const ans = await askQuestByAI(s, context, def, q);
      s._questAsking = false;
      s.questAiText = ans;
      return okResp(ans);
    }
    case "sys_quest_generate": {
      const n = Math.round(num2(params?.n, num2(params?.count, 3)));
      const added = await generateQuestsByAI(s, context, n);
      buildQuestView(s);
      await persistSys(context, s);
      return okResp(added > 0 ? `任务板新增 ${added} 条委托` : "AI 没能生成新委托（可稍后再试）");
    }
    case "sys_chain_pool": {
      const arr = Array.isArray(params?.chains) ? params.chains : [];
      const defs = arr.map((x) => normalizeChainDef(x)).filter(Boolean);
      if (!defs.length) return okResp("链池为空（未提供 chains）");
      const map = new Map((Array.isArray(s.chainBoard) ? s.chainBoard : []).map((c) => [c.id, c]));
      defs.forEach((d) => map.set(d.id, d));
      s.chainBoard = Array.from(map.values());
      buildChainView(s);
      await persistSys(context, s);
      return okResp(`链池已更新（共 ${s.chainBoard.length} 条，本次 ${defs.length} 条）`);
    }
    case "sys_chain_board": {
      await chainCmdPre(context, s);
      await restoreChainState(context, s);
      buildChainView(s);
      const v = s.chainView;
      if (!v || !v.chains.length) return okResp("主线页：本故事没有配置任务链");
      const running = v.chains.filter((c) => c.status === "running" || c.status === "awaiting_choice").length;
      return okResp(`主线：进行中 ${running} · 已完成 ${v.mainDone}/${v.mainTotal} · 支线 ${v.sideDone}/${v.sideTotal}`);
    }
    case "sys_chain_start": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      if (st.status === "locked" && !chainUnlocked(s, def)) {
        const need = (def.lockedBy || []).filter((c) => chainStates(s)[String(c)]?.status !== "completed").map((c) => chainById(s, c)?.title || c).join("、");
        return okResp(`「${def.title}」还未解锁（先完成：${need || "前置主线"}）`);
      }
      if (st.status === "completed") return okResp(`「${def.title}」已完成`);
      if (st.status === "failed") return okResp(`「${def.title}」已失败，请先在主线页「从头再来」`);
      let firstOpen = def.nodes.find((n) => st.nodes[n.id]?.status === "selectable");
      if (!firstOpen) {
        const ch = chainAwaitChoice(def, st);
        if (ch) return okResp(`「${def.title}」正等你选择下一步，去任务板「主线」页选一条分支。`);
        firstOpen = def.nodes.find((n) => {
          const ns = st.nodes[n.id];
          return ns && ns.status !== "done" && ns.status !== "failed";
        });
      }
      if (!firstOpen) return okResp("这条链没有可接受的节点");
      st.nodes[firstOpen.id].status = "selectable";
      refreshChainStatus(s, def);
      const msg = await chainAcceptNode(context, s, def, firstOpen.id);
      await persistSys(context, s);
      return okResp(msg);
    }
    case "sys_chain_choose": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      const nst = st.nodes[nid];
      if (!nst || nst.status !== "locked") return okResp("这个分支不可选");
      const ch = chainAwaitChoice(def, st);
      if (!ch || !ch.options.includes(nid)) return okResp("这个分支不在当前待抉择列表里");
      nst.status = "selectable";
      refreshChainStatus(s, def);
      const msg = await chainAcceptNode(context, s, def, nid);
      await persistSys(context, s);
      return okResp(msg);
    }
    case "sys_chain_node_accept": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      const nst = st.nodes[nid];
      if (!nst || nst.status !== "selectable") return okResp("这个节点现在不可接");
      const msg = await chainAcceptNode(context, s, def, nid);
      await persistSys(context, s);
      return okResp(msg);
    }
    case "sys_chain_turnin": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const msg = await chainTurninNode(context, s, def, nid);
      buildChainView(s);
      await persistSys(context, s);
      await persistChainState(context, s);
      return okResp(msg);
    }
    case "sys_chain_pause": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      const st = def ? chainStateOf(s, def) : null;
      const nst = st ? st.nodes[nid] : null;
      if (!def || !nst || nst.status !== "active") return okResp("只有进行中的任务能暂停");
      nst.status = "paused";
      const ndef = chainNodeById(def, nid);
      const qid = ndef ? String(ndef.quest.id) : "";
      const p = qid ? (s.quests || {})[qid] : null;
      if (p) p._pausedAtTick = Math.round(num2(s.tick, 0));
      buildChainView(s);
      await persistChainState(context, s);
      await persistSys(context, s);
      pushEvent(s, `主线暂停：${ndef?.quest.title || nid}`);
      return okResp(`已暂停「${ndef?.quest.title || nid}」（进度保留，计时冻结）`);
    }
    case "sys_chain_resume": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      const st = def ? chainStateOf(s, def) : null;
      const nst = st ? st.nodes[nid] : null;
      if (!def || !nst || nst.status !== "paused") return okResp("只有已暂停的任务能继续");
      nst.status = "active";
      const ndef = chainNodeById(def, nid);
      const qid = ndef ? String(ndef.quest.id) : "";
      const p = qid ? (s.quests || {})[qid] : null;
      if (p) {
        const at = Math.round(num2(p._pausedAtTick, 0));
        if (at > 0) {
          p.acceptedTick = Math.round(num2(p.acceptedTick, 0)) + (Math.round(num2(s.tick, 0)) - at);
          p._pausedAtTick = 0;
        }
      }
      buildChainView(s);
      await persistChainState(context, s);
      await persistSys(context, s);
      pushEvent(s, `主线继续：${ndef?.quest.title || nid}`);
      return okResp(`已继续「${ndef?.quest.title || nid}」`);
    }
    case "sys_chain_abandon": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      const nst = st.nodes[nid];
      if (!nst || nst.status !== "active" && nst.status !== "paused") return okResp("只有进行中/已暂停的任务能放弃");
      if (nst.status === "paused") nst.status = "active";
      const msg = chainFailNode(s, def, nid, "abandon");
      buildChainView(s);
      await persistSys(context, s);
      await persistChainState(context, s);
      return okResp(msg);
    }
    case "sys_chain_retry": {
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      if (st.status !== "failed") return okResp("只有失败的主线能重置");
      chainRetryReset(s, def);
      buildChainView(s);
      await persistSys(context, s);
      await persistChainState(context, s);
      pushEvent(s, `主线重置：${def.title}`);
      return okResp(`「${def.title}」已重置，从头开始（已领过的奖励不回收）`);
    }
    case "sys_chain_view": {
      await chainCmdPre(context, s);
      buildChainView(s);
      const v = s.chainView;
      return okResp(v && v.chains.length ? `链视图：${v.chains.length} 条（主线 ${v.mainDone}/${v.mainTotal}）` : "链视图为空");
    }
    case "sys_sprite_generate": {
      const prompt = str(params?.prompt).trim();
      if (!prompt) return okResp("请先填写形象描述（例如：银发黑衣的游侠，背负长弓）");
      const refs = Array.isArray(params?.refImages) ? params.refImages.map(String) : [];
      const programmatic = params?.programmatic === true;
      if (s.spriteGen?.status === "running") return okResp("上一张形象还在生成中，请稍候…");
      s.spriteGen = { status: "running", message: "", at: Date.now() };
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      let r;
      if (programmatic) {
        try {
          r = { ok: true, image: renderSpriteProgrammatically(prompt), matting: "local" };
        } catch (e) {
          r = { ok: false, error: "程序生成失败：" + String(e?.message || e) };
        }
      } else {
        r = await generateSpriteByAI(s, context, prompt, refs);
      }
      if (!r.ok || !r.image) {
        s.spriteGen = { status: "error", message: r.error || "生成失败", at: Date.now() };
        s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
        return okResp("形象生成失败：" + (r.error || "未知错误"));
      }
      const entry = {
        id: `sp_${Math.round(num2(s.tick, 0))}_${Math.random().toString(36).slice(2, 8)}`,
        image: r.image,
        prompt: prompt.slice(0, 200),
        refCount: refs.length,
        source: "ai",
        createdAt: Date.now(),
        matting: r.matting
      };
      if (isBigSpriteDataUrl(r.image)) {
        const api = context?.tsApi?.pluginData;
        if (!await putSpriteAsset(api, entry.id, r.image, { source: "ai", createdAt: entry.createdAt })) {
          s.spriteGen = { status: "error", message: "形象数据保存失败，请重试", at: Date.now() };
          s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
          return okResp("形象数据保存失败，请重试");
        }
        entry.image = spriteRefOf(entry.id);
      }
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      gal.unshift(entry);
      const boundImages = new Set(Object.values(s.spriteBinds || {}).map((v) => v && v.image).filter(Boolean));
      while (gal.length > SPRITE_GALLERY_MAX) {
        let dropAt = -1;
        for (let i = gal.length - 1; i >= 0; i--) {
          if (!boundImages.has(gal[i].image)) {
            dropAt = i;
            break;
          }
        }
        if (dropAt < 0) break;
        const dropEntry = gal[dropAt];
        gal.splice(dropAt, 1);
        if (isSpriteAssetRef(dropEntry.image)) {
          void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(dropEntry.image));
        }
      }
      s.spriteGallery = gal;
      s.spriteGen = {
        status: "done",
        message: programmatic ? "程序生成成功" : r.note ? "生成成功，" + r.note : "生成成功",
        at: Date.now()
      };
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      pushEvent(s, `${programmatic ? "程序生成" : "生成"}实体形象：${prompt.slice(0, 16)}`);
      return okResp(programmatic ? "程序形象已生成，可在「我的生成」里选用或删除" : "形象已生成，可在「我的生成」里选用或删除");
    }
    case "sys_sprite_bind": {
      let target = str(params?.target).trim();
      let image = str(params?.image).trim();
      const spriteId = str(params?.spriteId).trim();
      const src = str(params?.source, "");
      let gSource = src;
      let gPrompt = str(params?.prompt, "");
      if (spriteId) {
        const g = (Array.isArray(s.spriteGallery) ? s.spriteGallery : []).find((x) => String(x.id) === spriteId);
        if (!g) return okResp("图库中找不到该形象（可能已删除）");
        image = g.image;
        if (!gSource) gSource = g.source || "ai";
        if (!gPrompt) gPrompt = g.prompt || "";
      }
      if (!image) return okResp("请选择要使用的形象");
      if (isBigSpriteDataUrl(image)) {
        const aid = `bd_${Math.round(num2(s.tick, 0))}_${Math.random().toString(36).slice(2, 8)}`;
        const api = context?.tsApi?.pluginData;
        if (!await putSpriteAsset(api, aid, image, { source: gSource || "upload", createdAt: Math.round(num2(params?.createdAt, Date.now())) })) {
          return okResp("形象数据保存失败，请重试");
        }
        image = spriteRefOf(aid);
        if (!gSource) gSource = "upload";
      }
      if (!target || target === "PLAYER") {
        const pr = (Array.isArray(s.roles) ? s.roles : []).find(
          (r) => String(r?.roleType) === "player"
        );
        target = pr ? String(pr.id) : "PLAYER";
      }
      const promptText = gPrompt;
      const binds = { ...s.spriteBinds || {} };
      binds[target] = {
        image,
        prompt: promptText || void 0,
        // ★ 默认 source：asset: 引用沿用图库条目来源；./ 或 / 开头走 preset
        source: gSource || (isSpriteAssetRef(image) ? "ai" : image.startsWith("./") || image.startsWith("/") ? "preset" : "preset"),
        createdAt: Math.round(num2(params?.createdAt, Date.now()))
      };
      s.spriteBinds = binds;
      applySpriteBindToEntities(s, target);
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      const nm = str(((s.npcCards || []).find((c) => String(c.id) === target) || {}).name, target);
      return okResp(`已为「${nm}」更换形象`);
    }
    case "sys_sprite_unbind": {
      const target = str(params?.target).trim();
      if (!target) return okResp("缺少目标角色");
      const binds = { ...s.spriteBinds || {} };
      delete binds[target];
      s.spriteBinds = binds;
      s._sysForceEmpty = ["spriteBinds"];
      applySpriteBindToEntities(s, target);
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      return okResp("已恢复原始形象");
    }
    case "sys_sprite_gallery_del": {
      const id = str(params?.id).trim();
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      const idx = gal.findIndex((g) => String(g.id) === id);
      if (idx < 0) return okResp("形象不存在（可能已删除）");
      const img = gal[idx].image;
      gal.splice(idx, 1);
      s.spriteGallery = gal;
      if (isSpriteAssetRef(img)) {
        const stillBound = Object.values(s.spriteBinds || {}).some((v) => v && v.image === img);
        if (!stillBound) void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(img));
      }
      const binds = { ...s.spriteBinds || {} };
      const toUnbind = [];
      Object.keys(binds).forEach((k) => {
        if (binds[k] && binds[k].image === img) {
          delete binds[k];
          toUnbind.push(k);
        }
      });
      s.spriteBinds = binds;
      s._sysForceEmpty = ["spriteGallery", "spriteBinds"];
      toUnbind.forEach((k) => applySpriteBindToEntities(s, k));
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      return okResp("已删除该形象");
    }
    case "sys_sprite_flip": {
      const id = str(params?.id).trim();
      const image = str(params?.image).trim();
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      const idx = gal.findIndex((g) => String(g.id) === id);
      if (idx < 0) return okResp("形象不存在（可能已删除）");
      if (!image) return okResp("缺少翻转后的图片");
      const oldImg = gal[idx].image;
      if (oldImg === image) return okResp("图片未变化，无需翻转");
      let newImg = image;
      if (isBigSpriteDataUrl(image)) {
        const aid = `${id}_f${Math.round(num2(s.tick, 0))}`;
        const api = context?.tsApi?.pluginData;
        if (!await putSpriteAsset(api, aid, image, { source: gal[idx].source || "ai", createdAt: Date.now() })) {
          return okResp("翻转保存失败，请重试");
        }
        newImg = spriteRefOf(aid);
      }
      gal[idx] = { ...gal[idx], image: newImg };
      s.spriteGallery = gal;
      const binds = { ...s.spriteBinds || {} };
      const flippedTargets = [];
      Object.keys(binds).forEach((k) => {
        if (binds[k] && binds[k].image === oldImg) {
          binds[k] = { ...binds[k], image: newImg };
          flippedTargets.push(k);
        }
      });
      s.spriteBinds = binds;
      flippedTargets.forEach((k) => applySpriteBindToEntities(s, k));
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      return okResp("已左右翻转该形象");
    }
    case "sys_sprite_gallery_clear": {
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery : [];
      const imgs = new Set(gal.map((g) => g.image));
      s.spriteGallery = [];
      const binds = { ...s.spriteBinds || {} };
      const toUnbind = [];
      Object.keys(binds).forEach((k) => {
        if (binds[k] && imgs.has(binds[k].image)) {
          delete binds[k];
          toUnbind.push(k);
        }
      });
      s.spriteBinds = binds;
      gal.forEach((g) => {
        if (isSpriteAssetRef(g.image)) void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(g.image));
      });
      s._sysForceEmpty = ["spriteGallery", "spriteBinds"];
      toUnbind.forEach((k) => applySpriteBindToEntities(s, k));
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      return okResp("已清空生成的形象");
    }
    case "sys_sprite_upload": {
      const image = str(params?.image).trim();
      if (!/^data:image\//i.test(image)) return okResp("上传数据不合法（需 data:URL）");
      const target = str(params?.target).trim();
      const entry = {
        id: `up_${Math.round(num2(s.tick, 0))}_${Math.random().toString(36).slice(2, 8)}`,
        image,
        prompt: str(params?.prompt, "").slice(0, 200),
        refCount: 0,
        source: "upload",
        createdAt: Date.now()
      };
      {
        const api = context?.tsApi?.pluginData;
        if (!await putSpriteAsset(api, entry.id, image, { source: "upload", createdAt: entry.createdAt })) {
          return okResp("形象数据保存失败，请重试");
        }
        entry.image = spriteRefOf(entry.id);
      }
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      gal.unshift(entry);
      const boundImages = new Set(Object.values(s.spriteBinds || {}).map((v) => v && v.image).filter(Boolean));
      while (gal.length > SPRITE_GALLERY_MAX) {
        let dropAt = -1;
        for (let i = gal.length - 1; i >= 0; i--) {
          if (!boundImages.has(gal[i].image)) {
            dropAt = i;
            break;
          }
        }
        if (dropAt < 0) break;
        const dropEntry = gal[dropAt];
        gal.splice(dropAt, 1);
        if (isSpriteAssetRef(dropEntry.image)) {
          void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(dropEntry.image));
        }
      }
      s.spriteGallery = gal;
      s.spriteRevision = Math.round(num2(s.spriteRevision, 0)) + 1;
      if (target && target !== "PLAYER") {
        const binds = { ...s.spriteBinds || {} };
        binds[target] = { image: entry.image, prompt: entry.prompt, source: "upload", createdAt: entry.createdAt };
        s.spriteBinds = binds;
        applySpriteBindToEntities(s, target);
        ensureNpcCards(s, s.levelName || "");
      } else if (target === "PLAYER") {
        const pr = (Array.isArray(s.roles) ? s.roles : []).find(
          (r) => String(r?.roleType) === "player"
        );
        const tid = pr ? String(pr.id) : "PLAYER";
        const binds = { ...s.spriteBinds || {} };
        binds[tid] = { image: entry.image, prompt: entry.prompt, source: "upload", createdAt: entry.createdAt };
        s.spriteBinds = binds;
        applySpriteBindToEntities(s, tid);
        ensureNpcCards(s, s.levelName || "");
      }
      await persistSys(context, s);
      return okResp(target ? "已上传并绑定" : "已上传至图库");
    }
    case "sys_sort": {
      const kind = str(params?.kind, "item");
      const order = Array.isArray(params?.order) ? params.order.map(String).filter(Boolean) : [];
      const card = s.playerCard || {};
      if (kind === "skill") {
        const next = reorderCardSkills(card, order);
        if (!next.length) return okResp("技能栏为空，无法排序");
        s.skillOrder = next.map((x) => skillKey(x)).filter(Boolean);
        patchCard(s, { skills: next });
        await persistSys(context, s);
        return okResp("技能顺序已更新");
      }
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, order.length ? order : s.bagOrder);
      s.bagOrder = bag.map((x) => x.name);
      patchCard(s, { items: serializeBag(bag, card.items) });
      await persistSys(context, s);
      return okResp("背包顺序已更新");
    }
    case "sys_ring_move": {
      const kind = str(params?.kind, "item");
      const name = str(params?.name);
      const to = str(params?.to, "ring") === "bag" ? "bag" : "ring";
      const ask = Math.max(1, Math.round(num2(params?.count, 1)));
      if (!name) return okResp("缺少名称");
      if (!s.ring) s.ring = { items: [], skills: [] };
      const card = s.playerCard || {};
      if (kind === "skill") {
        const skills = Array.isArray(card.skills) ? card.skills.map((x) => typeof x === "string" ? x : str(x?.name)).filter(Boolean) : [];
        const ringSkills = s.ring.skills || [];
        if (to === "ring") {
          const nameKey2 = skillKey(name);
          const at = skills.findIndex((x) => skillKey(x) === nameKey2);
          if (at < 0) return okResp(`技能「${name}」不在技能栏`);
          const realName = cleanSkillName(skills[at]) || name;
          s.ring.skills = Array.from(/* @__PURE__ */ new Set([...ringSkills, realName]));
          patchCard(s, { skills: skills.filter((_, i) => i !== at) });
          pushEvent(s, `技能 ${realName} 已存入纳戒`);
          await persistSys(context, s);
          return okResp(`已存入纳戒：${realName}`);
        } else {
          const nameKey2 = skillKey(name);
          const at = ringSkills.findIndex((x) => skillKey(x) === nameKey2);
          if (at < 0) return okResp(`纳戒里没有技能「${name}」`);
          const realName = cleanSkillName(ringSkills[at]) || name;
          s.ring.skills = ringSkills.filter((_, i) => i !== at);
          patchCard(s, { skills: Array.from(/* @__PURE__ */ new Set([...skills, realName])) });
          pushEvent(s, `技能 ${realName} 已从纳戒取出`);
          await persistSys(context, s);
          return okResp(`已取出：${realName}`);
        }
      }
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder);
      const nameKey = itemKey(name);
      if (to === "ring") {
        const at = bag.findIndex((x) => itemKey(x.name) === nameKey);
        if (at < 0) return okResp(`背包里没有「${name}」`);
        const it = bag[at];
        const realName = it.name;
        const moved = Math.min(ask, it.count);
        const ringItems = s.ring.items || [];
        const exist = ringItems.find((x) => itemKey(x.name) === nameKey);
        if (exist) exist.count += moved;
        else ringItems.push({ ...it, count: moved });
        s.ring.items = ringItems;
        const nextBag = bag.map((x, i) => i === at ? { ...x, count: x.count - moved } : x).filter((x) => x.count > 0);
        patchCard(s, { items: serializeBag(nextBag, card.items) });
        pushEvent(s, `${realName}×${moved} 已存入纳戒`);
        await persistSys(context, s);
        return okResp(`已存入纳戒：${realName}`);
      } else {
        const ringItems = s.ring.items || [];
        const at = ringItems.findIndex((x) => itemKey(x.name) === nameKey);
        if (at < 0) return okResp(`纳戒里没有「${name}」`);
        const it = ringItems[at];
        const realName = it.name;
        const moved = Math.min(ask, it.count);
        const exist = bag.find((x) => itemKey(x.name) === nameKey);
        if (exist) exist.count += moved;
        else bag.push({ ...it, count: moved });
        s.ring.items = ringItems.filter((_, i) => i !== at);
        s.bagMeta = { ...s.bagMeta || {}, [realName]: { ...it, count: 0 } };
        patchCard(s, { items: serializeBag(bag, card.items) });
        pushEvent(s, `${realName}×${moved} 已从纳戒取出`);
        await persistSys(context, s);
        return okResp(`已取出：${realName}`);
      }
    }
    case "sys_rest": {
      if (s.phase !== "playing") return okResp("");
      const meRest = playerEntity(s);
      if (!meRest || !meRest.alive) return okResp("角色不可用");
      meRest.actionBobMs = 300;
      restorePlayerFull(s, str(params?.reason, "休息"));
      return okResp(`🎉 恭喜您已恢复到最佳状态！HP ${Math.round(meRest.hp)}/${Math.round(meRest.maxHp)}，MP ${Math.round(num2(meRest.mp, 0))}/${Math.round(num2(meRest.maxMp, 0))}`);
    }
    case "sys_use_skill": {
      const skName = str(params?.name);
      const skIdx = num2(params?.index, -1);
      const meSk = playerEntity(s);
      if (!meSk || !meSk.alive) return okResp("角色不可用");
      const si = skIdx >= 0 ? skIdx : s.skills.findIndex((k) => k.name === skName);
      const sk = s.skills[si];
      if (!sk) return okResp(`技能「${skName}」不存在`);
      if (sk.cdLeft > 0) return okResp(`${sk.name} 冷却中`);
      sk.cdLeft = sk.cd;
      meSk.actionBobMs = 300;
      floater(s, sk.name, meSk.x, meSk.y - 1.7);
      const _skRange = attackRangeOf(sk);
      pushRangeIndicator(s, {
        shape: attackShapeOf(sk),
        x: meSk.x,
        y: meSk.y,
        radius: _skRange,
        facing: num2(meSk.facing, 0),
        halfAngleDeg: CONE_HALF_ANGLE_DEG,
        icon: effectIcon(sk.effects_type)
      });
      const skTargets = s.entities.filter((e) => e.side === "enemy" && e.alive && inAttackRange(
        attackShapeOf(sk),
        meSk.x,
        meSk.y,
        num2(meSk.facing, 0),
        CONE_HALF_ANGLE_DEG,
        e.x,
        e.y,
        _skRange
      ));
      const _fx = skillFxKind(sk);
      if (_fx === "heal") {
        pushVfx(s, { kind: "heal_ring", entityId: meSk.id, x: meSk.x, y: meSk.y, life: 18, total: 18, color: effectColor(sk.effects_type, "#7CFFB2"), icon: effectIcon(sk.effects_type), size: 1 });
      } else if (_fx === "buff") {
        pushVfx(s, { kind: "buff_ring", entityId: meSk.id, x: meSk.x, y: meSk.y, life: 30, total: 30, color: effectColor(sk.effects_type, "#9CCFFF"), icon: effectIcon(sk.effects_type), size: 1 });
        applyBuff(s, meSk, { name: sk.name, icon: effectIcon(sk.effects_type) });
      } else if (_fx === "ranged") {
        const _t0 = skTargets[0];
        pushVfx(s, {
          kind: "fireball",
          entityId: meSk.id,
          targetEntityId: _t0?.id,
          x: meSk.x,
          y: meSk.y,
          targetX: _t0?.x ?? meSk.x,
          targetY: _t0?.y ?? meSk.y,
          facing: meSk.facing,
          life: 16,
          total: 16,
          color: effectColor(sk.effects_type, "#ff6a00"),
          icon: effectIcon(sk.effects_type),
          size: 1
        });
      } else {
        pushVfx(s, { kind: "slash_arc", entityId: meSk.id, x: meSk.x, y: meSk.y, facing: meSk.facing, life: 12, total: 12, color: effectColor(sk.effects_type, "#fff"), icon: effectIcon(sk.effects_type), size: 1.6 });
      }
      if (!skTargets.length) {
        pushEvent(s, `施放 ${sk.name}（空放，无目标）`);
        return okResp(`${sk.name}（空放）`);
      }
      skTargets.slice(0, 3).forEach((t) => (
        // ★ V2：致伤来源 = 该技能
        damage2(s, t, sk.power, meSk, { icon: effectIcon(sk.effects_type), label: sk.name })
      ));
      pushEvent(s, `施放 ${sk.name}，命中 ${Math.min(3, skTargets.length)} 个目标`);
      return okResp(`${sk.name}`);
    }
    case "sys_skill_edit": {
      const idx = Math.round(num2(params?.index, -1));
      const sk = s.skills[idx];
      if (!sk) return okResp("技能不存在");
      const oldKey = skillKey(sk.name);
      const nm = cleanSkillName(str(params?.name, sk.name)).slice(0, 12) || sk.name;
      sk.name = nm;
      sk.power = Math.max(0, Math.round(num2(params?.power, sk.power)));
      sk.cost = Math.max(0, Math.round(num2(params?.cost, sk.cost)));
      sk.cd = Math.max(1, Math.round(num2(params?.cd, sk.cd)));
      sk.type = ["atk", "heal", "buff"].includes(params?.type) ? str(params?.type) : sk.type || "atk";
      sk.range = str(params?.range) === "ranged" ? "ranged" : "melee";
      sk.lv = Math.max(1, Math.round(num2(params?.lv, sk.lv || 1)));
      sk.buff_type = BUFF_TYPES.includes(str(params?.buff_type)) ? str(params?.buff_type) : "";
      sk.effects_type = typeof params?.effects_type === "string" ? params.effects_type : sk.effects_type || "";
      sk.attack_shape = params?.attack_shape != null ? attackShapeOf(params) : attackShapeOf(sk);
      s.skillMeta = { ...s.skillMeta || {}, [skillKey(nm)]: { power: sk.power, cost: sk.cost, cd: sk.cd, type: sk.type, range: sk.range, lv: sk.lv, buff_type: sk.buff_type, effects_type: sk.effects_type, attack_shape: sk.attack_shape } };
      const card = s.playerCard || {};
      const flat = [];
      (Array.isArray(card.skills) ? card.skills : []).forEach((x) => {
        if (typeof x === "string") splitSkillList(x).forEach((p) => {
          if (cleanSkillName(p)) flat.push(p.trim());
        });
        else {
          const n = str(x?.name);
          if (n) flat.push(n);
        }
      });
      const at = flat.findIndex((x) => skillKey(x) === oldKey);
      const annotated = sk.lv > 1 ? `${nm}（lv${sk.lv}）` : nm;
      if (at >= 0) flat[at] = annotated;
      else flat.push(annotated);
      patchCard(s, { skills: flat });
      pushEvent(s, `技能「${nm}」参数已修改并保存`);
      await persistSys(context, s);
      const tLabel = sk.type === "heal" ? "治疗" : sk.type === "buff" ? `强化(${sk.buff_type || "-"})` : sk.range === "ranged" ? "远程" : "近战";
      return okResp(`「${nm}」已保存（${tLabel}·lv${sk.lv}）`);
    }
    case "sys_skill_sell": {
      const idx = Math.round(num2(params?.index, -1));
      const card = s.playerCard || {};
      const flat = [];
      (Array.isArray(card.skills) ? card.skills : []).forEach((x) => {
        if (typeof x === "string") splitSkillList(x).forEach((p) => {
          if (cleanSkillName(p)) flat.push(p.trim());
        });
        else {
          const n = str(x?.name);
          if (n) flat.push(n);
        }
      });
      const skill = flat[idx];
      if (!skill) return okResp(`技能不存在（下标 ${idx} 越界）`);
      const GAIN = 5;
      flat.splice(idx, 1);
      patchCard(s, { skills: flat, money: Math.round(num2(card.money, 0)) + GAIN });
      pushEvent(s, `售出「${skill}」，获得 ${GAIN} 金`);
      const me = playerEntity(s);
      if (me) floater(s, `+${GAIN} 金`, me.x, me.y - 1.5);
      await persistSys(context, s);
      return okResp(`卖出「${skill}」（+${GAIN} 金）`);
    }
    case "sys_item_edit": {
      const idx = Math.round(num2(params?.index, -1));
      const card = s.playerCard || {};
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
      const it = idx >= 0 ? bag[idx] : bag.find((x) => x.name === str(params?.name));
      if (!it) return okResp("物品不存在");
      const oldName = it.name;
      const nm = str(params?.name, it.name).trim().slice(0, 20) || it.name;
      it.name = nm;
      it.power = Math.max(0, Math.round(num2(params?.power, it.power || 0)));
      it.cost = Math.max(0, Math.round(num2(params?.cost, it.cost || 0)));
      it.cd = Math.max(0, Math.round(num2(params?.cd, it.cd || 0)));
      it.type = ITEM_TYPES.includes(str(params?.type)) ? str(params?.type) : it.type || "heal";
      it.range = str(params?.range) === "ranged" ? "ranged" : "melee";
      it.lv = Math.max(1, Math.round(num2(params?.lv, it.lv || 1)));
      it.buff_type = BUFF_TYPES.includes(str(params?.buff_type)) ? str(params?.buff_type) : "";
      it.durability = clamp2(Math.round(num2(params?.durability, it.durability == null ? -1 : it.durability)), -1, 99999);
      it.attribute_type = ITEM_ATTR_TYPES.includes(str(params?.attribute_type)) ? str(params?.attribute_type) : "";
      it.attribute_value = Math.round(num2(params?.attribute_value, it.attribute_value || 0));
      it.effects_type = typeof params?.effects_type === "string" ? params.effects_type : it.effects_type || "";
      it.attack_shape = params?.attack_shape != null ? attackShapeOf(params) : attackShapeOf(it);
      const flat = [];
      (Array.isArray(card.items) ? card.items : []).forEach((x) => {
        if (typeof x === "string") splitSkillList(x).forEach((p) => {
          if (p.trim()) flat.push(p.trim());
        });
        else {
          const n2 = str(x?.name);
          if (n2) flat.push(n2);
        }
      });
      let total = 0;
      let desc = "";
      const normName = (v) => String(v || "").replace(/[（(][^）)]*[）)]/g, " ").replace(/[×xX*]\s*\d+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
      const oldNk = normName(oldName);
      flat.forEach((x) => {
        const p = parseItemRaw(x);
        if (!p.name || normName(p.name) !== oldNk) return;
        total += p.count;
        if (p.desc && !desc) desc = p.desc;
      });
      if (!total) total = it.count;
      const qty = params?.quantity != null ? Math.max(1, Math.round(num2(params.quantity, total))) : total;
      const descNew = str(params?.description, "");
      const descFinal = descNew || desc;
      const metaEntry = {
        power: it.power,
        cost: it.cost,
        cd: it.cd,
        type: it.type,
        range: it.range,
        lv: it.lv,
        buff_type: it.buff_type,
        durability: it.durability,
        durabilityLeft: it.durability,
        attribute_type: it.attribute_type,
        attribute_value: it.attribute_value,
        quantity: qty,
        description: descFinal,
        effects_type: it.effects_type,
        // ★ V2：攻击形状（整条覆盖写 itemMeta，漏字段会丢）
        attack_shape: it.attack_shape
      };
      s.itemMeta = { ...s.itemMeta || {} };
      if (oldName !== nm) delete s.itemMeta[oldName];
      s.itemMeta[nm] = metaEntry;
      const annotated = `${nm}${qty > 1 ? `×${qty}` : ""}${it.lv > 1 ? `（lv${it.lv}）` : ""}${descFinal ? `（${descFinal}）` : ""}`;
      const at = flat.findIndex((x) => normName(parseItemRaw(x).name) === oldNk);
      const kept = flat.filter((x) => normName(parseItemRaw(x).name) !== oldNk);
      kept.splice(Math.max(0, Math.min(at < 0 ? kept.length : at, kept.length)), 0, annotated);
      patchCard(s, { items: kept });
      applyBagAttributes(s);
      pushEvent(s, `物品「${nm}」参数已修改并保存`);
      await persistSys(context, s);
      const tLabel2 = it.type === "heal" ? "治疗" : it.type === "buff" ? `强化(${it.buff_type || "-"})` : it.type === "attribute" ? `属性(${it.attribute_type || "-"})` : it.range === "ranged" ? "远程" : "近战";
      const dLabel = it.durability < 0 ? "永久" : `耐久${it.durability}`;
      return okResp(`「${nm}」已保存（${tLabel2}·${dLabel}·×${qty}）`);
    }
    case "sys_shop_refresh": {
      const forceAgent = params?.agent === true;
      if (forceAgent) {
        s.shopGoods = BUILTIN_SHOP_GOODS.map((g) => ({ ...g }));
        s.shopSource = "builtin";
      }
      await refreshShop(context, s, forceAgent);
      await persistSys(context, s);
      const src = s.shopSource === "agent" ? "商城agent·故事物资" : "插件常备物资";
      const ts = (/* @__PURE__ */ new Date()).toTimeString().slice(0, 8);
      return okResp(`商城已刷新 ${ts}（${(s.shopGoods || []).length} 件商品，货源：${src}）`);
    }
    case "sys_trade_open": {
      const npcId = str(params?.npcId);
      if (!npcId) return okResp("trade: 缺少 npcId");
      if (!s.shopGoods || !s.shopGoods.length) await refreshShop(context, s);
      const w = tradeWallet(s, npcId);
      const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
      const npcName = str(params?.npcName) || card?.name || npcId;
      await persistSys(context, s);
      return okResp(JSON.stringify({
        trade: {
          npcId,
          npcName,
          npcMoney: w.money,
          npcBag: w.bag,
          goods: tradeGoodsFor(s, npcId),
          playerMoney: Math.round(num2(s.money, 0)),
          playerBag: (s.items || []).map((x) => ({ name: String(x?.name || ""), count: Number(x?.count) || 0 }))
        }
      }));
    }
    case "sys_trade_buy": {
      const npcId = str(params?.npcId);
      const name = str(params?.name);
      if (!npcId || !name) return okResp("trade_buy: 缺参数");
      const good = tradeGoodsFor(s, npcId).find((g) => sameName(g.name, name));
      if (!good) return okResp(`对方没有「${name}」出售`);
      const price = good.price;
      if (num2(s.money, 0) < price) return okResp(`你的钱不够（需要 ${price}，你有 ${Math.round(num2(s.money, 0))}）`);
      s.money = Math.round(num2(s.money, 0)) - price;
      const w = tradeWallet(s, npcId);
      w.money += price;
      addBagItemToCard(s, name, 1);
      await persistSys(context, s);
      return okResp(`买下「${name}」，花了 ${price} 金钱`);
    }
    case "sys_trade_sell": {
      const npcId = str(params?.npcId);
      const name = str(params?.name);
      if (!npcId || !name) return okResp("trade_sell: 缺参数");
      if (!playerHasItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      const good = (s.shopGoods || []).find((g) => sameName(String(g.name || ""), name));
      const base = good ? Math.round(num2(good.price, 20)) : 10;
      const price = Math.max(1, Math.round(base * 0.6));
      const w = tradeWallet(s, npcId);
      if (w.money < price) return okResp(`对方钱不够，买不起「${name}」（需 ${price}，对方只有 ${w.money}）`);
      if (!takePlayerItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      w.money -= price;
      walletAddItem(w, name, base);
      s.money = Math.round(num2(s.money, 0)) + price;
      await persistSys(context, s);
      return okResp(`卖出「${name}」，得到 ${price} 金钱`);
    }
    case "sys_trade_gift": {
      const npcId = str(params?.npcId);
      const name = str(params?.name);
      if (!npcId || !name) return okResp("trade_gift: 缺参数");
      if (!playerHasItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      if (!takePlayerItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
      const npcName = card?.name || npcId;
      const verdict = await tradeGiftJudge(
        context,
        npcName,
        PROMPT_FIELD_SURVIVAL_TRADE_GIFT_IN,
        `你是【${npcName}】。玩家想把「${name}」送给你。请按系统提示词判断收不收。`
      );
      const w = tradeWallet(s, npcId);
      if (verdict && !verdict.accept) {
        addBagItemToCard(s, name, 1);
        await persistSys(context, s);
        return okResp(`${npcName}婉拒了「${name}」：${verdict.line || "这个就不必了，心意领了。"}`);
      }
      walletAddItem(w, name, 0);
      await persistSys(context, s);
      return okResp(`${npcName}收下了「${name}」：${verdict?.line || "多谢，我会好好收着的。"}`);
    }
    case "sys_trade_npc_gift": {
      const npcId = str(params?.npcId);
      if (!npcId) return okResp("trade_npc_gift: 缺少 npcId");
      const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
      const npcName = card?.name || npcId;
      const w = tradeWallet(s, npcId);
      if (!w.bag.length) return okResp(`${npcName}翻了一圈口袋：「我身上实在没什么能送你的。」`);
      const listText = w.bag.map((b) => `- ${b.name} ×${b.count}`).join("\n");
      const verdict = await tradeGiftJudge(
        context,
        npcName,
        PROMPT_FIELD_SURVIVAL_TRADE_GIFT_OUT,
        `你是【${npcName}】。玩家想让你送点东西。你口袋里有：
${listText}
请挑选或婉拒。`
      );
      if (!verdict || !verdict.accept || !verdict.item || !walletTakeItem(w, verdict.item)) {
        await persistSys(context, s);
        return okResp(`${npcName}摇了摇头：${verdict?.line || "这些东西我都舍不得，见谅。"}`);
      }
      addBagItemToCard(s, verdict.item, 1);
      await persistSys(context, s);
      return okResp(`${npcName}送了你「${verdict.item}」：${verdict.line || "拿去吧，别客气。"}`);
    }
    case "sys_shop_buy": {
      const id = str(params?.id);
      const ask = Math.max(1, Math.round(num2(params?.count, 1)));
      const good = (s.shopGoods || []).find((g) => g.id === id) || BUILTIN_SHOP_GOODS.find((g) => g.id === id) || normalizeShopGoodParam(params?.good);
      if (!good) return okResp("商品不存在");
      const card = s.playerCard || {};
      const money = Math.round(num2(card.money, 0));
      const cost = Math.round(good.price) * ask;
      if (money < cost) return okResp(`金钱不足：需要 ${cost}，现有 ${money}`);
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
      const exist = bag.find((x) => x.name === good.name);
      if (exist) exist.count += ask;
      else bag.push({ name: good.name, count: ask, kind: good.kind, rarity: good.rarity, heal: good.heal, price: good.price, desc: good.desc });
      s.bagMeta = {
        ...s.bagMeta || {},
        [good.name]: { name: good.name, count: 0, kind: good.kind, rarity: good.rarity, heal: good.heal, price: good.price, desc: good.desc }
      };
      patchCard(s, { items: serializeBag(bag, card.items), money: money - cost });
      noteQuestGather(s, good.name, ask);
      pushEvent(s, `购买 ${good.name}×${ask}，花费 ${cost} 金钱`);
      const me = playerEntity(s);
      if (me) floater(s, `-${cost} 金`, me.x, me.y - 1.5);
      await persistSys(context, s);
      return okResp(`购买 ${good.name}×${ask}`);
    }
    case "sys_vehicle_pay": {
      const op = str(params?.op || "pay");
      const card = s.playerCard || {};
      const money = Math.round(num2(card.money, 0));
      const meV = playerEntity(s);
      if (op === "gain") {
        const amount = Math.max(0, Math.round(num2(params?.amount, 0)));
        const targetUid = str(params?.target || "");
        if (targetUid) {
          const wallet = s.vehicleWallet || {};
          wallet[targetUid] = Math.round(num2(wallet[targetUid], 0)) + amount;
          s.vehicleWallet = wallet;
          pushEvent(s, `角色获得 ${amount} 金（载具卖出）`);
        } else {
          patchCard(s, { money: money + amount });
          if (meV) floater(s, `+${amount} 金`, meV.x, meV.y - 1.5);
        }
        await persistSys(context, s);
        return okResp(`入账 ${amount} 金`);
      }
      const cost = Math.max(0, Math.round(num2(params?.cost, 0)));
      if (money < cost) return okResp(`金币不足：需要 ${cost}，现有 ${money}`);
      patchCard(s, { money: money - cost });
      if (meV) floater(s, `-${cost} 金`, meV.x, meV.y - 1.5);
      pushEvent(s, `载具操作花费 ${cost} 金`);
      await persistSys(context, s);
      return okResp(`支付 ${cost} 金`);
    }
    case "sys_vehicle_cargo": {
      const op = str(params?.op || "store");
      const nm = str(params?.name || "");
      const cnt = Math.max(1, Math.round(num2(params?.count, 1)));
      if (!nm) return okResp("失败：无物品名");
      const card = s.playerCard || {};
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
      if (op === "store") {
        const hit = bag.find((x) => x.name === nm);
        if (!hit || (hit.count || 0) < cnt) return okResp(`失败：背包「${nm}」不足`);
        hit.count = (hit.count || 0) - cnt;
        patchCard(s, { items: serializeBag(bag, card.items) });
        await persistSys(context, s);
        return okResp(`存入 ${nm}×${cnt}`);
      }
      const exist = bag.find((x) => x.name === nm);
      if (exist) exist.count = (exist.count || 0) + cnt;
      else bag.push({ name: nm, count: cnt });
      s.bagMeta = { ...s.bagMeta || {}, [nm]: { name: nm, count: 0 } };
      patchCard(s, { items: serializeBag(bag, card.items) });
      await persistSys(context, s);
      return okResp(`取出 ${nm}×${cnt}`);
    }
    case "ai_vehicle_blueprint": {
      const name = str(params?.name);
      if (!name) return okResp("图纸购买失败：缺名称");
      const reqId = str(params?.reqId || `bp_${Date.now()}`);
      const id = `bp_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4).toString(36)}`;
      s.convoyVehicleBlueprint = { id, reqId, status: "pending", at: Date.now() };
      void (async () => {
        try {
          const doc = await generateVehicleBlueprintAI(context, name, str(params?.desc));
          if (!doc.ok || !doc.params) throw new Error(doc.error || "图纸参数失败");
          let image = "";
          const img = await generateVehicleImageAI(
            context,
            `末世废土载具：${name}（${doc.params.kind}）。${doc.params.desc}`,
            []
          );
          if (img.ok && img.image) {
            const aid = `sp_veh_${Date.now().toString(36)}`;
            if (await putSpriteAsset(context?.tsApi, aid, img.image, { source: "ai", createdAt: Date.now() })) {
              image = `asset:${aid}`;
            }
          }
          const ref = `convoy_vblueprint:${id}`;
          await context?.tsApi?.pluginData?.set?.(ref, { id, name, desc: str(params?.desc), params: doc.params, image, createdAt: Date.now() });
          s.convoyVehicleBlueprint = { id, reqId, status: "done", ref, at: Date.now() };
        } catch {
          s.convoyVehicleBlueprint = { id, reqId, status: "failed", at: Date.now() };
        }
      })();
      return okResp("图纸生成中…");
    }
    case "ai_vehicle_blueprint_pool": {
      const count = Math.max(2, Math.min(8, Math.round(num2(params?.count, 5))));
      const ref = "convoy_bp_pool";
      const api = context?.tsApi?.pluginData;
      void (async () => {
        try {
          const run = context?.tsApi?.agent?.run;
          if (!run) throw new Error("宿主未接入 AI");
          const r = await withTimeout(
            run(VEHICLE_BLUEPRINT_AGENT + "-pool", {
              systemPrompt: PROMPT_CONVOY_VEHICLE_BLUEPRINT_POOL,
              userPrompt: `请生成 ${count} 条载具图纸方案。`,
              channel: "text",
              timeoutMs: VEHICLE_BLUEPRINT_TIMEOUT_MS
            }),
            VEHICLE_BLUEPRINT_TIMEOUT_MS,
            "图纸池生成超时"
          );
          if (!r || r.ok === false) throw new Error(str(r?.error || "图纸池生成失败"));
          const doc = parseAgentJson(r?.output);
          const arr = Array.isArray(doc?.blueprints) ? doc.blueprints : [];
          if (!arr.length) throw new Error("图纸池为空");
          const stamp = Date.now().toString(36);
          const pool = arr.slice(0, count).map((b, i) => ({
            id: `bpp_${stamp}_${i}`,
            name: str(b?.name, `图纸${i + 1}`).slice(0, 16),
            desc: str(b?.desc, "").slice(0, 80),
            params: {},
            image: "",
            status: "generating",
            // generating | done | failed
            error: "",
            source: "ai",
            createdAt: Date.now()
          }));
          await api?.set?.(ref, { version: 2, blueprints: pool });
          s.convoyVehicleBlueprintPool = { status: "done", ref, count: pool.length, at: Date.now() };
          for (let i = 0; i < pool.length; i++) {
            const item = pool[i];
            try {
              const bp = await generateVehicleBlueprintAI(context, item.name, item.desc);
              if (!bp.ok || !bp.params) throw new Error(bp.error || "图纸参数失败");
              item.params = bp.params;
              const img = await generateVehicleImageAI(
                context,
                `末世废土载具：${item.name}（${bp.params.kind}）。${bp.params.desc || item.desc}`,
                []
              );
              if (img.ok && img.image) {
                const aid = `sp_veh_${item.id}`;
                if (await putSpriteAsset(context?.tsApi, aid, img.image, { source: "ai", createdAt: Date.now() })) {
                  item.image = `asset:${aid}`;
                }
              }
              item.status = "done";
              item.error = "";
            } catch (e) {
              item.status = "failed";
              item.error = String(e?.message || e);
            }
            await api?.set?.(ref, { version: 2, blueprints: pool });
          }
        } catch (e) {
          s.convoyVehicleBlueprintPool = { status: "failed", error: String(e?.message || e), at: Date.now() };
        }
      })();
      return okResp("图纸池生成中…");
    }
    case "ai_vehicle_blueprint_regen": {
      const id = str(params?.id || "");
      if (!id) return okResp("重生成失败：缺图纸 id");
      const ref = "convoy_bp_pool";
      const api = context?.tsApi?.pluginData;
      void (async () => {
        try {
          const cur = await api?.get?.(ref);
          const pool = Array.isArray(cur?.blueprints) ? cur.blueprints : [];
          const item = pool.find((b) => String(b?.id) === id);
          if (!item) throw new Error("图纸不存在");
          item.status = "generating";
          item.error = "";
          await api?.set?.(ref, { version: 2, blueprints: pool });
          const bp = await generateVehicleBlueprintAI(context, str(item.name), str(item.desc));
          if (!bp.ok || !bp.params) throw new Error(bp.error || "图纸参数失败");
          item.params = bp.params;
          const img = await generateVehicleImageAI(
            context,
            `末世废土载具：${item.name}（${bp.params.kind}）。${bp.params.desc || item.desc}`,
            []
          );
          if (img.ok && img.image) {
            const aid = `sp_veh_${item.id}`;
            if (await putSpriteAsset(context?.tsApi, aid, img.image, { source: "ai", createdAt: Date.now() })) {
              item.image = `asset:${aid}`;
            }
          }
          item.status = "done";
          item.error = "";
        } catch (e) {
          try {
            const cur = await api?.get?.(ref);
            const pool = Array.isArray(cur?.blueprints) ? cur.blueprints : [];
            const item = pool.find((b) => String(b?.id) === id);
            if (item) {
              item.status = "failed";
              item.error = String(e?.message || e);
              await api?.set?.(ref, { version: 2, blueprints: pool });
            }
          } catch {
          }
        }
      })();
      return okResp("图纸重新生成中…");
    }
    case "ai_vehicle_image": {
      const target = str(params?.target || "");
      const prompt = str(params?.prompt || "");
      if (!target || !prompt) return okResp("重铸失败：缺参数");
      s.convoyVehicleImg = { target, status: "pending", at: Date.now() };
      void (async () => {
        try {
          const refs = Array.isArray(params?.refImages) ? params.refImages.slice(0, 2) : [];
          const img = await generateVehicleImageAI(context, prompt, refs);
          if (!img.ok || !img.image) throw new Error(img.error || "生图失败");
          const aid = `sp_veh_${Date.now().toString(36)}`;
          if (!await putSpriteAsset(context?.tsApi, aid, img.image, { source: "ai", createdAt: Date.now() })) {
            throw new Error("sprite 资产落库失败");
          }
          s.convoyVehicleImg = { target, status: "done", ref: `asset:${aid}`, at: Date.now() };
        } catch {
          s.convoyVehicleImg = { target, status: "failed", at: Date.now() };
        }
      })();
      return okResp("载具生图已发起…");
    }
    case "ai_vehicle_consent": {
      const reqId = str(params?.reqId || `cq_${Date.now()}`);
      s.convoyVehicleConsent = { reqId, status: "pending", at: Date.now() };
      void (async () => {
        const doc = await generateVehicleConsentAI(context, {
          roleName: str(params?.roleName),
          traits: str(params?.traits),
          op: str(params?.op),
          vehicleName: str(params?.vehicleName)
        });
        const ref = `convoy_vconsent:${reqId}`;
        try {
          await context?.tsApi?.pluginData?.set?.(ref, doc);
        } catch {
        }
        s.convoyVehicleConsent = { reqId, status: "done", ref, at: Date.now() };
      })();
      return okResp(`请求 ${str(params?.roleName, "对方")}…`);
    }
    case "sys_item_add": {
      const addName = str(params?.name).trim().slice(0, 20);
      const addCount = Math.max(1, Math.round(num2(params?.count, 1)));
      if (!addName) return okResp("sys_item_add: 缺少 name");
      addBagItemToCard(s, addName, addCount);
      pushEvent(s, `获得 ${addName}×${addCount}`);
      const meAdd = playerEntity(s);
      if (meAdd) floater(s, `+${addName}`, meAdd.x, meAdd.y - 1.5);
      await persistSys(context, s);
      return okResp(`获得 ${addName}×${addCount}`);
    }
    case "ai_bag_add": {
      const aiRoleId = str(params?.roleId || params?.entityId);
      const aiName = str(params?.name).trim().slice(0, 20);
      const aiCount = Math.max(1, Math.round(num2(params?.count, 1)));
      if (!aiRoleId) return okResp("ai_bag_add: 缺少 roleId");
      if (!aiName) return okResp("ai_bag_add: 缺少 name");
      const aiEnt = s.entities.find((x) => x.id === aiRoleId);
      if (!aiEnt) return okResp(`ai_bag_add: 角色「${aiRoleId}」不在场`);
      const bagArr = Array.isArray(aiEnt._aiBag) ? aiEnt._aiBag : aiEnt._aiBag = [];
      const slot = bagArr.find((x) => sameName(x.name, aiName));
      if (slot) slot.count += aiCount;
      else if (bagArr.length < AI_BAG_MAX_SLOTS) bagArr.push({ name: aiName, count: aiCount });
      else return okResp(`${aiEnt.name} 私藏已满（${AI_BAG_MAX_SLOTS} 格），${aiName} 未能收入`);
      pushEvent(s, `${aiEnt.name} 采集获得 ${aiName}×${aiCount}`);
      floater(s, `+${aiName}`, aiEnt.x, aiEnt.y - 1.5);
      return okResp(`${aiEnt.name} 获得 ${aiName}×${aiCount}`);
    }
    case "ai_command": {
      const rid = str(params?.roleId || params?.entityId);
      if (!rid) return okResp("ai_command: 缺少 roleId");
      const cmd = String(params?.action || params?.type || "");
      if (cmd === "_mark_managed" || cmd === "unmanage") {
        if (!Array.isArray(s.aiManagedIds)) s.aiManagedIds = [];
        const set = new Set(s.aiManagedIds.map(String));
        if (cmd === "_mark_managed") set.add(rid);
        else set.delete(rid);
        s.aiManagedIds = Array.from(set);
        const entM = s.entities.find((x) => x.id === rid);
        if (entM) {
          if (cmd === "_mark_managed") entM._aiManaged = true;
          else delete entM._aiManaged;
        }
        return okResp(cmd === "_mark_managed" ? `AI 托管标记: ${rid}` : `AI 托管已关闭: ${rid}`);
      }
      const ent = s.entities.find((x) => x.id === rid);
      if (!ent) return okResp(`ai_command: 实体 ${rid} 不在场上`);
      if (cmd === "update_card") {
        const fields = params?.fields;
        if (!fields || typeof fields !== "object") return okResp("update_card: 缺少 fields");
        if (!(s.cardUpdates && typeof s.cardUpdates === "object")) s.cardUpdates = {};
        const map = s.cardUpdates;
        const cur = map[rid] || {};
        const next = { ...cur };
        let n = 0;
        for (const k of ["role_key_information", "executing_task", "other"]) {
          const v = fields[k];
          if (typeof v === "string" && v.trim()) {
            next[k] = v.slice(0, 200);
            n++;
          }
        }
        if (!n) return okResp("update_card: 无有效字段");
        map[rid] = next;
        const c = (s.npcCards || []).find((x) => String(x.id) === rid);
        if (c) {
          const pc = c.parameterCardJson && typeof c.parameterCardJson === "object" ? { ...c.parameterCardJson } : {};
          Object.assign(pc, next);
          c.parameterCardJson = pc;
        }
        return okResp(`角色卡已更新: ${rid}（${n} 项）`);
      }
      switch (cmd) {
        case "move": {
          const tx = Number(params?.x);
          const ty = Number(params?.y);
          if (!Number.isFinite(tx) || !Number.isFinite(ty)) return okResp("ai_command.move: 坐标无效");
          ent._aiMoveTo = { x: tx, y: ty };
          ent._aiMoveToTick = s.tick;
          return okResp(`AI 移动: ${ent.name} → (${tx.toFixed(1)}, ${ty.toFixed(1)})`);
        }
        case "attack": {
          const targetId = str(params?.targetId);
          if (!targetId) return okResp("ai_command.attack: 缺少 targetId");
          ent._aiAttackTarget = targetId;
          ent._aiAttackTick = s.tick;
          return okResp(`AI 攻击: ${ent.name} → ${targetId}`);
        }
        case "stop": {
          delete ent._aiMoveTo;
          delete ent._aiMoveToTick;
          delete ent._aiAttackTarget;
          delete ent._aiAttackTick;
          return okResp(`AI 停止: ${ent.name}`);
        }
        case "unmanage": {
          delete ent._aiMoveTo;
          delete ent._aiMoveToTick;
          delete ent._aiAttackTarget;
          delete ent._aiAttackTick;
          delete ent._aiManaged;
          delete ent._aiOwner;
          delete ent._mobIntent;
          return okResp(`AI 托管已关闭: ${ent.name}`);
        }
        case "mob_intent": {
          if (ent.side !== "enemy") return okResp("mob_intent: 只作用于 enemy 实体");
          const intent = str(params?.intent);
          const IT = /* @__PURE__ */ new Set(["chase", "flank", "retreat", "focus"]);
          if (!IT.has(intent)) return okResp(`mob_intent: 未知意图 ${intent}`);
          const tgtId = str(params?.targetId);
          const px = Number(params?.x);
          const py = Number(params?.y);
          ent._aiOwner = "client";
          ent._mobIntent = {
            intent,
            targetId: tgtId || void 0,
            x: Number.isFinite(px) ? px : void 0,
            y: Number.isFinite(py) ? py : void 0,
            atTick: s.tick
          };
          return okResp(`mob_intent: ${ent.name} → ${intent}`);
        }
        case "_mark_managed": {
          ent._aiManaged = true;
          return okResp(`AI 托管标记: ${ent.name}`);
        }
        case "stopMove": {
          delete ent._aiMoveTo;
          delete ent._aiMoveToTick;
          return okResp(`AI 停止移动: ${ent.name}`);
        }
        case "gather": {
          const gx = Number(params?.x);
          const gy = Number(params?.y);
          const zoneName = str(params?.zoneName);
          if (!Number.isFinite(gx) || !Number.isFinite(gy)) return okResp("ai_command.gather: 坐标无效");
          ent._aiMoveTo = { x: gx, y: gy };
          ent._aiMoveToTick = s.tick;
          ent._aiGather = { zoneName, x: gx, y: gy, startedTick: s.tick, paid: false, reqId: str(params?.reqId) };
          return okResp(`AI 采集: ${ent.name} → ${zoneName || "(未知区域)"}`);
        }
        case "interact": {
          const itId = str(params?.targetId);
          if (!itId) return okResp("ai_command.interact: 缺少 targetId");
          const tgt = s.entities.find((x) => x.id === itId && x.alive);
          if (!tgt) return okResp(`ai_command.interact: 目标 ${itId} 不在场`);
          ent._aiInteract = { targetId: itId, startedTick: s.tick, done: false };
          ent._aiMoveTo = { x: tgt.x, y: tgt.y };
          ent._aiMoveToTick = s.tick;
          return okResp(`AI 交互: ${ent.name} → ${tgt.name}`);
        }
        case "useSkill": {
          s.axeMode = false;
          const skName = str(params?.skillName);
          if (!skName) return okResp("ai_command.useSkill: 缺少 skillName");
          const sk = (Array.isArray(s.skills) ? s.skills : []).find((k) => k && k.name === skName);
          if (!sk) return okResp(`ai_command.useSkill: 技能「${skName}」不可用`);
          if (num2(sk.cdLeft, 0) > 0) return okResp(`ai_command.useSkill: ${skName} 冷却中`);
          const skCost = Math.max(0, Math.round(num2(sk.cost, 0)));
          if (num2(ent.mp, 0) < skCost) return okResp(`ai_command.useSkill: ${ent.name} 蓝量不足`);
          sk.cdLeft = Math.max(1, Math.round(num2(sk.cd, 5)));
          ent.mp = Math.max(0, num2(ent.mp, 0) - skCost);
          ent.actionBobMs = 300;
          floater(s, sk.name, ent.x, ent.y - 1.7);
          const skPower = Math.max(1, Math.round(num2(sk.power, 0)) + Math.round(num2(ent.atk, 10) * 0.5));
          const aiShape = attackShapeOf(sk);
          const aiRange = attackRangeOf(sk);
          const aiFacing = num2(ent.facing, 0);
          const skTargets = s.entities.filter((e) => e.side === "enemy" && e.alive && inAttackRange(aiShape, ent.x, ent.y, aiFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, aiRange));
          const explicitId = str(params?.targetId);
          const ordered = explicitId ? [...skTargets].sort((a, b) => a.id === explicitId ? -1 : b.id === explicitId ? 1 : 0) : skTargets;
          const skFx = sk.type === "heal" ? "heal" : sk.type === "buff" ? "buff" : sk.range === "ranged" ? "ranged" : "melee";
          if (skFx === "heal") {
            const healAmt = Math.max(Math.round(num2(sk.power, 20)), skCost * 2);
            ent.hp = Math.min(num2(ent.maxHp, num2(ent.hp, 0) + healAmt), num2(ent.hp, 0) + healAmt);
            pushVfx(s, { kind: "heal_ring", entityId: ent.id, x: ent.x, y: ent.y, life: 18, total: 18, color: effectColor(sk.effects_type, "#7CFFB2"), icon: effectIcon(sk.effects_type), size: 1 });
            pushEvent(s, `${ent.name} 释放 ${sk.name}，恢复 ${healAmt}HP`);
            return okResp(`${sk.name}（治疗）`);
          }
          if (skFx === "buff") {
            applyBuff(s, ent, { name: sk.name, icon: effectIcon(sk.effects_type) });
            pushVfx(s, { kind: "buff_ring", entityId: ent.id, x: ent.x, y: ent.y, life: 30, total: 30, color: effectColor(sk.effects_type, "#9CCFFF"), icon: effectIcon(sk.effects_type), size: 1 });
            pushEvent(s, `${ent.name} 释放 ${sk.name}${sk.buff_type ? `（${sk.buff_type}）` : ""}`);
            return okResp(`${sk.name}（强化）`);
          }
          const skT0 = ordered[0];
          pushRangeIndicator(s, {
            shape: aiShape,
            x: ent.x,
            y: ent.y,
            radius: aiRange,
            facing: aiFacing,
            halfAngleDeg: CONE_HALF_ANGLE_DEG,
            icon: effectIcon(sk.effects_type)
          });
          pushVfx(s, skFx === "ranged" ? { kind: "fireball", entityId: ent.id, targetEntityId: skT0 ? skT0.id : void 0, x: ent.x, y: ent.y, targetX: skT0 ? skT0.x : ent.x, targetY: skT0 ? skT0.y : ent.y, facing: num2(ent.facing, 0), life: 16, total: 16, color: effectColor(sk.effects_type, "#ff6a00"), icon: effectIcon(sk.effects_type), size: 1 } : { kind: "slash_arc", entityId: ent.id, x: ent.x, y: ent.y, facing: num2(ent.facing, 0), life: 12, total: 12, color: effectColor(sk.effects_type, "#fff"), icon: effectIcon(sk.effects_type), size: 1.6 });
          if (!ordered.length) {
            pushEvent(s, `${ent.name} 释放 ${sk.name}（空放）`);
            return okResp(`${sk.name}（空放）`);
          }
          const hitCount = Math.min(3, ordered.length);
          ordered.slice(0, 3).forEach((t) => (
            // ★ V2：致伤来源 = AI 角色放的技能
            damage2(s, t, skPower, ent, { icon: effectIcon(sk.effects_type), label: sk.name })
          ));
          pushEvent(s, `${ent.name} 释放 ${sk.name}，命中 ${hitCount} 个目标`);
          return okResp(`${sk.name}（命中 ${hitCount}）`);
        }
        case "useItem": {
          const itHeal = Math.max(0, Math.round(num2(params?.heal, 0)));
          const itMp = Math.max(0, Math.round(num2(params?.mp, 0)));
          const itName = str(params?.itemName, "物品");
          if (itHeal <= 0 && itMp <= 0) return okResp(`ai_command.useItem: ${itName} 无恢复效果`);
          const beforeHp = num2(ent.hp, 0);
          const beforeMp = num2(ent.mp, 0);
          if (itHeal > 0) ent.hp = Math.min(num2(ent.maxHp, beforeHp + itHeal), beforeHp + itHeal);
          if (itMp > 0) ent.mp = Math.min(num2(ent.maxMp, beforeMp + itMp), beforeMp + itMp);
          const gotHp = Math.round(num2(ent.hp, 0) - beforeHp);
          const gotMp = Math.round(num2(ent.mp, 0) - beforeMp);
          const gained = [];
          if (gotHp > 0) gained.push(`+${gotHp}HP`);
          if (gotMp > 0) gained.push(`+${gotMp}MP`);
          pushEvent(s, `${ent.name} 使用 ${itName}${gained.length ? " " + gained.join(" ") : ""}`);
          if (gotHp > 0) pushVfx(s, { kind: "heal_ring", entityId: ent.id, x: ent.x, y: ent.y, life: 18, total: 18, color: "#7CFFB2", size: 1 });
          return okResp(`${itName}${gained.length ? " " + gained.join(" ") : ""}`);
        }
        default:
          return okResp(`ai_command: 未知 action '${cmd}'`);
      }
    }
    case "ai_clear_vfx": {
      const vfxArr = Array.isArray(s.vfx) ? s.vfx : [];
      if (!vfxArr.length) return okResp("当前没有任何特效可清除");
      const vfxId = str(params?.effectId || params?.id);
      if (params?.all === true || !vfxId) {
        const n = vfxArr.length;
        s.vfx = [];
        return okResp(`已清除全部特效（${n} 个）`);
      }
      const idx = vfxArr.findIndex((v) => v.id === vfxId);
      if (idx < 0) {
        const ids = vfxArr.map((v) => v.id).slice(0, 8).join(", ");
        return okResp(`特效 ${vfxId} 不存在（当前特效：${ids || "无"}）`);
      }
      vfxArr.splice(idx, 1);
      return okResp(`已清除特效 ${vfxId}`);
    }
    case "ai_spawn": {
      if (s.phase !== "playing") {
        return okResp(`游戏未开始（当前 phase=${s.phase}），无法刷出实体`);
      }
      const archs = s.map?.enemy_archetypes && s.map.enemy_archetypes.length ? s.map.enemy_archetypes : [{ id: "enemy_1", name: "荒野游荡者", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 }, color: "#9b3a3a" }];
      const archId = str(params?.archetypeId || params?.entityType || "");
      const arch = archId ? archs.find((a) => a.id === archId) : archs[0];
      if (!arch) {
        const ids = archs.map((a) => `${a.id}(${a.name})`).join(", ");
        return okResp(`未知实体类型「${archId}」。可用类型：${ids}`);
      }
      const count = Math.max(1, Math.min(6, Math.round(num2(params?.count, 1))));
      const player = s.entities.find((e) => e.side === "player");
      const hasXY = Number.isFinite(num2(params?.x, NaN)) && Number.isFinite(num2(params?.y, NaN));
      const cx = hasXY ? clampX(num2(params?.x, player?.x ?? PLAYER_SPAWN.x)) : player?.x ?? PLAYER_SPAWN.x;
      const cy = hasXY ? clampY(num2(params?.y, player?.y ?? PLAYER_SPAWN.y)) : player?.y ?? PLAYER_SPAWN.y;
      const spawned = [];
      for (let i = 0; i < count; i++) {
        const angle = rnd(0, Math.PI * 2);
        const d = hasXY ? 0 : rnd(30, 100);
        const e = makeEntity(
          { id: `ai_${arch.id}_${s.tick}_${i}_${Math.random().toString(36).slice(2, 6)}`, name: arch.name, hp: arch.hp, level: arch.lv },
          "enemy",
          clampX(cx + Math.cos(angle) * d),
          clampY(cy + Math.sin(angle) * d),
          i
        );
        e.atk = arch.atk;
        e.bounty = { ...arch.bounty };
        e.def = arch.def;
        s.entities.push(e);
        spawned.push(e.id);
      }
      pushEvent(s, `AI 刷出 ${arch.name}×${count}`);
      return okResp(`已刷出 ${arch.name}×${count}（${spawned.join(", ")}）`);
    }
    case "ai_query_state": {
      const me = s.entities.find((e) => e.side === "player");
      const foes = s.entities.filter((e) => e.side === "enemy" && e.alive !== false && !e.deathMs).map((e) => ({
        id: e.id,
        name: e.name,
        lv: e.level ?? 1,
        hp: Math.max(0, Math.round(e.hp ?? 0)),
        maxHp: Math.round(e.maxHp ?? e.hp ?? 0),
        d: me ? Math.round(dist(me, e) * 10) / 10 : void 0
      })).sort((a, b) => (a.d ?? 1e9) - (b.d ?? 1e9));
      const vfxArr = Array.isArray(s.vfx) ? s.vfx : [];
      const recent = Array.isArray(s.events) ? s.events.slice(-3) : [];
      const cds = (s.skills || []).filter((k) => k && k.name && !k.empty).map((k) => ({ name: k.name, cdLeft: k.cdLeft ?? 0, cd: k.cd ?? 0 }));
      const out = [];
      out.push(`phase=${s.phase} tick=${s.tick} 击杀=${s.kills ?? 0} 金钱=${s.money ?? 0}`);
      if (cds.length) out.push(`技能冷却: ${cds.map((k) => `${k.name} ${k.cdLeft}/${k.cd}`).join(", ")}`);
      if (me) {
        out.push(
          `玩家: ${me.name} Lv${me.level ?? 1} hp=${Math.max(0, Math.round(me.hp ?? 0))}/${Math.round(me.maxHp ?? 0)} 坐标=(${Math.round(me.x)}, ${Math.round(me.y)})`
        );
      } else {
        out.push("玩家: （场上无玩家实体）");
      }
      if (foes.length) {
        const list = foes.slice(0, 10).map((e) => `${e.id} ${e.name} Lv${e.lv} hp=${e.hp}/${e.maxHp} 距离${e.d ?? "?"}m`);
        out.push(`存活敌人 ${foes.length} 个（最近在前）:
  ${list.join("\n  ")}`);
        out.push(`最近敌人: ${foes[0].id}（${foes[0].name}，距离 ${foes[0].d ?? "?"}m）`);
      } else {
        out.push("存活敌人: 0 个（附近已清空，可等待刷新或用 spawn_entity 生成练习目标）");
      }
      out.push(`进行中特效: ${vfxArr.length} 个`);
      if (recent.length) out.push(`最近事件: ${recent.join(" | ")}`);
      return {
        code: 0,
        message: "ok",
        state: s,
        response: out.join("\n"),
        data: { phase: s.phase, tick: s.tick, kills: s.kills ?? 0, enemies: foes, skills: cds }
      };
    }
    case "sys_party": {
      const rid = str(params?.roleId);
      if (!rid) return okResp("缺少角色");
      const summon = !!params?.summon;
      const flag = params?.follow;
      const follow = !(flag === false || flag === 0 || flag === "0" || flag === "false");
      let e = s.entities.find((x) => x.id === rid || x.name === rid);
      if (e && e.side === "enemy" && !summon) return okResp("敌对角色无法组队（可使用「召唤」临时策反到身边）");
      if (!e && (follow || summon)) {
        const parkedObj = s.parked || {};
        for (const k of Object.keys(parkedObj)) {
          const arr = Array.isArray(parkedObj[k]) ? parkedObj[k] : [];
          const idx = arr.findIndex((x) => String(x.id) === rid || String(x.name) === rid);
          if (idx >= 0) {
            e = arr.splice(idx, 1)[0];
            s.entities.push(e);
            break;
          }
        }
      }
      if (!e && (follow || summon)) {
        const role = (s.roles || []).find((r) => String(r?.id) === rid || String(r?.name) === rid);
        e = spawnRoleEntity(s, role) || void 0;
      }
      if (e && (follow || summon)) {
        e.mapName = s.levelName || e.mapName;
        tpAllyNear(s, e);
      }
      if (summon) {
        if (e) {
          if (!e.mapName) e.mapName = s.levelName || "";
        }
        ensureNpcCards(s, s.levelName || "");
        pushEvent(s, `${e?.name || rid} 已召唤到你身边`);
        await persistSys(context, s);
        return okResp(`已召唤 ${e?.name || rid} 到身边`);
      }
      const set = new Set(s.partyIds || []);
      if (follow) set.add(rid);
      else set.delete(rid);
      s.partyIds = Array.from(set);
      if (e) {
        if (follow) {
          if (!e._baseSide) e._baseSide = e.side;
          e.side = "ally";
          if (!e.alive) {
            e.alive = true;
            e.hp = e.maxHp;
          }
          if (params?.aiManaged) e._aiManaged = true;
        } else {
          const mapName = e.mapName || s.levelName || "";
          if (!s.parked) s.parked = {};
          if (!s.parked[mapName]) s.parked[mapName] = [];
          s.parked[mapName] = s.parked[mapName].filter((x) => String(x.id) !== String(e.id));
          s.parked[mapName].push({ id: e.id, name: e.name, x: e.x, y: e.y, mapName });
          e.side = e._baseSide || "spectator";
          delete e._aiMoveTo;
          delete e._aiMoveToTick;
          delete e._aiAttackTarget;
          delete e._aiAttackTick;
          e.vx = 0;
          e.vy = 0;
          e.wanderTimer = 0;
        }
      }
      ensureNpcCards(s, s.levelName || "");
      pushEvent(s, `${e?.name || rid} ${follow ? "加入队伍，开始跟随你战斗" : "已脱离队伍"}`);
      await persistSys(context, s);
      return okResp(follow ? "已组队跟随" : "已取消跟随");
    }
    case "sys_teleport": {
      const rid = str(params?.roleId);
      ensureNpcCards(s, s.levelName || "");
      let c = (s.npcCards || []).find((x) => x.id === rid || x.name === rid);
      if (!c) return okResp("角色不存在");
      if (!c.onMap) {
        const role = (s.roles || []).find((r) => String(r?.id) === String(c.id) || String(r?.name) === String(c.name));
        const e = spawnRoleEntity(s, role);
        if (e) {
          ensureNpcCards(s, s.levelName || "");
          c = (s.npcCards || []).find((x) => x.id === String(c.id)) || c;
          pushEvent(s, `${c.name} 已生成到可活动区域`);
        }
      }
      s.sysRevision = Math.round(num2(s.sysRevision, 0)) + 1;
      issueTeleport(s, {
        mapName: c.mapName || s.levelName || "",
        x: c.x,
        y: c.y,
        name: c.name,
        rev: s.sysRevision
      });
      pushEvent(s, `传送到 ${c.name} 身边（${c.mapName || "当前地图"}）`);
      await persistSys(context, s);
      return okResp(`已传送到 ${c.name} 身边`);
    }
    case "sys_travel": {
      const target = str(params?.mapName);
      if (!target) return okResp("缺少目标地图");
      s.levelName = target;
      s._levelAt = target;
      s._travelPending = true;
      handleLevelChange(s, false);
      ensureNpcCards(s, target);
      s.sysRevision = Math.round(num2(s.sysRevision, 0)) + 1;
      const ts2 = context && context.tiledSpawn || null;
      const useSpawn = ts2 && ts2.mapName === target && Number.isFinite(ts2.x) && Number.isFinite(ts2.y);
      issueTeleport(s, {
        mapName: target,
        x: useSpawn ? ts2.x : 0,
        y: useSpawn ? ts2.y : 0,
        name: target,
        rev: s.sysRevision
      });
      pushEvent(s, `传送至「${target}」`);
      await persistSys(context, s);
      return okResp(`已传送至「${target}」`);
    }
    case "sys_chat": {
      const npcId = str(params?.npcId, "");
      const npcName = str(params?.npcName, "???");
      const userText = params?.userText;
      const lastResp = str(params?.lastResp, "");
      const mode = str(params?.mode, "response");
      const reqId = str(params?.reqId, "");
      if (!npcId) return okResp("缺少角色标识");
      noteQuestTalk(s, String(npcId).split("_")[1] || "", npcName);
      const npcEntity = s.entities.find((e) => e.id === npcId);
      const npcSide = String(npcEntity?.side || "");
      const roleEntry = (s.roles || []).find(
        (r) => String(r?.id) === npcId || String(r?.name) === npcId
      );
      const entityName = String(npcEntity?.name || "").trim();
      const hasIdentity = !!roleEntry?.name || entityName !== "" && entityName !== "NPC" || npcName !== "" && npcName !== "???" && npcName !== "NPC";
      const isNeutral = npcSide === "neutral" && !hasIdentity;
      const roleName = isNeutral ? "旁白" : str(roleEntry?.name || entityName || npcName, npcName);
      const npcCard = isNeutral ? null : roleEntry || {
        id: npcId,
        name: roleName,
        roleType: npcSide === "ally" ? "ally" : "npc",
        description: String(npcEntity?.desc || npcEntity?.dialog || ""),
        level: npcEntity?.level ?? 1,
        entity_type: npcEntity?.entity_type,
        gid: npcEntity?.gid,
        mapName: s.levelName || "",
        x: npcEntity?.x,
        y: npcEntity?.y
      };
      try {
        if (context?.tsApi?.agent) {
          const result = await pluginAgentRun(context, "task-speaker-agent", {
            npcId,
            npcName: roleName,
            npcCard,
            isNeutral,
            userText: userText ?? null,
            lastResp: lastResp || null,
            mode,
            context: {
              storyDigest: context?.sessionId ? `session:${context.sessionId}` : "",
              playerLevel: s.entities.find((e) => e.side === "player")?.level ?? 1
            }
          });
          if (result?.ok && result?.output?.text) {
            const raw = String(result.output.text).replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
            if (mode === "options") {
              let options = [];
              try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) options = parsed.slice(0, 3);
              } catch {
                options = raw.split(/\n/).map((l) => l.replace(/^[0-9a-zA-Z一二三四五六七七八九十]+[.、)）]+/, "").trim()).filter(Boolean).slice(0, 3);
              }
              if (options.length === 0) throw new Error("agent 未返回有效选项");
              s.chatResult = { reqId, ok: true, mode, speaker: roleName, options };
              await persistSys(context, s);
              return okResp(JSON.stringify({ options }));
            }
            s.chatResult = { reqId, ok: true, mode, speaker: roleName, text: raw };
            pushEvent(s, `${roleName}：${raw}`);
            await persistSys(context, s);
            return okResp(JSON.stringify({ speaker: roleName, text: raw, avatar: roleEntry?.avatarPath ?? void 0 }));
          }
          if (result?.error) {
            console.warn("[field-survival] sys_chat agent error:", result.error);
            s.chatResult = { reqId, ok: false, mode, error: String(result.error) };
            await persistSys(context, s);
            return okResp(JSON.stringify({ error: String(result.error), mode, npcName: roleName }));
          }
        }
      } catch (e) {
        console.warn("[field-survival] sys_chat agent call failed:", e);
        const msg = String(e?.message || e || "角色发言器调用异常");
        s.chatResult = { reqId, ok: false, mode, error: msg };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: msg, mode, npcName: roleName }));
      }
      const errMsg = `角色发言器 agent 未配置或调用失败（${mode}）`;
      s.chatResult = { reqId, ok: false, mode, error: errMsg };
      await persistSys(context, s);
      return okResp(JSON.stringify({
        error: errMsg,
        fallback: false,
        mode,
        npcName: roleName
      }));
    }
    case "sys_brain": {
      const reqId = str(params?.reqId, "");
      const entityName = str(params?.entityName, "???");
      const userPrompt = str(params?.userPrompt, "");
      const fail = async (err) => {
        s.chatResult = { reqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!reqId) return fail("缺少 reqId");
      if (!userPrompt.trim()) return fail("缺少 userPrompt（前端未提供实时感知）");
      try {
        if (!context?.tsApi?.agent) return fail("tsApi.agent 不可用");
        const result = await pluginAgentRun(context, "field-survival-ai-brain", {
          entityName,
          systemPrompt: PROMPT_FIELD_SURVIVAL_AI_BRAIN,
          userPrompt
        });
        const out = result?.output;
        let raw = "";
        if (out && typeof out === "object") {
          raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
        } else if (typeof out === "string") {
          raw = out;
        }
        raw = raw.replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
        if (!raw) return fail(String(result?.error || "LLM 返回空"));
        s.chatResult = { reqId, ok: true, text: raw };
        await persistSys(context, s);
        return okResp("brain ok");
      } catch (e) {
        console.warn("[field-survival] sys_brain agent call failed:", e);
        return fail(String(e?.message || e || "brain agent 调用异常"));
      }
    }
    case "page": {
      const kind = str(params?.kind, "skill");
      const delta = Math.round(num2(params?.delta, 1));
      if (kind === "item") {
        const pages = Math.max(1, Math.ceil((s.items || []).length / QUICKBAR_PAGE_SIZE));
        s.itemPage = ((Math.round(num2(s.itemPage, 0)) + delta) % pages + pages) % pages;
      } else {
        const pages = Math.max(1, Math.ceil((s.skills || []).length / QUICKBAR_PAGE_SIZE));
        s.skillPage = ((Math.round(num2(s.skillPage, 0)) + delta) % pages + pages) % pages;
      }
      clampQuickbarPages(s);
      return okResp("");
    }
    case "revive": {
      const player = s.entities.find((e) => e.side === "player");
      if (!player) return okResp("");
      if (s.phase === "playing" && player.alive) return okResp("");
      player.alive = true;
      player.hp = player.maxHp;
      player.vx = 0;
      player.vy = 0;
      s.entities.forEach((e) => {
        if (e.side === "enemy" && e.alive) e.cooldown = Math.max(e.cooldown || 0, 20);
      });
      s.result = null;
      s.phase = "playing";
      pushEvent(s, `你在原地复活（生命 ${Math.round(player.hp)}/${Math.round(player.maxHp)}）`);
      return { code: 0, message: "revive", state: s, response: "复活成功" };
    }
    case "exit":
    case "quit": {
      if (s.phase !== "playing") return okResp("");
      s.phase = "over";
      s.result = {
        reason: "exit",
        exp: s.exp,
        money: s.money,
        drops: [...s.drops],
        kills: s.kills,
        survivedTicks: s.tick
      };
      pushEvent(s, "你主动结束了本次末日车队。");
      return { code: 0, message: "exit", state: s, response: "末日车队结束" };
    }
    case "sys_agent_run": {
      const aReqId = str(params?.reqId, "");
      const aAgent = str(params?.agentName, "");
      const aPrompt = str(params?.prompt, "");
      const aFail = (err) => {
        s.agentResult = { reqId: aReqId, ok: false, error: err };
        persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!aReqId) return aFail("缺少 reqId");
      if (!aAgent) return aFail("缺少 agentName");
      if (!aPrompt.trim()) return aFail("缺少 prompt");
      if (!context?.tsApi?.agent?.run) return aFail("tsApi.agent 不可用（宿主未接入 AI）");
      try {
        const aTimeout = Math.max(3e3, Math.round(num2(params?.timeoutMs, 2e4)));
        const aSystem = str(params?.systemPrompt, "") || getAgentSystemPrompt(aAgent);
        const r = await withTimeout(
          pluginAgentRun(context, aAgent, { prompt: aPrompt, systemPrompt: aSystem }),
          aTimeout,
          "agent timeout"
        );
        const text = String(r?.output?.text ?? r?.text ?? r?.output ?? "");
        if (!text.trim()) {
          s.agentResult = { reqId: aReqId, ok: false, error: "agent 返回空内容" };
        } else {
          s.agentResult = { reqId: aReqId, ok: true, text };
        }
      } catch (e) {
        s.agentResult = { reqId: aReqId, ok: false, error: String(e?.message || e) };
      }
      await persistSys(context, s);
      return okResp("agent 调用完成");
    }
    case "sys_group_chat": {
      const gReqId = str(params?.reqId, "");
      const gFail = async (err) => {
        s.groupResult = { reqId: gReqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!gReqId) return gFail("缺少 reqId");
      if (!context?.tsApi?.agent?.run) return gFail("tsApi.agent 不可用（宿主未接入 AI）");
      const gMembers = Array.isArray(params?.members) ? params.members : [];
      if (!gMembers.length) return gFail("缺少群成员（members）");
      const gPlayerText = str(params?.playerText, "");
      if (!gPlayerText.trim()) return gFail("缺少 playerText（玩家本轮说的话）");
      try {
        const gr = await runGroupOrchestrator(
          context.tsApi.agent,
          {
            members: gMembers,
            playerText: gPlayerText,
            history: str(params?.history, ""),
            mentionedRoleIds: Array.isArray(params?.mentionedRoleIds) ? params.mentionedRoleIds.map((x) => String(x)).filter(Boolean) : [],
            maxSpeakers: Math.max(1, Math.min(8, Math.round(num2(params?.maxSpeakers, 5))))
          },
          {
            globalBackground: str(context?.globalBackground, ""),
            worldBookDigest: str(context?.worldBookDigest, ""),
            storyDigest: buildStoryDigest(context),
            // ★ 剧情·路段·发言（2026-12-07）：路段信息/当前剧情增参透传进提示词
            segmentInfo: str(params?.segmentInfo, ""),
            plotLine: str(params?.plotLine, "")
          }
        );
        if (!gr.ok) return gFail(String(gr.error || "群聊编排失败"));
        s.groupResult = {
          reqId: gReqId,
          ok: true,
          speakers: gr.speakerIds,
          summary: String(gr.summary || "")
        };
        await persistSys(context, s);
        return okResp(JSON.stringify({ speakers: gr.speakerIds }));
      } catch (e) {
        return gFail(String(e?.message || e));
      }
    }
    case "ai_fresh_entities": {
      const fReqId = str(params?.reqId, "");
      const fFail = async (err) => {
        s.groupResult = { reqId: fReqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!fReqId) return fFail("缺少 reqId");
      if (!context?.tsApi?.agent?.run) return fFail("tsApi.agent 不可用");
      try {
        const counts = {
          npc: Math.max(0, Math.min(3, Math.round(num2(params?.npcCount, 0)))),
          mob: Math.max(0, Math.min(3, Math.round(num2(params?.mobCount, 0)))),
          boss: params?.bossFlag === true
        };
        const fr = await runFreshEntitiesAI(
          context.tsApi.agent,
          {
            segmentInfo: str(params?.segmentInfo, ""),
            counts,
            existingNames: Array.isArray(params?.existingNames) ? params.existingNames.map((x) => String(x)).filter(Boolean) : []
          },
          {
            globalBackground: str(context?.globalBackground, ""),
            worldBookDigest: str(context?.worldBookDigest, "")
          }
        );
        if (!fr.ok || !fr.result) return fFail(String(fr.error || "新鲜存在生成失败"));
        s.groupResult = { reqId: fReqId, ok: true, entities: fr.result };
        await persistSys(context, s);
        return okResp(JSON.stringify({ npcs: fr.result.npcs.length, mobs: fr.result.mobs.length, boss: fr.result.boss ? 1 : 0 }));
      } catch (e) {
        return fFail(String(e?.message || e));
      }
    }
    case "ai_fresh_sprite": {
      const spTarget = str(params?.target, "");
      const spPrompt = str(params?.prompt, "");
      const spReqId = str(params?.reqId, "");
      if (!spTarget || !spPrompt) return okResp("形象生成失败：缺参数");
      s.convoyFreshSprite = { reqId: spReqId, target: spTarget, status: "pending", at: Date.now() };
      void (async () => {
        try {
          const img = await generateFreshSpriteAI(context?.tsApi?.agent, spPrompt);
          if (!img.ok || !img.image) throw new Error(img.error || "形象生图失败");
          const aid = `sp_fresh_${Date.now().toString(36)}`;
          if (!await putSpriteAsset(context?.tsApi, aid, img.image, { source: "fresh", createdAt: Date.now() })) {
            throw new Error("sprite 资产落库失败");
          }
          s.convoyFreshSprite = { reqId: spReqId, target: spTarget, status: "done", ref: `asset:${aid}`, at: Date.now() };
        } catch {
          s.convoyFreshSprite = { reqId: spReqId, target: spTarget, status: "failed", at: Date.now() };
        }
      })();
      return okResp("新鲜实体形象生图已发起…");
    }
    case "ai_plot_narrate": {
      const nReqId = str(params?.reqId, "");
      const nFail = async (err) => {
        s.groupResult = { reqId: nReqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!nReqId) return nFail("缺少 reqId");
      if (!context?.tsApi?.agent?.run) return nFail("tsApi.agent 不可用");
      try {
        const nr = await narratePlotLine(context.tsApi.agent, {
          segmentInfo: str(params?.segmentInfo, ""),
          plotHistory: str(params?.plotHistory, ""),
          castSummary: str(params?.castSummary, ""),
          plotLine: str(params?.plotLine, "")
        }, {
          globalBackground: str(context?.globalBackground, ""),
          dynamicGlobalBackground: str(context?.dynamicGlobalBackground, ""),
          worldBookDigest: str(context?.worldBookDigest, ""),
          storyDigest: buildStoryDigest(context),
          segmentInfo: str(params?.segmentInfo, ""),
          plotLine: str(params?.plotLine, "")
        });
        if (!nr.ok || !nr.text) return nFail(String(nr.error || "旁白生成失败"));
        s.groupResult = { reqId: nReqId, ok: true, text: nr.text };
        await persistSys(context, s);
        return okResp(JSON.stringify({ text: nr.text }));
      } catch (e) {
        return nFail(String(e?.message || e));
      }
    }
    case "sys_sms_speak": {
      const spReqId = str(params?.reqId, "");
      const spFail = async (err) => {
        s.groupResult = { reqId: spReqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!spReqId) return spFail("缺少 reqId");
      if (!context?.tsApi?.agent?.run) return spFail("tsApi.agent 不可用");
      const spRoleName = str(params?.roleName, "");
      if (!spRoleName) return spFail("缺少 roleName");
      const spPlayerText = str(params?.playerText, "");
      if (!spPlayerText.trim()) return spFail("缺少 playerText");
      try {
        const sp = await speakAsCharacter(
          context.tsApi.agent,
          {
            roleId: str(params?.roleId, spRoleName),
            roleName: spRoleName,
            roleCard: str(params?.roleCard, ""),
            playerText: spPlayerText,
            history: str(params?.history, "")
          },
          {
            globalBackground: str(context?.globalBackground, ""),
            dynamicGlobalBackground: str(context?.dynamicGlobalBackground, ""),
            worldBookDigest: str(context?.worldBookDigest, ""),
            storyDigest: buildStoryDigest(context),
            // ★ 剧情·路段·发言（2026-12-07）：路段信息/当前剧情增参透传进提示词
            segmentInfo: str(params?.segmentInfo, ""),
            plotLine: str(params?.plotLine, "")
          }
        );
        if (!sp.ok || !sp.text) return spFail(String(sp.error || "角色发言失败"));
        s.groupResult = { reqId: spReqId, ok: true, text: sp.text };
        await persistSys(context, s);
        return okResp(JSON.stringify({ text: sp.text }));
      } catch (e) {
        return spFail(String(e?.message || e));
      }
    }
    case "sys_bag_list": {
      const list = listPlayerBag(s);
      return okResp(JSON.stringify(list));
    }
    case "sys_dummy_reward": {
      const drExp = Math.max(0, Math.round(num2(params?.exp, 0)));
      const drName = str(params?.name, "练习假人");
      if (drExp > 0) {
        const me = playerEntity(s);
        gainPlayerExp(s, drExp);
        if (me) floater(s, `+${drExp} 经验`, me.x, me.y - 1.5);
        pushEvent(s, `击碎 ${drName}，获得 ${drExp} 经验`);
        await persistSys(context, s);
      }
      return okResp(drExp > 0 ? `+${drExp} 经验` : "");
    }
    case "sys_bag_remove": {
      const rmName = str(params?.name, "").trim().slice(0, 20);
      const rmCount = Math.max(1, Math.round(num2(params?.count, 1)));
      if (!rmName) return okResp("缺少 name");
      const okRemove = removeFromPlayerBag(s, rmName, rmCount);
      if (okRemove) {
        pushEvent(s, `失去 ${rmName}×${rmCount}`);
        await persistSys(context, s);
      }
      return okResp(okRemove ? `已移除 ${rmName}×${rmCount}` : "物品不存在");
    }
    case "sys_forge_create": {
      const fCard = s.playerCard || {};
      const fMoney = Math.round(num2(fCard.money, 0));
      if (fMoney < 10) return okResp("金钱不足：打造需要 10 金钱");
      const fInput = str(params?.input, "");
      const fLevel = Math.round(num2(fCard.level, 1));
      const fRaw = extractJsonObject(str(params?.aiJson, ""));
      const fFallback = rollForgeItem(fInput, fLevel);
      const fItem = fRaw ? normalizeGeneratedItem(fRaw, fFallback) : { ...fFallback, atk: 0, def: 0, durability: 0 };
      const fBlueprint = str(params?.blueprint, "").trim().slice(0, 20);
      if (looksLikeBlueprintName(fItem.name)) {
        fItem.name = blueprintProductName(fItem.name) || blueprintProductName(fBlueprint) || "无名器物";
      }
      patchCard(s, { money: fMoney - 10 });
      addBagItemToCard(s, fItem.name, 1);
      if (fBlueprint) removeFromPlayerBag(s, fBlueprint, 1);
      pushEvent(s, `锻造获得 ${fItem.name}（${fItem.rarity}）${fBlueprint ? `，消耗图纸「${fBlueprint}」` : ""}`);
      await persistSys(context, s);
      return okResp(`锻造完成！获得「${fItem.name}」`);
    }
    case "sys_alchemy_create": {
      const aCard = s.playerCard || {};
      const aMoney = Math.round(num2(aCard.money, 0));
      if (aMoney < 10) return okResp("金钱不足：炼丹需要 10 金钱");
      const aInput = str(params?.input, "");
      const aLevel = Math.round(num2(aCard.level, 1));
      const aRaw = extractJsonObject(str(params?.aiJson, ""));
      const aFallback = rollAlchemyPill(aInput, aLevel);
      const aPill = aRaw ? normalizeGeneratedItem(aRaw, aFallback) : { ...aFallback, atk: 0, def: 0, durability: 0 };
      const aBlueprint = str(params?.blueprint, "").trim().slice(0, 20);
      if (looksLikeBlueprintName(aPill.name)) {
        aPill.name = blueprintProductName(aPill.name) || blueprintProductName(aBlueprint) || "无名丹药";
      }
      patchCard(s, { money: aMoney - 10 });
      addBagItemToCard(s, aPill.name, 1);
      if (aBlueprint) removeFromPlayerBag(s, aBlueprint, 1);
      pushEvent(s, `炼丹获得 ${aPill.name}（${aPill.rarity}）${aBlueprint ? `，消耗药方「${aBlueprint}」` : ""}`);
      await persistSys(context, s);
      return okResp(`炼丹完成！获得「${aPill.name}」`);
    }
    case "sys_item_upgrade": {
      const uCard = s.playerCard || {};
      const uMoney = Math.round(num2(uCard.money, 0));
      const uCost = Math.max(1, Math.round(num2(params?.cost, 20)));
      if (uMoney < uCost) return okResp(`金钱不足：升级需要 ${uCost}，现有 ${uMoney}`);
      const oldName = str(params?.oldName, "").trim().slice(0, 20);
      if (!oldName) return okResp("缺少 oldName");
      const uRaw = extractJsonObject(str(params?.aiJson, ""));
      if (!uRaw) return okResp("AI 未返回有效升级数据");
      const uFallback = rollForgeItem(oldName, Math.round(num2(uCard.level, 1)));
      const uItem = normalizeGeneratedItem(uRaw, uFallback);
      if (!removeFromPlayerBag(s, oldName, 1)) return okResp(`原装备「${oldName}」不在背包中`);
      patchCard(s, { money: uMoney - uCost });
      addBagItemToCard(s, uItem.name, 1);
      pushEvent(s, `升级装备：${oldName} → ${uItem.name}`);
      await persistSys(context, s);
      return okResp(`升级完成！「${uItem.name}」`);
    }
    case "sys_item_dissolve": {
      const dName = str(params?.name, "").trim().slice(0, 20);
      if (!dName) return okResp("缺少 name");
      const dRarity = str(params?.rarity, "common");
      const dLv = Math.max(1, Math.round(num2(params?.lv, 1)));
      const dHeal = Math.round(num2(params?.heal, 0));
      const dIsPill = params?.isPill === true;
      if (!removeFromPlayerBag(s, dName, 1)) return okResp(`「${dName}」不在背包中`);
      const returns = dIsPill ? (() => {
        const r = calcPillDissolveReturns(dHeal);
        return { 草药: r.herb, 灵芝: r.lingzhi };
      })() : (() => {
        const r = calcDissolveReturns(dRarity, dLv);
        return { 铁矿石: r.ore, 灵石碎屑: r.stone };
      })();
      const giveText = [];
      for (const [k, v] of Object.entries(returns)) {
        const n = Math.round(num2(v, 0));
        if (n > 0) {
          addBagItemToCard(s, k, n);
          giveText.push(`${k}×${n}`);
        }
      }
      pushEvent(s, `溶解 ${dName} → ${giveText.join("、") || "无返还"}`);
      await persistSys(context, s);
      return okResp(`溶解完成，获得 ${giveText.join("、") || "无返还"}`);
    }
    default:
      if (action.startsWith("convoy_")) {
        if (s.phase !== "playing") {
          return {
            code: 0,
            message: "select_phase",
            state: s,
            response: "请先完成角色选择并点击「开始游戏」。"
          };
        }
        handleConvoyMock(action, params || {}, s);
        const cvNow = s.convoy;
        const respMap = {
          convoy_init: "车队编组完成，准备出发",
          convoy_assemble_segment: cvNow ? `路段 #${cvNow.current ?? 0} 拼装完成` : "路段拼装完成",
          convoy_drive: cvNow ? `驶入路段 #${cvNow.current ?? 0}` : "车队已移动",
          convoy_register_segment: "路段登记完成",
          convoy_seg_enter: "路段物资已登记",
          convoy_fleet: "载具状态已更新",
          convoy_shop: "商店结算完成",
          convoy_npc: "NPC 互动完成",
          convoy_fork: "分叉路已生成",
          convoy_battle: "遭遇战结算完成"
        };
        return okResp(respMap[action] || "已执行");
      }
      if (s.phase === "select") {
        return {
          code: 0,
          message: "select_phase",
          state: s,
          response: "请先在左侧面板选择角色并点击「开始」来启动末日车队。"
        };
      }
      return okResp("");
  }
}
export {
  handle_action
};
