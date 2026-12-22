"""FastAPI async floor-plan generation & CAD/3D export service.

Run locally with:
  python -m uvicorn backend.server:app --host 127.0.0.1 --port 8766
"""

from __future__ import annotations

import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from .constraint_engine import validate_candidate_with_shapely
from .exporters import export_dxf, export_editable_svg, export_gltf, export_obj
from .nlp_parser import parse_natural_language
from .raster_generator import detect_hardware_capabilities, generate_raster_floor_plan
from .schema import (
    FloorPlanRequest,
    ParsePromptRequest,
    ValidatePlanRequest,
    to_genplan_prompt,
    to_homeplanner_engine_input,
)
from .vectorizer import vectorize_image_bytes

OUTPUT_ROOT = Path(__file__).resolve().parent / "outputs"
OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)

JOBS: Dict[str, Dict[str, Any]] = {}
JOBS_LOCK = threading.Lock()

app = FastAPI(
    title="HomePlanner Generation Service",
    version="1.0.0",
    description="Clean-room GenPlan-inspired pipeline: NLP -> JSON -> Shapely validation -> Vectorization -> SVG/DXF/OBJ/glTF.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _update_job(job_id: str, **fields: Any) -> None:
    with JOBS_LOCK:
        if job_id in JOBS:
            JOBS[job_id].update(fields)
            JOBS[job_id]["updated_at"] = time.time()


def _run_generation_job(job_id: str, req: FloorPlanRequest) -> None:
    job_dir = OUTPUT_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    files: List[Dict[str, Any]] = []
    stages: List[Dict[str, Any]] = []

    try:
        _update_job(job_id, status="running", progress=15, current_stage="structured_json")
        genplan_prompt = to_genplan_prompt(req)
        engine_input = to_homeplanner_engine_input(req)
        stages.append({"stage": "structured_json", "status": "done", "message": "Validated requirements JSON built."})

        # Optional SDXL stage (honestly gated on hardware)
        sdxl_info: Dict[str, Any] = {"skipped": True, "reason": "Disabled by default (fast deterministic mode)."}
        if req.use_sdxl:
            _update_job(job_id, progress=30, current_stage="sdxl_generation")
            try:
                out_png = str(job_dir / "sdxl_raw.png")
                sdxl_info = generate_raster_floor_plan(genplan_prompt, out_png)
                files.append({"name": "sdxl_raw.png", "format": "png", "url": f"/api/jobs/{job_id}/files/sdxl_raw.png"})
                stages.append({"stage": "sdxl_generation", "status": "done", "message": "SDXL raster generated."})
            except Exception as exc:
                sdxl_info = {"skipped": True, "reason": str(exc)}
                stages.append({"stage": "sdxl_generation", "status": "skipped", "message": str(exc)})
        else:
            stages.append({"stage": "sdxl_generation", "status": "skipped", "message": sdxl_info["reason"]})

        # Save request + prompt artifact
        if "json" in req.export_formats:
            req_path = job_dir / "request.json"
            req_path.write_text(
                json.dumps(
                    {
                        "structured": req.model_dump(exclude={"candidate_plan"}),
                        "genplan_prompt": genplan_prompt,
                        "engine_input": engine_input,
                        "sdxl": sdxl_info,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )
            files.append({"name": "request.json", "format": "json", "url": f"/api/jobs/{job_id}/files/request.json"})

        validation_report = None
        if req.candidate_plan:
            _update_job(job_id, progress=55, current_stage="shapely_validation")
            val = validate_candidate_with_shapely(
                req.candidate_plan,
                setbacks=req.setbacks,
                building_type=req.building_type,
            )
            validation_report = val.model_dump()
            stages.append({
                "stage": "shapely_validation",
                "status": "done" if val.valid else "warning",
                "message": f"Shapely score {val.score}/100 ({'valid' if val.valid else 'has hard constraint issues'}).",
            })

            _update_job(job_id, progress=75, current_stage="exporting_assets")
            floor_count = max(1, len(req.candidate_plan.get("floors") or []))

            if "svg" in req.export_formats:
                for fi in range(floor_count):
                    fname = f"floor_{fi}.svg"
                    (job_dir / fname).write_text(export_editable_svg(req.candidate_plan, fi), encoding="utf-8")
                    files.append({"name": fname, "format": "svg", "url": f"/api/jobs/{job_id}/files/{fname}"})

            if "dxf" in req.export_formats:
                for fi in range(floor_count):
                    fname = f"floor_{fi}.dxf"
                    (job_dir / fname).write_text(export_dxf(req.candidate_plan, fi), encoding="utf-8")
                    files.append({"name": fname, "format": "dxf", "url": f"/api/jobs/{job_id}/files/{fname}"})

            if "obj" in req.export_formats:
                (job_dir / "model_3d.obj").write_text(export_obj(req.candidate_plan), encoding="utf-8")
                files.append({"name": "model_3d.obj", "format": "obj", "url": f"/api/jobs/{job_id}/files/model_3d.obj"})

            if "gltf" in req.export_formats:
                (job_dir / "model_3d.gltf").write_text(export_gltf(req.candidate_plan), encoding="utf-8")
                files.append({"name": "model_3d.gltf", "format": "gltf", "url": f"/api/jobs/{job_id}/files/model_3d.gltf"})

            stages.append({"stage": "exporting_assets", "status": "done", "message": f"Exported {len(files)} file(s)."})

        _update_job(
            job_id,
            status="completed",
            progress=100,
            current_stage="completed",
            stages=stages,
            files=files,
            validation=validation_report,
            genplan_prompt=genplan_prompt,
            engine_input=engine_input,
        )
    except Exception as exc:
        _update_job(job_id, status="failed", error=str(exc), current_stage="failed")


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {
        "ok": True,
        "service": "HomePlanner Generation Service",
        "hardware": detect_hardware_capabilities(),
        "license_note": (
            "Clean-room implementation. No code copied from CTLab-ITMO/GenPlan (missing LICENSE file). "
            "Dependencies: Shapely (BSD-3-Clause), OpenCV (Apache-2.0), FastAPI (MIT), NumPy (BSD-3-Clause)."
        ),
    }


@app.post("/api/parse")
def parse_prompt(payload: ParsePromptRequest) -> Dict[str, Any]:
    return {"ok": True, **parse_natural_language(payload.text)}


@app.post("/api/validate")
def validate_plan(payload: ValidatePlanRequest) -> Dict[str, Any]:
    report = validate_candidate_with_shapely(
        payload.candidate,
        setbacks=payload.setbacks,
        building_type=payload.building_type,
    )
    return {"ok": True, "validation": report.model_dump()}


@app.post("/api/vectorize")
async def vectorize_plan(file: UploadFile = File(...)) -> Dict[str, Any]:
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file uploaded.")
    try:
        result = vectorize_image_bytes(data, title=file.filename or "Vectorized Floor Plan")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, **result}


@app.post("/api/generate")
def start_generation(req: FloorPlanRequest) -> Dict[str, Any]:
    job_id = uuid.uuid4().hex[:12]
    with JOBS_LOCK:
        JOBS[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "progress": 5,
            "current_stage": "queued",
            "stages": [],
            "files": [],
            "validation": None,
            "error": None,
            "created_at": time.time(),
            "updated_at": time.time(),
        }
    worker = threading.Thread(target=_run_generation_job, args=(job_id, req), daemon=True)
    worker.start()
    return {"ok": True, "job_id": job_id, "status": "queued"}


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> Dict[str, Any]:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    return {"ok": True, **job}


@app.get("/api/jobs/{job_id}/files/{filename}")
def download_job_file(job_id: str, filename: str) -> FileResponse:
    safe_name = os.path.basename(filename)
    if safe_name != filename or ".." in job_id:
        raise HTTPException(status_code=400, detail="Invalid filename.")
    target = (OUTPUT_ROOT / job_id / safe_name).resolve()
    if not str(target).startswith(str(OUTPUT_ROOT.resolve())) or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found.")
    return FileResponse(path=str(target), filename=safe_name)
