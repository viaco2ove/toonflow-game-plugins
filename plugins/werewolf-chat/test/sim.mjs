/**
 * 无宿主沙盒：直接 import entry.js，用脚本 AI 把整局跑通。
 * 运行：node test/sim.mjs [局数]
 */
import { handle_action } from '../entry.js';

const fakeCtx = { sessionId: 'sim', userId: 'sim', worldName: '沙盒' };

/** 自动扮演人类：所有 pendingAsk 都选一个合法选项；发言给一句模板话 */
function autoAnswer(s, ask, rnd) {
  if (ask.kind === 'speech' || ask.kind === 'last_words') {
    return { action: 'player_action', kind: ask.kind, text: '我听下来最可疑的是 3 号，票先挂在这里。' };
  }
  const opts = ask.options || [];
  if (!opts.length) return { action: 'player_action', kind: ask.kind, option: 'pass' };
  // 夜间动作优先挑真人（非空），投票随机
  const pool = opts.filter((o) => /^\d+$/.test(o.id));
  const pick = pool.length ? pool[Math.floor(rnd() * pool.length)] : opts[0];
  return { action: 'player_action', kind: ask.kind, option: pick.id };
}

async function playOne(seed, board) {
  let rnd = ((seed * 1103515245) % 2147483647) / 2147483647;
  const nextRnd = () => {
    rnd = (rnd * 48271) % 2147483647;
    return rnd / 2147483647;
  };
  let state = null;
  let res = await handle_action('start', { board, aiMode: 'scripted', pace: 'balanced', seed }, state, fakeCtx);
  state = res.state;
  let guard = 0;
  const phases = new Set();
  while (guard++ < 500) {
    phases.add(state.phase);
    if (state.phase === 'GAME_END') break;
    if (state.await === 'end') break;
    let out;
    if (state.pendingAsk) {
      const cmd = autoAnswer(state, state.pendingAsk, nextRnd);
      out = await handle_action(cmd.action, cmd, state, fakeCtx);
    } else if (state.phase === 'SETUP') {
      out = await handle_action('reveal_ack', {}, state, fakeCtx);
    } else {
      out = await handle_action('advance', {}, state, fakeCtx);
    }
    if (out.code !== 0) {
      return { ok: false, err: `action 失败 ${out.message} @${state.phase}`, state };
    }
    if (!out.state || typeof out.state !== 'object') {
      return { ok: false, err: 'state 丢失', state };
    }
    state = out.state;
  }
  const aliveCount = state.players.filter((p) => p.alive).length;
  return {
    ok: !!state.result,
    state,
    stats: {
      winner: state.result && state.result.winner,
      reason: state.result && state.result.reason,
      days: state.day,
      steps: guard,
      alive: aliveCount,
      speeches: state.speeches.length,
      phases: phases.size,
    },
  };
}

const N = Number(process.argv[2] || 20);
const boards = ['8p', '9p', '10p', '11p', '12p'];
let fails = [];
let wins = { wolf: 0, village: 0 };
let daySum = 0;
let stepSum = 0;
for (let i = 1; i <= N; i++) {
  const board = boards[i % boards.length];
  const r = await playOne(i * 7919, board);
  if (!r.ok) {
    fails.push({ seed: i * 7919, board, err: r.err, phase: r.state && r.state.phase });
    continue;
  }
  wins[r.stats.winner] += 1;
  daySum += r.stats.days;
  stepSum += r.stats.steps;
  if (i <= 5) console.log(`seed=${i * 7919} ${board} → ${r.stats.winner}(${r.stats.reason}) 第${r.stats.days}天 ${r.stats.steps}步 存活${r.stats.alive}`);
}
console.log(`\n局数 ${N}｜成功 ${N - fails.length}｜狼胜 ${wins.wolf}｜好胜 ${wins.village}`);
console.log(`平均天数 ${(daySum / Math.max(1, N - fails.length)).toFixed(1)}｜平均步数 ${(stepSum / Math.max(1, N - fails.length)).toFixed(1)}`);
if (fails.length) {
  console.log('\n失败：');
  console.log(JSON.stringify(fails.slice(0, 8), null, 2));
  process.exit(1);
}
console.log('OK 全部跑通');
