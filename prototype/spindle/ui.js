/* =====================================================================
 * Spindle — editor UI. Pure DOM; mounts into whatever element the host
 * gives openEditor(). Reads/writes inst.state and calls inst.changed().
 * ===================================================================== */
(function (root) {
  const SPECS = root.SpindleSpecs.specs, Core = root.SpindleCore;
  const $ = (t, c, h) => { const e = document.createElement(t); if (c) e.className = c; if (h != null) e.innerHTML = h; return e; };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const THREADS = ['#d2553f', '#e0b83a', '#4f86d9', '#7fa55a', '#c77dbb', '#e08a3a'];
  const NOTE = n => ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
  const NOTEY = new Set(['pitchlist', 'pfield', 'notefile', 'texdata']);
  // readable names for CDP's terse parameter names (the CDP name stays visible under it)
  const NICE = {"acuity":"sharpness","ae":"amp exponent","ampcut":"level drift","ampdistrib":"amp vs pitch","ampmin":"min level","amprand":"level random","amprise":"level rise","arprate":"arp rate","ashift":"level drop","aspread":"amp spread","atk_offset":"attack offset","bcut":"bass cutoff","bsplice":"start splice","bwidth":"bandwidth","bw":"bandwidth","blurabov":"blur above","blurfact":"blur time","boostcut":"boost / cut","botfrq":"bottom freq","centrefrq":"centre freq","clipmax":"max clip","clipsize":"clip size","clokrand":"clock random","cnt":"count","constriction":"shorten gaps %","cyclecnt":"cycles","d_rand":"decohere random","d_ratio":"decohere amount","dens":"density","depmax":"max depth","depmin":"min depth","depth_trig":"depth trigger","distrib":"pitch spread","divrand":"set random","dopl":"doppler","durrand":"length random","ecnt":"extra pulses","echosmax":"max echoes","elementsize":"element size","endlevel":"end level","envint":"B envelope","envtype":"curve","esiz":"element size","esplice":"end splice","ewarp":"decay warp","expf":"freq exponent","fadedur":"fade length","fadeend":"fade end","fadestart":"fade start","fof_stretch":"grain stretch","fratio":"inner on-time","frq":"freq","frqint":"B frequencies","frqrand":"freq random","frqshift":"freq shift","gatelevel":"gate level","glis":"glide","glisrate":"glide rate","gppakhi":"group gap max","gppaklo":"group gap min","gpranghi":"group range max","gpranglo":"group range min","gpsizehi":"group size max","gpsizelo":"group size min","gpsizhi":"group size max","gpsizlo":"group size min","gpspace":"group spacing","gpsprange":"group spread","grpcnt":"group size","grpdiv":"sets","grplen":"group length","gsize":"grain size","hamp":"max amp","hbsplice":"max start splice","hdens":"max density","hesplice":"max end splice","hgsize":"max grain size","hif":"high freq","hifrq":"high freq","hisuppress":"high cut","holedig":"hole depth","holedur":"hole length","holelev":"hole level","holesize":"hole size %","hpshift":"max pitch shift","hveloc":"max speed","hzstep":"Hz step","infadedur":"fade in","intype":"fade-in curve","intune":"tolerance","layercnt":"layers","layerdec":"layer decay","lfodelay":"LFO delay","lfofreq":"LFO rate","lfomod":"LFO depth","lfophase":"LFO phase","linedata":"melody","loc":"position","locrand":"position random","locut":"low cut","lof":"low freq","lofrq":"low freq","maxf":"max freq","maxfrq":"max freq","maxseglen":"max segment","maxwavelen":"max wavelength","maxzig":"max zig","midimax":"highest note","midimin":"lowest note","midipitch":"pitch","minf":"min freq","minfrq":"min freq","minhole":"min gap","minseglen":"min segment","minwin":"min windows","minzig":"min zig","modulating_frq":"mod freq","multfile":"rhythm multipliers","multhi":"max stretch","multlo":"min stretch","noisgain":"noise boost","ocnt":"tiny splinters","outfadedur":"fade out","outtype":"fade-out curve","p1":"start pulse","p2":"end pulse","pcv":"pulse curve","peaktype":"curve","pkwidth":"peak width","powfac":"power","prand":"pitch random","pratio":"outer on-time","pshift":"pitch shift","rangetop":"up to freq","rnd":"random","rspeed":"speed","scat":"scatter","scv":"shrink curve","segcnt":"pulses per grain","segjoins":"joined pieces","setdur":"set length","shrcnt":"shrink steps","silmax":"max silence","silmin":"min silence","silprop":"silence share","spectrans":"formant shift","spl":"splice","splen":"splice","srate_division":"rate divide","subharmamp":"subharmonic level","subharmno":"subharmonic","subno":"subharmonic","sweepfrq":"sweep rate","sym":"symmetry","tgrid":"time grid","phgrid":"phrase grid","timerand":"time random","tp":"transpose","trns":"pitch random","vibdepth":"vibrato depth","vibfrq":"vibrato rate","vibmax":"max vibrato","vibmin":"min vibrato","vibrate":"vibrato rate","veloc":"speed","wcnt":"wavesets","winsize":"window","wsize":"window","xbuf":"buffer","boost":"edge boost","pre_attenuation":"pre gain","bit_resolution":"bits","join_time":"join at","persist":"persistence","skew":"peak position","norm":"even out","miss":"skip","trans":"pitch random","transp":"glide size","atten":"level random","tapgain":"tap level","trailtime":"tail","shorten":"gap shrink","dur":"length","outdur":"length","outduration":"length","small":"smallest","min":"minimum","maxdur":"max length","mindur":"min length","rand":"random","seed":"random seed","spread":"spread"};
  const nameOf = (p, mode) => (p.label && (p.label[mode] || p.label.all)) || NICE[p.name] || p.name.replace(/_/g, ' ');
  const HIDDEN = new Set(['literal', 'gen', 'indur']);   // Spindle fills these in itself
  const UNIT = { midi: 'note', beatms: 'beats', permin: 'beats', hzbeats: 'beats', peakrel: '× peak',  ms: 'ms', semitones: 'st', ratio: '×', pos: 'beats', windows: 'win', gain: 'gain', pan: 'L–R', exp: 'exp', int: '', hz: 'Hz', beats: 'beats', secs: 's', db: 'dB', bool: '' };
  const PARAMS = n => { const s = SPECS[n.type]; return root.SpindleSpecs.paramsFor(s, n.mode ?? s.mode); };
  const modeLabel = n => { const s = SPECS[n.type]; const m = s && s.modes && s.modes.find(x => x[0] === (n.mode ?? s.mode)); return m ? m[1] : ''; };
  const TIME_MODES = [['free', 'Free', 'Length may change'], ['fit', 'Fit to input', 'Stretch the result back to the input length'], ['snap', 'Snap to grid', 'Round the result to whole grid steps, then fit'],
    ['slice', 'Per-slice (grid)', 'Process each grid slice alone, fit each back into its slot'], ['beatlock', 'Beat-lock', 'Slice at detected transients, fit each back in place']];
  const GRIDS = [[0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, '1 bar'], [8, '2 bars']];
  const fmt = (v, p) => p.unit === 'int' ? String(Math.round(v)) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
  const ICON = `<svg viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="16" cy="7" rx="9" ry="3" fill="#6b5527"/><rect x="7" y="7" width="18" height="18" fill="#d2553f"/>
    ${[10, 13, 16, 19, 22].map((y, i) => `<path d="M7 ${y}h18" stroke="${['#e0b83a', '#efe6d6', '#e0b83a', '#efe6d6', '#e0b83a'][i]}" stroke-width="1.4"/>`).join('')}<ellipse cx="16" cy="25" rx="9" ry="3" fill="#6b5527"/><path d="M16 4V1M16 28v3" stroke="#efe6d6" stroke-width="2"/></svg>`;

  class SpindleEditor {
    constructor(inst, el) {
      this.i = inst; this.root = $('div', 'sp'); el.append(this.root);
      this.root.innerHTML = `<div class="sp-head"></div><div class="sp-body"><div class="sp-graph"><svg></svg><div class="sp-world"></div><div class="sp-graphbar"><button data-g="add">+ Add process</button><button data-g="src">+ Linked clip</button><button data-g="fit" title="Bring every node into view">Fit</button><button data-g="zo" aria-label="Zoom out">−</button><button data-g="zi" aria-label="Zoom in">+</button></div></div><div class="sp-insp"></div></div>
        <div class="sp-lane"><div class="sp-lanebar"></div><canvas></canvas></div><div class="sp-inst"></div>`;
      const q = s => this.root.querySelector(s);
      this.head = q('.sp-head'); this.graph = q('.sp-graph'); this.world = q('.sp-world'); this.svg = q('svg'); this.insp = q('.sp-insp'); this.laneBar = q('.sp-lanebar'); this.cv = q('.sp-lane canvas'); this.instRow = q('.sp-inst');
      this.graph.querySelector('.sp-graphbar').addEventListener('click', e => { const g = e.target.closest('[data-g]')?.dataset.g; if (g === 'add') this.addMenu(e); if (g === 'src') this.addNode('source'); if (g === 'fit') this.fit(); if (g === 'zi') this.zoomAt(1.25); if (g === 'zo') this.zoomAt(0.8); });
      this.bindPan();
      this.ro = new ResizeObserver(() => { this.drawWires(); this.drawLane(); }); this.ro.observe(this.root);
      this.bindLane(); this.refresh();
      this.closeMenu = () => { if (this.menu) { this.menu.remove(); this.menu = null; } }; addEventListener('pointerdown', this.onDoc = e => { if (this.menu && !this.menu.contains(e.target)) this.closeMenu(); });
    }
    get st() { return this.i.state; }
    destroy() { this.ro.disconnect(); removeEventListener('pointerdown', this.onDoc); this.closeMenu && this.closeMenu(); this.root.remove(); }
    node(id) { return this.st.graph.nodes.find(n => n.id === id); }
    selNode() { return this.node(this.st.sel); }
    edit(what) { this.i.changed(what); }
    refresh() { this.renderHead(); this.renderGraph(); this.renderInsp(); this.renderInstRow(); this.drawLane(); this.status(); }

    /* ---------------- header ---------------- */
    renderHead() {
      const i = this.i, isR = i.kind === 'regionfx';
      const role = isR ? `Region FX · ${esc(i.region ? i.region.name : '')}${i.region ? ` · ${i.lengthBeats().toFixed(2)} beats` : ''}` : `Synthside · ${esc(i.displayName ? i.displayName() : 'instrument')}`;
      this.head.innerHTML = `<div class="sp-brand">${ICON}Spindle</div><span class="sp-role">${role}</span><span class="sp-sp"></span>
        ${isR ? `<label class="sp-lab">Clip plays <select data-h="sm"><option value="process">processed</option><option value="dry">dry</option><option value="silent">nothing (source only)</option></select></label>
        <label class="sp-lab">Tail <select data-h="tail"><option value="cut">cut at clip end</option><option value="ring">let it ring</option></select></label>
        <button data-h="bounce" title="Bounce the render to a new clip">Bounce</button>` : ''}
        <button data-h="render" title="Render now">↻ Render</button><span class="sp-status"></span><span class="sp-lab" title="Which engine runs the CDP processes">${esc(root.SpindlePlugin.engine().name)}</span>`;
      if (isR) { this.head.querySelector('[data-h=sm]').value = this.st.sourceMode; this.head.querySelector('[data-h=tail]').value = this.st.tail; }
      this.head.onchange = e => { const h = e.target.dataset.h; if (h === 'sm') { this.st.sourceMode = e.target.value; this.i.host.redraw(); } if (h === 'tail') { this.st.tail = e.target.value; this.i.host.redraw(); } };
      this.head.onclick = e => { const h = e.target.closest('[data-h]')?.dataset.h;
        if (h === 'render') { this.i.renderer.cache.clear(); this.i.invalidate('manual'); }
        if (h === 'bounce' && !this.i.bounce()) this.i.setStatus('nothing to bounce yet (or host has no bounce)', 'err'); };
    }
    status() { const s = this.head.querySelector('.sp-status'); if (!s) return; const t = this.i.status(); s.textContent = t.text; s.className = 'sp-status ' + (t.cls || ''); s.title = t.text; }

    /* ---------------- node graph ---------------- */
    renderGraph() {
      this.world.innerHTML = '';
      for (const n of this.st.graph.nodes) this.world.append(this.nodeEl(n));
      this.applyView();
      if (!this.fitted) { this.fitted = true; requestAnimationFrame(() => { if (this.offscreen()) this.fit(); }); }
    }
    nodeSummary(n) {
      if (n.type === 'input') return this.i.kind === 'regionfx' ? 'this clip, dry' : this.st.mode === 'phrase' ? 'captured phrase' : 'synth note';
      if (n.type === 'output') return this.i.kind === 'regionfx' ? 'to the clip' : 'to the track';
      if (n.type === 'source') { const r = n.source.regionId && this.i.dc.sourceInfo(n.source.regionId); return r ? `${r.kind === 'synth' ? '♪ ' : ''}${r.name} · ${n.source.take}` : 'pick a clip or synth →'; }
      const spec = SPECS[n.type];
      const ps = PARAMS(n).filter(p => p.unit !== 'bool' && !HIDDEN.has(p.unit) && !p.prefix).slice(0, modeLabel(n) ? 2 : 3).map(p => { const l = n.params[p.name];
        if (NOTEY.has(p.unit)) return l.mode === 'midi' ? '♪ following notes' : Core.parseNotes(l.value).map(NOTE).join(' ') || '—';
        if (p.unit === 'numlist' || p.unit === 'text') return String(l.value);
        if (p.unit === 'marklist') return (l.value || 'onsets') === 'grid' ? `grid ${l.grid || 1} beats` : 'at each hit';
        if (p.unit === 'enum') return (p.options.find(o => o[0] === +l.value) || [, ''])[1];
        return l.mode === 'const' ? `${p.name} ${fmt(+l.value, p)}` : `${p.name} ~${l.mode}`; });
      return [modeLabel(n), ...ps].filter(Boolean).join(' · ') || spec.blurb;
    }
    nodeEl(n) {
      const spec = SPECS[n.type], ports = n.type === 'output' ? 1 : spec ? spec.ports : 0;
      const label = n.type === 'input' ? 'Input' : n.type === 'output' ? 'Output' : n.type === 'source' ? 'Linked clip' : spec.label;
      const d = $('div', 'sp-node' + (n.id === this.st.sel ? ' sel' : '') + (n.type === 'input' || n.type === 'output' ? ' io' : '') + (n.type === 'source' ? ' src' : ''));
      d.style.left = n.x + 'px'; d.style.top = n.y + 'px'; d.dataset.id = n.id;
      const tm = n.time && n.time.mode !== 'free' && spec && spec.ports ? `<span class="tm">⟲ ${TIME_MODES.find(t => t[0] === n.time.mode)[1]}</span>` : '';
      d.innerHTML = `<div class="t">${esc(label)}<span class="g">${spec && !spec.internal ? esc(spec.group) : ''}</span></div><div class="s">${esc(this.nodeSummary(n))} ${tm}</div>`;
      for (let p = 0; p < ports; p++) { const pe = $('div', 'sp-port in', ports > 1 ? `<span class="pl">${'AB'[p]}</span>` : ''); pe.style.top = (12 + p * 20) + 'px'; pe.dataset.port = p; pe.dataset.node = n.id; d.append(pe); }
      if (n.type !== 'output') { const o = $('div', 'sp-port out'); o.dataset.node = n.id; d.append(o); }
      // drag node / select
      d.querySelector('.t').addEventListener('pointerdown', e => {
        e.preventDefault(); const sx = e.clientX, sy = e.clientY, ox = n.x, oy = n.y; let moved = false;
        this.st.sel = n.id; this.graph.querySelectorAll('.sp-node').forEach(x => x.classList.toggle('sel', x === d)); this.renderInsp(); this.drawLane();
        const mv = ev => { moved = true; const z = this.view().z; n.x = ox + (ev.clientX - sx) / z; n.y = oy + (ev.clientY - sy) / z; d.style.left = n.x + 'px'; d.style.top = n.y + 'px'; this.drawWires(); };
        const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
        addEventListener('pointermove', mv); addEventListener('pointerup', up);
      });
      d.addEventListener('pointerdown', e => { if (!e.target.closest('.t,.sp-port')) { this.st.sel = n.id; this.graph.querySelectorAll('.sp-node').forEach(x => x.classList.toggle('sel', x === d)); this.renderInsp(); this.drawLane(); } });
      const out = d.querySelector('.sp-port.out');
      if (out) out.addEventListener('pointerdown', e => this.startWire(e, n));
      return d;
    }
    portPos(nodeId, kind, port = 0) {
      const el = this.graph.querySelector(`.sp-node[data-id="${nodeId}"]`); if (!el) return null;
      const g = this.graph.getBoundingClientRect(), p = el.querySelector(kind === 'out' ? '.sp-port.out' : `.sp-port.in[data-port="${port}"]`); if (!p) return null;
      const r = p.getBoundingClientRect(); return { x: r.left + r.width / 2 - g.left, y: r.top + r.height / 2 - g.top };
    }
    curve(a, b) { const dx = Math.max(40, Math.abs(b.x - a.x) / 2); return `M${a.x} ${a.y} C${a.x + dx} ${a.y + 6}, ${b.x - dx} ${b.y - 6}, ${b.x} ${b.y}`; }
    drawWires(temp) {
      const nodes = this.st.graph.nodes; let h = '';
      this.st.graph.edges.forEach((e, k) => {
        const a = this.portPos(e.from, 'out'), b = this.portPos(e.to, 'in', e.port); if (!a || !b) return;
        const col = THREADS[nodes.findIndex(n => n.id === e.from) % THREADS.length], d = this.curve(a, b);
        h += `<path d="${d}" stroke="#0008" stroke-width="5" fill="none"/><path d="${d}" stroke="${col}" stroke-width="2.5" fill="none" stroke-dasharray="7 2"/><path class="hit" data-e="${k}" d="${d}" stroke="transparent" stroke-width="14" fill="none"><title>Click to cut this thread</title></path>`;
      });
      if (temp) h += `<path d="${this.curve(temp.a, temp.b)}" stroke="#f3d27a" stroke-width="2" fill="none" stroke-dasharray="4 4"/>`;
      this.svg.innerHTML = h;
      this.svg.querySelectorAll('path.hit').forEach(p => p.addEventListener('click', () => { this.st.graph.edges.splice(+p.dataset.e, 1); this.drawWires(); this.edit('cut wire'); }));
    }
    reaches(from, to) { const E = this.st.graph.edges, seen = new Set(), st = [from]; while (st.length) { const x = st.pop(); if (x === to) return true; if (seen.has(x)) continue; seen.add(x); E.filter(e => e.from === x).forEach(e => st.push(e.to)); } return false; }
    startWire(e, n) {
      e.preventDefault(); e.stopPropagation(); const a = this.portPos(n.id, 'out'), g = this.graph.getBoundingClientRect();
      const mv = ev => this.drawWires({ a, b: { x: ev.clientX - g.left, y: ev.clientY - g.top } });
      const up = ev => {
        removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
        const t = document.elementFromPoint(ev.clientX, ev.clientY), p = t && t.closest('.sp-port.in');
        if (p && p.dataset.node !== n.id && !this.reaches(p.dataset.node, n.id)) {
          const E = this.st.graph.edges, port = +p.dataset.port;
          this.st.graph.edges = E.filter(x => !(x.to === p.dataset.node && x.port === port)); this.st.graph.edges.push({ from: n.id, to: p.dataset.node, port });
          this.edit('connect');
        }
        this.drawWires();
      };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    }
    addMenu(e) {
      this.closeMenu(); const m = $('div', 'sp-menu'), eng = root.SpindlePlugin.engine(); let groups = {};
      const ORDER = ['Distort', 'Granular', 'Grain', 'Pitch & time', 'Pitch', 'Extend', 'Rhythm', 'Radical', 'Envelope', 'Filter', 'Delay & space', 'Spectral', 'Highlight', 'Formants', 'PSOW · voice grains', 'Texture', 'Combine', 'Utility'];
      for (const g of ORDER) groups[g] = [];
      for (const [k, s] of Object.entries(SPECS)) { if (s.internal) continue; (groups[s.group] = groups[s.group] || []).push([k, s]); }
      for (const g in groups) if (!groups[g].length) delete groups[g];
      let recent = []; try { recent = JSON.parse(localStorage.getItem('spindle.recent') || '[]').filter(k => SPECS[k]); } catch (err) {}
      if (recent.length) groups = { Recent: recent.map(k => [k, SPECS[k]]), ...groups };
      let pick = this.st.menuGroup && groups[this.st.menuGroup] ? this.st.menuGroup : 'All';
      m.innerHTML = `<input type="search" placeholder="Search ${Object.values(SPECS).filter(s => !s.internal).length} processes: blur, formant, pitch, shepard…" aria-label="Search processes">
        <div class="sp-chips">${['All', ...Object.keys(groups)].map(g => `<button data-g="${esc(g)}">${esc(g)}${g === 'All' ? '' : ` <span style="opacity:.5">${groups[g].length}</span>`}</button>`).join('')}</div><div class="sp-mlist"></div>`;
      const list = m.querySelector('.sp-mlist'), q = m.querySelector('input'), chips = m.querySelector('.sp-chips');
      chips.onclick = e2 => { const b = e2.target.closest('[data-g]'); if (!b) return; pick = b.dataset.g; this.st.menuGroup = pick; draw(); list.scrollTop = 0; };
      const draw = () => {
        const t = q.value.trim().toLowerCase(); list.innerHTML = '';
        chips.querySelectorAll('[data-g]').forEach(b => b.classList.toggle('on', b.dataset.g === (t ? 'All' : pick)));
        for (const [g, items] of Object.entries(groups)) {
          if (t ? g === 'Recent' : pick !== 'All' && g !== pick) continue;
          const hit = items.filter(([k, s]) => !t || (s.label + ' ' + k + ' ' + s.blurb + ' ' + g + ' ' + (s.st || '')).toLowerCase().includes(t)); if (!hit.length) continue;
          list.append($('div', 'h', esc(g)));
          for (const [k, s] of hit) { const it = $('div', 'i', `${esc(s.label)}<small>${esc(k)} · ${esc(s.blurb)}${eng.has(k) ? '' : ' · needs its CDP8 build'}</small>`); it.onclick = () => { this.closeMenu(); this.addNode(k); try { localStorage.setItem('spindle.recent', JSON.stringify([k, ...recent.filter(x => x !== k)].slice(0, 8))); } catch (err) {} }; list.append(it); }
        }
        if (!list.children.length) list.append($('div', 'h', 'Nothing matches.'));
      };
      q.oninput = draw; q.onkeydown = e2 => { if (e2.key === 'Enter') { const first = list.querySelector('.i'); if (first) first.click(); } if (e2.key === 'Escape') this.closeMenu(); };
      draw(); document.body.append(m); const r = e.target.getBoundingClientRect();
      const on = chips.querySelector('.on'); if (on) chips.scrollLeft = on.offsetLeft - chips.clientWidth / 2 + on.offsetWidth / 2;
      m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + 'px'; m.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 10)) + 'px'; this.menu = m;
      if (matchMedia('(pointer:fine)').matches) q.focus();
    }
    addNode(type) {
      const sel = this.selNode(), v = this.view(), cx = ((this.graph.clientWidth || 600) / 2 - v.x) / v.z - 84, cy = ((this.graph.clientHeight || 260) / 2 - v.y) / v.z - 26;
      const n = Core.makeNode(type, sel ? sel.x + 60 : cx, sel ? sel.y + 70 : cy);
      this.st.graph.nodes.push(n); this.st.sel = n.id;
      // splice into the chain after the selected node if it was feeding something
      if (sel && type !== 'source' && sel.type !== 'output') {
        const outE = this.st.graph.edges.find(e => e.from === sel.id);
        if (outE) { this.st.graph.edges.push({ from: n.id, to: outE.to, port: outE.port }); outE.to = n.id; outE.port = 0; }
        else this.st.graph.edges.push({ from: sel.id, to: n.id, port: 0 });
      }
      this.renderGraph(); this.renderInsp(); this.drawLane(); this.edit('add node');
      requestAnimationFrame(() => { if (this.offscreen(n)) this.centerOn(n); });
    }
    deleteNode(n) {
      const G = this.st.graph, ins = G.edges.filter(e => e.to === n.id && e.port === 0), outs = G.edges.filter(e => e.from === n.id);
      G.edges = G.edges.filter(e => e.to !== n.id && e.from !== n.id);
      if (ins[0]) outs.forEach(o => G.edges.push({ from: ins[0].from, to: o.to, port: o.port }));   // heal the chain
      G.nodes = G.nodes.filter(x => x !== n); this.st.sel = (G.nodes.find(x => SPECS[x.type]) || G.nodes[0]).id;
      if (this.st.lane && this.st.lane.node === n.id) this.st.lane = null;
      this.refresh(); this.edit('delete node');
    }

    /* ---------------- pan & zoom of the node canvas ---------------- */
    view() { return this.st.view || (this.st.view = { x: 0, y: 0, z: 1 }); }
    applyView() {
      const v = this.view(); this.world.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.z})`;
      this.graph.style.backgroundPosition = `${v.x}px ${v.y}px`; this.graph.style.backgroundSize = `${24 * v.z}px ${24 * v.z}px`;
      this.drawWires();
    }
    nodeBox(n) { const w = n.type === 'input' || n.type === 'output' ? 120 : 168; return { x0: n.x, y0: n.y, x1: n.x + w, y1: n.y + 58 }; }
    offscreen(only) {
      const v = this.view(), W = this.graph.clientWidth, H = this.graph.clientHeight; if (!W || !H) return false;
      return (only ? [only] : this.st.graph.nodes).some(n => { const b = this.nodeBox(n); return b.x0 * v.z + v.x < 0 || b.x1 * v.z + v.x > W || b.y0 * v.z + v.y < 44 || b.y1 * v.z + v.y > H; });
    }
    fit() {
      const N = this.st.graph.nodes, W = this.graph.clientWidth, H = this.graph.clientHeight; if (!N.length || !W || !H) return;
      const bs = N.map(n => this.nodeBox(n)), x0 = Math.min(...bs.map(b => b.x0)), y0 = Math.min(...bs.map(b => b.y0)), x1 = Math.max(...bs.map(b => b.x1)), y1 = Math.max(...bs.map(b => b.y1));
      const top = 52, pad = 20, z = Math.max(0.3, Math.min(1.25, (W - pad * 2) / (x1 - x0), (H - top - pad) / (y1 - y0)));
      Object.assign(this.view(), { z, x: (W - (x1 - x0) * z) / 2 - x0 * z, y: top + (H - top - pad - (y1 - y0) * z) / 2 - y0 * z });
      this.applyView();
    }
    centerOn(n) { const v = this.view(), b = this.nodeBox(n); v.x = this.graph.clientWidth / 2 - (b.x0 + b.x1) / 2 * v.z; v.y = (this.graph.clientHeight + 44) / 2 - (b.y0 + b.y1) / 2 * v.z; this.applyView(); }
    zoomAt(f, sx, sy) {
      const v = this.view(), W = this.graph.clientWidth, H = this.graph.clientHeight; sx = sx ?? W / 2; sy = sy ?? H / 2;
      const z = Math.max(0.25, Math.min(2.5, v.z * f)), wx = (sx - v.x) / v.z, wy = (sy - v.y) / v.z;
      Object.assign(v, { z, x: sx - wx * z, y: sy - wy * z }); this.applyView();
    }
    bindPan() {
      const G = this.graph, pts = new Map(); let g = null, lastTap = 0;
      const loc = e => { const r = G.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      const onBg = e => !e.target.closest('.sp-node,.sp-graphbar') && !(e.target.classList && e.target.classList.contains('hit'));
      G.addEventListener('pointerdown', e => {
        if (!onBg(e) || e.button > 0) return;
        G.setPointerCapture(e.pointerId); pts.set(e.pointerId, loc(e)); const v = this.view();
        if (pts.size === 2) { const [a, b] = [...pts.values()]; g = { pinch: true, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: v.z, vx: v.x, vy: v.y, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; return; }
        const now = performance.now(); if (now - lastTap < 320) { this.fit(); lastTap = 0; g = null; return; } lastTap = now;
        g = { x0: e.clientX, y0: e.clientY, vx: v.x, vy: v.y }; G.classList.add('panning');
      });
      G.addEventListener('pointermove', e => {
        if (!g || !pts.has(e.pointerId)) return; pts.set(e.pointerId, loc(e)); const v = this.view();
        if (g.pinch) { const [a, b] = [...pts.values()]; if (!b) return; const z = Math.max(0.25, Math.min(2.5, g.z0 * Math.hypot(a.x - b.x, a.y - b.y) / g.d0)), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          const wx = (g.mx - g.vx) / g.z0, wy = (g.my - g.vy) / g.z0; Object.assign(v, { z, x: mx - wx * z, y: my - wy * z }); }
        else { v.x = g.vx + e.clientX - g.x0; v.y = g.vy + e.clientY - g.y0; }
        this.applyView();
      });
      const end = e => { pts.delete(e.pointerId); if (!pts.size) { g = null; G.classList.remove('panning'); } };
      G.addEventListener('pointerup', end); G.addEventListener('pointercancel', end);
      G.addEventListener('wheel', e => { e.preventDefault(); const r = G.getBoundingClientRect();
        if (e.ctrlKey || e.metaKey) this.zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
        else { const v = this.view(); v.x -= e.deltaX; v.y -= e.deltaY; this.applyView(); } }, { passive: false });
    }

    /* ---------------- inspector ---------------- */
    renderInsp() {
      const n = this.selNode(), I = this.insp; I.innerHTML = '';
      if (!n) { I.innerHTML = '<p class="sp-lab">Select a node.</p>'; return; }
      if (n.type === 'input' || n.type === 'output') {
        I.innerHTML = `<h3>${n.type === 'input' ? 'Input' : 'Output'}</h3><p class="bl">${n.type === 'input' ? (this.i.kind === 'regionfx' ? 'The dry audio of this clip, read from the host through ARA.' : 'The instrument’s synth source: one note per bank key, or the whole captured phrase.') : 'Whatever reaches this node is what the clip or track plays.'}</p>`;
        if (n.type === 'input' && this.i.kind === 'regionfx') I.append(this.melodyBox());
        return;
      }
      if (n.type === 'source') return this.inspSource(n);
      const spec = SPECS[n.type], isInst = this.i.kind === 'instrument';
      const h = $('div'); h.innerHTML = `<h3>${esc(spec.label)}</h3><p class="bl">${esc(spec.blurb)}</p>`; I.append(h);
      if (spec.modes) {   // CDP mode: each one is a different process, sometimes with different parameters
        const mb = $('div', 'sp-box'); mb.innerHTML = `<span class="bt">Mode · ${esc(spec.program)}</span><select>${spec.modes.map(([v, l]) => `<option value="${v}">${v} · ${esc(l)}</option>`).join('')}</select>`;
        const sel = mb.querySelector('select'); sel.value = n.mode ?? spec.mode;
        sel.onchange = () => { n.mode = +sel.value; if (this.st.lane && this.st.lane.node === n.id && !PARAMS(n).some(p => p.name === this.st.lane.param)) this.st.lane = null; this.renderInsp(); this.updateNodeLabel(n); this.drawLane(); this.edit('mode'); };
        I.append(mb);
      }
      // time guardrails
      if (spec.ports) {
        const b = $('div', 'sp-box'); const tm = n.time;
        b.innerHTML = `<span class="bt">Tempo guardrail</span>
          <select data-t="mode">${TIME_MODES.map(([v, l, d]) => `<option value="${v}" title="${esc(d)}">${l}</option>`).join('')}</select>
          <div style="display:flex;gap:6px;flex-wrap:wrap"><label class="sp-lab">Grid <select data-t="grid">${GRIDS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
          <label class="sp-lab">Fit with <select data-t="quality"><option value="spectral">spectral stretch (keeps pitch)</option><option value="tape">tape speed (pitch moves)</option></select></label></div>
          <span class="sp-lab" data-t="hint"></span>`;
        b.querySelector('[data-t=mode]').value = tm.mode; b.querySelector('[data-t=grid]').value = tm.grid; b.querySelector('[data-t=quality]').value = tm.quality;
        const hint = () => { b.querySelector('[data-t=hint]').textContent = (TIME_MODES.find(t => t[0] === tm.mode) || [])[2] + (spec.stretches && tm.mode === 'free' ? '. This process changes length, so it will drift off the beat.' : '.'); };
        hint(); b.onchange = e => { const k = e.target.dataset.t; if (!k) return; tm[k] = k === 'grid' ? +e.target.value : e.target.value; hint(); this.updateNodeLabel(n); this.edit('time mode'); };
        I.append(b);
      }
      // params
      const pb = $('div', 'sp-box'); pb.innerHTML = `<span class="bt">Parameters${isInst ? ' · tick “wheel” to morph a value with the mod wheel' : ''}</span>`;
      for (const p of PARAMS(n)) { if (HIDDEN.has(p.unit)) continue; pb.append(p.unit === 'bool' ? this.boolRow(n, p) : p.unit === 'enum' ? this.enumRow(n, p) : NOTEY.has(p.unit) ? this.notesRow(n, p) : p.unit === 'numlist' || p.unit === 'text' ? this.textRow(n, p) : p.unit === 'marklist' ? this.markRow(n, p) : this.paramRow(n, p, isInst)); }
      if (!PARAMS(n).length) pb.append($('span', 'sp-lab', 'No parameters in this mode.'));
      I.append(pb);
      // command line
      const cmd = $('details'); cmd.innerHTML = `<summary class="sp-lab">CDP command line</summary><div class="sp-cmd"></div>`; I.append(cmd); this.cmdEl = cmd.querySelector('.sp-cmd'); this.updateCmd(n);
      const del = $('button', '', 'Delete node'); del.onclick = () => this.deleteNode(n); I.append(del);
    }
    // pitch-to-MIDI on this clip: CDP finds the melody; other nodes and Spindles can follow it, or it becomes a MIDI clip
    melodyBox() {
      const m = this.st.melody, b = $('div', 'sp-box');
      const roll = m && m.notes.length ? (() => { const L = Math.max(...m.notes.map(x => x.beat + x.len)), lo = Math.min(...m.notes.map(x => x.pitch)) - 1, hi = Math.max(...m.notes.map(x => x.pitch)) + 1;
        return `<svg viewBox="0 0 300 70" preserveAspectRatio="none" style="width:100%;height:70px;background:#100e0a;border-radius:5px">${m.notes.map(x => `<rect x="${(x.beat / L * 300).toFixed(1)}" y="${((hi - x.pitch) / (hi - lo) * 64 + 2).toFixed(1)}" width="${Math.max(1.5, x.len / L * 300).toFixed(1)}" height="4" rx="1" fill="#e8b04a" opacity="${(x.vel / 127).toFixed(2)}"/>`).join('')}</svg>
          <span class="sp-lab">${m.notes.length} notes · ${NOTE(lo + 1)}–${NOTE(hi - 1)} · from the ${m.take} clip</span>`; })() : `<span class="sp-lab">${m ? 'No clear melody found. It works best on one voice or instrument at a time (singing, a lead line, bass).' : 'Pitch-to-MIDI: CDP’s pitch tracker (repitch getpitch) reads this clip and turns the melody into notes.'}</span>`;
      b.innerHTML = `<span class="bt">Melody</span>${roll}<div class="mode"><button data-x="dry">${m ? 'Re-extract' : 'Extract melody'}</button>${this.i.render ? '<button data-x="processed">from the processed render</button>' : ''}${m && m.notes.length ? '<button data-x="clip">Make MIDI clip</button><button data-x="clear">Clear</button>' : ''}</div>
        ${m && m.notes.length ? '<span class="sp-lab">Any “Follow notes” option in Spindle (pitch sets, note lists, textures, synth-notes lanes) can now pick ♫ this melody.</span>' : ''}`;
      b.onclick = async e => { const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
        if (x === 'clip') { if (!this.i.melodyToClip()) this.i.setStatus('this host can’t create MIDI clips', 'err'); return; }
        if (x === 'clear') { this.st.melody = null; this.i.dc.changed(this.i.regionId, 'melody cleared'); this.renderInsp(); this.edit('melody'); return; }
        e.target.disabled = true; try { await this.i.extractMelody(x); } catch (err) {} this.renderInsp(); this.edit('melody'); };
      return b;
    }
    // a value CDP reads from a text file: a list of numbers, or a code string
    textRow(n, p) {
      const lane = n.params[p.name], row = $('label', 'sp-row');
      const hint = p.unit === 'numlist' ? 'numbers, space separated' : 'text';
      row.innerHTML = `<span class="nm">${esc(nameOf(p))}<span class="un">${hint}</span></span><input type="text" value="${esc(lane.value ?? p.def)}" style="grid-column:2/4;background:#100e0a;border:1px solid var(--line);border-radius:5px;padding:5px 8px;min-height:30px">`;
      const inp = row.querySelector('input'); inp.onchange = () => { lane.value = inp.value; this.updateNodeLabel(n); this.updateCmd(n); this.edit('text'); };
      return row;
    }
    // where segments start: transients in the clip, or the beat grid
    markRow(n, p) {
      const lane = n.params[p.name], row = $('div', 'sp-row'), v = lane.value || 'onsets';
      row.innerHTML = `<span class="nm">${p.single ? 'cut points' : 'heads / tails'}<span class="un">${p.single ? 'times' : 'marks'}</span></span><select style="grid-column:2/4"><option value="onsets" ${v === 'onsets' ? 'selected' : ''}>at each hit (detected onsets)</option><option value="grid" ${v === 'grid' ? 'selected' : ''}>on the beat grid</option></select><span></span>
        ${v === 'grid' ? `<label class="sp-lab" style="grid-column:2/4">every <input type="number" min="0.25" max="16" step="0.25" value="${lane.grid || 1}" style="width:64px"> beats</label>` : `<span class="sp-lab" style="grid-column:2/4">${p.single ? 'The sound is cut at each hit.' : 'Each hit is a “head”; what follows until the next hit is its “tail”.'}</span>`}`;
      row.querySelector('select').onchange = e => { lane.value = e.target.value; this.renderInsp(); this.updateCmd(n); this.updateNodeLabel(n); this.edit('marks'); };
      const g = row.querySelector('input'); if (g) g.onchange = () => { lane.grid = Math.max(0.25, +g.value || 1); this.updateCmd(n); this.edit('grid'); };
      return row;
    }
    enumRow(n, p) {
      const lane = n.params[p.name], row = $('label', 'sp-row');
      row.innerHTML = `<span class="nm">${esc(p.name)}</span><select>${p.options.map(([v, l]) => `<option value="${v}" ${+lane.value === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><span></span>`;
      row.querySelector('select').onchange = e => { lane.value = +e.target.value; this.updateNodeLabel(n); this.updateCmd(n); this.edit('enum'); };
      return row;
    }
    // a set of pitches: typed (C3 E3 G3 or 48 52 55) or followed from a Spindle synth's captured notes
    notesRow(n, p) {
      const lane = n.params[p.name], row = $('div', 'sp-row'), srcs = this.i.dc.noteSources(), field = p.unit === 'pfield';
      const timed = p.unit === 'texdata' || (p.unit === 'notefile' && !['oscdata', 'pitchamp', 'varibank', 'template'].includes(p.format)), rooted = p.format === 'sequence' || p.format === 'semilist';
      if (lane.mode !== 'midi') lane.mode = 'const';
      if (lane.mode === 'midi' && !srcs.some(x => x.id === lane.midi)) lane.midi = srcs[0] && srcs[0].id;
      const kind = { pfield: 'pitch field', pitchlist: 'pitches', texdata: 'notes', notefile: p.format === 'times' ? 'note times' : ['oscdata', 'varibank', 'template', 'pitchamp'].includes(p.format) ? 'chord' : 'notes' }[p.unit];
      const prev = () => { const ns = Core.parseNotes(lane.value); return ns.length ? '→ ' + ns.map(NOTE).join(' ') : p.optional ? 'empty = off (CDP “0”)' : 'type notes, e.g. C3 E3 G3 or 48 52 55'; };
      const follow = { pitchlist: 'uses every pitch the source played', pfield: 'the pitch set changes over time with the chords (#THF)', texdata: 'the texture plays these notes at their times', notefile: p.format === 'oscdata' || p.format === 'pitchamp' ? 'the chord is every pitch the source played' : p.format === 'varibank' || p.format === 'template' ? 'the chord changes whenever the notes do' : 'one event per note, at its time on the timeline' }[p.unit];
      row.innerHTML = `<span class="nm">${esc(nameOf(p))}<span class="un">${kind}</span></span>
        <input type="text" value="${esc(lane.value)}" ${lane.mode === 'midi' ? 'disabled' : ''} placeholder="C3 E3 G3" style="grid-column:2/4;background:#100e0a;border:1px solid var(--line);border-radius:5px;padding:5px 8px;min-height:30px">
        <span></span><div class="mode" style="grid-column:2/4"><button data-m="const" class="${lane.mode === 'const' ? 'on' : ''}">Notes</button>${srcs.length ? `<button data-m="midi" class="${lane.mode === 'midi' ? 'on' : ''}">Follow notes</button>` : ''}
        ${field && lane.mode !== 'midi' ? `<label class="sp-lab"><input type="checkbox" data-oct ${lane.octaves ? 'checked' : ''}> in every octave</label>` : ''}
        ${timed && lane.mode !== 'midi' ? `<label class="sp-lab">one every <input type="number" data-step min="0.125" max="16" step="0.125" value="${lane.step || 1}" style="width:58px"> beats</label>` : ''}
        ${rooted ? `<label class="sp-lab">relative to <input type="text" data-root value="${NOTE(lane.root ?? 60)}" style="width:52px"></label>` : ''}
        ${lane.mode === 'midi' ? `<select data-midi>${srcs.map(x => `<option value="${esc(x.id)}" ${x.id === lane.midi ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select><select data-align><option value="timeline" ${lane.align !== 'start' ? 'selected' : ''}>timeline position</option><option value="start" ${lane.align === 'start' ? 'selected' : ''}>from this clip's start</option></select>` : ''}
        <span class="sp-lab" data-prev>${lane.mode === 'midi' ? follow : esc(prev())}</span></div>`;
      const inp = row.querySelector('input[type=text]');
      inp.oninput = () => { lane.value = inp.value; row.querySelector('[data-prev]').textContent = prev(); };
      inp.onchange = () => { this.updateNodeLabel(n); this.updateCmd(n); this.edit('notes'); };
      row.querySelector('.mode').addEventListener('click', e => { const m = e.target.closest('[data-m]')?.dataset.m; if (!m || m === lane.mode) return; lane.mode = m; this.renderInsp(); this.updateNodeLabel(n); this.edit('notes mode'); });
      const oc = row.querySelector('[data-oct]'); if (oc) oc.onchange = () => { lane.octaves = oc.checked; this.updateCmd(n); this.edit('octaves'); };
      const st = row.querySelector('[data-step]'); if (st) st.onchange = () => { lane.step = Math.max(0.125, +st.value || 1); this.updateCmd(n); this.edit('note step'); };
      const rt = row.querySelector('[data-root]'); if (rt) rt.onchange = () => { const r = Core.parseNotes(rt.value)[0]; if (r != null) lane.root = r; rt.value = NOTE(lane.root ?? 60); this.updateCmd(n); this.edit('root'); };
      const md = row.querySelector('[data-midi]'); if (md) md.onchange = () => { lane.midi = md.value; this.updateCmd(n); this.edit('note source'); this.i.dc.refreshEditors(); };
      const al = row.querySelector('[data-align]'); if (al) al.onchange = () => { lane.align = al.value; this.updateCmd(n); this.edit('align'); };
      return row;
    }
    boolRow(n, p) {
      const lane = n.params[p.name], row = $('label', 'sp-row');
      row.innerHTML = `<span class="nm">${esc(p.name)}<span class="un">${esc(p.flag)}</span></span><span><input type="checkbox" ${+lane.value ? 'checked' : ''}> on</span><span></span>`;
      row.querySelector('input').onchange = e => { lane.value = e.target.checked ? 1 : 0; this.updateCmd(n); this.edit('flag'); };
      return row;
    }
    paramRow(n, p, isInst) {
      const lane = n.params[p.name], row = $('div', 'sp-row' + (this.st.lane && this.st.lane.node === n.id && this.st.lane.param === p.name ? ' act' : ''));
      const synths = this.i.dc.noteSources(), me = this.i.state.uid || this.i.regionId;
      const modes = [['const', 'Fixed']].concat(p.brk ? [['env', 'Envelope'], ['seq', 'Sequence']] : []).concat(p.brk && synths.length ? [['midi', 'Follow notes']] : []).concat(p.brk && isInst ? [['cc', 'CC rec']] : []);
      if (lane.mode === 'midi' && !synths.some(x => x.id === lane.midi)) lane.midi = synths[0] && synths[0].id;
      const step = p.unit === 'int' ? 1 : (p.max - p.min) / 400;
      const shown = nameOf(p, n.mode ?? SPECS[n.type].mode), onlyFixed = modes.length === 1 && !isInst, key = n.id + '/' + p.name;
      const open = lane.mode !== 'const' || (lane.mod && lane.mod.on) || (this.st.open && this.st.open.has(key));
      row.innerHTML = `<span class="nm" title="${esc(p.name)}">${esc(shown)}<span class="un">${UNIT[p.unit] || ''}${shown !== p.name ? ' · ' + esc(p.name) : ''}${p.flag ? ' ' + p.flag : ''}</span>${!onlyFixed && !open ? '<button class="sp-anim" data-open title="Envelope, sequence, follow notes…">∿ move</button>' : ''}</span>
        <input type="range" min="${p.min}" max="${p.max}" step="${step}" value="${lane.value}" ${lane.mode !== 'const' ? 'disabled' : ''}>
        <input type="number" min="${p.min}" max="${p.max}" step="${step}" value="${+(+lane.value).toFixed(3)}" ${lane.mode !== 'const' ? 'disabled' : ''}>
        <span></span><div class="mode" ${onlyFixed || !open ? 'hidden' : ''}>${modes.map(([m, l]) => `<button data-m="${m}" class="${lane.mode === m ? 'on' : ''}">${l}</button>`).join('')}
        ${lane.mode === 'midi' ? `<select data-midi>${synths.map(x => `<option value="${esc(x.id)}" ${x.id === lane.midi ? 'selected' : ''}>${esc(x.name)}${x.id === me ? ' (this one)' : ''}</option>`).join('')}</select><select data-align title="Where the synth's notes land"><option value="timeline" ${lane.align !== 'start' ? 'selected' : ''}>where they are on the timeline</option><option value="start" ${lane.align === 'start' ? 'selected' : ''}>from this clip's start</option></select>` : ''}
        ${lane.mode === 'cc' ? `<select data-cc>${[1, 2, 7, 11, 71, 72, 73, 74, 21, 22, 23, 24].map(c => `<option ${c === lane.cc ? 'selected' : ''} value="${c}">CC${c}</option>`).join('')}</select>` : ''}
        ${isInst ? `<label class="sp-lab" title="Mod wheel moves this value toward the target (snapshot layers in bank mode)"><input type="checkbox" data-w ${lane.mod.on ? 'checked' : ''}> wheel→</label><input type="number" data-wt style="width:64px" min="${p.min}" max="${p.max}" step="${step}" value="${lane.mod.target}" ${lane.mod.on ? '' : 'disabled'}>` : ''}</div>`;
      const [rg, nb] = row.querySelectorAll('input[type=range],input[type=number]:not([data-wt])');
      const setV = v => { lane.value = Math.min(p.max, Math.max(p.min, +v)); rg.value = lane.value; nb.value = +(+lane.value).toFixed(3); this.updateNodeLabel(n); this.updateCmd(n); this.edit('param'); };
      rg.oninput = () => setV(rg.value); nb.onchange = () => setV(nb.value);
      const ob = row.querySelector('[data-open]'); if (ob) ob.onclick = () => { (this.st.open = this.st.open || new Set()).add(key); this.renderInsp(); };
      row.querySelector('.mode').addEventListener('click', e => { const m = e.target.closest('[data-m]')?.dataset.m; if (!m) return;
        lane.mode = m; if (m === 'env' && !lane.points.length) lane.points = [[0, lane.value], [this.i.lengthBeats(), lane.value]];
        this.st.lane = m === 'const' ? (this.st.lane && this.st.lane.node === n.id && this.st.lane.param === p.name ? null : this.st.lane) : { node: n.id, param: p.name };
        this.renderInsp(); this.updateNodeLabel(n); this.drawLane(); this.edit('lane mode'); });
      row.addEventListener('pointerdown', e => { if (lane.mode !== 'const' && !e.target.closest('button,input,select')) { this.st.lane = { node: n.id, param: p.name }; this.renderInsp(); this.drawLane(); } });
      const cc = row.querySelector('[data-cc]'); if (cc) cc.onchange = () => { lane.cc = +cc.value; this.edit('cc lane'); this.drawLane(); };
      const al = row.querySelector('[data-align]'); if (al) al.onchange = () => { lane.align = al.value; this.edit('align'); this.drawLane(); };
      const md = row.querySelector('[data-midi]'); if (md) md.onchange = () => { lane.midi = md.value; this.edit('synth notes lane'); this.drawLane(); this.i.dc.refreshEditors(); };
      const w = row.querySelector('[data-w]'), wt = row.querySelector('[data-wt]');
      if (w) { w.onchange = () => { lane.mod.on = w.checked; wt.disabled = !w.checked; this.edit('wheel'); }; wt.onchange = () => { lane.mod.target = +wt.value; this.edit('wheel'); }; }
      return row;
    }
    inspSource(n) {
      const regs = this.i.regionsForLinking(), I = this.insp;
      const clips = regs.filter(r => r.kind === 'clip'), syn = regs.filter(r => r.kind === 'synth'), opt = r => `<option value="${esc(r.id)}">${esc(r.name)} · ${esc(r.detail)}</option>`;
      I.innerHTML = `<h3>Linked clip</h3><p class="bl">Reads another Spindle through the shared document: a clip with Spindle on it, or a Spindle synth’s captured phrase. No bus, no bouncing: when the source changes, anything linked to it re-renders.</p>
        <div class="sp-box"><label class="sp-lab">Source <select data-s="r"><option value="">choose…</option>${clips.length ? `<optgroup label="Clips">${clips.map(opt).join('')}</optgroup>` : ''}${syn.length ? `<optgroup label="Synths">${syn.map(opt).join('')}</optgroup>` : ''}</select></label>
        <label class="sp-lab">Take <select data-s="t"><option value="dry">dry (clip audio / synth phrase)</option><option value="processed">its processed render</option></select></label>
        ${regs.length ? '' : '<span class="sp-lab">Nothing to link yet. In the host, right-click a clip → Region FX ▸ Spindle (set it to “nothing (source only)” if it shouldn’t be heard), or add a Spindle synth and capture a phrase.</span>'}
        ${syn.length ? '<span class="sp-lab">A synth’s dry take is its captured phrase played by its synth source; the processed take is its phrase render (phrase mode). Capture a phrase on the synth first.</span>' : ''}</div>`;
      const sr = I.querySelector('[data-s=r]'), tk = I.querySelector('[data-s=t]'); sr.value = n.source.regionId || ''; tk.value = n.source.take;
      sr.onchange = () => { n.source.regionId = sr.value || null; this.updateNodeLabel(n); this.edit('link'); }; tk.onchange = () => { n.source.take = tk.value; this.updateNodeLabel(n); this.edit('link'); };
      const del = $('button', '', 'Delete node'); del.onclick = () => this.deleteNode(n); I.append(del);
    }
    updateNodeLabel(n) { const el = this.graph.querySelector(`.sp-node[data-id="${n.id}"] .s`); if (!el) return; const spec = SPECS[n.type];
      const tm = n.time && n.time.mode !== 'free' && spec && spec.ports ? ` <span class="tm">⟲ ${TIME_MODES.find(t => t[0] === n.time.mode)[1]}</span>` : ''; el.innerHTML = esc(this.nodeSummary(n)) + tm; }
    updateCmd(n) {
      if (!this.cmdEl || !SPECS[n.type]) return;
      try {
        const ctx = this.laneCtx(), dummy = { channels: [new Float32Array(1)], sr: this.i.sr };
        const job = Core.buildJob(n, [dummy, dummy], { ...ctx, cc: () => null, layer: null });
        const { lines, brks } = root.SpindleSpecs.commandLines(job);
        this.cmdEl.textContent = lines.join('\n') + (brks.length ? '\n\n' + brks.map(b => `# ${b.file}\n${b.text}`).join('\n') : '') + `\n\n# runs on: ${root.SpindlePlugin.engine().backendFor(n.type)}`;
      } catch (e) { this.cmdEl.textContent = e.message; }
    }

    /* ---------------- lane editor ---------------- */
    laneCtx() {
      const i = this.i;
      if (i.kind === 'regionfx' && i.region) return i.ctx();
      const sb = i.kind === 'instrument' && i.state.mode === 'phrase' ? i.state.phrase.startBeat : 0; return i.tempoCtx(sb);
    }
    laneStart() { const i = this.i; return i.kind === 'regionfx' ? (i.region ? i.region.startBeat : 0) : i.state.mode === 'phrase' ? i.state.phrase.startBeat : 0; }
    activeLane() {
      const L = this.st.lane; if (!L) return null; const n = this.node(L.node); if (!n || !SPECS[n.type]) return null;
      const p = PARAMS(n).find(x => x.name === L.param); const lane = n.params[L.param]; if (!p || !lane || lane.mode === 'const') return null; return { n, p, lane };
    }
    seqRange(p) { return p.pitchy ? [36, 84] : [48, 72]; }
    drawLane() {
      const cv = this.cv, W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
      const dpr = devicePixelRatio || 1; cv.width = W * dpr; cv.height = H * dpr; const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const A = this.activeLane(), LB = Math.max(0.25, this.i.lengthBeats()), x = b => b / LB * W, T = this.i.host.time;
      const sig = T.timeSig(), bar = sig.num * 4 / sig.den;
      g.fillStyle = '#100e0a'; g.fillRect(0, 0, W, H);
      // background audio: dry (dim) and render (thread colour)
      const drawWave = (a, col, alpha) => { if (!a) return; const c = a.channels[0], ctx = this.laneCtx(); g.fillStyle = col; g.globalAlpha = alpha;
        for (let px = 0; px < W; px++) { const s0 = Math.floor(ctx.beatToSec(px / W * LB) * a.sr), s1 = Math.floor(ctx.beatToSec((px + 1) / W * LB) * a.sr); let mn = 0, mx = 0;
          for (let k = s0; k < Math.min(s1, c.length); k += Math.max(1, (s1 - s0) >> 5)) { if (c[k] < mn) mn = c[k]; if (c[k] > mx) mx = c[k]; }
          g.fillRect(px, H / 2 + mn * H * 0.45, 1, Math.max(1, (mx - mn) * H * 0.45)); } g.globalAlpha = 1; };
      if (this.i.kind === 'regionfx') { drawWave(this.i.dc.dry(this.i.regionId), '#a89c88', 0.35); drawWave(this.i.render, '#e0b83a', 0.55); }
      else if (this.st.mode === 'bank' && this.i.bank) { const B = this.i.bank, mid = B.pitches[B.pitches.length >> 1]; drawWave(B.layers[0].get(mid), '#e0b83a', 0.45); if (B.layers.length > 1) drawWave(B.layers[B.layers.length - 1].get(mid), '#4f86d9', 0.35); }
      else if (this.st.mode === 'phrase') { drawWave(this.i.render, '#e0b83a', 0.45); g.fillStyle = '#efe6d633'; for (const n of this.st.phrase.notes) g.fillRect(x(n.beat), H - 6 - ((n.pitch - 36) / 48) * (H - 12), Math.max(2, x(n.len)), 3); }
      // grid
      for (let b = 0; b <= LB + 1e-6; b += 0.25) { const xx = Math.round(x(b)) + .5; g.fillStyle = b % bar < 1e-6 ? '#5d5342' : b % 1 < 1e-6 ? '#2f2a21' : '#1d1a14'; if (W / LB * 0.25 > 5 || b % 1 < 1e-6) g.fillRect(xx, 0, 1, H); }
      g.fillStyle = '#a89c88'; g.font = '10px system-ui'; for (let b = 0; b < LB; b += bar) g.fillText(`bar ${Math.round(b / bar) + 1}`, x(b) + 3, 11);
      // slice markers for the selected node's guardrail
      const sn = this.selNode();
      if (sn && sn.time && SPECS[sn.type] && SPECS[sn.type].ports && (sn.time.mode === 'slice')) { g.strokeStyle = '#d2553f'; g.setLineDash([3, 3]); for (let b = 0; b < LB; b += sn.time.grid) { g.beginPath(); g.moveTo(x(b) + .5, 0); g.lineTo(x(b) + .5, H); g.stroke(); } g.setLineDash([]); }
      if (sn && sn.time && sn.time.mode === 'beatlock' && this.i.kind === 'regionfx') { const a = this.i.dc.dry(this.i.regionId); if (a) { this._on = this._on && this._on.key === a.key ? this._on : { key: a.key, t: Core.onsets(a) };
        const ctx = this.laneCtx(); g.strokeStyle = '#d2553f'; g.setLineDash([3, 3]); for (const t of this._on.t) { const xx = x(ctx.secToBeat(t / a.sr)); g.beginPath(); g.moveTo(xx + .5, 0); g.lineTo(xx + .5, H); g.stroke(); } g.setLineDash([]); } }
      // bar text
      if (!A) { this.laneBar.innerHTML = `<b>Lanes</b><span class="sp-lab">Set a parameter to Envelope, Sequence${this.i.kind === 'instrument' ? ' or CC rec' : ''} to draw over ${this.i.kind === 'regionfx' ? 'the clip' : this.st.mode === 'phrase' ? 'the phrase' : 'each bank note'} here. Red dashes show slice points.</span>`; return; }
      const { n, p, lane } = A, ys = v => H - 8 - (v - p.min) / (p.max - p.min) * (H - 20);
      this.laneBar.innerHTML = `<b>${esc(SPECS[n.type].label)} · ${esc(p.name)}</b><span class="sp-lab">${lane.mode === 'midi' ? `follows that synth’s captured notes, ${lane.align === 'start' ? 'starting at this clip’s start' : 'lined up on the timeline'}; recapture on the synth and this re-renders` : lane.mode === 'env' ? 'click to add · drag to move · right-click to delete' : lane.mode === 'seq' ? (p.pitchy ? 'notes set the value directly (C4 = 0 st)' : 'note height maps to the range') + ' · click to add · drag right for length · right-click to delete · overlapping notes glide' : 'recorded from your controller during the last capture pass'}</span>
        <label class="sp-lab">Snap <select data-l="snap">${GRIDS.map(([v, l]) => `<option value="${v}" ${v === (this.laneSnap || 0.5) ? 'selected' : ''}>${l}</option>`).join('')}</select></label><button data-l="clear">Clear</button>`;
      this.laneBar.onchange = e => { if (e.target.dataset.l === 'snap') this.laneSnap = +e.target.value; };
      this.laneBar.onclick = e => { if (e.target.dataset.l === 'clear') { if (lane.mode === 'env') lane.points = [[0, lane.value], [LB, lane.value]]; if (lane.mode === 'seq') lane.seq = []; this.drawLane(); this.edit('lane'); } };
      if (lane.mode === 'env') {
        g.strokeStyle = '#e0b83a'; g.lineWidth = 2; g.beginPath(); lane.points.forEach(([b, v], k) => k ? g.lineTo(x(b), ys(v)) : g.moveTo(x(b), ys(v))); g.stroke();
        for (const [b, v] of lane.points) { g.fillStyle = '#f3d27a'; g.beginPath(); g.arc(x(b), ys(v), 4.5, 0, 7); g.fill(); }
        g.fillStyle = '#a89c88'; g.fillText(`${fmt(p.max, p)}`, W - 40, 12); g.fillText(`${fmt(p.min, p)}`, W - 40, H - 4);
      } else if (lane.mode === 'seq') {
        const [lo, hi] = this.seqRange(p), rh = (H - 4) / (hi - lo + 1), yp = pt => 2 + (hi - pt) * rh;
        for (let pt = lo; pt <= hi; pt++) if (pt % 12 === 0) { g.fillStyle = '#2b261e'; g.fillRect(0, yp(pt), W, rh); g.fillStyle = '#a89c88'; g.fillText(NOTE(pt), 3, yp(pt) + rh - 1); }
        for (const s of lane.seq) { g.fillStyle = '#d2553f'; g.fillRect(x(s.beat) + 1, yp(s.pitch), Math.max(3, x(s.len) - 2), Math.max(3, rh)); }
      } else if (lane.mode === 'midi') {
        const ns = this.i.dc.notes(lane.midi, this.laneStart(), lane.align) || [], lo = Math.min(...ns.map(q => q.pitch), 48), hi = Math.max(...ns.map(q => q.pitch), 72), rh = (H - 8) / (hi - lo + 1);
        if (!ns.length) { g.fillStyle = '#a89c88'; g.fillText(this.i.dc.synth(lane.midi) && this.i.dc.synth(lane.midi).state.phrase.notes.length ? 'The synth’s phrase doesn’t overlap this clip on the timeline. Switch to “from this clip’s start” to use it anyway.' : 'That synth has no captured phrase yet. On the synth: Phrase render → Arm capture → play → stop.', 12, H / 2); }
        for (const q of ns) { g.fillStyle = '#4f86d9'; g.fillRect(x(q.beat) + 1, 4 + (hi - q.pitch) * rh, Math.max(3, x(q.len) - 2), Math.max(3, rh - 1)); }
      } else if (lane.mode === 'cc') {
        const ev = this.i.state.phrase && this.i.state.phrase.cc[lane.cc]; const ctx = this.laneCtx();
        if (!ev || !ev.length) { g.fillStyle = '#a89c88'; g.fillText(`No CC${lane.cc} recorded yet. Arm Capture, play, and move that control.`, 12, H / 2); }
        else { g.strokeStyle = '#4f86d9'; g.lineWidth = 2; g.beginPath(); ev.forEach((e, k) => { const xx = x(ctx.secToBeat(e.sec)), yy = H - 8 - e.v / 127 * (H - 20); k ? g.lineTo(xx, yy) : g.moveTo(xx, yy); }); g.stroke(); }
      }
    }
    bindLane() {
      const cv = this.cv; let drag = null;
      const at = e => { const r = cv.getBoundingClientRect(), LB = Math.max(0.25, this.i.lengthBeats()); return { b: (e.clientX - r.left) / r.width * LB, y: e.clientY - r.top, H: r.height, W: r.width, LB }; };
      const snap = b => { const s = this.laneSnap || 0.5; return Math.round(b / s) * s; };
      cv.addEventListener('contextmenu', e => { e.preventDefault(); const A = this.activeLane(); if (!A) return; const q = at(e);
        if (A.lane.mode === 'env') { const k = this.nearPt(A, q); if (k >= 0 && A.lane.points.length > 1) A.lane.points.splice(k, 1); }
        if (A.lane.mode === 'seq') { const s = this.seqAt(A, q); if (s) A.lane.seq = A.lane.seq.filter(x => x !== s); }
        this.drawLane(); this.edit('lane'); });
      cv.addEventListener('pointerdown', e => { if (e.button !== 0) return; const A = this.activeLane(); if (!A) return; const q = at(e), { p, lane } = A;
        const vOf = y => Math.min(p.max, Math.max(p.min, p.min + (q.H - 8 - y) / (q.H - 20) * (p.max - p.min)));
        if (lane.mode === 'env') { let k = this.nearPt(A, q); if (k < 0) { lane.points.push([Math.max(0, snap(q.b)), vOf(q.y)]); lane.points.sort((a, b) => a[0] - b[0]); k = this.nearPt(A, q); } drag = { k, vOf }; }
        if (lane.mode === 'seq') { const s = this.seqAt(A, q); if (s) drag = { s, b0: q.b, ol: s.len, len: true };
          else { const [lo, hi] = this.seqRange(p), rh = (q.H - 4) / (hi - lo + 1), pitch = Math.max(lo, Math.min(hi, hi - Math.floor((q.y - 2) / rh)));
            const sn = { beat: Math.max(0, Math.floor(q.b / (this.laneSnap || 0.5)) * (this.laneSnap || 0.5)), len: this.laneSnap || 0.5, pitch }; lane.seq.push(sn); drag = { s: sn, b0: q.b, ol: sn.len, len: true }; } }
        cv.setPointerCapture(e.pointerId); this.drawLane(); });
      cv.addEventListener('pointermove', e => { if (!drag) return; const A = this.activeLane(); if (!A) return; const q = at(e);
        if (drag.k != null && A.lane.mode === 'env') { const pt = A.lane.points[drag.k]; if (!pt) return; pt[0] = Math.max(0, Math.min(q.LB, snap(q.b))); pt[1] = drag.vOf(q.y); A.lane.points.sort((a, b) => a[0] - b[0]); drag.k = A.lane.points.indexOf(pt); }
        if (drag.s) { const s = this.laneSnap || 0.5; drag.s.len = Math.max(s, Math.round((drag.ol + q.b - drag.b0) / s) * s); }
        this.drawLane(); });
      cv.addEventListener('pointerup', () => { if (drag) { drag = null; this.edit('lane'); const n = this.selNode(); if (n) { this.updateNodeLabel(n); this.updateCmd(n); } } });
    }
    nearPt(A, q) { const { p, lane } = A; let best = -1, bd = 10; lane.points.forEach(([b, v], k) => { const dx = (b - q.b) / q.LB * q.W, dy = (q.H - 8 - (v - p.min) / (p.max - p.min) * (q.H - 20)) - q.y, d = Math.hypot(dx, dy); if (d < bd) { bd = d; best = k; } }); return best; }
    seqAt(A, q) { const [lo, hi] = this.seqRange(A.p), rh = (q.H - 4) / (hi - lo + 1), pitch = hi - Math.floor((q.y - 2) / rh); return A.lane.seq.find(s => s.pitch === pitch && q.b >= s.beat && q.b <= s.beat + s.len); }

    /* ---------------- instrument & live-stage row ---------------- */
    renderInstRow() {
      const i = this.i, S = this.st, R = this.instRow; R.innerHTML = '';
      const liveBox = $('div', 'sp-box'); liveBox.innerHTML = `<span class="bt">Live stage · runs after the render, no re-render needed</span>` +
        [['cutoff', 'Cutoff'], ['res', 'Reso'], ['drive', 'Drive']].map(([k, l]) => { const cc = Object.keys(S.ccMap).find(c => S.ccMap[c] === k);
          return `<div class="sp-ctl"><span>${l}</span><input type="range" min="0" max="1" step="0.001" value="${S.live[k]}" data-lv="${k}">${i.kind === 'instrument' ? `<button data-learn="${k}" class="${i.learn === k ? 'on' : ''}">${i.learn === k ? 'move a knob…' : cc ? 'CC' + cc : 'Learn'}</button>` : '<span></span>'}</div>`; }).join('') +
        (i.kind === 'instrument' ? `<div class="sp-ctl"><span>Wheel</span><div class="sp-meter"><i data-wheel style="width:${(i.layerNow || 0) * 100}%"></i></div><span class="sp-lab">CC1 → layers</span></div>` : '');
      liveBox.addEventListener('input', e => { const k = e.target.dataset.lv; if (k) { S.live[k] = +e.target.value; i.liveChanged && i.liveChanged(k); } });   // (VST: sent straight to the audio side)
      liveBox.addEventListener('click', e => { const k = e.target.dataset.learn; if (!k) return; i.learn = i.learn === k ? null : k; i.learnChanged && i.learnChanged(); this.renderInstRow(); });
      const me = i.kind === 'regionfx' ? i.regionId : i.state.uid, what = i.kind === 'regionfx' ? 'clip' : 'synth';
      const users = i.dc.dependents(me).map(d => d.kind === 'regionfx' ? (d.region ? d.region.name : 'a clip') : d.displayName());
      const info = $('div', 'sp-box', `<span class="bt">Links</span><span class="sp-lab">${users.length ? `Read by: ${users.map(esc).join(', ')}. Changing this ${what} re-renders them.`
        : i.kind === 'regionfx' ? 'No other Spindle reads this clip yet. Add a “Linked clip” node elsewhere to use it as a morph source.'
        : 'Other Spindles can read this synth: its phrase as a “Linked clip” source, and its notes through “Follow notes” on any parameter, pitch set or note list.'}</span>`);
      if (i.kind === 'regionfx') { R.append(liveBox, info); return; }
      const modeBox = $('div', 'sp-box');
      const P = S.phrase;
      modeBox.innerHTML = `<span class="bt">Mode</span><div class="sp-tabs"><button data-mode="bank" class="${S.mode === 'bank' ? 'on' : ''}">1 · Note bank (play live)</button><button data-mode="phrase" class="${S.mode === 'phrase' ? 'on' : ''}">3 · Phrase render</button></div>
        ${S.mode === 'phrase' ? `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><button data-cap class="${P.capture ? 'on' : ''}">${P.capture ? '● Armed: press Play' : 'Arm capture'}</button><button data-clr>Clear</button>
          <span class="sp-lab">${P.notes.length ? `${P.notes.length} notes from bar ${Math.round(P.startBeat / 4) + 1}, ${P.lenBeats} beats` : 'Nothing captured yet. Arm, then play your MIDI clip (or play live) and stop.'}</span></div>`
          : `<span class="sp-lab">Each key in the range is rendered through the graph ${S.bank.layers} time(s), once per mod-wheel layer. The wheel crossfades layers live.</span>`}`;
      modeBox.addEventListener('click', e => {
        const m = e.target.dataset.mode; if (m && m !== S.mode) { S.mode = m; this.refresh(); this.edit('mode'); }
        if (e.target.hasAttribute('data-cap')) { P.capture = !P.capture; i.captureChanged && i.captureChanged(); this.renderInstRow(); }
        if (e.target.hasAttribute('data-clr')) { P.notes = []; P.cc = {}; P.lenBeats = 0; i.render = null; this.refresh(); this.edit('clear'); }
      });
      const B = S.bank, keys = []; for (let n = 24; n <= 108; n++) keys.push(n);
      const synth = $('div', 'sp-box', `<span class="bt">Synth source · CDP synth wave</span>
        <div class="sp-ctl"><span>Wave</span><select data-s="wave"><option value="1">sine</option><option value="2">square</option><option value="3">sawtooth</option><option value="4">ramp</option></select><span></span></div>
        <div class="sp-ctl"><span>Level</span><input type="range" min="0.05" max="1" step="0.01" value="${S.synth.amp}" data-s="amp"><span></span></div>`);
      synth.querySelector('[data-s=wave]').value = S.synth.wave;
      synth.addEventListener('change', e => { const k = e.target.dataset.s; if (k) { S.synth[k] = +e.target.value; this.edit('synth'); } });
      const bank = $('div', 'sp-box', `<span class="bt">Note bank</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><label class="sp-lab">From <select data-b="lo">${keys.map(n => `<option value="${n}">${NOTE(n)}</option>`).join('')}</select></label>
        <label class="sp-lab">to <select data-b="hi">${keys.map(n => `<option value="${n}">${NOTE(n)}</option>`).join('')}</select></label>
        <label class="sp-lab">every <select data-b="step">${[1, 2, 3, 4, 6, 12].map(s => `<option value="${s}">${s} st</option>`).join('')}</select></label></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><label class="sp-lab">Wheel layers <input type="number" min="1" max="8" data-b="layers" value="${B.layers}" style="width:56px"></label>
        <label class="sp-lab">Note length <select data-b="noteBeats">${[0.5, 1, 2, 4, 8].map(s => `<option value="${s}">${s} beats</option>`).join('')}</select></label>
        <label class="sp-lab">Release <input type="number" min="0.01" max="4" step="0.05" data-b="release" value="${B.release}" style="width:64px">s</label></div>`);
      ['lo', 'hi', 'step', 'noteBeats'].forEach(k => bank.querySelector(`[data-b=${k}]`).value = B[k]);
      bank.addEventListener('change', e => { const k = e.target.dataset.b; if (!k) return; B[k] = Math.max(k === 'layers' ? 1 : -1e9, Math.min(k === 'layers' ? 8 : 1e9, +e.target.value)); if (B.lo > B.hi) [B.lo, B.hi] = [B.hi, B.lo];
        const cnt = Math.floor((B.hi - B.lo) / B.step + 1) * B.layers; bank.querySelector('.bt').textContent = `Note bank · ${cnt} renders`; if (k !== 'release') this.edit('bank'); else i.liveChanged && i.liveChanged('release'); this.drawLane(); });
      R.append(modeBox, synth); if (S.mode === 'bank') R.append(bank); R.append(liveBox, info);
    }
    liveTick() {
      const w = this.instRow.querySelector('[data-wheel]'); if (w) w.style.width = ((this.i.layerNow || 0) * 100) + '%';
      for (const k of ['cutoff', 'res', 'drive']) { const s = this.instRow.querySelector(`[data-lv=${k}]`); if (s && document.activeElement !== s) s.value = this.st.live[k]; }
      if (this.i.learn === null && this.instRow.querySelector('[data-learn].on')) this.renderInstRow();
    }
  }
  root.SpindleEditor = SpindleEditor;
})(window);
