#!/usr/bin/env python3
"""Deterministically render Pet Crackers' second transparent emoji pack.
No external images, requests, credentials, or destructive operations.
"""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
import hashlib, json, math

S=4
OUT=Path(__file__).resolve().parents[1]/'assets/emotes/pet-crackers-icons-2'
OUT.mkdir(parents=True,exist_ok=True)
NAMES=['pc_verified','pc_roblox_plus','pc_code','pc_yes','pc_no','pc_maybe','pc_gold_signet','pc_crown_band','pc_idle_pet','pc_dev_console']
BORDER='#6e203c'; CREAM='#fff3e1'; WHITE='#fffaf1'
def a(v): return int(v*S)
def box(v): return tuple(a(x) for x in v)
def draw_layer(canvas, maker):
 return maker(ImageDraw.Draw(canvas))
def line(d,xy,fill=BORDER,width=3,joint='curve'): d.line([tuple(a(v) for v in p) for p in xy],fill=fill,width=a(width),joint=joint)
def ell(d,coords,fill,outline=BORDER,width=3): d.ellipse(box(coords),fill=fill,outline=outline,width=a(width) if outline else 0)
def rr(d,coords,r,fill,outline=BORDER,width=3): d.rounded_rectangle(box(coords),radius=a(r),fill=fill,outline=outline,width=a(width) if outline else 0)
def poly(d,coords,fill,outline=BORDER,width=3):
 points=[tuple(a(v) for v in p) for p in coords];d.polygon(points,fill=fill)
 if outline:d.line(points+[points[0]],fill=outline,width=a(width),joint='curve')
def shine(d,x=37,y=23,w=31,h=13): ell(d,(x,y,x+w,y+h),'#ffffff',None)
def spark(d,x,y,sz=9,col='#ffd74e'):
 poly(d,[(x,y-sz),(x+sz*.38,y-sz*.36),(x+sz,y),(x+sz*.38,y+sz*.36),(x,y+sz),(x-sz*.38,y+sz*.36),(x-sz,y),(x-sz*.38,y-sz*.36)],col,'#c45a63',2)
def thick_check(d,pts):
 line(d,pts,BORDER,14);line(d,pts,CREAM,9)
def icon_canvas(): return Image.new('RGBA',(128*S,128*S),(0,0,0,0))
def finish(im,name):
 im=im.resize((128,128),Image.Resampling.LANCZOS)
 p=OUT/(name+'.webp');im.save(p,'WEBP',quality=78,method=6,exact=True)
 b=p.read_bytes();return dict(name=name,file=p.name,sha256=hashlib.sha256(b).hexdigest(),bytes=len(b))
def render(name):
 im=icon_canvas();d=ImageDraw.Draw(im)
 if name=='pc_verified':
  # Puffy scalloped seal: no official-platform impersonation implied.
  for i in range(12):
   t=i*math.tau/12
   x,y=64+37*math.cos(t),64+37*math.sin(t)
   ell(d,(x-15,y-15,x+15,y+15),'#109bda')
  ell(d,(21,21,107,107),'#0a86d8');ell(d,(28,28,100,100),'#23bbf4',CREAM,4)
  ell(d,(34,32,66,45),'#9ceefe',None)
  thick_check(d,[(42,64),(57,78),(88,46)])
  spark(d,104,30,11);spark(d,29,100,7,'#ffb93d')
 elif name=='pc_roblox_plus':
  rr(d,(24,29,108,109),17,'#ffe7e8')
  poly(d,[(25,27),(97,18),(109,87),(35,103)],'#eb4568')
  poly(d,[(29,31),(94,24),(103,84),(38,96)],'#ff627b',CREAM,2)
  rr(d,(52,35,77,91),6,CREAM,'#ab3450',2);rr(d,(36,51,92,76),6,CREAM,'#ab3450',2)
  spark(d,104,18,8,'#ffd04c')
 elif name in ['pc_yes','pc_no','pc_maybe']:
  base={'pc_yes':'#16b95a','pc_no':'#f23e69','pc_maybe':'#ffb71b'}[name]
  inner={'pc_yes':'#24d26a','pc_no':'#ff617f','pc_maybe':'#ffd444'}[name]
  ell(d,(16,16,112,112),base);ell(d,(22,22,106,106),inner,CREAM,4)
  ell(d,(31,28,66,40),'#ffffff',None)
  if name=='pc_yes':thick_check(d,[(39,65),(56,82),(90,45)])
  if name=='pc_no':
   line(d,[(42,42),(86,86)],BORDER,17);line(d,[(86,42),(42,86)],BORDER,17)
   line(d,[(42,42),(86,86)],CREAM,11);line(d,[(86,42),(42,86)],CREAM,11)
  if name=='pc_maybe':
   try: font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',a(69))
   except OSError:font=ImageFont.load_default(size=a(69))
   d.text((a(42),a(23)),'?',font=font,fill=CREAM,stroke_width=a(3),stroke_fill=BORDER)
 elif name in ['pc_code','pc_dev_console']:
  rr(d,(12,24,116,104),17,'#a13bc8');rr(d,(19,30,109,98),12,'#62318f',CREAM,3)
  rr(d,(22,33,106,51),8,'#c483e9',None)
  for cx,col in [(35,'#f95975'),(50,'#ffd04b'),(65,'#57df81')]:ell(d,(cx-5,36,cx+5,46),col,'#8e3b73',2)
  rr(d,(24,53,104,94),9,'#3b246a',None)
  if name=='pc_code':
   line(d,[(48,62),(38,73),(48,83)],'#58e767',8)
   line(d,[(80,62),(90,73),(80,83)],'#58e767',8)
   line(d,[(71,59),(58,87)],'#58e767',7)
  else:
   line(d,[(44,64),(57,73),(44,82)],'#58e767',8)
   line(d,[(64,83),(80,83)],'#58e767',8)
   ell(d,(83,77,113,107),'#e1b5f6',CREAM,2);ell(d,(94,88,102,96),'#603181',None)
 elif name in ['pc_gold_signet','pc_crown_band']:
  ell(d,(31,42,99,114),'#ffb716');ell(d,(39,50,91,107),'#ffdb54',CREAM,3)
  ell(d,(50,68,82,102),(0,0,0,0),BORDER,4)
  ell(d,(56,74,76,97),(0,0,0,0),CREAM,3)
  if name=='pc_gold_signet':
   poly(d,[(64,15),(91,42),(80,64),(49,64),(37,42)],'#2bd8ef',CREAM,4)
   poly(d,[(64,19),(84,42),(64,59),(44,42)],'#20b7ef','#057abb',2)
   poly(d,[(64,19),(64,59),(44,42)],'#70efff',None)
   spark(d,106,31,9)
  else:
   poly(d,[(39,31),(51,18),(64,30),(78,16),(91,32),(98,48),(78,59),(50,59),(30,49)],'#ffbf38',CREAM,3)
   spark(d,64,39,19,'#ea7fee');spark(d,24,69,9,'#e69cf4');spark(d,104,77,8,'#e69cf4')
 elif name=='pc_idle_pet':
  ell(d,(24,20,53,54),'#ffc36d');ell(d,(75,20,104,54),'#ffc36d')
  ell(d,(30,26,47,45),'#ff91ae',CREAM,2);ell(d,(82,26,98,45),'#ff91ae',CREAM,2)
  rr(d,(18,38,110,108),24,'#ed9f37');rr(d,(24,42,104,104),20,'#ffc15a',CREAM,3)
  for x,y in [(38,53),(54,48),(87,55),(45,92),(90,87)]:ell(d,(x-2,y-2,x+2,y+2),'#db823c',None)
  d.arc(box((36,63,53,74)),5,170,fill=BORDER,width=a(3));d.arc(box((75,63,91,74)),5,170,fill=BORDER,width=a(3))
  line(d,[(57,80),(64,84),(71,80)],BORDER,3)
  ell(d,(29,78,43,86),'#ff8b99',None);ell(d,(87,78,100,86),'#ff8b99',None)
  ell(d,(31,91,54,112),'#ffce80',CREAM,2);ell(d,(74,91,97,112),'#ffce80',CREAM,2)
  try:font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',a(20))
  except OSError:font=ImageFont.load_default(size=a(20))
  d.text((a(96),a(12)),'z',font=font,fill='#d9a1f3',stroke_width=a(1),stroke_fill=BORDER)
 return finish(im,name)

if __name__=='__main__':
 entries=[render(n) for n in NAMES]
 (Path(__file__).resolve().parents[1]/'bot/emoji-expansion-manifest.json').write_text(json.dumps({'schema':1,'version':'pet-crackers-icons-2','emojis':entries},indent=2)+'\n')
 print(json.dumps({'count':len(entries),'bytes':sum(x['bytes'] for x in entries)}))
