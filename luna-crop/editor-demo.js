document.querySelectorAll('[data-en]').forEach(element => element.textContent = element.dataset.en);
const demo = document.querySelector('.demo');
const scene = document.querySelector('.scene');
const canvas = document.querySelector('.canvas');
const objects = document.querySelector('#objects');
const merge = document.querySelector('#merge');
const background = document.querySelector('#background');
const move = document.querySelector('#move');
const plant = document.querySelector('.plant');
const selectionBox = document.createElement('div');
selectionBox.className = 'selection-box';
selectionBox.hidden = true;
selectionBox.innerHTML = '<i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>';
demo.append(selectionBox);
const shop = document.querySelector('.shopify');
const drop = document.querySelector('.drop');
const ghost = document.querySelector('.ghost');
const cursor = document.querySelector('.cursor');
const status = document.querySelector('.status');
ghost.append(scene.querySelector('.product').cloneNode(true), plant.cloneNode(true));
const uploaded = document.createElement('div');
uploaded.className = 'uploaded-image';
uploaded.append(scene.querySelector('.product').cloneNode(true));
uploaded.hidden = true;
uploaded.style.display = 'none';
drop.append(uploaded);
const motion = matchMedia('(prefers-reduced-motion: reduce)');
let elapsed = 0;
let previous = null;
let frame = 0;
let visible = false;
function render(t) {
 const loaded = t >= 3;
 const selecting = t >= 7 && t < 10.7;
 const lifting = t >= 5.5 && t < 7;
 const clean = t >= 13;
 const transfer = t >= 16;
 const done = t >= 20;
 demo.classList.toggle('object-mode', selecting);
 demo.classList.toggle('selected', selecting);
 demo.classList.toggle('lifting', lifting);
 const shift = Math.min(1, Math.max(0, (t - 8) / 2));
 plant.style.transform = 'translateX(' + (-shift * 45) + '%)' + (selecting ? ' translateY(-.7vw)' : '');
 plant.style.display = t >= 10.7 ? 'none' : '';
 selectionBox.hidden = !selecting;
 if (selecting) {
  const selectionBounds = plant.getBoundingClientRect();
  selectionBox.style.left = selectionBounds.left + 'px';
  selectionBox.style.top = selectionBounds.top + 'px';
  selectionBox.style.width = selectionBounds.width + 'px';
  selectionBox.style.height = selectionBounds.height + 'px';
 }
 document.querySelector('.object-tools').hidden = !selecting;
 document.querySelector('.tools').hidden = selecting;
 demo.classList.toggle('cutout', clean);
 demo.classList.toggle('transfer', transfer);
 scene.hidden = !loaded;
 document.querySelector('.welcome').hidden = loaded;
 shop.hidden = !transfer;
 objects.textContent = lifting ? '⏳ AI ' + Math.floor((t - 5.5) / 1.5 * 100) + '%' : '🛸 Lift';
 merge.textContent = 'Merge';
 objects.classList.toggle('active', t >= 4 && t < 7);
 background.classList.toggle('active', t >= 11 && t < 13);
 background.textContent = t >= 11 && t < 13.5
  ? '⏳ Processing ' + Math.min(100, Math.floor((t - 11) / 2 * 100)) + '%'
  : '🧽 Remove Background';
 move.classList.toggle('active', t >= 15 && t < 20);
 uploaded.hidden = !done;
 uploaded.style.display = done ? 'block' : 'none';
 drop.querySelector('span').hidden = done;
 document.querySelector('.saved').hidden = !done;
 drop.classList.toggle('over', t >= 18 && !done);
 const importing = t < 3;
 const exporting = t >= 17 && !done;
 ghost.hidden = !importing && !exporting;
 ghost.classList.toggle('original', importing);
 ghost.querySelector('.plant').style.display = importing ? '' : 'none';
 cursor.hidden = done;
 cursor.classList.toggle('pressed', importing || exporting || lifting || t >= 8 && t < 10);
 let target = t < 4 ? canvas : t < 5 ? objects : t < 10 ? plant : t < 10.7 ? document.querySelector('#delete-object') : t < 15 ? background : move;
 const bounds = target.getBoundingClientRect();
 let x = bounds.left + bounds.width * .5;
 let y = bounds.top + bounds.height * .5;
 if (importing) {
  const progress = t / 3;
  x = x * progress + innerWidth * .9 * (1 - progress);
  y = y * progress + innerHeight * .12 * (1 - progress);
 }
 if (exporting) {
  const end = drop.getBoundingClientRect();
  const progress = (t - 17) / 3;
  x += (end.left + end.width / 2 - x) * progress;
  y += (end.top + end.height / 2 - y) * progress;
 }
 cursor.style.left = x + 'px';
 cursor.style.top = y + 'px';
 ghost.style.left = x - innerWidth * .12 + 'px';
 ghost.style.top = y - innerWidth * .13 + 'px';
 status.textContent = done ? '✓ Ready for Shopify' : transfer ? 'Drag into Shopify' : clean ? 'Transparent background · PNG' : t >= 11 ? 'Removing background…' : lifting ? '⏳ Lifting with AI…' : selecting ? 'Move the lifted object' : loaded ? 'Select Lift, then an object' : 'Drop an image';
}
function animate(now) {
 if (previous !== null) {
  const seconds = elapsed / 1000;
  const approaching = seconds < 5.5 || (seconds >= 10 && seconds < 11) || (seconds >= 13.5 && seconds < 17);
  elapsed = (elapsed + (now - previous) * (approaching ? 4 : 1)) % 20250;
 }
 previous = now;
 render(elapsed / 1000);
 frame = requestAnimationFrame(animate);
}
function playback() {
 cancelAnimationFrame(frame);
 previous = null;
 if (motion.matches) render(29);
 else if (visible && !document.hidden) frame = requestAnimationFrame(animate);
}
new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; playback(); }).observe(demo);
document.addEventListener('visibilitychange', playback);
motion.addEventListener('change', playback);
window.addEventListener('resize', () => render(motion.matches ? 29 : elapsed / 1000));
render(motion.matches ? 29 : 0);
