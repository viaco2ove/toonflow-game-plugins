/**
 * 场景与法官（主持人）
 * - 桌游模式：把牌桌搬到真实场所（咖啡馆 / 烧烤摊 / 天台 / 深林），场所决定底图、环境音、法官开场白里的细节。
 * - 故事模式：不换底图，底图跟着地图集/故事走，法官开场先讲一段故事背景。
 * 法官台词刻意和引擎旁白不重复：引擎说「第 1 夜 · 天黑请闭眼」，法官说的是桌上的人怎么收声怎么坐。
 */

import { pluginAsset } from "./hostAssets";

export type SceneMode = "boardgame" | "story";

/**
 * ★ 1.3.6：场所底图必须走 pluginAsset()。
 *   宿主装好插件后 iframe 的 src 是 `/plugin/getAsset?pluginId=…&path=ui/game.html&token=…`，
 *   写死的 `./assets/scenes/cafe.jpg` 会按文档 URL 解析成 `/plugin/assets/…` → 404（座位图全裂）。
 *   pluginAsset() 在 getAsset 环境里改拼成 `?path=ui/assets/…`，dev 下仍是相对路径。
 */
const ASSET = (rel: string) => pluginAsset(rel);

export interface Venue {
  id: string;
  name: string;
  /** 一句话氛围，选场所时显示 */
  sub: string;
  /** 场所细节，塞进法官台词 */
  detail: string;
  /** 底图（相对 ui/game.html） */
  img: string;
  ambience: string;
}

export const VENUES: Venue[] = [
  {
    id: "cafe",
    name: "深夜咖啡馆",
    sub: "雨敲玻璃 · 半杯冷掉的咖啡",
    detail: "杯底磕在碟子上响了一声",
    img: ASSET("assets/scenes/cafe.jpg"),
    ambience: "cafe",
  },
  {
    id: "bbq",
    name: "街边烧烤摊",
    sub: "炭火还没灭 · 签子扔了一桌",
    detail: "铁盘上的油还在响",
    img: ASSET("assets/scenes/bbq.jpg"),
    ambience: "bbq",
  },
  {
    id: "rooftop",
    name: "楼顶天台",
    sub: "风把牌吹得直抖 · 城市在下面亮",
    detail: "风穿过晾着的布，牌角被掀起来一下",
    img: ASSET("assets/scenes/rooftop.jpg"),
    ambience: "rooftop",
  },
  {
    id: "forest",
    name: "深林空地",
    sub: "马灯挂在树杈 · 雾在脚边",
    detail: "火苗被风压得歪了一下",
    img: ASSET("assets/scenes/forest.jpg"),
    ambience: "forest",
  },
];

export function venueOf(id?: string): Venue {
  return VENUES.find((v) => v.id === id) || VENUES[0];
}

export const JUDGE_NAME = "法官";
export const JUDGE_IMG = ASSET("assets/judge.jpg");

export interface JudgeCue {
  t: string;
  tag: string;
}

export interface JudgeCtx {
  mode: SceneMode;
  venue: string;
  day: number;
  /** 故事背景（故事模式开场用） */
  intro?: string;
  /** 地图集名 */
  mapset?: string;
}

function introShort(intro?: string): string {
  const t = (intro || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  return t.length > 96 ? t.slice(0, 96) + "……" : t;
}

/** 每个阶段法官说一句（只在换阶段时播一次；返回 null 就不插话） */
export function judgeLine(phase: string, c: JudgeCtx): JudgeCue | null {
  const v = venueOf(c.venue);
  switch (phase) {
    case "SETUP":
      if (c.mode === "story") {
        const s = introShort(c.intro);
        return {
          t: s
            ? `${s} 今天这间屋子里，身份牌已经发下去了——看完扣回桌上，谁也别替别人记。`
            : "故事从这间屋子开始。身份牌发下去了，看完扣回桌上，谁也别替别人记。",
          tag: "setup",
        };
      }
      return { t: `${v.detail}。牌发到你手上了，看完扣回桌上，别让旁边的人瞄到。`, tag: "setup" };
    case "NIGHT_START":
      // 注意：引擎旁白已经说了「天黑请闭眼」，法官这句不能再重复那几个字
      return c.mode === "story"
        ? { t: "幕压下来了。从现在起，说话的人都算犯规。", tag: "night" }
        : { t: `灯都灭了，这桌上只剩一盏。${v.detail}之后，就别再出声。`, tag: "night" };
    case "DAY_START":
      return { t: "睁眼吧。昨晚没撑到天亮的人，牌面摊在桌上自己看。", tag: "dawn" };
    case "DAY_BADGE_SIGNUP":
      return { t: "先选警长。想带全场节奏的举手，不想带的把手放下别看我。", tag: "badge" };
    case "DAY_SPEECH":
      return { t: "从 1 号开始顺着说，说完点一下你要投谁，别绕。", tag: "speech" };
    case "DAY_VOTE":
      return { t: "举手表决。手放下就算定了，不许改。", tag: "vote" };
    case "DAY_LAST_WORDS":
      return { t: "留一句话，然后离席。桌上不许再提他。", tag: "last" };
    case "HUNTER_SHOOT":
      return { t: "枪还热着。打出去之前想清楚，这一枪只有一次。", tag: "shot" };
    case "BADGE_TRANSFER":
      return { t: "警徽别带进棺材。交出去，交给谁你自己定。", tag: "badge" };
    case "GAME_END":
      return { t: "牌都翻过来吧，谁是什么，桌上的人都该知道了。", tag: "end" };
    default:
      return null;
  }
}
