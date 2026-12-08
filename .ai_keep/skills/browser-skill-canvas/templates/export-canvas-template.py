"""
canvas → PNG 导出脚本模板
用法：python export_canvas_template.py            # 按下方 CONFIG 跑
依赖：bsk CLI 已有活跃会话（session/tab id 见 CONFIG）；页面注入过 __forceRender。
流程：evaluate 执行 canvas.toDataURL('image/png') → 正则提取 base64 → 解码写 PNG。
输出：.cache/bsk-shots/<OUT>.png（用 Read 工具查看自查）
"""
import subprocess, base64, re, os

# ====== CONFIG（每次使用改这三行） ======
ROOT = r"D:\Users\viaco\tools\Toonflow-game\toonflow-game-plugins"   # 仓库根（.cache 在其下）
SID, TAB = "rypg", "2109961261"                                      # bsk 会话与目标标签页
OUT = "canvas-shot.png"                                              # 输出文件名
# ========================================

JS = (
    "(()=>{try{const w=document.querySelectorAll('iframe')[0].contentWindow; "
    "const c=w.document.querySelector('canvas.stage'); "          # {{canvas 选择器}}
    "w.__forceRender&&w.__forceRender(); "                        # hidden 下先手动渲染一帧
    "return c.toDataURL('image/png');}catch(e){return 'ERR:'+e.message;}})()"
)
cmd = f'cd "{ROOT}" && bsk evaluate --session {SID} --tab-id {TAB} --unverified "{JS}" --json'
r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=90000)

m = re.search(r'"value":\s*"?(data:image/png;base64,[^"]+)"?', r.stdout)
if not m:
    print("NO MATCH:", r.stdout[:400])
    raise SystemExit(1)

b64 = m.group(1).split(",", 1)[1]
out_path = os.path.join(ROOT, r".cache\bsk-shots", OUT)
os.makedirs(os.path.dirname(out_path), exist_ok=True)
open(out_path, "wb").write(base64.b64decode(b64))
print("saved:", out_path, os.path.getsize(out_path), "bytes")
