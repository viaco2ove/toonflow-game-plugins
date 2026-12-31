import { readFileSync, writeFileSync } from 'node:fs';
const p = 'D:/Users/viaco/tools/Toonflow-game/toonflow-game-plugins/md/curr_design/werewolf-chat/prototype/prototype-diagram/html/build-prototypes.mjs';
const cssPath = 'D:/Users/viaco/tools/Toonflow-game/toonflow-game-plugins/md/curr_design/werewolf-chat/prototype/prototype-diagram/html/_css-v4.txt';
let s = readFileSync(p, 'utf8');
const css = readFileSync(cssPath, 'utf8');
const start = s.indexOf('const CSS = `');
const endMark = '`;\n\n/* ------------------------------ 组件';
const end = s.indexOf(endMark);
if (start < 0 || end < 0) { console.error('marker not found', start, end); process.exit(1); }
s = s.slice(0, start) + 'const CSS = `\n' + css + '`;' + s.slice(end + 3);
writeFileSync(p, s, 'utf8');
console.log('css spliced, file length', s.length);
