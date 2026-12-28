"use strict";

const app = document.getElementById("app");
const configured = CONFIG.SUPABASE_URL && CONFIG.SUPABASE_KEY;
const db = configured && window.supabase
  ? supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_KEY)
  : null;

// ---------- Helpers ----------
const $ = (sel, root = app) => root.querySelector(sel);
const $$ = (sel, root = app) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 6 });

let toastTimer;
function toast(message, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = "show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ""), 4000);
}

async function rpc(name, args) {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

// Runs an async action, disables the button meanwhile and shows errors.
async function run(button, action) {
  if (button) button.disabled = true;
  try {
    return await action();
  } catch (e) {
    toast(e.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

function picture(item) {
  return item.image_url
    ? `<img src="${esc(item.image_url)}" alt="" draggable="false" referrerpolicy="no-referrer">`
    : `<span class="initials">${esc((item.name || "?").slice(0, 2))}</span>`;
}

// Linked images can disappear or refuse to load; show a marker instead.
document.addEventListener("error", (e) => {
  if (e.target.matches?.(".pic img")) e.target.outerHTML = `<span class="initials" title="Image could not be loaded">?</span>`;
}, true);

const logo = `<h1 class="logo">Higher or Lower</h1>`;

// ---------- Routing ----------
let cleanup = null;
let routeId = 0;

async function route() {
  if (cleanup) cleanup();
  cleanup = null;
  const id = ++routeId;
  const stale = () => id !== routeId;
  const [, page, arg] = location.hash.split("/");

  if (!configured) return showSetupNeeded();
  if (!db) {
    app.innerHTML = `<section class="card narrow">${logo}<p>Could not load a required file. Check your connection and reload.</p></section>`;
    return;
  }
  try {
    if (page === "game" && arg) return showGame(arg.toUpperCase(), false);
    if (page === "admin" || page === "edit" || page === "host") {
      const { data } = await db.auth.getSession();
      if (stale()) return;
      if (!data.session) return showLogin();
      const admin = await rpc("is_admin");
      if (stale()) return;
      if (!admin) return showNotAdmin(data.session.user.email);
      if (page === "host" && arg) return showGame(arg.toUpperCase(), true);
      if (page === "edit") return await showEditor(arg, stale);
      return await showAdmin(stale);
    }
    showHome();
  } catch (e) {
    if (stale()) return;
    app.innerHTML = `<section class="card narrow">${logo}<p>${esc(e.message)}</p><a class="btn" href="#/">Back to start</a></section>`;
  }
}
window.addEventListener("hashchange", route);

// ---------- Simple pages ----------
function showSetupNeeded() {
  app.innerHTML = `<section class="card narrow">${logo}
    <p>Almost ready. Add your Supabase URL and publishable key to <code>config.js</code>. The README has the steps.</p></section>`;
}

function showHome() {
  app.innerHTML = `<section class="card narrow">${logo}
    <form id="join">
      <label>Game code<input name="code" maxlength="5" autocomplete="off" autocapitalize="characters" class="code-input" required></label>
      <button class="btn primary">Join game</button>
    </form>
    <a class="quiet" href="#/admin">Admin</a></section>`;
  $("#join").onsubmit = (e) => {
    e.preventDefault();
    location.hash = `#/game/${encodeURIComponent(e.target.code.value.trim().toUpperCase())}`;
  };
}

function showLogin() {
  app.innerHTML = `<section class="card narrow">${logo}
    <form id="login">
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn primary">Log in</button>
    </form>
    <a class="quiet" href="#/">Back to start</a></section>`;
  $("#login").onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    run($("button", f), async () => {
      const { error } = await db.auth.signInWithPassword({ email: f.email.value, password: f.password.value });
      if (error) throw error;
      route();
    });
  };
}

async function logout() {
  await db.auth.signOut();
  location.hash = "#/";
}

function showNotAdmin(email) {
  app.innerHTML = `<section class="card narrow">${logo}
    <p>${esc(email)} is logged in but is not an admin yet. Run the "make me admin" step from the README, then reload.</p>
    <button class="btn" id="logout">Log out</button></section>`;
  $("#logout").onclick = logout;
}

// ---------- Admin: quiz list ----------
async function showAdmin(stale) {
  const quizzes = await rpc("list_quizzes");
  if (stale()) return;
  app.innerHTML = `<section class="page">
    <header class="bar"><h2>Your quizzes</h2>
      <a class="btn primary" href="#/edit/new">New quiz</a>
      <button class="btn" id="logout">Log out</button></header>
    ${quizzes.length ? "" : `<p class="card">No quizzes yet. Create your first one to start a game.</p>`}
    <ul class="quizzes">${quizzes.map((q) => `
      <li class="card" data-id="${q.id}">
        <div class="grow"><h3>${esc(q.title)}</h3><p>${esc(q.question)} (${q.count} entries)</p></div>
        <button class="btn primary" data-act="play">Play</button>
        <a class="btn" href="#/edit/${q.id}">Edit</a>
        <button class="btn danger" data-act="delete">Delete</button>
      </li>`).join("")}</ul>
    <dialog id="play"><form>
      <h3>New game</h3>
      <label>Lives per team<input name="lives" type="number" min="1" max="10" value="3" required></label>
      <label>Seconds per turn (0 = no timer)<input name="seconds" type="number" min="0" max="3600" value="30" required></label>
      <label>Who starts?<select name="first"><option value="0">Random</option><option value="1">Team 1</option><option value="2">Team 2</option></select></label>
      <div class="row"><button class="btn primary">Create game</button><button class="btn" type="button" id="cancel">Cancel</button></div>
    </form></dialog></section>`;

  $("#logout").onclick = logout;
  const dialog = $("#play");
  let quizId;
  $("#cancel").onclick = () => dialog.close();
  $("form", dialog).onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    run($(".primary", f), async () => {
      const code = await rpc("create_game", {
        p_quiz: quizId, p_seconds: Number(f.seconds.value), p_first: Number(f.first.value), p_lives: Number(f.lives.value),
      });
      location.hash = `#/host/${code}`;
    });
  };
  $(".quizzes").onclick = (e) => {
    const button = e.target.closest("[data-act]");
    if (!button) return;
    const li = button.closest("li");
    quizId = li.dataset.id;
    if (button.dataset.act === "play") return dialog.showModal();
    if (confirm(`Delete "${$("h3", li).textContent}"? This cannot be undone.`)) {
      run(button, async () => { await rpc("delete_quiz", { p_id: quizId }); route(); });
    }
  };
}

// ---------- Admin: quiz editor ----------
// Shrinks images in the browser so uploads are small and load fast.
async function uploadImage(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`"${file.name}" is not an image this browser can read`);
  }
  const size = 256;
  const canvas = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const side = Math.min(bitmap.width, bitmap.height);
  canvas.getContext("2d").drawImage(bitmap,
    (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  // Browsers without WebP encoding fall back to PNG, so use the blob's real type.
  const blob = await new Promise((done) => canvas.toBlob(done, "image/webp", 0.85));
  const path = `${crypto.randomUUID()}.${blob.type.split("/")[1]}`;
  const { error } = await db.storage.from("quiz-images").upload(path, blob, { contentType: blob.type, cacheControl: "31536000" });
  if (error) throw error;
  return db.storage.from("quiz-images").getPublicUrl(path).data.publicUrl;
}

async function showEditor(id, stale) {
  const isNew = !id || id === "new";
  const quiz = isNew
    ? { title: "", question: "", unit: "", items: [{}, {}, {}] }
    : await rpc("get_quiz", { p_id: id });
  if (stale()) return;
  let dirty = false;

  app.innerHTML = `<section class="page">
    <header class="bar"><h2>${isNew ? "New quiz" : "Edit quiz"}</h2>
      <a class="btn" href="#/admin" id="back">Back</a>
      <button class="btn primary" id="save">Save quiz</button></header>
    <div class="card fields">
      <label>Title<input id="title" maxlength="80" placeholder="Level 1 attack damage" value="${esc(quiz.title)}"></label>
      <label>Question<input id="question" maxlength="200" placeholder="Sort by attack damage at level 1" value="${esc(quiz.question)}"></label>
      <label>Unit (optional)<input id="unit" maxlength="12" placeholder="AD" value="${esc(quiz.unit)}"></label>
    </div>
    <div class="bar"><h3 id="count"></h3>
      <label class="btn">Add several images<input type="file" id="bulk" accept="image/*" multiple hidden></label>
      <button class="btn" id="add">Add entry</button></div>
    <p class="hint">Adding several images creates one entry per image and uses the file name as its name. Click a picture to upload one, or paste an image URL.</p>
    <ul id="items"></ul></section>`;

  const list = $("#items");
  const updateCount = () => ($("#count").textContent = `${list.children.length} entries`);

  function addRow(item) {
    const li = document.createElement("li");
    li.className = "card item-row";
    li.innerHTML = `
      <label class="thumb" title="Choose image"><span class="pic"></span><input type="file" accept="image/*" aria-label="Choose image"></label>
      <input class="name" maxlength="40" placeholder="Name" aria-label="Name" value="${esc(item.name)}">
      <input class="value" type="number" step="any" placeholder="Value" aria-label="Value" value="${esc(item.value)}">
      <button class="btn danger" aria-label="Remove entry">✕</button>
      <input class="url" type="url" placeholder="Image URL (https://…)" aria-label="Image URL" value="${esc(item.image_url)}">`;
    const url = $(".url", li);
    const draw = () => ($(".pic", li).innerHTML = url.value.trim() ? picture({ image_url: url.value.trim() }) : `<span class="initials">+</span>`);
    li.setImage = async (file) => {
      li.classList.add("busy");
      try { url.value = await uploadImage(file); dirty = true; draw(); } finally { li.classList.remove("busy"); }
    };
    draw();
    url.onchange = draw;
    $("[type=file]", li).onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (file) run(null, () => li.setImage(file));
    };
    $("button", li).onclick = () => { li.remove(); dirty = true; updateCount(); };
    list.append(li);
    updateCount();
    return li;
  }
  quiz.items.forEach(addRow);

  $(".page").addEventListener("input", () => (dirty = true));
  $("#add").onclick = () => { dirty = true; $(".name", addRow({})).focus(); };
  $("#bulk").onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    // Drop untouched empty rows so the new entries don't sit below blanks.
    $$("li", list).filter((li) => !$(".url", li).value && !$(".name", li).value && !$(".value", li).value).forEach((li) => li.remove());
    updateCount();
    for (const file of files) {
      const li = addRow({ name: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 40) });
      await run(null, () => li.setImage(file));
    }
  };
  $("#back").onclick = (e) => { if (dirty && !confirm("Leave without saving?")) e.preventDefault(); };
  $("#save").onclick = (e) => run(e.currentTarget, async () => {
    if ($(".busy", list)) throw new Error("Images are still uploading");
    const items = $$("li", list).map((li) => ({
      name: $(".name", li).value.trim(),
      value: $(".value", li).value === "" ? null : Number($(".value", li).value),
      image_url: $(".url", li).value.trim(),
    }));
    await rpc("save_quiz", { p_quiz: {
      id: isNew ? "" : id, title: $("#title").value, question: $("#question").value, unit: $("#unit").value, items,
    } });
    dirty = false;
    toast("Quiz saved");
    location.hash = "#/admin";
  });
  const warn = (e) => { if (dirty) e.preventDefault(); };
  window.addEventListener("beforeunload", warn);
  cleanup = () => window.removeEventListener("beforeunload", warn);
}

// ---------- Game (players and host) ----------
function showGame(code, isHost) {
  const storageKey = `hol-token-${code}`;
  let token = isHost ? null : localStorage.getItem(storageKey);
  let game = null;
  let selected = null;   // id of the pool entry picked by this user
  let deadline = null;   // local clock time at which the turn ends
  let sending = false;
  let expiring = false;
  let closed = false;
  let channel = null;
  let hit = null;        // { team, at }: a team just lost a life
  let ghost = null;      // last wrong move, still shown on the line
  let awayId = null;     // pool entry hidden while it is on its way back
  let ghostTimers = [];

  app.innerHTML = `<section class="card narrow">${logo}<p>Loading game…</p></section>`;

  const canMove = () => game.status === "active" && !sending && (isHost || game.me?.team === game.current_team);

  async function refresh() {
    let next;
    try {
      next = await rpc("get_game", { p_code: code, p_token: token });
    } catch (e) {
      if (closed) return;
      if (!game) {
        app.innerHTML = `<section class="card narrow">${logo}<p>${esc(e.message)}</p><a class="btn" href="#/">Back to start</a></section>`;
      }
      return; // A dropped request is retried by the next poll.
    }
    // Responses can arrive out of order; never go back to an older state.
    if (closed || (game && next.version < game.version)) return;
    const changed = !game || next.version !== game.version || !!next.me !== !!game.me;
    const event = game && next.version !== game.version
      && (next.turn_no !== game.turn_no || next.status !== game.status) ? next.last_event : null;
    if (game && next.turn_no !== game.turn_no) selected = null;
    game = next;
    if (event) showEvent(event);
    deadline = game.status === "active" && game.seconds_left != null
      ? Date.now() + game.seconds_left * 1000 : null;
    if (!channel) {
      channel = db.channel(`game-${game.id}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "game_signals", filter: `game_id=eq.${game.id}` }, refresh)
        .subscribe();
    }
    if (changed) render();
    if (event && ghost) $(".ghost")?.scrollIntoView({ inline: "center", block: "nearest" });
  }

  // A wrong entry first appears where the team put it, then slides back to the pool.
  function showEvent(event) {
    ghostTimers.forEach(clearTimeout);
    ghost = awayId = hit = null;
    if (event.type !== "wrong" && event.type !== "timeout") return;
    hit = { team: event.team, at: Date.now() };
    if (event.type === "wrong" && game.status === "active") {
      ghost = event;
      awayId = event.item_id;
      ghostTimers = [setTimeout(returnGhost, 1800)];
    }
  }

  function returnGhost() {
    const from = $(".ghost .pic");
    const target = () => $(`.pool [data-id="${awayId}"]`);
    ghost = null;
    const land = () => { target()?.classList.remove("away"); awayId = null; };
    if (!from || !target() || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      $(".ghost")?.remove();
      return land();
    }
    const a = from.getBoundingClientRect();
    const flyer = from.cloneNode(true);
    $(".ghost").remove();
    const b = $(".pic", target()).getBoundingClientRect();
    flyer.classList.add("flyer");
    Object.assign(flyer.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px` });
    document.body.append(flyer);
    flyer.animate([{ transform: "none" },
      { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width})` }],
      { duration: 700, easing: "ease-in-out", fill: "forwards" });
    ghostTimers = [setTimeout(land, 700)];
    setTimeout(() => flyer.remove(), 700);
  }

  async function place(itemId, afterId) {
    if (!canMove()) return;
    sending = true;
    render();
    await run(null, () => rpc("place_item", {
      p_code: code, p_token: token, p_item: itemId, p_after: afterId || null, p_turn: game.turn_no,
    }));
    sending = false;
    selected = null;
    await refresh();
    if (!closed) render();
  }

  // ----- Rendering -----
  function render() {
    // Keep what someone is typing on the join form when others join.
    const draft = $("#pick")?.elements.name.value;
    const scroll = $(".line")?.scrollLeft;
    if (!isHost && !game.me && game.status !== "finished") renderJoin(draft);
    else if (game.status === "lobby") renderLobby();
    else renderBoard(scroll);
    tick();
  }

  const roster = (team) => game.players.filter((p) => p.team === team).map((p) => `<li>${esc(p.name)}</li>`).join("");

  function renderJoin(draft) {
    app.innerHTML = `<section class="card narrow">${logo}
      <p>${esc(game.title)}</p>
      <form id="pick">
        <label>Your name<input name="name" maxlength="24" autocomplete="nickname" required value="${esc(draft ?? localStorage.getItem("hol-name"))}"></label>
        <div class="teams">
          ${[1, 2].map((t) => `<div><button class="btn team${t}" value="${t}">Join Team ${t}</button><ul>${roster(t)}</ul></div>`).join("")}
        </div>
      </form></section>`;
    $("#pick").onsubmit = (e) => {
      e.preventDefault();
      const name = e.target.elements.name.value.trim();
      run(e.submitter, async () => {
        token = await rpc("join_game", { p_code: code, p_name: name, p_team: Number(e.submitter.value) });
        localStorage.setItem(storageKey, token);
        localStorage.setItem("hol-name", name);
        await refresh();
      });
    };
  }

  function renderLobby() {
    const link = `${location.origin}${location.pathname}#/game/${code}`;
    app.innerHTML = `<section class="card narrow wide">${logo}
      <p>${esc(game.title)}</p>
      <p class="code">${esc(code)}</p>
      ${isHost ? `<button class="btn" id="copy">Copy player link</button>` : ""}
      <div class="teams">${[1, 2].map((t) => `<div><h3 class="t${t}">Team ${t}</h3><ul>${roster(t)}</ul></div>`).join("")}</div>
      ${isHost
        ? `<button class="btn primary" id="start">Start game</button><a class="quiet" href="#/admin">Back to quizzes</a>`
        : `<p>You are in Team ${game.me.team}. Waiting for the host to start.</p><button class="btn" id="leave">Change team</button>`}
      </section>`;
    if (isHost) {
      $("#copy").onclick = () => navigator.clipboard.writeText(link).then(() => toast("Link copied"), () => prompt("Player link", link));
      $("#start").onclick = (e) => run(e.currentTarget, async () => { await rpc("start_game", { p_code: code }); await refresh(); });
    } else {
      $("#leave").onclick = (e) => run(e.currentTarget, async () => {
        await rpc("leave_game", { p_code: code, p_token: token });
        localStorage.removeItem(storageKey);
        token = null;
        await refresh();
      });
    }
  }

  function eventText() {
    const e = game.last_event;
    if (!e) return "";
    const who = e.player ? `${e.player} (Team ${e.team})` : `Team ${e.team}`;
    if (e.type === "correct") return `${who} placed ${e.item} correctly`;
    if (e.type === "timeout") return `Team ${e.team} ran out of time and loses a life`;
    if (e.type === "skip") return `Team ${e.team}'s turn was skipped`;
    const where = e.left && e.right ? `between ${e.left} and ${e.right}` : e.left ? `right of ${e.left}` : `left of ${e.right}`;
    return `Wrong! ${who} put ${e.item} ${where} and loses a life`;
  }

  function statusText() {
    if (game.status === "finished") {
      if (game.lives1 === game.lives2) return "It's a draw!";
      return `Team ${game.lives1 > game.lives2 ? 1 : 2} wins!`;
    }
    if (Math.min(game.lives1, game.lives2) === 0 && !selected) {
      return `Last chance for Team ${game.current_team}: right wins, wrong is a draw`;
    }
    if (!isHost && game.me.team === game.current_team) {
      return selected ? "Now choose a gap on the line" : "Your turn: pick one below";
    }
    return `Team ${game.current_team}'s turn`;
  }

  function renderBoard(scroll) {
    const finished = game.status === "finished";
    const active = canMove();
    const wrongItem = ghost && game.pool.find((i) => i.id === ghost.item_id);
    const ghostAt = (after) => wrongItem && (ghost.left_id || "") === after ? `
      <figure class="champ ghost" ${resume}><div class="pic">${picture(wrongItem)}</div><figcaption>${esc(wrongItem.name)}</figcaption><b>✕ Wrong</b></figure>` : "";
    const slot = (after) => finished ? "" : ghostAt(after) +
      `<button class="slot" data-after="${after}" ${active && selected ? "" : "disabled"} aria-label="Place here">+</button>`;
    // Re-rendering restarts CSS animations, so resume them where they were.
    const elapsed = hit ? Date.now() - hit.at : Infinity;
    const resume = `style="animation-delay:-${elapsed}ms"`;
    const isHit = (t) => hit?.team === t && elapsed < 1800;
    const score = (t) => `<div class="score team${t} ${!finished && game.current_team === t ? "on" : ""} ${isHit(t) ? "hit" : ""}" ${isHit(t) ? resume : ""}>
      <span>Team ${t}</span><strong class="lives" role="img" aria-label="${game["lives" + t]} of ${game.lives} lives left">${"❤️".repeat(game["lives" + t])}<i>${"🖤".repeat(game.lives - game["lives" + t])}</i></strong><small>${game.players.filter((p) => p.team === t).map((p) => esc(p.name)).join(", ")}</small></div>`;

    app.innerHTML = `<section class="board ${finished ? "done" : ""}">
      <header class="top"><span class="pill">${esc(game.title)}</span>${logo}<span class="pill">Code ${esc(code)}</span></header>
      <p class="question">${esc(game.question)}</p>
      <div class="scores">${score(1)}<div class="status"><strong>${statusText()}</strong><span id="timer"></span></div>${score(2)}</div>
      <p class="event ${esc(game.last_event?.type)}">${esc(eventText())}</p>
      <div class="line-wrap"><div class="ends"><span>← Lower</span><span>Higher →</span></div>
        <div class="line ${active && selected ? "choosing" : ""}"><div class="track">${slot("")}${game.line.map((i) => `
          <figure class="champ ${i.team ? "by" + i.team : ""} ${i.id === game.last_event?.item_id ? (game.last_event.type === "wrong" ? "mistake" : "new") : ""} ${i.placed ? "" : "missed"}">
            <div class="pic">${picture(i)}</div><figcaption>${esc(i.name)}</figcaption>${i.value == null ? "" : `<b>${fmt(i.value)} ${esc(game.unit)}</b>`}
          </figure>${slot(i.id)}`).join("")}</div></div></div>
      ${finished ? "" : `<div class="pool">${game.pool.map((i) => `
        <button class="champ ${i.id === selected ? "selected" : ""} ${i.id === awayId ? "away" : ""}" data-id="${i.id}" ${active ? `draggable="true"` : "disabled"} aria-pressed="${i.id === selected}">
          <span class="pic">${picture(i)}</span><span>${esc(i.name)}</span></button>`).join("")}</div>`}
      <footer class="bar center">${isHost ? `
        ${finished ? "" : `<span class="hint">You can also make moves for the active team.</span>
        <button class="btn" id="skip">Skip turn</button><button class="btn danger" id="end">End game</button>`}
        <a class="btn" href="#/admin">Quizzes</a>` : finished ? `<a class="btn" href="#/">Join another game</a>` : ""}</footer>
      </section>`;

    const line = $(".line");
    if (scroll != null) line.scrollLeft = scroll;

    $$(".pool .champ").forEach((el) => {
      el.onclick = () => { selected = selected === el.dataset.id ? null : el.dataset.id; render(); };
      el.ondragstart = (e) => {
        selected = el.dataset.id;
        e.dataTransfer.setData("text/plain", selected);
        // Update in place: re-rendering would remove the dragged element.
        line.classList.add("choosing");
        $$(".slot").forEach((s) => (s.disabled = false));
      };
      el.ondragend = () => { if (!sending && !closed) { selected = null; render(); } };
    });
    $$(".slot").forEach((el) => {
      el.onclick = () => selected && place(selected, el.dataset.after);
      el.ondragover = (e) => { e.preventDefault(); el.classList.add("over"); };
      el.ondragleave = () => el.classList.remove("over");
      el.ondrop = (e) => { e.preventDefault(); if (selected) place(selected, el.dataset.after); };
    });
    if (isHost && !finished) {
      $("#skip").onclick = (e) => run(e.currentTarget, async () => { await rpc("skip_turn", { p_code: code }); await refresh(); });
      $("#end").onclick = (e) => {
        if (confirm("End this game now and reveal everything?")) {
          run(e.currentTarget, async () => { await rpc("end_game", { p_code: code }); await refresh(); });
        }
      };
    }
  }

  function tick() {
    const el = $("#timer");
    if (!el || deadline == null) return;
    const left = (deadline - Date.now()) / 1000;
    el.textContent = `${Math.max(0, Math.ceil(left))}s`;
    el.classList.toggle("low", left <= 5);
    if (left < -1.2 && !expiring) {
      expiring = true;
      rpc("expire_turn", { p_code: code, p_turn: game.turn_no }).then(refresh).catch(() => {})
        .finally(() => setTimeout(() => (expiring = false), 1000));
    }
  }

  refresh();
  const timer = setInterval(tick, 250);
  // Safety net in case the live connection drops (e.g. a phone was locked).
  const poll = setInterval(refresh, 8000);
  const onVisible = () => { if (!document.hidden) refresh(); };
  document.addEventListener("visibilitychange", onVisible);
  cleanup = () => {
    closed = true;
    clearInterval(timer);
    clearInterval(poll);
    ghostTimers.forEach(clearTimeout);
    document.removeEventListener("visibilitychange", onVisible);
    if (channel) db.removeChannel(channel);
  };
}

route();
