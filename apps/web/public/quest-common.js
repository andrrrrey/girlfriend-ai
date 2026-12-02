// Общее для «Переписки» (/quest) и «Игры» (/quest/game): стартовый экран, окно «мне 18», настройки, язык, коллекция.
// Оформление — как на virtflirt.ai: переменные и классы vf-* в app/ui/quest_theme.css, значки — app/ui/quest_icons.js.
// Язык: русский или английский — на стартовом экране (или ?lang=en). Сценарий сервер отдаёт уже на нужном языке
// (/api/quest?lang=en); подписи интерфейса переводит T() по словарю EN («как по-русски» → «по-английски»).
// Как отвечать — в настройках: готовые варианты (кнопки) или свой текст (живая переписка; понимает сервер
// /api/quest/hear, на сайте — ИИ).
(function (root) {
  const KEY = "virtflirt.quest.settings";
  const ADULT = "virtflirt.adult";   // подтвердил «мне есть 18» — больше не спрашиваем
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const plain = t => t.replace(/\[([^\]]+)\]/g, "*$1*");
  const I = (name, size, opt) => (root.QuestIcons ? root.QuestIcons.svg(name, size, opt) : "");
  // подписи из сценария (настроение и т.п.) показываем без смайликов — в интерфейсе только значки
  const noEmoji = s => String(s).replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF\uFE0F\u200D]/gu, "").replace(/\s{2,}/g, " ").trim();

  // ---------- Язык интерфейса ----------
  const EN = {
    // способ ответа, настройки, свой текст
    "Выбираешь один из 2–4 готовых ответов. Быстро и понятно.": "Pick one of 2–4 ready-made replies. Quick and easy.",
    "Пишешь ей что угодно своими словами — она понимает по смыслу. Застрял — нажми на лампочку.":
      "Write anything in your own words — she gets the meaning. Stuck? Tap the light bulb.",
    "EN_ONLY_BUTTONS": "In English you reply with ready-made answers for now. On the site, an AI will understand your own words.",
    "Готовые ответы": "Ready replies", "Свой текст": "Own words", "Настройки": "Settings", "Закрыть": "Close",
    "Как отвечать": "How to reply", "Игра": "Game", "Подсказки тренера": "Coach tips", "Без пауз": "No pauses",
    "Живые видео": "Live video",
    "Готово": "Done", "Подсказки": "Hints", "Напиши ей…": "Write to her…", "Отправить": "Send", "ошибка": "error",
    "Язык": "Language",
    // звук (app/ui/quest_audio.js)
    "Звук": "Sound", "Весь звук": "All sound", "Голос Мии": "Mia's voice", "Музыка": "Music", "Звуки и фон": "Sounds & ambience",
    "Со звуком": "With sound", "Без звука": "Muted",
    // стартовый экран и окно «мне 18»
    "Интерактивное свидание": "Interactive date", "Ей нравится": "She likes", "Её отталкивает": "Turn-offs", "Вид": "View",
    "Переписка": "Chat", "Начать свидание": "Start the date", "Все демо": "All demos", "В студию": "To the studio", "Все свидания": "All dates", "Студия": "Studio",
    "Как отвечать, тренер и звук — в настройках.": "How to reply, coach tips and sound — in settings.",
    "Только для взрослых": "Adults only",
    "Здесь откровенные сцены между взрослыми. Подтвердите, что вам есть 18 лет.":
      "This game contains explicit scenes between adults. Please confirm that you are 18 or older.",
    "Мне есть 18": "I'm 18 or older", "Уйти": "Leave",
    // коллекция
    "Финалы {a}/{b}": "Endings {a}/{b}", "Секреты {a}/{b}": "Secrets {a}/{b}", "Фото {a}/{b}": "Photos {a}/{b}",
    " (в этот раз {n})": " (this time {n})", " (+{n} новых)": " (+{n} new)", "НОВЫЙ": "NEW", "Твоя коллекция": "Your collection",
    "Секреты — особые ответы, которые появляются, если раньше запомнил что-то о ней или сделал для неё. Расспрашивай, угощай, заботься — и они откроются.":
      "Secrets are special replies that appear if you remembered something about her earlier or did something for her. Ask questions, treat her, take care of her — and they'll unlock.",
    "Её настроение в этот раз: <b>{m}</b>. В следующий раз оно может быть другим — и лучшие ответы тоже.":
      "Her mood this time: <b>{m}</b>. Next time it may be different — and so will the best replies.",
    // обе страницы: шапка, финал, альбом
    "Свидание — переписка": "Date — chat", "Свидание — игра": "Date — game", "Загрузка…": "Loading…",
    "Квест не найден.": "Quest not found.", "онлайн": "online", "Альбом": "Album", "Сначала": "Start over",
    "История разговора": "Conversation history", "Новое фото": "New photo", "Заинтересованность": "Interest",
    "Твоё возбуждение: дойдёт до 100 раньше её пика — кончишь первым":
      "Your arousal: if it hits 100 before her peak, you'll come first",
    "Ты — не кончи раньше неё": "You — don't come before she does",
    "Фото за это свидание: {n}": "Photos this date: {n}", "Что сработало": "What worked",
    "Что можно лучше": "What could be better", "Пройти ещё раз": "Play again", "Альбом фото": "Photo album",
    "Собрано {a} из {b} за все прохождения.": "Collected {a} of {b} across all playthroughs.",
    "Разные ответы и секреты открывают разные фото.": "Different replies and secrets unlock different photos.",
    "НОВОЕ": "NEW", "НОВОЕ ФОТО": "NEW PHOTO", "Назад": "Back", "История": "History", "Ты: ": "You: ",
    "Мия поняла тебя как: «{t}»": "Mia understood you as: “{t}”",
    // «Переписка»
    "отправляет фото…": "sending a photo…", "печатает…": "typing…", "Без пауз «печатает…»": "No “typing…” pauses",
    "От неё зависит, позовёт ли она тебя к себе.": "It decides whether she invites you over.",
    "Новая шкала. От неё зависит, дойдёт ли до спальни.": "New bar. It decides whether you make it to the bedroom.",
    "Новая шкала. От неё зависит, дойдёт ли она до пика.": "New bar. It decides whether she reaches her peak.",
    // «Игра»
    "в альбоме {a} из {b}": "{a} of {b} in the album", "Секрет!": "Secret!",
    "Быстрый текст (без печати по буквам)": "Fast text (no letter-by-letter typing)",
    "скучает": "bored", "присматривается": "sizing you up", "увлечена": "into you", "без ума от тебя": "crazy about you",
    "держит дистанцию": "keeping her distance", "немного смущена": "a little flustered", "хочет тебя": "wants you",
    "сгорает от желания": "burning with desire", "только начинает": "just getting started", "тает": "melting",
    "дрожит": "trembling", "на грани": "on the edge"
  };
  let LANG = "ru";
  // Подпись на выбранном языке; {a} в тексте — подстановки из vars.
  function T(text, vars) {
    let out = (LANG === "en" && EN[text]) || (text === "EN_ONLY_BUTTONS" ? "" : text);
    for (const k in vars || {}) out = out.split("{" + k + "}").join(vars[k]);
    return out;
  }
  // Готовая разметка страницы (шапка, подсказки на кнопках) → на выбранный язык.
  function localize(rootEl) {
    if (LANG === "ru" || typeof document === "undefined") return;
    if (EN[document.title]) document.title = EN[document.title];
    document.documentElement.lang = LANG;
    for (const el of rootEl.querySelectorAll("[title],[placeholder]")) {
      for (const a of ["title", "placeholder"]) if (el.hasAttribute(a) && EN[el.getAttribute(a)]) el.setAttribute(a, EN[el.getAttribute(a)]);
    }
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.nodeValue.trim();
      if (t && EN[t]) n.nodeValue = n.nodeValue.replace(t, EN[t]);
    }
  }
  // Для проверки без рук: ?script=N — сама пишет N фраз своими словами
  const SCRIPT = ["Привет! Ты ещё красивее, чем на фото. Держи, это тебе 🌹", "А ты чем увлекаешься? Расскажи о себе",
                  "Я тоже буду клубничное. И я угощаю!", "Покажи свои рисунки, очень хочу посмотреть",
                  "Ты красивая в этом платье", "Я ничего не видел, честно 😇", "*беру её за руку* мне с тобой очень хорошо"];

  // Части, которых нет в общем файле оформления: подсказки и поле своего текста, коллекция, стартовый экран, окно «18+».
  const CSS = `
  .qc-hint-txt { font:500 12.5px/1.5 var(--vf-font); color:var(--vf-muted); margin-top:8px; display:flex; gap:7px; align-items:flex-start; }
  .qc-hint-txt .vf-i { color:var(--vf-pink-soft); margin-top:1px; }
  .qc-hints { display:none; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
  .qc-hints.on { display:flex; }
  .qc-hint { font:500 13px var(--vf-font); padding:7px 11px; border-radius:var(--vf-r); border:1px dashed rgba(249,91,173,.55);
             background:var(--vf-pink-bg); color:var(--vf-pink-soft); cursor:pointer; text-align:left; }
  .qc-row { display:flex; gap:8px; align-items:center; }
  .qc-input { flex:1; min-width:0; height:44px; padding:0 14px; border-radius:var(--vf-r); border:1px solid var(--vf-border);
              background:var(--vf-surface-2); color:var(--vf-text); font:500 15px var(--vf-font); outline:none; }
  .qc-input:focus { border-color:var(--vf-pink); }
  .qc-send { flex:0 0 44px; height:44px; border:0; border-radius:var(--vf-r); background:var(--vf-grad); color:#fff;
             display:grid; place-items:center; cursor:pointer; }
  .qc-input:disabled, .qc-send:disabled { opacity:.45; }
  .qc-prog { margin:14px 0 4px; }
  .qc-ends { display:grid; grid-template-columns:repeat(auto-fill,minmax(210px,1fr)); gap:8px; margin-top:10px; }
  .qc-end { border-radius:var(--vf-r); padding:10px 12px; background:var(--vf-surface-2); border:1px solid var(--vf-border);
            font:500 13px/1.4 var(--vf-font); color:var(--vf-muted); }
  .qc-end b { display:flex; align-items:center; gap:6px; font-size:14px; color:var(--vf-text); margin-top:4px; }
  .qc-end.got { border-color:rgba(249,91,173,.45); }
  .qc-end.now { box-shadow:0 0 0 1px var(--vf-pink) inset; }
  .qc-end.lock b { color:var(--vf-text-2); } .qc-end.lock .vf-i { color:var(--vf-muted); }
  /* стартовый экран */
  .qi { min-height:100%; background:var(--vf-bg); color:var(--vf-text); font-family:var(--vf-font); }
  .qi-bar { position:sticky; top:0; z-index:2; }
  .qi-bar a { display:flex; align-items:center; }
  .qi-main { max-width:1040px; margin:0 auto; padding:28px 20px 40px; display:grid; gap:28px; }
  @media (min-width:820px) { .qi-main { grid-template-columns:minmax(280px,380px) 1fr; align-items:start; } }
  .qi-hero { position:relative; border-radius:var(--vf-r-card); overflow:hidden; border:1px solid var(--vf-border); }
  .qi-hero img { display:block; width:100%; aspect-ratio:15/16; object-fit:cover; }
  .qi-hero .tag { position:absolute; left:10px; top:10px; padding:4px 8px; border-radius:var(--vf-r-btn); background:rgba(9,9,9,.75);
                  border:1px solid var(--vf-border); font:700 11px var(--vf-font); letter-spacing:.08em; }
  .qi-about { margin:0 0 4px; color:var(--vf-text-2); font:500 15px/1.5 var(--vf-font); }
  .qi-about b { color:var(--vf-text); }
  .qi-info > .vf-label { margin:18px 0 8px; }
  .qi-start { margin-top:22px; }
  .qi-note { margin:14px 0 0; }
  /* окно «мне 18» */
  .qc-gate { text-align:center; padding:26px 24px 22px; }
  .qc-gate .ico { width:56px; height:56px; margin:0 auto 12px; border-radius:50%; display:grid; place-items:center;
                  color:var(--vf-pink-soft); background:var(--vf-pink-bg); border:1px solid rgba(249,91,173,.4); }
  .qc-gate h3 { margin:0 0 8px; font:700 22px var(--vf-font); }
  .qc-gate p { margin:0 0 18px; color:var(--vf-text-2); font:500 14px/1.5 var(--vf-font); }
  .qc-gate .vf-btn + .vf-btn { margin-top:8px; }`;
  let styled = false;
  function style() {
    if (styled || typeof document === "undefined") return;
    const s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s); styled = true;
  }

  const MODE_TEXT = {
    buttons: "Выбираешь один из 2–4 готовых ответов. Быстро и понятно.",
    text: "Пишешь ей что угодно своими словами — она понимает по смыслу. Застрял — нажми на лампочку."
  };
  // Звёзды финала: залитые — заработанные, контурные — остальные до пяти
  const starsHTML = (n, max = 5, size = 22) => `<span class="vf-stars">${
    Array.from({ length: max }, (_, i) => i < n ? I("star", size, { fill: true }) : I("star", size, { cls: "dim" })).join("")}</span>`;

  const QuestCommon = {
    SCRIPT, esc, plain, T, EN, localize, I, noEmoji, starsHTML,
    lang: () => LANG,
    setLang(l) { LANG = l === "en" ? "en" : "ru"; },

    load() {
      let s = {};
      try { s = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { s = {}; }
      const p = new URLSearchParams(location.search);
      if (p.get("answers")) s.answers = p.get("answers");
      const fromUrl = p.get("lang");
      const lang = (fromUrl || s.lang) === "en" ? "en" : "ru";
      QuestCommon.setLang(lang);
      const answers = s.answers === "text" ? "text" : "buttons";
      // по-английски пока только готовые ответы (свой текст на сайте будет понимать ИИ); русский выбор не теряется
      const out = { answers: lang === "en" ? "buttons" : answers, answersRu: answers, coach: s.coach !== false,
                    fast: !!s.fast, lang };
      if (fromUrl) QuestCommon.save(out);
      return out;
    },
    save(s) {
      const keep = Object.assign({}, s, { answers: s.lang === "en" ? s.answersRu || "buttons" : s.answers });
      delete keep.answersRu;
      try { localStorage.setItem(KEY, JSON.stringify(keep)); } catch (e) { /* без сохранения */ }
    },

    // Язык — пилюля RU / EN (как SFW / NSFW на сайте): выбор запоминается, страница открывается заново на этом языке.
    langControl(s) {
      style();
      const box = document.createElement("div");
      box.className = "vf-pill"; box.title = T("Язык");
      box.innerHTML = `<button data-l="ru" class="${s.lang === "ru" ? "on" : ""}">RU</button>
        <button data-l="en" class="${s.lang === "en" ? "on" : ""}">EN</button>`;
      box.querySelectorAll("button").forEach(b => b.onclick = () => {
        if (b.dataset.l === s.lang) return;
        if (s.lang === "ru") s.answersRu = s.answers;
        s.lang = b.dataset.l; QuestCommon.save(s);
        const p = new URLSearchParams(location.search); p.delete("lang");
        location.href = location.pathname + (p.toString() ? "?" + p.toString() : "");
      });
      return box;
    },

    // Переключатель «Как отвечать» (в настройках)
    modeControl(s, onChange) {
      style();
      const box = document.createElement("div");
      const draw = () => {
        const en = LANG === "en";
        box.innerHTML = `<div class="vf-seg">
            <button data-m="buttons" class="${s.answers === "buttons" ? "on" : ""}">${I("list", 18)}${T("Готовые ответы")}</button>
            <button data-m="text" class="${s.answers === "text" ? "on" : ""}"${en ? " disabled" : ""}>${I("pen", 18)}${T("Свой текст")}</button></div>
          <div class="qc-hint-txt">${en ? T("EN_ONLY_BUTTONS") : T(MODE_TEXT[s.answers])}</div>`;
        box.querySelectorAll("button").forEach(b => b.onclick = () => {
          if (b.disabled) return;
          s.answers = b.dataset.m; QuestCommon.save(s); draw(); onChange && onChange(s);
        });
      };
      draw();
      return box;
    },

    // Окно настроек. onChange вызывается сразу при каждом изменении.
    openSettings(s, onChange, extra = {}) {
      style();
      const over = document.createElement("div");
      over.className = "vf-over";
      over.innerHTML = `<div class="vf-modal">
        <div class="vf-modal-head"><h3>${T("Настройки")}</h3>
          <button class="vf-icon-btn qc-x" title="${T("Закрыть")}">${I("close", 18)}</button></div>
        <div class="vf-label">${T("Как отвечать")}</div><div class="qc-mode"></div>
        <div class="vf-label">${T("Игра")}</div>
        <label class="vf-row">${I("coach")}<span class="grow">${T("Подсказки тренера")}</span>
          <input type="checkbox" class="vf-switch qc-coach" ${s.coach ? "checked" : ""}></label>
        <label class="vf-row">${I("fast")}<span class="grow">${esc(T(extra.fastLabel || "Без пауз"))}</span>
          <input type="checkbox" class="vf-switch qc-fast" ${s.fast ? "checked" : ""}></label>
        ${extra.video ? `<label class="vf-row">${I("play")}<span class="grow">${T("Живые видео")}</span>
          <input type="checkbox" class="vf-switch qc-video" ${s.video !== false ? "checked" : ""}></label>` : ""}
        <div class="qc-snd"></div>
        <button class="vf-btn block qc-done" style="margin-top:18px">${T("Готово")}</button></div>`;
      over.querySelector(".qc-mode").appendChild(QuestCommon.modeControl(s, onChange));
      if (extra.audio) over.querySelector(".qc-snd").appendChild(extra.audio.controls());
      over.querySelector(".qc-coach").onchange = e => { s.coach = e.target.checked; QuestCommon.save(s); onChange && onChange(s); };
      over.querySelector(".qc-fast").onchange = e => { s.fast = e.target.checked; QuestCommon.save(s); onChange && onChange(s); };
      if (extra.video) over.querySelector(".qc-video").onchange = e => { s.video = e.target.checked; QuestCommon.save(s); onChange && onChange(s); };
      const close = () => { over.remove(); if (extra.onClose) extra.onClose(); };
      over.querySelector(".qc-done").onclick = close;
      over.querySelector(".qc-x").onclick = close;
      over.onclick = e => { if (e.target === over) close(); };
      document.body.appendChild(over);
    },


    // Режим проверки в студии (?review=1): полоса внизу — сцена, переход к любой сцене, комментарий к месту.
    reviewBar(getNode, api, Q) {
      style();
      const css = document.createElement("style");
      css.textContent = `.qc-review{position:fixed;left:0;right:0;bottom:0;z-index:70;display:flex;gap:8px;align-items:center;
        flex-wrap:wrap;padding:8px 12px;background:rgba(18,18,18,.96);border-top:1px solid var(--vf-border);font:13px var(--vf-font)}
        .qc-review select{max-width:240px;background:var(--vf-surface-2);color:var(--vf-text);border:1px solid var(--vf-border);
        border-radius:4px;padding:6px}.qc-review .grow{flex:1;color:var(--vf-muted)}
        .qc-cbox{display:flex;flex-direction:column;gap:10px}.qc-cbox textarea{min-height:110px;background:var(--vf-surface-2);
        color:var(--vf-text);border:1px solid var(--vf-border);border-radius:8px;padding:10px;font:14px var(--vf-font)}`;
      document.head.appendChild(css);
      const bar = document.createElement("div");
      bar.className = "qc-review";
      const nodes = Object.entries(Q.nodes).filter(([, n]) => n.stage || n.end);
      bar.innerHTML = `<b>Проверка</b><span class="grow qc-where"></span>
        <select class="qc-jump"><option value="">Перейти к сцене…</option>${nodes.map(([id, n]) =>
          `<option value="${esc(id)}">${esc((n.stage || (n.end ? "Финал: " + n.end.title : "")) + " · " + id)}</option>`).join("")}</select>
        <button class="vf-btn qc-cmt">${I("pen", 16)}Комментарий к этому месту</button>`;
      document.body.appendChild(bar);
      const where = () => { const id = getNode(); const n = id && Q.nodes[id]; return id ? `Сцена: ${id}${n && n.stage ? " · " + n.stage : ""}` : ""; };
      setInterval(() => { bar.querySelector(".qc-where").textContent = where(); }, 500);
      bar.querySelector(".qc-jump").onchange = e => {
        if (!e.target.value) return;
        const p = new URLSearchParams(location.search); p.set("review", "1"); p.set("from", e.target.value);
        location.search = p.toString();
      };
      bar.querySelector(".qc-cmt").onclick = () => {
        const id = getNode();
        const over = document.createElement("div");
        over.className = "vf-over"; over.style.zIndex = 80;
        over.innerHTML = `<div class="vf-modal qc-cbox"><div class="vf-modal-head"><h3>Комментарий</h3></div>
          <div class="vf-muted">${esc(where() || "Начало игры")}</div>
          <textarea placeholder="Что не так или что изменить?"></textarea>
          <div style="display:flex;gap:8px"><button class="vf-btn qc-save">Сохранить</button><button class="vf-btn ghost qc-no">Отмена</button></div></div>`;
        document.body.appendChild(over);
        over.querySelector("textarea").focus();
        over.querySelector(".qc-no").onclick = () => over.remove();
        over.querySelector(".qc-save").onclick = async () => {
          const text = over.querySelector("textarea").value.trim();
          if (!text) return;
          const r = await fetch(api + "/comment", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ target: { kind: "node", ref: id || Q.start, lang: LANG }, text }) });
          over.querySelector(".qc-cbox").innerHTML = r.ok ? `<h3>Сохранено</h3><div class="vf-muted">Комментарий виден в студии.</div>`
            : `<h3>Не сохранилось</h3>`;
          setTimeout(() => over.remove(), 1200);
        };
      };
    },

    // Окно «мне есть 18» — один раз (ответ запоминается). Проверки без рук (?auto, ?script, ?demo) его не видят.
    ageGate(onOk) {
      const p = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
      let ok = false;
      try { ok = localStorage.getItem(ADULT) === "1"; } catch (e) { ok = false; }
      if (ok || p.get("auto") || p.get("script") || p.get("demo")) { if (onOk) onOk(); return; }
      style();
      const over = document.createElement("div");
      over.className = "vf-over"; over.style.zIndex = 60;
      over.innerHTML = `<div class="vf-modal qc-gate"><div class="ico">${I("shield", 26)}</div>
        <h3>${T("Только для взрослых")}</h3>
        <p>${T("Здесь откровенные сцены между взрослыми. Подтвердите, что вам есть 18 лет.")}</p>
        <button class="vf-btn lg block qc-yes">${T("Мне есть 18")}</button>
        <button class="vf-btn ghost block qc-no">${I("logout", 18)}${T("Уйти")}</button></div>`;
      over.querySelector(".qc-yes").onclick = () => {
        try { localStorage.setItem(ADULT, "1"); } catch (e) { /* спросим в следующий раз */ }
        over.remove(); if (onOk) onOk();
      };
      over.querySelector(".qc-no").onclick = () => { if (history.length > 1) history.back(); else location.href = "about:blank"; };
      document.body.appendChild(over);
    },

    // Стартовый экран — общий для «Игры» и «Переписки»: шапка как на сайте (логотип, звук, язык, настройки),
    // фото Мии, кто она, вид «Игра / Переписка», большая кнопка «Начать свидание», коллекция.
    // o: { Q, img, view: "game"|"chat", s, audio, P, onStart, onSettings }
    intro(box, o) {
      style();
      const h = o.Q.heroine, en = LANG === "en";
      const lang = en ? "?lang=en" : "";
      const view = (key, href, icon, label) => key === o.view
        ? `<button class="on">${I(icon, 18)}${T(label)}</button>` : `<a href="${href}${lang}">${I(icon, 18)}${T(label)}</a>`;
      const logo = root.QuestIcons ? root.QuestIcons.logo() : "VirtFlirt";
      box.innerHTML = `<div class="qi">
        <div class="vf-topbar qi-bar"><a href="${(typeof window !== "undefined" && window.QUEST_HOME) || "/"}" title="${T("Студия")}">${logo}</a><span class="vf-sp"></span>
          <button class="vf-icon-btn qi-snd" title="${T("Звук")}"></button><span class="qi-lang"></span>
          <button class="vf-icon-btn qi-set" title="${T("Настройки")}">${I("settings")}</button></div>
        <div class="qi-main">
          <div class="qi-hero"><img src="${o.img}" alt=""><span class="tag">18+</span></div>
          <div class="qi-info">
            <div class="vf-label">${T("Интерактивное свидание")}</div>
            <h1 class="vf-h1"><span class="acc">${esc(o.Q.title)}</span></h1>
            <p class="qi-about"><b>${esc(h.name)}, ${h.age}</b> · ${esc(h.about)}</p>
            <div class="vf-label">${T("Ей нравится")}</div>
            <div class="vf-chips">${h.likes.map(x => `<span class="vf-chip good">${esc(x)}</span>`).join("")}</div>
            <div class="vf-label">${T("Её отталкивает")}</div>
            <div class="vf-chips">${h.dislikes.map(x => `<span class="vf-chip bad">${esc(x)}</span>`).join("")}</div>
            <div class="vf-label">${T("Вид")}</div>
            <div class="vf-seg">${view("game", "/quest/game", "game", "Игра")}${view("chat", "/quest", "chat", "Переписка")}</div>
            <button class="vf-btn lg block qi-start">${I("heart", 20)}${T("Начать свидание")}</button>
            ${o.P.summaryHTML()}
            <div class="qc-hint-txt qi-note">${I("settings", 14)}<span>${T("Как отвечать, тренер и звук — в настройках.")}
              ${en ? T("EN_ONLY_BUTTONS") : ""}</span></div>
          </div>
        </div></div>`;
      const snd = box.querySelector(".qi-snd");
      const drawSnd = () => { const on = o.audio.set.on; snd.innerHTML = I(on ? "volume" : "mute"); snd.classList.toggle("off", !on); };
      snd.onclick = () => { o.audio.toggle(); drawSnd(); if (o.audio.onToggle) o.audio.onToggle(o.audio.set.on); };
      drawSnd();
      box.querySelector(".qi-lang").appendChild(QuestCommon.langControl(o.s));
      box.querySelector(".qi-set").onclick = () => o.onSettings && o.onSettings(drawSnd);
      box.querySelector(".qi-start").onclick = () => o.onStart && o.onStart();
      return { redrawSound: drawSnd };
    },

    // Поле «свой текст» с подсказками-лампочкой (подсказки — те же готовые ответы, нажатие = выбрать его).
    textBox(box, list, opt) {
      style();
      box.innerHTML = `<div class="qc-hints${opt.hintsOpen ? " on" : ""}">${list.map((c, i) =>
          `<button class="qc-hint" data-n="${i}">${esc(plain(c.text))}</button>`).join("")}</div>
        <div class="qc-row"><button class="vf-icon-btn qc-ico" title="${T("Подсказки")}" style="height:44px;min-width:44px">${I("hint")}</button>
          <input class="qc-input" placeholder="${T("Напиши ей…")}" maxlength="500" autocomplete="off">
          <button class="qc-send" title="${T("Отправить")}">${I("send", 18)}</button></div>`;
      const input = box.querySelector(".qc-input"), send = box.querySelector(".qc-send"), hints = box.querySelector(".qc-hints");
      const lock = on => { input.disabled = on; send.disabled = on; };
      const go = () => { const t = input.value.trim(); if (!t || input.disabled) return; lock(true); opt.onSend(t); };
      send.onclick = go;
      input.addEventListener("keydown", e => { if (e.key === "Enter") go(); });
      box.querySelector(".qc-ico").onclick = () => hints.classList.toggle("on");
      hints.querySelectorAll(".qc-hint").forEach(b => b.onclick = () => { lock(true); opt.onChip(list[b.dataset.n]); });
      if (opt.focus) input.focus();
      return { input, send: go };
    },

    // Свой текст → ход сценария. eng.heardAs — как Мия поняла фразу (для строки тренера).
    // onHeard(res) вызывается до её ответа — например, чтобы открыть подсказки, если она не поняла.
    async hear(eng, text, onHeard) {
      const r = await fetch(((typeof window !== "undefined" && window.QUEST_API) || "/api/quest") + "/hear", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node: eng.nodeId, text, flags: [...eng.S.flags] }) });
      const res = await r.json();
      if (!r.ok) throw new Error(res.error || T("ошибка"));
      if (onHeard) onHeard(res);
      const list = eng.visible();
      if (res.kind === "choice") { eng.heardAs = list[res.index].text; await eng.choose(list[res.index], text); }
      else { eng.heardAs = null; await eng.react(text, res.react); }
      return res;
    }
  };

  // ---------- Коллекция между прохождениями: фото, финалы, секретные ответы ----------
  const memory = {};   // если браузер не даёт сохранять (и для проверки в node)
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return memory[k] || null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { memory[k] = v; } }
  };
  // Все финалы сценария (по одному на вид), от лучшего к худшему
  const endsOf = Q => {
    const seen = new Set(), out = [];
    for (const n of Object.values(Q.nodes)) if (n.end && !seen.has(n.end.kind)) { seen.add(n.end.kind); out.push(n.end); }
    return out.sort((a, b) => b.stars - a.stars);
  };
  // Секретный ответ — тот, что открывается, только если раньше узнал или сделал что-то («if» в сценарии)
  const secretsOf = Q => Object.entries(Q.nodes).flatMap(([id, n]) =>
    (n.choices || []).filter(c => c.if).map(c => id + "|" + c.text));

  class Progress {
    constructor(Q) {
      this.Q = Q; this.key = "virtflirt.quest.progress." + Q.id;
      let d = {};
      try { d = JSON.parse(store.get(this.key)) || {}; } catch (e) { d = {}; }
      this.seen = new Set(d.seen || []); this.ends = new Set(d.ends || []); this.secrets = new Set(d.secrets || []);
      this.runs = d.runs || 0;
      this.startRun();
    }
    startRun() { this.runSeen = new Set(); this.runNewSeen = new Set(); this.runSecrets = new Set(); this.runEnd = null; this.endIsNew = false; }
    save() {
      store.set(this.key, JSON.stringify({ seen: [...this.seen], ends: [...this.ends], secrets: [...this.secrets],
                                           runs: this.runs }));
    }
    markSeen(shot) {
      if (!shot || !this.Q.shots[shot]) return;
      this.runSeen.add(shot);
      if (!this.seen.has(shot)) { this.seen.add(shot); this.runNewSeen.add(shot); this.save(); }
    }
    markSecret(nodeId, c) {
      if (!c || !c.if) return;
      const k = nodeId + "|" + c.text;
      this.runSecrets.add(k);
      if (!this.secrets.has(k)) { this.secrets.add(k); this.save(); }
    }
    markEnd(kind) {
      this.runEnd = kind; this.endIsNew = !this.ends.has(kind);
      this.ends.add(kind); this.runs += 1; this.save();
    }
    totals() {
      return { photos: Object.keys(this.Q.shots).length, ends: endsOf(this.Q).length, secrets: secretsOf(this.Q).length };
    }
    statsHTML(extra = {}) {
      const t = this.totals();
      return `<div class="vf-stats qc-prog">
        <span class="vf-stat">${I("trophy", 16)}${T("Финалы {a}/{b}", { a: this.ends.size, b: t.ends })}</span>
        <span class="vf-stat">${I("key", 16)}${T("Секреты {a}/{b}", { a: this.secrets.size, b: t.secrets })}${extra.sec || ""}</span>
        <span class="vf-stat">${I("camera", 16)}${T("Фото {a}/{b}", { a: this.seen.size, b: t.photos })}${extra.ph || ""}</span></div>`;
    }
    summaryHTML() {   // строка коллекции на стартовом экране (после первого прохождения)
      return !this.runs && !this.seen.size ? "" : this.statsHTML();
    }
    finalHTML() {     // блок коллекции на экране финала
      const t = this.totals(), newPh = this.runNewSeen.size, newSec = [...this.runSecrets].length;
      const ends = endsOf(this.Q).map(e => {
        const got = this.ends.has(e.kind), now = e.kind === this.runEnd;
        return got
          ? `<div class="qc-end got${now ? " now" : ""}">${starsHTML(e.stars, e.stars, 14)}
               <b>${esc(e.title)}${now && this.endIsNew ? `<span class="vf-new">${T("НОВЫЙ")}</span>` : ""}</b></div>`
          : `<div class="qc-end lock"><b>${I("lock", 16)}???</b>${esc(e.hint || "")}</div>`;
      }).join("");
      return `<h2 class="vf-h2">${T("Твоя коллекция")}</h2>
        ${this.statsHTML({ sec: newSec ? T(" (в этот раз {n})", { n: newSec }) : "", ph: newPh ? T(" (+{n} новых)", { n: newPh }) : "" })}
        ${this.secrets.size < t.secrets ? `<div class="qc-hint-txt">${I("key", 14)}<span>${T("Секреты — особые ответы, которые появляются, если раньше запомнил что-то о ней или сделал для неё. Расспрашивай, угощай, заботься — и они откроются.")}</span></div>` : ""}
        <div class="qc-ends">${ends}</div>`;
    }
  }
  // Настроение Мии в этом прохождении (бросок в начале): на экране финала — чтобы было зачем переиграть.
  QuestCommon.moodHTML = (Q, S) => {
    const flag = Object.keys(Q.moods || {}).find(f => S.flags.has(f));
    return flag ? `<div class="qc-hint-txt">${I("smile", 14)}<span>${T("Её настроение в этот раз: <b>{m}</b>. В следующий раз оно может быть другим — и лучшие ответы тоже.", { m: esc(noEmoji(Q.moods[flag])) })}</span></div>` : "";
  };
  QuestCommon.Progress = Progress;
  QuestCommon.endsOf = endsOf;
  QuestCommon.secretsOf = secretsOf;
  QuestCommon.style = style;

  root.QuestCommon = QuestCommon;
  if (typeof module !== "undefined") module.exports = QuestCommon;
})(typeof window !== "undefined" ? window : globalThis);
