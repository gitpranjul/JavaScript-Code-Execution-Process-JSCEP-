/* JSCEP map extras: flowing-arrow motion, editing the diagram's text, saving the edited SVG. */
(() => {
'use strict';
const m = document.getElementById('map');
const $ = id => document.getElementById(id);
const FULL_VIEW = document.getElementById('go').options[0].value; // "Full map" holds the whole diagram's box

// ---- status line
const toast = $('toast');
let toastTimer = 0;
const say = msg => {
  toast.textContent = msg;
  toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('on'), 2800);
};

// ---- motion: connectors become flowing dashes
const motionBtn = $('motion'), MOTION_KEY = 'jscep-motion';
const setMotion = on => {
  m.classList.toggle('flow', on);
  motionBtn.setAttribute('aria-pressed', String(on));
  localStorage.setItem(MOTION_KEY, on ? '1' : '');
};
motionBtn.onclick = () => {
  const on = !m.classList.contains('flow');
  setMotion(on);
  say(on ? 'Motion on: the arrows show which way data flows' : 'Motion off');
};
setMotion(localStorage.getItem(MOTION_KEY) === '1' && !matchMedia('(prefers-reduced-motion: reduce)').matches);

// ---- text editing; edits are kept per <text> element, by its position in the document
const EDITS_KEY = 'jscep-text-edits-v1';
const texts = [...m.querySelectorAll('text')];
const linesOf = t => {
  const spans = t.querySelectorAll('tspan');
  return spans.length ? [...spans].map(n => n.textContent) : [t.textContent];
};
// Lines map onto the existing tspans (they carry the positions); extra lines join the last one.
const setLines = (t, lines) => {
  const spans = [...t.querySelectorAll('tspan')];
  if (!spans.length) { t.textContent = lines.join(' '); return; }
  spans.forEach((n, i) => { n.textContent = i < spans.length - 1 ? (lines[i] ?? '') : lines.slice(i).join(' '); });
};

let edits = {};
try { edits = JSON.parse(localStorage.getItem(EDITS_KEY)) || {}; } catch { edits = {}; }
for (const [i, v] of Object.entries(edits)) if (texts[i]) setLines(texts[i], v.split('\n'));

const editBtn = $('edit'), saveBtn = $('save'), undoBtn = $('undo');
let box = null, down = null;

const setEdit = on => {
  m.classList.toggle('edit', on);
  editBtn.setAttribute('aria-pressed', String(on));
  saveBtn.hidden = undoBtn.hidden = !on;
};
editBtn.onclick = () => {
  const on = !m.classList.contains('edit');
  if (!on) close(true);
  setEdit(on);
  if (on) say('Edit mode: tap any text in the map to change it');
};

// A tap (not a drag) on a text opens the editor; the viewer's own handlers still pan and zoom.
m.addEventListener('pointerdown', e => {
  if (box) close(true);
  down = { t: e.target.closest ? e.target.closest('text') : null, x: e.clientX, y: e.clientY };
}, true);
m.addEventListener('pointerup', e => {
  if (!down || !m.classList.contains('edit')) return;
  const { t, x, y } = down;
  down = null;
  if (t && Math.hypot(e.clientX - x, e.clientY - y) < 6) open(t);
});

function open(t) {
  const r = t.getBoundingClientRect(), lines = linesOf(t);
  box = document.createElement('textarea');
  box.id = 'te';
  box.value = lines.join('\n');
  box.rows = lines.length;
  box.setAttribute('aria-label', 'Edit diagram text. Enter saves, Shift+Enter adds a line, Escape cancels');
  const size = Math.max(14, Math.min(28, (r.height / lines.length) * 0.8));
  Object.assign(box.style, {
    left: `${Math.min(Math.max(8, r.left), innerWidth - 220)}px`,
    top: `${Math.min(Math.max(8, r.top), innerHeight - 140)}px`,
    width: `${Math.min(innerWidth - 16, Math.max(200, r.width + 24))}px`,
    fontSize: `${size}px`,
  });
  box.target = t;
  document.body.append(box);
  box.focus();
  box.select();
  box.addEventListener('keydown', e => {
    e.stopPropagation(); // keep arrow keys from panning the map
    if (e.key === 'Escape') { e.preventDefault(); close(false); }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); close(true); }
  });
  box.addEventListener('blur', () => close(true));
}

function close(keep) {
  if (!box) return;
  const b = box;
  box = null; // first, because removing the box fires blur again
  const t = b.target, before = linesOf(t).join('\n');
  if (keep && b.value !== before) {
    setLines(t, b.value.split('\n'));
    edits[texts.indexOf(t)] = linesOf(t).join('\n');
    localStorage.setItem(EDITS_KEY, JSON.stringify(edits));
    say('Saved in this browser. Use "Save SVG" to keep a file.');
  }
  b.remove();
}

undoBtn.onclick = () => {
  if (!Object.keys(edits).length) return say('There are no edits to undo');
  if (!confirm('Undo all your text edits and go back to the original diagram?')) return;
  localStorage.removeItem(EDITS_KEY);
  location.reload();
};

saveBtn.onclick = () => {
  close(true);
  const svg = m.cloneNode(true);
  svg.removeAttribute('style');
  svg.removeAttribute('class');
  svg.setAttribute('viewBox', FULL_VIEW);
  svg.querySelector('#focus')?.remove();
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'JSCEP-edited.svg';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  say('Downloading JSCEP-edited.svg');
};
})();
