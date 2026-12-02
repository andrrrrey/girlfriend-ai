// Звук квеста для «Переписки» и «Игры»: музыка и фон по месту, звуки событий, озвучка Мии, мелодия финала.
// Что где звучит — в сценарии (Q.audio: stages, endings, loops; у реплик — sfx), адреса файлов — /api/quest → audio.
// Браузер разрешает звук только после нажатия — страница вызывает unlock() на кнопке «Начать».
(function (root) {
  const KEY = "virtflirt.quest.sound";
  const FADE = 1200;

  // Место → [музыка, фон]: побеждает самое длинное совпадающее начало названия места.
  function pick(stages, stage) {
    let best = null;
    for (const s of stages || []) if (stage && stage.startsWith(s[0]) && (!best || s[0].length > best[0].length)) best = s;
    return best ? [best[1], best[2]] : [null, null];
  }
  // Какая мелодия у финала: тайный — своя, хороший — счастливая, остальные — грустная.
  function ending(spec, end) {
    const e = (spec && spec.endings) || {};
    if ((e.secret || []).includes(end.kind)) return "end_secret";
    return end.stars >= (e.good_min_stars || 4) ? "end_good" : "end_bad";
  }

  class QuestAudio {
    constructor(Q, urls, store = (typeof localStorage !== "undefined" ? localStorage : null)) {
      this.spec = (Q && Q.audio) || {};
      this.urls = Object.assign({ voice: {}, music: {}, ambience: {}, sfx: {} }, urls || {});
      this.store = store;
      let saved = {};
      try { saved = JSON.parse(store && store.getItem(KEY)) || {}; } catch (e) { saved = {}; }
      // on — весь звук; voiceOn / musicOn / sfxOn — голос, музыка, звуки с фоном места — по отдельности
      this.set = Object.assign({ on: true, music: 0.4, voice: 1, sfx: 0.7, voiceOn: true, musicOn: true, sfxOn: true }, saved);
      this.unlocked = false; this.ducked = false;
      this.tracks = { music: null, ambience: null };   // {name, el}
      this.loops = {}; this.voiceEl = null; this.voiceDone = null;
      this.now = { music: null, ambience: null, voice: null, sfx: [] };   // что звучит — для проверок
    }
    save() { try { this.store && this.store.setItem(KEY, JSON.stringify(this.set)); } catch (e) { /* без сохранения */ } }
    _audio(url, vol, loop) {
      if (typeof Audio === "undefined" || !url) return null;
      const a = new Audio(url); a.loop = !!loop; a.volume = Math.max(0, Math.min(1, vol));
      if (this.unlocked && this.set.on) a.play().catch(() => {});
      return a;
    }
    _fade(el, to, ms = FADE, then) {
      if (!el) return;
      clearInterval(el._fade);
      const from = el.volume, t0 = Date.now();
      el._fade = setInterval(() => {
        const k = Math.min(1, (Date.now() - t0) / ms);
        el.volume = Math.max(0, Math.min(1, from + (to - from) * k));
        if (k >= 1) { clearInterval(el._fade); if (then) then(); }
      }, 50);
    }
    _vol(kind) {
      if (!this.set.on) return 0;
      if (kind === "music") return this.set.musicOn ? this.set.music * (this.ducked ? 0.45 : 1) : 0;
      return this.set.sfxOn ? this.set.sfx * 0.55 : 0;   // фон места — вместе со звуками
    }
    _track(kind, name) {
      const cur = this.tracks[kind];
      if (cur && cur.name === name) return;
      if (cur) { const old = cur.el; this._fade(old, 0, FADE, () => old && old.pause()); }
      this.tracks[kind] = null; this.now[kind] = name;
      const url = name && this.urls[kind][name];
      if (!url) return;
      const el = this._audio(url, 0, true);
      this.tracks[kind] = { name, el };
      this._fade(el, this._vol(kind));
    }

    unlock() {
      this.unlocked = true;
      if (!this.set.on) return;
      for (const k of ["music", "ambience"]) { const t = this.tracks[k]; if (t && t.el) t.el.play().catch(() => {}); }
    }
    stage(text) { const [m, a] = pick(this.spec.stages, text); this._track("music", m); this._track("ambience", a); }
    sfx(name) {
      if (!name || !this.urls.sfx[name]) return;
      this.now.sfx.push(name);
      if (this.set.on && this.set.sfxOn) this._audio(this.urls.sfx[name], this.set.sfx, false);
    }
    loop(name, on) {
      const cur = this.loops[name];
      if (on && !cur && this.set.sfxOn && this.urls.sfx[name]) this.loops[name] = this._audio(this.urls.sfx[name], this.set.sfx * 0.8, true);
      if (!on && cur) { this._fade(cur, 0, 600, () => cur.pause()); delete this.loops[name]; }
    }
    // Её реплика: звук события и голос. Обещание выполняется, когда она договорила (или сразу, если звука нет).
    say(m) {
      if (m.sfx) this.sfx(m.sfx);
      if (m.act || !m.text) return Promise.resolve();
      return this.voice(m.text);
    }
    voice(text) {
      this.stopVoice();
      const url = this.urls.voice[text];
      this.now.voice = url ? text : null;
      if (!url || !this.set.on || !this.set.voiceOn || !this.unlocked || this.set.voice <= 0 || typeof Audio === "undefined")
        return Promise.resolve();
      return new Promise(done => {
        const el = new Audio(url); el.volume = this.set.voice;
        this.voiceEl = el; this.voiceDone = done;
        this.ducked = true; if (this.tracks.music) this._fade(this.tracks.music.el, this._vol("music"), 300);
        const fin = () => { if (this.voiceEl === el) this.stopVoice(); else done(); };
        el.onended = fin; el.onerror = fin;
        el.play().catch(fin);
      });
    }
    stopVoice() {
      const el = this.voiceEl, done = this.voiceDone;
      this.voiceEl = null; this.voiceDone = null;
      if (el) { el.onended = el.onerror = null; el.pause(); }
      if (this.ducked) { this.ducked = false; if (this.tracks.music) this._fade(this.tracks.music.el, this._vol("music"), 600); }
      if (done) done();
    }
    meter(name, delta, value) {
      if (name === "self") this.loop("heartbeat", value >= 85);
      if (delta > 0) this.sfx("up"); else if (delta < 0) this.sfx("down");
    }
    final(end) {
      this.stopVoice(); for (const n of Object.keys(this.loops)) this.loop(n, false);
      this._track("ambience", null); this._track("music", null);
      const name = ending(this.spec, end); this.now.music = name;
      if (this.urls.music[name] && this.set.on && this.set.musicOn) this._audio(this.urls.music[name], Math.min(1, this.set.music * 1.6), false);
    }
    _refresh() {
      for (const k of ["music", "ambience"]) {
        const t = this.tracks[k];
        if (!t || !t.el) continue;
        if (this.set.on && this.unlocked) t.el.play().catch(() => {});
        this._fade(t.el, this._vol(k), 400);
      }
    }
    toggle(on = !this.set.on) {
      this.set.on = on; this.save();
      if (!on) { this.stopVoice(); for (const n of Object.keys(this.loops)) this.loop(n, false); }
      this._refresh();
      return on;
    }
    // Голос / музыку / звуки — выключить или включить по отдельности (kind: "voice" | "music" | "sfx").
    enable(kind, on) {
      this.set[kind + "On"] = on; this.save();
      if (!on && kind === "voice") this.stopVoice();
      if (!on && kind === "sfx") for (const n of Object.keys(this.loops)) this.loop(n, false);
      this._refresh();
    }
    volume(kind, v) {
      this.set[kind] = v; this.save();
      for (const k of ["music", "ambience"]) { const t = this.tracks[k]; if (t && t.el) t.el.volume = this._vol(k); }
    }
    // Блок «Звук» для окна настроек: весь звук вкл/выкл, и голос, музыка, звуки — у каждого свой выключатель и громкость.
    controls() {
      const QC = root.QuestCommon, T = this.T || (QC && QC.T) || (x => x);
      const I = (n, s) => (root.QuestIcons ? root.QuestIcons.svg(n, s) : "");
      const box = document.createElement("div");
      const row = (k, icon, label) => `<div class="vf-row">${I(icon)}<span class="grow">${label}</span>
        <input type="range" class="vf-range" min="0" max="100" value="${Math.round(this.set[k] * 100)}" data-k="${k}">
        <input type="checkbox" class="vf-switch" data-on="${k}" ${this.set[k + "On"] ? "checked" : ""}></div>`;
      box.innerHTML = `<div class="vf-label">${T("Звук")}</div>
        <label class="vf-row">${I("volume")}<span class="grow">${T("Весь звук")}</span>
          <input type="checkbox" class="vf-switch qa-on" ${this.set.on ? "checked" : ""}></label>
        <div class="qa-parts">${row("voice", "mic", T("Голос Мии"))}${row("music", "music", T("Музыка"))}${row("sfx", "bell", T("Звуки и фон"))}</div>`;
      const parts = box.querySelector(".qa-parts");
      const dim = () => { parts.style.opacity = this.set.on ? 1 : 0.4; };
      box.querySelector(".qa-on").onchange = e => { this.toggle(e.target.checked); dim(); if (this.onToggle) this.onToggle(this.set.on); };
      box.querySelectorAll("input[data-on]").forEach(c => c.onchange = () => this.enable(c.dataset.on, c.checked));
      box.querySelectorAll("input[type=range]").forEach(r => r.oninput = () => this.volume(r.dataset.k, r.value / 100));
      dim();
      return box;
    }
    // «Со звуком» / «Без звука» (тот же выключатель, что значок звука вверху).
    startControl() {
      const QC = root.QuestCommon, T = this.T || (QC && QC.T) || (x => x);
      const I = (n, s) => (root.QuestIcons ? root.QuestIcons.svg(n, s) : "");
      const box = document.createElement("div");
      const draw = () => {
        box.innerHTML = `<div class="vf-seg"><button data-on="1" class="${this.set.on ? "on" : ""}">${I("volume", 18)}${T("Со звуком")}</button>
          <button data-on="0" class="${this.set.on ? "" : "on"}">${I("mute", 18)}${T("Без звука")}</button></div>`;
        box.querySelectorAll("button").forEach(b => b.onclick = () => {
          this.toggle(b.dataset.on === "1"); draw(); if (this.onToggle) this.onToggle(this.set.on);
        });
      };
      draw();
      return box;
    }
  }
  QuestAudio.pick = pick;
  QuestAudio.ending = ending;
  root.QuestAudio = QuestAudio;
  if (typeof module !== "undefined") module.exports = QuestAudio;
})(typeof window !== "undefined" ? window : globalThis);
