"""Sinh ảnh test có metadata AI (Stable Diffusion / ComfyUI / C2PA-like XMP)."""

from pathlib import Path

from PIL import Image, PngImagePlugin

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "ai_metadata_test"
OUT.mkdir(parents=True, exist_ok=True)

base = Image.new("RGB", (512, 512), (200, 210, 220))

# 1) Stable Diffusion / Automatic1111
meta = PngImagePlugin.PngInfo()
meta.add_text(
    "parameters",
    "a cozy room interior, natural light\n"
    "Negative prompt: blurry, low quality\n"
    "Steps: 30, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 123456, Size: 512x512",
)
base.save(OUT / "01_stable_diffusion.png", pnginfo=meta)

# 2) ComfyUI workflow
meta2 = PngImagePlugin.PngInfo()
meta2.add_text("prompt", '{"3": {"class_type": "KSampler", "inputs": {"seed": 42}}}')
meta2.add_text("workflow", '{"nodes": [{"type": "KSampler"}], "version": 0.4}')
base.save(OUT / "02_comfyui.png", pnginfo=meta2)

# 3) Midjourney trong EXIF Software
img3 = base.copy()
exif = img3.getexif()
exif[305] = "Midjourney v6"  # Software
img3.save(OUT / "03_midjourney.jpg", exif=exif)

# 4) XMP digitalSourceType = trainedAlgorithmicMedia
xmp = (
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">'
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    '<rdf:Description xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" '
    'Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/>'
    "</rdf:RDF></x:xmpmeta>"
)
meta4 = PngImagePlugin.PngInfo()
meta4.add_text("XML:com.adobe.xmp", xmp)
base.save(OUT / "04_xmp_c2pa.png", pnginfo=meta4)

# 5) Ảnh thường (đối chứng)
meta5 = PngImagePlugin.PngInfo()
meta5.add_text("Software", "Adobe Photoshop 25.0")
base.save(OUT / "05_normal_photoshop.png", pnginfo=meta5)

# 6) Ảnh THẬT (nét) + metadata AI — để test trường hợp ảnh hợp lệ nhưng là AI
real_path = ROOT / "data" / "image" / "12.jpg"
if real_path.exists():
    with Image.open(real_path) as real:
        real_rgb = real.convert("RGB")
        meta6 = PngImagePlugin.PngInfo()
        meta6.add_text(
            "parameters",
            "modern apartment interior, photorealistic\n"
            "Steps: 40, Sampler: Euler a, CFG scale: 6.5, Seed: 998877, Size: 768x1024",
        )
        real_rgb.save(OUT / "06_sharp_ai.png", pnginfo=meta6)

print(f"Đã tạo ảnh test trong: {OUT}")
for f in sorted(OUT.glob("*")):
    print(" -", f.name)
