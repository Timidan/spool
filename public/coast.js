'use strict';
// The painting moves, rather than having things drawn on top of it: grass bends,
// water glints, clouds drift and the scarf flies. The still image stays underneath,
// so a browser without WebGL, or with motion off, shows the finished painting.
window.spoolCoast = (() => {
  // Where the scarf leaves the neck and where it ends, as fractions of each painting.
  const paintings = {
    wide:  {day:'/daylight.webp', night:'/evening.webp', map:'/daylight-map.png', ratio:1586/992, tip:[.879,.655], low:[.866,.692]},
    tall:  {day:'/sunlight.webp', night:'/twilight.webp', map:'/sunlight-map.png', ratio:.5, tip:[.975,.716], low:[.945,.746]},
    square:{day:'/record/shore.webp', night:'/record/moonbay.webp', map:'/shore-map.png', ratio:1, tip:[.904,.725], low:[.89,.753]},
  };
  const vertex = 'attribute vec2 a;varying vec2 v;void main(){v=vec2(a.x*.5+.5,.5-a.y*.5);gl_Position=vec4(a,0.,1.);}';
  const fragment = `precision highp float;
    varying vec2 v; uniform sampler2D day,night,map; uniform vec4 fit; uniform float t,dusk,gust,ratio;
    float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
    float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
      return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
    // Above its top edge the painting carries on as sky, made from its own clear band.
    vec3 look(vec2 p,float k){return mix(texture2D(day,p).rgb,texture2D(night,p).rgb,k);}
    vec3 paint(vec2 p,float k){if(p.y>.06)return look(p,k);
      return mix(look(p,k),look(vec2(p.x,.15+abs(mod(p.y,.22)-.11)),k),1.-smoothstep(-.02,.06,p.y));}
    void main(){
      vec2 p=v*fit.xy+fit.zw, q=vec2(p.x*ratio,p.y);
      vec3 m=texture2D(map,vec2(p.x,max(p.y,0.)*.5)).rgb;
      float sky=texture2D(map,vec2(p.x,.5+max(p.y,0.)*.5)).r;
      // Night comes down from the top of the sky and reaches the grass last.
      float k=smoothstep(0.,1.,clamp(dusk*1.7-max(p.y,0.)*.7,0.,1.));
      float roll=noise(q*vec2(2.6,4.4)-vec2(t*(.42+gust*.5),t*.05));
      float flick=noise(q*vec2(34.,12.)-vec2(t*2.1,0.));
      vec2 d=vec2(0.);
      float bend=m.r*(.0016+.0085*roll*(.55+gust))*(.62+.38*sin(t*2.2-q.x*15.+p.y*8.)+.5*flick);
      d+=vec2(-bend/ratio,bend*.24);
      d+=m.g*vec2(sin(p.y*250.+t*1.6)*.0014,sin(q.x*62.+t*1.1)*.0011);
      d.y+=m.b*sin(q.x*46.-t*(4.4+gust*3.))*(.0065+.009*gust);
      d.x-=m.b*.004*sin(t*2.3);
      float f=fract(t*.018),g=fract(f+.5),w=abs(f*2.-1.);
      vec2 flow=vec2(-.05/ratio,.004)*sky;
      // Nothing is pulled in from beyond the painting's sides.
      float side=smoothstep(0.,.04,min(p.x,1.-p.x)); d.x*=side; flow.x*=side;
      vec3 c=mix(paint(p+d+flow*(f-.5),k),paint(p+d+flow*(g-.5),k),w);
      c*=1.+m.r*(roll-.5)*(.2+.16*gust);
      float light=dot(c,vec3(.3,.59,.11));
      float glint=noise(q*vec2(90.,210.)+vec2(t*.6,-t*1.9));
      c+=m.g*smoothstep(.52,.9,light)*(glint-.42)*.5;
      // Sunset exists only on the way between the two paintings.
      float warm=4.*k*(1.-k)*step(.001,dusk)*step(dusk,.999);
      float low=exp(-pow((p.y-.72)*3.2,2.));
      c=mix(c,c*vec3(1.2,.86,.74)+vec3(.24,.075,-.02)*low,warm*.85);
      gl_FragColor=vec4(c,1.);
    }`;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const images = {};
  const load = src => images[src] ||= new Promise((resolve,reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
  let still = false;
  try { still = localStorage.getItem('spool-motion') === 'off'; } catch {}
  const scenes = new Set();
  const moving = () => !still && !reduced.matches;

  function mount(stage, {choose, focus = () => [.5,1], dusk = 0}) {
    const canvas = document.createElement('canvas');
    canvas.className = 'living';
    canvas.setAttribute('aria-hidden','true');
    stage.prepend(canvas);
    const scene = {gust:0, dusk, time:0, tilt:0, onframe:null, painting:null};
    let gl, set, name, box = {w:0,h:0}, fit = [1,1,0,0], visible = false, frame, last, textures = [], target = dusk, wind = 0, height = 1, up = 0, pace = 0, layers;

    function start() {
      gl = canvas.getContext('webgl',{alpha:false,antialias:false,powerPreference:'low-power'});
      if (!gl) return false;
      const program = gl.createProgram();
      for (const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader,source); gl.compileShader(shader); gl.attachShader(program,shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program,gl.LINK_STATUS)) { gl = null; return false; }
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.bindAttribLocation(program,0,'a');
      gl.vertexAttribPointer(gl.getAttribLocation(program,'a'),2,gl.FLOAT,false,0,0);
      set = Object.fromEntries(['day','night','map','fit','t','dusk','gust','ratio'].map(n => [n,gl.getUniformLocation(program,n)]));
      return true;
    }
    async function dress() {
      const next = choose(box.w,box.h);
      if (next === name) return;
      name = next;
      const p = paintings[next];
      const files = await Promise.all([p.day,p.night,p.map].map(load)).catch(() => null);
      if (!files || name !== next || !gl) return;
      textures.forEach(texture => gl.deleteTexture(texture));
      textures = files.map((image,i) => {
        const texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0+i); gl.bindTexture(gl.TEXTURE_2D,texture);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,image);
        for (const [key,value] of [[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE],
          [gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D,key,value);
        return texture;
      });
      ['day','night','map'].forEach((key,i) => gl.uniform1i(set[key],i));
      scene.painting = p;
      measure();
      draw();
      canvas.classList.add('ready');
      scene.onframe?.(scene.time);
    }
    function measure() {
      const {ratio} = paintings[name] || {ratio:1.6}, [fx,fy] = focus(box.w,box.h);
      const w = Math.max(box.w,box.h*ratio), h = w/ratio;
      height = h;
      fit = [box.w/w, box.h/h, (w-box.w)/w*fx, (h-box.h)/h*fy];
      // The paintings hold about 1.6 million pixels. Rendering more adds heat, not detail.
      const scale = Math.min(devicePixelRatio,2,Math.sqrt(1.7e6/(box.w*box.h||1)));
      canvas.width = Math.max(1,Math.round(box.w*scale)); canvas.height = Math.max(1,Math.round(box.h*scale));
    }
    let draw = () => {
      if (!gl || !textures.length) return;
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.uniform4fv(set.fit,[fit[0],fit[1],fit[2],fit[3]-scene.tilt/height]); gl.uniform1f(set.t,scene.time); gl.uniform1f(set.dusk,scene.dusk);
      gl.uniform1f(set.gust,wind); gl.uniform1f(set.ratio,scene.painting.ratio);
      gl.drawArrays(gl.TRIANGLES,0,3);
    };
    function tick(now) {
      frame = requestAnimationFrame(tick);
      const step = Math.min(.05,(now-last)/1000); last = now;
      if (moving()) {
        scene.time += step;
        wind += (scene.gust-wind)*Math.min(1,step*(scene.gust > wind ? 5 : 1.1));
      }
      const gap = target-scene.dusk;
      if (gap) scene.dusk = moving() && Math.abs(gap) > .002 ? scene.dusk + Math.sign(gap)*Math.min(Math.abs(gap),step/1.5) : target;
      const lean = up-scene.tilt;
      if (lean) {
        pace += (lean*55-pace*15)*step;
        if (moving() && Math.abs(lean)+Math.abs(pace)*.1 > .4) scene.tilt += pace*step; else { scene.tilt = up; pace = 0; }
      }
      if (moving() || gap || lean) draw();
      scene.onframe?.(scene.time);
      if (!moving() && scene.dusk === target && !scene.busy) { cancelAnimationFrame(frame); frame = 0; }
    }
    scene.sync = () => {
      const run = visible && !document.hidden;
      if (run && !frame) { last = performance.now(); frame = requestAnimationFrame(tick); }
      if (!run && frame) { cancelAnimationFrame(frame); frame = 0; }
    };
    scene.night = (value,now) => { target = value; if (now) { scene.dusk = value; draw(); } scene.sync(); };
    // Looks up by `px`. With `now` it follows a finger, otherwise the camera swings there.
    scene.look = (px,now) => { up = px; if (now || !moving()) { scene.tilt = px; pace = 0; draw(); scene.onframe?.(scene.time); } scene.sync(); };
    // From a point in the painting to a point in the stage, so a thread can start at the scarf.
    scene.at = key => {
      const p = scene.painting || paintings[choose(box.w,box.h)], [x,y] = p[key];
      return [(x-fit[2])/fit[0]*box.w, (y-fit[3])/fit[1]*box.h+scene.tilt];
    };
    new ResizeObserver(() => {
      box = {w:stage.clientWidth, h:stage.clientHeight};
      if (!box.w || !box.h) return;
      name ||= undefined;
      if (gl) { dress(); measure(); draw(); } else scene.place?.();
      scene.onresize?.();
    }).observe(stage);
    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; scene.sync(); }).observe(stage);
    canvas.addEventListener('webglcontextlost',event => { event.preventDefault(); gl = null; textures = []; canvas.classList.remove('ready'); });
    canvas.addEventListener('webglcontextrestored',() => { name = undefined; if (start()) dress(); });
    box = {w:stage.clientWidth, h:stage.clientHeight};
    if (start()) dress();
    else {
      // No WebGL: the two pictures cross-fade instead, and everything else works the same.
      canvas.remove();
      layers = ['day','night'].map(() => { const still = document.createElement('div'); still.className = 'still'; stage.prepend(still); return still; }).reverse();
      const place = () => {
        const next = choose(box.w,box.h), p = paintings[next], [fx,fy] = focus(box.w,box.h);
        name = next; scene.painting = p; measure();
        ['day','night'].forEach((key,i) => { layers[i].style.backgroundImage = 'url('+p[key]+')'; layers[i].style.backgroundPosition = fx*100+'% '+fy*100+'%'; });
      };
      draw = () => { layers[1].style.opacity = scene.dusk; for (const layer of layers) { layer.style.transform = `translateY(${scene.tilt}px)`; layer.style.maskImage = scene.tilt ? 'linear-gradient(#0000,#000 160px)' : ''; } };
      scene.place = place; place(); draw();
    }
    measure();
    scenes.add(scene);
    return scene;
  }
  const refresh = () => scenes.forEach(scene => scene.sync());
  document.addEventListener('visibilitychange',refresh);
  reduced.addEventListener('change',refresh);

  // One switch for all movement on the page that is not a reply to the person.
  function toggle(button) {
    const show = () => {
      button.toggleAttribute('data-off',still);
      button.title = still ? 'Start the wind' : 'Stop the wind';
      button.setAttribute('aria-label',button.title);
    };
    button.onclick = () => {
      still = !still;
      try { localStorage.setItem('spool-motion',still ? 'off' : 'on'); } catch {}
      show(); refresh();
    };
    show();
  }
  return {mount, moving, toggle, paintings};
})();
