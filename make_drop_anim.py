# Makes drop-anim.webp: the laser dot tracing a part, shown while a file is dragged over the page.
import math, sys
from PIL import Image, ImageDraw, ImageFilter
W, H, SS = 240, 150, 3            # output px, supersample
BG = (23, 37, 31)
N = 48                            # frames, 50 ms each = 2.4 s loop
# part outline: rounded rect with a round hole, traced as one path
def rrect(x0, y0, x1, y1, r, n=400):
    pts = []
    segs = [((x0 + r, y0), (x1 - r, y0)), None, ((x1, y0 + r), (x1, y1 - r)), None,
            ((x1 - r, y1), (x0 + r, y1)), None, ((x0, y1 - r), (x0, y0 + r)), None]
    corners = [(x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180)]
    for i in range(4):
        a, b = segs[2 * i]
        for t in range(40): pts.append((a[0] + (b[0] - a[0]) * t / 40, a[1] + (b[1] - a[1]) * t / 40))
        cx, cy, a0 = corners[i]
        for t in range(20):
            ang = math.radians(a0 + 90 * t / 20); pts.append((cx + r * math.cos(ang), cy + r * math.sin(ang)))
    pts.append(pts[0]); return pts
P = rrect(40, 30, 200, 120, 16)
L = [0.0]
for i in range(1, len(P)): L.append(L[-1] + math.dist(P[i - 1], P[i]))
T = L[-1]
def at(d):
    for i in range(1, len(L)):
        if L[i] >= d: t = (d - L[i - 1]) / ((L[i] - L[i - 1]) or 1); return (P[i-1][0] + (P[i][0]-P[i-1][0]) * t, P[i-1][1] + (P[i][1]-P[i-1][1]) * t)
    return P[-1]
def upto(d): return [p for p, l in zip(P, L) if l <= d] + [at(d)]
S = lambda pts: [(x * SS, y * SS) for x, y in pts]
frames = []
for f in range(N):
    d = T * f / N
    im = Image.new('RGB', (W * SS, H * SS), BG); dr = ImageDraw.Draw(im)
    # faint dashed outline of the part still to be cut
    for i in range(0, len(P) - 1, 2): dr.line(S([P[i], P[i + 1]]), fill=(88, 112, 101), width=SS)
    # kerf trail behind the beam
    tr = upto(d)
    if len(tr) > 1: dr.line(S(tr), fill=(255, 190, 170), width=2 * SS, joint='curve')
    # glow
    bx, by = at(d)
    glow = Image.new('RGB', im.size, (0, 0, 0)); gd = ImageDraw.Draw(glow)
    for rad, col in ((14, (232, 64, 42)), (7, (255, 90, 60))):
        gd.ellipse([(bx - rad) * SS, (by - rad) * SS, (bx + rad) * SS, (by + rad) * SS], fill=col)
    glow = glow.filter(ImageFilter.GaussianBlur(6 * SS))
    im = Image.fromarray(__import__('numpy').minimum(255, __import__('numpy').asarray(im, dtype='int16') + __import__('numpy').asarray(glow, dtype='int16')).astype('uint8'))
    dr = ImageDraw.Draw(im)
    dr.ellipse([(bx - 3) * SS, (by - 3) * SS, (bx + 3) * SS, (by + 3) * SS], fill=(255, 255, 255))
    frames.append(im.resize((W, H), Image.LANCZOS))
frames[0].save(sys.argv[1] if len(sys.argv) > 1 else 'drop-anim.webp', save_all=True, append_images=frames[1:], duration=50, loop=0, quality=80, method=6)
