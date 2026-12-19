# Video Generation on Google Colab - Quick Start

## 0) Pick runtime
Runtime > Change runtime type > Hardware accelerator > GPU T4 / L4 / A100 depending on plan.
Check what you actually got:
!nvidia-smi

## 1) Install stack
!pip install -q torch --index-url https://download.pytorch.org/whl/cu121
!pip install -q -U diffusers transformers accelerate imageio[ffmpeg] sentencepiece protobuf huggingface_hub safetensors

## 2) Authenticate for gated weights (optional)
from huggingface_hub import login
login(token='hf_YOUR_TOKEN_HERE')

## 3) Persist outputs to Drive BEFORE long renders
from google.colab import drive
drive.mount('/content/drive')
import os
OUT = '/content/drive/MyDrive/video_gen'
os.makedirs(OUT + '/w', exist_ok=True)

## 4) Wan2.1 text-to-video
import torch
from diffusers import WanPipeline
from diffusers.utils import export_to_video

pipe = WanPipeline.from_pretrained('Wan-AI/Wan2.1-T2V-1.3B-Diffusers', torch_dtype=torch.float16)
pipe.enable_model_cpu_offload()
pipe.enable_attention_slicing()

prompt = 'Cinematic drone shot over misty pine mountains at sunrise'
result = pipe(prompt=prompt,
              negative_prompt='blurry distorted watermark text',
              height=480,
              width=832,
              num_frames=49,
              num_inference_steps=30,
              guidance_scale=5.0)
frames = result.frames[0]
export_to_video(frames + [], OUT + '/wan_t2v.mp4', fps=16)

## 5) Grab the file
from IPython.display import FileLink
FileLink(OUT + '/wan_t2v.mp4')

## Gotchas
Free tier sessions get recycled mid-render -> always write into Drive .
Disk is ephemeral -> weights redownload each session -> cache under Drive/MyDrive/hf_cache .
T4/V100 lack bf16 -> use float16 ; A100 supports bfloat16 .
CPU offload fits big models but roughly doubles wall time .
Cost scales linearly with frames -> prototype small then upscale .
Runtimes keep billing while idle -> disconnect/stop when finished .
