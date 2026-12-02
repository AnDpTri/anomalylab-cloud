"""AnomalyLab bản chỉ xem: phục vụ kết quả đã tính trước, không nạp mô hình."""
import json
import os
from pathlib import Path

from fastapi import FastAPI, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

HERE = Path(__file__).resolve().parent
DATA, WEB = HERE / "precomputed", HERE / "web"
CATALOG = json.loads((DATA / "catalog.json").read_text(encoding="utf-8"))
SAMPLES = json.loads((DATA / "samples.json").read_text(encoding="utf-8"))
BUNDLES = {b["id"] for b in CATALOG["bundles"]}
READONLY = "Bản web chỉ xem kết quả tính sẵn. Chức năng này cần mô hình thật trên máy cục bộ."

app = FastAPI(title="AnomalyLab (chỉ xem)")
app.mount("/assets", StaticFiles(directory=WEB), name="assets")


def check(alpha: float, method: str, fresh: bool = False) -> None:
    if fresh or method != "conformal" or abs(alpha - 0.05) > 1e-9:
        raise HTTPException(403, READONLY)


@app.get("/")
def index():
    return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/health")
def health():
    return {"status": "ok", "results": CATALOG["warmup"]["total"]}


@app.get("/api/catalog")
def catalog():
    return CATALOG


@app.get("/api/warmup")
def warmup():
    return CATALOG["warmup"]


@app.get("/api/samples/{key}")
@app.get("/api/samples/{key}/{kind}")
def sample(key: str, kind: str = "image"):
    name = SAMPLES.get(key, {}).get(kind)
    if name is None:
        raise HTTPException(404)
    return FileResponse(DATA / "samples" / name)


@app.post("/api/infer")
def infer(bundle: str = Form(), alpha: float = Form(0.05), method: str = Form("conformal"),
          sample: str | None = Form(None), image: UploadFile | None = None, fresh: bool = Form(False)):
    if sample is None:
        raise HTTPException(403, READONLY)
    check(alpha, method, fresh)
    if bundle not in BUNDLES or sample not in SAMPLES:
        raise HTTPException(404, "Không có gói mô hình hoặc ảnh mẫu này.")
    path = DATA / "results" / bundle / f"{sample}.json"
    if not path.is_file():
        raise HTTPException(422, "Ảnh mẫu và gói mô hình khác loại sản phẩm.")
    return FileResponse(path, media_type="application/json")


@app.get("/api/replay")
def replay(bundle: str, alpha: float = 0.05, method: str = "conformal", count: int = 14):
    check(alpha, method)
    if bundle not in CATALOG["replays"]:
        raise HTTPException(404, "Chưa có điểm kiểm thử lưu sẵn cho gói này.")
    rows = json.loads((DATA / "replays" / f"{bundle}.json").read_text(encoding="utf-8"))
    return rows[str(min(max(count, 3), max(map(int, rows))))]


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", 10000)))
