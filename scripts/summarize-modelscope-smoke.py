"""Create shareable evidence from the completed run; never calls an API."""
from pathlib import Path
import csv, hashlib, json
from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parent.parent
out = root / 'artifacts' / 'modelscope-20261111'
records = [json.loads((out / f'round-{i}.json').read_text(encoding='utf-8')) for i in range(1,5)]
tests = json.loads((out / 'unit-tests.json').read_text(encoding='utf-8'))
core = json.loads((out / 'core-checks.json').read_text(encoding='utf-8'))
rows=[]
for r in records:
    raw=(out/r['image']).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==r['sha256']
    with Image.open(out/r['image']) as im:
        im.verify()
    with Image.open(out/r['image']) as im:
        dimensions=im.size
    p=r['prompt']
    assert 'watercolor painting with visible paper texture' in p
    assert 'low-saturation warm color palette' in p
    assert ('soft diffused daylight' in p)==(r['round']!=3)
    assert ('moonlit night lighting' in p)==(r['round']==3)
    assert r['status']=='SUCCEED' and r['sceneCleared']
    expected_subject={1:'one fox',2:'one owl',3:'one owl',4:'one rabbit'}[r['round']]
    assert expected_subject in p
    for forbidden in ({1:[],2:['one fox','at the entrance to a forest'],3:['one fox','beside a river'],4:['one fox','one owl','moonlit night lighting','perched on a tree branch']}[r['round']]):
        assert forbidden not in p
    rows.append({'round':r['round'],'model':r['model'],'revision':r['revision'],'tag_version':r['tagVersion'],'status':r['status'],'elapsed_seconds':r['elapsedSeconds'],'width':dimensions[0],'height':dimensions[1],'scene_cleared':r['sceneCleared'],'image':r['image'],'sha256':r['sha256']})
with (out/'results.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.DictWriter(f,fieldnames=rows[0].keys());w.writeheader();w.writerows(rows)
summary={'date':'2026-11-11','source_revision':'28ecc8e','automated_tests':{'files':len(tests['testResults']),'passed':tests['numPassedTests'],'failed':tests['numFailedTests']},'core_checks':core,'live_generation':{'submitted':4,'succeeded':4,'resubmissions':0,'elapsed_seconds_sum':round(sum(r['elapsedSeconds'] for r in records),3),'sizes':[[r['width'],r['height']] for r in rows]},'prompt_checks':{'persistent_watercolor_palette_pairs_retained':'4/4','temporary_lighting_override':'passed','default_lighting_restored':'passed','positive_old_scene_residuals':0,'successful_scene_cleanup':'4/4'},'scope':'scripted IntentService + external async API; manually specified tags; no GUI or automatic agent extraction; not an A/B or user study','rows':rows}
(out/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
font_path=Path('C:/Windows/Fonts/msyh.ttc')
def font(size):
    return ImageFont.truetype(str(font_path),size) if font_path.exists() else ImageFont.load_default(size=size)
canvas=Image.new('RGB',(1920,1040),'#f4f1e9')
draw=ImageDraw.Draw(canvas)
draw.text((40,24),'IntentCanvas · 真实模型四轮测试',font=font(38),fill='#202a28')
draw.text((40,82),'Qwen/Qwen-Image-2.1-Turbo  |  2026-11-11  |  技术验证，非用户实验',font=font(23),fill='#50625c')
titles=['1  建立长期风格','2  替换主体和场景','3  仅本张改为月夜','4  恢复长期日间光线']
subtitles=['狐狸 · 森林入口','猫头鹰 · 河边','猫头鹰 · 树枝','兔子 · 蘑菇旁']
for idx,r in enumerate(records):
    x=40+idx*470
    draw.text((x,140),titles[idx],font=font(25),fill='#202a28')
    with Image.open(out/r['image']) as im:
        panel=im.convert('RGB').resize((430,724),Image.Resampling.LANCZOS)
        canvas.paste(panel,(x,185))
    draw.text((x,925),subtitles[idx],font=font(23),fill='#202a28')
    draw.text((x,963),f"rev {r['revision']} · {r['elapsedSeconds']:.1f} s · 场景标签已清除",font=font(19),fill='#50625c')
canvas.save(out/'four-round-comparison.png')
print(json.dumps({'summary':str(out/'summary.json'),'live_success':4,'total_seconds':summary['live_generation']['elapsed_seconds_sum'],'image_integrity':'4/4 verified','contact_sheet':str(out/'four-round-comparison.png')},ensure_ascii=False,indent=2))
