"""PetHome 核心引擎行为单测（使用轻量桩隔离 torch / stateswap，无 GPU 也可在 CI 运行）。"""

from __future__ import annotations

import importlib
import io
import pickle
import re
import sys
import threading
import time
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class _FakeTensor:
    def __init__(self, shape=(1, 16, 64, 64), val=0.0):
        self.shape = tuple(shape)
        self.val = val

    def to(self, _device):
        return _FakeTensor(self.shape, self.val)

    def float(self):
        return self


class _FakeCache:
    def __init__(self, layers=2, shape=(1, 16, 64, 64)):
        self._layers = [
            {
                "recurrent_state": _FakeTensor(shape, float(i)),
                "conv_state": _FakeTensor((1, 1024), 0.0),
                "ffn_state": _FakeTensor((1, 1024), 0.0),
            }
            for i in range(layers)
        ]

    def __getitem__(self, i):
        return self._layers[i]

    def update(self, recurrent_state, conv_state, ffn_state, layer_idx, offset=0):
        self._layers[layer_idx] = {
            "recurrent_state": recurrent_state,
            "conv_state": conv_state,
            "ffn_state": ffn_state,
        }


class _FakeParam:
    def element_size(self):
        return 2


class _FakeModel:
    def __init__(self, layers=2, hidden_size=1024, head_dim=64):
        self.config = types.SimpleNamespace(
            num_hidden_layers=layers,
            hidden_size=hidden_size,
            head_dim=head_dim,
        )

    def parameters(self):
        return iter([_FakeParam()])

    def __call__(self, input_ids, past_key_values, use_cache=True):
        # 模拟推理修改 cache 状态
        past_key_values[0]["recurrent_state"].val += 1.0
        return types.SimpleNamespace(logits={(0, -1): [0.0]})


class _FakeTokenizer:
    def __init__(self):
        self.id_to_bytes = [b"", "喵".encode(), "呀".encode(), b"\n\n"]

    def encode(self, _text):
        return [1]


def _make_id_validator():
    id_re = re.compile(r"^[A-Za-z0-9_-]{1,32}$")

    def validate_id(val: str, kind: str = "id") -> str:
        if not isinstance(val, str) or not id_re.match(val):
            raise ValueError(f"invalid {kind}: {val!r}")
        return val

    def safe_join(base: Path, name: str, suffix: str = "") -> Path:
        root = Path(base).resolve()
        target = (root / f"{name}{suffix}").resolve()
        if not target.is_relative_to(root):
            raise ValueError(f"path escapes {root}: {name!r}")
        return target

    return validate_id, safe_join


@pytest.fixture
def pet_env(monkeypatch, tmp_path):
    """注入轻量 torch + stateswap 桩，测试结束后由 monkeypatch 自动还原 sys.modules。"""
    validate_id, safe_join = _make_id_validator()

    fake_torch = types.ModuleType("torch")
    fake_torch.Tensor = _FakeTensor

    class _NoGrad:
        def __enter__(self):
            return None

        def __exit__(self, *args):
            return False

    fake_torch.no_grad = _NoGrad
    fake_torch.tensor = lambda data, device=None: data

    def _save(obj, f):
        data = pickle.dumps(obj)
        if isinstance(f, (str, Path)):
            Path(f).write_bytes(data)
        else:
            f.write(data)

    fake_torch.save = _save
    fake_torch.stack = lambda xs: xs

    fake_stateswap = types.ModuleType("stateswap")
    fake_engine = types.ModuleType("stateswap.engine")

    class _FakeEngine:
        tokens = [1, 2, 3]
        idx = 0

        @staticmethod
        def _sample(_self, _logits, *_args):
            tok = _FakeEngine.tokens[_FakeEngine.idx % len(_FakeEngine.tokens)]
            _FakeEngine.idx += 1
            return tok

    fake_engine.Engine = _FakeEngine
    fake_engine._unique_4gram_ratio = lambda _s: 1.0

    fake_lowrank = types.ModuleType("stateswap.lowrank")
    fake_lowrank.svd_truncate = lambda cur, _r: {"u": cur}
    fake_lowrank.lowrank_reconstruct = lambda payload: payload["u"]

    fake_s0 = types.ModuleType("stateswap.s0")

    class _FakeS0:
        def __init__(self, model):
            self.model = model

        def to(self, _dev):
            return self

        def load_stacked(self, _payload):
            pass

    fake_s0.S0 = _FakeS0
    fake_s0.load_base_model = lambda _dir, device="cpu": _FakeModel()

    def _load_persona_file(src):
        if isinstance(src, (str, Path)):
            return pickle.loads(Path(src).read_bytes())
        return pickle.loads(src.read())

    fake_s0.load_persona_file = _load_persona_file
    fake_s0.load_s0_payload = lambda p: p
    fake_s0.make_cache = lambda model, _holder, detach_states=True: _FakeCache(
        layers=model.config.num_hidden_layers,
        shape=(1, model.config.hidden_size // model.config.head_dim, model.config.head_dim, model.config.head_dim),
    )

    fake_safety = types.ModuleType("stateswap.safety")
    fake_safety.validate_id = validate_id
    fake_safety.safe_join = safe_join

    fake_tok = types.ModuleType("stateswap.tokenizer")
    fake_tok.load_tokenizer = lambda _vocab: _FakeTokenizer()

    modules = {
        "torch": fake_torch,
        "stateswap": fake_stateswap,
        "stateswap.engine": fake_engine,
        "stateswap.lowrank": fake_lowrank,
        "stateswap.s0": fake_s0,
        "stateswap.safety": fake_safety,
        "stateswap.tokenizer": fake_tok,
    }
    for name, mod in modules.items():
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.delitem(sys.modules, "memopet.pet", raising=False)

    pet_mod = importlib.import_module("memopet.pet")
    monkeypatch.setitem(sys.modules, "memopet.pet", pet_mod)

    home = pet_mod.PetHome(
        model_dir=str(tmp_path / "rwkv7-0.4b-world-hf"),
        vocab="fake-vocab",
        pets_dir=tmp_path / "pets",
        dream_gap_hours=6.0,
        device="cpu",
    )
    return pet_mod, home, _FakeEngine


def _make_pet(pet_mod, home, pid="pet01", name="小饼", *, on_gpu=True, interactions=2, last_seen=None):
    from memopet.rules import PetMeta

    now = time.time()
    meta = PetMeta(
        pet_id=pid,
        name=name,
        born_at=now - 3600,
        interactions=interactions,
        last_seen=now if last_seen is None else last_seen,
        base=home.base_tag,
    )
    cache = _FakeCache() if on_gpu else None
    parked = None if on_gpu else {
        i: (_FakeTensor(), _FakeTensor((1, 1024)), _FakeTensor((1, 1024)))
        for i in range(home.model.config.num_hidden_layers)
    }
    pet = pet_mod.MemoPet(meta=meta, cache=cache, diary=[{"t": now, "label": "喂食", "reply": "喵"}], parked=parked)
    home.pets[pid] = pet
    if on_gpu:
        home._loaded.append(pid)
    return pet


def test_touch_does_not_hang_when_lru_head_is_pinned(pet_env):
    pet_mod, home, _ = pet_env
    # 装满 MAX_LOADED + 1 只猫，把最老的 p0 钉住
    for i in range(9):
        _make_pet(pet_mod, home, pid=f"p{i}", name=f"猫{i}")
    home._pinned["p0"] = 1
    home._touch("p8")
    assert home.pets["p0"].cache is not None  # 被钉住的 p0 未被卸载
    assert home.pets["p1"].cache is None  # 次老的 p1 被卸载到 CPU
    assert "p0" in home._loaded and "p1" not in home._loaded


def test_pinned_lock_is_refcounted_for_concurrent_waiters(pet_env):
    pet_mod, home, _ = pet_env
    pet = _make_pet(pet_mod, home, pid="p1")
    entered_first = threading.Event()
    allow_first_exit = threading.Event()
    second_saw_pinned = []

    def first():
        with home._pinned_lock(pet):
            entered_first.set()
            allow_first_exit.wait(timeout=2.0)

    def second():
        entered_first.wait(timeout=2.0)
        with home._pinned_lock(pet):
            second_saw_pinned.append(home._pinned.get("p1", 0))

    t1 = threading.Thread(target=first)
    t2 = threading.Thread(target=second)
    t1.start()
    t2.start()
    # 等待 t2 进入 _pinned_lock 并排队等 pet.lock
    deadline = time.time() + 2.0
    while home._pinned.get("p1", 0) < 2 and time.time() < deadline:
        time.sleep(0.005)
    assert home._pinned.get("p1") == 2
    allow_first_exit.set()
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)
    assert second_saw_pinned == [1]
    assert "p1" not in home._pinned


def test_delete_does_not_remove_unregistered_disk_files(pet_env):
    _, home, _ = pet_env
    # 模拟一只其他底座（1.5B）的猫留在磁盘上，但未注册到当前 0.4B 的 home.pets
    other_file = home.pets_dir / "otherbase1.pt"
    other_file.write_bytes(b"precious-other-base-cat")
    assert home.delete("otherbase1") is False
    assert other_file.exists()


def test_import_save_avoids_overwriting_skipped_disk_file(pet_env):
    _, home, _ = pet_env
    existing = home.pets_dir / "collide01.pt"
    existing.write_bytes(b"other-base-save-must-survive")

    payload = {
        "meta": {"pet_id": "collide01", "name": "导入猫", "born_at": 100.0, "base": home.base_tag},
        "diary": [{"t": 100.0, "label": "出生", "reply": "喵"}],
        "state": {
            i: (_FakeTensor(), _FakeTensor((1, 1024)), _FakeTensor((1, 1024)))
            for i in range(home.model.config.num_hidden_layers)
        },
    }
    buf = io.BytesIO()
    sys.modules["torch"].save(payload, buf)
    desc = home.import_save(buf.getvalue())

    assert desc["pet_id"] != "collide01"
    assert existing.read_bytes() == b"other-base-save-must-survive"
    assert (home.pets_dir / f"{desc['pet_id']}.pt").exists()


def test_import_save_rejects_bad_base_without_leaving_files(pet_env):
    _, home, _ = pet_env
    payload = {
        "meta": {"pet_id": "badbase01", "name": "跨底座猫", "born_at": 100.0, "base": "rwkv7-1.5b-world-hf"},
        "diary": [],
        "state": {},
    }
    buf = io.BytesIO()
    sys.modules["torch"].save(payload, buf)
    with pytest.raises(ValueError, match="底座"):
        home.import_save(buf.getvalue())
    assert not (home.pets_dir / "badbase01.pt").exists()
    assert "badbase01" not in home.pets


def test_interact_stream_validates_action_before_mutating_or_dreaming(pet_env):
    pet_mod, home, _ = pet_env
    old_ts = time.time() - 48 * 3600
    pet = _make_pet(pet_mod, home, pid="p1", interactions=3, last_seen=old_ts)
    pet.meta.hunger = 0.8
    pet.meta.mood = 0.8

    with pytest.raises(ValueError, match="unknown action"):
        list(home.interact_stream("p1", "not_a_real_action"))

    assert pet.meta.last_seen == old_ts
    assert pet.meta.hunger == 0.8
    assert pet.meta.dreams == 0


def test_interact_stream_updates_last_seen_before_dream_saves(pet_env):
    pet_mod, home, engine = pet_env
    engine.tokens = [1, 3]  # "喵" 然后 "\n\n" 立即停轮
    engine.idx = 0
    old_ts = time.time() - 48 * 3600
    _make_pet(pet_mod, home, pid="p1", interactions=2, last_seen=old_ts)
    saved_last_seen_during_dream = []
    orig_save = home._save

    def spy_save(p):
        saved_last_seen_during_dream.append(p.meta.last_seen)
        orig_save(p)

    home._save = spy_save
    chunks = list(home.interact_stream("p1", "feed"))
    assert any("dream" in c and c["dream"] for c in chunks)
    # 第一次 _save 来自 _dream：此时 last_seen 必须已经更新，不能还是 old_ts
    assert saved_last_seen_during_dream[0] > old_ts


def test_interact_stream_restores_state_on_cancel(pet_env):
    pet_mod, home, engine = pet_env
    engine.tokens = [1, 2, 1, 2]  # 不会提前停轮
    engine.idx = 0
    pet = _make_pet(pet_mod, home, pid="p1", interactions=1)
    initial_val = pet.cache[0]["recurrent_state"].val
    cancel = threading.Event()
    gen = home.interact_stream("p1", "feed", cancel=cancel)
    first_chunk = next(gen)
    assert "delta" in first_chunk
    assert pet.cache[0]["recurrent_state"].val > initial_val  # 已被推理修改
    cancel.set()
    rest = list(gen)
    assert rest == []
    # 回滚到本轮快照，且未增加互动数
    assert pet.cache[0]["recurrent_state"].val == initial_val
    assert pet.meta.interactions == 1


def test_snapshots_numeric_order_and_restore_preserves_pet_id(pet_env):
    pet_mod, home, _ = pet_env
    pet = _make_pet(pet_mod, home, pid="p1", name="小饼")
    snap_dir = home._snapshot_dir("p1")
    snap_dir.mkdir(parents=True, exist_ok=True)
    # 故意写非数字文件名和位数不同的时间戳，验证按数字排序且不崩溃
    (snap_dir / "note.pt").write_bytes(b"ignore")
    for ts in (900, 1000):
        payload = {
            "meta": {"pet_id": "foreign_id", "name": f"cat-{ts}", "born_at": 100.0, "base": home.base_tag},
            "diary": [{"t": ts, "label": "记录", "reply": "喵"}],
            "state": {},
        }
        sys.modules["torch"].save(payload, snap_dir / f"{ts}.pt")

    snaps = home.snapshots("p1")
    assert [s["ts"] for s in snaps] == [1000, 900]

    desc = home.restore_snapshot("p1", 1000)
    assert desc["pet_id"] == "p1"
    assert pet.meta.pet_id == "p1"
    assert "p1" not in home._loaded
    assert (home.pets_dir / "p1.pt").exists()


def test_system_info_and_describe_expose_real_telemetry(pet_env):
    pet_mod, home, _ = pet_env
    pet_gpu = _make_pet(pet_mod, home, pid="gpu1", name="在显存", on_gpu=True, interactions=5)
    pet_cpu = _make_pet(pet_mod, home, pid="cpu1", name="在内存", on_gpu=False, interactions=1)

    sys_info = home.system_info()
    assert sys_info["base"] == "rwkv7-0.4b-world-hf"
    assert sys_info["device"] == "cpu"
    assert sys_info["layers"] == 2
    assert sys_info["heads"] == 16
    assert sys_info["head_dim"] == 64
    assert sys_info["loaded_count"] == 1
    assert sys_info["pet_count"] == 2
    assert sys_info["dream_gap_hours"] == 6.0

    d_gpu = home.describe(pet_gpu)
    d_cpu = home.describe(pet_cpu)
    assert d_gpu["resident"] is True
    assert d_cpu["resident"] is False
    assert d_gpu["born_at"] == pet_gpu.meta.born_at
    assert d_gpu["last_seen"] == pet_gpu.meta.last_seen
    assert d_gpu["snapshots_count"] == 0
    assert d_gpu["diary_max"] == 500

