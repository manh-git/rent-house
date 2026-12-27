"""Generate labeled, controlled positives and matched negatives for image moderation."""
import argparse
import base64
import csv
from html import escape
import json
import os
from pathlib import Path
import random
import subprocess
import tempfile
import time
from urllib.request import urlopen

from PIL import Image, ImageDraw, ImageFont, PngImagePlugin
import qrcode
import websocket

PROJECT = Path(__file__).resolve().parents[1]
DATA = PROJECT / 'data' / 'moderation_eval_30'
PALETTES = [('#f8fafc','#14213d','#075985'),('#17233a','#ffffff','#0e7490'),
            ('#f6e8db','#381b14','#9a3412'),('#ecfdf5','#144034','#047857'),
            ('#eef2ff','#252454','#4338ca'),('#fff1f2','#581c35','#be123c')]
LAYOUTS = ['Danh sách phòng', 'Tin nhắn', 'Trang tin', 'Bộ lọc', 'Quản lý lịch', 'Bảng điều khiển']

def screenshot_html(i, photos):
    background, text, accent = PALETTES[i % 6]
    heading = LAYOUTS[i // 5]
    content = []
    for index, caption in enumerate(('Tìm phòng', 'Phòng đang trống', 'Kết quả phù hợp', 'Liên hệ', 'Đặt lịch')):
        photo = photos[(i + index) % len(photos)].as_uri()
        block = f'<div class="photo" style="background-image:url({escape(photo)})"></div>' if i % 5 >= 2 and index < 3 else ''
        content.append(f'<article>{block}<strong>{caption}</strong><p>Khu vực Hà Nội · Mẫu {i+1:02}</p><button>Xem chi tiết</button></article>')
    columns = 1 if i % 3 == 0 else 2 if i % 3 == 1 else 3
    return f'''<!doctype html><html lang="vi"><meta charset="utf-8"><style>
    *{{box-sizing:border-box}}body{{margin:0;font:16px Arial;background:{background};color:{text}}}
    header{{background:{accent};color:white;padding:20px 6%;display:flex;justify-content:space-between}}
    main{{margin:18px 6%}} .search{{border:1px solid #94a3b8;border-radius:12px;padding:15px;margin-bottom:18px}}
    .items{{display:grid;grid-template-columns:repeat({columns},1fr);gap:12px}}
    article{{border:1px solid #94a3b8;border-radius:12px;padding:12px}}
    .photo{{height:clamp(74px,14vw,180px);background-size:cover;background-position:center;margin-bottom:8px}}
    p{{font-size:13px;opacity:.86}}button{{border:0;border-radius:8px;padding:7px;background:{accent};color:white}}
    </style><header><b>Nhà Trọ Demo</b><span>Trang chủ · Hồ sơ</span></header><main>
    <h1>{heading}</h1><div class="search">Tìm kiếm · Khu vực · Giá phòng</div>
    <div class="items">{''.join(content)}</div></main></html>'''

def capture_screenshots(browser, photos):
    with tempfile.TemporaryDirectory(dir=DATA, prefix='browser-', ignore_cleanup_errors=True) as tmp:
        profile = Path(tmp) / 'profile'
        launch = [str(browser), '--headless', '--no-first-run', '--disable-background-networking', '--disable-breakpad',
                  '--remote-debugging-port=0', f'--user-data-dir={profile}', 'about:blank']
        flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
        proc = subprocess.Popen(launch, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
        conn = None
        try:
            port_file = profile / 'DevToolsActivePort'
            for _ in range(100):
                if port_file.exists():
                    break
                if proc.poll() is not None:
                    raise RuntimeError('Headless Chrome exited at startup')
                time.sleep(.15)
            port = port_file.read_text(encoding='utf-8').splitlines()[0]
            with urlopen(f'http://127.0.0.1:{port}/json/list', timeout=4) as response:
                page = next(p for p in json.load(response) if p['type'] == 'page')
            conn = websocket.create_connection(page['webSocketDebuggerUrl'], suppress_origin=True, timeout=10)
            request_id = 0
            def command(method, **params):
                nonlocal request_id
                request_id += 1
                conn.send(json.dumps({'id':request_id,'method':method,'params':params}))
                while True:
                    data = json.loads(conn.recv())
                    if data.get('id') == request_id:
                        if 'error' in data:
                            raise RuntimeError(data['error'])
                        return data.get('result', {})
            command('Page.enable')
            for i in range(30):
                width, height = [(414,820),(768,900),(1024,768),(620,900),(1280,800)][i%5]
                command('Emulation.setDeviceMetricsOverride', width=width, height=height, deviceScaleFactor=1, mobile=False)
                path = Path(tmp) / f'page-{i:02}.html'
                path.write_text(screenshot_html(i, photos), encoding='utf-8')
                command('Page.navigate', url=path.as_uri())
                requested = json.dumps(path.as_uri())
                for _ in range(60):
                    result = command('Runtime.evaluate', expression=f'location.href === {requested} && document.readyState === "complete"', returnByValue=True)
                    if result.get('result', {}).get('value'):
                        break
                    time.sleep(.07)
                else:
                    raise RuntimeError(f'Screenshot page did not load: {i}')
                image = command('Page.captureScreenshot', format='png', fromSurface=True)
                relative = f'screenshot/positive/screen-{i+1:02}.png'
                (DATA/relative).write_bytes(base64.b64decode(image['data']))
                yield ('screenshot',relative,1,f'{LAYOUTS[i//5]} / {width}x{height}','headless Chromium capture of local HTML')
        finally:
            if conn:
                conn.close()
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()

def poster(i, fonts):
    w,h=[(650,460),(800,600),(960,640),(480,550),(920,510)][i%5]
    bg,fg,accent=PALETTES[i%6]
    image=Image.new('RGB',(w,h),bg)
    d=ImageDraw.Draw(image)
    d.rectangle((0,0,w,78),fill=accent)
    d.text((25,22),'NHA TRO DEMO',font=fonts[27],fill='white')
    for j,name in enumerate(('Phong tro - Khu vuc Ha Noi','Gia va noi that','Thong tin tin dang')):
        d.text((26,104+j*34),name,font=fonts[21],fill=fg)
    return image,fg,accent

def phone_samples(i,fonts):
    area=['202','212','310','415','617','312'][i%6]
    reserved=100+i
    label=[f'({area}) 555-{reserved:04}',f'+1 {area} 555 {reserved:04}',
           f'{area}.555.{reserved:04}',f'{area}555{reserved:04}',f'{area} 555-{reserved:04}'][i%5]
    negative=[f'Room {i+1:02} | 3.200.000 VND',f'Listing ID {8800234000+i}',
              f'Open 09:30 - 19:30'][i%3]
    for expected,token in [(1,label),(0,negative)]:
        image,fg,accent=poster(i,fonts)
        width,height=image.size
        draw=ImageDraw.Draw(image)
        draw.rounded_rectangle((20,height-160,width-20,height-32),radius=12,outline=accent,width=3)
        draw.text((35,height-144),'Contact' if expected else 'Rental information',font=fonts[21],fill=fg)
        draw.text((35,height-95),token,font=fonts[[19,23,32,26,37][i%5]],fill=fg)
        group='positive' if expected else 'negative'
        relative=f'phone/{group}/phone-{i+1:02}.jpg'
        image.save(DATA/relative, quality=[52,68,82,93,96][i%5])
        yield ('phone',relative,expected,token,'synthetic listing card; phone uses reserved NANP 555-01xx range')

def code_samples(i,fonts):
    size=[104,152,190,230,276][i%5]
    angle=[0,-9,14,26,-36,45][i//5]
    code=qrcode.QRCode(box_size=8,border=4,error_correction=qrcode.constants.ERROR_CORRECT_M)
    code.add_data(f'https://example.invalid/moderation/sample-{i+1:02}')
    code.make(fit=True)
    dark=['#000000','#19344d','#274b31','#404040','#555555'][i%5]
    resampling=Image.Resampling
    qr=code.make_image(fill_color=dark,back_color='white').convert('RGB').resize((size,size),resampling.NEAREST)
    for expected in (1,0):
        poster_image,fg,_=poster(i,fonts)
        width,height=poster_image.size
        tile=qr if expected else Image.new('RGB',(size,size),'white')
        if not expected:
            draw=ImageDraw.Draw(tile)
            rng=random.Random(i)
            step=max(3,size//19)
            for row in range(2,17):
                for col in range(2,17):
                    if (row+col)%3==0 or rng.random()<.17:
                        draw.rectangle((col*step,row*step,(col+1)*step-1,(row+1)*step-1),fill=dark)
        tile=tile.rotate(angle,expand=True,fillcolor='white',resample=resampling.BICUBIC)
        poster_image.paste(tile,(width-tile.width-20,height-tile.height-20))
        relative=f'qr/{"positive" if expected else "negative"}/qr-{i+1:02}.jpg'
        poster_image.save(DATA/relative,quality=[55,70,82,92,95][i%5])
        yield ('qr',relative,expected,f'{size}px, {angle} deg','generated valid QR / matched non-QR grid')

def metadata_samples(i,fonts):
    variants=['Stable Diffusion parameters','ComfyUI workflow','XMP trainedAlgorithmicMedia',
              'XMP compositeWithTrainedAlgorithmicMedia','EXIF Midjourney','EXIF Adobe Firefly']
    kind=variants[i//5]
    for expected in (1,0):
        image,fg,_=poster(i,fonts)
        ImageDraw.Draw(image).text((20,image.height-48),f'Metadata check {i+1:02}',font=fonts[23],fill=fg)
        info=PngImagePlugin.PngInfo()
        exif=image.getexif()
        suffix='jpg' if i//5>=4 else 'png'
        if expected:
            if i//5==0:
                info.add_text('parameters',f'Test room, Steps: 25, Sampler: Euler, Seed: {i+1}')
            elif i//5==1:
                info.add_text('workflow',json.dumps({'nodes':[{'id':i,'class_type':'KSampler'}]}))
            elif i//5 in (2,3):
                source=kind.split()[-1]
                info.add_itxt('XML:com.adobe.xmp',f'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/{source}"/></rdf:RDF></x:xmpmeta>')
            else:
                exif[305]=kind.removeprefix('EXIF ')
        else:
            info.add_text('Software',['Adobe Photoshop','GIMP','Camera Raw'][i%3])
            info.add_text('Description',f'Edited listing photo {i+1:02}')
            exif[305]=['Adobe Photoshop','GIMP','Camera Raw'][i%3]
        relative=f'metadata/{"positive" if expected else "negative"}/metadata-{i+1:02}.{suffix}'
        if suffix=='jpg':
            image.save(DATA/relative,quality=92,exif=exif)
        else:
            image.save(DATA/relative,pnginfo=info)
        yield ('metadata',relative,expected,kind if expected else 'ordinary editing metadata','synthetic metadata; not authenticated provenance')

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--browser',type=Path,default=Path('C:/Program Files/Google/Chrome/Application/chrome.exe'))
    parser.add_argument('--font',type=Path,default=Path('C:/Windows/Fonts/arial.ttf'))
    args=parser.parse_args()
    for category in ('screenshot','phone','qr','metadata'):
        for group in ('positive','negative'):
            (DATA/category/group).mkdir(parents=True,exist_ok=True)
    fonts={size:ImageFont.truetype(str(args.font),size) for size in (19,21,23,26,27,32,37)}
    photos=sorted((PROJECT/'data'/'image').glob('*.jpg'))
    if not photos:
        raise RuntimeError('The fixture photos in data/image are missing.')
    rows=list(capture_screenshots(args.browser,photos))
    for i in range(30):
        rows.extend(phone_samples(i,fonts))
        rows.extend(code_samples(i,fonts))
        rows.extend(metadata_samples(i,fonts))
    with (DATA/'manifest-generated.csv').open('w',encoding='utf-8',newline='') as file:
        writer=csv.writer(file)
        writer.writerow(['detector','file','expected_positive','variant','source'])
        writer.writerows(rows)
    print(f'Saved {len(rows)} labeled files.')

if __name__=='__main__':
    main()

