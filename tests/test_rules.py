"""MemoPet 纯逻辑测试（不依赖 torch / GPU / 模型权重，CI 可跑）。

覆盖：停轮截断规则、时间衰减数学、出生人格过滤、日记封顶、旧存档回填、
梦提示词的内容约束。
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from memopet.rules import (  # noqa: E402
    DIARY_MAX,
    MAX_PETS,
    PetMeta,
    apply_stop,
    backfill_meta,
    decay_meters,
    discover_personas,
    dream_prompt,
    is_valid_action,
    meters_hint,
    sanitize_download_name,
    select_lru_evictions,
    trim_diary,
)

# ---------- 停轮截断 ----------

def test_apply_stop_turn_boundary():
    assert apply_stop("喵~好开心\n\nUser: 下一轮") == ("喵~好开心", True)
    assert apply_stop("正常的一句回复") == ("正常的一句回复", False)


def test_apply_stop_hallucinated_user_turn():
    # 模型没换行就幻觉下一轮：就地截断（真实 smoke 测试里抓到的 bug）
    assert apply_stop("就是这样喵User: （主人摸摸头）") == ("就是这样喵", True)
    # 紧贴中文标点或波浪线之后的 User: 也应截断
    assert apply_stop("好开心！User: 喂食") == ("好开心！", True)
    assert apply_stop("（摇尾巴）User: 摸摸") == ("（摇尾巴）", True)
    assert apply_stop("喵~User: 玩") == ("喵~", True)


def test_apply_stop_ignores_inline_mention():
    """正文里提到 "User:"（教用户写 prompt）不是回合边界——旧实现用
    子串匹配，会把一句正常回复拦腰砍断。"""
    text = "你可以写 User: 加内容来构造 prompt"
    assert apply_stop(text) == (text, False)


def test_apply_stop_newline_boundary():
    assert apply_stop("第一行内容\nUser: 第二行") == ("第一行内容", True)
    assert apply_stop("第一行内容\nUser") == ("第一行内容", True)


def test_apply_stop_partial_stop_token():
    # 停止符前缀 "User"：剥掉并停止，不喂回状态
    assert apply_stop("说完了User") == ("说完了", True)
    assert apply_stop("说完了User:") == ("说完了", True)


# ---------- 时间衰减 ----------

def test_decay_meters_one_day():
    m = PetMeta(pet_id="t", name="t", born_at=0.0, hunger=1.0, mood=0.0)
    decay_meters(m, 24.0)
    assert abs(m.hunger - 0.52) < 0.01
    assert abs(m.mood - 0.24) < 0.01  # 向中位走完 48% 的路程


def test_decay_meters_clamps_and_noop():
    m = PetMeta(pet_id="t", name="t", born_at=0.0, hunger=1.0, mood=0.0)
    decay_meters(m, 100.0)
    assert m.hunger == 0.0
    before = (m.hunger, m.mood)
    decay_meters(m, 0.0)  # 无间隔不衰减
    assert (m.hunger, m.mood) == before


def test_meters_hint_qualifies_state():
    hungry = PetMeta(pet_id="t", name="t", born_at=0.0, hunger=0.1, mood=0.1)
    happy = PetMeta(pet_id="t", name="t", born_at=0.0, hunger=0.9, mood=0.9)
    assert "很饿" in meters_hint(hungry) and "低落" in meters_hint(hungry)
    assert "很饱" in meters_hint(happy) and "很好" in meters_hint(happy)


# ---------- 出生人格过滤 ----------

def test_discover_personas_filters_task_and_experiment(tmp_path):
    for pid in ("neko-1.5b", "zh2en-1.5b", "mem-100", "mix-a", "scaling-neko-50", "chat-buddy"):
        d = tmp_path / pid
        d.mkdir()
        (d / "s0.pt").write_bytes(b"stub")
    got = set(discover_personas(tmp_path))
    assert got == {"none", "neko-1.5b", "chat-buddy"}
    assert discover_personas(None) == {"none": None}


# ---------- 日记与旧存档 ----------

def test_trim_diary_caps():
    diary = [{"t": i} for i in range(DIARY_MAX + 100)]
    trimmed = trim_diary(diary)
    assert len(trimmed) == DIARY_MAX
    assert trimmed[-1]["t"] == DIARY_MAX + 99


def test_backfill_meta_old_save():
    # 旧存档没有 last_seen/persona_id/dreams：默认值补齐，last_seen 回填出生时间
    raw = {"pet_id": "abc", "name": "年糕", "born_at": 123.0}
    m = backfill_meta(raw)
    assert m.persona_id == "none" and m.dreams == 0
    assert m.last_seen == 123.0


def test_backfill_meta_handles_extra_fields_none_and_out_of_range():
    raw = {
        "pet_id": "abc",
        "name": "年糕",
        "born_at": 123.0,
        "last_seen": None,
        "hunger": 99.0,
        "mood": float("nan"),
        "future_field": "ignored",
    }
    m = backfill_meta(raw)
    assert m.last_seen == 123.0
    assert m.hunger == 1.0
    assert m.mood == 0.55


def test_backfill_meta_rejects_non_dict():
    pytest = __import__("pytest")
    with pytest.raises(ValueError):
        backfill_meta("not-a-dict")  # type: ignore[arg-type]


# ---------- 梦提示词 ----------

def test_dream_prompt_excludes_previous_dreams_and_mentions_state():
    meta = PetMeta(pet_id="t", name="t", born_at=0.0, hunger=0.1, mood=0.2)
    diary = [
        {"t": 1, "label": "主人喂了小鱼干", "reply": "喵"},
        {"t": 2, "label": "做了一个梦", "reply": "梦到鱼干山"},
        {"t": 3, "label": "主人摸了摸头", "reply": "呼噜"},
    ]
    prompt = dream_prompt(diary, meta, 50.0, "（你睡着了……）")
    assert "喂了小鱼干" in prompt and "摸了摸头" in prompt
    assert "梦到鱼干山" not in prompt  # 梦里不套梦
    assert "睡了大约 2 天" in prompt
    assert "很饿" in prompt


def test_dream_prompt_empty_real_diary():
    meta = PetMeta(pet_id="t", name="t", born_at=0.0, hunger=0.5, mood=0.5)
    prompt = dream_prompt([{"t": 1, "label": "做了一个梦", "reply": "旧梦"}], meta, 10.0, "（你睡着了……）")
    assert "最近的相处回忆" not in prompt
    assert "你睡了一觉" in prompt


# ---------- LRU 淘汰（回归：pinned 位于队首不死循环） ----------

def test_select_lru_evictions_skips_pinned_without_hanging():
    loaded = ["p1", "p2", "p3", "p4"]
    pinned = {"p1"}  # 队首被钉住：旧 while 循环会 pop(0)+insert(0) 死循环
    kept, victims = select_lru_evictions(
        loaded, keep_id="p5", max_loaded=3,
        is_pinned=pinned.__contains__,
        is_resident=lambda _: True,
    )
    assert victims == ["p2", "p3"]
    assert kept == ["p1", "p4", "p5"]


def test_select_lru_evictions_all_pinned_terminates():
    loaded = ["p1", "p2", "p3"]
    pinned = {"p1", "p2", "p3"}
    kept, victims = select_lru_evictions(
        loaded, keep_id="p4", max_loaded=2,
        is_pinned=pinned.__contains__,
        is_resident=lambda _: True,
    )
    assert victims == []
    assert kept == ["p1", "p2", "p3", "p4"]


def test_select_lru_evictions_prunes_non_resident():
    loaded = ["gone", "p1", "p2"]
    resident = {"p1", "p2", "p3"}
    kept, victims = select_lru_evictions(
        loaded, keep_id="p3", max_loaded=3,
        is_pinned=lambda _: False,
        is_resident=resident.__contains__,
    )
    assert victims == []
    assert kept == ["p1", "p2", "p3"]


# ---------- 动作校验与文件名清理 ----------

def test_is_valid_action():
    assert is_valid_action("feed") and is_valid_action("chat") and is_valid_action("brush")
    assert not is_valid_action("explode") and not is_valid_action("")


def test_sanitize_download_name():
    assert sanitize_download_name("年糕") == "年糕"
    assert sanitize_download_name('a/b\\c:"*?\r\n') == "a_b_c_"
    assert sanitize_download_name("...", fallback="abc123") == "abc123"


# ---------- 路径安全（宠物 id 来自不可信存档）----------

def test_validate_id_rejects_traversal():
    r"""pet_id 会拼成 pets/<id>.pt：`..\..\secret` 在 Windows 上能删到目录外。

    stateswap 是运行时依赖（memopet 复用它的引擎/分词器）。CI 只装 ruff+pytest
    （见 .github/workflows/ci.yml：这个仓库承诺"纯逻辑不依赖 GPU/stateswap"），
    所以这里条件跳过；本地（有 stateswap 的环境）会真正执行。
    """
    pytest = __import__("pytest")
    validate_id = pytest.importorskip("stateswap.safety").validate_id

    for bad in (r"..\victim", "../victim", "..", "a b", "", "x" * 40):
        try:
            validate_id(bad, kind="pet_id")
        except ValueError:
            continue
        raise AssertionError(f"validate_id accepted {bad!r}")
    assert validate_id("0e5dd9af7c") == "0e5dd9af7c"


def test_safe_join_blocks_escape(tmp_path):
    pytest = __import__("pytest")
    safe_join = pytest.importorskip("stateswap.safety").safe_join

    assert safe_join(tmp_path, "abc") == (tmp_path / "abc").resolve()
    for bad in ("../evil", r"..\evil"):
        try:
            safe_join(tmp_path, bad)
        except ValueError:
            continue
        raise AssertionError(f"safe_join accepted {bad!r}")


def test_max_pets_cap_is_shared_constant():
    """create / fork / import 三个入口共用同一上限（以前只有 create 检查）。"""
    assert MAX_PETS == 30
