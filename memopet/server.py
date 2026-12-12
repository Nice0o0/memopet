"""MemoPet 服务：REST API + 零依赖 WebUI。

启动（在仓库根目录）：
    ../rwkv/.venv312/Scripts/python.exe -m memopet.server --port 8001
"""

from __future__ import annotations

import argparse
import contextlib
import json
import threading
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.concurrency import iterate_in_threadpool, run_in_threadpool

from .rules import is_valid_action, sanitize_download_name

ROOT = Path(__file__).resolve().parents[1]
MAX_IMPORT_BYTES = 64 * 1024 * 1024


class InteractRequest(BaseModel):
    action: str  # feed / play / pet / scold / bath / brush / chat
    text: str = ""


class NameRequest(BaseModel):
    name: str
    persona_id: str = "none"  # none = 白纸冷启动；否则为 S0 人格 id


class RestoreRequest(BaseModel):
    ts: int  # 快照时间戳（GET /snapshots 返回的 ts）


def create_app(model_dir: str, vocab: str, pets_dir: str,
               s0_dir: str | None = None, dream_gap_hours: float = 6.0) -> FastAPI:
    state = {"home": None}

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI):
        from .pet import PetHome

        state["home"] = await run_in_threadpool(
            PetHome, model_dir, vocab, pets_dir,
            s0_dir=s0_dir, dream_gap_hours=dream_gap_hours,
        )
        yield

    app = FastAPI(title="memopet", version="0.1.0", lifespan=lifespan)

    @app.get("/health")
    def health():
        return {"ok": True, "ready": state["home"] is not None}

    def _home():
        if state["home"] is None:
            raise HTTPException(503, "engine is still loading")
        return state["home"]

    @app.get("/api/pets")
    def list_pets():
        home = _home()
        return {"pets": home.list(), "system": home.system_info()}

    @app.get("/api/personas")
    def list_personas():
        """可选择的出生人格（烘焙好的 S0）：none = 白纸冷启动。"""
        return {"personas": [{"id": pid, "name": pid} for pid in _home().personas]}

    @app.post("/api/pets")
    def create_pet(req: NameRequest = Body(...)):
        try:
            return _home().create(req.name, persona_id=req.persona_id)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.post("/api/pets/{pet_id}/interact")
    def interact(pet_id: str, req: InteractRequest = Body(...)):
        try:
            return _home().interact(pet_id, req.action, req.text)
        except KeyError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.post("/api/pets/{pet_id}/interact/stream")
    def interact_stream(pet_id: str, request: Request, req: InteractRequest = Body(...)):
        """SSE 流式交互：data: {"dream"/"delta"/"reply"...} 逐帧推送。

        客户端断开（关页面）时置位 cancel，生成循环在下一个 token 边界退出，
        会话锁立刻释放——否则 `with pet.lock` 会一直占到 GC，下一只猫的
        交互直接卡死。
        """
        home = _home()
        if not is_valid_action(req.action):
            raise HTTPException(400, f"unknown action {req.action}")
        try:
            home.get(pet_id)
        except KeyError as e:
            raise HTTPException(404, str(e))

        async def sse():
            # 异步生成器 + iterate_in_threadpool：同步生成器跑在 worker 线程里，
            # 事件循环可以同时检查断开状态；断开时置位 cancel，让生成循环在
            # 下一个 token 边界自己退出（不能直接 close() 正在执行的生成器）。
            cancel = threading.Event()
            gen = home.interact_stream(pet_id, req.action, req.text, cancel=cancel)
            try:
                async for chunk in iterate_in_threadpool(gen):
                    if await request.is_disconnected():
                        cancel.set()
                        return
                    yield "data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n"
            except (ValueError, KeyError) as e:  # 流中途出错：以 error 帧收尾
                yield "data: " + json.dumps({"error": str(e)}, ensure_ascii=False) + "\n\n"
            finally:
                cancel.set()
                try:
                    gen.close()
                except ValueError:  # 仍在执行：cancel 已置位，等它退出
                    pass

        return StreamingResponse(
            sse(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.get("/api/pets/{pet_id}/save")
    def export_save(pet_id: str):
        """导出存档：这只猫的完整大脑（张量 + 日记），拷给朋友即送养。"""
        home = _home()
        try:
            pet = home.get(pet_id)  # 先查注册表：pet_id 只能是真实存在的宠物
        except KeyError as e:
            raise HTTPException(404, str(e))
        path = home._path(pet.meta.pet_id)
        if not path.is_file():
            raise HTTPException(404, "save file not found")
        safe_name = sanitize_download_name(pet.meta.name, fallback=pet.meta.pet_id)
        return FileResponse(
            path, filename=f"{safe_name}.memopet.pt",
            media_type="application/octet-stream",
        )

    @app.post("/api/pets/import")
    async def import_save(request: Request):
        """导入存档：raw body 放 .pt 字节（前端直接 POST 文件内容，免 multipart 依赖）。
        反序列化走 weights_only=True，并在流式读取阶段即限制 64MB 上限。"""
        home = _home()
        cl = request.headers.get("content-length")
        if cl is not None:
            try:
                if int(cl) > MAX_IMPORT_BYTES:
                    raise HTTPException(400, "file too large (max 64MB)")
            except ValueError:
                pass
        chunks = bytearray()
        async for chunk in request.stream():
            chunks.extend(chunk)
            if len(chunks) > MAX_IMPORT_BYTES:
                raise HTTPException(400, "file too large (max 64MB)")
        if not chunks:
            raise HTTPException(400, "empty body")
        try:
            return await run_in_threadpool(home.import_save, bytes(chunks))
        except Exception as e:  # noqa: BLE001 —— 格式/损坏统一 400
            raise HTTPException(400, f"不是有效的 memopet 存档: {e}")

    @app.get("/api/pets/{pet_id}/diary")
    def diary(pet_id: str):
        try:
            pet = _home().get(pet_id)
        except KeyError as e:
            raise HTTPException(404, str(e))
        return {"diary": list(pet.diary)[-100:]}  # 端点只回最近 100 条，完整日记在存档里

    @app.get("/api/pets/{pet_id}/growth")
    def growth(pet_id: str):
        """成长档案：当前大脑 vs 出生大脑的逐层余弦（"这只猫被你养成了什么样"）。"""
        try:
            return _home().growth(pet_id)
        except KeyError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.get("/api/pets/{pet_id}/snapshots")
    def snapshots(pet_id: str):
        try:
            return {"snapshots": _home().snapshots(pet_id)}
        except KeyError as e:
            raise HTTPException(404, str(e))

    @app.post("/api/pets/{pet_id}/restore")
    def restore(pet_id: str, req: RestoreRequest = Body(...)):
        try:
            return _home().restore_snapshot(pet_id, req.ts)
        except KeyError as e:
            raise HTTPException(404, str(e))
        except (ValueError, RuntimeError) as e:
            raise HTTPException(400, str(e))

    @app.post("/api/pets/{pet_id}/fork")
    def fork(pet_id: str, req: NameRequest = Body(...)):
        try:
            return _home().fork(pet_id, req.name)
        except KeyError as e:
            raise HTTPException(404, str(e))
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.delete("/api/pets/{pet_id}")
    def delete_pet(pet_id: str):
        # delete 内部先校验 id：非法 id 返回 404，绝不 unlink 目录外路径
        try:
            existed = _home().delete(pet_id)
        except ValueError:
            existed = False
        if not existed:
            raise HTTPException(404, f"unknown pet {pet_id}")
        return {"ok": True}

    web_dir = ROOT / "web"
    if web_dir.exists():
        app.mount("/", StaticFiles(directory=str(web_dir), html=True), name="web")
    return app


def main():
    ap = argparse.ArgumentParser(description="MemoPet: a pet whose brain is an RWKV state")
    ap.add_argument("--model", default=str(ROOT.parent / "rwkv" / "models" / "rwkv7-1.5b-world-hf"))
    ap.add_argument("--vocab", default=str(ROOT.parent / "rwkv" / "vendor" / "rwkv_vocab_v20230424.txt"))
    ap.add_argument("--pets-dir", default=str(ROOT / "pets"))
    ap.add_argument("--s0-dir", default=str(ROOT.parent / "rwkv" / "personas"),
                    help="可选出生人格目录（*/s0.pt），创建宠物时可注入初始状态")
    ap.add_argument("--dream-gap-hours", type=float, default=6.0,
                    help="距上次互动超过该小时数，醒来先做梦（0.001 可演示）")
    ap.add_argument("--port", type=int, default=8001)
    args = ap.parse_args()

    import uvicorn

    uvicorn.run(create_app(args.model, args.vocab, args.pets_dir,
                           s0_dir=args.s0_dir, dream_gap_hours=args.dream_gap_hours),
                host="127.0.0.1", port=args.port, log_level="info")


if __name__ == "__main__":
    main()
