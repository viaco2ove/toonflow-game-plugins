# convoy_window.py - 末日车队 · 双向滑动窗口引擎（M1，纯后端、可单测）
#
# 职责：
#   - 段轴建模：有符号整数段号 … -2, -1, 0, 1, 2 …，0 段为出发营地
#   - seed 派生：段号 + session + seedBase 哈希，折返重进按 seed 重生，世界一致
#   - 图片窗口：current±1 必须就绪；最多持有 max_window 段的图，淘汰离 current 最远端
#   - 缓存/记录分离：淘汰只清 imageUrl，玩法痕迹留在 visited（全量账本）
#   - 预生成去重：inflight 集合避免同一段重复触发 agentRun
#
# 本模块不依赖宿主上下文 / plugin/data SDK，只操作普通 dict；
# 持久化由外层把 serialize() 的 dict 写进 plugin/data，from_state() 读回。

import hashlib
from typing import Dict, Any, List, Optional, Set

DEFAULT_MAX_WINDOW = 10
# 淘汰段时从 meta 里剥掉的缓存字段（图 URL 等易失引用）
_CACHE_FIELDS = ("imageUrl",)


def derive_seed(seed_base: str, session_id: str, seg_no: int) -> int:
    """由 seedBase + session + 段号派生稳定种子；同参数永远得到同一种子。"""
    h = hashlib.sha256()
    h.update(f"{seed_base}|{session_id}|{seg_no}".encode("utf-8"))
    return int(h.hexdigest()[:16], 16)


def _key(seg_no: int) -> str:
    return str(seg_no)


class ConvoyWindow:
    """双向滑动窗口管理器。state 即持久层 dict，方法直接在其上改写。"""

    def __init__(self, state: Dict[str, Any], session_id: str,
                 seed_base: Optional[str] = None,
                 max_window: int = DEFAULT_MAX_WINDOW):
        self.state = state
        self.session_id = session_id
        self.max_window = max_window
        self.state.setdefault("window", {})
        self.state.setdefault("visited", {})
        if seed_base is not None:
            self.state["seedBase"] = seed_base
        self.state.setdefault("seedBase", "")
        self.state.setdefault("current", 0)
        # inflight 仅内存态：会话重载后清空，缺段在下一次 ensure 时重新生成
        self._pending: Set[int] = set()

    # ---------- 构造 / 序列化 ----------

    @classmethod
    def from_state(cls, state: Dict[str, Any], session_id: str,
                   seed_base: Optional[str] = None,
                   max_window: int = DEFAULT_MAX_WINDOW) -> "ConvoyWindow":
        """从 plugin/data 读回的 dict 恢复一个窗口管理器。"""
        return cls(state, session_id, seed_base=seed_base, max_window=max_window)

    def serialize(self) -> Dict[str, Any]:
        """导出可落库的纯 dict（不含内存 inflight 集合）。"""
        return {
            "current": self.current,
            "seedBase": self.state["seedBase"],
            "window": self.state["window"],
            "visited": self.state["visited"],
        }

    # ---------- 基础读取 ----------

    @property
    def current(self) -> int:
        return int(self.state["current"])

    def seed_of(self, seg_no: int) -> int:
        return derive_seed(self.state["seedBase"], self.session_id, seg_no)

    def neighbors(self) -> List[int]:
        return [self.current - 1, self.current + 1]

    def window_segments(self) -> List[int]:
        return sorted(int(k) for k in self.state["window"].keys())

    def visited_segments(self) -> List[int]:
        return sorted(int(k) for k in self.state["visited"].keys())

    def get_segment(self, seg_no: int) -> Optional[Dict[str, Any]]:
        meta = self.state["window"].get(_key(seg_no))
        return meta if meta is not None else self.state["visited"].get(_key(seg_no))

    # ---------- 段注册 ----------

    def register_segment(self, seg_no: int, meta: Dict[str, Any]) -> Dict[str, Any]:
        """把一段已生成的元数据登记进窗口，并同步写账本；返回合并后的 meta。"""
        k = _key(seg_no)
        merged = dict(self.state["window"].get(k, {}))
        merged.update(meta)
        merged.setdefault("seg", seg_no)
        merged.setdefault("seed", self.seed_of(seg_no))
        self.state["window"][k] = merged

        # 账本合并：窗口 meta 与历史痕迹叠加，痕迹不被覆盖清除
        traces = dict(self.state["visited"].get(k, {}))
        traces.update({kk: vv for kk, vv in merged.items() if kk not in _CACHE_FIELDS})
        self.state["visited"][k] = traces

        self._pending.discard(seg_no)
        self._evict_if_overflow()
        return merged

    def record_trace(self, seg_no: int, trace: Dict[str, Any]) -> None:
        """只写玩法痕迹（搜刮/战斗/NPC 关系），不进图片窗口。"""
        k = _key(seg_no)
        merged = dict(self.state["visited"].get(k, {}))
        merged.update(trace)
        self.state["visited"][k] = merged

    # ---------- 移动 / 预生成 ----------

    def ensure_ready(self) -> List[int]:
        """返回邻段中需要异步生成的段号（不在窗口且未在 inflight）。"""
        needed: List[int] = []
        for seg in self.neighbors():
            k = _key(seg)
            if k not in self.state["window"] and seg not in self._pending:
                needed.append(seg)
        return needed

    def mark_pending(self, seg_no: int) -> None:
        self._pending.add(seg_no)

    def clear_pending(self, seg_no: int) -> None:
        self._pending.discard(seg_no)

    def move(self, target: int) -> Dict[str, Any]:
        """
        车队移动到目标段号。
        返回：current / 待生成段号 / 被淘汰段号 / 当前 inflight。
        """
        target = int(target)
        # 离开当前段前，把当前段痕迹记入账本
        self.record_trace(self.current, {"lastVisited": self.current})
        self.state["current"] = target

        needed = self.ensure_ready()
        for seg in needed:
            self.mark_pending(seg)

        evicted = self._evict_if_overflow()
        return {
            "current": target,
            "generate": needed,
            "evicted": evicted,
            "pending": sorted(self._pending),
        }

    # ---------- 淘汰 ----------

    def _evict_if_overflow(self) -> List[int]:
        """窗口超容量时淘汰离 current 最远的一端；被淘汰段痕迹转入 visited。"""
        evicted: List[int] = []
        keys = [int(k) for k in self.state["window"].keys()]
        while len(keys) > self.max_window:
            low, high = min(keys), max(keys)
            # 两端距 current 取较远者；等距时淘汰低端（先出发的一侧）
            drop = low if (self.current - low) >= (high - self.current) else high
            k = _key(drop)
            meta = self.state["window"].pop(k)
            # 账本保留非缓存字段
            traces = dict(self.state["visited"].get(k, {}))
            traces.update({kk: vv for kk, vv in meta.items() if kk not in _CACHE_FIELDS})
            self.state["visited"][k] = traces
            evicted.append(drop)
            keys.remove(drop)
        return evicted
