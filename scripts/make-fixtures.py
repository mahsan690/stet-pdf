"""Creates the sample PDFs: a clean digital letter, and the same letter as a slightly crooked, noisy scan."""
import io, random, subprocess, sys, os
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from PIL import Image, ImageDraw, ImageFilter
import numpy as np
W,H=A4
F='public/fonts/'
for n,f in dict(Pop='poppins-b',PopR='poppins-r',Mer='merriweather-r',MerB='merriweather-b',MerI='merriweather-i').items(): pdfmetrics.registerFont(TTFont(n,F+f+'.ttf'))
pdfmetrics.registerFontFamily('Mer',normal='Mer',bold='MerB',italic='MerI',boldItalic='MerB')
os.makedirs('public/samples',exist_ok=True)

def landscape(w=900,h=520):
    im=Image.new('RGB',(w,h)); px=np.zeros((h,w,3),float)
    for y in range(h):
        t=y/h; px[y,:]=[214-60*t,232-40*t,240-20*t]
    im=Image.fromarray(px.astype('uint8')); d=ImageDraw.Draw(im); rnd=random.Random(4)
    d.ellipse((640,70,740,170),fill=(250,214,120))
    for base,amp,col in [(260,70,(150,178,186)),(330,60,(104,142,140)),(410,46,(62,104,92))]:
        pts=[(0,h)]; y=base
        for x in range(0,w+30,30): y=base+amp*np.sin(x/140+base)+rnd.randint(-10,10); pts.append((x,y))
        d.polygon(pts+[(w,h)],fill=col)
    return im.filter(ImageFilter.GaussianBlur(.6))

def letter(path):
    c=canvas.Canvas(path,pagesize=A4); c.setTitle('Harbour Walk proposal'); c.setAuthor('Stet sample')
    c.setFillColorRGB(.09,.27,.33); c.rect(0,H-14,W,14,fill=1,stroke=0)
    c.setFont('Pop',27); c.drawString(56,H-88,'Harbour Walk Restoration')
    c.setFillColorRGB(.35,.42,.45); c.setFont('PopR',11); c.drawString(56,H-110,'Proposal for the Eastgate Residents Association')
    c.drawRightString(W-56,H-110,'14 October 2026')
    im=landscape(); b=io.BytesIO(); im.save(b,'JPEG',quality=92); b.seek(0)
    from reportlab.lib.utils import ImageReader
    c.drawImage(ImageReader(b),56,H-338,W-112,200)
    st=ParagraphStyle('b',fontName='Mer',fontSize=10.5,leading=18,textColor=(.1,.13,.15))
    y=H-366
    for t in ['The harbour path has carried walkers between the old customs house and the lighthouse for over ninety years. Last winter\'s storms broke the sea wall in <b>three places</b> and closed the northern half of the route.',
              'We propose to rebuild the wall in local stone, resurface 1.4 kilometres of path, and add seating at the two viewpoints. Work would begin in March and finish before the summer season opens.']:
        p=Paragraph(t,st); w,h=p.wrap(W-112,400); p.drawOn(c,56,y-h); y-=h+12
    y-=14; c.setFillColorRGB(.09,.27,.33); c.setFont('Pop',13); c.drawString(56,y,'Estimated cost'); y-=14
    rows=[('Item','Quantity','Amount'),('Sea wall repairs','3 sections','$48,200'),('Path resurfacing','1.4 km','$31,500'),('Benches and planting','8 units','$6,900'),('Total','','$86,600')]
    for i,r in enumerate(rows):
        y-=23
        if i in(0,4): c.setFillColorRGB(.92,.95,.95); c.rect(56,y-7,W-112,23,fill=1,stroke=0)
        c.setStrokeColorRGB(.8,.85,.86); c.setLineWidth(.6); c.line(56,y-7,W-56,y-7)
        c.setFillColorRGB(.1,.13,.15); c.setFont('Pop' if i in(0,4) else 'PopR',10)
        c.drawString(66,y,r[0]); c.drawString(300,y,r[1]); c.drawRightString(W-66,y,r[2])
    c.setFont('MerI',10); c.drawString(56,62,'Prepared by Nadia Karlsson, project lead'); c.showPage()
    c.setFillColorRGB(.09,.27,.33); c.setFont('Pop',18); c.drawString(56,H-80,'Schedule')
    y=H-116
    for m,t in [('March','Site set-up and survey of the sea wall'),('April','Stone repairs at the northern breach'),('May','Path resurfacing, benches and planting'),('June','Safety inspection and public opening')]:
        c.setFont('Pop',11); c.setFillColorRGB(.1,.13,.15); c.drawString(56,y,m); c.setFont('Mer',10.5); c.drawString(140,y,t); y-=26
    c.showPage(); c.save()

def scan_source(path):
    c=canvas.Canvas(path,pagesize=A4); c.setFillColorRGB(.08,.08,.1)
    c.setFont('Times-Bold',20); c.drawString(72,H-90,'Westbrook Property Management')
    c.setFont('Times-Roman',12); c.drawString(72,H-112,'18 Mill Lane, Westbrook'); c.line(72,H-122,W-72,H-122)
    c.drawString(72,H-160,'6 May 2026'); c.drawString(72,H-192,'Dear Mr. Okafor,')
    st=ParagraphStyle('b',fontName='Times-Roman',fontSize=12,leading=18); y=H-212
    for t in ['Thank you for renewing your lease for Flat 12, Mill Lane House. The new term begins on 1 June 2026 and runs for twelve months. The monthly rent will remain at $1,150, payable on the first day of each month.',
              'Please sign both copies of the enclosed agreement and return one to our office before 20 May. If anything needs to be corrected, call us and we will send you a revised copy.']:
        p=Paragraph(t,st); w,h=p.wrap(W-144,400); p.drawOn(c,72,y-h); y-=h+12
    for a,b in [('Tenant','Samuel Okafor'),('Property','Flat 12, Mill Lane House'),('Deposit held','$1,725')]:
        y-=24; c.rect(72,y-8,130,24); c.rect(202,y-8,250,24); c.setFont('Times-Bold',12); c.drawString(80,y,a); c.setFont('Times-Roman',12); c.drawString(210,y,b)
    y-=50; c.drawString(72,y,'Yours sincerely,'); c.drawString(72,y-54,'Helen Marsh'); c.drawString(72,y-70,'Lettings Manager'); c.showPage(); c.save()

def scan(src,out,dpi=200,angle=.5):
    subprocess.run(['pdftoppm','-r',str(dpi),'-png','-singlefile',src,'/tmp/scan'],check=True)
    im=Image.open('/tmp/scan.png').convert('RGB').rotate(angle,resample=Image.BICUBIC,fillcolor=(255,255,255)).filter(ImageFilter.GaussianBlur(.55))
    a=np.asarray(im).astype(float); h,w,_=a.shape; rng=np.random.default_rng(2)
    yy,xx=np.mgrid[0:h,0:w]; shade=1-.05*(xx/w)-.03*(yy/h)
    paper=np.array([250,247,238])/255; a=a*paper*shade[...,None]+rng.normal(0,2.4,(h,w,1))
    im=Image.fromarray(a.clip(0,255).astype('uint8')); b=io.BytesIO(); im.save(b,'JPEG',quality=82)
    c=canvas.Canvas(out,pagesize=A4); from reportlab.lib.utils import ImageReader; b.seek(0); c.drawImage(ImageReader(b),0,0,W,H); c.setTitle('Lease renewal scan'); c.showPage(); c.save(); im.save('/tmp/scan.jpg',quality=82,dpi=(dpi,dpi))

letter('public/samples/proposal.pdf'); scan_source('/tmp/src.pdf'); scan('/tmp/src.pdf','public/samples/scanned-letter.pdf')
subprocess.run(['tesseract','/tmp/scan.jpg','tests/fixtures/ocr-layer','--dpi','200','pdf'],check=True)
for n in ('proposal','scanned-letter'):
    subprocess.run(['pdftoppm','-r','90','-png','-singlefile',f'public/samples/{n}.pdf','/tmp/th'],check=True)
    Image.open('/tmp/th.png').convert('RGB').resize((264,374),Image.LANCZOS).save(f'public/samples/{n}.webp',quality=84)
