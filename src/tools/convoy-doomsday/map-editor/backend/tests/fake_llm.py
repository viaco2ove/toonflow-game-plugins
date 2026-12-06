"""
fake_llm.py —— 假的文本模型服务（仅测试用，不联网、不花钱）
==============================================================
按地形 agent 的输出契约（{layers:[{name,width,height,rows:["gid xN"...]}]}）现场生成一份
合规的 RLE 响应，宽度取自请求里的 `width=N`。两种协议都支持，用来在没有模型额度的机器上
把「调模型 → 解析 → 校验 → 合并」整条链路跑通：

  POST /v1/responses      MiniMax 协议（instructions + input + reasoning.effort）
  POST /v1/chat/completions  OpenAI 兼容协议（messages）

为了让校验的容错分支也被走到，输出故意带一点「模型味」：
  · chat 协议的回复用 ```json 围栏包着（游戏内会剥掉首尾围栏）；
  · ground 倒数第 3 行少写一段（行长不足 → 行末 gid 补齐）；
  · decor 第 2 行多写一段（行长超出 → 截断）。

单独运行：python tests/fake_llm.py <port>  （给浏览器实测用）
"""
import json
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

GRASS, GRASS_ALT, GRASS_EDGE, DIRT, BRICK, WALL, TREE, WATER = 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298
_WIDTH_RE = re.compile(r"width=(\d+)")
_VOCAB_RE = re.compile(r"【可用地标】\n([^\n]+)")


def width_of(user_prompt: str) -> int:
    m = _WIDTH_RE.search(user_prompt or "")
    return int(m.group(1)) if m else 110


def is_blueprint_prompt(user_prompt: str) -> bool:
    """★ M2：新提示词以「请直接输出设计单 JSON」收尾；旧提示词要 RLE。"""
    return "设计单" in (user_prompt or "")


def build_blueprint_text(user_prompt: str, fenced: bool = False) -> str:
    """按新契约现场生成一份合规设计单：地标词取自提示词的「可用地标」行。"""
    m = _VOCAB_RE.search(user_prompt or "")
    kinds = [k.strip() for k in (m.group(1).split("、") if m else []) if k.strip()] \
        or ["wall", "fence", "water", "rubble", "treeCluster", "rock"]
    danger = '"risk":"danger"' in (user_prompt or "").replace(" ", "")
    bp = {
        "version": 2,
        "road": {"path": "normal", "shape": "winding", "surface": "brick" if danger else "dirt",
                 "condition": "broken" if danger else "worn"},
        "zones": [{"span": [0.0, 0.4], "north": "thick", "south": "thick", "scatter": "normal"},
                  {"span": [0.4, 1.0], "north": "gapped", "south": "gapped", "scatter": "lush"}],
        "landmarks": [{"at": 0.2, "kind": kinds[0], "side": "north", "size": "medium"},
                      {"at": 0.6, "kind": kinds[len(kinds) // 2], "side": "south", "size": "small"}],
        "beats": [{"at": 0.5, "who": "enemy", "where": "behind_cover", "near": 0}],
        "note": "fake llm 设计单",
    }
    text = json.dumps(bp, ensure_ascii=False)
    if fenced:
        text = "\n```json\n" + text + "\n```\n"
    return text


def _rle(row):
    """一行的 gid 列表 → "gid xN,gid xM"（相邻相同合并）"""
    runs = []
    i = 0
    while i < len(row):
        j = i
        while j < len(row) and row[j] == row[i]:
            j += 1
        runs.append(f"{row[i]} x{j - i}")
        i = j
    return ",".join(runs)


def build_rle_text(width: int, height: int = 20, fenced: bool = False, prose: bool = False) -> str:
    """生成一份「像模型吐出来的」合规 RLE 输出。prose=True 时在围栏前加一句废话（游戏内同样解析不了）。"""
    ground_rows, decor_rows = [], []
    for r in range(height):
        if r < 4:
            ground_rows.append("0 x%d" % width)                      # 天空带整行留空
            decor_rows.append("0 x%d" % width)
            continue
        wave = (r * 7 + width) % 5
        if r <= 6 or r >= 15:
            ground = [GRASS if (c + wave) % 4 else GRASS_ALT for c in range(width)]
            decor = [TREE if (c * 13 + r * 5) % 9 < 7 else 0 for c in range(width)]
        elif 9 <= r <= 12:
            ground = [DIRT if (c + wave) % 6 else BRICK for c in range(width)]
            decor = [WATER if (c * 31 + r) % 97 == 0 else 0 for c in range(width)]
        else:
            ground = [GRASS if (c * 3 + wave) % 7 else GRASS_EDGE for c in range(width)]
            decor = [TREE if (c * 17 + r * 3) % 53 == 0 else 0 for c in range(width)]
        ground_rows.append(_rle(ground))
        decor_rows.append(_rle(decor))
    # 人为的行长漂移：ground 倒数第 3 行去掉最后一段；decor 第 2 行整体重复一遍
    short = height - 3
    ground_rows[short] = ",".join(ground_rows[short].split(",")[:-1])
    decor_rows[2] = decor_rows[2] + "," + decor_rows[2]
    doc = {
        "layers": [
            {"name": "ground", "width": width, "height": height, "rows": ground_rows},
            {"name": "decor", "width": width, "height": height, "rows": decor_rows},
        ],
        "note": "fake llm",
    }
    text = json.dumps(doc, ensure_ascii=False)
    if fenced:
        text = "\n```json\n" + text + "\n```\n"
    if prose:
        text = "好的，以下是地形：\n" + text + "\n以上。"
    return text


class FakeLlmHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        self.server.requests.append({"path": self.path, "body": body})
        # 路径精确匹配：错误 baseUrl 下的请求要像真服务一样 404
        if self.path == "/v1/responses":
            user = str(body.get("input") or "")
            text = build_blueprint_text(user) if is_blueprint_prompt(user) \
                else build_rle_text(width_of(user))
            if len(self.server.requests) % 2:
                payload = {"id": "fake", "model": body.get("model"), "output_text": text}
            else:
                # 另一种形态：文本在 output[].content[].text，且混着 reasoning 段
                payload = {"id": "fake", "model": body.get("model"), "output": [
                    {"type": "reasoning", "content": [{"type": "reasoning_text", "text": "思考中…"}]},
                    {"type": "message", "content": [{"type": "output_text", "text": text}]},
                ]}
        elif self.path == "/v1/chat/completions":
            messages = body.get("messages") or []
            user = str(messages[-1].get("content") if messages else "")
            if is_blueprint_prompt(user):
                text = build_blueprint_text(user, fenced=True)
                if "讲废话" in user:
                    text = "好的，以下是地形：\n" + text + "\n以上。"
            else:
                text = build_rle_text(width_of(user), fenced=True, prose="讲废话" in user)
            payload = {"choices": [{"message": {"role": "assistant", "content": text}}]}
        else:
            self.send_response(404)
            self.end_headers()
            return
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, *args):   # 保持测试输出安静
        pass


def start_fake_llm(port: int = 0):
    """起一个线程内的假模型服务；返回 (server, port)。用完 server.shutdown()。"""
    server = ThreadingHTTPServer(("127.0.0.1", port), FakeLlmHandler)
    server.requests = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


if __name__ == "__main__":
    srv, prt = start_fake_llm(int(sys.argv[1]) if len(sys.argv) > 1 else 8012)
    print(f"fake llm listening on http://127.0.0.1:{prt}/v1  (responses / chat/completions)")
    try:
        while True:
            import time
            time.sleep(3600)
    except KeyboardInterrupt:
        pass
