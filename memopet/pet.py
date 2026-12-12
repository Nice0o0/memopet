"""MemoPet: 一只以 RWKV-7 递归状态为大脑的电子宠物。

核心思想：宠物的一切经历都保存在一个恒定大小（1.5B ≈ 12.8MB）的递归状态
张量里——存档 = 保存张量，分身 = 复制张量，读档 = 加载张量。
KV-cache 模型做不了这个玩具：它的"记忆"随对话长度无限膨胀且绑定 token 位置。

复用 stateswap 的底座加载 / 分词器 / 采样器 / 退化护栏；游戏逻辑独立。
纯逻辑（停轮规则/衰减/人格过滤）在 rules.py，可脱离 GPU 单测。
"""

from __future__ import annotations

import codecs
import contextlib
import random
import shutil
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path

import torch
from stateswap.engine import Engine, _unique_4gram_ratio
from stateswap.lowrank import lowrank_reconstruct, svd_truncate
from stateswap.s0 import S0, load_base_model, load_persona_file, load_s0_payload, make_cache
from stateswap.safety import safe_join, validate_id
from stateswap.tokenizer import load_tokenizer

from .rules import (
    ACTION_LABELS,
    AUTO_SNAPSHOT_HOURS,
    DEGEN_MAX_UQ4,
    DEGEN_MIN_CHARS,
    DIARY_MAX,
    DREAM_OPENERS,
    DREAM_TOKENS,
    MAX_LOADED,
    MAX_NEW_TOKENS,
    MAX_PETS,
    MAX_SNAPSHOTS,
    METER_DELTA,
    REPLAY_EVENTS,
    PetMeta,
    apply_stop,
    backfill_meta,
    decay_meters,
    discover_personas,
    dream_prompt,
    is_valid_action,
    meters_hint,
    select_lru_evictions,
    trim_diary,
)

_STATE_KEYS = ("recurrent_state", "conv_state", "ffn_state")


@dataclass
class MemoPet:
    meta: PetMeta
    cache: object | None  # fla Cache：递归状态就是这只猫的大脑（None = 已卸载到 CPU）
    diary: list = field(default_factory=list)
    parked: dict | None = None  # {layer_idx: (rec, conv, ffn)} on CPU
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)


class PetHome:
    """管理模型（单例）与所有宠物的持久状态。"""

    def __init__(self, model_dir: str, vocab: str, pets_dir: str | Path,
                 s0_dir: str | Path | None = None, dream_gap_hours: float = 6.0,
                 device: str = "cuda"):
        self.model = load_base_model(model_dir, device=device)
        self.tok = load_tokenizer(vocab)
        self.device = device
        self.pets_dir = Path(pets_dir)
        self.pets_dir.mkdir(parents=True, exist_ok=True)
        self.births_dir = self.pets_dir / "births"
        self.births_dir.mkdir(exist_ok=True)
        self.snapshots_dir = self.pets_dir / "snapshots"
        self.snapshots_dir.mkdir(exist_ok=True)
        self.dream_gap_sec = max(0.0, dream_gap_hours) * 3600
        self.base_tag = Path(model_dir).name  # 底座指纹：存档与底座绑定
        self.personas = discover_personas(s0_dir)
        self.pets: dict[str, MemoPet] = {}
        self._loaded: list[str] = []  # GPU 常驻 LRU（设备上的顺序）
        self._pinned: dict[str, int] = {}  # 引用计数：正在交互/读状态时 LRU 不得卸载
        self._lock = threading.Lock()
        for f in sorted(self.pets_dir.glob("*.pt")):
            try:
                self._adopt(f)
            except Exception as e:  # noqa: BLE001
                print(f"[memopet] 跳过损坏存档 {f.name}: {e}")

    # ---------- 状态装载 / 卸载（LRU） ----------

    def _blank_cache(self, s0_path: Path | None = None):
        holder = S0(self.model).to(self.device)
        if s0_path is not None:
            holder.load_stacked(load_s0_payload(load_persona_file(s0_path)))
        return make_cache(self.model, holder, detach_states=True)

    def _ensure_gpu(self, pet: MemoPet) -> None:
        if pet.cache is not None:
            self._touch(pet.meta.pet_id)
            return
        pet.cache = self._blank_cache()
        for i, (rec, conv, ffn) in (pet.parked or {}).items():
            pet.cache.update(
                recurrent_state=rec.to(self.device),
                conv_state=conv.to(self.device),
                ffn_state=ffn.to(self.device),
                layer_idx=int(i), offset=0,
            )
        pet.parked = None
        self._touch(pet.meta.pet_id)

    def _touch(self, pid: str) -> None:
        """记录 LRU 顺序，并把超额的猫卸载到 CPU。

        锁序：先拿 self._lock 收集候选并**释放**，再逐个尝试 pet.lock。
        在 self._lock 内直接 acquire pet.lock 会与"持 pet.lock 再调
        _ensure_gpu→_touch"（interact/growth/fork）形成 ABBA 死锁。
        """
        with self._lock:
            self._loaded, victim_ids = select_lru_evictions(
                self._loaded,
                keep_id=pid,
                max_loaded=MAX_LOADED,
                is_pinned=lambda x: self._pinned.get(x, 0) > 0,
                is_resident=lambda x: (p := self.pets.get(x)) is not None and p.cache is not None,
            )
            victims = [p for vid in victim_ids if (p := self.pets.get(vid)) is not None]
        for p in victims:
            vid = p.meta.pet_id
            if p.lock.acquire(blocking=False):
                try:
                    with self._lock:
                        evict = self._pinned.get(vid, 0) == 0 and vid in self.pets
                    if evict:
                        self._park(p)
                    else:
                        with self._lock:
                            if p.cache is not None and vid in self.pets and vid not in self._loaded:
                                self._loaded.insert(0, vid)
                finally:
                    p.lock.release()
            else:
                # 另一个线程刚抢到 p.lock：保留在 _loaded 里避免 GPU 泄漏
                with self._lock:
                    if p.cache is not None and vid in self.pets and vid not in self._loaded:
                        self._loaded.insert(0, vid)

    @contextlib.contextmanager
    def _pinned_lock(self, pet: MemoPet):
        """持有 pet.lock 的同时把该宠物标记为 LRU 不可卸载（引用计数支持并发等待者）。

        交互/成长/分身读取状态期间，别的线程不能把 cache 卸载掉（否则
        读到一半 pet.cache 变 None）。计数递增与加锁解耦自 self._lock，
        避免死锁且不因前一个等待者退出而过早解除标记。
        """
        pid = pet.meta.pet_id
        with self._lock:
            self._pinned[pid] = self._pinned.get(pid, 0) + 1
        try:
            with pet.lock:
                yield
        finally:
            with self._lock:
                cnt = self._pinned.get(pid, 0) - 1
                if cnt <= 0:
                    self._pinned.pop(pid, None)
                else:
                    self._pinned[pid] = cnt

    def _park(self, pet: MemoPet) -> None:
        if pet.cache is None:
            return
        pet.parked = {
            i: tuple(pet.cache[i][k].to("cpu") for k in _STATE_KEYS)
            for i in range(self.model.config.num_hidden_layers)
        }
        pet.cache = None

    # ---------- 存档 I/O ----------

    def _snapshot(self, pet: MemoPet) -> list:
        self._ensure_gpu(pet)
        return [
            tuple(pet.cache[i][k].to("cpu") for k in _STATE_KEYS)
            for i in range(self.model.config.num_hidden_layers)
        ]

    def _restore(self, pet: MemoPet, snap: list) -> None:
        pet.cache = self._blank_cache()
        for i, (rec, conv, ffn) in enumerate(snap):
            pet.cache.update(
                recurrent_state=rec.to(self.device),
                conv_state=conv.to(self.device),
                ffn_state=ffn.to(self.device),
                layer_idx=i, offset=0,
            )
        pet.parked = None
        self._touch(pet.meta.pet_id)

    def _state_mb(self) -> float:
        """单只猫的递归状态字节数。

        recurrent 是 fp32（S₀ 拷贝保持 fp32），conv/ffn 是模型 dtype（bf16）——
        按实际计 1.5B ≈ 12.78MB、0.4B ≈ 6.39MB，与 engine 的 memory_mb 同口径。
        """
        cfg = self.model.config
        h = cfg.hidden_size
        head_dim = cfg.head_dim
        heads = h // head_dim
        layers = cfg.num_hidden_layers
        act = next(self.model.parameters()).element_size()
        per_layer = heads * head_dim * head_dim * 4 + 2 * h * act
        return layers * per_layer / 1e6

    def _path(self, pet_id: str) -> Path:
        """存档文件的唯一路径构造入口：id 校验 + 目录包含性兜底。

        pet_id 可能来自导入的存档（不可信来源），以前直接拼 `pets/{id}.pt`
        就能写到目录外（Windows 下 `..%5C..%5Csecret` 会解码成反斜杠）。
        """
        return safe_join(self.pets_dir, validate_id(pet_id, kind="pet_id"), suffix=".pt")

    def _payload(self, pet: MemoPet) -> dict:
        if pet.cache is not None:
            state = {
                i: tuple(pet.cache[i][k].to("cpu") for k in _STATE_KEYS)
                for i in range(self.model.config.num_hidden_layers)
            }
        else:
            state = pet.parked or {}
        return {"meta": asdict(pet.meta), "diary": trim_diary(pet.diary), "state": state}

    def _save(self, pet: MemoPet) -> None:
        pid = pet.meta.pet_id
        with self._lock:
            if pid not in self.pets:
                return  # 已被放归：交互中删除的猫不回写存档（否则重启后僵尸复活）
        target = self._path(pid)
        tmp = target.with_suffix(".pt.tmp")
        try:
            torch.save(self._payload(pet), tmp)
            with self._lock:
                if pid not in self.pets:
                    tmp.unlink(missing_ok=True)
                    return
                tmp.replace(target)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise

    def _validate_diary(self, diary: object) -> list:
        if not isinstance(diary, list) or not all(isinstance(e, dict) for e in diary):
            raise ValueError("存档里的 diary 格式异常")
        return trim_diary(diary)

    def _validate_state(self, state: object) -> str | None:
        """存档 state 的形状校验；返回错误描述（None = 通过）。
        0.4B: (1,16,64,64) / 1.5B: (1,32,64,64)，层数同 24。"""
        if state is None or state == {}:
            return None
        if not isinstance(state, dict):
            return "状态结构异常（非字典）"
        cfg = self.model.config
        num_layers = cfg.num_hidden_layers
        head_dim = cfg.head_dim
        exp = (1, cfg.hidden_size // head_dim, head_dim, head_dim)
        if len(state) != num_layers:
            return f"层数 {len(state)} != {num_layers}"
        seen_layers: set[int] = set()
        for i, triple in state.items():
            try:
                layer_idx = int(i)
            except (TypeError, ValueError):
                return f"层索引 {i!r} 非法"
            if layer_idx < 0 or layer_idx >= num_layers or layer_idx in seen_layers:
                return f"层索引 {layer_idx} 越界或重复"
            seen_layers.add(layer_idx)
            if not isinstance(triple, (tuple, list)) or len(triple) != 3:
                return f"L{i} 状态结构异常"
            if not all(isinstance(t, torch.Tensor) for t in triple):
                return f"L{i} 状态元素非张量"
            if tuple(triple[0].shape) != exp:
                return f"状态形状 {tuple(triple[0].shape)} 与当前底座 {exp} 不匹配"
        return None

    def _adopt(self, path: Path) -> MemoPet | None:
        payload = load_persona_file(path)  # weights_only=True：导入存档不可信
        if not isinstance(payload, dict) or "meta" not in payload:
            raise ValueError("存档缺少 meta")
        meta = backfill_meta(payload["meta"])
        validate_id(meta.pet_id, kind="pet_id")
        if meta.base not in ("unknown", self.base_tag):
            # 底座指纹不匹配：这只猫的大脑是别的规格模型训的，挂不上当前底座
            print(f"[memopet] 跳过 {path.name}: 底座不匹配"
                  f"（存档 base={meta.base}，当前 {self.base_tag}）——"
                  f"用对应底座启动即可接它回家")
            return None
        # 形状校验兜底：base=unknown 的老存档指纹缺失，靠状态形状判断
        state = payload.get("state") or {}
        err = self._validate_state(state)
        if err:
            print(f"[memopet] 跳过 {path.name}: {err}")
            return None
        diary = self._validate_diary(payload.get("diary"))
        pet = MemoPet(meta=meta, cache=None, diary=diary, parked=state)
        with self._lock:
            self.pets[meta.pet_id] = pet
        return pet

    # ---------- 生命周期 ----------

    def _register(self, pet: MemoPet) -> None:
        """原子完成猫窝容量检查与占位（create/fork 共用，消除并发越上限的 TOCTOU）。"""
        with self._lock:
            if len(self.pets) >= MAX_PETS:
                raise ValueError(f"猫窝满了（最多 {MAX_PETS} 只）——先放归几只吧")
            self.pets[pet.meta.pet_id] = pet

    def _cleanup_failed(self, pet_id: str) -> None:
        with self._lock:
            self.pets.pop(pet_id, None)
            if pet_id in self._loaded:
                self._loaded.remove(pet_id)
            self._pinned.pop(pet_id, None)
        self._path(pet_id).unlink(missing_ok=True)
        self._birth_path(pet_id).unlink(missing_ok=True)

    def create(self, name: str, persona_id: str = "none") -> dict:
        name = name.strip()[:16]
        if not name:
            raise ValueError("宠物需要名字")
        s0_path = self.personas.get(persona_id)
        if persona_id != "none" and s0_path is None:
            raise ValueError(f"unknown persona {persona_id}")
        now = time.time()
        meta = PetMeta(pet_id=uuid.uuid4().hex[:10], name=name, born_at=now,
                       persona_id=persona_id, last_seen=now, base=self.base_tag)
        pet = MemoPet(meta=meta, cache=self._blank_cache(s0_path))
        self._register(pet)  # 原子占位：创世生成需数秒，防止并发领养越过上限
        try:
            # 创世预填：把"它是谁"写进状态——这段经历永远在它脑子里。
            # 全程持锁：占位后列表里就能看到这只猫，若此刻被并发 interact 抢到
            # 同一个 cache，创世 prefill 与交互写入会互相踩。
            with self._pinned_lock(pet):
                self._touch(meta.pet_id)
                origin = ("带着一段与生俱来的性格（烘焙好的初始状态）" if s0_path is not None
                          else "作为一张白纸")
                genesis = (
                    f"你是一只电子小猫，名字叫「{name}」，{origin}。你的记忆保存在一个递归状态张量里，"
                    f"主人做的每一件事都会写进你的脑子，慢慢塑造你的性格。\n"
                    f"今天是你们相遇的第一天，主人把你从屏幕里领了出来。\n\n"
                    f"User: （你睁开了眼睛，第一次看到了主人）你好呀，小家伙。\n\nAssistant: "
                )
                ids = self.tok.encode(genesis)
                with torch.no_grad():
                    out = self.model(
                        input_ids=torch.tensor([ids], device=self.device),
                        past_key_values=pet.cache, use_cache=True,
                    )
                reply = self._generate(pet, out, prompt_ids=ids)
                pet.diary.append({"t": time.time(), "label": "出生：被主人领回家", "reply": reply})
                self._save(pet)
                self._save_birth(pet)  # 出生大脑（rank-4 压缩，~1.6MB）供"成长档案"对比
        except Exception:
            self._cleanup_failed(meta.pet_id)  # 创世失败：让出名额并清理残留文件
            raise
        return self.describe(pet)

    def _save_birth(self, pet: MemoPet) -> None:
        pid = pet.meta.pet_id
        with self._lock:
            if pid not in self.pets:
                return
        self._ensure_gpu(pet)
        cur = torch.stack([pet.cache[i]["recurrent_state"][0] for i in range(self.model.config.num_hidden_layers)])
        payload = svd_truncate(cur.float(), 4)
        payload["meta"] = {"pet_id": pid, "persona": pet.meta.persona_id}
        target = self._birth_path(pid)
        tmp = target.with_suffix(".pt.tmp")
        try:
            torch.save(payload, tmp)
            with self._lock:
                if pid not in self.pets:
                    tmp.unlink(missing_ok=True)
                    return
                tmp.replace(target)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise

    def _birth_path(self, pet_id: str) -> Path:
        pid = validate_id(pet_id, kind="pet_id")
        return safe_join(self.births_dir, pid, suffix=".rank4.pt")

    def growth(self, pet_id: str) -> dict:
        """成长档案：当前大脑 vs 出生大脑的逐层余弦——"这只猫被你养成了什么样"。"""
        pet = self.get(pet_id)
        birth_path = self._birth_path(pet.meta.pet_id)
        if not birth_path.exists():
            return {"layers": [], "mean_cos": None, "note": "出生大脑未记录"}
        birth = lowrank_reconstruct(load_persona_file(birth_path))
        with self._pinned_lock(pet):
            if pet.cache is None and pet.parked:
                num_layers = self.model.config.num_hidden_layers
                cur = torch.stack([pet.parked[i][0][0].float() for i in range(num_layers)])
            else:
                snap = self._snapshot(pet)
                cur = torch.stack([rec[0].float() for rec, _, _ in snap])
        if tuple(birth.shape) != tuple(cur.shape):
            raise ValueError("出生大脑与当前底座形状不匹配")
        layers = []
        for i in range(cur.shape[0]):
            x = cur[i].reshape(cur.shape[1], -1)
            y = birth[i].float().reshape(birth.shape[1], -1)
            cos = torch.nn.functional.cosine_similarity(x, y, dim=-1).mean().item()
            layers.append({"i": i, "cos": round(cos, 4)})
        mean_cos = round(sum(layer["cos"] for layer in layers) / len(layers), 4)
        return {"layers": layers, "mean_cos": mean_cos}

    def fork(self, pet_id: str, new_name: str) -> dict:
        src = self.get(pet_id)
        with self._pinned_lock(src):  # 在源宠物锁内同步读取 meta / diary / 状态快照，保证一致
            src_snap = self._snapshot(src)
            now = time.time()
            meta = PetMeta(
                pet_id=uuid.uuid4().hex[:10],
                name=(new_name.strip() or src.meta.name + "的分身")[:16],
                born_at=now,
                hunger=src.meta.hunger, mood=src.meta.mood,
                persona_id=src.meta.persona_id, dreams=src.meta.dreams,
                last_seen=now,
                base=self.base_tag if src.meta.base == "unknown" else src.meta.base,
            )
            diary_copy = [dict(e) for e in src.diary]
        pet = MemoPet(meta=meta, cache=None, diary=diary_copy)
        self._register(pet)
        try:
            with self._pinned_lock(pet):
                self._restore(pet, src_snap)  # 大脑 = 源宠物此刻状态的完整拷贝
                self._save(pet)
                self._save_birth(pet)  # 分身的"出生"= 此刻，成长档案从 0 开始
        except Exception:
            self._cleanup_failed(meta.pet_id)
            raise
        return self.describe(pet)

    def delete(self, pet_id: str) -> bool:
        # 先校验 id 再动任何路径；且只删除已注册宠物的文件，绝不误删其他底座跳过的存档。
        pid = validate_id(pet_id, kind="pet_id")
        with self._lock:
            existed = self.pets.pop(pid, None) is not None
            if not existed:
                return False
            if pid in self._loaded:
                self._loaded.remove(pid)
            self._pinned.pop(pid, None)
        self._path(pid).unlink(missing_ok=True)
        self._birth_path(pid).unlink(missing_ok=True)
        snap_dir = safe_join(self.snapshots_dir, pid)
        if snap_dir.is_dir():
            shutil.rmtree(snap_dir, ignore_errors=True)
        return True

    def get(self, pet_id: str) -> MemoPet:
        pet = self.pets.get(pet_id)
        if pet is None:
            raise KeyError(f"unknown pet {pet_id}")
        return pet

    def system_info(self) -> dict:
        """当前底座与运行态的真实遥测（底座指纹/结构/GPU常驻数/容量上限）。"""
        cfg = self.model.config
        head_dim = cfg.head_dim
        heads = cfg.hidden_size // head_dim
        with self._lock:
            loaded_count = sum(
                1 for pid in self._loaded
                if (p := self.pets.get(pid)) is not None and p.cache is not None
            )
            pet_count = len(self.pets)
        return {
            "base": self.base_tag,
            "device": str(self.device),
            "layers": cfg.num_hidden_layers,
            "heads": heads,
            "head_dim": head_dim,
            "hidden_size": cfg.hidden_size,
            "state_mb": round(self._state_mb(), 2),
            "loaded_count": loaded_count,
            "max_loaded": MAX_LOADED,
            "pet_count": pet_count,
            "max_pets": MAX_PETS,
            "dream_gap_hours": round(self.dream_gap_sec / 3600, 3),
            "diary_max": DIARY_MAX,
        }

    def describe(self, pet: MemoPet) -> dict:
        m = pet.meta
        return {
            "pet_id": m.pet_id,
            "name": m.name,
            "age_days": max(0, int((time.time() - m.born_at) // 86400)),
            "born_at": m.born_at,
            "last_seen": m.last_seen,
            "last_snapshot": m.last_snapshot,
            "interactions": m.interactions,
            "hunger": round(m.hunger, 2),
            "mood": round(m.mood, 2),
            "diary_len": len(pet.diary),
            "diary_max": DIARY_MAX,
            "persona_id": m.persona_id,
            "dreams": m.dreams,
            "base": self.base_tag if m.base == "unknown" else m.base,
            "resident": pet.cache is not None,
            "device": str(self.device),
            "dream_gap_hours": round(self.dream_gap_sec / 3600, 3),
            "snapshots_count": len(self._snapshot_files(self._snapshot_dir(m.pet_id))),
            "has_birth": self._birth_path(m.pet_id).exists(),
            # 状态内存随底座规格变化（1.5B ≈12.8MB / 0.4B ≈6.4MB）：前端 HUD 用它
            "state_mb": round(self._state_mb(), 2),
        }

    def list(self) -> list[dict]:
        with self._lock:  # 并发 create/delete 时无锁迭代会 RuntimeError
            pets = list(self.pets.values())
        return [self.describe(p) for p in pets]

    # ---------- 自动存档 / 时光倒流 ----------

    def _snapshot_dir(self, pet_id: str) -> Path:
        pid = validate_id(pet_id, kind="pet_id")
        return safe_join(self.snapshots_dir, pid)

    def _snapshot_files(self, d: Path) -> list[Path]:
        if not d.exists():
            return []
        return sorted(
            (f for f in d.glob("*.pt") if f.stem.isdigit()),
            key=lambda f: int(f.stem),
        )

    def _write_snapshot(self, pet: MemoPet) -> None:
        pid = pet.meta.pet_id
        with self._lock:
            if pid not in self.pets:
                return
        d = self._snapshot_dir(pid)
        d.mkdir(parents=True, exist_ok=True)
        ts = int(time.time())
        target = d / f"{ts}.pt"
        tmp = target.with_suffix(".pt.tmp")
        try:
            torch.save(self._payload(pet), tmp)
            with self._lock:
                if pid not in self.pets:
                    tmp.unlink(missing_ok=True)
                    return
                tmp.replace(target)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise
        files = self._snapshot_files(d)
        for f in files[:-MAX_SNAPSHOTS]:
            f.unlink(missing_ok=True)

    def snapshots(self, pet_id: str) -> list[dict]:
        self.get(pet_id)
        d = self._snapshot_dir(pet_id)
        return [
            {"ts": int(f.stem), "when": time.strftime("%m-%d %H:%M", time.localtime(int(f.stem)))}
            for f in reversed(self._snapshot_files(d))
        ]

    def restore_snapshot(self, pet_id: str, ts: int) -> dict:
        pet = self.get(pet_id)
        path = self._snapshot_dir(pet_id) / f"{int(ts)}.pt"
        if not path.exists():
            raise KeyError(f"unknown snapshot {ts}")
        payload = load_persona_file(path)
        if not isinstance(payload, dict) or "meta" not in payload:
            raise ValueError("snapshot format invalid")
        new_meta = backfill_meta(payload["meta"])
        new_meta.pet_id = pet.meta.pet_id  # 保持当前宠物 id，防止失配导致无法保存或泄漏 pin
        diary = self._validate_diary(payload.get("diary"))
        state = payload.get("state") or {}
        # 跨底座/手工放入的快照会在交互中途才炸（copy_ 尺寸不匹配）：
        # 读档时就校验，失败报 400 而不是留下一个坏的内核状态
        if new_meta.base not in ("unknown", self.base_tag) or self._validate_state(state):
            raise ValueError("snapshot does not match this base model")
        with self._pinned_lock(pet):
            pet.meta = new_meta
            pet.diary = diary
            pet.parked = state
            pet.cache = None
            with self._lock:
                if pet.meta.pet_id in self._loaded:
                    self._loaded.remove(pet.meta.pet_id)
            self._save(pet)
        return self.describe(pet)

    # ---------- 交互 ----------

    def _gen_deltas(self, pet: MemoPet, out, prompt_ids: list[int],
                    max_tokens: int = MAX_NEW_TOKENS,
                    cancel: threading.Event | None = None):
        """逐 token 采样并 yield 增量文本；停轮条件走 rules.apply_stop，
        停止前不再把 token 喂回状态。截断发生在增量产生之后。
        cancel 是协作式取消：客户端断开时由服务层置位，下一个 token 边界退出。"""
        inc = codecs.getincrementaldecoder("utf-8")(errors="replace")
        text, recent = "", list(prompt_ids)
        with torch.no_grad():
            for _ in range(max_tokens):
                if cancel is not None and cancel.is_set():
                    return
                nxt = Engine._sample(None, out.logits[0, -1], 0.8, 0.8, recent, 1.25, 8)
                if nxt < 0 or nxt >= len(self.tok.id_to_bytes):
                    return  # 词表尾部是 tokenizer 缺口，按停轮处理
                recent.append(nxt)
                new_text, stop = apply_stop(text + inc.decode(self.tok.id_to_bytes[nxt]))
                if stop:
                    if len(new_text) > len(text):
                        yield new_text[len(text):]
                    return
                out = self.model(
                    input_ids=torch.tensor([[nxt]], device=self.device),
                    past_key_values=pet.cache, use_cache=True,
                )
                if new_text != text:
                    yield new_text[len(text):]
                    text = new_text

    def _generate(self, pet: MemoPet, out, prompt_ids: list[int],
                  max_tokens: int = MAX_NEW_TOKENS) -> str:
        return "".join(self._gen_deltas(pet, out, prompt_ids, max_tokens))

    def _dream(self, pet: MemoPet, gap_hours: float) -> str | None:
        """睡了一觉回来先做梦：梦里是当前状态生成的碎片，随后成为真实记忆
        （生成过程本身写进状态）。梦的内容随饥饿/心情/离开时长变化。
        退化则回滚跳过——梦可以怪，不能复读。"""
        snap = self._snapshot(pet)
        prompt = dream_prompt(pet.diary, pet.meta, gap_hours, random.choice(DREAM_OPENERS))
        ids = self.tok.encode(prompt)
        with torch.no_grad():
            out = self.model(
                input_ids=torch.tensor([ids], device=self.device),
                past_key_values=pet.cache, use_cache=True,
            )
        dream = self._generate(pet, out, prompt_ids=ids, max_tokens=DREAM_TOKENS)
        if len(dream) >= DEGEN_MIN_CHARS and _unique_4gram_ratio(dream) < DEGEN_MAX_UQ4:
            self._restore(pet, snap)
            return None
        pet.meta.dreams += 1
        pet.diary.append({"t": time.time(), "label": "做了一个梦", "reply": dream})
        self._save(pet)
        return dream

    def interact(self, pet_id: str, action: str, text: str = "") -> dict:
        last = None
        for chunk in self.interact_stream(pet_id, action, text):
            last = chunk
        return last

    def interact_stream(self, pet_id: str, action: str, text: str = "",
                        cancel: threading.Event | None = None):
        """流式交互：先 yield {"dream"}（若有），再逐字 yield {"delta"}，
        最终帧带 {"reply", "degenerated", **describe}。退化时已流出的文本
        由最终帧的替换文案覆盖（状态已回滚）。
        cancel 是协作式取消：客户端断开时由服务层置位，生成循环在下一个
        token 边界退出并回滚半截状态（同步生成器不能被别的线程 close()）。"""
        if not is_valid_action(action):
            raise ValueError(f"unknown action {action}")
        pet = self.get(pet_id)
        if action == "chat":
            user_text = (text or "").strip()[:200] or "（沉默地看着你）"
            label = f"主人说：{user_text[:40]}"
        else:
            user_text = ACTION_LABELS[action] + "。"
            label = ACTION_LABELS[action]
        with self._pinned_lock(pet):
            self._ensure_gpu(pet)
            now = time.time()
            prev_seen = pet.meta.last_seen
            gap_hours = max(0.0, now - prev_seen) / 3600 if prev_seen else 0.0
            # 时间流逝的代价：不喂自然会饿、心情回归中位。
            # 必须在做梦之前扣：梦的提示词会写身体感受（"睡了 2 天"却还"很饱"
            # 会让梦的内容前后矛盾）。同时先刷新 last_seen，避免 _dream 保存旧时间戳。
            decay_meters(pet.meta, gap_hours)
            pet.meta.last_seen = now
            # 睡了一觉（间隔超过梦阈值）→ 醒来先做梦，梦写进状态与日记
            dream = None
            if (prev_seen > 0 and pet.meta.interactions >= 1
                    and now - prev_seen >= self.dream_gap_sec):
                dream = self._dream(pet, gap_hours)
            if dream:
                yield {"dream": dream}
            snap = self._snapshot(pet)  # 退化护栏：本轮开始前的大脑快照
            parts = []
            if pet.diary:
                lines = "".join(f"- {e['label']}\n" for e in pet.diary[-REPLAY_EVENTS:] if e.get("label"))
                if lines:
                    parts.append(f"（最近的相处回忆：\n{lines}）\n")
            parts.append(meters_hint(pet.meta) + "\n")
            parts.append(user_text)
            prompt = "User: " + "".join(parts) + "\n\nAssistant: "
            ids = self.tok.encode(prompt)
            with torch.no_grad():
                out = self.model(
                    input_ids=torch.tensor([ids], device=self.device),
                    past_key_values=pet.cache, use_cache=True,
                )
            reply = ""
            for delta in self._gen_deltas(pet, out, ids, cancel=cancel):
                reply += delta
                yield {"delta": delta}
            if cancel is not None and cancel.is_set():
                self._restore(pet, snap)  # 客户端已离开：回滚半截状态，避免未闭合回合污染大脑
                return
            degenerated = (
                len(reply) >= DEGEN_MIN_CHARS
                and _unique_4gram_ratio(reply) < DEGEN_MAX_UQ4
            )
            if degenerated:
                self._restore(pet, snap)  # 毒化内容不进长期记忆
                yield {
                    "reply": "（它好像走神了，咕噜咕噜说了一串听不懂的话…再试试？）",
                    "degenerated": True, "dream": dream, **self.describe(pet),
                }
                return
            for k, dv in METER_DELTA.get(action, {}).items():
                setattr(pet.meta, k, min(1.0, max(0.0, getattr(pet.meta, k) + dv)))
            pet.meta.interactions += 1
            pet.diary.append({"t": time.time(), "label": label, "reply": reply})
            # 自动存档：超过间隔写一份快照，保留最近 MAX_SNAPSHOTS 份
            if now - pet.meta.last_snapshot >= AUTO_SNAPSHOT_HOURS * 3600:
                pet.meta.last_snapshot = now
                self._save(pet)
                self._write_snapshot(pet)
            else:
                self._save(pet)
            yield {"reply": reply, "degenerated": False, "dream": dream, **self.describe(pet)}

    def import_save(self, content: bytes) -> dict:
        """导入存档（把朋友送的猫接回家）。

        存档是不可信输入：torch.load 走 weights_only=True（禁止任意 pickle
        执行），在内存中完成全部结构/底座/形状校验后才原子落盘，且绝不覆盖
        磁盘上已存在的其他底座存档。
        """
        import io

        payload = load_persona_file(io.BytesIO(content))
        if not isinstance(payload, dict) or "meta" not in payload:
            raise ValueError("存档缺少 meta")
        meta = backfill_meta(payload["meta"])  # 缺字段即格式不符，抛异常
        try:
            pid = validate_id(meta.pet_id, kind="pet_id")
        except ValueError as e:
            raise ValueError(f"存档里的 pet_id 非法: {e}") from e
        if meta.base not in ("unknown", self.base_tag):
            raise ValueError("存档与当前底座不匹配（底座指纹不符）")
        state = payload.get("state") or {}
        err = self._validate_state(state)
        if err:
            raise ValueError(f"存档与当前底座不匹配（{err}）")
        diary = self._validate_diary(payload.get("diary"))

        with self._lock:
            if len(self.pets) >= MAX_PETS:
                raise ValueError(f"猫窝满了（最多 {MAX_PETS} 只）——先放归几只吧")
            # 与在住猫或磁盘上其他底座存档撞号：换新 id 入住，不覆盖原文件
            while pid in self.pets or self._path(pid).exists():
                pid = uuid.uuid4().hex[:10]
            meta.pet_id = pid
            pet = MemoPet(meta=meta, cache=None, diary=diary, parked=state)
            self.pets[pid] = pet
        try:
            self._save(pet)
        except Exception:
            self._cleanup_failed(pid)
            raise
        return self.describe(pet)
