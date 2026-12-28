'use strict';
// What Spool does while someone sleeps, told step by step as it happens. The front page and the journal share it.
window.spoolNight = (() => {
  const views = {fly:'0 0 259 84', deepgram:'0 0 158 30', claude:'0 0 690 148.2', pinecone:'0 0 1077 220'};
  const names = {fly:'Fly.io', deepgram:'Deepgram', claude:'Claude', pinecone:'Pinecone'};
  const and = new Intl.ListFormat('en-GB',{type:'conjunction'}), svg = 'http://www.w3.org/2000/svg';
  const midnight = iso => new Date(iso+'T00:00');
  const dayOf = iso => midnight(iso).toLocaleDateString('en-GB',Math.abs(Date.now()-midnight(iso)) < 7*864e5 ? {weekday:'long'} : {day:'numeric', month:'short'});
  const days = list => and.format([...new Set(list)].sort().map(dayOf));

  function logo(who) {
    const mark = document.createElementNS(svg,'svg'), use = document.createElementNS(svg,'use');
    mark.setAttribute('viewBox',views[who]); mark.setAttribute('class','brand '+who); mark.setAttribute('aria-hidden','true');
    use.setAttribute('href','#l-'+who); mark.append(use);
    return mark;
  }
  // Fills a list with one line for each thing that happened. Notes read in a row share a line.
  function teller(host, moving = () => false) {
    let last, read = [];
    host.replaceChildren();
    function line(who, words) {
      const li = document.createElement('li'), name = document.createElement('span'), text = document.createElement('span');
      li.dataset.who = who; name.className = 'sr-only'; name.textContent = names[who]+' ';
      text.append(name,words); li.append(logo(who),text); host.append(li);
      if (moving()) li.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:320,easing:'cubic-bezier(.2,.8,.24,1)'});
      return text;
    }
    return step => {
      if (step.do === 'read') {
        if (last !== 'read') read = [];
        read.push(step.day);
        const words = 'read '+days(read);
        if (last === 'read') host.lastElementChild.lastElementChild.lastChild.data = words; else line('claude',words);
      } else if (step.do === 'made') {
        if (last === 'cut') { const text = host.lastElementChild.lastElementChild.lastChild; text.data = text.data.replace('is timing','timed'); }
        line('fly','cut one '+step.seconds+'-second story'+(step.connections === 0 && step.dns_blocked ? ' with the internet off' : ''));
      } else if (step.do === 'search') line('pinecone','looked for “'+step.about+'”'+(step.found.length ? ' and found '+days(step.found) : ''));
      else if (step.do === 'cut') line('deepgram','is timing every word of '+days(step.days));
      else if (step.do === 'story') line('claude','read it back and kept it');
      else if (step.do === 'question') line('claude','left a question for the morning');
      else if (step.do === 'rest') line('claude','found nothing to wake you for');
      last = step.do;
    };
  }
  // Follows a night as it runs, and returns how it ended.
  async function follow(response, onstep) {
    const lines = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = '', end;
    for (;;) {
      const {done, value} = await lines.read();
      if (done) break;
      rest += value;
      const whole = rest.split('\n');
      rest = whole.pop();
      for (const line of whole) { const {step, end:ended} = JSON.parse(line); if (step) onstep(step); else end = ended; }
    }
    if (!end || end.outcome === 'failed') throw Object.assign(new Error(end?.detail || 'The connection was lost. Your notes are safe.'),{name:'Refused'});
    return end;
  }
  return {teller, follow, dayOf};
})();
