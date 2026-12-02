// Мост между проигрывателем игр студии (engine/player: game.html, chat.html) и сайтом VirtFlirt.
// Подключается в обеих страницах сразу после /quest-common.js — это единственная правка их HTML.
// Сам движок (quest-*.js) не меняется, поэтому новую версию пакета можно копировать как есть.
//
// Что делает:
//  - адреса проигрывателя /api/game/<id>/… → API сайта /api-proxy/games/<id>/… с токеном пользователя;
//  - кнопка «Все свидания» ведёт на витрину /games;
//  - коллекция (открытые кадры, финалы, секреты) хранится в аккаунте: подтягивается при старте,
//    сохраняется при каждом изменении;
//  - финал-заглушка «продолжение по подписке» (без Premium) не попадает в коллекцию и ведёт на /subscription;
//  - отказ сервера (не 18+, режим SFW) показывается понятным сообщением.
(function () {
  "use strict";
  var HOME = "/games";
  var PAYWALL = "paywall";
  var PROGRESS = "virtflirt.quest.progress.";
  var GAME = location.pathname.split("/")[2] || "";
  var API = "/api-proxy/games/" + encodeURIComponent(GAME);
  var origFetch = window.fetch.bind(window);
  var store = window.localStorage;
  var origSetItem = Storage.prototype.setItem;

  var lang = function () {
    return window.QuestCommon && QuestCommon.lang() === "en" ? "en" : "ru";
  };
  var TXT = {
    ru: {
      premium: "Оформить Premium",
      adult: "Игры-свидания доступны только пользователям 18+.",
      sfw: "Игры-свидания — контент 18+. Включите режим NSFW в настройках сайта.",
      back: "К свиданиям",
      stop: "Свидание прервано: эту тему здесь не обсуждают.",
      player: "Игрок",
      coachTitle: "Разбор тренера",
    },
    en: {
      premium: "Get Premium",
      adult: "Dating games are available to users 18+ only.",
      sfw: "Dating games are 18+ content. Turn on NSFW mode in the site settings.",
      back: "Back to dates",
      stop: "The date is over: this topic is off limits here.",
      player: "Player",
      coachTitle: "Coach's take",
    },
  };
  var t = function (k) {
    return TXT[lang()][k];
  };

  // Кнопка «Все свидания» проигрыватель берёт из window.QUEST_HOME — страница ставит "/", мы держим "/games".
  try {
    Object.defineProperty(window, "QUEST_HOME", { get: function () { return HOME; }, set: function () {}, configurable: true });
  } catch (e) { /* старый браузер — останется "/" */ }

  // ─── Токен пользователя сайта (как в apps/web/lib/api.ts) ──────────────────
  function jwtExp(tok) {
    try {
      var p = tok.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(p)).exp * 1000;
    } catch (e) {
      return 0;
    }
  }
  var tokenOnce = null;
  function token() {
    if (tokenOnce) return tokenOnce;
    tokenOnce = (async function () {
      var access = store.getItem("accessToken"), refresh = store.getItem("refreshToken");
      if (!access) return null;
      if (jwtExp(access) > Date.now() + 60000) return access;
      if (!refresh) return null;
      try {
        var r = await origFetch("/api-proxy/auth/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: refresh }),
        });
        if (!r.ok) return null;
        var d = await r.json();
        origSetItem.call(store, "accessToken", d.accessToken);
        origSetItem.call(store, "refreshToken", d.refreshToken);
        return d.accessToken;
      } catch (e) {
        return null;
      }
    })();
    return tokenOnce;
  }

  async function api(path, init) {
    init = Object.assign({}, init || {});
    var h = new Headers(init.headers || {});
    var tok = await token();
    if (tok) h.set("Authorization", "Bearer " + tok);
    init.headers = h;
    return origFetch(API + path, init);
  }

  // ─── Коллекция в аккаунте ──────────────────────────────────────────────────
  var progressKey = null;
  var pushTimer = null;
  var asSet = function (a) { return Array.isArray(a) ? a : []; };
  function merge(a, b) {
    var u = function (x, y) { return Array.from(new Set(asSet(x).concat(asSet(y)))); };
    return { seen: u(a.seen, b.seen), ends: u(a.ends, b.ends), secrets: u(a.secrets, b.secrets),
             runs: Math.max(a.runs || 0, b.runs || 0) };
  }
  function readLocal() {
    try { return JSON.parse(store.getItem(progressKey)) || {}; } catch (e) { return {}; }
  }
  async function pullProgress(questId) {
    progressKey = PROGRESS + questId;
    if (!(await token())) return;
    try {
      var r = await api("/progress");
      if (!r.ok) return;
      var merged = merge(readLocal(), await r.json());
      origSetItem.call(store, progressKey, JSON.stringify(merged));
    } catch (e) { /* без синхронизации — играем на локальном */ }
  }
  function pushProgress(keepalive) {
    clearTimeout(pushTimer);
    pushTimer = null;
    if (!progressKey || !store.getItem("accessToken")) return;
    api("/progress", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ collection: readLocal() }),
      keepalive: !!keepalive,
    }).catch(function () {});
  }
  Storage.prototype.setItem = function (k, v) {
    origSetItem.call(this, k, v);
    if (this === store && progressKey && k === progressKey) {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(pushProgress, 1500);
    }
  };
  window.addEventListener("pagehide", function () { if (pushTimer) pushProgress(true); });

  // ─── Сообщение вместо игры ─────────────────────────────────────────────────
  function blocker(text) {
    var show = function () {
      var d = document.createElement("div");
      d.setAttribute("style", "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;" +
        "padding:24px;background:#0d0a12;color:#fff;font:16px/1.5 system-ui,sans-serif;text-align:center");
      d.innerHTML = '<div style="max-width:420px"><p style="margin:0 0 18px">' + text + '</p>' +
        '<a class="vf-btn lg" href="' + HOME + '">' + t("back") + "</a></div>";
      document.body.appendChild(d);
    };
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
  }

  // ─── Адреса проигрывателя → API сайта ──────────────────────────────────────
  window.QUEST_API = "/api/game/" + GAME; // страница перезапишет тем же значением
  window.fetch = async function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    var m = /^\/api\/game\/[^/?#]+\/(play|hear|ai|final)(\?.*)?$/.exec(url);
    if (!m) return origFetch(input, init);
    if (m[1] === "hear" && init && typeof init.body === "string") {
      try { init = Object.assign({}, init, { body: JSON.stringify(Object.assign({ lang: lang() }, JSON.parse(init.body))) }); }
      catch (e) { /* как есть */ }
    }
    var res = await api("/" + m[1] + (m[2] || ""), init);
    if (m[1] !== "play") return res;
    if (!res.ok) {
      var err = {};
      try { err = await res.clone().json(); } catch (e) { /* пусто */ }
      if (err.error === "GAME_ADULT_ONLY") blocker(t("adult"));
      else if (err.error === "GAME_NSFW_MODE") blocker(t("sfw"));
      return res;
    }
    try {
      var data = await res.clone().json();
      AI = !!data.ai;
      // коллекцию из аккаунта кладём в localStorage до того, как страница создаст QuestCommon.Progress
      await pullProgress(data.quest.id);
    } catch (e) { /* играем без синхронизации */ }
    return res;
  };

  // ─── Живой ИИ в режиме «свой текст» (ЖИВОЙ-ИИ.md) ──────────────────────────
  // Сервер (POST /games/<id>/ai) собирает карточку сцены, спрашивает модель и решает, что делать; здесь —
  // только показать решение движком проигрывателя и помнить состояние сцены (запас, оценки, разговор, память).
  var AI = false;
  var Eng = window.QuestEngine;
  var cur = null;                  // движок текущего прохождения
  var memory = [];                 // факты об игроке за всё свидание (до 12)
  var scene = { node: null, remaining: null, deltaSum: 0, logStart: 0 };
  var lastShot = null;             // кадр на экране — чтобы её слова не спорили с картинкой
  var ownTurns = 0;                // сколько раз игрок писал своими словами (для живого финала)

  if (Eng) {
    var origInit = Eng.prototype.init, origEnter = Eng.prototype.enter, origSayMsgs = Eng.prototype.say;
    Eng.prototype.init = function () {
      cur = this; memory = []; lastShot = null; ownTurns = 0;
      scene = { node: null, remaining: null, deltaSum: 0, logStart: 0 };
      return origInit.apply(this, arguments);
    };
    Eng.prototype.enter = function () {
      scene = { node: null, remaining: null, deltaSum: 0, logStart: this.S ? this.S.log.length : 0 };
      return origEnter.apply(this, arguments);
    };
    Eng.prototype.say = function (msgs) {
      for (var i = 0; i < (msgs || []).length; i++) if (msgs[i].img && this.shown(msgs[i])) lastShot = msgs[i].img;
      return origSayMsgs.apply(this, arguments);
    };
  }

  function typing(on) {
    var st = document.getElementById("status");
    if (st) {   // «Переписка»: строка статуса под именем
      if (on) { st.textContent = QuestCommon.T("печатает…"); st.classList.add("typing"); }
      else if (st.classList.contains("typing")) { st.textContent = QuestCommon.T("онлайн"); st.classList.remove("typing"); }
      return;
    }
    var k = document.getElementById("coach");   // «Игра»: строка тренера над ответами
    if (k && on) { k.innerHTML = "<span>" + QuestCommon.esc(cur.Q.heroine.name) + " " + QuestCommon.T("печатает…") + "</span>"; k.className = "on"; }
  }

  var origHear = QuestCommon.hear;
  async function byWords(eng, text, onHeard, res) {   // запасной путь — как QuestCommon.hear
    if (onHeard) onHeard(res);
    var list = eng.visible();
    if (res.kind === "choice" && list[res.index]) { eng.heardAs = list[res.index].text; await eng.choose(list[res.index], text); }
    else { eng.heardAs = null; await eng.react(text, res.react); }
    return res;
  }

  QuestCommon.hear = async function (eng, text, onHeard) {
    if (!AI || eng.busy) return origHear.apply(this, arguments);
    var nodeId = eng.nodeId, node = eng.node;
    if (scene.node !== nodeId) scene.node = nodeId;
    var name = eng.Q.heroine.name;
    var history = eng.S.log.slice(scene.logStart).map(function (l) {
      return [l.who === "her" ? name : t("player"), l.text, !!l.act];
    });
    var d;
    typing(true);
    try {
      var r = await window.fetch("/api/game/" + GAME + "/ai", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang: lang(), node: nodeId, flags: Array.from(eng.S.flags), shot: lastShot, memory: memory,
          history: history, remaining: scene.remaining, delta_sum: scene.deltaSum,
          meter_value: node.meter ? eng.S.meters[node.meter] : 0, text: text }),
      });
      if (!r.ok) throw new Error("ai " + r.status);
      d = await r.json();
    } catch (e) {
      typing(false);
      return origHear.apply(this, arguments);   // сервер недоступен — простая программа по словам
    }
    typing(false);
    ownTurns++;
    if (d.action === "fallback") return byWords(eng, text, onHeard, d.fallback);

    (d.remember || []).forEach(function (f) {
      if (memory.indexOf(f) < 0) memory.push(f);
    });
    if (memory.length > 12) memory = memory.slice(-12);
    (d.flags || []).forEach(function (f) { eng.S.flags.add(f); });
    var say = (d.say || []).map(function (m) { return { text: m.text, act: !!m.act }; });
    if (onHeard) onHeard({ kind: d.action === "choice" ? "choice" : "talk" });

    if (d.action === "choice") {
      var c = eng.visible()[d.choice - 1];
      if (c) {
        eng.heardAs = c.text;
        // её короткая реплика о его детали — после ответа сценария
        return eng.choose(Object.assign({}, c, { reply: (c.reply || []).concat(say) }), text);
      }
    }
    if (d.action === "bridge" && d.next && eng.Q.nodes[d.next]) {   // уводит сама: без очков в сцену по умолчанию
      eng.busy = true; eng.heardAs = null;
      eng.S.log.push({ who: "me", text: text });
      await eng.call("me", text, null);
      await eng.say(say);
      return eng.enter(d.next);
    }
    if (d.action === "stop") {
      eng.busy = true;
      blocker(t("stop"));
      return { kind: "stop" };
    }
    // stay / react: её слова, шкала сцены, остаёмся
    if (say.length && d.img) say[0].img = d.img;
    scene.remaining = typeof d.remaining === "number" ? d.remaining : scene.remaining;
    scene.deltaSum = typeof d.delta_sum === "number" ? d.delta_sum : scene.deltaSum;
    eng.heardAs = null;
    await eng.react(text, { say: say, delta: d.delta || 0 });
    return { kind: d.action };
  };

  // Живой финал: её последнее сообщение и разбор тренера вместо текста сценария (если игрок писал сам).
  async function liveFinal(kind) {
    if (!AI || !ownTurns || !cur) return;
    var S = cur.S;
    var moves = S.log.filter(function (l) { return l.who === "me"; }).slice(-10).map(function (l) { return "«" + l.text + "»"; })
      .concat(S.notes.map(function (n) { return (n.delta > 0 ? "+ " : n.delta < 0 ? "− " : "") + n.text; }));
    try {
      var r = await window.fetch("/api/game/" + GAME + "/final", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang: lang(), kind: kind, memory: memory, moves: moves }),
      });
      var f = r.ok ? await r.json() : {};
      var card = document.getElementById("finalCard");
      var p = card && card.querySelector(".vf-text");
      if (!f.mia || !p) return;
      p.textContent = f.mia;
      if (f.coach) {
        var c = document.createElement("div");
        c.className = "qc-hint-txt";
        c.innerHTML = "<span><b>" + QuestCommon.esc(t("coachTitle")) + ":</b> " + QuestCommon.esc(f.coach) + "</span>";
        p.insertAdjacentElement("afterend", c);
      }
    } catch (e) { /* остаётся текст сценария */ }
  }

  // ─── Финал «продолжение по подписке» и ссылки финала ────────────────────────
  function decorateFinal(paywall) {
    setTimeout(function () {
      var card = document.getElementById("finalCard");
      if (!card) return;
      card.querySelectorAll('a[href="/"]').forEach(function (a) { a.setAttribute("href", HOME); });
      if (!paywall) return;
      var stars = card.querySelector(".vf-stars");
      if (stars) stars.remove();
      var btns = card.querySelector(".btns");
      if (btns && !btns.querySelector("[data-premium]")) {
        var a = document.createElement("a");
        a.className = "vf-btn lg";
        a.href = "/subscription";
        a.setAttribute("data-premium", "1");
        a.textContent = "⭐ " + t("premium");
        btns.insertBefore(a, btns.firstChild);
      }
    }, 0);
  }

  // Переключатель «Игра / Переписка» на стартовом экране ведёт на адреса студии (/quest/game, /quest) —
  // на сайте это /play/<id>/game|chat.
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var m = /^\/quest(\/game)?\/?(\?.*)?$/.exec(a.getAttribute("href") || "");
    if (!m) return;
    e.preventDefault();
    location.href = "/play/" + GAME + "/" + (m[1] ? "game" : "chat") + (m[2] || "");
  }, true);

  var Base = window.QuestCommon && QuestCommon.Progress;
  if (Base) {
    QuestCommon.Progress = class extends Base {
      constructor(Q) {
        // заглушка «продолжение платно» — не финал игры: в счёт коллекции её не берём
        var nodes = {};
        for (var id in Q.nodes) if (!(Q.nodes[id].end && Q.nodes[id].end.kind === PAYWALL)) nodes[id] = Q.nodes[id];
        super(Object.assign({}, Q, { nodes: nodes }));
      }
      markEnd(kind) {
        if (kind === PAYWALL) {
          this.runEnd = null;
          this.endIsNew = false;
          decorateFinal(true);
          return;
        }
        decorateFinal(false);
        setTimeout(function () { liveFinal(kind); }, 0);
        return super.markEnd(kind);
      }
    };
  }
})();
