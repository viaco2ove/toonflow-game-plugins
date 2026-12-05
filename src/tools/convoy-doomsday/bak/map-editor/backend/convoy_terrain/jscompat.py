"""
JS 语义小工具 —— 复刻 JS 的 String() / Number() 转换
======================================================
地形命中（loadTerrainRef）、RLE 校验（validateTerrainLayers）都是从插件 TS 逐行移植来的。
JS 的隐式转换和 Python 差别不小（Number("")=0、Number(null)=0、Number("1_000")=NaN、
String(1.0)="1"…），差一点就会出现「游戏里通过、编辑器里报非法 gid」的假阴性。
所有移植函数一律经由这里做转换，保证逐值一致。
"""
import json
import math
import re

# JS 数值字面量（十进制 + 十六进制）；故意不认 Python float() 额外接受的 1_000 / nan / inf
_DEC_RE = re.compile(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$")
_HEX_RE = re.compile(r"^0[xX][0-9a-fA-F]+$")

NAN = float("nan")


def js_string(value) -> str:
    """JS String(v)。None 按 null 处理（→ "null"）；整数值的浮点不带 ".0"。"""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        if value.is_integer() and abs(value) < 1e21:
            return str(int(value))
    if isinstance(value, (list, tuple)):
        # JS Array → join(",")，其中 null / undefined 记为空串
        return ",".join("" if x is None else js_string(x) for x in value)
    if isinstance(value, dict):
        return "[object Object]"
    return str(value)


def js_falsy(value) -> bool:
    """JS 的假值：undefined / null / false / 0 / -0 / NaN / ""（注意 Python 的 nan 是真值）。"""
    if value is None or value is False:
        return True
    if isinstance(value, (int, float)):
        return value == 0 or (isinstance(value, float) and math.isnan(value))
    return value == ""


def js_number(value) -> float:
    """JS Number(v) → float；非法值返回 NaN（用 math.isnan 判断）。"""
    if value is None:          # Number(null) === 0
        return 0.0
    if value is True:
        return 1.0
    if value is False:
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        s = value.strip()
        if s == "":
            return 0.0          # Number("") / Number("  ") === 0
        if _HEX_RE.match(s):
            return float(int(s, 16))
        if _DEC_RE.match(s):
            return float(s)
        return NAN
    if isinstance(value, list):
        # Number([]) === 0；单元素数组转该元素；其余 NaN
        return 0.0 if not value else (js_number(value[0]) if len(value) == 1 else NAN)
    return NAN                 # 对象等一律 NaN


def js_is_integer(n: float) -> bool:
    """JS Number.isInteger(n)：有限且无小数部分。"""
    return math.isfinite(n) and n == math.floor(n)


def to_int32(n: float) -> int:
    """JS `x | 0`（ToInt32）：向零截断、NaN/Infinity → 0、超 32 位回绕，结果带符号。"""
    u = int(n) & 0xFFFFFFFF if math.isfinite(n) else 0
    return u - 0x100000000 if u >= 0x80000000 else u


def js_number_text(value: float) -> str:
    """
    JS Number → 十进制文本（= JSON.stringify 里的数字写法，ECMA-262 Number::toString(10)）。
    用「最短可往返」的有效数字；指数在 (-6, 21] 之外才用科学计数法。
    Python 的 repr 给出同样的最短数字，但定点/指数的分界不同，且 int(float) 会展开成精确值
    （15640344950854828032 而不是 JS 的 15640344950854828000）。
    """
    if math.isnan(value) or math.isinf(value):
        return "null"           # JSON.stringify(NaN / Infinity) → null
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    mantissa, _, exp_text = repr(abs(value)).partition("e")
    int_part, _, frac_part = mantissa.partition(".")
    exp = int(exp_text) if exp_text else 0
    all_digits = int_part + frac_part
    # 最高有效数字的十进制指数 E：value = d.ddd × 10^E；n = E + 1 是「小数点前的位数」
    e_lead = exp + len(int_part) - 1 - (len(all_digits) - len(all_digits.lstrip("0")))
    digits = all_digits.strip("0")
    k, n = len(digits), e_lead + 1
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * (-n) + digits
    e = n - 1
    return sign + digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + ("+" if e >= 0 else "-") + str(abs(e))


def js_json_stringify(value) -> str:
    """
    JS JSON.stringify(obj) 的等价输出（无空格、非 ASCII 原样、数字按 JS 规则）。
    用于把 JSON 嵌进提示词：要和游戏内拼出的文本逐字一致。
    """
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):      # 超过 2^53 的整数在 JS 里是 double
        return str(value) if abs(value) < 2 ** 53 else js_number_text(float(value))
    if isinstance(value, float):
        return js_number_text(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(js_json_stringify(x) for x in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(
            f"{json.dumps(str(k), ensure_ascii=False)}:{js_json_stringify(v)}" for k, v in value.items()
        ) + "}"
    raise TypeError(f"无法按 JSON.stringify 序列化：{type(value).__name__}")
