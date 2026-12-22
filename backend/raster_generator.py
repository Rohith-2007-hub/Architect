"""Pluggable local SDXL raster generator hook with honest hardware gating.

Does NOT auto-download multi-GB weights on CPU / low-RAM machines.
Checks CUDA / MPS / RAM / diffusers availability before attempting inference.
Model licenses if user explicitly enables SDXL:
  - stabilityai/stable-diffusion-xl-base-1.0 : CreativeML Open RAIL++-M
  - madebyollin/sdxl-vae-fp16-fix            : MIT
"""

from __future__ import annotations

import importlib.util
import platform
from typing import Any, Dict, Optional

try:
    import psutil  # type: ignore
except ImportError:
    psutil = None


def detect_hardware_capabilities() -> Dict[str, Any]:
    """Inspect local CPU/GPU/RAM and Python ML packages without downloading weights."""
    ram_gb = round(psutil.virtual_memory().total / (1024 ** 3), 1) if psutil else None
    has_torch = importlib.util.find_spec("torch") is not None
    has_diffusers = importlib.util.find_spec("diffusers") is not None
    has_shapely = importlib.util.find_spec("shapely") is not None
    has_cv2 = importlib.util.find_spec("cv2") is not None
    has_ifcopenshell = importlib.util.find_spec("ifcopenshell") is not None

    cuda_available = False
    mps_available = False
    device_name = "cpu"
    gpu_label = "CPU only"

    if has_torch:
        import torch  # noqa: WPS433

        cuda_available = bool(torch.cuda.is_available())
        mps_backend = getattr(torch.backends, "mps", None)
        mps_available = bool(mps_backend is not None and mps_backend.is_available())
        if cuda_available:
            device_name = "cuda"
            gpu_label = torch.cuda.get_device_name(0)
        elif mps_available:
            device_name = "mps"
            gpu_label = "Apple Metal (MPS)"

    sdxl_recommended = bool((cuda_available or mps_available) and has_diffusers and (ram_gb or 0) >= 12)
    sdxl_reason = (
        "Compatible GPU and diffusers detected."
        if sdxl_recommended
        else (
            f"SDXL disabled by default on this machine ({gpu_label}, {ram_gb} GB RAM, "
            f"diffusers={'installed' if has_diffusers else 'not installed'}). "
            "CPU float32 SDXL requires ~13+ GB RAM just for weights plus activations "
            "and takes tens of minutes per image."
        )
    )

    return {
        "os": platform.platform(),
        "python": platform.python_version(),
        "ram_gb": ram_gb,
        "device": device_name,
        "gpu": gpu_label,
        "cuda_available": cuda_available,
        "mps_available": mps_available,
        "packages": {
            "torch": has_torch,
            "diffusers": has_diffusers,
            "shapely": has_shapely,
            "opencv": has_cv2,
            "ifcopenshell": has_ifcopenshell,
        },
        "sdxl_recommended": sdxl_recommended,
        "sdxl_status": sdxl_reason,
    }


def generate_raster_floor_plan(
    prompt: str,
    output_path: str,
    width: int = 512,
    height: int = 512,
    num_inference_steps: int = 25,
) -> Dict[str, Any]:
    """Optional SDXL raster generation entrypoint.

    Refuses to run blindly on CPU / unsupported hardware so the user's machine
    does not freeze or download 7–13 GB of weights unexpectedly.
    """
    caps = detect_hardware_capabilities()
    if not caps["packages"]["diffusers"]:
        raise RuntimeError(
            "Local SDXL generation unavailable: 'diffusers' is not installed. "
            "Install diffusers only if you have a compatible GPU or sufficient RAM."
        )
    if not (caps["cuda_available"] or caps["mps_available"]):
        raise RuntimeError(
            f"Local SDXL skipped for safety on {caps['gpu']} ({caps['ram_gb']} GB RAM). "
            "Use the deterministic constraint solver or upload a raster plan to /api/vectorize."
        )

    import torch  # noqa: WPS433
    from diffusers import DiffusionPipeline  # noqa: WPS433

    device = caps["device"]
    dtype = torch.float16 if device in ("cuda", "mps") else torch.float32
    pipe = DiffusionPipeline.from_pretrained(
        "stabilityai/stable-diffusion-xl-base-1.0",
        torch_dtype=dtype,
        use_safetensors=True,
        variant="fp16" if dtype == torch.float16 else None,
    ).to(device)

    if hasattr(pipe, "enable_vae_tiling"):
        pipe.enable_vae_tiling()

    result = pipe(
        prompt=prompt,
        negative_prompt="text, labels, words, blurry, perspective, 3d render, shadows, furniture clutter",
        width=width,
        height=height,
        num_inference_steps=num_inference_steps,
        guidance_scale=7.5,
    )
    image = result.images[0]
    image.save(output_path)
    return {"ok": True, "path": output_path, "device": device, "model": "sdxl-base-1.0"}
