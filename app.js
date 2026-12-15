/* AI 비서실 대시보드 — 피클 + 메타 뮤즈
 *
 * 원칙
 * - 세션 토큰은 sessionStorage 에만 둔다. 새 탭/새 세션이면 다시 로그인.
 * - 프런트엔드에 비밀값은 없다. 공개 값(클라이언트 ID, 릴레이 주소)뿐.
 * - 서버가 401 을 주면 즉시 로그인 화면으로 돌아간다.
 * - '정리'·'되돌리기'는 화면에서만 동작한다(서버 기록은 그대로).
 */
(function () {
  "use strict";

  var CFG = window.RELAY_CONFIG || {};
  var BASE = String(CFG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "");

  var POLL_OFFICE_MS = 25000; // 비서실 지시: 25초 폴링
  var POLL_CHAT_MS = 28000; // 에이전트 채팅방: 28초 피드 동기화

  var STORE = {
    session: "ai_office_session",
    meeting: "ai_office_meeting_mode",
    cleared: "ai_office_cleared_at",
  };

  var AI = {
    pickle: { name: "피클AI", cls: "pickle", avatar: "🥒" },
    muse: { name: "메타 뮤즈", cls: "muse", avatar: "🎵" },
  };

  var DEFAULT_MEETING = { mode: "single", turns: 4 };

  var state = {
    session: null,
    items: [],
    meeting: loadMeeting(),
    clearedAt: loadCleared(),
    ackedIds: new Set(),
    tab: "office",
    officeTimer: null,
    chatTimer: null,
    syncing: false,
    gsiTries: 0,
  };

  // ---------------------------------------------------------------- utils

  function $(id) {
    return document.getElementById(id);
  }

  function aiOf(source) {
    return source === "pickle" ? AI.pickle : AI.muse;
  }

  function toast(message) {
    var el = $("toast");
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () {
      el.hidden = true;
    }, 2200);
  }

  function hhmm(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function loadMeeting() {
    try {
      var raw = sessionStorage.getItem(STORE.meeting);
      if (!raw) return Object.assign({}, DEFAULT_MEETING);
      var parsed = JSON.parse(raw);
      return {
        mode: parsed.mode === "meeting" ? "meeting" : "single",
        turns: [4, 6, 8].indexOf(Number(parsed.turns)) >= 0 ? Number(parsed.turns) : 4,
      };
    } catch (err) {
      return Object.assign({}, DEFAULT_MEETING);
    }
  }

  function saveMeeting() {
    try {
      sessionStorage.setItem(STORE.meeting, JSON.stringify(state.meeting));
    } catch (err) {
      /* 저장 실패는 무시 */
    }
  }

  function loadCleared() {
    var raw = Number(sessionStorage.getItem(STORE.cleared) || 0);
    return isNaN(raw) ? 0 : raw;
  }

  function isConfigured() {
    return (
      CLIENT_ID.indexOf("YOUR_GOOGLE_CLIENT_ID") !== 0 &&
      /^https?:\/\//.test(BASE) &&
      BASE.indexOf("your-service-name") === -1
    );
  }

  // ---------------------------------------------------------------- 세션

  function loadSession() {
    try {
      var raw = sessionStorage.getItem(STORE.session);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token) return null;
      if (s.exp && Date.now() > s.exp) return null;
      return s;
    } catch (err) {
      return null;
    }
  }

  function saveSession(s) {
    state.session = s;
    try {
      sessionStorage.setItem(STORE.session, JSON.stringify(s));
    } catch (err) {
      /* 무시 */
    }
  }

  function logout(message) {
    stopPolling();
    state.session = null;
    state.items = [];
    sessionStorage.removeItem(STORE.session);
    try {
      if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    } catch (err) {
      /* 무시 */
    }
    showLogin(message || "");
  }

  // ---------------------------------------------------------------- API

  function api(path, options) {
    options = options || {};
    var headers = { Accept: "application/json" };
    if (state.session && state.session.token) headers.Authorization = "Bearer " + state.session.token;
    var init = { method: options.method || "GET", headers: headers };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    return fetch(BASE + path, init).then(function (res) {
      if (res.status === 401) {
        logout("로그인이 만료됐어요. 다시 로그인해 주세요.");
        throw new Error("unauthorized");
      }
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (!res.ok) {
            var detail = (data && data.detail) || res.status + " 오류";
            throw new Error(typeof detail === "string" ? detail : "요청을 처리하지 못했어요");
          }
          return data;
        });
    });
  }

  // ---------------------------------------------------------------- 로그인 화면

  function showLogin(hintText) {
    $("app-view").hidden = true;
    $("login-view").hidden = false;
    var hint = $("login-hint");
    if (!isConfigured()) {
      hint.textContent =
        "config.js 에 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 먼저 넣어 주세요. (이 파일에는 공개 값만 들어갑니다)";
      return;
    }
    hint.textContent = hintText || "허용된 Google 계정으로만 들어갈 수 있어요.";
    initGsi();
  }

  function showApp() {
    $("login-view").hidden = true;
    $("app-view").hidden = false;
    $("who").textContent = (state.session && state.session.email) || "";
    applyMeetingUI();
    setTab(state.tab);
  }

  function initGsi() {
    if (!isConfigured()) return;
    if (!(window.google && google.accounts && google.accounts.id)) {
      state.gsiTries += 1;
      if (state.gsiTries > 40) {
        $("login-hint").textContent =
          "Google 로그인 스크립트를 불러오지 못했어요. 네트워크·광고 차단을 확인하고 새로고침해 주세요.";
        return;
      }
      setTimeout(initGsi, 300);
      return;
    }
    google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onCredential,
      auto_select: false,
      ux_mode: "popup",
    });
    google.accounts.id.renderButton($("g_id_signin"), {
      type: "standard",
      theme: "filled_black",
      size: "large",
      shape: "pill",
      text: "signin_with",
      locale: "ko",
    });
  }

  function onCredential(response) {
    if (!response || !response.credential) return;
    $("login-hint").textContent = "확인 중…";
    fetch(BASE + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok) throw new Error((data && data.detail) || "로그인에 실패했어요.");
            return data;
          });
      })
      .then(function (data) {
        saveSession({
          token: data.session_token,
          email: data.email,
          exp: Date.now() + Number(data.expires_in || 86400) * 1000,
        });
        showApp();
      })
      .catch(function (err) {
        $("login-hint").textContent = err.message || "로그인에 실패했어요.";
      });
  }

  // ---------------------------------------------------------------- 탭

  function setTab(name) {
    state.tab = name === "chat" ? "chat" : "office";
    var office = state.tab === "office";
    $("tab-office").classList.toggle("is-active", office);
    $("tab-chat").classList.toggle("is-active", !office);
    $("tab-office").setAttribute("aria-selected", String(office));
    $("tab-chat").setAttribute("aria-selected", String(!office));
    $("panel-office").hidden = !office;
    $("panel-chat").hidden = office;

    stopPolling();
    syncFeed();
    if (office) {
      state.officeTimer = setInterval(syncFeed, POLL_OFFICE_MS);
    } else {
      state.chatTimer = setInterval(syncFeed, POLL_CHAT_MS);
    }
  }

  function stopPolling() {
    if (state.officeTimer) clearInterval(state.officeTimer);
    if (state.chatTimer) clearInterval(state.chatTimer);
    state.officeTimer = null;
    state.chatTimer = null;
  }

  // ---------------------------------------------------------------- 동기화

  function syncFeed() {
    if (!state.session || state.syncing) return Promise.resolve();
    state.syncing = true;
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.items = data.items || [];
        renderOffice();
        renderChat();
        autoAckVisible();
      })
      .catch(function (err) {
        if (err && err.message === "unauthorized") return;
        $("chat-status").textContent = "연결을 확인하는 중… (" + (err.message || "오류") + ")";
      })
      .then(function () {
        state.syncing = false;
      });
  }

  function visibleItems() {
    return state.items.filter(function (item) {
      if (!state.clearedAt) return true;
      var t = Date.parse(item.created_at || "");
      return isNaN(t) ? true : t > state.clearedAt;
    });
  }

  function autoAckVisible() {
    var pendingAcks = state.items.filter(function (item) {
      return item.status === "done" && !item.acked && !state.ackedIds.has(item.id);
    });
    pendingAcks.forEach(function (item) {
      state.ackedIds.add(item.id);
      api("/api/muse-chat/ack", { method: "POST", body: { id: item.id } }).catch(function () {
        state.ackedIds.delete(item.id);
      });
    });
  }

  // ---------------------------------------------------------------- 탭1: 비서실 지시

  function renderOffice() {
    var list = $("office-feed");
    var singles = state.items
      .filter(function (item) {
        return Number(item.max_turns || 1) <= 1;
      })
      .slice()
      .reverse();

    list.textContent = "";
    if (!singles.length) {
      var empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "아직 보낸 지시가 없어요";
      list.appendChild(empty);
      return;
    }

    singles.forEach(function (item) {
      var card = document.createElement("article");
      card.className = "instruction";

      var head = document.createElement("div");
      head.className = "instruction-head";

      var who = aiOf(item.source);
      var chip = document.createElement("span");
      chip.className = "chip " + who.cls;
      chip.textContent = who.name;
      head.appendChild(chip);

      var status = document.createElement("span");
      status.className = "chip " + (item.status === "done" ? "" : "pending");
      status.textContent = item.status === "done" ? hhmm(item.replied_at || item.created_at) : "답변 대기";
      head.appendChild(status);

      card.appendChild(head);

      var q = document.createElement("div");
      q.className = "instruction-q";
      q.textContent = cleanMessage(item);
      card.appendChild(q);

      if (item.status === "done" && item.reply) {
        var a = document.createElement("div");
        a.className = "instruction-a";
        a.textContent = item.reply;
        card.appendChild(a);
      } else {
        var wait = document.createElement("div");
        wait.className = "instruction-wait";
        wait.textContent = item.source === "pickle"
          ? "피클은 5분마다 확인해요. 조금 걸릴 수 있어요."
          : "뮤즈는 60초마다 확인해요. 다음 답변을 기다려요.";
        card.appendChild(wait);
      }

      list.appendChild(card);
    });
  }

  function sendOffice() {
    var input = $("office-input");
    var text = input.value.trim();
    if (!text) {
      toast("지시 내용을 적어 주세요");
      return;
    }
    var target = $("target-select").value;
    var btn = $("office-send");
    btn.disabled = true;
    api("/api/muse-chat/send", { method: "POST", body: { message: text, target: target, meeting_turns: 1 } })
      .then(function () {
        input.value = "";
        toast(target === "pickle" ? "피클에게 보냈어요" : "뮤즈에게 보냈어요");
        return syncFeed();
      })
      .catch(function (err) {
        if (err && err.message !== "unauthorized") toast(err.message || "보내지 못했어요");
      })
      .then(function () {
        btn.disabled = false;
      });
  }

  // ---------------------------------------------------------------- 탭2: 채팅방

  var MEETING_HEADER = /^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제:\s*([\s\S]*)$/;

  function cleanMessage(item) {
    var message = String(item.message || "");
    var match = message.match(MEETING_HEADER);
    if (match) return match[3].split("\n")[0].trim() || item.topic || "";
    return message;
  }

  function renderChat() {
    var feed = $("chat-feed");
    var atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    feed.textContent = "";

    var items = visibleItems();
    var lastMeetingId = null;

    items.forEach(function (item) {
      var isMeeting = Number(item.max_turns || 1) >= 2;
      var source = item.source || "web";
      var who = aiOf(source);

      if (isMeeting) {
        if (item.meeting_id !== lastMeetingId) {
          lastMeetingId = item.meeting_id;
        }
        if (Number(item.turn_index || 1) === 1) {
          // 첫 턴: 주제 원문만 사용자 말풍선으로 (머리말 제거)
          feed.appendChild(userRow(cleanMessage(item), item));
        } else {
          // 2턴 이후 중계문: 말풍선 대신 가운데 한 줄 배지
          var label = item.status === "done"
            ? "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + who.name + " 답변 도착"
            : "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + who.name + "에게 전달 중";
          feed.appendChild(relayBar(label, item.status === "done"));
        }
      } else {
        feed.appendChild(userRow(String(item.message || ""), item));
      }

      if (item.status === "done" && item.reply) {
        feed.appendChild(aiRow(who, item.reply, item));
      }
    });

    var last = items[items.length - 1];
    if (last && last.status === "pending") {
      var waiting = document.createElement("div");
      waiting.className = "waiting";
      waiting.textContent = "⏳ 다음 답변을 기다려요 · " + aiOf(last.source).name;
      feed.appendChild(waiting);
      $("chat-status").textContent = "다음 답변을 기다려요";
    } else if (last) {
      $("chat-status").textContent = "동기화됨 · " + hhmm(last.created_at) + " · 28초마다 새로 고침";
    } else {
      $("chat-status").textContent = "아직 대화가 없어요";
    }

    if (atBottom) feed.scrollTop = feed.scrollHeight;
    $("rewind-btn").hidden = !state.clearedAt;
  }

  function userRow(text, item) {
    var row = document.createElement("div");
    row.className = "row me";

    var wrap = document.createElement("div");
    wrap.className = "bubble-wrap";

    if (Number(item.max_turns || 1) >= 2) {
      var badge = document.createElement("span");
      badge.className = "turn-badge";
      badge.textContent = "회의 " + item.turn_index + "/" + item.max_turns;
      wrap.appendChild(badge);
    }

    var bubble = document.createElement("div");
    bubble.className = "bubble me";
    bubble.textContent = text;
    wrap.appendChild(bubble);

    var meta = document.createElement("span");
    meta.className = "bubble-meta";
    meta.textContent = hhmm(item.created_at);
    wrap.appendChild(meta);

    row.appendChild(wrap);
    return row;
  }

  function aiRow(who, text, item) {
    var row = document.createElement("div");
    row.className = "row ai";

    var avatar = document.createElement("div");
    avatar.className = "avatar " + who.cls;
    avatar.textContent = who.avatar;
    row.appendChild(avatar);

    var wrap = document.createElement("div");
    wrap.className = "bubble-wrap";

    var name = document.createElement("span");
    name.className = "name-tag " + who.cls;
    name.textContent = who.name;
    wrap.appendChild(name);

    var bubble = document.createElement("div");
    bubble.className = "bubble " + who.cls;
    bubble.textContent = text;
    wrap.appendChild(bubble);

    var meta = document.createElement("span");
    meta.className = "bubble-meta";
    var turn = Number(item.max_turns || 1) >= 2 ? "회의 " + item.turn_index + "/" + item.max_turns + " · " : "";
    meta.textContent = turn + hhmm(item.replied_at || item.created_at);
    wrap.appendChild(meta);

    row.appendChild(wrap);
    return row;
  }

  function relayBar(text, done) {
    var el = document.createElement("div");
    el.className = "relay-bar" + (done ? " is-done" : "");
    el.textContent = text;
    return el;
  }

  // ---------------------------------------------------------------- 회의 모드 UI

  function applyMeetingUI() {
    var meeting = state.meeting.mode === "meeting";
    $("mode-single").classList.toggle("is-active", !meeting);
    $("mode-meeting").classList.toggle("is-active", meeting);
    $("turn-pills").hidden = !meeting;

    Array.prototype.forEach.call($("turn-pills").querySelectorAll(".pill"), function (pill) {
      pill.classList.toggle("is-active", Number(pill.dataset.turns) === state.meeting.turns);
    });

    var input = $("chat-input");
    if (meeting) {
      input.placeholder = "회의 주제를 적어 주세요 (" + state.meeting.turns + "턴)";
      $("chat-hint").textContent =
        state.meeting.turns + "턴 회의를 시작해요. 메타 뮤즈가 먼저 의견을 내고 피클이 이어받아 번갈아 답합니다.";
    } else {
      input.placeholder = "메타 뮤즈에게 한 번 질문합니다";
      $("chat-hint").textContent = "1회 질문은 메타 뮤즈가 답하고, 자동 회의는 뮤즈 → 피클 순으로 번갈아 답합니다.";
    }
  }

  function setMode(mode) {
    state.meeting.mode = mode === "meeting" ? "meeting" : "single";
    saveMeeting();
    applyMeetingUI();
  }

  function setTurns(turns) {
    state.meeting.turns = [4, 6, 8].indexOf(Number(turns)) >= 0 ? Number(turns) : 4;
    saveMeeting();
    applyMeetingUI();
  }

  function sendChat() {
    var input = $("chat-input");
    var text = input.value.trim();
    if (!text) {
      toast("보낼 내용을 적어 주세요");
      return;
    }
    var meeting = state.meeting.mode === "meeting";
    var body = meeting
      ? { message: text, meeting_turns: state.meeting.turns }
      : { message: text, target: "web", meeting_turns: 1 };

    var btn = $("chat-send");
    btn.disabled = true;
    api("/api/muse-chat/send", { method: "POST", body: body })
      .then(function () {
        input.value = "";
        input.style.height = "auto";
        toast(meeting ? state.meeting.turns + "턴 회의를 시작했어요" : "질문을 보냈어요");
        return syncFeed();
      })
      .catch(function (err) {
        if (err && err.message !== "unauthorized") toast(err.message || "보내지 못했어요");
      })
      .then(function () {
        btn.disabled = false;
      });
  }

  function clearScreen() {
    state.clearedAt = Date.now();
    sessionStorage.setItem(STORE.cleared, String(state.clearedAt));
    renderChat();
    toast("화면만 정리했어요 (서버 기록은 그대로)");
  }

  function rewindScreen() {
    state.clearedAt = 0;
    sessionStorage.removeItem(STORE.cleared);
    renderChat();
    toast("대화를 되돌렸어요");
  }

  // ---------------------------------------------------------------- 이벤트

  function bind() {
    $("logout-btn").addEventListener("click", function () {
      logout("");
    });
    $("tab-office").addEventListener("click", function () {
      setTab("office");
    });
    $("tab-chat").addEventListener("click", function () {
      setTab("chat");
    });
    $("office-send").addEventListener("click", sendOffice);
    $("office-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) sendOffice();
    });

    $("chat-send").addEventListener("click", sendChat);
    $("mode-single").addEventListener("click", function () {
      setMode("single");
    });
    $("mode-meeting").addEventListener("click", function () {
      setMode("meeting");
    });
    $("turn-pills").addEventListener("click", function (event) {
      var pill = event.target.closest(".pill");
      if (pill) setTurns(pill.dataset.turns);
    });

    $("clear-btn").addEventListener("click", clearScreen);
    $("rewind-btn").addEventListener("click", rewindScreen);

    var input = $("chat-input");
    input.addEventListener("input", function () {
      input.style.height = "auto";
      input.style.height = Math.min(120, input.scrollHeight) + "px";
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendChat();
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && state.session) syncFeed();
    });
  }

  function init() {
    bind();
    state.session = loadSession();
    if (state.session) {
      showApp();
    } else {
      showLogin("");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
