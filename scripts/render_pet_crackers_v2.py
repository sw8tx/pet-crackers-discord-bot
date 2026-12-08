#!/usr/bin/env python3
"""Pet Crackers 2026 red/white public banner family. Deterministic Pillow renderer."""
from __future__ import annotations
from pathlib import Path
import math
from PIL import Image, ImageDraw, ImageFont, ImageFilter

S=2
W,H=1200,480
OUTPUT=Path("/tmp/petcrackers-art")
OUTPUT.mkdir(parents=True,exist_ok=True)
FONT="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
def px(v): return int(round(v*S))
def rgba(r,g,b,a=255):return (r,g,b,a)
def rgb(name):
    return {"red":(219,18,31,255),"red2":(244,43,51,255),
    "shadow":(105,0,9,255),"cream":(255,251,249,255),"white":(255,255,255,255),
    "gold":(255,194,61,255),"light":(255,223,227,255)}[name]
def rect(d,bb,fill,r=0,outline=None,width=1):
    b=tuple(px(t) for t in bb)
    if r: d.rounded_rectangle(b,radius=px(r),fill=fill,outline=outline,width=px(width))
    else: d.rectangle(b,fill=fill,outline=outline,width=px(width))
def ell(d,bb,fill,outline=None,width=1):d.ellipse(tuple(px(t) for t in bb),fill=fill,outline=outline,width=px(width))
def line(d,coords,fill,width):d.line([(px(x),px(y)) for x,y in coords],fill=fill,width=px(width),joint="curve")
def poly(d,pts,fill):d.polygon([(px(x),px(y)) for x,y in pts],fill=fill)
def paw(d,cx,cy,size,fill):
    ell(d,(cx-size*.34,cy, cx+size*.34,cy+size*.39),fill)
    for dx,dy,k in [(-.36,-.30,.16),(-.12,-.49,.18),(.15,-.49,.18),(.38,-.3,.16)]:
        ell(d,(cx+dx*size-k*size/2,cy+dy*size-k*size/2,cx+dx*size+k*size/2,cy+dy*size+k*size/2),fill)
def circle(d,cx,cy,r,fill,outline=None,width=1):ell(d,(cx-r,cy-r,cx+r,cy+r),fill,outline,width)
def canvas():
    im=Image.new("RGBA",(px(W),px(H)),rgb("cream"));d=ImageDraw.Draw(im)
    # A fluid layered red-and-white frame, unlike a rectangular UI stripe.
    upper=[(x,75+14*math.cos(x/170)+6*math.sin(x/79)) for x in range(0,W+1,8)]
    poly(d,[(0,0),(W,0)]+list(reversed([(x,y+20) for x,y in upper])),rgb("red"))
    line(d,upper,rgb("white"),14)
    pink=[(x,432+11*math.sin(x/175)+5*math.cos(x/75)) for x in range(0,W+1,8)]
    poly(d,[(0,H),(W,H)]+list(reversed([(x,y-15) for x,y in pink])),rgb("red"))
    line(d,[(x,y-20) for x,y in pink],(255,174,185,255),22)
    line(d,pink,rgb("white"),12)
    faded=Image.new("RGBA",im.size,(0,0,0,0));fd=ImageDraw.Draw(faded)
    paw(fd,65,283,88,rgba(235,111,132,60))
    paw(fd,1090,190,88,rgba(235,111,132,56))
    paw(fd,525,410,67,rgba(235,111,132,40))
    im=Image.alpha_composite(im,faded)
    return im

def font(size):return ImageFont.truetype(FONT,px(size))
def fitted(label,max_w,max_h,initial=135,outline=9):
    for sz in range(initial,25,-1):
        f=font(sz);b=ImageDraw.Draw(Image.new('RGBA',(1,1))).textbbox((0,0),label,font=f,stroke_width=px(outline))
        if (b[2]-b[0])<=px(max_w) and (b[3]-b[1])<=px(max_h):return f
    return font(26)
def write(d,text,x,y,face,stroke=0,align="center",fill=None,outline=None):
    if fill is None:fill=rgb("white")
    if outline is None:outline=rgb("red")
    if stroke >= 7:
        d.text((px(x+3),px(y+5)),text,font=face,anchor="mm",align=align,
               fill=rgb("shadow"),stroke_width=px(stroke+2),stroke_fill=rgb("shadow"))
    d.text((px(x),px(y)),text,font=face,anchor="mm",align=align,fill=fill,stroke_width=px(stroke),stroke_fill=outline)
def logo(im):
    d=ImageDraw.Draw(im)
    # The brand crest is large and prominent, with white paws and thick outline.
    rect(d,(398,7,802,165),rgb("shadow"),r=50)
    rect(d,(401,3,799,158),rgb("white"),r=49)
    rect(d,(409,10,791,153),rgb("red"),r=45)
    rect(d,(414,13,786,148),rgba(243,37,48),r=43)
    # small dark-red base band and upper specular rim
    line(d,[(452,20),(750,20)],(255,121,125,255),4)
    paw(d,452,70,43,rgb("white"))
    paw(d,748,70,43,rgb("white"))
    write(d,"PET",600,54,font(61),2)
    write(d,"CRACKERS",600,119,font(54),2)

def box_icon(d):
    rect(d,(7,15,273,268),rgb("shadow"),35)
    rect(d,(10,8,268,255),rgb("red"),35)
    rect(d,(20,15,258,245),rgb("red2"),31)
    line(d,[(43,44),(184,27)],(255,149,154,255),9)
    line(d,[(22,210),(247,222)],(183,0,15,255),13)
def icon_image(name):
    im=Image.new("RGBA",(px(280),px(285)),(0,0,0,0));d=ImageDraw.Draw(im)
    kind={
      "welcome":"paw","rules":"book","warning":"warning","links":"link","creator":"camera",
      "codes":"ticket","giveaways":"gift","levels":"trophy","boosters":"star",
      "member-hub":"paw","support":"headset","applications":"clipboard",
      "suggestions":"bulb","game-status":"gamepad","server-health":"heartbeat",
      "server-safety":"shield","bug-reports":"bug","announcements":"megaphone",
      "profile":"profile","leaderboard":"trophy","playtest":"check",
      "icon-pack":"paw","general":"chat","media":"camera","updates":"gear",
    }.get(name,"paw")
    if kind in ("book","camera","gift","ticket","warning","link"):
      # Deliberately larger illustrated silhouettes, rather than tiny generic tiles.
      if kind=="book":
        rect(d,(32,35,252,239),rgb("shadow"),24)
        rect(d,(30,28,246,225),rgb("red"),24)
        rect(d,(35,33,240,219),rgb("red2"),23)
        rect(d,(41,207,230,254),(255,241,221,255),16,outline=rgb("shadow"),width=9)
        rect(d,(33,23,238,213),(232,27,42,255),24,outline=rgb("shadow"),width=7)
        line(d,[(52,41),(62,195)],(125,3,13,255),9)
        line(d,[(79,48),(179,36)],(255,118,123,255),12)
        paw(d,138,126,126,rgb("white"))
        poly(d,[(102,218),(133,218),(133,271),(117,253),(102,269)],rgb("red"))
        for x,y in [(205,34),(216,199)]:rect(d,(x,y,x+30,y+30),rgb("gold"),8)
      elif kind=="camera":
        box_icon(d)
        rect(d,(44,1,147,51),rgb("white"),12,outline=rgb("shadow"),width=7)
        circle(d,139,145,88,rgb("cream"),rgb("shadow"),9)
        circle(d,139,145,69,rgb("red"),rgb("shadow"),8)
        poly(d,[(116,104),(116,184),(186,144)],rgb("white"))
        line(d,[(96,99),(113,84)],(255,164,169,255),10)
        poly(d,[(223,18),(235,43),(263,51),(237,59),(222,84),(207,58),(183,48),(207,40)],rgb("gold"))
      elif kind=="gift":
        rect(d,(22,77,260,261),rgb("red"),20,outline=rgb("shadow"),width=11)
        rect(d,(16,69,265,118),rgb("red2"),16,outline=rgb("shadow"),width=9)
        rect(d,(108,70,146,253),rgb("white"),2)
        line(d,[(27,129),(249,129)],(255,157,157,255),10)
        ell(d,(40,20,137,103),rgb("red2"),rgb("shadow"),8)
        ell(d,(136,20,241,103),rgb("red2"),rgb("shadow"),8)
        rect(d,(117,57,155,108),rgb("red"),15,outline=rgb("shadow"),width=6)
        paw(d,86,180,69,rgb("white"))
      elif kind=="ticket":
        pts=[(21,51),(250,51),(257,99),(245,111),(257,128),(259,230),(21,230),(18,166),(35,149),(18,130)]
        poly(d,pts,rgb("shadow"))
        rect(d,(24,56,247,224),rgb("red"),22)
        rect(d,(33,64,237,214),rgb("red2"),19)
        line(d,[(69,71),(69,206)],rgb("white"),5)
        line(d,[(208,71),(208,206)],rgb("white"),5)
        paw(d,140,132,112,rgb("white"))
      elif kind=="warning":
        pts=[(140,12),(278,248),(4,248)]
        poly(d,pts,rgb("shadow"))
        poly(d,[(140,34),(258,234),(24,234)],rgb("white"))
        poly(d,[(140,53),(238,219),(45,219)],rgb("red2"))
        rect(d,(129,102,152,176),rgb("white"),11)
        circle(d,140,198,13,rgb("white"))
      elif kind=="link":
        for cx,cy,angle in [(98,155,-1),(186,119,1)]:
            # clean two interlocking chain pills
            r=(34,107,174,206) if angle==-1 else (118,66,259,166)
            rect(d,r,rgb("shadow"),48)
            rect(d,(r[0]+7,r[1]+7,r[2]-7,r[3]-7),rgb("red" if angle==-1 else "white"),42)
            rect(d,(r[0]+30,r[1]+30,r[2]-30,r[3]-30),rgb("cream"),20)
    else:
      box_icon(d)
      w=rgb("white")
      if kind=="paw":paw(d,140,139,145,w)
      elif kind=="trophy":
        rect(d,(100,54,180,167),w,14)
        ell(d,(67,59,126,146),None,w,13);ell(d,(156,59,214,146),None,w,13)
        rect(d,(128,155,154,204),w);rect(d,(77,195,206,222),w,12)
      elif kind=="star":
        pts=[]
        for i in range(10):
          a=-math.pi/2+i*math.pi/5;r=100 if i%2==0 else 47
          pts.append((140+r*math.cos(a),140+r*math.sin(a)))
        poly(d,pts,w)
      elif kind=="headset":
        d.arc(tuple(px(v) for v in (55,46,226,204)),180,360,fill=w,width=px(19))
        rect(d,(46,128,85,205),w,16);rect(d,(193,128,232,205),w,16)
        line(d,[(213,199),(192,222),(160,225)],w,12)
      elif kind=="clipboard":
        rect(d,(64,49,220,232),w,14)
        rect(d,(103,28,183,75),rgb("red"),10)
        for y in (110,149,187):line(d,[(94,y),(190,y)],rgb("red"),9)
      elif kind=="bulb":
        circle(d,140,111,69,w)
        rect(d,(110,164,172,212),w,10)
        rect(d,(116,220,165,233),w,7)
      elif kind=="gamepad":
        rect(d,(40,92,245,196),w,45)
        line(d,[(91,125),(91,172)],rgb("red"),11)
        line(d,[(68,149),(114,149)],rgb("red"),11)
        circle(d,187,136,12,rgb("red"));circle(d,215,164,12,rgb("red"))
      elif kind=="heartbeat":
        pts=[(38,142),(85,142),(104,104),(128,183),(154,74),(172,142),(245,142)]
        line(d,pts,w,15)
      elif kind=="shield":
        poly(d,[(140,25),(243,67),(232,165),(140,246),(48,165),(38,67)],w)
        poly(d,[(141,69),(194,89),(192,160),(141,210),(91,160),(87,89)],rgb("red"))
        line(d,[(113,142),(134,165),(181,114)],w,12)
      elif kind=="bug":
        circle(d,140,130,68,w)
        line(d,[(89,81),(64,44)],w,13);line(d,[(193,81),(218,44)],w,13)
        for y in (107,150,185):
          line(d,[(70,y-8),(31,y-25)],w,11)
          line(d,[(211,y-8),(249,y-25)],w,11)
        line(d,[(140,69),(140,195)],rgb("red"),6)
      elif kind=="megaphone":
        poly(d,[(64,114),(156,114),(229,57),(229,224),(156,167),(64,167)],w)
        poly(d,[(88,169),(133,169),(155,224),(106,224)],w)
      elif kind=="profile":
        circle(d,140,97,51,w);ell(d,(48,156,235,239),w)
      elif kind=="check":
        line(d,[(60,134),(116,197),(221,78)],w,27)
      elif kind=="chat":
        rect(d,(42,55,236,190),w,34)
        poly(d,[(80,172),(85,226),(140,184)],w)
        for x in (94,139,184):circle(d,x,130,11,rgb("red"))
      elif kind=="gear":
        circle(d,140,140,87,w)
        circle(d,140,140,42,rgb("red"))
    return im

titles={
"welcome":"WELCOME","rules":"RULES","warning":"WARNING","links":"OFFICIAL LINKS",
"creator":"CONTENT CREATOR","codes":"CODES","giveaways":"GIVEAWAYS",
"levels":"LEVEL PERKS","boosters":"BOOSTER PERKS","member-hub":"MEMBER HUB",
"support":"SUPPORT DESK","applications":"JOIN THE TEAM","suggestions":"YOUR IDEAS",
"game-status":"GAME STATUS","server-health":"SERVER HEALTH","server-safety":"SERVER SAFETY",
"bug-reports":"BUG REPORTS","announcements":"ANNOUNCEMENTS","profile":"MY PROFILE",
"leaderboard":"LEADERBOARD","playtest":"PLAYTESTER","icon-pack":"ICON PACK",
"general":"GENERAL CHAT","media":"MEDIA GALLERY","updates":"GAME UPDATES"}
def title(im,name):
    text=titles[name]
    d=ImageDraw.Draw(im)
    breaks={
       "creator":["CONTENT","CREATOR"],"announcements":["ANNOUNCE","MENTS"],
       "applications":["JOIN THE","TEAM"],"server-health":["SERVER","HEALTH"],
       "server-safety":["SERVER","SAFETY"],"official-links":["OFFICIAL","LINKS"],
       "bug-reports":["BUG","REPORTS"],"boosters":["BOOSTER","PERKS"],
       "game-status":["GAME","STATUS"],"member-hub":["MEMBER","HUB"],
       "general":["GENERAL","CHAT"],"media":["MEDIA","GALLERY"],
    }
    words=breaks.get(name,[text])
    if len(words)==1:
      f=fitted(text,720,192,initial=132)
      write(d,text,808,305,f,17)
    else:
      for i,w in enumerate(words):
        f=fitted(w,725,105,initial=92,outline=13)
        write(d,w,807,264+i*110,f,13)
def render(name):
    im=canvas();logo(im)
    icon=icon_image(name)
    icon=icon.rotate(0,expand=False,resample=Image.Resampling.BICUBIC)
    im.alpha_composite(icon,(px(75),px(177)))
    title(im,name)
    im=im.convert("RGB").resize((W,H),Image.Resampling.LANCZOS)
    output=OUTPUT/(name+".webp")
    im.save(output,format="WEBP",quality=88,method=6)
    return output
if __name__=="__main__":
    for name in titles:
      p=render(name)
      print(name,p.stat().st_size)
