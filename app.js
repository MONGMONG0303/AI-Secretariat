/* AI 비서실 대시보드
 * - Google 로그인 게이트: 세션 토큰은 sessionStorage에만 둡니다.
 * - 탭1 비서실 지시: 대상 선택 → 1회 질문, 25초 폴링, 화면에 띄우면 즉시 ack
 * - 탭2 에이전트 채팅방: 28초마다 피드 동기화, 말풍선 대화, 정리/되돌리기는 화면에서만
 */
(function () {
  "use strict";

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CONFIG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || "");
  var CONFIG_READY = Boolean(RELAY && CLIENT_ID) && !/YOUR/i.test(RELAY + CLIENT_ID);

  var KEYS = {
    session: "aiOffice.session",
    turns: "aiOffice.meetingTurns",
    mode: "aiOffice.roomMode"
  };
  var DIRECTIVE_POLL_MS = 25000;
  var ROOM_POLL_MS = 28000;
  var LABEL = { pickle: "피클AI", muse: "메타 뮤즈" };

  var state = {
    session: null,
    tab: "directive",
    target: "pickle",
    mode: "single",
    turns: 4,
    feed: [],
    hidden: {},
    sending: false,
    pollTimer: null,
    syncing: false,
    lastSync: null
  };

  function $(selector) { return document.querySelector(selector); }
  function $$(selector) { return Array.prototype.slice.call(document.querySelectorAll(selector)); }

  function toast(message, ms) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { el.hidden = true; }, ms || 3200);
  }

  function labelFor(source) { return source === "pickle" ? LABEL.pickle : LABEL.muse; }
  function roleClass(source) { return source === "pickle" ? "pickle" : "muse"; }

  function timeOf(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function stripHeader(text) {
    return String(text || "").replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, "");
  }

  function meetingOf(item) {
    if (!item.meeting_id || item.max_turns < 2) return null;
    return { id: item.meeting_id, turn: item.turn_index, total: item.max_turns };
  }

  // ---------- 세션 ----------
  function loadSession() {
    try {
      var raw = sessionStorage.getItem(KEYS.session);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    try { sessionStorage.setItem(KEYS.session, JSON.stringify(session)); } catch (error) { /* private mode */ }
  }

  function showLogin(note, errorText) {
    state.session = null;
    try { sessionStorage.removeItem(KEYS.session); } catch (error) { /* ignore */ }
    clearInterval(state.pollTimer);
    $("#app-screen").hidden = true;
    $("#login-screen").hidden = false;
    $("#login-note").textContent = note || "";
    var errorEl = $("#login-error");
    if (errorText) { errorEl.textContent = errorText; errorEl.hidden = false; }
    else { errorEl.hidden = true; }
  }

  function signOut(reason) {
    showLogin(reason || "", "");
  }

  // ---------- API ----------
  function authHeaders(extra) {
    var headers = { Authorization: "Bearer " + (state.session ? state.session.token : "") };
    if (extra) Object.keys(extra).forEach(function (key) { headers[key] = extra[key]; });
    return headers;
  }

  function api(path, options) {
    var opts = options || {};
    if (!state.session) return Promise.reject(new Error("로그인이 필요해요"));
    var init = { method: opts.method || "GET", headers: authHeaders(opts.body ? { "Content-Type": "application/json" } : null) };
    if (opts.body) init.body = JSON.stringify(opts.body);
    return fetch(RELAY + path, init).then(function (response) {
      if (response.status === 401) {
        signOut("로그아웃됐어요. 다시 로그인해 주세요.", "세션이 만료됐어요.");
        throw new Error("unauthorized");
      }
      if (response.status === 429) {
        var wait = Number(response.headers.get("Retry-After") || 30);
        toast("요청이 잠시 몰렸어요 · " + wait + "초 뒤에 다시 할게요");
        throw new Error("rate limited");
      }
      if (!response.ok) {
        return response.text().then(function (text) {
          throw new Error("HTTP " + response.status + (text ? " · " + text.slice(0, 160) : ""));
        });
      }
      return response.json();
    });
  }

  // ---------- 로그인 ----------
  function waitForGoogle(timeoutMs) {
    return new Promise(function (resolve, reject) {
      var started = Date.now();
      (function tick() {
        if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
        if (Date.now() - started > (timeoutMs || 12000)) return reject(new Error("google-script"));
        setTimeout(tick, 200);
      })();
    });
  }

  function onCredential(response) {
    if (!response || !response.credential) {
      toast("구글 로그인 응답을 받지 못했어요");
      return;
    }
    $("#login-note").textContent = "확인 중…";
    fetch(RELAY + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential })
    }).then(function (res) {
      return res.json().then(function (body) { return { status: res.status, body: body }; });
    }).then(function (result) {
      if (result.status !== 200 || !result.body.token) {
        var message = result.body && (result.body.error || result.body.detail);
        if (result.status === 403) message = "허용 목록에 없는 계정이에요.";
        if (!message) message = "로그인하지 못했어요 (" + result.status + ")";
        showLogin("", String(message));
        return;
      }
      saveSession({ token: result.body.token, email: result.body.email });
      enterApp();
    }).catch(function (error) {
      showLogin("", "릴레이 서버에 연결하지 못했어요: " + error.message);
    });
  }

  function setupGoogle() {
    var note = $("#login-note");
    if (!CONFIG_READY) {
      note.textContent = "config.js에 GOOGLE_CLIENT_ID와 RELAY_BASE_URL을 채우면 로그인 버튼이 나타나요.";
      return;
    }
    waitForGoogle().then(function () {
      /* global google */
      google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: onCredential,
        auto_select: false,
        cancel_on_tap_outside: true
      });
      google.accounts.id.renderButton($("#google-button"), {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        width: 280
      });
      note.textContent = "허용된 구글 계정으로만 들어올 수 있어요.";
    }).catch(function () {
      note.textContent = "구글 로그인 스크립트를 불러오지 못했어요. 잠시 뒤 새로고침해 주세요.";
    });
  }

  // ---------- 탭 ----------
  function setTab(tab) {
    state.tab = tab;
    $$(".tab").forEach(function (button) {
      button.classList.toggle("is-active", button.dataset.tab === tab);
    });
    $("#tab-directive").hidden = tab !== "directive";
    $("#tab-room").hidden = tab !== "room";
    render();
    restartPolling();
    syncFeed().catch(function () { /* 토스트로 이미 알림 */ });
  }

  function restartPolling() {
    clearInterval(state.pollTimer);
    var interval = state.tab === "directive" ? DIRECTIVE_POLL_MS : ROOM_POLL_MS;
    state.pollTimer = setInterval(function () {
      syncFeed().catch(function () { /* ignore */ });
    }, interval);
  }

  // ---------- 피드 ----------
  function syncFeed() {
    if (state.syncing || !state.session) return Promise.resolve();
    state.syncing = true;
    return api("/api/agent-chat/feed?limit=200").then(function (data) {
      state.feed = Array.isArray(data.items) ? data.items : [];
      state.lastSync = new Date();
      render();
      if (state.tab === "directive") acknowledgeSeen();
    }).catch(function (error) {
      if (error && error.message === "unauthorized") return;
      setStatus("연결이 잠시 끊겼어요 · " + (error.message || "다시 시도할게요"));
    }).then(function () {
      state.syncing = false;
    });
  }

  function acknowledgeSeen() {
    // 지시 탭에 실제로 띄운 1회 질문 답변만 확인 표시한다.
    var ids = state.feed.filter(function (item) {
      return item.max_turns === 1 && item.status === "done" && !item.acked;
    }).map(function (item) { return item.id; });
    if (!ids.length) return;
    api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } }).then(function () {
      state.feed.forEach(function (item) {
        if (ids.indexOf(item.id) >= 0) item.acked = true;
      });
    }).catch(function () { /* 다음 폴링에서 다시 시도 */ });
  }

  // ---------- 렌더 ----------
  function render() {
    if (state.tab === "directive") renderDirectives();
    else renderRoom();
  }

  function renderDirectives() {
    var list = $("#directive-list");
    var items = state.feed.filter(function (item) { return item.max_turns === 1; }).slice().reverse();
    list.innerHTML = "";
    if (!items.length) {
      var empty = document.createElement("li");
      empty.className = "card";
      empty.style.color = "var(--muted)";
      empty.style.fontSize = "13px";
      empty.textContent = "아직 보낸 지시가 없어요. 위에서 한 번 물어보세요.";
      list.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      var li = document.createElement("li");
      li.className = "card";

      var head = document.createElement("div");
      head.className = "card-head";
      var tag = document.createElement("span");
      tag.className = "tag " + roleClass(item.source);
      tag.textContent = labelFor(item.source);
      var time = document.createElement("span");
      time.className = "tag time";
      time.textContent = timeOf(item.created_at);
      head.appendChild(tag);
      head.appendChild(time);

      var question = document.createElement("p");
      question.className = "card-q";
      question.textContent = item.topic || stripHeader(item.message);

      li.appendChild(head);
      li.appendChild(question);

      if (item.status === "done" && item.reply) {
        var answer = document.createElement("p");
        answer.className = "card-a";
        answer.textContent = item.reply;
        li.appendChild(answer);
      } else {
        var waiting = document.createElement("p");
        waiting.className = "card-wait";
        waiting.textContent = labelFor(item.source) + "가 답을 쓰는 중이에요…";
        li.appendChild(waiting);
      }
      list.appendChild(li);
    });
  }

  function makeAvatar(role, text) {
    var avatar = document.createElement("div");
    avatar.className = "avatar " + role;
    avatar.textContent = text;
    return avatar;
  }

  function myBubble(item) {
    var meeting = meetingOf(item);
    var wrap = document.createElement("div");
    wrap.className = "msg me";

    var body = document.createElement("div");
    body.className = "msg-body";

    var nameLine = document.createElement("div");
    nameLine.className = "name-line";
    var name = document.createElement("span");
    name.textContent = "나";
    nameLine.appendChild(name);
    if (meeting) {
      var badge = document.createElement("span");
      badge.className = "turn-badge";
      badge.textContent = "회의 " + meeting.turn + "/" + meeting.total;
      nameLine.appendChild(badge);
    }
    var time = document.createElement("span");
    time.textContent = timeOf(item.created_at);
    nameLine.appendChild(time);

    var bubble = document.createElement("div");
    bubble.className = "bubble me";
    bubble.textContent = meeting ? (item.topic || stripHeader(item.message)) : item.message;

    body.appendChild(nameLine);
    body.appendChild(bubble);
    wrap.appendChild(body);
    wrap.appendChild(makeAvatar("me", "나"));
    return wrap;
  }

  function agentBubble(item) {
    var role = roleClass(item.source);
    var wrap = document.createElement("div");
    wrap.className = "msg " + role;

    var body = document.createElement("div");
    body.className = "msg-body";

    var nameLine = document.createElement("div");
    nameLine.className = "name-line";
    var name = document.createElement("span");
    name.textContent = labelFor(item.source);
    nameLine.appendChild(name);
    var time = document.createElement("span");
    time.textContent = timeOf(item.replied_at || item.created_at);
    nameLine.appendChild(time);

    var bubble = document.createElement("div");
    bubble.className = "bubble " + role;
    bubble.textContent = item.reply;

    body.appendChild(nameLine);
    body.appendChild(bubble);
    wrap.appendChild(makeAvatar(role, item.source === "pickle" ? "피" : "뮤"));
    wrap.appendChild(body);
    return wrap;
  }

  function relayBadge(item) {
    var meeting = meetingOf(item);
    var el = document.createElement("div");
    el.className = "relay" + (item.status === "done" ? " done" : "");
    var who = labelFor(item.source);
    if (!meeting) {
      el.textContent = "🤝 " + who + "에게 전달";
      return el;
    }
    el.textContent = item.status === "done"
      ? "🤝 회의 " + meeting.turn + "/" + meeting.total + " · " + who + " 답변 도착"
      : "🤝 회의 " + meeting.turn + "/" + meeting.total + " · " + who + "에게 전달 중";
    return el;
  }

  function renderRoom() {
    var feed = $("#room-feed");
    var nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    feed.innerHTML = "";
    var visible = state.feed.filter(function (item) { return !state.hidden[item.id]; });
    if (!visible.length) {
      var empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "아직 대화가 없어요. 아래에서 첫 질문을 보내 보세요.";
      feed.appendChild(empty);
    }
    visible.forEach(function (item) {
      var meeting = meetingOf(item);
      var isRelay = Boolean(meeting) && item.turn_index >= 2;
      if (isRelay) feed.appendChild(relayBadge(item));
      else feed.appendChild(myBubble(item));
      if (item.status === "done" && item.reply) feed.appendChild(agentBubble(item));
      if (isRelay && item.status === "pending" && !item.reply) {
        // 대기 중인 중계는 배지만 남깁니다.
      }
    });
    if (nearBottom || state.forceScroll) feed.scrollTop = feed.scrollHeight;
    state.forceScroll = false;
    updateStatusLine();
  }

  function updateStatusLine() {
    var pending = state.feed.some(function (item) { return item.status === "pending"; });
    if (pending) setStatus("다음 답변을 기다려요", true);
    else if (state.lastSync) setStatus("최신 상태 · " + timeOf(state.lastSync.toISOString()) + " 동기화");
    else setStatus("연결하는 중…");
  }

  function setStatus(text, waiting) {
    var el = $("#room-status");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("waiting", Boolean(waiting));
  }

  // ---------- 보내기 ----------
  function sendDirective() {
    var input = $("#directive-input");
    var text = input.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    $("#directive-send").disabled = true;
    $("#directive-status").textContent = "보내는 중…";
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, target: state.target, meeting_turns: 1, topic: text }
    }).then(function () {
      input.value = "";
      $("#directive-status").textContent = "보냈어요 · 답변이 오면 여기에 바로 떠요";
      return syncFeed();
    }).catch(function (error) {
      $("#directive-status").textContent = "보내지 못했어요";
      toast("보내지 못했어요: " + (error.message || "다시 시도해 주세요"));
    }).then(function () {
      state.sending = false;
      $("#directive-send").disabled = false;
    });
  }

  function sendRoom() {
    var input = $("#room-input");
    var text = input.value.trim();
    if (!text || state.sending) return;
    var isMeeting = state.mode === "meeting";
    state.sending = true;
    $("#room-send").disabled = true;
    setStatus(isMeeting ? "회의를 여는 중…" : "보내는 중…", true);
    api("/api/muse-chat/send", {
      method: "POST",
      body: {
        message: text,
        target: isMeeting ? "muse" : "pickle",
        meeting_turns: isMeeting ? state.turns : 1,
        topic: text
      }
    }).then(function (data) {
      input.value = "";
      autoGrow(input);
      if (data && data.item) state.feed.push(data.item);
      state.forceScroll = true;
      renderRoom();
      return syncFeed();
    }).catch(function (error) {
      toast("보내지 못했어요: " + (error.message || "다시 시도해 주세요"));
      updateStatusLine();
    }).then(function () {
      state.sending = false;
      $("#room-send").disabled = false;
    });
  }

  // ---------- 입력 도우미 ----------
  function autoGrow(textarea) {
    if (!textarea.value) {
      textarea.style.height = "";
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px";
  }

  function applyMode() {
    var isMeeting = state.mode === "meeting";
    $("#turn-pills").hidden = !isMeeting;
    $("#composer-hint").textContent = isMeeting
      ? "메타 뮤즈 → 피클AI · " + state.turns + "턴이 끝나면 종료"
      : "피클AI에게 한 번 물어봐요 · 답이 오면 바로 표시돼요";
    $("#room-input").placeholder = isMeeting
      ? state.turns + "턴 회의 주제를 적어 주세요"
      : "피클AI에게 한 번 물어보기";
    try { sessionStorage.setItem(KEYS.mode, state.mode); } catch (error) { /* ignore */ }
  }

  function applyTurns() {
    $$("#turn-pills button").forEach(function (button) {
      button.classList.toggle("is-active", Number(button.dataset.turns) === state.turns);
    });
    try { sessionStorage.setItem(KEYS.turns, String(state.turns)); } catch (error) { /* ignore */ }
    applyMode();
  }

  // ---------- 이벤트 ----------
  function wire() {
    $$(".tab").forEach(function (button) {
      button.addEventListener("click", function () { setTab(button.dataset.tab); });
    });

    $("#logout").addEventListener("click", function () { signOut(""); });

    $$("#target-switch button").forEach(function (button) {
      button.addEventListener("click", function () {
        state.target = button.dataset.target;
        $$("#target-switch button").forEach(function (other) {
          other.classList.toggle("is-active", other === button);
        });
        $("#directive-input").placeholder = state.target === "pickle"
          ? "피클AI에게 한 번 물어보기 · 예: 이번 주 금요일 저녁 비워 둬"
          : "메타 뮤즈에게 한 번 물어보기 · 예: 이번 주말 아이디어 3개";
      });
    });

    $("#directive-send").addEventListener("click", sendDirective);
    $("#directive-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) sendDirective();
    });

    $$("#mode-switch button").forEach(function (button) {
      button.addEventListener("click", function () {
        state.mode = button.dataset.mode;
        $$("#mode-switch button").forEach(function (other) {
          other.classList.toggle("is-active", other === button);
        });
        applyMode();
      });
    });

    $$("#turn-pills button").forEach(function (button) {
      button.addEventListener("click", function () {
        state.turns = Number(button.dataset.turns) || 4;
        applyTurns();
      });
    });

    $("#room-send").addEventListener("click", sendRoom);
    var roomInput = $("#room-input");
    roomInput.addEventListener("input", function () { autoGrow(roomInput); });
    roomInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRoom();
      }
    });

    $("#clear-view").addEventListener("click", function () {
      state.feed.forEach(function (item) { state.hidden[item.id] = true; });
      renderRoom();
      toast("화면에서만 접었어요 · 기록은 그대로 남아 있어요");
    });

    $("#restore-view").addEventListener("click", function () {
      state.hidden = {};
      renderRoom();
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.session) syncFeed().catch(function () {});
    });
  }

  // ---------- 시작 ----------
  function enterApp() {
    $("#login-screen").hidden = true;
    $("#app-screen").hidden = false;
    $("#user-email").textContent = state.session.email || "";
    applyTurns();
    setTab("directive");
  }

  function boot() {
    try {
      var savedMode = sessionStorage.getItem(KEYS.mode);
      if (savedMode === "meeting" || savedMode === "single") state.mode = savedMode;
      var savedTurns = Number(sessionStorage.getItem(KEYS.turns));
      if (savedTurns === 4 || savedTurns === 6 || savedTurns === 8) state.turns = savedTurns;
    } catch (error) { /* ignore */ }

    wire();
    $$("#mode-switch button").forEach(function (button) {
      button.classList.toggle("is-active", button.dataset.mode === state.mode);
    });
    applyTurns();

    if (!CONFIG_READY) {
      showLogin("config.js에 GOOGLE_CLIENT_ID와 RELAY_BASE_URL을 채우면 로그인 버튼이 나타나요.", "");
      return;
    }

    state.session = loadSession();
    if (state.session) {
      enterApp();
      return;
    }
    showLogin("", "");
    setupGoogle();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
