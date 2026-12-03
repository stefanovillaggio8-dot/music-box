#!/usr/bin/env python3
"""Original silent Music Box loops. Reference clips are not input assets.
Requires Pillow, numpy, ffmpeg. Usage: python tools/render-ste-canvas-6766.py
"""
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import math
import subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W,H,FPS=768,432,25
TAU=math.tau
XX,YY=np.meshgrid(np.linspace(0,1,W,dtype=np.float32),np.linspace(0,1,H,dtype=np.float32))
VIGN=(1-.50*np.minimum(1,((XX-.44)**2*1.25+(YY-.46)**2*1.55))).astype(np.float32)
OUT=Path(__file__).resolve().parents[1]/'immersive-loops'
RES=Image.Resampling.BICUBIC

def gradient(top,bottom):
    top=np.array(top,dtype=np.float32)
    bottom=np.array(bottom,dtype=np.float32)
    return Image.fromarray(np.uint8(np.broadcast_to((top[None,None,:]*(1-YY[:,:,None])+bottom[None,None,:]*YY[:,:,None]),(H,W,3))))
def layer(im):
    return ImageDraw.Draw(im,"RGBA")
def polygon(d,pts,fill):
    d.polygon([(round(x),round(y)) for x,y in pts],fill=fill)
def bloom(im,points):
    fx=Image.new("RGBA",im.size)
    d=ImageDraw.Draw(fx)
    for x,y,r,color in points:
        d.ellipse((x-r,y-r,x+r,y+r),fill=color)
    return Image.alpha_composite(im.convert("RGBA"),fx.filter(ImageFilter.GaussianBlur(23))).convert("RGB")
def grade(im,seed,mono=False):
    a=np.asarray(im).astype(np.float32)*(VIGN[:,:,None])
    rng=np.random.default_rng(seed)
    grain=rng.normal(0,1.05,(H,W,1)).astype(np.float32)
    # Grain held for four frames; no synthetic title or high-frequency flash.
    a+=grain
    if mono:
        a[1::4]*=.957
    return Image.fromarray(np.uint8(np.clip(a,0,255)))
def camera(im,z,dx,dy):
    cw,ch=W/z,H/z
    x=min(max(0,(W-cw)/2+dx),W-cw)
    y=min(max(0,(H-ch)/2+dy),H-ch)
    return im.transform((W,H),Image.Transform.EXTENT,(x,y,x+cw,y+ch),resample=RES)
def headlight(d,x,y,rx,ry,col):
    d.ellipse((x-rx,y-ry,x+rx,y+ry),fill=(*col,150))
    d.ellipse((x-rx*.63,y-ry*.59,x+rx*.63,y+ry*.59),fill=(*col,240))
def road(t,mono=False):
    mono_col=(220,221,214); amber=(242,161,82); col=mono_col if mono else amber
    vx,vy=368,184
    im=gradient((19,20,20),(6,7,9)) if mono else gradient((32,17,12),(12,11,17))
    d=layer(im)
    wall=(94,93,88,69) if mono else (132,71,35,75)
    polygon(d,[(0,0),(vx,vy),(0,389)],wall)
    polygon(d,[(W,0),(vx,vy),(W,397)],(*wall[:3],52))
    polygon(d,[(0,414),(vx,vy),(W,421),(W,H),(0,H)],(118,109,91,67))
    polygon(d,[(0,0),(W,0),(vx,vy)],(15,14,14,190))
    for k in range(7):
        a=(k+(t/TAU)*1.00)%7
        p=.08+.90*(a/7)**2
        y=vy+(343-vy)*p
        l=vx+(36-vx)*p;r=vx+(739-vx)*p
        for x in (l,r):d.line((x,y,x,vy-175*p),fill=(*wall[:3],80),width=max(1,int(3*p)))
        d.line((l+20,y,r-20,y),fill=(*wall[:3],43),width=1)
    lights=[]
    for k in range(8):
        a=(k+t/TAU)%8; p=.025+.92*(a/8)**2
        x=vx+(153-vx)*p;y=vy+(6-vy)*p
        r=2+15*p
        headlight(d,x,y,r*1.65,r*.27,col);lights.append((x,y,r*2.7,(*col,65)))
    for k in range(3):
        q=(k+t/TAU)%3/3
        y=vy+245*q*q; x=vx-(14*q); w=2+14*q
        d.line((x-w,y,x+w,y+4*q),fill=(*col,int(16+55*q)),width=max(1,int(4*q)))
    return bloom(im,lights)
def carshot(t,cut):
    if cut==1:
        im=road(t,True);d=layer(im)
        dx=5*math.sin(t)
        polygon(d,[(87+dx,333),(118+dx,276),(194+dx,241),(332+dx,250),(398+dx,281),(431+dx,343),(370+dx,377),(121+dx,376)],(70,73,71,255))
        polygon(d,[(133+dx,276),(207+dx,246),(315+dx,251),(354+dx,272),(264+dx,286)],(15,19,21,255))
        polygon(d,[(90+dx,327),(186+dx,308),(333+dx,310),(411+dx,330),(376+dx,354),(138+dx,355)],(123,124,118,175))
        polygon(d,[(127+dx,355),(366+dx,354),(360+dx,375),(141+dx,374)],(18,19,18,255))
        for x in (138+dx,369+dx):headlight(d,x,336,27,6,(236,240,226))
        return bloom(im,[(138+dx,338,36,(215,224,219,104)),(369+dx,338,36,(222,229,226,104))])
    im=road(t+.75,True);d=layer(im)
    if cut==0:
        polygon(d,[(0,0),(W,0),(W,36),(560,48),(408,39),(131,39),(36,91),(0,186)],(7,8,9,255))
        polygon(d,[(0,170),(53,149),(156,304),(323,328),(W,351),(W,H),(0,H)],(13,15,16,255))
        d.line((5,214,124,319,604,374),fill=(156,158,148,150),width=4)
        d.rounded_rectangle((123,109,301,174),radius=18,fill=(9,10,11,255),outline=(93,95,88,255),width=4)
        d.rounded_rectangle((136,117,289,166),radius=12,fill=(72,77,76,255))
        d.line((150,147,270,135),fill=(201,203,185,160),width=4)
        d.line((202,108,211,38),fill=(19,20,20,255),width=10)
        d.arc((104,302,285,463),175,350,fill=(102,103,92,190),width=7)
    else:
        polygon(d,[(0,0),(W,0),(W,H),(361,422),(179,335),(0,272)],(14,15,16,229))
        polygon(d,[(47,205),(218,158),(382,170),(439,202),(444,256),(382,319),(119,322),(28,284)],(63,65,66,253))
        polygon(d,[(59,214),(217,171),(381,181),(426,210),(425,251),(370,303),(121,306),(43,275)],(109,120,119,255))
        polygon(d,[(44,248),(337,207),(419,224),(389,273),(353,300),(78,292)],(30,40,44,235))
        d.line((65,263,350,223,399,233),fill=(211,209,187,190),width=4)
        d.line((8,349,252,381,558,432),fill=(153,151,143,156),width=4)
    return im
def threshold(t):
    im=gradient((29,27,23),(24,18,14));d=layer(im)
    d.rectangle((158,0,516,432),fill=(77,66,55,255))
    d.rectangle((174,0,498,391),fill=(211,203,172,255))
    shift=10*math.sin(t)
    rng=np.random.default_rng(16)
    points=[]
    for _ in range(34):
        x=float(rng.uniform(193,474))+shift;y=float(rng.uniform(23,357));r=float(rng.uniform(6,22))
        points.append((x,y,r,(93,110,62,43)))
    im=bloom(im,points);d=layer(im)
    for x in (164,509):d.line((x,0,x,432),fill=(33,23,17,255),width=22)
    d.line((193,359,486,359),fill=(137,114,86,255),width=8)
    d.line((188,373,496,373),fill=(49,28,21,215),width=10)
    polygon(d,[(0,432),(188,365),(488,365),(W,432)],(213,152,91,35))
    return bloom(im,[(304,331,130,(234,199,134,40))])
def curtain(t):
    im=gradient((63,87,98),(12,27,35));d=layer(im)
    d.rectangle((141,0,479,H),fill=(140,171,174,234))
    d.line((270,0,270,H),fill=(42,64,77,173),width=5)
    y=np.linspace(0,H,38)
    for k in range(37):
        x=151+k*8.6
        if k>30:x+=4*(k-30)
        sash=x+np.sin(y*.013+t+k*.19)*(5+k*.25)
        polygon(d,list(zip(sash,y))+list(zip((sash+6)[::-1],y[::-1])),(220,234,232,36+(k%4)*15))
    polygon(d,[(0,H),(153,337),(485,378),(W,H)],(12,21,30,229))
    return bloom(im,[(285,128,117,(218,235,226,76))])
def stage(t):
    im=gradient((23,13,16),(15,12,22));d=layer(im)
    lights=[]
    for k in range(5):
        cx=90+k*118; target=140+k*81+35*math.sin(t+k*.8)
        col=(252,194,123) if k%2 else (149,119,211)
        polygon(d,[(cx-7,37),(cx+7,37),(target+88,393),(target-53,393)],(*col,25))
        headlight(d,cx,37,8,4,col);lights.append((cx,38,19,(*col,105)))
    d.line((250,171,250,367),fill=(10,8,10,255),width=5)
    d.line((250,171,285,157),fill=(21,15,19,255),width=7)
    d.rounded_rectangle((279,150,300,163),radius=6,fill=(113,96,98,255))
    d.line((251,365,284,376),fill=(12,9,11,255),width=5)
    rng=np.random.default_rng(51)
    for k in range(70):
        x=rng.uniform(0,W);y=rng.uniform(361,426)
        alpha=int(49+25*math.sin(t+rng.uniform(0,TAU)))
        headlight(d,x,y,3,2,(min(255,alpha+89),alpha+52,alpha+63))
    return bloom(im,lights)
def direction(t):
    a=np.zeros((H,W,3),dtype=np.float32)
    stripes=[(27,25,24),(96,49,32),(211,67,25),(248,116,31),(246,149,67),(171,61,24),(62,48,38),(33,33,26),(18,26,27)]
    waves=YY+.033*np.sin(XX*9+t)+.021*np.sin(XX*24+1.2*YY*8-t)+.014*np.cos(XX*44+t)
    v=np.interp(waves,np.linspace(0,1,len(stripes)),range(len(stripes)))
    for c in range(3):a[:,:,c]=np.interp(v,range(len(stripes)),[x[c] for x in stripes])
    a+=np.sin(YY[:,:,None]*155+(XX[:,:,None]*9+t))*5
    im=Image.fromarray(np.uint8(np.clip(a,0,255)));d=layer(im)
    for k in range(22):
        y=75+k*10
        x=np.linspace(0,W,90)
        yy=y+(14-5*math.sin(k*.7))*np.sin(x*.012+t+k*.20)+5*np.sin(x*.037-t+k*.33)
        d.line(list(zip(x,yy)),fill=(251,221,129,57 if k%4 else 106),width=1 if k%3 else 2)
    d.ellipse((295,65,330,99),outline=(255,220,160,197),width=2)
    d.ellipse((300,70,325,94),fill=(244,110,71,158))
    return bloom(im,[(307,83,27,(246,141,52,80))])
def moth(t):
    im=gradient((63,59,48),(17,24,28));d=layer(im)
    im=bloom(im,[(300,188,153,(192,156,98,58))]);d=layer(im)
    x,y=318,213
    flap=.69+.28*math.cos(t)
    upper=[(0,0),(24,-53),(53,-87),(96,-98),(148,-84),(151,-63),(133,-34),(101,-5),(39,7)]
    lower=[(0,0),(29,10),(81,9),(103,26),(92,52),(63,70),(36,65),(12,26)]
    for sign in (-1,1):
        for lob,fc in [(upper,(218,198,150,220)),(lower,(171,154,121,230))]:
            pts=[(x+sign*a*flap,y+b+.045*a*math.sin(t)) for a,b in lob]
            polygon(d,pts,fc)
            d.line(pts+[pts[0]],fill=(109,99,75,210),width=2)
            for i,(ex,ey) in enumerate(pts[2:-2]):
                midx=x+(ex-x)*.47;midy=y+(ey-y)*.68+(12 if i%2 else -8)
                d.line([(x,y),(midx,midy),(ex,ey)],fill=(107,94,63,131),width=1)
        d.line([(x,y-9),(x+sign*16,y-36),(x+sign*23,y-38)],fill=(48,43,32,220),width=2)
    d.ellipse((x-4,y-15,x+5,y+32),fill=(59,53,43,255))
    return im
def sea(t):
    im=gradient((20,89,101),(8,36,52));d=layer(im)
    y0=207
    d.rectangle((0,y0,W,H),fill=(8,54,67,255))
    for k in range(36):
        dep=(k/35)**1.62;y=y0+dep*240
        x=np.linspace(0,W,76)
        wave=(2+13*dep)*(np.sin(x*.014+t*(1 if k%2 else -1)+k*.32)+.33*np.sin(x*.04-t+k*.18))
        d.line(list(zip(x,y+wave)),fill=(115,223,220,int(22+84*dep)),width=1+int(2*dep))
    d.line((0,y0,W,y0),fill=(166,226,210,137),width=1)
    return bloom(im,[(253,201,133,(89,221,195,40))])
def mountains(t):
    im=gradient((19,97,181),(121,193,236));d=layer(im)
    shift=10*math.sin(t)
    for poly,fill in [
        ([(0,258),(114,210),(225,246),(389,191),(483,228),(609,183),(768,243),(768,H),(0,H)],(47,103,147,215)),
        ([(0,323),(114,252),(201,271),(266,228),(322,231),(417,310),(482,286),(582,210),(632,229),(767,353),(767,H),(0,H)],(36,67,80,252)),
        ([(0,327),(111,255),(197,273),(267,229),(325,234),(363,265),(355,288),(303,269),(211,312),(103,295),(0,379)],(211,162,100,244)),
        ([(431,319),(482,289),(582,211),(633,229),(677,271),(665,295),(614,257),(574,262),(526,315),(488,320)],(208,220,215,235)),
        ([(0,386),(95,349),(227,350),(330,379),(414,371),(502,388),(655,349),(768,385),(768,H),(0,H)],(30,45,43,255))
    ]:polygon(d,[(x+shift*(.2+i*.07),y) for i,(x,y) in enumerate(poly)],fill)
    for k in range(11):
        x=110+20*k;d.line((x,370,x+9,351+(k%3)*7),fill=(242,190,126,37),width=1)
    return bloom(im,[(165,123,122,(143,219,251,48))])
def render(name,seconds,seed,fun):
    p=OUT/(name+'.mp4')
    cmd=['ffmpeg','-hide_banner','-loglevel','error','-y','-threads','1','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-framerate',str(FPS),'-i','-','-an','-threads','2','-c:v','libx264','-preset','fast','-crf','24','-pix_fmt','yuv420p','-movflags','+faststart',str(p)]
    proc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
    assert proc.stdin
    frames=round(seconds*FPS)
    for k in range(frames):
        t=k/frames*TAU
        if fun=='sintetico':
            cut=0 if k<37 or k>=123 else 1 if k<83 else 2
            im=carshot(t,cut)
            z=1.03+.03*(1-math.cos(t));im=camera(im,z,3*math.sin(t),2*math.cos(t))
            if min(abs(k-x) for x in (37,83,123))<2:
                im=Image.blend(im,im.transform(im.size,Image.Transform.AFFINE,(1,0,9,0,1,-2)),.32)
        elif fun=='tunnel':
            im=road(t,False)
        else:
            im=globals()[fun](t)
            im=camera(im,1.025+.015*(1-math.cos(t)),3*math.sin(t),2*math.cos(t))
        proc.stdin.write(grade(im,seed+k//4,fun=='sintetico').tobytes())
    proc.stdin.close()
    if proc.wait():raise RuntimeError('FFmpeg failed: '+name)
    return name,p.stat().st_size
JOBS=[
 ('sintetico-notturno',5.4,71,'sintetico'),
 ('non-e-mai-abbastanza',6,73,'threshold'),
 ('lost-on-you',6,75,'curtain'),
 ('favola-live',6,81,'stage'),
 ('una-direzione-giusta',6,85,'direction'),
 ('senza-armi',6,91,'moth'),
 ('alta-marea',6,94,'sea'),
 ('fix-you',6,99,'tunnel'),
 ('white-keys',6,102,'mountains'),
]
if __name__=='__main__':
    with ProcessPoolExecutor(max_workers=4) as pool:
        for fut in [pool.submit(render,*spec) for spec in JOBS]:print(*fut.result(),flush=True)
