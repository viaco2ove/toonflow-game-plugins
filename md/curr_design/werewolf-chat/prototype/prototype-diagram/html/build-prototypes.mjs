// 狼人杀插件 · 界面原型图生成器 v4（暗夜电影风 v2：全屏舞台 + 座位轨 + 字幕条 + 语音波形 + 行动条）
// 用法：node build-prototypes.mjs   → 生成 html/*.html
//       再用 Edge headless 截图成 ../diagram/*.png
// 画布 1180x720；单一暗调主题（夜间只压暗一档，不另立主题）
// 资产：avatars\ 脸部特写（座位轨）、portraits\ 半身立绘（舞台主演出），两者均不叠文字
// 参考版式：顶部返回 + 第 N 天 ｜ 居中胶囊阶段名 ｜ 右侧倒计时 + 麦克风 ／ 左右各 5 个座位竖轨 ／
//          全屏城堡夜景 + 当前角色立绘 ／ 底部字幕条 + 语音波形 + 行动条
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'html');
mkdirSync(OUT, { recursive: true });

/* ------------------------------ 数据 ------------------------------ */
const NAMES = ['顾行舟', '沈知白', '陆一鸣', '姜栖', '温以宁', '裴砚', '谢清晏', '宋观澜', '江逾白', '阮明烛'];
const FILES = ['01-顾行舟', '02-沈知白', '03-陆一鸣', '04-姜栖', '05-温以宁',
  '06-裴砚', '07-谢清晏', '08-宋观澜', '09-江逾白', '10-阮明烛'];
const ROLE_COLOR = { 预言家: '#2c5282', 女巫: '#6b46c1', 猎人: '#c05621', 守卫: '#276749', 平民: '#5c4a3d', 狼人: '#8a1c1c', 白狼王: '#8a1c1c', 白痴: '#5c4a3d' };

/* ------------------------------ 样式 ------------------------------ */
const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%}
body{overflow:hidden;background:#04050a;
  font-family:"Source Han Serif SC","Noto Serif SC","Songti SC","STSong","SimSun","宋体",Georgia,serif;
  color:#f2ece1;font-size:13px;line-height:1.6;-webkit-font-smoothing:antialiased}
.frame{--text:#f2ece1;--text2:#c8bfae;--muted:#837c6d;--gold:#d8b06a;--gold-hi:#f4dcaa;--gold-deep:#a97b34;
  --blood:#b93a30;--blood-hi:#e2685e;--steel:#2c3746;
  --line:rgba(216,176,106,.20);--line-soft:rgba(255,255,255,.10);
  --glass:rgba(8,10,16,.62);--glass-2:rgba(10,12,19,.86);
  /* 响应式尺度：一律用 vw/vh + clamp，不写死画布 */
  --pad:clamp(12px,2.4vw,26px);
  --tb:clamp(52px,8.4vh,66px);
  --rail:clamp(40px,5.4vw,64px);
  --tile:calc(var(--rail)*1.16);
  --fs:clamp(11.5px,.62vw + 4.4px,13px);
  --fs-sm:clamp(10px,.42vw + 4px,11.5px);
  --fs-sub:clamp(14.5px,.85vw + 5px,18px);
  --fs-day:clamp(15px,.62vw + 5.4px,19px);
  --fs-pill:clamp(12.5px,.5vw + 5.4px,16px);
  --subw:min(760px,76vw);
  --bottom:clamp(100px,19vh,134px);
  --actpad:clamp(12px,5.6vw,96px);
  position:relative;width:100%;height:100dvh;min-height:480px;max-width:1920px;margin:0 auto;
  overflow:hidden;isolation:isolate;display:flex;flex-direction:column;font-size:var(--fs);
  background:radial-gradient(ellipse 92% 74% at 50% -12%,#1c2634 0%,#0c1018 40%,#06070d 74%,#030408 100%)}
.frame.night{background:radial-gradient(ellipse 92% 74% at 50% -12%,#141c2a 0%,#080b14 42%,#04050a 78%,#020308 100%)}

/* ---------------- 场景层：哥特尖拱窗 + 光柱 + 石地 + 烛台 + 雾 + 颗粒 + 暗角 ---------------- */
.scene{position:absolute;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.scene .win{position:absolute;left:50%;top:-14%;width:min(700px,62vw);height:64vh;transform:translateX(-50%);
  background:radial-gradient(ellipse at 50% 34%,rgba(146,178,212,.30),rgba(96,126,162,.13) 42%,transparent 72%);filter:blur(6px)}
.scene svg.tracery{position:absolute;left:50%;top:-6%;width:min(780px,68vw);height:78vh;transform:translateX(-50%);opacity:.85}
.scene .shaft{position:absolute;top:-12%;width:min(240px,20vw);height:126%;transform-origin:top center;
  background:linear-gradient(to bottom,rgba(255,238,205,.15),rgba(255,238,205,.045) 46%,transparent 76%);
  filter:blur(16px);mix-blend-mode:screen}
.scene .shaft.s1{left:34%;transform:rotate(13deg)}
.scene .shaft.s2{left:52%;transform:rotate(-11deg);opacity:.7;width:min(200px,16vw)}
.scene .floor{position:absolute;left:0;right:0;bottom:0;height:38%;
  background:
    repeating-linear-gradient(to right,rgba(255,255,255,.055) 0 1px,transparent 1px 6vw),
    repeating-linear-gradient(to bottom,rgba(255,255,255,.04) 0 1px,transparent 1px 5vh),
    linear-gradient(to top,rgba(8,9,14,.94),rgba(26,30,40,.42) 46%,transparent);
  -webkit-mask-image:linear-gradient(to top,#000 34%,transparent 92%);
  mask-image:linear-gradient(to top,#000 34%,transparent 92%)}
.pillar{position:absolute;top:0;bottom:0;width:clamp(40px,9vw,110px);z-index:1;
  background:linear-gradient(to right,rgba(5,6,10,.92),rgba(16,19,26,.5) 46%,transparent)}
.pillar.p1{left:-2vw}.pillar.p2{right:-2vw;
  background:linear-gradient(to left,rgba(5,6,10,.92),rgba(16,19,26,.5) 46%,transparent)}
.pillar:after{content:"";position:absolute;top:14%;bottom:22%;width:1px;
  background:linear-gradient(to bottom,transparent,rgba(198,220,240,.14) 30%,rgba(198,220,240,.14) 70%,transparent)}
.pillar.p1:after{right:26%}.pillar.p2:after{left:26%}
.cand{position:absolute;bottom:0;z-index:1;pointer-events:none;width:min(220px,18vw);height:min(340px,48vh)}
.cand.l{left:min(44px,3vw)}.cand.r{right:min(44px,3vw)}
.cand .halo{position:absolute;left:-40px;bottom:-30px;width:300px;height:300px;
  background:radial-gradient(circle,rgba(240,182,92,.16),transparent 64%);filter:blur(14px)}
.cand i{position:absolute;display:block;width:5px;height:16px;border-radius:50% 50% 42% 42%;
  background:radial-gradient(circle at 50% 72%,#fff4d4,#f2bd63 46%,rgba(216,140,40,.24) 80%,transparent);
  box-shadow:0 0 26px 10px rgba(242,189,99,.22),0 0 64px 26px rgba(242,189,99,.10)}
.cand b{position:absolute;display:block;width:6px;height:22px;background:linear-gradient(to bottom,rgba(226,210,186,.75),rgba(140,128,112,.35));
  border-radius:2px;box-shadow:0 -2px 8px rgba(240,182,92,.3)}
.fog{position:absolute;left:-14%;width:128%;height:30%;filter:blur(30px);
  background:linear-gradient(to bottom,transparent,rgba(120,140,168,.16),transparent)}
.fog.f1{top:46%}
.fog.f2{top:70%;height:28%;background:linear-gradient(to bottom,transparent,rgba(84,104,132,.18),transparent)}
.scene svg.grain{position:absolute;inset:0;width:100%;height:100%;opacity:.05;mix-blend-mode:overlay}
.vig{position:absolute;inset:0;pointer-events:none;
  background:
    radial-gradient(ellipse 76% 70% at 50% 44%,transparent 40%,rgba(2,3,6,.78) 100%),
    linear-gradient(to bottom,rgba(2,3,6,.62) 0%,transparent 20%,transparent 58%,rgba(2,3,6,.92) 100%)}
.veil{position:absolute;inset:0;z-index:1;pointer-events:none}
.veil.blood{background:radial-gradient(ellipse 70% 60% at 50% 52%,rgba(96,10,10,.34),transparent 68%),
  linear-gradient(to bottom,rgba(28,4,4,.55),rgba(12,2,3,.72))}

/* ---------------- 顶栏：返回 + 第 N 天 ｜ 居中胶囊 ｜ 倒计时 + 麦克风 ---------------- */
.topbar{position:relative;z-index:6;height:var(--tb);flex:none;display:flex;align-items:center;gap:clamp(8px,1.4vw,16px);
  padding:0 var(--pad);background:linear-gradient(to bottom,rgba(3,4,8,.88),rgba(3,4,8,.34) 62%,transparent)}
.tb-back{display:flex;align-items:center;gap:clamp(6px,1vw,12px);color:rgba(242,236,225,.72);min-width:0}
.tb-back svg{width:clamp(15px,1.6vw,19px);height:clamp(15px,1.6vw,19px);stroke:currentColor;flex:none}
.tb-day{font-size:var(--fs-day);letter-spacing:.1em;color:#f2ece1;line-height:1.25;white-space:nowrap}
.tb-day small{display:block;font-size:clamp(7.5px,.52vw,9px);letter-spacing:.22em;color:rgba(242,236,225,.38);margin-top:2px}
.tb-pill{position:absolute;left:50%;transform:translateX(-50%);padding:clamp(4px,.9vh,7px) clamp(12px,2.2vw,32px);border-radius:7px;
  background:rgba(9,11,17,.62);border:1px solid rgba(255,255,255,.13);max-width:44vw;overflow:hidden;text-overflow:ellipsis;
  font-size:var(--fs-pill);letter-spacing:.2em;color:#f5f0e5;white-space:nowrap;
  box-shadow:0 8px 28px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.07);backdrop-filter:blur(6px)}
.tb-mini{margin-left:auto;display:flex;gap:clamp(8px,1.4vw,16px);font-size:clamp(8.5px,.55vw,10px);
  letter-spacing:.16em;color:rgba(242,236,225,.36);white-space:nowrap}
.tb-clock{display:flex;align-items:center;gap:clamp(5px,.8vw,9px);font-family:Georgia,"Times New Roman",serif;
  font-size:var(--fs-day);letter-spacing:.04em;color:#efe6d4;flex:none}
.tb-mic{width:clamp(18px,2vw,23px);height:clamp(18px,2vw,23px);border-radius:50%;border:1px solid rgba(216,176,106,.42);
  display:flex;align-items:center;justify-content:center;color:#e6bd74;background:rgba(216,176,106,.10);flex:none}

/* ---------------- 主区 ---------------- */
.stage-body{position:relative;flex:1;min-height:0;z-index:2}

/* 座位轨：左右各 5，头像 + 座位号条，不在图上叠字 */
.rail{position:absolute;top:44%;transform:translateY(-50%);z-index:5;display:flex;flex-direction:column;
  gap:clamp(4px,.9vh,7px);width:var(--rail)}
.rail.l{left:clamp(5px,.7vw,9px)}.rail.r{right:clamp(5px,.7vw,9px);align-items:flex-end}
.tile{width:var(--rail);display:flex;flex-direction:column;gap:3px;position:relative}
.tf{position:relative;width:100%;height:var(--tile);border-radius:3px;overflow:hidden;background:#080a10;
  border:1px solid rgba(255,255,255,.10);box-shadow:0 10px 20px rgba(0,0,0,.55)}
.tf img{width:100%;height:100%;object-fit:cover;object-position:center 18%;display:block;
  filter:saturate(.9) brightness(.88) contrast(1.04)}
.tc{display:flex;align-items:center;justify-content:center;gap:3px;font-size:clamp(7px,.62vw,9px);
  letter-spacing:.02em;color:rgba(242,236,225,.44);white-space:nowrap;overflow:hidden}
.tc b{font-family:Georgia,serif;font-size:clamp(7.5px,.66vw,10px);color:rgba(242,236,225,.58)}
.tile.me .tf{border-color:rgba(216,176,106,.72);box-shadow:0 0 0 1px rgba(216,176,106,.3),0 10px 24px rgba(0,0,0,.6)}
.tile.me .tc b,.tile.me .tc{color:#e6bd74}
.tile.speaking .tf{border-color:#f4dcaa;box-shadow:0 0 0 2px rgba(244,220,170,.42),0 0 30px rgba(216,176,106,.45)}
.tile.speaking .tf img{filter:saturate(1) brightness(1.02)}
.tile.speaking .tc b,.tile.speaking .tc{color:#f4dcaa}
.tile.sel .tf{border-color:#d8b06a;box-shadow:0 0 0 2px rgba(216,176,106,.55),0 0 26px rgba(216,176,106,.3)}
.tile.sel .tc b,.tile.sel .tc{color:#f4dcaa}
.tile.can .tf{box-shadow:0 0 0 1px rgba(216,176,106,.22),0 10px 20px rgba(0,0,0,.5)}
.tile.dead .tf img{filter:grayscale(1) brightness(.4) contrast(.92)}
.tile.dead .tf:after{content:"";position:absolute;inset:0;background:rgba(4,5,9,.42)}
.tile .x{position:absolute;left:0;right:0;top:26%;z-index:3;text-align:center;
  font:700 clamp(16px,2.4vw,26px)/1 Georgia,serif;color:#c9392e;
  text-shadow:0 0 14px rgba(180,40,30,.85),0 2px 6px rgba(0,0,0,.9)}
.tile .tag{position:absolute;left:0;bottom:0;z-index:3;width:100%;text-align:center;
  font-size:clamp(6px,.52vw,8px);letter-spacing:.02em;padding:1px 0;color:#e9c179;background:rgba(6,7,12,.84);
  border-top:1px solid rgba(216,176,106,.32);white-space:nowrap;overflow:hidden}
.tile.dis{opacity:.4}

/* 舞台：模糊背景立绘 + 主立绘 + 轮廓光 */
.portrait{position:absolute;inset:0;z-index:1;pointer-events:none;overflow:hidden}
.portrait .pbg{position:absolute;left:50%;bottom:-16%;transform:translateX(-50%);height:178%;width:auto;
  filter:blur(40px) brightness(.34) saturate(.75);opacity:.7}
.portrait .pmain{position:absolute;left:50%;bottom:-6%;transform:translateX(-50%);height:110%;width:auto;
  -webkit-mask-image:radial-gradient(ellipse 50% 54% at 50% 42%,#000 6%,rgba(0,0,0,.92) 30%,rgba(0,0,0,.52) 58%,rgba(0,0,0,.16) 82%,rgba(0,0,0,0) 100%);
  mask-image:radial-gradient(ellipse 50% 54% at 50% 42%,#000 6%,rgba(0,0,0,.92) 30%,rgba(0,0,0,.52) 58%,rgba(0,0,0,.16) 82%,rgba(0,0,0,0) 100%);
  filter:contrast(1.08) saturate(1.04) brightness(.99) drop-shadow(0 12px 34px rgba(0,0,0,.6))}
.portrait .rim{position:absolute;left:50%;top:6%;transform:translateX(-50%);width:54%;height:66%;
  background:radial-gradient(ellipse at 50% 34%,rgba(255,212,156,.20),transparent 62%);filter:blur(26px);mix-blend-mode:screen}
.portrait:after{content:"";position:absolute;inset:0;
  background:radial-gradient(ellipse 46% 50% at 50% 40%,transparent 40%,rgba(4,5,10,.26) 88%,rgba(4,5,10,.4) 100%)}
.portrait.cold .pmain{filter:contrast(1.08) saturate(.82) brightness(.92) hue-rotate(-8deg)}
.portrait.cold .rim{background:radial-gradient(ellipse at 50% 34%,rgba(198,74,60,.22),transparent 62%)}

/* 底部：字幕历史 + 字幕条 + 波形 */
.subb{position:absolute;left:50%;transform:translateX(-50%);bottom:var(--bottom);width:var(--subw);z-index:6;
  display:flex;flex-direction:column;gap:clamp(5px,1vh,9px);pointer-events:none}
.subh{display:flex;flex-direction:column;gap:4px;padding:0 4px}
.sub-line{font-size:clamp(9.5px,.75vw,13px);line-height:1.5;color:rgba(242,236,225,.34)}
.sub-line b{color:rgba(244,220,170,.5);font-weight:400}
.sub-now{border-radius:5px;padding:clamp(9px,1.5vh,13px) clamp(12px,1.8vw,22px);
  font-size:var(--fs-sub);line-height:1.62;color:#f7f1e6;
  background:linear-gradient(180deg,rgba(8,10,16,.78),rgba(8,10,16,.9));
  border:1px solid rgba(255,255,255,.11);border-top-color:rgba(244,220,170,.26);
  box-shadow:0 12px 34px rgba(0,0,0,.6),inset 0 1px 0 rgba(255,255,255,.06);backdrop-filter:blur(5px)}
.sub-now b{color:#f4dcaa;font-weight:400}
.sub-now .cursor{display:inline-block;width:2px;height:1.05em;margin-left:3px;vertical-align:-2px;
  background:#f4dcaa;box-shadow:0 0 10px #f4dcaa}
.wave{display:flex;align-items:center;gap:clamp(7px,1vw,12px);padding:0 clamp(4px,.8vw,12px);height:clamp(30px,4.6vh,38px)}
.wave .mic{width:clamp(20px,2.4vw,27px);height:clamp(20px,2.4vw,27px);flex:none;border-radius:50%;
  border:1px solid rgba(216,176,106,.46);display:flex;align-items:center;justify-content:center;
  color:#e9c179;background:rgba(216,176,106,.10);box-shadow:0 0 18px rgba(216,176,106,.20)}
.bars{flex:1;display:flex;align-items:center;gap:2px;height:26px;overflow:hidden;
  -webkit-mask-image:linear-gradient(90deg,transparent,#000 5%,#000 95%,transparent);
  mask-image:linear-gradient(90deg,transparent,#000 5%,#000 95%,transparent)}
.bars i{flex:1;min-width:1px;border-radius:1px;
  background:linear-gradient(to top,rgba(216,176,106,.18),rgba(244,220,170,.9))}
.wave .t{font-family:Georgia,serif;font-size:clamp(10px,.9vw,14px);color:rgba(242,236,225,.5);letter-spacing:.06em;white-space:nowrap}

/* 底部行动条 */
.actbar{position:absolute;left:0;right:0;bottom:clamp(28px,5.6vh,44px);z-index:7;display:grid;
  grid-template-columns:1fr auto 1fr;align-items:center;gap:clamp(8px,1.2vw,14px);padding:0 var(--actpad)}
.actbar .left{display:flex;align-items:center;gap:10px;justify-self:start;min-width:0}
.actbar .grp{display:flex;align-items:center;gap:clamp(7px,1vw,13px);flex-wrap:wrap;justify-content:center}
.actbar .hint{max-width:min(300px,26vw);text-align:right;justify-self:end}
.chip-rec{display:inline-flex;align-items:center;gap:8px;height:clamp(24px,3.4vh,30px);padding:0 clamp(8px,1vw,12px);
  border-radius:4px;font-size:var(--fs-sm);letter-spacing:.12em;color:rgba(242,236,225,.5);
  border:1px solid rgba(255,255,255,.09);background:rgba(8,10,16,.6);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chip-rec i{width:5px;height:5px;border-radius:50%;background:#d8b06a;box-shadow:0 0 8px #d8b06a;flex:none}
.btn{height:clamp(34px,5.2vh,44px);min-width:clamp(96px,11vw,148px);padding:0 clamp(12px,1.8vw,26px);border-radius:4px;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;font-family:inherit;
  font-size:clamp(12px,1vw,14px);letter-spacing:.13em;color:#e9e1d0;border:1px solid rgba(255,255,255,.17);
  background:linear-gradient(180deg,rgba(30,33,42,.94),rgba(9,11,17,.95));
  box-shadow:0 12px 28px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.09);cursor:pointer;white-space:nowrap}
.btn.gold{border-color:rgba(244,220,170,.72);color:#1b1408;font-weight:700;
  background:linear-gradient(180deg,#f7e0b2,#d3a75d 56%,#a97b34);
  box-shadow:0 12px 30px rgba(216,176,106,.30),inset 0 1px 0 rgba(255,255,255,.55)}
.btn.danger{border-color:rgba(190,60,50,.66);color:#f2ada4;
  background:linear-gradient(180deg,rgba(84,18,15,.95),rgba(26,7,7,.96))}
.btn.ghost{border-color:rgba(255,255,255,.10);color:rgba(233,225,208,.6);
  background:rgba(8,10,16,.5);box-shadow:none}
.btn.off{opacity:.34;cursor:default}
.btn.f1{min-width:clamp(80px,9vw,130px)}.btn.sm{height:26px;min-width:0;padding:0 12px;
  font-size:11.5px;letter-spacing:.1em}
.statusbar{position:absolute;left:0;right:0;bottom:clamp(6px,1.4vh,16px);text-align:center;
  font-size:clamp(8.5px,.62vw,10.5px);letter-spacing:.14em;color:rgba(242,236,225,.34);z-index:7}
.statusbar b{color:#e6bd74;font-weight:400}

/* 面板型：暗玻璃 sheet */
.sheet{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:8;
  max-height:calc(100% - clamp(76px,13vh,104px));
  width:min(952px,92vw);display:flex;flex-direction:column;gap:clamp(7px,1.4vh,13px);
  padding:clamp(12px,1.8vw,20px) clamp(14px,2vw,26px);border-radius:6px;overflow:auto;
  background:linear-gradient(180deg,rgba(10,12,19,.84),rgba(5,6,11,.92));
  border:1px solid rgba(255,255,255,.10);
  box-shadow:0 34px 90px rgba(0,0,0,.72),inset 0 1px 0 rgba(255,255,255,.07);backdrop-filter:blur(9px)}
.sheet.narrow{width:min(868px,76vw)}
.sheet h3{font-size:clamp(12.5px,1.2vw,15px);font-weight:400;letter-spacing:.16em;color:#f4dcaa}
.sheet .sec{font-size:clamp(8px,.68vw,10px);letter-spacing:.2em;color:rgba(242,236,225,.32)}
.hr{height:1px;flex:none;background:linear-gradient(90deg,transparent,rgba(216,176,106,.28) 18%,rgba(216,176,106,.28) 82%,transparent)}
.hint{font-size:var(--fs-sm);color:rgba(242,236,225,.38);line-height:1.7}
.hint b{color:#e6bd74;font-weight:400}
.prompt{font-size:clamp(13px,1.5vw,16px);color:#f4efe4}
.prompt b{color:#f4dcaa;font-weight:400}

/* 票型 */
.vcard{display:flex;flex-direction:column;gap:2px}
.vrow{display:flex;align-items:center;gap:clamp(8px,1.2vw,12px);padding:clamp(6px,1vh,9px) 10px;
  border-bottom:1px solid rgba(255,255,255,.06)}
.vrow:last-child{border-bottom:none}
.vrow.out{background:linear-gradient(90deg,rgba(185,58,48,.20),rgba(185,58,48,.03));border-bottom-color:rgba(185,58,48,.35)}
.vt{display:flex;align-items:center;gap:10px;min-width:clamp(110px,15vw,170px)}
.vav{width:clamp(22px,2.6vw,30px);height:clamp(22px,2.6vw,30px);border-radius:2px;object-fit:cover;
  object-position:center 18%;display:block;border:1px solid rgba(216,176,106,.42);filter:saturate(.9) brightness(.9)}
.vname{font-size:clamp(11px,.95vw,13px);color:#ede6d7}
.vrow.out .vname{color:#e88f86}
.vsub{font-size:clamp(7.5px,.66vw,9.5px);color:rgba(242,236,225,.34);letter-spacing:.12em;margin-top:1px}
.voters{flex:1;display:flex;flex-wrap:wrap;gap:5px}
.vchip{font-size:clamp(8.5px,.72vw,10px);padding:1px 7px;border-radius:3px;background:rgba(255,255,255,.05);
  border:1px solid rgba(255,255,255,.1);color:rgba(242,236,225,.58)}
.vcount{min-width:clamp(42px,4.6vw,56px);text-align:right;font-family:Georgia,serif;
  font-size:clamp(12px,1.3vw,16px);color:#f4dcaa;white-space:nowrap}

/* 角色小卡（女巫毒药目标等），不叠文字 */
.pcard{display:inline-flex;align-items:center;justify-content:center;height:clamp(26px,3.6vh,32px);
  padding:0 clamp(9px,1vw,13px);border-radius:3px;border:1px solid rgba(255,255,255,.13);
  background:rgba(14,17,24,.82);color:#ddd6c7;font:inherit;font-size:clamp(10.5px,.85vw,12px);
  letter-spacing:.06em;cursor:pointer}
.pcard.selected{border-color:#d8b06a;color:#f4dcaa;box-shadow:0 0 0 1px rgba(216,176,106,.5),0 0 18px rgba(216,176,106,.24)}
.pcard:disabled{opacity:.45}
.witch-target{display:flex;flex-wrap:wrap;gap:7px}
.witch-mode{display:flex;gap:clamp(6px,.9vw,10px);flex-wrap:wrap;justify-content:center}
.witch-mode button{height:clamp(34px,5.2vh,44px);min-width:clamp(84px,10vw,140px);padding:0 clamp(10px,1.6vw,22px);
  border-radius:4px;border:1px solid rgba(255,255,255,.15);
  background:linear-gradient(180deg,rgba(28,31,40,.94),rgba(9,11,17,.95));color:#e2dacb;font:inherit;
  font-size:clamp(11.5px,.95vw,13.5px);letter-spacing:.1em;cursor:pointer;box-shadow:0 10px 24px rgba(0,0,0,.5)}
.witch-mode button.active{border-color:rgba(244,220,170,.72);color:#1b1408;font-weight:700;
  background:linear-gradient(180deg,#f7e0b2,#d3a75d 56%,#a97b34);
  box-shadow:0 12px 26px rgba(216,176,106,.3),inset 0 1px 0 rgba(255,255,255,.5)}
.witch-mode button:disabled{opacity:.4}
.privcard{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(var(--bottom) + clamp(56px,10vh,104px));
  width:min(560px,72vw);z-index:6;display:flex;flex-direction:column;gap:clamp(6px,1.2vh,11px);
  padding:clamp(10px,1.6vh,15px) clamp(12px,1.8vw,18px);border-radius:5px;
  background:linear-gradient(180deg,rgba(10,12,19,.86),rgba(6,7,12,.9));
  border:1px solid rgba(216,176,106,.24);box-shadow:0 16px 44px rgba(0,0,0,.6);backdrop-filter:blur(6px)}
.priv-row{display:flex;align-items:center;gap:clamp(7px,1vw,12px)}
.seal{width:clamp(32px,3.8vw,46px);height:clamp(32px,3.8vw,46px);flex:none;border-radius:50%;
  border:1px solid rgba(216,176,106,.45);display:flex;align-items:center;justify-content:center;
  color:#f4dcaa;font-size:clamp(14px,1.6vw,19px);background:radial-gradient(circle,rgba(216,176,106,.16),transparent 70%)}
.priv-label{font-size:clamp(7.5px,.62vw,9.5px);letter-spacing:.2em;color:#d8b06a}
.priv-name{font-size:clamp(16px,2vw,23px);letter-spacing:.1em;color:#f6efdf}
.priv-note{font-size:var(--fs-sm);color:rgba(242,236,225,.4)}

/* 夜间等待 */
.night-center{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:5;text-align:center;width:90%}
.night-orbit{width:clamp(96px,13vw,168px);height:clamp(96px,13vw,168px);border:1px solid rgba(216,176,106,.22);
  border-radius:50%;display:flex;align-items:center;justify-content:center;position:relative;margin:0 auto;
  box-shadow:0 0 90px rgba(150,180,220,.16),inset 0 0 60px rgba(120,150,190,.12)}
.night-orbit:before,.night-orbit:after{content:"";position:absolute;border:1px solid rgba(216,176,106,.13);border-radius:50%}
.night-orbit:before{inset:9%}.night-orbit:after{inset:18%}
.night-moon{width:40%;height:40%;border-radius:50%;color:#f4dcaa;font-size:clamp(16px,2.2vw,28px);
  display:flex;align-items:center;justify-content:center;
  background:radial-gradient(circle at 38% 32%,rgba(244,220,170,.5),rgba(216,176,106,.12) 62%,rgba(216,176,106,.05));
  box-shadow:0 0 40px rgba(226,206,168,.32)}
.night-title{font-size:clamp(20px,3vw,34px);font-weight:400;letter-spacing:.24em;color:#f2e6c9;
  margin-top:clamp(10px,2.4vh,22px);text-shadow:0 6px 34px rgba(180,200,230,.4)}
.night-sub{font-size:clamp(9px,.85vw,12px);letter-spacing:.28em;color:rgba(242,236,225,.42);margin-top:8px}
.night-track{width:clamp(140px,22vw,260px);height:1px;background:rgba(216,176,106,.16);
  margin:clamp(12px,3vh,26px) auto 0;position:relative;overflow:hidden}
.night-track:after{content:"";position:absolute;left:0;top:0;width:44%;height:100%;
  background:linear-gradient(90deg,rgba(216,176,106,.05),#f4dcaa);box-shadow:0 0 14px rgba(244,220,170,.6)}
.night-step{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:14px;
  font-size:var(--fs-sm);letter-spacing:.18em;color:rgba(242,236,225,.42)}
.night-step i{width:5px;height:5px;border-radius:50%;background:#d8b06a;box-shadow:0 0 10px #d8b06a}

/* 表单：请柬 / 身份牌 */
.contract{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:8;width:min(870px,92vw);
  max-height:calc(100% - 16px);overflow:auto;
  padding:clamp(14px,2.6vh,26px) clamp(14px,2.6vw,34px);border-radius:4px;
  background:linear-gradient(180deg,rgba(10,12,19,.9),rgba(5,6,11,.94));
  border:1px solid rgba(216,176,106,.24);box-shadow:0 34px 90px rgba(0,0,0,.72)}
.contract:before{content:"";position:absolute;inset:9px;border:1px solid rgba(216,176,106,.12);border-radius:2px;pointer-events:none}
.contract h1{font-size:clamp(20px,3.2vw,30px);font-weight:400;letter-spacing:.38em;color:#f4dcaa;text-align:center;
  text-shadow:0 6px 34px rgba(216,176,106,.35)}
.contract .sub{text-align:center;color:rgba(242,236,225,.42);margin:6px 0 clamp(10px,2vh,18px);
  font-size:clamp(8.5px,.72vw,11px);letter-spacing:.22em}
.contract .fld{display:flex;gap:clamp(8px,1.2vw,16px);align-items:flex-start;margin-bottom:clamp(8px,1.4vh,12px);flex-wrap:wrap}
.contract .lb{width:clamp(48px,6vw,72px);flex:none;color:#d8b06a;padding-top:5px;
  font-size:clamp(9px,.72vw,11px);letter-spacing:.16em}
.opt{padding:clamp(3px,.6vh,5px) clamp(8px,1vw,15px);border-radius:3px;border:1px solid rgba(255,255,255,.12);
  background:rgba(255,255,255,.03);font-size:clamp(10.5px,.9vw,12.5px);color:rgba(242,236,225,.56);letter-spacing:.06em;white-space:nowrap}
.opt.on{border-color:rgba(216,176,106,.66);background:rgba(216,176,106,.14);color:#f4dcaa;
  box-shadow:0 0 18px rgba(216,176,106,.16)}
.opt.dis{opacity:.34}
.rcard{width:min(300px,44vw);min-width:200px;padding:clamp(7px,1.2vh,10px) clamp(9px,1vw,13px);border-radius:3px;
  border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.03)}
.rcard.on{border-color:rgba(216,176,106,.6);background:linear-gradient(120deg,rgba(216,176,106,.16),rgba(216,176,106,.03))}
.rcard .rt{font-size:clamp(11px,.95vw,12.5px);color:#ede6d7;letter-spacing:.04em}
.rcard .rd{font-size:var(--fs-sm);color:rgba(242,236,225,.36);margin-top:3px;line-height:1.6}
.sw{display:inline-flex;align-items:center;gap:7px;font-size:clamp(10px,.85vw,11.5px);margin-right:clamp(10px,1.6vw,20px);
  color:rgba(242,236,225,.5)}
.sw i{width:26px;height:14px;border-radius:8px;background:linear-gradient(90deg,#a97b34,#f0d69f);position:relative;display:inline-block;flex:none}
.sw i:after{content:"";position:absolute;right:2px;top:2px;width:10px;height:10px;border-radius:50%;background:#0a0c12}
.sw.off i{background:rgba(216,176,106,.18)}
.sw.off i:after{left:2px;right:auto;background:#7d7768}
.seal-round{width:clamp(62px,7vw,92px);height:clamp(62px,7vw,92px);border-radius:50%;flex:none;
  display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.3;
  font-size:clamp(11px,1.2vw,15px);letter-spacing:.12em;color:#f7e6c0;
  background:radial-gradient(circle at 35% 30%,#c9534a,#8c1f1a 62%,#5e1210);
  box-shadow:0 12px 34px rgba(150,30,24,.5),inset 0 0 0 4px rgba(247,230,192,.22)}
.seal-round small{display:block;font-size:clamp(6.5px,.6vw,9px);letter-spacing:.24em;opacity:.85;margin-top:2px}

.reveal{position:absolute;inset:0;z-index:6;display:flex;align-items:center;justify-content:center;
  gap:clamp(16px,3.6vw,48px);padding:var(--pad)}
.backcard{width:clamp(110px,15vw,180px);height:clamp(150px,21vw,250px);border-radius:12px;
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:#c9a25c;position:relative;
  background:linear-gradient(160deg,rgba(26,24,42,.96),rgba(10,10,18,.98));
  border:1px solid rgba(216,176,106,.32);box-shadow:0 20px 50px rgba(0,0,0,.65);flex:none}
.backcard:after{content:"";position:absolute;inset:8%;border:1px solid rgba(216,176,106,.16);border-radius:10px}
.backcard .bt{font-size:clamp(10px,1vw,12.5px);letter-spacing:.2em}
.backcard .bs{font-size:clamp(8px,.7vw,10px);color:rgba(242,236,225,.36);letter-spacing:.16em}
.rcard2{width:min(620px,64vw);border-radius:12px;padding:1px;
  background:linear-gradient(160deg,rgba(244,220,170,.5),rgba(216,176,106,.1) 45%,rgba(244,220,170,.36));
  box-shadow:0 28px 84px rgba(0,0,0,.72),0 0 70px rgba(216,176,106,.1)}
.rcard2 .inner{border-radius:11px;padding:clamp(14px,2.4vh,24px) clamp(16px,2.4vw,30px);
  background:linear-gradient(160deg,rgba(16,18,28,.98),rgba(6,7,12,.99) 70%)}
.rcard2 .lab{font-size:clamp(8px,.68vw,10px);letter-spacing:.26em;color:rgba(216,176,106,.76)}
.rcard2 .row{display:flex;align-items:center;gap:clamp(9px,1.2vw,15px);margin-top:clamp(8px,1.4vh,12px)}
.rtile{width:clamp(36px,4.4vw,54px);height:clamp(36px,4.4vw,54px);border-radius:8px;
  display:flex;align-items:center;justify-content:center;color:#fff;font-size:clamp(16px,2vw,23px);flex:none;
  box-shadow:0 10px 26px rgba(0,0,0,.55),inset 0 0 0 1px rgba(255,255,255,.18)}
.rname{font-size:clamp(18px,2.4vw,27px);letter-spacing:.12em;color:#f6efdf}
.rdesc{margin-top:clamp(8px,1.4vh,14px);font-size:clamp(10.5px,.9vw,13px);line-height:1.85;color:rgba(242,236,225,.6)}
.rfoot{margin-top:clamp(8px,1.4vh,14px);padding-top:10px;border-top:1px solid rgba(216,176,106,.2);
  font-size:var(--fs-sm);color:rgba(242,236,225,.36);display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}

/* 表格 / 时间轴 */
.tbl{width:100%;border-collapse:collapse;font-size:clamp(10.5px,.85vw,12.5px)}
.tbl th{text-align:left;font-weight:400;font-size:clamp(7.5px,.66vw,9.5px);letter-spacing:.2em;
  color:rgba(242,236,225,.32);padding:5px 9px;border-bottom:1px solid rgba(255,255,255,.1);white-space:nowrap}
.tbl td{padding:clamp(3px,.6vh,5px) 9px;border-bottom:1px solid rgba(255,255,255,.055);color:#e2dbcc}
.tbl tr:last-child td{border-bottom:none}
.tbl .wolf{color:#e88f86}
.tbl .dim{color:rgba(242,236,225,.34)}
.win{font-family:inherit;font-size:clamp(19px,2.8vw,32px);letter-spacing:.18em;color:#f4dcaa;
  text-shadow:0 8px 44px rgba(244,220,170,.4)}
.tl-day{margin-bottom:clamp(5px,1vh,9px)}
.tl-day .dh{font-size:clamp(8.5px,.72vw,11px);letter-spacing:.2em;color:#d8b06a;margin-bottom:3px}
.tl-day .li{font-size:clamp(10px,.82vw,12px);color:rgba(242,236,225,.55);padding-left:13px;
  margin-bottom:2px;border-left:1px solid rgba(216,176,106,.24)}
.tl-day .li.mute{color:rgba(242,236,225,.3)}
.sum{font-size:clamp(9.5px,.82vw,12px);color:rgba(242,236,225,.55);margin-bottom:6px;line-height:1.7}
.sum b{color:#d8b06a;font-weight:400}
.ev{display:flex;gap:8px;font-size:clamp(9.5px,.8vw,11.5px);line-height:1.6;color:rgba(242,236,225,.62)}
.ev .ic{flex:none;color:#d8b06a;opacity:.9}
.ev.wolf .ic{color:#e2685e}
.ev.mute{color:rgba(242,236,225,.3)}
.two{display:grid;grid-template-columns:minmax(0,1fr) clamp(200px,26vw,320px);
  gap:clamp(12px,1.8vw,22px);min-height:0;flex:1}

/* 流转图 */
.flow{position:absolute;inset:0;z-index:6;padding:clamp(10px,2vh,22px) clamp(12px,2.6vw,34px);
  display:flex;flex-direction:column;gap:clamp(6px,1.2vh,13px);overflow:auto}
.flow h2{font-size:clamp(14px,2vw,21px);font-weight:400;letter-spacing:.24em;color:#f4dcaa}
.frow{display:flex;align-items:center;gap:clamp(5px,.9vw,11px);flex-wrap:wrap}
.fbox{padding:clamp(5px,1vh,9px) clamp(8px,1.2vw,15px);border-radius:3px;border:1px solid rgba(255,255,255,.1);
  background:rgba(255,255,255,.03);font-size:clamp(9.5px,.85vw,12px);text-align:center;
  min-width:clamp(78px,11vw,126px);color:rgba(242,236,225,.55)}
.fbox b{display:block;font-size:clamp(10.5px,.95vw,13px);color:#ede6d7;font-weight:400;letter-spacing:.04em}
.fbox span{font-size:clamp(6.5px,.55vw,9px);color:rgba(242,236,225,.3);letter-spacing:.18em}
.fbox.main{border-color:rgba(216,176,106,.6);background:linear-gradient(120deg,rgba(216,176,106,.18),rgba(216,176,106,.03));
  box-shadow:0 0 26px rgba(216,176,106,.16)}
.fbox.main b{color:#f4dcaa}
.fbox.dim{background:transparent;border-style:dashed;opacity:.72}
.arrow{color:rgba(216,176,106,.5);font-size:15px}
.legend{display:flex;gap:clamp(8px,1.6vw,20px);font-size:clamp(8.5px,.78vw,11px);
  color:rgba(242,236,225,.42);flex-wrap:wrap}

/* 调试抽屉 */
.mask{position:absolute;inset:0;background:rgba(3,4,8,.66);z-index:9;backdrop-filter:blur(2px)}
.drawer{position:absolute;right:0;top:0;bottom:0;width:min(470px,86vw);z-index:10;
  padding:clamp(10px,1.8vh,16px) clamp(12px,1.8vw,20px) 12px;overflow:auto;
  background:linear-gradient(to left,rgba(8,10,16,.99),rgba(8,10,16,.94));
  border-left:1px solid rgba(216,176,106,.18);box-shadow:-24px 0 70px rgba(0,0,0,.65)}
.drawer h4{font-size:var(--fs-sm);letter-spacing:.22em;color:#d8b06a;margin:10px 0 6px}
.drawer h4:first-child{margin-top:0}
.kv{display:flex;gap:9px;align-items:center;font-size:clamp(10px,.85vw,11.5px);margin-bottom:6px;
  color:rgba(242,236,225,.6);flex-wrap:wrap}
.kv .k{width:clamp(38px,4vw,54px);flex:none;color:rgba(242,236,225,.32);letter-spacing:.1em}
.selbox{padding:2px 9px;border-radius:3px;border:1px solid rgba(255,255,255,.12);
  background:rgba(255,255,255,.04);font-size:clamp(10px,.85vw,11.5px)}
.dlog{font-family:Consolas,monospace;font-size:clamp(9px,.72vw,10.5px);color:rgba(242,236,225,.4);line-height:1.85}
.dlog .ok{color:#5cb98a}.dlog .to{color:#e29b57}

/* 提示条 / 弹层 */
.notice{position:absolute;left:50%;transform:translateX(-50%);top:clamp(6px,1.6vh,14px);
  width:min(600px,90vw);z-index:12;display:flex;flex-direction:column;gap:7px}
.nt{display:flex;align-items:center;gap:9px;padding:clamp(5px,1vh,8px) clamp(9px,1.2vw,14px);
  border-radius:3px;font-size:var(--fs-sm);background:rgba(8,10,16,.94);
  border:1px solid rgba(255,255,255,.1);color:#eee7d8;box-shadow:0 12px 30px rgba(0,0,0,.55)}
.nt .dot{width:6px;height:6px;border-radius:50%;background:#d8b06a;flex:none;box-shadow:0 0 10px #d8b06a}
.nt.warn{border-color:rgba(226,155,87,.5)}.nt.warn .dot{background:#e29b57;box-shadow:0 0 10px #e29b57}
.nt.err{border-color:rgba(185,58,48,.6)}.nt.err .dot{background:#c9392e;box-shadow:0 0 10px #c9392e}
.nt .more{margin-left:auto;color:rgba(216,176,106,.7);font-size:clamp(7.5px,.6vw,10px);letter-spacing:.16em}
.modal{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(440px,90vw);z-index:11;
  padding:clamp(12px,2vh,20px) clamp(14px,2vw,24px);border-radius:5px;
  background:linear-gradient(160deg,rgba(14,16,24,.99),rgba(6,7,12,.99));
  border:1px solid rgba(216,176,106,.24);box-shadow:0 34px 80px rgba(0,0,0,.72)}
.modal .mh{font-size:clamp(12.5px,1.2vw,15px);letter-spacing:.18em;color:#f4dcaa;margin-bottom:10px}
.modal .mb{font-size:var(--fs-sm);color:rgba(242,236,225,.5);margin-bottom:16px;line-height:1.8}
.modal .mf{display:flex;gap:9px;justify-content:flex-end;flex-wrap:wrap}

/* ---------------- 响应式断点：同一套风格，只改排布 ---------------- */
/* 窄屏 / 竖屏：舞台更高、字幕更宽、按钮换行、面板整宽 */
@media (max-aspect-ratio:1/1){
  .frame{--rail:clamp(38px,11vw,54px);--tile:calc(var(--rail)*.9);
    --subw:min(560px,92vw);--bottom:clamp(104px,16vh,150px);--actpad:clamp(10px,4vw,40px)}
  .rail{gap:2px;top:41%}
  .tb-clock{margin-left:auto}
  .portrait .pmain{height:106%;bottom:-4%}
  .portrait .pbg{height:190%}
  .actbar{grid-template-columns:1fr;justify-items:center;gap:8px}
  .actbar .left{justify-self:center}
  .actbar .hint{display:none}
  .actbar .right{justify-self:center;text-align:center;max-width:none;max-width:92vw}
  .actbar .grp{flex-wrap:wrap}
  .sheet,.sheet.narrow{width:94vw}
  .two{grid-template-columns:1fr}
  .two > *:last-child{border-top:1px solid rgba(255,255,255,.07);padding-top:10px}
  .tb-mini{display:none}
  .tb-pill{max-width:52vw}
  .reveal{flex-direction:column}
  .rcard2{width:92vw}
  .privcard{bottom:calc(var(--bottom) + 64px);width:92vw}
  .fbox{min-width:clamp(64px,17vw,110px)}
}
/* 超窄：缩字号、隐藏座位名、表格收列 */
@media (max-width:600px){
  .frame{--fs:11px;--fs-sub:14px;--fs-day:15px;--fs-pill:12.5px;--tile:calc(var(--rail)*.86)}
  .portrait .pmain{height:96%;bottom:2%;width:auto}
  .tc{display:none}
  .tile .tag{font-size:5.5px}
  .col-note{display:none}
  .tbl th,.tbl td{padding:4px 6px}
  .sub-line{font-size:9px}
  .btn{letter-spacing:.08em;min-width:84px;padding:0 12px}
  .chip-rec{display:none}
  .flow .legend{font-size:8px}
  .drawer{width:100%}
  .dlog{font-size:8.5px}
}
@media (max-height:560px){
  .frame{--bottom:96px;--tb:46px}
  .subh{display:none}
  .tb-day small{display:none}
  .portrait .pmain{height:118%}
}
`;
/* ------------------------------ 组件 ------------------------------ */
const micSvg = `<svg width="12" height="15" viewBox="0 0 12 15" fill="none">
  <rect x="3.4" y="1" width="5.2" height="8" rx="2.6" stroke="currentColor" stroke-width="1.2"/>
  <path d="M1 7.4a5 5 0 0 0 10 0M6 12.4V14" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>`;

const av = (i, size, cls = 'av') =>
  `<img class="${cls}" style="width:${size}px;height:${size}px" src="../../avatars/${FILES[i % 10]}.png" alt="">`;

/* 座位轨：左 1–5 / 右 6–10 */
function tile(i, o = {}) {
  const cls = ['tile', o.me ? 'me' : '', o.speak ? 'speaking' : '', o.dead ? 'dead' : '',
    o.can ? 'can' : '', o.sel ? 'sel' : '', o.dis ? 'dis' : ''].filter(Boolean).join(' ');
  const tag = o.tag ? `<span class="tag">${o.tag}</span>` : '';
  return `<div class="${cls}">
    <div class="tf"><img src="../../avatars/${FILES[i % 10]}.png" alt="">${o.dead ? '<span class="x">✕</span>' : ''}${tag}</div>
    <div class="tc"><b>${String(i + 1).padStart(2, '0')}</b>${NAMES[i % 10]}</div>
  </div>`;
}
const rail = (list = {}, side = 'l') => {
  const seats = side === 'l' ? [0, 1, 2, 3, 4] : [5, 6, 7, 8, 9];
  return `<div class="rail ${side}">${seats.map((i) => tile(i, list[i] || {})).join('')}</div>`;
};
const rails = (list = {}) => rail(list, 'l') + rail(list, 'r');

function topbar({ day = '02', alive = '9/10', phase = '白天发言', clock = '01:28', badge = '', mini = ['事件流 12', '设置', '退出'] }) {
  return `<div class="topbar">
    <div class="tb-back">
      <svg viewBox="0 0 24 24" fill="none"><path d="M15.5 4 L7.5 12 L15.5 20" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <div class="tb-day">第 ${day} 天<small>DAY ${day} · 存活 ${alive}${badge ? ` · 警徽 ${badge}` : ''}</small></div>
    </div>
    <div class="tb-pill">${phase}</div>
    <div class="tb-mini">${mini.map((m) => `<span>${m}</span>`).join('')}</div>
    <div class="tb-clock"><span>${clock}</span><span class="tb-mic">${micSvg}</span></div>
  </div>`;
}

/* 场景：尖拱窗 + 光柱 + 石地 + 烛台 + 雾 + 颗粒 + 暗角 */
function scene({ candles = true } = {}) {
  const flame = (l, b, k = 1) => `<i style="left:${l}px;bottom:${b}px;${k === 1 ? '' : `transform:scale(${k})`}"></i><b style="left:${l + 0}px;bottom:${b - 20}px"></b>`;
  const cand = (side) => `<div class="cand ${side}"><div class="halo"></div>
    ${flame(96, 58)}${flame(150, 96, 0.86)}${flame(58, 104, 0.78)}${flame(120, 140, 0.9)}</div>`;
  return `<div class="scene">
    <div class="win"></div>
    <div class="pillar p1"></div><div class="pillar p2"></div>
    <svg class="tracery" viewBox="0 0 780 560" fill="none">
      <path d="M182 560 V226 Q182 126 390 62 Q598 126 598 226 V560" stroke="rgba(198,220,240,.26)" stroke-width="3"/>
      <path d="M218 560 V240 Q218 156 390 104 Q562 156 562 240 V560" stroke="rgba(198,220,240,.16)" stroke-width="2"/>
      <path d="M390 62 V560 M312 118 V560 M468 118 V560" stroke="rgba(198,220,240,.12)" stroke-width="2"/>
      <path d="M250 316 Q390 250 530 316" stroke="rgba(198,220,240,.14)" stroke-width="2"/>
      <circle cx="390" cy="196" r="36" stroke="rgba(198,220,240,.14)" stroke-width="2"/>
      <path d="M390 160 V232 M354 196 H426" stroke="rgba(198,220,240,.1)" stroke-width="2"/>
    </svg>
    <div class="shaft s1"></div><div class="shaft s2"></div>
    <div class="floor"></div>
    ${candles ? cand('l') + cand('r') : ''}
    <div class="fog f1"></div><div class="fog f2"></div>
    <svg class="grain"><filter id="gr"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3"/></filter>
      <rect width="100%" height="100%" filter="url(#gr)"/></svg>
    <div class="vig"></div>
  </div>`;
}

/* 立绘：模糊背景 + 主立绘 + 轮廓光 */
const portrait = (i, cls = '') => `<div class="portrait ${cls}">
  <img class="pbg" src="../../portraits/${FILES[i % 10]}.png" alt="">
  <img class="pmain" src="../../portraits/${FILES[i % 10]}.png" alt="">
  <div class="rim"></div>
</div>`;

const waveBars = (n = 84) => Array.from({ length: n }, (_, i) => {
  const h = 3 + Math.round(20 * Math.abs(Math.sin(i * 0.61)) * (0.5 + 0.5 * Math.sin(i * 0.17)));
  const hot = i > n * 0.3 && i < n * 0.52;
  return `<i style="height:${Math.max(3, Math.min(24, h))}px;opacity:${hot ? 0.92 : 0.4}"></i>`;
}).join('');

const wave = (t = '语音波形 · 45ms/字') => `<div class="wave">
  <span class="mic">${micSvg}</span><div class="bars">${waveBars()}</div><span class="t">${t}</span></div>`;

/* 底部字幕区 */
const subb = ({ hist = [], now = '', bars = true, waveText, extra = '' }) => `<div class="subb">
  ${hist.length ? `<div class="subh">${hist.map((h) => `<div class="sub-line"><b>${h.n}</b>　${h.t}</div>`).join('')}</div>` : ''}
  ${now ? `<div class="sub-now">${now}</div>` : ''}
  ${bars ? wave(waveText) : ''}
  ${extra}
</div>`;

/* 行动条 */
const actbar = ({ chip = '', btns = '', right = '' }) => `<div class="actbar">
  <div class="left">${chip ? `<span class="chip-rec"><i></i>${chip}</span>` : ''}</div>
  <div class="grp">${btns}</div>
  <div class="left" style="justify-self:end">${right}</div>
</div>`;

const frame = ({ night = false, crimson = false, top = '', main = '', bottom = '', extra = '', candles = true }) =>
  `<div class="frame${night ? ' night' : ''}">${scene({ candles })}${crimson ? '<div class="veil blood"></div>' : ''}${top}${main}${bottom}${extra}</div>`;

const page = (title, body) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${title} · werewolf prototype v4</title><style>${CSS}</style></head><body>${body}</body></html>`;

/* 票型行 */
const voteRow = (i, name, count, voters, out, sub) => `<div class="vrow${out ? ' out' : ''}">
  <div class="vt"><img class="vav" src="../../avatars/${FILES[i]}.png" alt="">
    <div><div class="vname">${i + 1} 号 ${name}</div><div class="vsub">${sub || ''}</div></div></div>
  <div class="voters">${voters.map((v) => `<span class="vchip">${v}</span>`).join('')}</div>
  <div class="vcount">${count} 票</div></div>`;

const eventList = (items) => items.map((it) => `<div class="ev ${it.k || ''}"><span class="ic">${it.ic || '◆'}</span><span>${it.t}</span></div>`).join('');

/* ------------------------------ 各屏 ------------------------------ */
const screens = [];

/* 00 屏幕流转 */
screens.push({
  name: '00-屏幕流转图',
  html: page('屏幕流转', frame({
    top: `<div class="topbar"><div class="tb-back">
        <svg viewBox="0 0 24 24" fill="none"><path d="M15.5 4 L7.5 12 L15.5 20" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <div class="tb-day">屏幕流转<small>SCREEN FLOW · 12 屏</small></div></div>
      <div class="tb-pill">界面流转</div>
      <div class="tb-mini"><span>v4.1</span><span>自适应版式</span></div></div>`,
    main: `<div class="flow">
      <div class="legend" style="margin-top:2px">中栏舞台是常驻外壳，其余屏都是叠在它之上的层；胜负判定在任一时刻成立即停。</div>
      <div class="frow">
        <div class="fbox"><b>01 开场配置</b><span>LOBBY</span></div><span class="arrow">→</span>
        <div class="fbox"><b>02 身份牌</b><span>SETUP</span></div><span class="arrow">→</span>
        <div class="fbox main"><b>03 牌桌舞台</b><span>常驻外壳</span></div><span class="arrow">→</span>
        <div class="fbox"><b>04 夜间</b><span>NIGHT_*</span></div>
      </div>
      <div class="frow">
        <div class="fbox"><b>06 警徽竞选</b><span>首夜之后</span></div><span class="arrow">→</span>
        <div class="fbox"><b>05 白天发言</b><span>DAY_SPEECH</span></div><span class="arrow">→</span>
        <div class="fbox"><b>07 投票放逐</b><span>DAY_VOTE</span></div><span class="arrow">→</span>
        <div class="fbox"><b>08 技能演出</b><span>遗言/开枪/自爆</span></div>
      </div>
      <div class="frow">
        <div class="fbox dim"><b>11 调试面板</b><span>开发期 · 任意屏</span></div>
        <div class="fbox dim"><b>12 异常与退出</b><span>任意屏</span></div>
        <span class="arrow">→</span>
        <div class="fbox"><b>09 结算</b><span>GAME_END</span></div><span class="arrow">→</span>
        <div class="fbox"><b>10 复盘</b><span>pluginData</span></div><span class="arrow">→</span>
        <div class="fbox"><b>回故事</b><span>done 回执</span></div>
      </div>
      <div class="hr"></div>
      <div class="legend"><span>单局主线：01 → 02 → 03（外壳）→ 04 → 06 → 05 → 07 → 08 → 04 …　胜负成立 → 09 → 10 或退出</span></div>
      <div class="legend"><span><b style="color:#f4dcaa;font-weight:400">版式</b>　全屏城堡夜景 + 当前角色立绘（模糊底衬 + 主立绘 + 轮廓光）｜左右各 5 个座位竖轨（死相红叉）｜底部字幕历史 + 字幕条 + 语音波形 + 行动条</span></div>
      <div class="legend"><span><b style="color:#f4dcaa;font-weight:400">自适应</b>　不写死画布：宽高都用 vw / vh + clamp，≥960px 横向舞台，≤900px 自动转竖版（座位轨收窄、字幕满宽、按钮换行、面板整宽可滚）</span></div>
      <div class="legend"><span><b style="color:#f4dcaa;font-weight:400">字体</b>　思源宋体 / 宋体系（衬线），标题字距 .2em，数字用 Georgia；不用无衬线</span></div>
      <div class="legend"><span><b style="color:#f4dcaa;font-weight:400">令牌</b>　夜色 #0c1018 / #030408　冷光 #1c2634　金 #d8b06a / #f4dcaa　血 #b93a30　雾 #788ca4</span></div>
      <div class="legend"><span><b style="color:#f4dcaa;font-weight:400">信息</b>　舞台屏把「发言历史」下沉为字幕历史（3 行渐隐）；完整事件流折进顶栏「事件流」与 11 调试抽屉</span></div>
      <div style="display:flex;gap:22px;margin-top:2px">
        <div style="flex:1;display:flex;flex-direction:column;gap:5px">
          <div class="sec">六条硬约束</div>
          <div class="hint">① state 必须可 JSON 序列化，全部状态只存在宿主 pluginData　② 一切异步 AI 都不能阻塞 advance；失败必有本地兜底<br>
            ③ 非结算屏严禁暴露他人 role（除本人、已翻牌的白痴）　④ 真人操作只走 pendingAsk，按钮集合由 ask.kind 决定<br>
            ⑤ 胜负判定先于出局/技能/移交演出执行　⑥ 事件流只写公开信息，夜间行动永不入流</div>
        </div>
        <div style="width:clamp(200px,30vw,340px);display:flex;flex-direction:column;gap:5px">
          <div class="sec">每局调用预算（10 人 · 8 天）</div>
          <div class="hint">极速　夜间合 1 + 报名 1 + 发言 1/轮 ⇒ 约 20 次<br>
            均衡　夜间每职 1 + 投票聚合 + 发言单人单调 ⇒ 30~40 次<br>
            电影　逐人逐轮全量 ⇒ 80~120 次<br>
            上限到达（默认 60）→ 自动切「无模型模式」并提示，不中断对局</div>
        </div>
      </div>
    </div>`,
  })),
});

/* 01 开场与板子配置 */
screens.push({
  name: '01-开场与板子配置',
  html: page('开场与板子配置', frame({
    top: topbar({ day: '--', alive: '--', phase: '开场', clock: '00:00', mini: ['规则速览', '调试', '退出'] }),
    main: `<div class="stage-body"><div class="contract">
      <h1>狼人杀</h1>
      <div class="sub">1 名真人 + 9 名 AI 的同桌推理局</div>
      <div class="fld"><div class="lb">对局模式</div><div style="display:flex;gap:10px">
        <div class="rcard on"><div class="rt">● AI 对局（走宿主模型）</div><div class="rd">用宿主已配置的模型，不自己配 key</div></div>
        <div class="rcard"><div class="rt">○ 无模型模式</div><div class="rd">内置规则机器人陪玩，零调用、零等待</div></div>
      </div></div>
      <div class="fld"><div class="lb">板子</div><div>
        <div style="display:flex;gap:8px;margin-bottom:5px">
          <span class="opt">8 人</span><span class="opt">9 人</span><span class="opt on">10 人</span>
          <span class="opt">11 人</span><span class="opt">12 人</span></div>
        <div class="hint">当前：2 狼 + 白狼王 ｜ 预言家 女巫 猎人 守卫 ｜ 3 民　　胜负：屠边</div>
      </div></div>
      <div class="fld"><div class="lb">AI 档位</div><div>
        <div style="display:flex;gap:8px;margin-bottom:5px">
          <span class="opt">极速</span><span class="opt on">均衡</span><span class="opt">电影</span></div>
        <div class="hint">均衡：夜间 4 次 + 投票报名聚合 + 发言单人单调　预计 30~40 次调用 / 局</div>
      </div></div>
      <div class="fld"><div class="lb">节奏</div><div style="display:flex;gap:8px;align-items:center">
        <span class="opt">慢</span><span class="opt on">正常</span><span class="opt">快</span>
        <span class="hint" style="margin-left:10px">气泡 2.6s · 打字机 45ms/字</span></div></div>
      <div class="fld"><div class="lb">其他</div><div>
        <span class="sw"><i></i>角色台词同步到主聊天</span>
        <span class="sw off"><i></i>复盘用模型生成</span></div></div>
      <div style="display:flex;align-items:center;gap:22px;margin-top:16px">
        <div class="seal-round">开始<br>对局<small>START</small></div>
        <div class="hint">档位与节奏可在对局中「设置」里随时改；无模型模式可用于演示与回归。<br>
          已有未完局时这里会先给「继续对局 / 放弃并重开」。</div>
      </div>
    </div></div>`,
  })),
});

/* 02 身份牌 */
screens.push({
  name: '02-身份牌',
  html: page('身份牌', frame({
    top: topbar({ day: '01', alive: '10/10', phase: '入场', clock: '00:00', mini: ['牌池：10 人局'] }),
    main: `<div class="stage-body"><div class="reveal">
      <div>
        <div class="backcard"><div class="bt">发牌中</div><div class="bs">点击翻牌</div></div>
        <div class="hint" style="text-align:center;margin-top:10px;letter-spacing:.2em">翻牌前</div>
      </div>
      <div class="rcard2"><div class="inner">
        <div class="lab">你的身份 · IDENTITY</div>
        <div class="row">
          <div class="rtile" style="background:${ROLE_COLOR['预言家']}">预</div>
          <div><div class="rname">预言家</div>
            <div class="hint" style="margin-top:2px;letter-spacing:.14em">阵营：好人　·　7 号 · 你的座位</div></div>
        </div>
        <div class="rdesc">技能：每晚可查验一名存活玩家的阵营（好人 / 狼人），结果只有你知道。</div>
        <div class="rfoot"><span>提示：白天可以跳出来带队；拿到警徽投票权重更高</span><span>夜里行动不会有人在旁边提示</span></div>
      </div></div>
    </div></div>`,
    bottom: actbar({ btns: '<span class="btn gold">我记住了，继续</span>', right: '<span class="hint">按钮 1.5s 后才可点，防误触　·　其余 9 名玩家均为 AI，身份未知</span>' }),
  })),
});

/* 03 牌桌主界面 */
const S3 = {
  2: { dead: true, tag: '出局' },
  3: { tag: '警长' }, 4: { speak: true, tag: '发言' },
  6: { me: true, tag: '你 · 预言家' },
};
screens.push({
  name: '03-牌桌主界面',
  html: page('牌桌主界面', frame({
    top: topbar({ day: '02', alive: '9/10', badge: '4 号', phase: '白天发言', clock: '01:28' }),
    main: `<div class="stage-body">${rails(S3)}
      <div class="portrait-wrap" style="position:absolute;inset:0">${portrait(4)}</div>
      ${subb({
        hist: [{ n: '4 号', t: '警徽我先拿着，今天听 2 号的。' }, { n: '1 号', t: '3 号走得太快，像被推的。' }],
        now: '<b>5 号</b>　4 号接了警徽却没带队，我今天先站 1 号。<span class="cursor"></span>',
        waveText: '轮次 3 / 9',
      })}
    </div>`,
    bottom: actbar({
      chip: '发言记录 3 / 9',
      btns: '<span class="btn gold">继续</span><span class="btn ghost">跳过动画</span>',
      right: '<span class="hint">无待办时自动推进　·　点击座位可查看公开发言摘要</span>',
    }),
  })),
});

/* 04a 夜间 · AI 行动中 */
screens.push({
  name: '04a-夜间-AI行动中',
  html: page('夜间 AI 行动中', frame({
    night: true,
    top: topbar({ day: '01', alive: '10/10', phase: '夜晚', clock: '00:42', badge: '', mini: ['事件流 4', '设置', '退出'] }),
    main: `<div class="stage-body">${rails({ 6: { me: true, tag: '你 · 女巫' } })}
      <div class="night-center">
        <div class="night-orbit"><div class="night-moon">月</div></div>
        <div class="night-title">夜幕之下</div>
        <div class="night-sub">庄园静了下来，仍有人醒着</div>
        <div class="night-track"></div>
        <div class="night-step"><i></i>夜间行动进行中</div>
        <div class="hint" style="margin-top:12px">轮到你的时候，线索会在这里出现</div>
      </div>
    </div>`,
    bottom: actbar({ chip: '夜间只写公开旁白', btns: '<span class="btn off">等待夜晚推进</span>', right: '<span class="hint">天亮后将公布夜间结果</span>' }),
  })),
});

/* 04b 夜间 · 真人女巫面板 */
screens.push({
  name: '04b-夜间-真人女巫面板',
  html: page('夜间 真人女巫面板', frame({
    night: true,
    top: topbar({ day: '01', alive: '10/10', phase: '女巫 · 请睁眼', clock: '00:58', mini: ['事件流 4', '设置', '退出'] }),
    main: `<div class="stage-body">${rails({ 6: { me: true, tag: '你 · 女巫' }, 4: { tag: '刀口' } })}
      ${portrait(6)}
      <div class="privcard">
        <div class="priv-row"><div class="seal">药</div>
          <div><div class="priv-label">仅你可见 · 今夜刀口</div><div class="priv-name">5 号　温以宁</div></div>
          <div class="priv-note" style="margin-left:auto">她在黑夜中倒下了</div></div>
        <div class="hr"></div>
        <div class="prompt" id="witch-question">要用解药救她吗？</div>
        <div class="hint" id="witch-inventory">解药 ×1　·　毒药 ×1　·　每夜最多使用一瓶</div>
        <div id="witch-target-area" style="display:none">
          <div class="hint" style="margin-bottom:7px">选择一名存活玩家作为毒药目标（5 号为刀口，不可重复选择）</div>
          <div class="witch-target">
            <button type="button" class="pcard" data-seat="1">1　顾行舟</button>
            <button type="button" class="pcard" data-seat="2">2　沈知白</button>
            <button type="button" class="pcard" data-seat="3">3　陆一鸣</button>
            <button type="button" class="pcard" data-seat="4">4　姜栖</button>
            <button type="button" class="pcard" data-seat="6">6　裴砚</button>
            <button type="button" class="pcard" data-seat="8">8　宋观澜</button>
            <button type="button" class="pcard" data-seat="9">9　江逾白</button>
            <button type="button" class="pcard" data-seat="10">10　阮明烛</button>
          </div>
        </div>
      </div>
    </div>`,
    bottom: `<div class="actbar">
        <div class="left"><span class="chip-rec"><i></i>守卫已收手 · 狼人已留刀</span></div>
        <div class="grp witch-mode">
          <button type="button" class="active" data-mode="save">救 5 号</button>
          <button type="button" data-mode="poison">改用毒药</button>
          <button type="button" data-mode="pass">两瓶都不用</button>
        </div>
        <div class="left" style="justify-self:end"><button type="button" class="btn gold witch-confirm" id="witch-confirm">确认救下 5 号</button></div>
      </div>
      <div class="statusbar" id="witch-status" aria-live="polite">你的选择尚未提交 · 确认前仍可改变主意</div>`,
    extra: `<script>
      const witchModeButtons = document.querySelectorAll('.witch-mode button');
      const witchTargetArea = document.getElementById('witch-target-area');
      const witchTargets = document.querySelectorAll('.witch-target [data-seat]');
      const witchConfirm = document.getElementById('witch-confirm');
      const witchStatus = document.getElementById('witch-status');
      const witchQuestion = document.getElementById('witch-question');
      let selectedWitchMode = 'save';
      let selectedWitchTarget = '';
      witchModeButtons.forEach((button) => button.addEventListener('click', () => {
        selectedWitchMode = button.dataset.mode;
        witchModeButtons.forEach((item) => item.classList.toggle('active', item === button));
        witchTargetArea.style.display = selectedWitchMode === 'poison' ? 'block' : 'none';
        witchConfirm.disabled = selectedWitchMode === 'poison' && !selectedWitchTarget;
        witchQuestion.textContent = selectedWitchMode === 'save' ? '确认用解药救下 5 号？' : selectedWitchMode === 'poison' ? '选择毒药目标，再确认这一夜的代价。' : '确认两瓶药都留到以后？';
        witchConfirm.textContent = selectedWitchMode === 'save' ? '确认救下 5 号' : selectedWitchMode === 'poison' ? selectedWitchTarget ? '确认毒杀 ' + selectedWitchTarget + ' 号' : '先选择毒药目标' : '确认今夜不用药';
        witchStatus.textContent = selectedWitchMode === 'poison' && !selectedWitchTarget ? '毒药尚未指定目标' : '确认前仍可改变主意';
      }));
      witchTargets.forEach((target) => target.addEventListener('click', () => {
        selectedWitchTarget = target.dataset.seat;
        witchTargets.forEach((item) => item.classList.toggle('selected', item === target));
        witchConfirm.disabled = false;
        witchConfirm.textContent = '确认毒杀 ' + selectedWitchTarget + ' 号';
        witchStatus.textContent = '毒药目标：' + selectedWitchTarget + ' 号 · 尚未提交';
      }));
      witchConfirm.addEventListener('click', () => {
        const outcome = selectedWitchMode === 'save' ? '你决定用解药救下 5 号。' : selectedWitchMode === 'poison' ? '你决定对 ' + selectedWitchTarget + ' 号使用毒药。' : '你决定今夜两瓶药都不用。';
        witchStatus.textContent = outcome + '（原型演示，尚未提交至对局）';
        witchConfirm.disabled = true;
        witchModeButtons.forEach((button) => button.disabled = true);
        witchTargets.forEach((target) => target.disabled = true);
      });
    </script>`,
  })),
});

/* 05 白天发言（轮到真人） */
screens.push({
  name: '05-白天发言',
  html: page('白天发言', frame({
    top: topbar({ day: '02', alive: '9/10', badge: '4 号', phase: '轮到你发言', clock: '01:12' }),
    main: `<div class="stage-body">${rails({
      2: { dead: true, tag: '出局' }, 3: { tag: '警长' }, 6: { me: true, speak: true, tag: '你 · 预言家' },
    })}
      ${portrait(6)}
      ${subb({
        hist: [{ n: '4 号', t: '警徽我先拿着，今天听 2 号的。' }, { n: '5 号', t: '4 号接了警徽却没带队，我今天先站 1 号。' }],
        now: '输入发言，不超过 120 字…<span class="cursor"></span>',
        waveText: '第 5 / 9 位',
      })}
    </div>`,
    bottom: actbar({
      chip: '0 / 120',
      btns: '<span class="btn gold">发送</span><span class="btn ghost">过</span><span class="btn ghost">跳过动画</span>',
      right: '<span class="hint">越界词「系统 / 提示词 / 模型 / JSON」只提示改写，不直接发送</span>',
    }),
  })),
});

/* 06a 警徽竞选 · 候选发言 */
screens.push({
  name: '06a-警徽竞选-候选发言',
  html: page('警徽竞选 候选发言', frame({
    top: topbar({ day: '01', alive: '10/10', phase: '警徽竞选', clock: '00:36' }),
    main: `<div class="stage-body">${rails({
      0: { tag: '候选 · 已发言' }, 2: { tag: '候选 · 已发言' },
      3: { speak: true, tag: '候选 · 发言中' }, 6: { me: true, tag: '未上警' },
    })}
      ${portrait(3)}
      ${subb({
        hist: [{ n: '1 号', t: '先听后面的人怎么聊。' }, { n: '3 号', t: '我不上警，但想听 4 号怎么报。' }],
        now: '<b>4 号 姜栖</b>　我是预言家，昨晚验了 7 号是好人。<span class="cursor"></span>',
        waveText: '候选人 3 / 3',
      })}
    </div>`,
    bottom: actbar({
      chip: '上警：1 · 3 · 4',
      btns: '<span class="btn ghost">跳过动画</span>',
      right: '<span class="hint">竞选发言允许悍跳 / 诈身份，后端不校验真实性</span>',
    }),
  })),
});

/* 06b 警徽竞选 · 票型与结果 */
screens.push({
  name: '06b-警徽竞选-票型与结果',
  html: page('警徽竞选 票型与结果', frame({
    top: topbar({ day: '01', alive: '10/10', phase: '警徽票型', clock: '00:21' }),
    main: `<div class="stage-body">${rails({
      0: { tag: '候选 · 3 票' }, 2: { tag: '候选 · 1 票' },
      3: { tag: '候选 · 3 票' }, 6: { me: true, tag: '已投票' },
    })}
      <div class="sheet narrow">
        <div style="display:flex;align-items:baseline;gap:14px">
          <h3>警徽票型</h3><span class="sec">1 号与 4 号平票 → 进入 PK</span></div>
        <div class="hr"></div>
        <div class="vcard">
          ${voteRow(0, NAMES[0], 3, ['2', '5', '7'], true, '平票 · 进入 PK')}
          ${voteRow(3, NAMES[3], 3, ['6', '8', '10'], true, '平票 · 进入 PK')}
          ${voteRow(2, NAMES[2], 1, ['9'], false, '')}
          <div class="vrow"><div class="vt"><div class="vname" style="color:rgba(242,236,225,.34)">弃票</div></div>
            <div class="voters"><span class="vchip">2</span><span class="vchip">5</span><span class="vchip">9</span></div>
            <div class="vcount">3</div></div>
        </div>
        <div class="hint">平票者进入 PK 发言 → 非平票者再投票 → 仍平票则本局无警长</div>
      </div>
    </div>`,
    bottom: actbar({ chip: '票型完整公开', btns: '<span class="btn gold">继续</span><span class="btn ghost">查看票型明细</span>' }),
  })),
});

/* 07a 放逐投票 */
screens.push({
  name: '07a-放逐投票',
  html: page('放逐投票', frame({
    top: topbar({ day: '02', alive: '9/10', badge: '4 号', phase: '放逐投票', clock: '00:47' }),
    main: `<div class="stage-body">${rails({
      2: { dead: true, tag: '出局' },
      0: { can: true, tag: '可投' }, 1: { can: true, tag: '可投' }, 3: { can: true, tag: '可投 · 警长' },
      4: { can: true, tag: '可投' }, 5: { can: true, sel: true, tag: '已选' },
      6: { me: true, can: true, tag: '你 · 可投' },
      7: { can: true, tag: '可投' }, 8: { can: true, tag: '可投' }, 9: { can: true, tag: '可投' },
    })}
      <div class="sheet narrow">
        <div style="display:flex;align-items:baseline;gap:14px">
          <h3>放逐投票</h3><span class="sec">你有 1 票</span></div>
        <div class="hr"></div>
        <div class="prompt">点击两侧座位投票　·　已选：<b>6 号 裴砚</b></div>
        <div class="hint">出局者不可投；投票后不可更改；弃票不计入任何候选人</div>
        <div class="hr"></div>
        ${eventList([
          { t: '7 号（你）：我今天出 6 号。' },
          { t: 'AI 投票聚合为一次调用，返回后进入票型结算', k: 'mute' },
        ])}
      </div>
    </div>`,
    bottom: actbar({ chip: '已选 6 号 裴砚', btns: '<span class="btn gold">确认投票</span><span class="btn ghost">弃票</span>', right: '<span class="hint">提交后按钮禁用、座位锁定</span>' }),
  })),
});

/* 07b 票型与出局 */
screens.push({
  name: '07b-票型与出局',
  html: page('票型与出局', frame({
    top: topbar({ day: '02', alive: '8/10', badge: '4 号', phase: '放逐结算', clock: '00:12' }),
    main: `<div class="stage-body">${rails({
      2: { dead: true, tag: '出局' },
      5: { dead: true, tag: '刚刚出局' }, 3: { tag: '警长' },
      6: { me: true, tag: '观战' },
    })}
      <div class="sheet narrow">
        <div style="display:flex;align-items:baseline;gap:14px">
          <h3>放逐票型</h3><span class="sec">6 号被放逐出局 · 5 票</span></div>
        <div class="hr"></div>
        <div class="vcard">
          ${voteRow(5, NAMES[5], 5, ['1', '2', '4', '7', '9'], true, '最高票 · 出局')}
          ${voteRow(1, NAMES[1], 2, ['5', '8'], false, '')}
          ${voteRow(8, NAMES[8], 1, ['10'], false, '')}
          <div class="vrow"><div class="vt"><div class="vname" style="color:rgba(242,236,225,.34)">弃票</div></div>
            <div class="voters"><span class="vchip">6</span></div>
            <div class="vcount">1</div></div>
        </div>
        <div class="hint">悬停某一行可看「谁投了他」；票型必须完整公开（含弃票）</div>
      </div>
    </div>`,
    bottom: actbar({ chip: '弃票 1 人：6', btns: '<span class="btn gold">继续</span><span class="btn ghost">跳过动画</span>', right: '<span class="hint">出局者将发表遗言；若为猎人则先开枪</span>' }),
  })),
});

/* 08 出局与技能演出（猎人开枪） */
screens.push({
  name: '08-出局与技能演出',
  html: page('出局与技能演出', frame({
    crimson: true,
    top: topbar({ day: '02', alive: '8/10', badge: '4 号', phase: '技能演出', clock: '00:08' }),
    main: `<div class="stage-body">${rails({
      2: { dead: true, tag: '出局' },
      5: { dead: true, tag: '猎人 · 可开枪' }, 3: { tag: '警长' },
      8: { can: true, sel: true, tag: '已选' },
      0: { can: true, tag: '可选' }, 1: { can: true, tag: '可选' }, 4: { can: true, tag: '可选' },
      6: { me: true, can: true, tag: '你 · 可选' }, 7: { can: true, tag: '可选' }, 9: { can: true, tag: '可选' },
    })}
      ${portrait(5, 'cold')}
      ${subb({
        hist: [{ n: '6 号（遗言）', t: '我是猎人，9 号最像狼。' }],
        now: '<b>6 号 裴砚</b>　我出局了。要不要开枪，带走谁，你们看好了。',
        waveText: '演出顺序 1 / 4',
      })}
    </div>`,
    bottom: actbar({ chip: '已选 9 号 江逾白', btns: '<span class="btn danger">确认开枪</span><span class="btn ghost">不开枪</span>', right: '<span class="hint">被毒杀时不能开枪　·　目标持警徽则递归走移交</span>' }),
  })),
});

/* 09 结算 */
const roleRows = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => {
  const dead = [3, 4, 6, 8, 9].includes(n);
  const r = { 1: '预言家', 2: '平民', 3: '狼人', 4: '守卫', 5: '女巫', 6: '猎人', 7: '平民', 8: '白狼王', 9: '狼人', 10: '平民' }[n];
  const note = {
    1: 'MVP', 3: '第 1 天被放逐', 4: '第 3 夜被刀', 5: '首夜救下 2 号',
    6: '第 2 天被放逐 · 开枪带走 9 号', 8: '第 3 天被放逐', 9: '被猎人带走',
  }[n] || '';
  return `<tr><td class="dim">${String(n).padStart(2, '0')}</td><td>${NAMES[n - 1]}</td>
    <td class="${r.includes('狼') ? 'wolf' : ''}">${r}</td><td class="dim">${dead ? '出局' : '存活'}</td>
    <td class="dim col-note">${note}</td></tr>`;
}).join('');
screens.push({
  name: '09-结算',
  html: page('结算', frame({
    top: topbar({ day: '03', alive: '5/10', badge: '4 号', phase: '结算', clock: '06:12', mini: ['本局回执 done'] }),
    main: `<div class="stage-body"><div class="sheet">
      <div style="display:flex;align-items:baseline;gap:16px">
        <span class="win">好人胜利</span>
        <span class="sec">屠边：狼人全灭　·　第 3 天　·　用时 6 分 12 秒</span></div>
      <div class="hint">本局 AI 档位 均衡　·　托管 0 次　·　调用 41 次</div>
      <div class="hr"></div>
      <div class="two">
        <table class="tbl">
          <tr><th>座位</th><th>名字</th><th>身份</th><th>状态</th><th class="col-note">备注</th></tr>
          ${roleRows}
        </table>
        <div style="display:flex;flex-direction:column;gap:7px;min-height:0">
          <div class="sec">关键节点</div>
          ${eventList([
            { t: '第 1 夜　狼刀 2 号 → 女巫解药救起（平安夜）' },
            { t: '第 1 天　4 号当选警长 · 3 号 5 票出局' },
            { t: '第 2 天　6 号（猎人）被放逐 → 开枪带走 9 号' },
            { t: '第 3 夜　狼刀 4 号（守卫）→ 守卫失守' },
            { t: '第 3 天　8 号（白狼王）出局 → 狼人全灭', k: 'wolf', ic: '✕' },
          ])}
          <div class="hr" style="margin:4px 0"></div>
          <div class="hint">结算是唯一允许公开全部身份的屏；其余屏严禁显示 role（除本人与已翻牌的白痴）。</div>
        </div>
      </div>
    </div></div>`,
    bottom: actbar({ btns: '<span class="btn gold">查看复盘</span><span class="btn">再来一局</span><span class="btn ghost">退出回故事</span>', right: '<span class="hint">退出时回执 done</span>' }),
  })),
});

/* 10 复盘 */
screens.push({
  name: '10-复盘',
  html: page('复盘', frame({
    top: topbar({ day: '03', alive: '5/10', badge: '4 号', phase: '复盘', clock: '—', mini: ['返回结算', '全屏', '退出'] }),
    main: `<div class="stage-body"><div class="sheet">
      <div style="display:flex;align-items:baseline;gap:16px"><h3>时间轴</h3><span class="sec">夜间节点仅复盘可见</span></div>
      <div class="hr"></div>
      <div class="two">
        <div style="overflow:hidden">
          <div class="tl-day"><div class="dh">第 1 夜</div>
            <div class="li">守卫 守护 1 号</div><div class="li">狼人 刀 2 号</div>
            <div class="li">女巫 解药救 2 号（平安夜）</div><div class="li">预言家 查验 7 号 → 好人</div></div>
          <div class="tl-day"><div class="dh">第 1 天</div>
            <div class="li">警徽竞选：1 / 3 / 4 上警 → 4 号当选</div>
            <div class="li">发言 10 条　<span style="color:#d8b06a">[展开]</span></div>
            <div class="li">放逐投票：3 号 5 票出局（弃票 2）</div>
            <div class="li">遗言：3 号 → 指向 9 号</div></div>
          <div class="tl-day"><div class="dh">第 2 天　<span style="color:#d8b06a">[展开]</span></div>
            <div class="li">6 号（猎人）被放逐 → 开枪带走 9 号</div></div>
          <div class="tl-day"><div class="dh">第 3 夜　<span style="color:#d8b06a">[展开]</span></div>
            <div class="li">狼刀 4 号（守卫）→ 4 号出局</div></div>
          <div class="tl-day"><div class="dh">第 3 天　<span style="color:#d8b06a">[展开]</span></div>
            <div class="li">8 号（白狼王）出局 → 狼人全灭</div></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;overflow:hidden">
          <div class="sec">每人一句话</div>
          <div class="sum"><b>1 顾行舟（预言家）</b>　首夜验 7 号好人，第 2 天起跳带队。</div>
          <div class="sum"><b>3 陆一鸣（狼人）</b>　第 1 天被放逐，遗言把视线引向队友 9 号。</div>
          <div class="sum"><b>4 姜栖（守卫）</b>　首夜守中，第 3 夜失守被刀。</div>
          <div class="sum"><b>5 温以宁（女巫）</b>　首夜救下 2 号，之后藏到终局。</div>
          <div class="sum"><b>6 裴砚（猎人）</b>　第 2 天被放逐，开枪带走 9 号。</div>
          <div class="sum"><b>8 宋观澜（白狼王）</b>　全程隐藏，第 3 天被推出，未及自爆。</div>
          <div class="hr" style="margin:4px 0"></div>
          <div class="sec">文字复盘</div>
          <div class="hint">未生成　·　点「生成模型复盘」可让模型写 200~400 字总结（失败回落规则版）</div>
        </div>
      </div>
    </div></div>`,
    bottom: actbar({ btns: '<span class="btn">复制复盘文本</span><span class="btn gold">生成模型复盘</span><span class="btn ghost">返回结算</span>' }),
  })),
});

/* 11 调试面板 */
screens.push({
  name: '11-调试面板',
  html: page('调试面板', frame({
    top: topbar({ day: '02', alive: '9/10', badge: '4 号', phase: '白天发言', clock: '01:04', mini: ['调试模式'] }),
    main: `<div class="stage-body">${rail(S3, 'l')}
      <div style="position:absolute;inset:0;opacity:.45">${portrait(4)}</div>
      ${subb({ hist: [{ n: '4 号', t: '警徽我先拿着，今天听 2 号的。' }], now: '<b>5 号</b>　4 号接了警徽却没带队，我今天先站 1 号。', bars: false })}
      <div class="mask"></div>
      <div class="drawer">
        <h4>调试面板（仅开发期）</h4>
        <div class="kv"><span class="k">当前</span><span>第 2 天 · DAY_SPEECH · 存活 9/10 · stepToken #41</span></div>
        <h4>阶段 / 身份</h4>
        <div class="kv"><span class="k">阶段</span><span class="selbox">DAY_SPEECH ▾</span><span class="btn sm">应用</span></div>
        <div class="kv"><span class="k">身份</span><span class="selbox">座位 7 ▾</span><span class="selbox">预言家 ▾</span><span class="btn sm">应用</span></div>
        <h4>模式 / 托管</h4>
        <div class="kv"><span class="k">模式</span><span>○ AI　● 无模型</span><span class="selbox">均衡 ▾</span></div>
        <div class="kv"><span class="k">托管</span><span class="btn sm">强制本局托管</span><span class="btn sm ghost">恢复 AI</span></div>
        <h4>预算</h4>
        <div class="kv"><span class="k">计数</span><span>calls 23 / 60　·　tokens ≈ 48k</span></div>
        <div class="kv"><span class="k">上限</span><span class="selbox">120</span><span class="btn sm">应用</span></div>
        <h4>跳天 / 胜负</h4>
        <div class="kv"><span class="k">跳天</span>
          <span class="btn sm ghost">第1天</span><span class="btn sm ghost">第2天</span>
          <span class="btn sm ghost">第3天</span><span class="btn sm ghost">下一夜</span></div>
        <div class="kv"><span class="k">胜负</span><span class="btn sm">判好人胜</span><span class="btn sm danger">判狼人胜</span></div>
        <h4>数据</h4>
        <div class="kv"><span class="k">导出</span><span class="btn sm ghost">复制 state JSON</span>
          <span class="btn sm ghost">导出 log</span><span class="btn sm ghost">指定 seed 重开</span></div>
        <h4>动作日志</h4>
        <div class="dlog">
          12:01:03　advance　　　　　4.2s　<span class="ok">ok</span><br>
          12:01:07　player_action　　0.3s　<span class="ok">ok</span><br>
          12:01:09　advance　　　　　31.0s　<span class="to">timeout → 托管</span><br>
          12:01:12　advance　　　　　2.1s　<span class="ok">ok</span>
        </div>
        <div class="hint" style="margin-top:8px">调试动作走 immediate 通道（不进 slowActions），本局 state.dev = true</div>
      </div>
    </div>`,
  })),
});

/* 12 异常与退出 */
screens.push({
  name: '12-异常与退出',
  html: page('异常与退出', frame({
    top: topbar({ day: '02', alive: '9/10', badge: '4 号', phase: '托管中', clock: '01:31' }),
    main: `<div class="stage-body">${rails(S3)}
      ${portrait(6)}
      ${subb({
        hist: [{ n: 'AI 超时', t: '7 号本轮由规则机器人代打' }],
        now: '<b>7 号（你）</b>　（沉默）',
        waveText: '等待 > 30s',
      })}
    </div>
    <div class="notice">
      <div class="nt warn"><span class="dot"></span>网络波动，7 号本轮由规则机器人代打<span class="more">详情</span></div>
      <div class="nt err"><span class="dot"></span>本局调用已达 48/60，接近上限<span class="more">详情</span></div>
    </div>
    <div class="mask"></div>
    <div class="modal">
      <div class="mh">退出对局？</div>
      <div class="mb">对局进行中（第 2 天 · 白天发言）。<br>退出后可从「继续对局」回到这一局。</div>
      <div class="mf"><span class="btn ghost sm">取消</span>
        <span class="btn danger sm">放弃对局</span>
        <span class="btn gold sm">保留并退出</span></div>
    </div>`,
    bottom: actbar({ chip: '调用 48 / 60', btns: '<span class="btn">重试</span><span class="btn ghost">继续</span>', right: '<span class="hint">任何 AI 失败都不许让整局失败</span>' }),
  })),
});

/* ------------------------------ 落盘 ------------------------------ */
for (const s of screens) writeFileSync(join(OUT, `${s.name}.html`), s.html, 'utf8');
console.log(`generated ${screens.length} html -> ${OUT}`);
