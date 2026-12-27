"""Download licensed photo controls with per-file attribution from Wikimedia Commons."""
import csv
from html import unescape
import json
from pathlib import Path
import random
import re
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1] / 'data' / 'moderation_eval_30'
USER_AGENT = 'RoomModerationEvaluation/1.0 (academic benchmark; sequential low-volume)'
LICENSES = {'CC0', 'Public domain', 'CC BY 2.0', 'CC BY 3.0', 'CC BY 4.0',
            'CC BY-SA 2.0', 'CC BY-SA 3.0', 'CC BY-SA 4.0'}

def read(url):
    with urlopen(Request(url, headers={'User-Agent': USER_AGENT}), timeout=18) as response:
        return response.read()

def main():
    folder = ROOT / 'screenshot' / 'negative'
    folder.mkdir(parents=True, exist_ok=True)
    params = dict(action='query', generator='categorymembers', gcmtitle='Category:Hotel bedrooms',
                  gcmtype='file', gcmlimit=180, prop='imageinfo', iiprop='url|size|mime|extmetadata',
                  iiextmetadatafilter='LicenseShortName|LicenseUrl|Artist', iiurlwidth=960, format='json')
    result = json.loads(read('https://commons.wikimedia.org/w/api.php?' + urlencode(params)))
    candidates = sorted(result['query']['pages'].values(), key=lambda page: page['title'])
    random.Random(314).shuffle(candidates)
    attribution = ROOT / 'commons-attribution.csv'
    existing = []
    if attribution.exists():
        with attribution.open(encoding='utf-8', newline='') as source:
            existing = list(csv.DictReader(source))
    if len(existing) >= 30:
        return
    titles = {row['title'] for row in existing}
    seen_authors = {}
    for row in existing:
        seen_authors[row['author']] = seen_authors.get(row['author'], 0) + 1
    with attribution.open('a', encoding='utf-8', newline='') as out:
        writer = csv.writer(out)
        if not existing: writer.writerow(['file', 'title', 'author', 'license', 'license_url', 'file_page', 'download_url'])
        count = len(existing)
        for candidate in candidates:
            if candidate['title'] in titles:
                continue
            images = candidate.get('imageinfo', [])
            if not images:
                continue
            item = images[0]
            meta = item['extmetadata']
            license_name = meta.get('LicenseShortName', {}).get('value', '')
            if item['mime'] != 'image/jpeg' or license_name not in LICENSES or item['width'] < 500:
                continue
            if re.search(r'panorama|floor plan|panoramic|selfie|screenshot|render|man packing|man relaxes|man sits', candidate['title'], re.I):
                continue
            author = unescape(re.sub('<[^>]*>', '', meta.get('Artist', {}).get('value', ''))).strip()
            if not author or seen_authors.get(author, 0) >= 2:
                continue
            url = item['url'] if item['size'] < 1500000 else item.get('thumburl', item['url'])
            try:
                image = read(url)
            except OSError as error:
                print(f'Skipped one candidate: {error}', flush=True)
                time.sleep(1)
                continue
            if not image.startswith(b'\xff\xd8\xff'):
                continue
            name = f'commons-{count+1:02}.jpg'
            (folder / name).write_bytes(image)
            writer.writerow([name, candidate['title'], author, license_name,
                             meta.get('LicenseUrl', {}).get('value', ''), item['descriptionurl'], url])
            out.flush()
            seen_authors[author] = seen_authors.get(author, 0) + 1
            count += 1
            print(f'Saved {count}/30', flush=True)
            if count == 30:
                break
            time.sleep(.55)
        if count != 30:
            raise SystemExit(f'Only {count} usable downloads.')

if __name__ == '__main__':
    main()


