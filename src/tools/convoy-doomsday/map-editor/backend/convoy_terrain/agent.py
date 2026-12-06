"""
地形 agent（convoy-doomsday-terrain）离线调用 + 图块层校验 / 合并
==================================================================
游戏内链路（plugins/convoy-doomsday/entry.ts）：
    ai_generate_segment_terrain
      → generateSegmentTerrainAI(context, meta, terrainRef, width, 20)
          system = PROMPT_CONVOY_TERRAIN（src/agents/plugins.prompts.ts）
          user   = 【参考地形 terrainRef】… 【路段 meta】… width=…，height=20
      → validateTerrainLayers(tiled, width, height)   # RLE 行程解码 + gid 白名单 + 行长漂移兜底
      → 前端 mergeAgentTerrain：agent 的 ground / decor 覆盖拼装器的图块层，对象层原样保留

本模块把这条链路搬进编辑器后端，三处都「读源码 / 逐行移植」而不是另写一套：
  - 系统提示词：运行时从 plugins.prompts.ts 提取 —— 提示词改了，编辑器立即用新版；
  - 校验：validateTerrainLayers 逐行移植（tests 里有与 TS 原函数的等价测试）；
  - 合并：mergeAgentTerrain 逐行移植。
"""
import copy
import json
import re
import time
from pathlib import Path
from typing import List, Optional, Tuple

import requests

import ai_clients
from .jscompat import (
    js_falsy, js_is_integer, js_json_stringify, js_number, js_string, to_int32,
)

AGENT_NAME = "convoy-doomsday-terrain"
PROMPTS_TS_RELPATH = Path("src") / "agents" / "plugins.prompts.ts"
PROMPT_CONST = "PROMPT_CONVOY_TERRAIN"
SEG_HEIGHT = 20
# = entry.ts TERRAIN_AGENT_TIMEOUT_MS
GAME_TIMEOUT_S = 120.0
# 与 entry.ts validateTerrainLayers / convoySegment.ts ALLOWED_GIDS 一致（参考地形 palette 的全部 gid）
ALLOWED_GIDS = frozenset((0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298))
# 回传给前端的 LLM 原文上限（RLE 输出通常 400~900 字符，兜个底防异常超长）
RAW_MAX_CHARS = 20000

# JS：/^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/ 作用在 trim 后的 run 上。
# 不能直接照抄成 Python 正则：Python 的 \d 连全角数字（７８６５）也认，JS 只认 ASCII；
# \s 两边的字符集也不同。这里把 JS 的空白集写死，\d 换成 [0-9]，保证同一条 run 两边同判。
_JS_WS = r"[ \t\n\v\f\r\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]"
_RUN_RE = re.compile(rf"{_JS_WS}*([0-9]+){_JS_WS}*[x×*]{_JS_WS}*([0-9]+){_JS_WS}*")
# JS String.prototype.trim() 会去掉的字符（= 上面那套空白）
_JS_TRIM = " \t\n\v\f\r\u00a0\ufeff\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
_FENCE_HEAD_RE = re.compile(r"^\s*```[a-zA-Z]*\s*")
_FENCE_TAIL_RE = re.compile(r"\s*```\s*\Z")
# ★ 2026-12-06：部分文本模型（走 chat 协议时）把推理内联成 <think> 块吐在正文前
# （实测 MiniMax-M3 经 openai 兼容端点返回 "<think>We need produce exact JSON only…"），
# 与游戏内 entry.ts 的清洗同口径：先剥开头的一个或多个完整 think 块，再剥围栏。
_THINK_HEAD_RE = re.compile(r"^(?:\s*<think>[\s\S]*?</think>\s*)+", re.IGNORECASE)
_TEMPLATE_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v", "0": "\0"}

# path -> (mtime, text)
_prompt_cache: dict = {}


class AgentError(RuntimeError):
    """模型调用失败 / 输出不合规（message 面向编辑器用户）。校验失败时游戏内同样是保持兜底拼装。"""


# ───────────────────────── 提示词 ─────────────────────────
def _read_template_literal(body: str) -> str:
    """读模板字面量正文（处理反斜杠转义），读到未转义的反引号为止。"""
    out: List[str] = []
    i = 0
    while i < len(body):
        c = body[i]
        if c == "\\" and i + 1 < len(body):
            nxt = body[i + 1]
            out.append(_TEMPLATE_ESCAPES.get(nxt, nxt))
            i += 2
            continue
        if c == "`":
            return "".join(out)
        if c == "$" and body[i + 1:i + 2] == "{":
            raise AgentError(f"{PROMPT_CONST} 含 ${{}} 插值，无法自动提取")
        out.append(c)
        i += 1
    raise AgentError(f"{PROMPT_CONST} 的模板字面量没有闭合")


def system_prompt(plugin_root: Path) -> str:
    """从插件 plugins.prompts.ts 提取 PROMPT_CONVOY_TERRAIN（= 游戏内 terrain agent 的系统提示词）。"""
    path = plugin_root / PROMPTS_TS_RELPATH
    try:
        mtime = path.stat().st_mtime
        text = path.read_text(encoding="utf-8-sig")
    except OSError as e:
        raise AgentError(f"读不到插件提示词文件：{path}（{e}）")
    hit = _prompt_cache.get(str(path))
    if hit and hit[0] == mtime:
        return hit[1]
    m = re.search(rf"export\s+const\s+{PROMPT_CONST}\s*=\s*`", text)
    if not m:
        raise AgentError(f"{path} 里找不到 export const {PROMPT_CONST} = `…`")
    prompt = _read_template_literal(text[m.end():])
    _prompt_cache[str(path)] = (mtime, prompt)
    return prompt


def _dumps(obj) -> str:
    """JS JSON.stringify 的等价输出（无空格、非 ASCII 原样、数字按 JS 规则）。"""
    return js_json_stringify(obj)


def user_prompt(terrain_ref: dict, meta: dict, width: int, height: int = SEG_HEIGHT) -> str:
    """= generateSegmentTerrainAI 的 userPrompt（游戏内调用时 height 固定传 20）。"""
    return "\n\n".join([
        f"【参考地形 terrainRef】\n{_dumps(terrain_ref)}",
        f"【路段 meta】\n{_dumps(meta)}",
        f"width={width}，height={height}。请直接输出 JSON。",
    ])


def _str(v, default: str = "") -> str:
    """= entry.ts 的 str(v, d)：string 原样；null / undefined → d；其余 String(v)。"""
    if isinstance(v, str):
        return v
    if v is None:
        return default
    return js_string(v)


def agent_meta(spec: dict, seg_key: str) -> dict:
    """= entry.ts ai_generate_segment_terrain 里送进 agent 的 meta 摘要。"""
    return {
        "seg": seg_key,
        "type": _str(spec.get("type")),
        "weather": _str(spec.get("weather")),
        "time": _str(spec.get("time")),
        "risk": _str(spec.get("risk")),
        "encounter": _str(spec.get("encounter")),
        "narration": _str(spec.get("narration"))[:300],
        "enemies": spec.get("enemies") if isinstance(spec.get("enemies"), list) else [],
        "chests": spec.get("chests") if isinstance(spec.get("chests"), list) else [],
        "seed": js_number(spec.get("seed") or 0),
    }


# ───────────────────────── 模型调用 ─────────────────────────
def _base_url(config: dict) -> str:
    # 模型库里存的键是 baseUrl；共享 ai_clients 读的是 baseURL —— 两种键名都认
    return str(config.get("baseURL") or config.get("baseUrl") or "").strip().rstrip("/")


def _temperature(config: dict) -> float:
    # 游戏内 buildOptions：未配置 / 0 → 默认 0.3
    v = config.get("temperature")
    try:
        return float(v) if v not in (None, "", 0, 0.0) else 0.3
    except (TypeError, ValueError):
        return 0.3


def _top_p(config: dict) -> float:
    v = config.get("topP")
    try:
        return float(v) if v not in (None, "", 0, 0.0) else 0.5
    except (TypeError, ValueError):
        return 0.5


def _request_error(e: Exception, timeout_s: float) -> str:
    if isinstance(e, requests.Timeout):
        return f"模型响应超时（>{int(timeout_s)}s；游戏内同样会超时并回落兜底拼装）"
    if isinstance(e, requests.HTTPError) and e.response is not None:
        return f"模型接口 HTTP {e.response.status_code}：{e.response.text[:300]}"
    return f"{type(e).__name__}: {e}"


def _call_minimax_responses(config: dict, system: str, user: str, timeout_s: float) -> str:
    """
    MiniMax 走 /v1/responses 协议（instructions + input + reasoning.effort）。
    镜像游戏宿主 src/utils/ai/text/modelList.ts 的 createResponsesProtocolFetch：
    MiniMax-M 系是推理模型，思考深度只认 reasoning.effort，chat/completions 给不了同款行为。
    """
    base = _base_url(config)
    if base.endswith("/responses"):
        url = base
    elif base.endswith("/v1"):
        url = base + "/responses"
    else:
        url = base + "/v1/responses"
    effort = str(config.get("reasoningEffort") or "").strip() or "low"   # 宿主：空值用 low 兜底
    body = {
        "model": config.get("model") or "",
        "instructions": system,
        "input": user,
        "reasoning": {"effort": effort},
        "temperature": _temperature(config),
        "top_p": _top_p(config),
    }
    headers = {"Authorization": f"Bearer {config.get('apiKey') or ''}", "Content-Type": "application/json"}
    try:
        # 复用共享的 JSON POST：AI_TEXT_DEBUG_HTTP_REQ=1 时同样落盘请求体（Authorization 会脱敏）
        resp = ai_clients._post_json("convoy_terrain_responses", url, headers, body, timeout=int(timeout_s))
        data = resp.json()
    except requests.RequestException as e:
        raise AgentError(f"模型调用失败：{_request_error(e, timeout_s)}")
    except ValueError as e:
        raise AgentError(f"模型返回不是 JSON：{e}")

    text = data.get("output_text") if isinstance(data, dict) and isinstance(data.get("output_text"), str) else ""
    if not text and isinstance(data, dict) and isinstance(data.get("output"), list):
        # 标准位置是顶层 output_text；部分实现放在 output[].content[].text（reasoning 段要跳过）
        parts = []
        for item in data["output"]:
            if not isinstance(item, dict) or not isinstance(item.get("content"), list):
                continue
            parts.extend(p.get("text") for p in item["content"]
                         if isinstance(p, dict) and p.get("type") == "output_text" and isinstance(p.get("text"), str))
        text = "".join(parts)
    return text


def call_text_model(config: dict, system: str, user: str, timeout_s: float = GAME_TIMEOUT_S) -> str:
    """调一次文本模型（messages = system + user，同游戏宿主 PluginAiChannel 的 text 通道）。"""
    manufacturer = str(config.get("manufacturer") or "openai").strip().lower()
    if manufacturer == "minimax":
        return _call_minimax_responses(config, system, user, timeout_s)
    cfg = {**config, "baseURL": _base_url(config)}
    effort = str(config.get("reasoningEffort") or "").strip() or None
    try:
        return ai_clients.call_text(
            cfg, messages=[{"role": "user", "content": user}], system=system,
            temperature=_temperature(config), top_p=_top_p(config),
            reasoning_effort=effort,
        )
    except requests.RequestException as e:
        raise AgentError(f"模型调用失败：{_request_error(e, timeout_s)}")
    except (KeyError, IndexError, TypeError, ValueError) as e:
        raise AgentError(f"模型返回结构异常（缺 choices[0].message.content）：{e}")


def extract_model_json(raw: str) -> str:
    """= generateSegmentTerrainAI：剥开头 think 块 + markdown 围栏后 trim。"""
    text = _THINK_HEAD_RE.sub("", raw, count=1)
    text = _FENCE_HEAD_RE.sub("", text, count=1)
    text = _FENCE_TAIL_RE.sub("", text)
    return text.strip()


def _reject_constant(name: str) -> None:
    # JS 的 JSON.parse 不认 NaN / Infinity 字面量：这里同样拒绝，与游戏内同样走到「返回不是合法 JSON」
    raise ValueError(f"非法常量 {name}")


def generate(*, plugin_root: Path, config: dict, terrain_ref: dict, meta: dict, width: int,
             height: int = SEG_HEIGHT) -> dict:
    """
    调地形 agent 出图块层并校验。成功返回：
      { layers, note, elapsedMs, raw, systemPromptChars, userPromptChars }
    失败抛 AgentError（message 说明是模型侧还是校验侧）。
    """
    system = system_prompt(plugin_root)
    user = user_prompt(terrain_ref, meta, width, height)
    started = time.time()
    raw = call_text_model(config, system, user)
    elapsed_ms = int((time.time() - started) * 1000)

    text = extract_model_json(raw or "")
    if not text:
        raise AgentError("LLM 返回空")
    try:
        tiled = json.loads(text, parse_constant=_reject_constant)
    except ValueError as e:
        raise AgentError(f"LLM 返回不是合法 JSON（{e}）；原文开头：{text[:200]}")
    layers, error = validate_layers(tiled, width, height)
    if error:
        # 与游戏内同一句话：校验不过 → 保持兜底拼装。附上原文方便排查提示词 / 模板。
        raise AgentError(f"地形层校验未通过（{error}）——游戏内此时同样回落兜底拼装；原文开头：{text[:300]}")
    note = tiled.get("note") if isinstance(tiled, dict) and isinstance(tiled.get("note"), str) else ""
    return {
        "layers": layers,
        "note": note,
        "elapsedMs": elapsed_ms,
        "raw": text[:RAW_MAX_CHARS],
        "systemPromptChars": len(system),
        "userPromptChars": len(user),
    }


# ───────────────────────── 校验（= validateTerrainLayers）─────────────────────────
def _tmpl(layer, key: str) -> str:
    """报错文案里的 ${l.xxx}：属性缺失 → "undefined"，其余按 JS String(v)。"""
    if isinstance(layer, dict) and key in layer:
        return js_string(layer[key])
    return "undefined"


def _layer_name(layer, index: int) -> str:
    """= String(l.name || `layer${out.length}`)"""
    name = layer.get("name") if isinstance(layer, dict) else None
    if name is None or name is False or name == "" or name == 0:
        return f"layer{index}"
    return js_string(name)


def validate_layers(tiled, width: int, height: int = SEG_HEIGHT) -> Tuple[Optional[List[dict]], Optional[str]]:
    """
    = entry.ts validateTerrainLayers：把 agent 返回的 RLE 行解码成 width*height 一维 data 并校验。
    返回 (layers, error)：全合格 → ([{name, width, height, data}], None)；否则 (None, 原因)。
    兼容旧的全量 data 数组格式。
    """
    layers = tiled.get("layers") if isinstance(tiled, dict) else None
    if not isinstance(layers, list) or not layers:
        return None, "无 layers"

    out: List[dict] = []
    for index, layer in enumerate(layers):
        if not isinstance(layer, (dict, list)):
            return None, "layer 非对象"
        # 数组也属于 JS 的 "object"：放行到尺寸检查（属性缺失 → NaN → 尺寸不符）
        source = layer if isinstance(layer, dict) else {}
        if js_number(source.get("width")) != width or js_number(source.get("height")) != height:
            return None, f"尺寸不符 ({_tmpl(layer, 'width')}x{_tmpl(layer, 'height')})"
        # 报错文案用原始的 l.name（缺失 → "undefined"）；只有输出层对象才兜底成 layer<N>
        raw_name = _tmpl(layer, "name")

        data: Optional[List[float]] = None
        rows = source.get("rows")
        if isinstance(rows, list):
            if len(rows) != height:
                return None, f"{raw_name} rows 行数不符 ({len(rows)})"
            data = []
            for r, row_spec in enumerate(rows):
                # JS: Array.isArray(rows[r]) ? rows[r].map(String) : String(rows[r]).split(",")
                runs = ([js_string(x) for x in row_spec] if isinstance(row_spec, list)
                        else js_string(row_spec).split(","))
                row: List[int] = []
                for run in runs:
                    m = _RUN_RE.fullmatch(run.strip(_JS_TRIM))
                    if not m:
                        return None, f'{raw_name} r{r} 非法 run "{run[:20]}"'
                    gid = int(m.group(1))
                    count = int(m.group(2))
                    if gid not in ALLOWED_GIDS:
                        return None, f"非法 gid {gid}"
                    # 超出宽度的部分反正会被截断：不再入列（防 "0 x99999999" 撑爆内存），后续 run 照常校验
                    room = width - len(row)
                    if room > 0:
                        row.extend([gid] * min(count, room))
                # ★ LLM 行长难免漂移：超宽截断、不足用行末 gid 补齐（保底不空洞），不硬失败
                while len(row) < width:
                    row.append(row[-1] if row else 0)
                data.extend(row)
        elif isinstance(source.get("data"), list):
            data = [js_number(x) for x in source["data"]]
        else:
            return None, f"{raw_name} 缺 rows/data"

        if len(data) != width * height:
            return None, f"{raw_name} data 长度不符 ({len(data)})"
        for i, raw_gid in enumerate(data):
            # JS: Number(data[i] || 0) —— 假值（含 NaN）一律按 0 处理
            gid = js_number(0 if js_falsy(raw_gid) else raw_gid)
            if not js_is_integer(gid) or gid not in ALLOWED_GIDS:
                return None, f"非法 gid {js_string(raw_gid)} @{i}"
        out.append({"name": _layer_name(layer, len(out)), "width": width, "height": height, "data": data})

    return out, None


# ───────────────────────── 合并（= mergeAgentTerrain）─────────────────────────
def merge_layers(fallback_tiled: dict, layers: List[dict], width: int, height: int) -> Tuple[dict, List[str]]:
    """
    = convoySegment.ts mergeAgentTerrain：agent 只出图块层（ground → Ground / decor → 其余 tilelayer），
    尺寸对得上才覆盖；对象层（出生点 / 出口 / 宝箱 / 敌人 / NPC）原样保留。
    返回 (合并后的新 tiled, 被替换的图层名列表)；不改入参。
    """
    tiled = copy.deepcopy(fallback_tiled)
    replaced: List[str] = []
    tile_layers = tiled.get("layers") if isinstance(tiled.get("layers"), list) else []
    for layer in tile_layers:
        if not isinstance(layer, dict) or layer.get("type") != "tilelayer":
            continue
        want = "ground" if js_string(layer.get("name")).lower() == "ground" else "decor"
        agent_layer = next(
            (x for x in layers if js_string(x.get("name") if isinstance(x, dict) else None).lower() == want),
            None,
        )
        if agent_layer is None:
            continue
        data = agent_layer.get("data")
        if (js_number(agent_layer.get("width")) != width or not isinstance(data, list)
                or len(data) != width * height):
            continue
        layer["data"] = [gid if (gid := to_int32(js_number(g))) in ALLOWED_GIDS else 0 for g in data]
        replaced.append(js_string(layer.get("name")))
    return tiled, replaced
