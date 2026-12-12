"""纯逻辑：不依赖 torch / stateswap，可脱离 GPU 单测（CI 只装 ruff+pytest）。"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from dataclasses import dataclass, fields
from pathlib import Path

MAX_NEW_TOKENS = 96
DREAM_TOKENS = 64
REPLAY_EVENTS = 3  # 近事以可见文本重放（1.5B 状态事实保持弱，stateswap 工程结论）
DEGEN_MIN_CHARS = 120
DEGEN_MAX_UQ4 = 0.72
DIARY_MAX = 500  # 日记上限：存档与 /diary 端点都随此封顶
DECAY_HUNGER_PER_HOUR = 0.02  # 时间流逝的代价：不喂自然会饿
DECAY_MOOD_DRIFT_PER_HOUR = 0.02  # 心情每小时向中位回归 2%
MAX_LOADED = 8  # GPU 上同时驻留的状态上限，超出按 LRU 卸载到 CPU
MAX_PETS = 30  # 猫窝上限（存档 ~13MB/只，快照另计）
AUTO_SNAPSHOT_HOURS = 24  # 自动存档间隔
MAX_SNAPSHOTS = 3  # 每只猫保留的自动存档数

ACTION_LABELS = {
    "feed": "主人往你碗里倒了一把小鱼干",
    "play": "主人拿出逗猫棒，在空中晃来晃去逗你",
    "pet": "主人轻轻摸了摸你的头和下巴",
    "scold": "主人板着脸，皱着眉责骂了你",
    "bath": "主人把你按进温水盆里，强行给你洗澡",
    "brush": "主人拿出小梳子，顺着你毛的方向轻轻梳理",
}
METER_DELTA = {
    "feed": {"hunger": +0.25, "mood": +0.05},
    "play": {"hunger": -0.05, "mood": +0.20},
    "pet": {"mood": +0.15},
    "scold": {"mood": -0.25},
    "chat": {"mood": +0.03},
    "bath": {"mood": -0.08, "hunger": -0.03},  # 猫都恨洗澡
    "brush": {"mood": +0.12},
}

DREAM_OPENERS = (
    "（你睡着了。梦里有一些模模糊糊的碎片……）",
    "（你做了一个长长的梦，梦里有些熟悉的气味……）",
    "（你在梦里翻了个身，梦见了……）",
    "（睡梦中，一些画面慢慢浮了上来……）",
)


@dataclass
class PetMeta:
    pet_id: str
    name: str
    born_at: float
    interactions: int = 0
    hunger: float = 0.55  # 0~1，越高越饱
    mood: float = 0.55
    persona_id: str = "none"  # 出生大脑来自哪个 S0（none = 冷启动白纸）
    last_seen: float = 0.0  # 上次互动时间；间隔超过梦阈值则先"做梦"
    dreams: int = 0
    last_snapshot: float = 0.0
    base: str = "unknown"  # 出生底座指纹（模型目录名）；存档与底座绑定


_META_FIELDS = frozenset(f.name for f in fields(PetMeta))


def _clamp_meter(value: float, default: float = 0.55) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(v):
        return default
    return min(1.0, max(0.0, v))


def backfill_meta(raw: dict) -> PetMeta:
    """旧存档缺新字段时补默认值；忽略未来版本多余字段；last_seen 缺失回填出生时间（否则永不做梦）。"""
    if not isinstance(raw, dict):
        raise ValueError("meta must be a dict")
    filtered = {k: v for k, v in raw.items() if k in _META_FIELDS}
    meta = PetMeta(**filtered)
    if not meta.last_seen:
        meta.last_seen = meta.born_at
    meta.hunger = _clamp_meter(meta.hunger)
    meta.mood = _clamp_meter(meta.mood)
    return meta


def is_valid_action(action: str) -> bool:
    return action == "chat" or action in ACTION_LABELS


_UNSAFE_FILENAME_RE = re.compile(r'[\x00-\x1f\x7f<>:"/\\|?*]+')


def sanitize_download_name(name: str, fallback: str = "pet") -> str:
    """清理下载文件名中的控制字符/路径分隔符/Windows 非法字符。"""
    cleaned = _UNSAFE_FILENAME_RE.sub("_", str(name or "")).strip(" .")
    return cleaned[:64] or fallback


def select_lru_evictions(
    loaded: list[str],
    keep_id: str,
    max_loaded: int,
    is_pinned: Callable[[str], bool],
    is_resident: Callable[[str], bool],
) -> tuple[list[str], list[str]]:
    """更新 LRU 顺序并选出待卸载候选（纯函数，防止 pinned 宠物导致死循环）。

    返回 (更新后的 loaded 列表, 待卸载的 pet_id 列表)。
    """
    ordered = [x for x in loaded if x != keep_id and is_resident(x)]
    ordered.append(keep_id)
    victims: list[str] = []
    if len(ordered) <= max_loaded:
        return ordered, victims
    need = len(ordered) - max_loaded
    kept: list[str] = []
    for x in ordered:
        if need > 0 and x != keep_id and not is_pinned(x):
            victims.append(x)
            need -= 1
        else:
            kept.append(x)
    return kept, victims


# 回合标记：行首的 "User:"，或紧贴中文/中文标点之后的 "User:"（模型幻觉下一轮时
# 不写换行也不加空格：实测过 "就是这样喵User: （主人摸摸头）" / "好开心！User: ..."）。
# 正文里带空格的 "写 User: 加内容" 不算边界——否则一句正常回复会被拦腰砍断。
_TURN_MARK = re.compile(r"(?:^|\n)User:|(?<=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef~）)])User:")


def apply_stop(text: str) -> tuple[str, bool]:
    """停轮规则（与 stateswap 对齐）：返回 (截断后文本, 是否停止)。

    回合边界是 `\\n\\n`；模型没换行就幻觉下一轮（`User:`）时也要就地截断。
    但**正文里提到 "User:"**（例如教用户写 prompt）不是边界——只有出现在
    行首、或紧贴中文/中文标点之后才算（见 _TURN_MARK）。结尾的部分 "User" 是
    停止符前缀，剥掉。
    """
    if "\n\n" in text:
        return text.split("\n\n")[0], True
    m = _TURN_MARK.search(text)
    if m is not None:
        return text[: m.start()], True
    if text.endswith("\nUser"):
        return text[: -len("\nUser")], True
    if text.endswith("User"):
        return text[: -len("User")], True
    return text, False


def decay_meters(meta: PetMeta, gap_hours: float) -> None:
    """时间流逝的代价：饿意随小时累积，心情缓慢回归中位——
    不回来玩它，它是真的会饿坏的。"""
    if gap_hours <= 0:
        return
    meta.hunger = max(0.0, meta.hunger - gap_hours * DECAY_HUNGER_PER_HOUR)
    meta.mood += (0.5 - meta.mood) * min(1.0, gap_hours * DECAY_MOOD_DRIFT_PER_HOUR)


def meters_hint(meta: PetMeta) -> str:
    def word(v: float, low: str, high: str) -> str:
        return low if v < 0.35 else (high if v > 0.7 else "还行")

    return f"（你现在的身体感受：肚子{word(meta.hunger, '很饿', '很饱')}，心情{word(meta.mood, '低落', '很好')}）"


def trim_diary(diary: list) -> list:
    return diary[-DIARY_MAX:] if len(diary) > DIARY_MAX else diary


def dream_prompt(diary: list, meta: PetMeta, gap_hours: float, opener: str) -> str:
    """梦的提示词：只取真实相处（不引用上一次的梦，避免梦里套梦），
    并把离开时长/身体状态写进去——梦的内容会随饥饿、心情、离开多久而变化。"""
    real = [e for e in diary if isinstance(e, dict) and e.get("label") != "做了一个梦" and e.get("label")]
    lines = "".join(f"- {e['label']}\n" for e in real[-2:])
    days = int(gap_hours // 24)
    slept = f"你睡了大约 {days} 天" if days >= 1 else "你睡了一觉"
    prefix = f"（最近的相处回忆：\n{lines}）\n\n" if lines else ""
    return (
        f"{prefix}"
        f"User: {opener}\n（{slept}，{meters_hint(meta)[1:-1]}）\n\nAssistant: "
    )


_PERSONA_SKIP = re.compile(r"^(zh2en|mem-|mix-|scaling-)")


def discover_personas(s0_dir: str | Path | None) -> dict[str, Path | None]:
    """可选出生人格：{id: s0 文件路径}，创建宠物时注入初始状态。
    过滤任务/实验人格（zh2en 会把一切翻译成英文；mem-/mix-/scaling- 是研究产物）。"""
    personas: dict[str, Path | None] = {"none": None}
    if s0_dir and Path(s0_dir).exists():
        for f in sorted(Path(s0_dir).glob("*/s0.pt")):
            pid = f.parent.name
            if _PERSONA_SKIP.match(pid):
                continue
            personas[pid] = f
    return personas
