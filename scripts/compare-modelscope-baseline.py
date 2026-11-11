"""Compare saved baseline/IntentCanvas artifacts; makes no API requests."""
from pathlib import Path
import csv, hashlib, json
from PIL import Image, ImageDraw, ImageFont
root=Path(__file__).resolve().parent.parent
out=root/'artifacts'/'modelscope-20261111'
baseline=out/'baseline-full-history'
conditions=[('无插件 A：完整需求历史直接输入',baseline,'no-plugin-full-user-history'),('无插件 B：同等有效内容，普通文本',out/'baseline-matched-current','no-plugin-matched-current'),('IntentCanvas：标签服务编译',out,'intent-service-compiled')]
rows=[]; series=[]
for title,directory,condition in conditions:
    records=[json.loads((directory/f'round-{i}.json').read_text(encoding='utf-8')) for i in range(1,5)]
    for r in records:
        assert r['status']=='SUCCEED'
        assert r['model']=='Qwen/Qwen-Image-2.1-Turbo'
        path=directory/r['image']
        assert hashlib.sha256(path.read_bytes()).hexdigest()==r['sha256']
        with Image.open(path) as im: im.verify()
        with Image.open(path) as im: width,height=im.size
        rows.append({'condition':condition,'round':r['round'],'status':r['status'],'elapsed_seconds':r['elapsedSeconds'],'width':width,'height':height,'prompt_characters':len(r['prompt']),'prompt_utf8_bytes':len(r['prompt'].encode('utf-8')),'image':str(path.relative_to(out)).replace('\\','/'),'sha256':r['sha256']})
    series.append(records)
with (out/'baseline-vs-intent.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.DictWriter(f,fieldnames=rows[0].keys());w.writeheader();w.writerows(rows)
summary={'conditions':{},'scope':'One exploratory sequential sample per task per condition; full raw Chinese history vs oracle active matched English phrases flattened vs structured IntentService output; no GUI, chat LLM, users, randomization, fixed seed, or causal attribution','verified_images':len(rows),'rows':rows}
for _,_,c in conditions:
    selected=[r for r in rows if r['condition']==c]
    summary['conditions'][c]={'succeeded':len(selected),'elapsed_sum':round(sum(r['elapsed_seconds'] for r in selected),3),'elapsed_mean':round(sum(r['elapsed_seconds'] for r in selected)/len(selected),3)}
(out/'baseline-vs-intent.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
fp=Path('C:/Windows/Fonts/msyh.ttc')
def font(s):return ImageFont.truetype(str(fp),s) if fp.exists() else ImageFont.load_default(size=s)
canvas=Image.new('RGB',(1920,2740),'#f4f1e9');draw=ImageDraw.Draw(canvas)
draw.text((40,20),'无插件基线 × IntentCanvas：同模型四轮技术对比',font=font(36),fill='#202a28')
draw.text((40,77),'Qwen/Qwen-Image-2.1-Turbo · 每条件每轮 1 张 · 未固定 seed · 非用户实验',font=font(23),fill='#50625c')
labels=['T1 狐狸／建立风格','T2 猫头鹰／河边','T3 猫头鹰／临时月夜','T4 兔子／恢复日光']
for idx,label in enumerate(labels):draw.text((40+470*idx,125),label,font=font(24),fill='#202a28')
for ci,(title,directory,c) in enumerate(conditions):
    top=175+ci*840
    draw.text((40,top),title,font=font(27),fill='#202a28')
    for idx,r in enumerate(series[ci]):
        x=40+idx*470
        with Image.open(directory/r['image']) as im:
            image=im.convert('RGB')
            image.thumbnail((430,724),Image.Resampling.LANCZOS)
            canvas.paste(image,(x+(430-image.width)//2,top+48+(724-image.height)//2))
        draw.text((x,top+784),f"{r['elapsedSeconds']:.1f} s · {r['status']}",font=font(21),fill='#50625c')
draw.text((40,2702),'A 检查历史歧义；B 检查同等内容下的格式差异；均不能替代普通聊天 Agent 与用户实验。',font=font(20),fill='#50625c')
canvas.save(out/'baseline-vs-intent.png')
focused=Image.new('RGB',(1920,1900),'#f4f1e9')
focused.paste(canvas.crop((0,0,1920,175)),(0,0))
focused.paste(canvas.crop((0,1015,1920,1855)),(0,175))
focused.paste(canvas.crop((0,1855,1920,2695)),(0,1015))
fd=ImageDraw.Draw(focused)
fd.text((40,1862),'同等有效内容普通文本 vs 标签编译；单次样本未显示明确视觉优势，不等于用户效率结论。',font=font(20),fill='#50625c')
focused.save(out/'matched-current-vs-intent.png')
print(json.dumps(summary['conditions'],ensure_ascii=False,indent=2))
