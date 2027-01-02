/**
 * 座位随机性自测：node test/seat_random.mjs [局数]
 * 用「带玩家角色（job=player）的选人表」连开多局，检查：
 *  1) 玩家本人不再固定在 1 号（humanSeat 应分散）
 *  2) 每个角色落在不同座位（座位→角色 的映射每局都变）
 *  3) 整桌人一个不少、一个不多（洗牌不能丢人/重复）
 */
import { handle_action } from "../entry.js";

const N = Number(process.argv[2] || 12);
const ctx = { worldName: "座位自测", worldId: "seat", tsApi: null };

// 选人顺序固定：玩家自己在第 1 位（旧逻辑下必然坐 1 号），其余 7 个按故事顺序
const CAST = [
  { name: "林羽", job: "player", persona: "主角" },
  { name: "苏晚晴", job: "研究员", persona: "冷静" },
  { name: "林悦", job: "学生", persona: "活泼" },
  { name: "老雷", job: "老兵", persona: "直白" },
  { name: "裁判", job: "裁判", persona: "刁" },
  { name: "赵大川", job: "工头", persona: "粗" },
  { name: "陈阿姨", job: "厨娘", persona: "碎嘴" },
  { name: "白术", job: "医生", persona: "谨慎" },
];

const humanSeats = {};
const nameSeats = {};
const bad = [];
const rows = [];

for (let i = 0; i < N; i++) {
  let state = null;
  let r = await handle_action("open", {}, state, ctx);
  state = r.state;
  r = await handle_action("set_options", { board: "8p", aiMode: "scripted", pace: "balanced" }, state, ctx);
  state = r.state;
  r = await handle_action("start", { cast: CAST }, state, ctx);
  state = r.state;

  const ps = state.players || [];
  const seats = ps.map((p) => p.seat).sort((a, b) => a - b);
  if (seats.join(",") !== "0,1,2,3,4,5,6,7") bad.push(`#${i + 1} 座位不是 0..7：${seats.join(",")}`);
  const names = ps.map((p) => p.name).sort().join(",");
  const want = CAST.map((c) => c.name).sort().join(",");
  if (names !== want) bad.push(`#${i + 1} 人员不对：${names}`);
  if (ps.filter((p) => p.isHuman).length !== 1) bad.push(`#${i + 1} 玩家数 ${ps.filter((p) => p.isHuman).length}`);

  const me = ps.find((p) => p.isHuman);
  humanSeats[String(me.seat + 1)] = (humanSeats[String(me.seat + 1)] || 0) + 1;
  for (const p of ps) {
    nameSeats[p.name] = nameSeats[p.name] || {};
    nameSeats[p.name][String(p.seat + 1)] = (nameSeats[p.name][String(p.seat + 1)] || 0) + 1;
  }
  rows.push(`#${i + 1} 我=${me.seat + 1}号(${me.name}) | ` + ps.slice().sort((a, b) => a.seat - b.seat).map((p) => `${p.seat + 1}:${p.name}`).join(" "));
}

console.log(rows.join("\n"));
console.log("\n玩家座位分布：", JSON.stringify(humanSeats));
console.log("林羽座位分布：", JSON.stringify(nameSeats["林羽"]));
console.log("苏晚晴座位分布：", JSON.stringify(nameSeats["苏晚晴"]));
const humanDistinct = Object.keys(humanSeats).length;
console.log(`\n玩家落在 ${humanDistinct} 个不同座位 / 共 ${N} 局`);
if (bad.length) {
  console.log("\n✗ 失败：\n" + bad.join("\n"));
  process.exitCode = 1;
} else {
  console.log("✓ 座位完整、人员无丢失、玩家 1 人");
}
if (humanDistinct < Math.min(4, N)) {
  console.log("✗ 玩家座位太集中，洗座没生效");
  process.exitCode = 1;
} else {
  console.log("✓ 玩家座位已分散（不再固定 1 号）");
}
