// Inline palette + font into core.js, then (if template exists) inline core into the page.
const fs = require('fs'), path = require('path');
const dir = __dirname, sp = dir;
const aci = fs.readFileSync(path.join(sp, 'aci.txt'), 'utf8').trim().split(/\s+/).pop();
const font = fs.readFileSync(path.join(sp, 'futural.json'), 'utf8').trim();
let core = fs.readFileSync(path.join(dir, 'core.js'), 'utf8').replace('__ACI__', aci).replace('__FONT__', font);
fs.writeFileSync(path.join(dir, 'core.built.js'), core);
const tpl = path.join(dir, 'page.html');
if (fs.existsSync(tpl)) {
  const anim = 'data:image/webp;base64,' + fs.readFileSync(path.join(dir, 'drop-anim.webp')).toString('base64'); // made by make_drop_anim.py
  const html = fs.readFileSync(tpl, 'utf8').replace('/*__CORE__*/', () => core).replace('__DROPANIM__', anim);
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  console.log('index.html', html.length, 'bytes');
}
console.log('core.built.js', core.length, 'bytes');
