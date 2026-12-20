"""Build index.html (the installable map) from JSCEP-Viewer.html, which stays untouched.

Run again after the diagram in JSCEP-Viewer.html changes:  python tools/build-index.py
Fails loudly if a piece of the viewer it patches has changed, instead of writing a broken page.
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
src = (ROOT / "JSCEP-Viewer.html").read_text(encoding="utf-8")

HEAD = """<meta name="theme-color" content="#001a33">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icons/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="icons/icon-192.png">
<style>
[hidden]{display:none!important}
#tools{position:fixed;top:10px;right:10px;z-index:3;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:calc(100vw - 20px)}
#tools .t{height:40px;padding:0 12px;border:0;border-radius:10px;background:#001a33;color:#fff;font:600 14px system-ui,Arial,sans-serif;display:inline-flex;align-items:center;gap:6px;text-decoration:none;cursor:pointer;box-shadow:0 1px 5px #0006}
#tools .t.lab{background:#ffb300;color:#001a33}
#tools .t[aria-pressed=true]{background:#7f00ff}
#tools .t:focus-visible{outline:3px solid #ffb300}
#toast{position:fixed;top:60px;right:10px;z-index:3;max-width:min(360px,calc(100vw - 20px));padding:10px 14px;border-radius:10px;background:#001a33;color:#fff;font:500 14px system-ui,sans-serif;opacity:0;transform:translateY(-8px);transition:.25s;pointer-events:none}
#toast.on{opacity:1;transform:none}
#map.flow path[fill="none"]{stroke-dasharray:42 26;animation:flow 1.6s linear infinite}
@keyframes flow{to{stroke-dashoffset:-68}}
#map.edit text{cursor:text}
#map.edit text:hover{fill:#c2185b}
#focus{fill:none;stroke:#ffb300;stroke-width:70;opacity:0;pointer-events:none}
#focus.on{animation:focus 1.6s ease .6s 2}
@keyframes focus{50%{opacity:.95}}
#te{position:fixed;z-index:4;padding:8px 10px;border:3px solid #ffb300;border-radius:10px;background:#fff;color:#000;font-family:Helvetica,Arial,sans-serif;resize:both;box-shadow:0 6px 24px #0005}
@media (prefers-reduced-motion:reduce){#map.flow path[fill="none"],#focus.on{animation:none}}
</style>
</head>"""

TOOLS = """<div id="tools">
<a class="t lab" href="lab.html" title="Run your own code step by step">&#9654; Dry Run Lab</a>
<button class="t" id="motion" aria-pressed="false" title="Animate the arrows">&#10024; Motion</button>
<button class="t" id="edit" aria-pressed="false" title="Tap any text to change it">&#9998; Edit</button>
<button class="t" id="save" hidden>&#10515; Save SVG</button>
<button class="t" id="undo" hidden>&#8634; Undo edits</button>
<button class="t" id="install" hidden>Install app</button>
</div>
<div id="toast" role="status" aria-live="polite"></div>
<div id="bar">"""

OLD_FIT = "const fit=v=>{const [a,b,w,h]=v.split(' ').map(Number),ih=innerHeight-BAR;s=Math.max(w/innerWidth,h/ih)*1.03;x=a+w/2-innerWidth*s/2;y=b+h/2-ih*s/2;paint()};"
# Flies to a section (eased, zoom on a log scale) and rings it once it arrives.
NEW_FIT = """let tween=0;
const ring=document.createElementNS('http://www.w3.org/2000/svg','rect');ring.id='focus';m.append(ring);
const calm=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const fit=(v,now)=>{const [a,b,w,h]=v.split(' ').map(Number),ih=innerHeight-BAR,ts=Math.max(w/innerWidth,h/ih)*1.03;
 cancelAnimationFrame(tween);
 if(w<W){ring.setAttribute('x',a);ring.setAttribute('y',b);ring.setAttribute('width',w);ring.setAttribute('height',h);ring.setAttribute('rx',160);ring.classList.remove('on');void ring.getBBox();ring.classList.add('on')}else ring.classList.remove('on');
 const place=(cx,cy)=>{x=cx-innerWidth*s/2;y=cy-ih*s/2;paint()};
 if(now||calm()){s=ts;return place(a+w/2,b+h/2)}
 const fs=s,fx=x+innerWidth*s/2,fy=y+ih*s/2,t0=performance.now(),D=800;
 const f=t=>{const k=Math.min((t-t0)/D,1),e=k<.5?4*k*k*k:1-(-2*k+2)**3/2;s=Math.exp(Math.log(fs)+(Math.log(ts)-Math.log(fs))*e);place(fx+(a+w/2-fx)*e,fy+(b+h/2-fy)*e);if(k<1)tween=requestAnimationFrame(f)};
 tween=requestAnimationFrame(f)};"""

PATCHES = [
    ("</head>", HEAD),
    ('<div id="bar">', TOOLS),
    (OLD_FIT, NEW_FIT),
    ("m.addEventListener('pointerdown',e=>{", "m.addEventListener('pointerdown',e=>{cancelAnimationFrame(tween);"),
    ("m.addEventListener('wheel',e=>{e.preventDefault();", "m.addEventListener('wheel',e=>{e.preventDefault();cancelAnimationFrame(tween);"),
    ("addEventListener('resize',paint);fit(go.value);", "addEventListener('resize',paint);{const q=location.hash.match(/section=(\\d+)/);if(q&&go.options[+q[1]])go.selectedIndex=+q[1]}fit(go.value,true);"),
    ("</script></body>", '</script>\n<script src="js/viewer-extras.js"></script>\n<script src="js/pwa.js"></script>\n</body>'),
]

out = src
for old, new in PATCHES:
    if out.count(old) != 1:
        sys.exit(f"build-index: expected exactly one {old[:60]!r} in JSCEP-Viewer.html, found {out.count(old)}")
    out = out.replace(old, new)

(ROOT / "index.html").write_text(out, encoding="utf-8")
print(f"index.html written ({len(out):,} bytes)")
