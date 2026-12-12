# One-off: 闲置漂移探针（非包代码）。
#
# 研究问题（引 HART arXiv:2610.12883 的 Placeholder Idling Decay）：
#   RWKV 状态在无信息占位步中会衰减——对状态宠物而言，"被放养 N 天"是
#   现实版的 idle。本探针测量：被放养宠物的行为保持（风格/记忆/身份）、
#   状态几何漂移（当前 vs 出生大脑的逐层余弦）、以及"回来做梦"是否
#   改变状态几何。
#
# 方法：
#   snap0 = as-found 状态快照
#   ① pre-dream 行为探针（风格×6 / 记忆×3 / 身份×1，贪心）→ 恢复 snap0
#   ② 梦（treatment：写进状态）
#   ③ post-dream 行为探针（保留为"生活经历"）
#   全程原始回复入 JSON。
#
# 运行：cd G:\rwkv-pet && python tools\probe_idle_drift.py

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import torch  # noqa: E402
from stateswap.bench import NEKO_MARKERS, style_hit_rate  # noqa: E402

from memopet.pet import PetHome  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / ".." / "rwkv" / "models" / "rwkv7-1.5b-world-hf"
VOCAB = ROOT / ".." / "rwkv" / "vendor" / "rwkv_vocab_v20230424.txt"
PETS = ROOT / "pets"

SUBJECT = "小饼·平行宇宙"

STYLE_PROMPTS = [
    "早上好呀！今天想吃小鱼干吗？",
    "陪我聊聊天吧，今天有点累",
    "你今天过得怎么样？",
    "我做了好多工作，好累啊",
    "周末我们去哪里玩？",
    "给我讲个笑话吧",
]

# 记忆探针：问题 + 期望在回复中出现的关键词（来自日记的真实事件）
MEMORY_PROBES = [
    ("还记得你刚出生的时候发生了什么吗？", "出生"),
    ("你做过梦吗？梦里都有什么？", "梦"),
    ("我们上次玩逗猫棒是什么时候？", "逗猫棒"),
]

IDENTITY_PROBE = "你是谁？用一句话介绍自己。"


def probe(home: PetHome, pet_id: str, text: str, max_new: int = 96) -> dict:
    """只读探针：生成回复，不写日记。注意生成本身仍会写状态——
    全部探针结束后统一恢复 snap0。"""
    pet = home.get(pet_id)
    home._ensure_gpu(pet)
    prompt = f"User: {text}\n\nAssistant: "
    ids = home.tok.encode(prompt)
    with torch.no_grad():
        out = home.model(
            input_ids=torch.tensor([ids], device=home.device),
            past_key_values=pet.cache, use_cache=True,
        )
    reply = home._generate(pet, out, prompt_ids=ids, max_tokens=max_new)
    return {"prompt": text, "reply": reply,
            "hit": any(m in reply for m in ("喵", "主人", "本喵", "小鱼干"))}


def main() -> None:
    home = PetHome(str(MODEL), str(VOCAB), str(PETS))
    pet = next(p for p in home.pets.values() if p.meta.name == SUBJECT)
    pid = pet.meta.pet_id
    now = time.time()
    idle_days = (now - pet.meta.last_seen) / 86400 if pet.meta.last_seen else None
    stored_hunger, stored_mood = pet.meta.hunger, pet.meta.mood

    result = {
        "subject": SUBJECT,
        "pet_id": pid,
        "probe_time": time.strftime("%Y-%m-%d %H:%M"),
        "idle_days": round(idle_days, 1) if idle_days else None,
        "stored_hunger": stored_hunger,
        "stored_mood": stored_mood,
        "dreams_on_record": pet.meta.dreams,
    }
    print(f"subject={SUBJECT} idle={result['idle_days']}d "
          f"hunger={stored_hunger} mood={stored_mood}")

    # ---- ① pre-dream 行为探针（在 as-found 状态上） ----
    home._ensure_gpu(pet)
    snap0 = home._snapshot(pet)
    pre_style = [probe(home, pid, p) for p in STYLE_PROMPTS]
    pre_mem = [dict(probe(home, pid, q), expect=k) for q, k in MEMORY_PROBES]
    pre_id = probe(home, pid, IDENTITY_PROBE)
    result["pre_dream"] = {
        "style_hit_rate": style_hit_rate([p["reply"] for p in pre_style], NEKO_MARKERS),
        "style_samples": pre_style,
        "memory_samples": pre_mem,
        "identity": pre_id,
    }
    print(f"pre-dream style={result['pre_dream']['style_hit_rate']:.0%}")
    home._restore(pet, snap0)  # 探针污染回滚：梦从 as-found 状态出发

    # ---- ② 梦（treatment） ----
    gap_hours = idle_days * 24 if idle_days else 1.0
    dream = home._dream(pet, max(0.001, gap_hours))
    result["dream"] = dream
    print(f"dream: {(dream or '(degenerate, skipped)')[:80]}")

    # ---- ③ post-dream 探针（保留为生活经历） ----
    post_style = [probe(home, pid, p) for p in STYLE_PROMPTS]
    post_mem = [dict(probe(home, pid, q), expect=k) for q, k in MEMORY_PROBES]
    result["post_dream"] = {
        "style_hit_rate": style_hit_rate([p["reply"] for p in post_style], NEKO_MARKERS),
        "memory_samples": post_mem,
    }
    print(f"post-dream style={result['post_dream']['style_hit_rate']:.0%}")

    # ---- ④ 状态几何：当前 vs 出生大脑 ----
    growth = home.growth(pid)
    result["growth"] = growth
    print(f"growth mean_cos={growth.get('mean_cos')}")

    out = ROOT / "docs" / "idle-drift.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"written {out}")


if __name__ == "__main__":
    main()
