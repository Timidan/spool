'use strict';
// One line is used everywhere in Spool. At rest it is a thread; with a voice in it, it is the sound.
window.spoolThread = (() => {
  // Loudness between 0 and 1 at a position between 0 and 1.
  const sample = (levels,at) => {
    const x = Math.max(0,Math.min(1,at))*(levels.length-1), i = Math.floor(x);
    return levels[i] + ((levels[i+1] ?? levels[i])-levels[i])*(x-i);
  };
  // The loudness over a stretch: its mean when many values fall inside, otherwise the value at its middle.
  const stretch = (levels,a,b) => {
    const i = Math.max(0,Math.floor(a*levels.length)), j = Math.min(levels.length,Math.ceil(b*levels.length));
    if (j-i < 3) return sample(levels,(a+b)/2);
    let sum = 0;
    for (let k = i; k < j; k++) sum += levels[k];
    return sum/(j-i);
  };
  // A waveform as one continuous line. `color` may change along it, `from`..`to` picks part of the levels.
  function wave(ctx, levels, {x,y,w,h,color,line = 2.6,pitch = 5,from = 0,to = 1,swell = 1,alpha}) {
    const n = Math.max(2,Math.round(w/pitch)), step = w/n;
    const paint = typeof color === 'function' ? color : () => color;
    const fade = typeof alpha === 'function' ? alpha : () => alpha ?? 1;
    const lift = typeof swell === 'function' ? swell : () => swell;
    ctx.lineWidth = line; ctx.lineCap = ctx.lineJoin = 'round';
    let px = x, py = y, shade, dim;
    ctx.beginPath(); ctx.moveTo(px,py);
    for (let i = 0; i <= n; i++) {
      const at = Math.min(1,(i+.5)/n), end = i === n;
      const level = end ? 0 : stretch(levels,from+(to-from)*i/n,from+(to-from)*(i+1)/n);
      const nx = end ? x+w : x+(i+.5)*step, ny = y+(i%2 ? 1 : -1)*level*h/2*lift(at);
      const next = paint(at), soft = fade(at);
      if (next !== shade || soft !== dim) {
        if (i) { ctx.stroke(); ctx.beginPath(); ctx.moveTo(px,py); }
        ctx.strokeStyle = shade = next; ctx.globalAlpha = dim = soft;
      }
      const mid = (px+nx)/2;
      ctx.bezierCurveTo(mid,py,mid,ny,nx,ny);
      px = nx; py = ny;
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // A note at rest is its thread wound round a middle, with its own loudness on it; longer notes have more turns.
  // With `to`, `k` unwinds it from the loose end into a straight length there.
  const turnsOf = duration => 1.3+Math.min(90,duration)/90*2.7;
  function wind(ctx, levels, {x,y,r,turns,gap = 9,amp = 5,line = 2.6,pitch = 4.8,color,alpha,k = 0,to}) {
    const long = Math.PI*2*turns*(r+gap*turns/2), n = Math.max(12,Math.round((to ? long+(to.w-long)*k : long)/pitch));
    const paint = typeof color === 'function' ? color : () => color, fade = typeof alpha === 'function' ? alpha : () => alpha ?? 1;
    ctx.lineWidth = line; ctx.lineCap = ctx.lineJoin = 'round';
    let px, py, mx, my, shade, dim;
    for (let i = 0; i <= n; i++) {
      const s = i/n, level = stretch(levels,Math.max(0,s-.5/n),Math.min(1,s+.5/n)), side = i === 0 || i === n ? 0 : i%2 ? 1 : -1;
      const a = Math.PI*(2*turns*(s-1)-.35), R = r+gap*turns*s+side*level*amp;
      let X = x+Math.cos(a)*R, Y = y+Math.sin(a)*R;
      if (to) { const go = ease(k*1.7-(1-s)*.7); X += (to.x+to.w*s-X)*go; Y += (to.y+side*level*to.h/2-Y)*go; }
      const next = paint(s), soft = fade(s), nx = i ? (px+X)/2 : X, ny = i ? (py+Y)/2 : Y;
      if (next !== shade || soft !== dim) {
        if (i) ctx.stroke();
        ctx.beginPath(); ctx.moveTo(mx ?? X,my ?? Y); ctx.strokeStyle = shade = next; ctx.globalAlpha = dim = soft;
      }
      if (i) ctx.quadraticCurveTo(px,py,nx,ny);
      px = X; py = Y; mx = nx; my = ny;
    }
    ctx.lineTo(px,py); ctx.stroke(); ctx.globalAlpha = 1;
  }
  // A smooth line through the given points (centripetal Catmull-Rom, so tight turns never kink),
  // returned as evenly spaced points with their directions.
  function path(through, spacing = 5) {
    const raw = [], mirror = (a,b) => [2*a[0]-b[0],2*a[1]-b[1]];
    const q = [mirror(through[0],through[1]),...through,mirror(through.at(-1),through.at(-2))];
    const knot = (t,a,b) => t+Math.max(1e-4,Math.hypot(b[0]-a[0],b[1]-a[1])**.5);
    const lerp = (a,b,ta,tb,t) => { const k = (t-ta)/(tb-ta); return [a[0]+(b[0]-a[0])*k,a[1]+(b[1]-a[1])*k]; };
    for (let i = 1; i < q.length-2; i++) {
      const [a,b,c,d] = q.slice(i-1,i+3), t0 = 0, t1 = knot(t0,a,b), t2 = knot(t1,b,c), t3 = knot(t2,c,d);
      for (let j = raw.length ? 1 : 0; j <= 40; j++) {
        const t = t1+(t2-t1)*j/40, m = lerp(a,b,t0,t1,t), n = lerp(b,c,t1,t2,t), o = lerp(c,d,t2,t3,t);
        raw.push(lerp(lerp(m,n,t0,t2,t),lerp(n,o,t1,t3,t),t1,t2,t));
      }
    }
    const run = [0];
    for (let i = 1; i < raw.length; i++) run.push(run[i-1]+Math.hypot(raw[i][0]-raw[i-1][0],raw[i][1]-raw[i-1][1]));
    const length = run.at(-1), count = Math.max(2,Math.round(length/spacing)), out = [];
    for (let i = 0, j = 0; i <= count; i++) {
      const at = length*i/count;
      while (j < run.length-2 && run[j+1] < at) j++;
      const k = (at-run[j])/(run[j+1]-run[j] || 1);
      out.push([raw[j][0]+(raw[j+1][0]-raw[j][0])*k, raw[j][1]+(raw[j+1][1]-raw[j][1])*k]);
    }
    return {length, points:out.map((p,i) => {
      const a = out[Math.max(0,i-1)], b = out[Math.min(count,i+1)], l = Math.hypot(b[0]-a[0],b[1]-a[1]) || 1;
      return [p[0],p[1],-(b[1]-a[1])/l,(b[0]-a[0])/l];
    })};
  }
  // Draw a path up to `shown`. `offset(s)` pushes the line sideways, `color(s)` can change along it.
  function rope(ctx, {points}, {shown = 1, line = 4.5, color, offset = () => 0}) {
    const last = Math.floor((points.length-1)*shown);
    if (last < 1) return;
    const paint = typeof color === 'function' ? color : () => color;
    ctx.lineWidth = line; ctx.lineCap = ctx.lineJoin = 'round';
    let shade;
    for (let i = 0; i <= last; i++) {
      const s = i/(points.length-1), [x,y,nx,ny] = points[i], o = offset(s), next = paint(s);
      if (next !== shade) {
        if (shade) { ctx.lineTo(x+nx*o,y+ny*o); ctx.stroke(); }
        ctx.beginPath(); ctx.strokeStyle = shade = next;
        ctx.moveTo(x+nx*o,y+ny*o);
      } else ctx.lineTo(x+nx*o,y+ny*o);
    }
    ctx.stroke();
  }
  // Match a canvas to its box and clear it. Returns a context that draws in page pixels.
  function fresh(canvas) {
    const scale = Math.min(devicePixelRatio,2), w = canvas.clientWidth, h = canvas.clientHeight;
    const W = Math.round(w*scale), H = Math.round(h*scale), ctx = canvas.getContext('2d');
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    ctx.setTransform(scale,0,0,scale,0,0);
    ctx.clearRect(0,0,w,h);
    return ctx;
  }
  const ease = t => t < 0 ? 0 : t > 1 ? 1 : t*t*(3-2*t);
  const out = t => t < 0 ? 0 : t > 1 ? 1 : 1-(1-t)**3;
  // Points around a circle, for a loop of thread. Angles are in turns; negative turns go the other way.
  const ring = (x,y,r,from,turns,grow = 0) => {
    const count = Math.round(Math.abs(turns)*12);
    return Array.from({length:count+1},(_,i) => {
      const a = (from+turns*i/count)*Math.PI*2, R = r+grow*i/count;
      return [x+Math.cos(a)*R,y+Math.sin(a)*R];
    });
  };
  // The thread that runs from the scarf to a round button and winds around it. Used by the recorder, where the
  // microphone level travels along it, and by the player, where the episode's own loudness does.
  // With `low` the button sits under the scarf, and the thread drops to it through the grass. `extra` draws on the same canvas.
  function winding(stage, button, {turns, live, angle = () => .5, low = false, extra}) {
    const coast = window.spoolCoast, canvas = stage.querySelector('.rope'), root = document.documentElement;
    const scene = coast.mount(stage.querySelector('.scenery'),{
      choose:(w,h) => w/h <= .72 ? 'tall' : w/h <= 1.05 ? 'square' : 'wide',
      focus:(w,h) => w/h > 1.7 ? [.5,.82] : [w/h < 1.45 && w/h > 1.05 ? .8 : .5,1],
      dusk:root.dataset.theme === 'dark' ? 1 : 0});
    new MutationObserver(() => scene.night(root.dataset.theme === 'dark' ? 1 : 0)).observe(root,{attributes:true,attributeFilter:['data-theme']});
    // One slot is 64 ms of sound, so a word takes about two seconds from the scarf to the button.
    const STEP = 64, levels = new Float32Array(36), mix = (a,b,t) => a+(b-a)*t;
    const REST = 1.4, FULL = 5;
    let wound = REST, loud = 0, heard = 0, peak = 0, place, resting, from, moved = -1e9, seen = 0;
    function measure() {
      // Layout position, so a button that grows under the pointer keeps its thread still.
      const el = button(), size = el.offsetWidth, W = stage.clientWidth, H = stage.clientHeight, small = W < 700;
      if (!size) return place = null;
      let left = 0, top = 0;
      for (let at = el; at && at !== stage; at = at.offsetParent) { left += at.offsetLeft; top += at.offsetTop; }
      const cx = left+size/2, cy = top+size/2;
      if (place?.cx === cx && place.cy === cy && place.W === W && place.H === H && place.painting === scene.painting) return;
      // The button moved, not the window: ease the spool to it on the curve the page moves the button by.
      if (place?.W === W && place.painting === scene.painting && coast.moving()) { from = spot(); moved = performance.now(); }
      const [x,y] = scene.at('tip'), over = y-(scene.at('low')[1]-y)*2.2;   // just above the figure's hair
      stage.style.setProperty('--hair',Math.round(over)+'px');
      resting = null;
      place = {x, y, over, small, W, H, cx, cy, painting:scene.painting, r:size/2+(small ? 6 : 9), gap:small ? 5 : 7.5};
    }
    const eased = () => ease((performance.now()-moved)/420);
    function spot() {
      const k = eased();
      return k < 1 ? {...place, cx:mix(from.cx,place.cx,k), cy:mix(from.cy,place.cy,k), r:mix(from.r,place.r,k)} : place;
    }
    // Turns are laid from the inside out, so the whole spool turns as thread comes on.
    const lay = ({cx,cy,r,gap},from) => {
      const count = Math.ceil(wound*14);
      return Array.from({length:count+1},(_,i) => {
        const left = wound*(1-i/count), a = from-(wound-left)*Math.PI*2, R = r+gap*left;
        return [cx+Math.cos(a)*R,cy+Math.sin(a)*R];
      });
    };
    function run(points,laid) {
      const line = path([...points,...laid],2);
      // Everything before the first turn is free to ripple.
      line.free = 1-laid.reduce((sum,[a,b],i) => i ? sum+Math.hypot(a-laid[i-1][0],b-laid[i-1][1]) : 0,0)/line.length;
      return line;
    }
    function drop() {
      const at = spot(), {cx,cy,r,gap,small,W,H} = at, [x,y] = scene.at('tip'), end = r+gap*wound;
      // Above the button the thread hangs and comes in over the top. Beside it, it dips behind the paper and comes up under
      // the button. Once the scarf is out of sight below, it comes up from there.
      const below = ease((cy-y-r)/r), off = ease((y-H*.8)/(H*.2)), dip = (1-below)*(1-off);
      const from = mix(mix(0,-.16,off),-.44,below)*Math.PI, dx = Math.sin(from), dy = -Math.cos(from), far = Math.hypot(x-cx,y-cy);
      const a = [cx+Math.cos(from)*end,cy+Math.sin(from)*end], pull = mix(Math.min(far*.62,small ? 150 : 330),(H-cy)*.9,dip), fall = mix(mix(-40,Math.max(small ? 60 : 110,(cy-y)*.72),below),(H-y)*1.1,dip);
      const c1 = [Math.min(x+(small ? 26 : 90),W+(small ? 16 : 40)),y+fall], c2 = [a[0]-dx*pull,a[1]-dy*pull];
      return run(Array.from({length:9},(_,i) => { const u = i/9, q = 1-u; return [0,1].map(j => q**3*[x,y][j]+3*q*q*u*c1[j]+3*q*u*u*c2[j]+u**3*a[j]); }),lay(at,from));
    }
    function cord() {
      if (low) return drop();
      const at = spot(), {x,y,over,W,cx,cy,r,gap,small} = at, end = r+gap*wound;
      // Far above the scarf the thread swings out and up. Near it, it takes the way of a belt between two wheels: one turn,
      // wide enough to clear the figure's hair, then straight on to where it meets the spool.
      const edge = small ? W-7 : Math.min(W-24,x+W*.07), near = ease((cy+r+gap*FULL+52-over)/40);
      // On a phone the scarf ends at the edge of the screen, so the thread leaves it a little earlier and turns in view.
      const bend = Math.max(12,Math.min((y-over+8)/2,small ? 16 : 99)), start = Math.min(x,W-7-bend), dx = cx-start, dy = cy-y+bend;
      const meet = Math.atan2(dy,dx)+Math.acos(Math.max(-1,Math.min(1,(bend-end)/Math.hypot(dx,dy)))), belt = meet > Math.PI ? meet-Math.PI*2 : meet;
      const from = mix(small ? .35 : angle(),belt,near), pull = end*.9;
      const laid = lay(at,from);
      const nx = -Math.sin(-from), ny = -Math.cos(from);        // the direction thread arrives in
      const px = cx+Math.cos(from)*end-nx*pull, py = cy+Math.sin(from)*end-ny*pull;
      const swing = [[mix(x,edge,.62),y-(small ? 6 : 10)],[edge,mix(y,py,small ? .3 : .24)],[mix(px,edge,.45),mix(y,py,.8)],[px,py]];
      const round = k => { const a = mix(Math.PI/2,belt,k); return [start+Math.cos(a)*bend,y-bend+Math.sin(a)*bend]; };
      const [ax,ay] = round(1), u = Math.cos(belt), v = Math.sin(belt), bx = cx+u*end, by = cy+v*end, slack = Math.min(18,Math.hypot(bx-ax,by-ay)*.07);
      const along = (k,o) => [mix(ax,bx,k)+u*o,mix(ay,by,k)+v*o];
      const straight = [round(.4),round(.85),along(.34,slack),along(.78,-slack*.6)];
      return run([[mix(x,start,near),y],...swing.map(([a,b],i) => [mix(a,straight[i][0],near),mix(b,straight[i][1],near)])],laid);
    }
    function draw(t = scene.time) {
      measure();
      const pen = fresh(canvas), on = live();
      if (!on) levels.fill(0);
      extra?.(pen,t,place && spot());
      if (!place) return;
      const target = REST+(FULL-REST)*Math.max(0,Math.min(1,turns())), still = !on && Math.abs(target-wound) < .002 && eased() >= 1;
      wound = !on && Math.abs(target-wound) < .002 || !coast.moving() ? target : wound+(target-wound)*(on ? .2 : .075);
      const swung = scene.tilt !== seen; seen = scene.tilt;
      const line = still && !swung ? resting ||= cord() : cord();
      if (!still || swung) resting = null;
      loud = mix(loud,on ? levels[0] : 0,.12);
      scene.gust = loud;
      const big = place.small ? 9 : 14, late = Math.min(1,(performance.now()-heard)/STEP)/(levels.length-1);
      rope(pen,line,{line:place.small ? 3.6 : 5.4, color:scene.dusk > .5 ? '#ff7a5c' : '#e2432a', offset:s => {
        const free = 1-s/line.free;
        if (free <= 0) return 0;
        const hold = Math.min(1,s*9)*Math.min(1,free*4), sway = coast.moving() ? Math.sin(s*9-t*1.5)*3.4 : 0;
        return hold*(sway*(1-loud)+(on ? sample(levels,Math.max(0,s/line.free-late))*big*Math.sin(s*line.length/(place.small ? 2.1 : 2.7)-t*24) : 0));
      }});
    }
    const settle = () => { place = null; draw(); };
    scene.onframe = draw;
    scene.onresize = settle;
    document.fonts.ready.then(settle);
    // `level` is 0 to 1. The page calls this as sound arrives.
    const push = level => {
      const now = performance.now();
      peak = Math.max(peak,Math.min(1,level));
      // Two slots of easing on the way up and a slower fade, so each sound leaves a rounded ripple.
      if (now-heard > STEP*.85) { levels.copyWithin(1,0); levels[0] = mix(levels[1],peak,peak > levels[1] ? .5 : .28); peak = 0; heard = now; }
      if (!coast.moving()) draw();
    };
    return {scene, settle, draw, push};
  }
  // ---- the logo, as one ribbon. Each rib is a pair of points across it, from the inner end to the loose tail,
  // in a 100 by 100 box. tools/ribs.py measures them from the outline.
  const ribs = [[38.2,38.4,38.2,38.4],[35.1,40.9,36.4,42],[32.6,45,36,45],[32,49.8,36.4,48],[32.8,54.6,37.7,50.8],[35,58.9,39.6,53.1],[38.3,62.3,42.1,54.8],[43.1,64.5,44.5,55.7],[47.8,65,47.6,56],[52.9,63.9,50.1,55.5],[57.1,61.5,52.9,54.3],[60.7,57.6,54.9,52.7],[63,53.4,56.7,50.3],[64.4,48.9,57.7,47.4],[65,44.1,58,44.4],[64.8,39.3,57.4,41.4],[64,34,56.3,39.1],[62.5,29,54.6,37.1],[60.1,24.2,52.5,35.4],[57.3,20.2,49.9,33.8],[53.4,16.6,47.5,32.7],[49.3,14.1,44.6,31.8],[44.3,12.4,42,31.4],[39.1,12,39.5,31.4],[33.4,12.7,37.3,31.6],[28.4,14.3,34.9,32.3],[23.8,16.8,32.5,33.4],[19.3,20.3,30.8,34.6],[15.8,24.2,28.9,36.4],[13,28.6,27.3,38.4],[10.8,33.4,26,40.7],[9.3,38.4,25,43.1],[8.4,43.1,24.3,46],[8,47.9,24,49],[8.1,53.1,24.1,51.6],[8.8,57.9,24.4,54.6],[9.9,62.6,25.1,57.6],[11.6,67.1,26.2,60.4],[13.8,71.3,27.5,63.1],[16.5,75.3,29.2,65.6],[19.6,79,31.2,67.9],[23.1,82.3,33.4,70],[27,85.1,35.8,71.8],[31.1,87.5,38.5,73.3],[35.6,89.4,41.3,74.5],[40.1,90.8,44.2,75.3],[44.9,91.7,47.1,75.8],[49.7,92,50.2,76],[54.5,91.8,53.2,75.8],[59.2,91,56.2,75.3],[63.8,89.7,59.1,74.3],[68.2,87.8,61.8,73.1],[72.4,85.5,64.4,71.5],[76.4,82.7,66.8,69.6],[79.9,79.5,68.9,67.4],[83.1,75.9,70.7,65],[85.8,71.9,72.2,62.4],[88.1,67.7,73.4,59.6],[89.9,63.2,74.2,56.7],[91.1,58.6,74.8,53.7],[91.8,53.8,75,50.6],[92,49,74.9,47.6],[91.5,44.2,74.4,44.6],[90.2,39.6,73.6,41.7],[88.4,35.2,72.6,38.8],[86.2,30.9,71.6,36],[84.8,27.5,70.1,32.1],[84.2,25.2,68.4,26.9],[84,22.6,67.5,21.7],[84.3,20.1,67.7,16.4],[86.1,15.6,68.4,13.5],[88.8,11.6,69.5,10.7],[92,8,71,8]];
  const LONG = 282, RED = '#e2432a', blend = (a,b,t) => a+(b-a)*t;
  // The tail bends from where it leaves the coil, by `lean` radians at its tip.
  const bent = (x,y,lean) => { const a = lean*((50-y)/42)**2, X = x-83, Y = y-50, c = Math.cos(a), s = Math.sin(a); return [83+X*c-Y*s,50+X*s+Y*c]; };
  const TAIL = ribs.findIndex(([x,y]) => x > 91.9 && y < 50);
  let sway = 0;
  function outline(lean = 0) {
    const b = (x,y) => bent(x,y,lean).join(' ');
    return new Path2D(`M${b(92,8)}C${b(74,27)} ${b(92,30)} 92 50A42 42 0 0 1 8 50C8 26 23 12 40 12C54 12 65 25 65 43C65 56 57 65 47 65C38 65 32 58 32 49Q32 42 38.2 38.4A11 11 0 1 0 53.6 36.2C39 25.25 24 34 24 50C24 64.36 35.64 76 50 76C64 76 75 65 75 50C${b(75,36)} ${b(61,24)} ${b(71,8)}Z`);
  }
  const rib = s => {
    const at = Math.max(0,Math.min(1,s))*(ribs.length-1), i = Math.min(ribs.length-2,Math.floor(at));
    const r = ribs[i].map((n,k) => blend(n,ribs[i+1][k],at-i));
    return sway && at > TAIL ? [...bent(r[0],r[1],sway),...bent(r[2],r[3],sway)] : r;
  };
  const across = (r,v) => [blend(r[0],r[2],v),blend(r[1],r[3],v)];
  const wide = s => { const r = rib(s); return Math.hypot(r[2]-r[0],r[3]-r[1]); };
  // How far round the middle each rib sits. The ribbon is laid at the bottom, so this is also how far the coil has turned.
  const round = [];
  for (const r of ribs) {
    const [x,y] = across(r,.5), last = round.at(-1) ?? 0; let a = Math.atan2(y-50,x-50);
    a += Math.round((last-a)/(Math.PI*2))*Math.PI*2; round.push(a);
  }
  const whole = Math.round(round.at(-1)/(Math.PI*2))*Math.PI*2;
  const turned = s => {
    const at = s*(ribs.length-1), i = Math.min(ribs.length-2,Math.floor(at));
    return (Math.PI/2-(blend(round[i],round[i+1],at-i)-whole))*(1-ease((s-.45)/.45));
  };
  // A smooth closed shape between two edges.
  function band(left, right) {
    const shape = new Path2D(), edge = (pts,first) => {
      shape[first ? 'moveTo' : 'lineTo'](...pts[0]);
      for (let i = 1; i < pts.length-1; i++) shape.quadraticCurveTo(...pts[i],(pts[i][0]+pts[i+1][0])/2,(pts[i][1]+pts[i+1][1])/2);
      shape.lineTo(...pts.at(-1));
    };
    edge(left,true); edge(right.toReversed()); shape.closePath();
    return shape;
  }
  // The part of the coil laid so far, from `v` of the way across to the far edge. It spills a little; the outline trims it.
  function laid(s, v = 0) {
    const left = [], right = [], count = Math.max(2,Math.ceil(s*(ribs.length-1)));
    for (let i = 0; i <= count; i++) {
      const r = rib(s*i/count), spill = 1.5/(Math.hypot(r[2]-r[0],r[3]-r[1]) || 1);
      left.push(across(r,v || -spill)); right.push(across(r,1+spill));
    }
    return band(left,right);
  }
  // Draws the logo with `s` of its ribbon wound. What isn't wound yet runs in from the right: one red ribbon,
  // or one thread for each note with its own loudness on it. `red` is how far the notes have become one, `apart` how far
  // their loose ends still spread.
  function coil(ctx, {s, red = 1, lean = 0, notes, apart = 1, lead = 0, reach = LONG, t = 0, tint = RED}) {
    sway = lean;
    if (s >= 1 && red >= 1) { ctx.fillStyle = tint; ctx.fill(outline(lean)); return; }
    const spin = turned(s), c = Math.cos(spin), n = Math.sin(spin);
    const spun = ([x,y]) => [50+(x-50)*c-(y-50)*n,50+(x-50)*n+(y-50)*c];
    const here = rib(s), ahead = across(rib(s+.006),.5), behind = across(rib(s-.006),.5);
    const way = Math.atan2(ahead[1]-behind[1],ahead[0]-behind[0])+spin, count = notes ? notes.length : 1, rest = (1-s)*reach;
    if (rest > .5) for (let k = 0; k < count; k++) {
      const [x,y] = spun(across(here,(k+.5)/count)), lane = notes ? 53+(1-k)*27*apart : 82, X = x+(notes ? 130 : 90);
      const a = [x+Math.cos(way)*26,y+Math.sin(way)*26], b = [X-(notes ? 70 : 45),lane], bend = [];
      for (let i = 0; i <= 14; i++) { const u = i/14, q = 1-u; bend.push([0,1].map(j => q**3*[x,y][j]+3*q*q*u*a[j]+3*q*u*u*b[j]+u**3*[X,lane][j])); }
      const line = path([...bend,[X+lead+rest,lane]],2.4), middle = [], half = [];
      line.points.forEach(([px,py,nx,ny],i) => {
        const d = i*2.4-lead;
        if (d < 0 || d > rest) return;
        const free = ease((d+lead-10)/115);
        const wave = notes ? free*sample(notes[k].levels,(s*reach+d)/reach)*13*Math.sin((d+lead)/2.6+t*13+k*2) : 0;
        middle.push([px+nx*wave,py+ny*wave]);
        half.push(notes ? blend(wide(s)/count,1.7,ease((d+lead)/70))/2 : wide(s+d/LONG)/2);
      });
      if (middle.length < 3) continue;
      // Tuck the start under the coil, so no seam shows.
      if (!lead) { middle.unshift([x-Math.cos(way)*1.6,y-Math.sin(way)*1.6]); half.unshift(half[0]); }
      const left = [], right = [];
      middle.forEach(([px,py],i) => {
        const p = middle[Math.max(0,i-1)], q = middle[Math.min(middle.length-1,i+1)], l = Math.hypot(q[0]-p[0],q[1]-p[1]) || 1;
        const nx = -(q[1]-p[1])/l*half[i], ny = (q[0]-p[0])/l*half[i];
        left.push([px+nx,py+ny]); right.push([px-nx,py-ny]);
      });
      ctx.fillStyle = notes ? notes[k].color : tint;
      ctx.fill(band(left,right));
    }
    if (s <= 0) return;
    ctx.save();
    ctx.translate(50,50); ctx.rotate(spin); ctx.translate(-50,-50);
    ctx.clip(outline(lean));
    for (let k = 0; k < count; k++) { ctx.fillStyle = notes ? notes[k].color : tint; ctx.fill(laid(s,k/count)); }
    if (notes && red > 0) { ctx.fillStyle = tint; ctx.fill(laid(s*red)); }
    ctx.restore();
  }
  // The tail's flick, as poses: seconds, then lean. It gives way, whips across and settles.
  const FLICK = [[0,0],[.07,-.1],[.2,.3],[.36,-.1],[.5,0]], SETTLED = .5;
  const lean = t => {
    const i = FLICK.findLastIndex(pose => t >= pose[0]);
    return i < 0 || i === FLICK.length-1 ? 0 : blend(FLICK[i][1],FLICK[i+1][1],ease((t-FLICK[i][0])/(FLICK[i+1][0]-FLICK[i][0])));
  };
  const lively = () => window.spoolCoast ? window.spoolCoast.moving() : !matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Lays a canvas over a logo picture and plays on it, then hands back to the picture.
  function over(img, {left = .4, top = .4, right = .4, bottom = .4, frame, end}) {
    const tint = getComputedStyle(img).filter === 'none' ? RED : '#fff', box = img.offsetParent, canvas = document.createElement('canvas');
    const at = img.getBoundingClientRect(), base = box.getBoundingClientRect(), size = at.width;
    // The canvas sits on whole pixels, or its edges would blur beside the picture it stands in for.
    const snap = n => Math.floor(n*devicePixelRatio)/devicePixelRatio, x = snap(at.left-left*size), y = snap(at.top-top*size);
    canvas.setAttribute('aria-hidden','true');
    Object.assign(canvas.style,{position:'absolute',pointerEvents:'none',left:x-base.left-box.clientLeft+'px',top:y-base.top-box.clientTop+'px',
      width:Math.ceil(at.right-x+right*size)+'px',height:Math.ceil(at.bottom-y+bottom*size)+'px',maxWidth:'none'});
    let began, shown = false;
    const stop = () => { img.style.visibility = ''; canvas.remove(); end?.(); };
    const step = now => {
      began ??= now;
      const t = (now-began)/1000, ctx = fresh(canvas);
      ctx.translate(at.left-x,at.top-y); ctx.scale(size/100,size/100);
      if (!lively() || frame(ctx,t,tint) === false) return stop();
      if (!shown) { img.style.visibility = 'hidden'; shown = true; }
      requestAnimationFrame(step);
    };
    box.append(canvas); requestAnimationFrame(step);
    return canvas;
  }
  // In a page's bar: only the tail moves.
  function flick(img) {
    over(img,{frame:(ctx,t,tint) => { if (t > SETTLED) return false; ctx.fillStyle = tint; ctx.fill(outline(lean(t)*1.35)); }});
  }
  // How many logo widths there are between a logo and the right edge of the screen.
  const room = img => { const box = img.getBoundingClientRect(); return (document.documentElement.clientWidth-box.right)/box.width; };
  // Winding gathers speed, then eases off over its last part, `slow` of the whole.
  const gather = (at,slow) => {
    const k = 1-slow, all = k**1.7+.85*k**.7*slow, d = at-k;
    return (d <= 0 ? at**1.7 : k**1.7+1.7*k**.7*(d-d*d/(2*slow)))/all;
  };
  // About a second: one ribbon winds up, and the tail whips as the last of it lands.
  function short(img) {
    const lay = .74, whip = lay-.05;
    return over(img,{right:room(img),frame:(ctx,t,tint) => {
      if (t > whip+SETTLED) return false;
      const come = .12, at = Math.max(0,Math.min(1,(t-come)/(lay-come)));
      coil(ctx,{s:gather(at,.1/(lay-come)), lead:t < come ? 30*(1-t/come) : 0, lean:lean(t-whip), tint});
    }});
  }
  // Just over three seconds: the notes run in, wind together and become one, then the name.
  function long(img, name, notes) {
    const right = room(img), come = .5, lay = 2.25, join = 2.86, call = 3.06, letters = name.children, reach = Math.max(LONG,right*100+60);
    let named = false;
    return over(img,{right,end:() => { name.style.opacity = ''; },frame:(ctx,t) => {
      if (t > join+SETTLED) return false;
      const at = Math.max(0,Math.min(1,(t-come)/(lay-come)));
      coil(ctx,{notes, t, reach, s:blend(at**1.7,ease(at),.45), apart:1-ease((t-lay+.16)/.12), red:ease((t-lay-.16)/(join-lay-.16)), lead:t < come ? (right*100-40)*(1-t/come)**1.6 : 0, lean:lean(t-join)});
      if (!named && t > call) {
        named = true; name.style.opacity = '';
        Array.from(letters,(letter,i) => letter.animate([{opacity:0,transform:'translateY(.2em)'},{opacity:1,transform:'none'}],{duration:300,delay:i*25,easing:'cubic-bezier(.2,.9,.25,1)',fill:'backwards'}));
      }
    }});
  }
  // Once per visit the wind catches the logo in the bar, after the landing page's thread has been drawn.
  addEventListener('load',() => {
    const img = document.querySelector('.logo img');
    if (!img || !lively() || 'opening' in document.documentElement.dataset) return;
    try { if (sessionStorage.getItem('spool-seen')) return; sessionStorage.setItem('spool-seen','1'); } catch { return; }
    setTimeout(() => flick(img),document.getElementById('voice') ? 1800 : 500);
  });
  return {winding, wave, wind, turnsOf, path, rope, ring, fresh, sample, ease, out, flick, short, long, lively};
})();
