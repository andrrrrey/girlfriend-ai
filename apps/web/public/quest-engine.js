// Движок квеста для страниц «Игра» и «Живая переписка». Правила те же, что в app/quest.py (simulate):
// ответ меняет шкалу узла на delta (в пределах 0–100), ставит флаг, флаги прячут и открывают ответы,
// шлюзы ведут по шкале или флагу. Страница даёт обработчики ui — как показывать; движок решает, что дальше.
// Бросок настроения («roll») ставит случайный флаг; ответ с «by» меняется от флага; реплика с «act» — её действие.
//   ui.stage(text), ui.meter(name, delta, value), ui.say(msg, isNewPhoto), ui.me(text), ui.coach(text, delta),
//   ui.choices(list, node), ui.final(end, state) — все необязательные, кроме choices и final.
(function (root) {
  const clamp = v => Math.max(0, Math.min(100, v));

  class QuestEngine {
    constructor(quest, ui) { this.Q = quest; this.ui = ui; this.busy = false; }

    get node() { return this.Q.nodes[this.nodeId]; }

    init() {
      this.S = { meters: {}, flags: new Set(), seen: [], notes: [], log: [], meter: null };
      for (const [m, v] of Object.entries(this.Q.meters)) this.S.meters[m] = v.start;
    }

    start() { this.init(); return this.enter(this.Q.start); }

    // Начать с любой сцены (студия: «пройти отсюда»); неизвестная сцена — с начала.
    startAt(id) { this.init(); return this.enter(this.Q.nodes[id] ? id : this.Q.start); }

    // Ответ или реплика с условием: «if» — только при флаге, «unless» — только без него.
    shown(item) { const f = this.S.flags; return (!item.if || f.has(item.if)) && (!item.unless || !f.has(item.unless)); }

    // Ответ с поправкой на настроение Мии: c.by[флаг] подменяет delta / reply / coach / also, если флаг стоит.
    resolve(c) {
      for (const [flag, over] of Object.entries(c.by || {})) {
        if (this.S.flags.has(flag)) { const r = { ...c, ...over }; delete r.by; return r; }
      }
      return c;
    }

    visible(node = this.node) { return (node.choices || []).filter(c => this.shown(c)).map(c => this.resolve(c)); }

    // Бросок настроения: случайный исход (rollPick — подменить для проверок и ?mood= на странице).
    roll(options) { return this.rollPick ? this.rollPick(options) : options[Math.floor(Math.random() * options.length)]; }

    gate(node) {
      for (const r of node.goto) {
        if (r.if && !this.S.flags.has(r.if)) continue;
        if ("min" in r && this.S.meters[r.meter] < r.min) continue;
        return r.next;
      }
    }

    async call(name, ...args) { if (this.ui[name]) await this.ui[name](...args); }

    async say(msgs) {
      for (const m of msgs || []) {
        if (!this.shown(m)) continue;
        const isNew = !!m.img && !this.S.seen.includes(m.img);
        if (isNew) this.S.seen.push(m.img);
        if (m.text) this.S.log.push({ who: "her", text: m.text, act: !!m.act });
        await this.call("say", m, isNew);
      }
    }

    async enter(id) {
      let node = this.Q.nodes[id];
      while (node.goto || node.roll) {
        if (node.roll) { this.S.flags.add(this.roll(node.roll)); id = node.next; } else id = this.gate(node);
        node = this.Q.nodes[id];
      }
      this.nodeId = id;
      if (node.stage) await this.call("stage", node.stage);
      if (node.meter) { this.S.meter = node.meter; await this.call("meter", node.meter, 0, this.S.meters[node.meter]); }
      await this.say(node.say);
      if (node.end) return this.ui.final(node.end, this.S);
      this.busy = false;
      return this.ui.choices(this.visible(node), node);
    }

    // also — дополнительные шкалы ({self: +12}): в постели ход двигает и её удовольствие, и его возбуждение.
    async score(delta, coach, also) {
      const m = this.node.meter, before = this.S.meters[m];
      this.S.meters[m] = clamp(before + (delta || 0));
      if (coach) this.S.notes.push({ text: coach, delta: delta || 0 });
      await this.call("meter", m, this.S.meters[m] - before, this.S.meters[m]);
      for (const [name, d] of Object.entries(also || {})) {
        const b = this.S.meters[name];
        this.S.meters[name] = clamp(b + d);
        await this.call("meter", name, this.S.meters[name] - b, this.S.meters[name]);
      }
      if (coach) await this.call("coach", coach, delta || 0);
    }

    // Ответ из сценария. own — что игрок написал своими словами (живая переписка), иначе текст ответа.
    async choose(c, own) {
      if (this.busy) return; this.busy = true;
      const text = own || c.text;
      this.S.log.push({ who: "me", text });
      await this.call("me", text, c);
      if (c.set) this.S.flags.add(c.set);
      await this.score(c.delta, c.coach, c.also);
      await this.say(c.reply);
      return this.enter(c.next);
    }

    // Ход не по сценарию (грубость, пошлость раньше времени, непонятно): её реакция, шкала, тот же шаг.
    async react(own, r) {
      if (this.busy) return; this.busy = true;
      this.S.log.push({ who: "me", text: own });
      await this.call("me", own, null);
      await this.score(r.delta, r.coach);
      await this.say(r.say);
      this.busy = false;
      return this.ui.choices(this.visible(), this.node);
    }
  }

  root.QuestEngine = QuestEngine;
  if (typeof module !== "undefined") module.exports = QuestEngine;
})(typeof window !== "undefined" ? window : globalThis);
