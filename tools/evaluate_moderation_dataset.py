"""Evaluate each production detector against the expanded labeled dataset."""
import csv
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import shutil

import Phone_detection as phone
import QR_detection as qr
import Screenshot_detection as screenshot
import ai_image_detection as metadata
from validate_image import DEFAULT_SCREENSHOT_THRESHOLD

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data' / 'moderation_eval_30'
OUTPUT = ROOT / 'docs' / 'evaluation'
DETECTORS = ('screenshot','phone','qr','metadata')

def predict(detector, path):
    if detector == 'screenshot':
        features = screenshot.analyze_image(path)
        if features is None:
            raise ValueError('Cannot decode image')
        score = screenshot.screenshot_score(features)
        return score >= DEFAULT_SCREENSHOT_THRESHOLD, score
    if detector == 'phone':
        text, numbers = phone.detect_in_image(path)
        if text is None:
            raise ValueError('Cannot decode image')
        return bool(numbers), len(numbers)
    if detector == 'qr':
        hits = qr.detect_qr(path)
        return bool(hits), len(hits)
    result = metadata.detect_ai_metadata(path, declared=False)
    return result['detected_ai'], result['confidence']

def run_detector(detector, samples):
    rows = []
    summary = dict(tp=0,fp=0,fn=0,tn=0,errors=0)
    for sample in samples:
        if sample['detector'] != detector:
            continue
        expected = int(sample['expected_positive'])
        try:
            prediction, score = predict(detector, DATA/sample['file'])
            predicted = int(prediction)
            outcome = {(1,1):'tp',(0,1):'fp',(1,0):'fn',(0,0):'tn'}[expected,predicted]
            summary[outcome] += 1
            error = ''
        except Exception as exc:
            summary['errors'] += 1
            predicted, score, outcome, error = '', '', 'error', str(exc)
        rows.append({**sample, 'predicted_positive':predicted,'score':score,'outcome':outcome,'error':error})
    summary['positive'] = sum(int(row['expected_positive']) for row in rows)
    summary['negative'] = len(rows)-summary['positive']
    t,f,n=summary['tp'],summary['fp'],summary['fn']
    summary['precision'] = t/(t+f) if t+f else None
    summary['recall'] = t/(t+n) if t+n else None
    print(detector,summary,flush=True)
    return detector, rows, summary

def main():
    with (DATA/'manifest-generated.csv').open(encoding='utf-8',newline='') as file:
        samples=list(csv.DictReader(file))
    with (DATA/'commons-attribution.csv').open(encoding='utf-8',newline='') as file:
        samples.extend(dict(detector='screenshot',file=f"screenshot/negative/{row['file']}",
                            expected_positive='0',variant='interior photo',source=row['file_page'])
                       for row in csv.DictReader(file))
    controls = sum(row['detector'] == 'screenshot' and row['expected_positive'] == '0' for row in samples)
    for source in sorted((ROOT/'data'/'image').glob('*.jpg'))[:max(0,30-controls)]:
        relative = f'screenshot/negative/repo-{source.name}'
        shutil.copyfile(source, DATA/relative)
        samples.append(dict(detector='screenshot',file=relative,expected_positive='0',
                            variant='interior photo',source=f'data/image/{source.name}'))
    filepaths=[DATA/r['file'] for r in samples]
    if len(set(filepaths)) != len(filepaths) or not all(p.is_file() for p in filepaths):
        raise RuntimeError('Every labeled sample must have a unique path to an existing image.')
    for detector in DETECTORS:
        for expected in ('0','1'):
            count=sum(r['detector']==detector and r['expected_positive']==expected for r in samples)
            accepted = 25 <= count <= 30 if (detector,expected) == ('screenshot','0') else count == 30
            if not accepted:
                raise RuntimeError(f'{detector} label {expected}: unexpected sample count {count}')
    phone.setup_tesseract()
    summary={}
    with ThreadPoolExecutor(max_workers=4) as executor:
        results=list(executor.map(lambda d: run_detector(d,samples),DETECTORS))
    with (DATA/'manifest.csv').open('w',encoding='utf-8',newline='') as file:
        writer=csv.DictWriter(file,fieldnames=list(samples[0]))
        writer.writeheader()
        writer.writerows(samples)
    with (OUTPUT/'image-moderation-30.csv').open('w',encoding='utf-8',newline='') as file:
        writer=csv.DictWriter(file,fieldnames=[*samples[0],'predicted_positive','score','outcome','error'])
        writer.writeheader()
        for detector,rows,stats in results:
            summary[detector]=stats
            writer.writerows(rows)
    (OUTPUT/'image-summary-30.json').write_text(json.dumps(summary,indent=2)+'\n',encoding='utf-8')
    if any(group['errors'] for group in summary.values()):
        raise SystemExit('Detector execution errors are recorded in the CSV.')

if __name__=='__main__':
    main()

