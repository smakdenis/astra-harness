"""Opt-in local Diffusers bridge. No model code, paths or filenames in an order.
The app invokes this module with -I -B. Weights must be an offline, trusted
StableDiffusionPipeline directory with safetensors and a safety checker.
"""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time

STEPS = 20
GRID = 64
SIZE = 512


def require(ok):
    if not ok:
        raise ValueError("invalid latent request")


def validate(ops):
    require(type(ops) is list and 1 <= len(ops) <= 3)
    for op in ops:
        require(type(op) is list and len(op) == 9)
        kind, step, x, y, w, h, dx, dy, percent = op
        require(kind in ("copy", "mirror", "reflect"))
        require(all(type(v) is int for v in op[1:]))
        require(2 <= step <= 14 and 10 <= percent <= 75)
        require(2 <= w <= 32 and 2 <= h <= 32 and min(x, y, dx, dy) >= 0)
        require(max(x, dx) + w <= GRID and max(y, dy) + h <= GRID)
        require(abs(dx - x) >= w or abs(dy - y) >= h)
    return ops


def callback(ops, applied):
    validate(ops)

    def transfer(pipe, index, timestep, state):
        for kind, step, x, y, w, h, dx, dy, percent in ops:
            if index + 1 != step:
                continue
            z = state["latents"]
            require(tuple(z.shape) == (1, 4, GRID, GRID))
            source = z[..., y:y+h, x:x+w]
            if kind != "copy":
                source = source.flip(-1 if kind == "mirror" else -2)
            result = z.clone()
            target = z[..., dy:dy+h, dx:dx+w]
            result[..., dy:dy+h, dx:dx+w] = target.lerp(source, percent / 100)
            state["latents"] = result
            applied.append(step)
        return state
    return transfer


def environment():
    # Environment comes solely from the controller, never a project .env.
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
    root = Path(os.environ["ASTRA_LSP_MODEL"])
    require(root.is_absolute() and root.is_dir())
    manifest = json.loads((root / "model_index.json").read_text())
    require(manifest.get("_class_name") == "StableDiffusionPipeline")
    for name in ("unet", "vae", "text_encoder", "safety_checker"):
        require(any((root / name).glob("*.safetensors")))
    import torch
    from diffusers import StableDiffusionPipeline, DDIMScheduler
    return root, torch, StableDiffusionPipeline, DDIMScheduler


def run(request):
    if request == {"probe": True}:
        environment()
        return {"ready": True, "steps": STEPS}
    require(type(request) is dict and set(request) == {"prompt", "ops", "seed"})
    ops = validate(request["ops"])
    prompt = request["prompt"]
    require(type(prompt) is str and 0 < len(prompt.encode()) <= 4096)
    require(type(request["seed"]) is int and 0 <= request["seed"] < 2**31)
    start = time.monotonic()
    root, torch, pipeline, scheduler = environment()
    device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    dtype = torch.float32 if device == "cpu" else torch.float16
    pipe = pipeline.from_pretrained(str(root), local_files_only=True, use_safetensors=True,
                                    trust_remote_code=False, torch_dtype=dtype)
    require(pipe.safety_checker is not None and pipe.feature_extractor is not None)
    require(pipe.vae_scale_factor == 8 and pipe.unet.config.in_channels == 4)
    require(len(pipe.tokenizer(prompt, truncation=False).input_ids) <= pipe.tokenizer.model_max_length)
    pipe.scheduler = scheduler.from_config(pipe.scheduler.config)
    pipe.set_progress_bar_config(disable=True)
    pipe.enable_attention_slicing()
    pipe.to(device)
    applied = []
    with torch.inference_mode():
        output = pipe(prompt=prompt, num_images_per_prompt=1, width=SIZE, height=SIZE,
                      generator=torch.Generator(device="cpu").manual_seed(request["seed"]),
                      num_inference_steps=STEPS, callback_on_step_end=callback(ops, applied),
                      callback_on_step_end_tensor_inputs=["latents"])
    require(applied == sorted(o[1] for o in ops))
    require(output.nsfw_content_detected == [False] and len(output.images) == 1)
    require(output.images[0].size == (SIZE, SIZE))
    buf = io.BytesIO()
    output.images[0].save(buf, format="PNG")
    raw = buf.getvalue()
    return dict(image=base64.b64encode(raw).decode(), sha256=hashlib.sha256(raw).hexdigest(),
                applied=applied, steps=STEPS, device=device, ms=int((time.monotonic()-start)*1000))


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read(16385))
        print(json.dumps(run(request), separators=(",", ":")))
    except Exception:
        sys.exit(1)
