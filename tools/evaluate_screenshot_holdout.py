"""Collect and evaluate fresh screenshots and room photos with attribution."""
import argparse
import csv
from html import unescape
import json
from pathlib import Path
import random
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode

from PIL import Image
from download_moderation_controls import LICENSES, read
from Screenshot_detection import analyze_image, screenshot_score, THRESHOLD

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data' / 'screenshot_holdout'
FIELDS = ['file','expected_positive','category','title','author','license','license_url','file_page','download_url']
CATEGORIES = {
    1: ['Screenshots of software', 'Screenshots of application software', 'English-language screenshots of Blender'],
    0: ['Living rooms', 'Family rooms', 'Bedrooms in the 2020s'],
}

def get_candidates(category):
    params=dict(action='query', generator='categorymembers', gcmtitle='Category:'+category,
                gcmtype='file', gcmlimit=50, prop='imageinfo', iiprop='url|size|mime|extmetadata',
                iiextmetadatafilter='LicenseShortName|LicenseUrl|Artist', iiurlwidth=960, format='json')
    response=json.loads(read('https://commons.wikimedia.org/w/api.php?'+urlencode(params)))
    candidates=sorted(response.get('query',{}).get('pages',{}).values(), key=lambda page:page['title'])
    random.Random(category).shuffle(candidates)
    return candidates

def collect(target):
    DATA.mkdir(parents=True,exist_ok=True)
    manifest=DATA/'manifest.csv'
    existing=[]
    if manifest.exists():
        with manifest.open(encoding='utf-8',newline='') as f:
            existing=list(csv.DictReader(f))
    old=ROOT/'data'/'moderation_eval_30'/'commons-attribution.csv'
    with old.open(encoding='utf-8',newline='') as f:
        used={row['file_page'] for row in csv.DictReader(f)}
    used.update(row['file_page'] for row in existing)
    prior = ROOT/'data'/'screenshot_holdout'/'manifest.csv'
    if prior != manifest and prior.exists():
        with prior.open(encoding='utf-8', newline='') as f:
            used.update(row['file_page'] for row in csv.DictReader(f))
    exclusions = DATA / 'review-exclusions.csv'
    if exclusions.exists():
        with exclusions.open(encoding='utf-8', newline='') as f:
            used.update(row['file_page'] for row in csv.DictReader(f))
    counts={label:sum(int(row['expected_positive'])==label for row in existing) for label in CATEGORIES}
    author_counts={}
    for row in existing:
        k=(int(row['expected_positive']),row['author'])
        author_counts[k]=author_counts.get(k,0)+1
    with manifest.open('a',encoding='utf-8',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=FIELDS)
        if not existing:
            writer.writeheader()
        pools={label:[] for label in CATEGORIES}
        for label,names in CATEGORIES.items():
            packs=[[(name,page) for page in get_candidates(name)] for name in names]
            for i in range(max(map(len,packs),default=0)):
                pools[label].extend(pack[i] for pack in packs if i<len(pack))
        for label in CATEGORIES:
            group='screenshots' if label else 'photos'
            (DATA/group).mkdir(exist_ok=True)
        rate_limited = 0
        # Alternate the classes to keep the set balanced if the source rate-limits downloads.
        while any(counts[j]<target and pools[j] for j in CATEGORIES):
            for label in CATEGORIES:
                if counts[label]>=target or not pools[label]:
                    continue
                group='screenshots' if label else 'photos'
                while pools[label]:
                    category,page=pools[label].pop(0)
                    if not page.get('imageinfo'):
                        continue
                    item=page['imageinfo'][0]
                    file_page=item['descriptionurl']
                    if file_page in used or item['width']<500 or item['height']<350:
                        continue
                    ext={'image/png':'.png','image/jpeg':'.jpg'}.get(item['mime'])
                    if not ext:
                        continue
                    title=page['title']
                    if re.search(r'mockup|illustration|floor plan|floorplan|logo|collage|panoram|selfie|icon',title,re.I):
                        continue
                    info=item['extmetadata']
                    license_name=info.get('LicenseShortName',{}).get('value','')
                    author=unescape(re.sub('<[^>]*>','',info.get('Artist',{}).get('value',''))).strip()
                    if license_name not in LICENSES or not author or author_counts.get((label,author),0)>=2:
                        continue
                    url=item['url'] if item['size']<1600000 else item.get('thumburl')
                    if not url:
                        continue
                    try:
                        content=read(url)
                    except HTTPError as err:
                        print(f'HTTP {err.code}: {title}',flush=True)
                        if err.code==429:
                            rate_limited += 1
                            retry_after = err.headers.get('Retry-After', '')
                            if rate_limited >= 3:
                                print('Repeated rate limiting, stopping.', flush=True)
                                return
                            time.sleep(max(8, int(retry_after) if retry_after.isdigit() else 0))
                        continue
                    except (URLError,TimeoutError) as err:
                        print(f'Download skipped: {err}',flush=True)
                        continue
                    rate_limited = 0
                    ix=counts[label]+1
                    index = max((int(path.stem) for path in (DATA/group).iterdir() if path.stem.isdigit()), default=0) + 1
                    name=f'{group}/{index:02}{ext}'
                    path=DATA/name
                    path.write_bytes(content)
                    try:
                        with Image.open(path) as image:
                            image.verify()
                    except OSError:
                        path.unlink()
                        continue
                    writer.writerow(dict(file=name,expected_positive=label,category=category,title=title,
                                         author=author,license=license_name,license_url=info.get('LicenseUrl',{}).get('value',''),
                                         file_page=file_page,download_url=url))
                    f.flush()
                    counts[label]=ix
                    used.add(file_page)
                    author_counts[label,author]=author_counts.get((label,author),0)+1
                    print(group,ix,title,flush=True)
                    time.sleep(2)
                    break
    print('Collected',counts,flush=True)

def evaluate():
    with (DATA/'manifest.csv').open(encoding='utf-8',newline='') as f:
        rows=list(csv.DictReader(f))
    output=ROOT/'docs'/'evaluation'
    labels={(1,1):'tp',(0,1):'fp',(1,0):'fn',(0,0):'tn'}
    summary={version:dict(tp=0,fp=0,fn=0,tn=0) for version in ('before','after')}
    with (output/(DATA.name.replace('_','-')+'.csv')).open('w',encoding='utf-8',newline='') as f:
        writer=csv.writer(f)
        writer.writerow([*FIELDS,'before_score','after_score','before_outcome','after_outcome'])
        for row in rows:
            expected=int(row['expected_positive'])
            features=analyze_image(DATA/row['file'])
            if features is None:
                raise ValueError(f"Unreadable image {row['file']}")
            scores=(screenshot_score({**features,'ui_band_score':0.0}),screenshot_score(features))
            outcomes=[labels[expected,int(score>=THRESHOLD)] for score in scores]
            for version,outcome in zip(summary,outcomes):
                summary[version][outcome]+=1
            writer.writerow([*(row[field] for field in FIELDS),*scores,*outcomes])
    for version, r in summary.items():
        tp,fp,fn=r['tp'],r['fp'],r['fn']
        r['precision']=tp/(tp+fp) if tp+fp else None
        r['recall']=tp/(tp+fn) if tp+fn else None
    (output/(DATA.name.replace('_','-')+'.json')).write_text(json.dumps(summary,indent=2)+'\n',encoding='utf-8')
    print(summary,flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--download',type=int,metavar='COUNT_PER_CLASS')
    parser.add_argument('--mobile', action='store_true')
    args=parser.parse_args()
    if args.mobile:
        DATA = ROOT/'data'/'screenshot_mobile_holdout'
        CATEGORIES = {1: ['Screenshots of Android apps', 'English-language screenshots of Android apps',
                          'Commons Android App screenshots', 'Android settings screenshots']}
    if args.download:
        collect(args.download)
    else:
        evaluate()


