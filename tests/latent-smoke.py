"""Offline optional test. Random weights and intermediate tensors only."""
import os
os.environ["HF_HUB_OFFLINE"]="1"
os.environ["TRANSFORMERS_OFFLINE"]="1"

import json,torch,runpy,tempfile
from pathlib import Path
from diffusers import StableDiffusionPipeline,DDIMScheduler,UNet2DConditionModel,AutoencoderKL
from transformers import CLIPTokenizer,CLIPTextModel,CLIPTextConfig
torch.set_num_threads(2)
torch.manual_seed(458)
mod=runpy.run_path(str(Path(__file__).resolve().parents[1]/'package/project/.opencode/plugins/astra-auto/latent.py'))
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    (root/"vocab.json").write_text(json.dumps({"<|startoftext|>":0,"<|endoftext|>":1}))
    (root/"merges.txt").write_text("#version: 0.2"+chr(10))
    tokenizer=CLIPTokenizer(str(root/"vocab.json"),str(root/"merges.txt"),model_max_length=8)
encoder=CLIPTextModel(CLIPTextConfig(vocab_size=2,hidden_size=8,num_attention_heads=1,intermediate_size=16,num_hidden_layers=1,max_position_embeddings=8,bos_token_id=0,eos_token_id=1,pad_token_id=1))
unet=UNet2DConditionModel(sample_size=64,in_channels=4,out_channels=4,down_block_types=('DownBlock2D',),up_block_types=('UpBlock2D',),mid_block_type=None,block_out_channels=(8,),layers_per_block=1,cross_attention_dim=8,norm_num_groups=4)
vae=AutoencoderKL(block_out_channels=(8,),norm_num_groups=4)
pipe=StableDiffusionPipeline(vae,encoder,tokenizer,unet,DDIMScheduler(steps_offset=1,clip_sample=False),safety_checker=None,feature_extractor=None,requires_safety_checker=False)
pipe.set_progress_bar_config(disable=True)
# Test the real callback API on random tensors, no media decoding and no model downloads.
def run(cb=None):
 return pipe('test',height=64,width=64,output_type='latent',guidance_scale=1.,num_inference_steps=20,generator=torch.Generator().manual_seed(7),callback_on_step_end=cb,callback_on_step_end_tensor_inputs=['latents']).images
ops=[['copy',2,0,0,12,12,24,24,55],['mirror',7,0,0,12,12,36,36,35],['reflect',14,16,16,8,8,8,8,20]]
calls=[]
a=run()
b=run(mod['callback'](ops,calls))
assert calls==[2,7,14] and a.shape==b.shape==(1,4,64,64) and torch.isfinite(b).all() and not torch.equal(a,b)
assert torch.equal(b,run(mod['callback'](ops,[])))
print('DIFFUSERS_CALLBACK_OK', torch.__version__,list(a.shape), calls, 'repeatable, no images decoded')
