# GenPlan-Inspired Pipeline Integration Guide

This project (`e:\Architect`) integrates the **methodology** of `CTLab-ITMO/GenPlan` (structured prompt → optional SDXL raster generation → binarization & vectorization → geometric validation → editable SVG & 3D CAD exports) using a **clean-room, license-safe Python backend** alongside the existing zero-dependency JavaScript drafting studio and Three.js 3D viewer.

## Why Clean-Room?

- `CTLab-ITMO/GenPlan` has **no `LICENSE` file** in its repository, so none of its source code was copied into this project.
- GenPlan's `generator/generator.py` currently omits `output_path` in two function calls and uses nested Python pixel loops and PyTorch/ROCm internal imports (`torch.utils.hipify.hipify_python.InputError`).
- GenPlan's `pyproject.toml` targets `python>=3.12`, while this environment runs `Python 3.11.9`.

## Hardware Compatibility (Checked)

- **Environment:** Windows, Python `3.11.9`, Node `v22.14.0`, `15.7 GB RAM`, **Intel(R) Iris(R) Xe Graphics** (no CUDA / NVIDIA GPU).
- **SDXL Status:** Local SDXL (`stabilityai/stable-diffusion-xl-base-1.0`) is **disabled by default** on CPU / 16 GB RAM machines because `float32` CPU inference needs ~13+ GB RAM for weights alone plus activations and takes tens of minutes per image.
- `backend/raster_generator.py` probes hardware and only runs SDXL when a CUDA/MPS GPU and `diffusers` are present.

## Installed & Optional Dependencies

All core dependencies use permissive open-source licenses:

| Package | License | Status |
|---|---|---|
| `shapely` | BSD-3-Clause | Installed (`2.2.0`) |
| `fastapi` | MIT | Installed |
| `uvicorn` | BSD-3-Clause | Installed |
| `pydantic` | MIT | Installed |
| `numpy` | BSD-3-Clause | Installed |
| `opencv-python` | Apache-2.0 | Installed |
| `python-multipart` | Apache-2.0 | Installed |
| `diffusers` (optional) | Apache-2.0 | Not installed (GPU-only recommended) |
| `ifcopenshell` (optional) | LGPL-3.0 | Not installed (optional IFC BIM export) |

Install core backend packages with:

```powershell
python -m pip install -r backend/requirements.txt
```

## Run Locally

1. **Frontend (HomePlanner Studio + Three.js 3D Viewer):**
   Serve `e:\Architect` on `http://127.0.0.1:8765` (see [README.md](../README.md)).

2. **Optional Python Pipeline Backend (FastAPI + Shapely + OpenCV + CAD/3D Exporters):**

```powershell
python -m uvicorn backend.server:app --host 127.0.0.1 --port 8766
```

Open **http://127.0.0.1:8765** and expand **GenPlan Pipeline & CAD Exports** in the right inspector panel.

## API Endpoints

- `GET /api/health` — hardware profile, installed packages, SDXL gating status, license note.
- `POST /api/parse` — natural language text → structured JSON + GenPlan prompt + engine input.
- `POST /api/validate` — Shapely geometric validation (bounds, setbacks, overlaps, connectivity, doors/windows, staircase, built-up area, rental kitchens).
- `POST /api/vectorize` — upload PNG/JPG floor plan → NumPy/OpenCV binarization & wall extraction → editable SVG.
- `POST /api/generate` — async job running structured JSON, optional SDXL hook, Shapely validation, and SVG/DXF/OBJ/glTF export.
- `GET /api/jobs/{job_id}` — poll job progress, validation checks, and generated file URLs.
- `GET /api/jobs/{job_id}/files/{filename}` — download generated SVG, DXF, OBJ, glTF, or JSON.

## Run Automated Tests

```powershell
# Existing JS engine, rental, SVG, PDF & 3D viewer tests (39 tests)
npm test

# Python backend pipeline tests (NLP, Shapely, Vectorizer, Exporters, FastAPI)
python -m pytest tests/test_backend_pipeline.py -v
```

> **Important Disclaimer:** Generated layouts are conceptual only and are **not** structurally approved or construction-ready without verification by a licensed architect/structural engineer against local municipal building codes, statutory setbacks, and fire-safety regulations.
