/* AI 비서실 — 에이전트 채팅방 + 비서실 지시
 * 정적 GitHub Pages용. 세션 토큰은 sessionStorage에만 저장한다.
 * 서버 주소·클라이언트 ID는 config.js에서 온다(공개 값).
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = "aio.session";
  var PREFS_KEY = "aio.prefs";
  var QUESTIONS_KEY = "aio.questions";
  var POLL_OFFICE_MS = 25000;
  var POLL_ROOM_MS = 28000;

  var state = {
    token: "",
    expiresAt: 0,
    user: null,
    tab: "office",
    target: "pickle",
    roomTarget: "pickle",
    mode: "single",
    turns: 4,
    questions: [],
    feed: [],
    clearedAt: null,
    sending: false,
    timers: { office: 0, room: 0 },
    lastSync: "",
    preview: false,
  };

  var dom = {};

  /* ------------------------------------------------------------ helpers */
  function $(id) {
    return document.getElementById(id);
  }

  function node(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function relayUrl(path) {
    return String(CFG.RELAY_URL || "").replace(/\/+$/, "") + path;
  }

  function configReady() {
    var id = String(CFG.GOOGLE_CLIENT_ID || "");
    var url = String(CFG.RELAY_URL || "");
    return /\.apps\.googleusercontent\.com$/.test(id) && /^https?:\/\//.test(url) && !/YOUR[_-]/i.test(id + url);
  }

  function fmtTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    } catch (e) {
      return "";
    }
  }

  function persona(source) {
    if (source === "pickle") return { key: "pickle", name: "피클 AI", emoji: "🥒" };
    return { key: "muse", name: "메타 뮤즈", emoji: "🎨" };
  }

  function parseMeetingMessage(text) {
    var raw = String(text || "");
    var lines = raw.split("\n");
    var head = (lines[0] || "").trim();
    var m = /^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*(?:주제\s*[:：]\s*)?(.*)$/.exec(head);
    if (!m) return { isMeeting: false, rest: raw };
    return {
      isMeeting: true,
      turn: parseInt(m[1], 10),
      max: parseInt(m[2], 10),
      headerTopic: (m[3] || "").trim(),
      rest: lines.slice(1).join("\n").trim(),
    };
  }

  function ApiError(status, body, retryAfter) {
    this.name = "ApiError";
    this.status = status || 0;
    this.body = body || null;
    this.retryAfter = retryAfter || "";
  }
  ApiError.prototype = Object.create(Error.prototype);

  function errorMessage(err) {
    if (err && err.status === 429) {
      return "요청이 잠깐 제한됐어요. " + (err.retryAfter || 60) + "초 뒤 다시 시도해 주세요.";
    }
    var detail = err && err.body && err.body.detail;
    if (typeof detail === "string") return detail;
    if (detail && detail.message) return detail.message;
    if (err && err.status) return "요청을 처리하지 못했어요 (" + err.status + ").";
    return "네트워크에 연결하지 못했어요.";
  }

  /* --------------------------------------------------------------- init */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  function init() {
    cacheDom();
    bindEvents();
    restorePrefs();
    state.preview = new URLSearchParams(location.search).get("preview") === "1";

    if (state.preview) {
      startPreview();
      return;
    }
    if (!configReady()) {
      showLogin("설정이 필요해요. config.js의 GOOGLE_CLIENT_ID와 RELAY_URL을 채워 주세요.", true);
      return;
    }
    var saved = loadSession();
    if (saved) {
      applySession(saved);
      enterOffice();
    } else {
      showLogin();
      waitForGoogle();
    }
  }

  function cacheDom() {
    dom.loginView = $("login-view");
    dom.mainView = $("office-view");
    dom.gsi = $("gsi-button");
    dom.loginHint = $("login-hint");
    dom.userName = $("user-name");
    dom.userEmail = $("user-email");
    dom.logout = $("logout");
    dom.tabOfficeBtn = $("tab-btn-office");
    dom.tabRoomBtn = $("tab-btn-room");
    dom.tabOffice = $("tab-office");
    dom.tabRoom = $("tab-room");
    dom.officeTarget = $("office-target");
    dom.officeThread = $("office-thread");
    dom.officeForm = $("office-form");
    dom.officeInput = $("office-input");
    dom.officeNote = $("office-note");
    dom.roomFeed = $("room-feed");
    dom.roomForm = $("room-form");
    dom.roomInput = $("room-input");
    dom.roomNote = $("room-note");
    dom.roomStatus = $("room-status");
    dom.roomStatusText = $("room-status-text");
    dom.roomClear = $("room-clear");
    dom.roomUndo = $("room-undo");
    dom.modeToggle = $("mode-toggle");
    dom.roomTarget = $("room-target");
    dom.turnPills = $("turn-pills");
    dom.toast = $("toast");
  }

  function bindEvents() {
    dom.tabOfficeBtn.addEventListener("click", function () {
      switchTab("office");
    });
    dom.tabRoomBtn.addEventListener("click", function () {
      switchTab("room");
    });
    dom.logout.addEventListener("click", function () {
      logout("");
    });

    dom.officeTarget.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-target]");
      if (!btn) return;
      state.target = btn.getAttribute("data-target");
      syncTargetUI(dom.officeTarget, state.target);
      savePrefs();
    });

    dom.roomTarget.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-target]");
      if (!btn) return;
      state.roomTarget = btn.getAttribute("data-target");
      syncTargetUI(dom.roomTarget, state.roomTarget);
      savePrefs();
    });

    dom.modeToggle.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-mode]");
      if (!btn) return;
      state.mode = btn.getAttribute("data-mode");
      applyModeUI();
      savePrefs();
    });

    dom.turnPills.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-turns]");
      if (!btn) return;
      state.turns = parseInt(btn.getAttribute("data-turns"), 10) || 4;
      applyModeUI();
      savePrefs();
    });

    dom.officeForm.addEventListener("submit", sendOffice);
    dom.roomForm.addEventListener("submit", sendRoom);

    [dom.officeInput, dom.roomInput].forEach(function (ta) {
      ta.addEventListener("input", function () {
        autosize(ta);
      });
      ta.addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          ta.form.requestSubmit ? ta.form.requestSubmit() : ta.form.dispatchEvent(new Event("submit"));
        }
      });
    });

    dom.roomClear.addEventListener("click", clearRoomView);
    dom.roomUndo.addEventListener("click", undoClearRoomView);

    document.addEventListener("visibilitychange", function () {
      if (document.hidden || !state.token) return;
      if (state.tab === "room") refreshRoom();
      else refreshOffice(false);
    });
  }

  function autosize(ta) {
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 132) + "px";
  }

  /* ------------------------------------------------------------- session */
  function applySession(saved) {
    state.token = saved.token || "";
    state.expiresAt = saved.expiresAt || 0;
    state.user = saved.user || null;
  }

  function saveSession() {
    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ token: state.token, expiresAt: state.expiresAt, user: state.user })
      );
    } catch (e) {
      /* 저장 실패는 무시 */
    }
  }

  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var saved = JSON.parse(raw);
      if (!saved || !saved.token || !saved.expiresAt) return null;
      if (saved.expiresAt * 1000 <= Date.now() + 5000) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return saved;
    } catch (e) {
      return null;
    }
  }

  function logout(reason) {
    state.token = "";
    state.expiresAt = 0;
    state.user = null;
    state.questions = [];
    state.feed = [];
    state.clearedAt = null;
    stopPolling();
    try {
      sessionStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(QUESTIONS_KEY);
    } catch (e) {
      /* noop */
    }
    dom.mainView.hidden = true;
    showLogin(reason || "");
    if (!state.preview) {
      resetGoogleButton();
      waitForGoogle();
    }
  }

  /* --------------------------------------------------------------- login */
  function showLogin(message, isInfo) {
    dom.mainView.hidden = true;
    dom.loginView.hidden = false;
    if (message) {
      dom.loginHint.textContent = message;
      dom.loginHint.className = isInfo ? "hint is-info" : "hint";
    } else {
      dom.loginHint.textContent = "";
      dom.loginHint.className = "hint";
    }
  }

  function setLoginHint(message, isInfo) {
    dom.loginHint.textContent = message || "";
    dom.loginHint.className = isInfo ? "hint is-info" : "hint";
  }

  function resetGoogleButton() {
    if (dom.gsi) dom.gsi.textContent = "";
  }

  function waitForGoogle(tries) {
    tries = typeof tries === "number" ? tries : 40;
    if (!dom.loginView || dom.loginView.hidden) return;
    if (window.google && window.google.accounts && window.google.accounts.id) {
      renderGoogleButton();
      return;
    }
    if (tries <= 0) {
      setLoginHint("구글 로그인을 불러오지 못했어요. 새로고침하거나 네트워크를 확인해 주세요.", true);
      return;
    }
    setTimeout(function () {
      waitForGoogle(tries - 1);
    }, 250);
  }

  function renderGoogleButton() {
    try {
      resetGoogleButton();
      window.google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: handleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
        ux_mode: "popup",
      });
      window.google.accounts.id.renderButton(dom.gsi, {
        type: "standard",
        theme: "outline",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        locale: "ko",
      });
      setLoginHint("", true);
    } catch (e) {
      setLoginHint("구글 로그인을 준비하지 못했어요. 새로고침해 주세요.", true);
    }
  }

  function handleCredential(response) {
    if (!response || !response.credential) return;
    setLoginHint("로그인 확인 중…", true);
    fetch(relayUrl("/api/auth/google"), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ credential: response.credential }),
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (res.ok && data && data.token) {
              applySession({ token: data.token, expiresAt: data.expires_at, user: data.user });
              saveSession();
              dom.loginView.hidden = true;
              enterOffice();
            } else if (res.status === 403) {
              setLoginHint("허용된 계정이 아니에요. ALLOWED_EMAILS를 확인해 주세요.", false);
            } else if (res.status === 503) {
              setLoginHint("서버 설정이 아직 끝나지 않았어요.(GOOGLE_CLIENT_ID/키)", false);
            } else {
              setLoginHint(errorMessage(new ApiError(res.status, data)), false);
            }
          });
      })
      .catch(function () {
        setLoginHint("서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.", false);
      });
  }

  /* ----------------------------------------------------------------- api */
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || "GET";
    var body = opts.body || null;
    var headers = { Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    if (state.token) headers.Authorization = "Bearer " + state.token;

    return fetch(relayUrl(path), {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    })
      .catch(function () {
        throw new ApiError(0, { detail: { message: "네트워크에 연결하지 못했어요." } });
      })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (res.status === 401 && opts.auth !== false) {
              logout("세션이 만료됐어요. 다시 로그인해 주세요.");
            }
            if (!res.ok) throw new ApiError(res.status, data, res.headers.get("Retry-After"));
            return data;
          });
      });
  }

  function handleError(err) {
    if (err && err.status === 401) return; // logout already ran
    toast(errorMessage(err));
  }

  /* ---------------------------------------------------------------- main */
  function enterOffice() {
    dom.loginView.hidden = true;
    dom.mainView.hidden = false;
    dom.userName.textContent = (state.user && state.user.name) || "지안";
    dom.userEmail.textContent = (state.user && state.user.email) || "";
    restoreQuestions();
    applyModeUI();
    syncTargetUI(dom.officeTarget, state.target);
    syncTargetUI(dom.roomTarget, state.roomTarget);
    switchTab(state.tab || "office", true);
    startPolling();
    refreshOffice(true);
  }

  function switchTab(tab, silent) {
    state.tab = tab === "room" ? "room" : "office";
    var isOffice = state.tab === "office";
    dom.tabOffice.hidden = !isOffice;
    dom.tabRoom.hidden = isOffice;
    dom.tabOfficeBtn.classList.toggle("is-active", isOffice);
    dom.tabRoomBtn.classList.toggle("is-active", !isOffice);
    dom.tabOfficeBtn.setAttribute("aria-selected", isOffice ? "true" : "false");
    dom.tabRoomBtn.setAttribute("aria-selected", !isOffice ? "true" : "false");

    if (isOffice) {
      renderOffice(false);
      refreshOffice(false);
    } else {
      renderRoom(true);
      refreshRoom();
    }
    if (!silent) savePrefs();
  }

  function startPolling() {
    stopPolling();
    state.timers.office = window.setInterval(function () {
      if (state.tab === "office" && !document.hidden) refreshOffice(false);
    }, POLL_OFFICE_MS);
    state.timers.room = window.setInterval(function () {
      if (state.tab === "room" && !document.hidden) refreshRoom();
    }, POLL_ROOM_MS);
  }

  function stopPolling() {
    if (state.timers.office) window.clearInterval(state.timers.office);
    if (state.timers.room) window.clearInterval(state.timers.room);
    state.timers.office = 0;
    state.timers.room = 0;
  }

  /* --------------------------------------------------------- tab 1: 지시 */
  function upsertQuestion(item) {
    if (!item || !item.id) return;
    var found = null;
    for (var i = 0; i < state.questions.length; i++) {
      if (state.questions[i].id === item.id) {
        found = state.questions[i];
        break;
      }
    }
    if (found) {
      found.status = item.status || found.status;
      found.reply = item.reply !== undefined ? item.reply : found.reply;
      found.replied_at = item.replied_at || found.replied_at;
      found.source = item.source || found.source;
      found.created_at = item.created_at || found.created_at;
      if (item.acked) found.acked = true;
      if (!found.question && item.message) found.question = item.message;
    } else {
      state.questions.push({
        id: item.id,
        question: item.message || "",
        source: item.source || "pickle",
        status: item.status || "pending",
        reply: item.reply || "",
        created_at: item.created_at || new Date().toISOString(),
        replied_at: item.replied_at || "",
        acked: !!item.acked,
      });
    }
    saveQuestions();
  }

  function saveQuestions() {
    try {
      sessionStorage.setItem(QUESTIONS_KEY, JSON.stringify(state.questions.slice(-60)));
    } catch (e) {
      /* noop */
    }
  }

  function restoreQuestions() {
    try {
      var raw = sessionStorage.getItem(QUESTIONS_KEY);
      if (raw) state.questions = JSON.parse(raw) || [];
    } catch (e) {
      state.questions = [];
    }
  }

  function refreshOffice(seed) {
    if (!state.token) return Promise.resolve();
    var chain = Promise.resolve();
    if (seed) {
      chain = api("/api/agent-chat/feed?limit=300")
        .then(function (feed) {
          (feed.items || [])
            .filter(function (item) {
              return !item.meeting_id;
            })
            .forEach(upsertQuestion);
        })
        .catch(function () {
          /* 지시 탭 시드는 실패해도 무시 */
        });
    }
    return chain
      .then(function () {
        return api("/api/muse-chat/replies?limit=100");
      })
      .then(function (data) {
        (data.items || []).forEach(function (item) {
          if (!item.meeting_id) upsertQuestion(item);
        });
        renderOffice(false);
        ackShownQuestions();
      })
      .catch(handleError);
  }

  function sortedQuestions() {
    return state.questions.slice().sort(function (a, b) {
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });
  }

  function renderOffice(forceScroll) {
    var el = dom.officeThread;
    var nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    el.textContent = "";
    var list = sortedQuestions();
    if (state.preview) el.appendChild(node("div", "notice", "미리보기 화면이에요 · 실제 데이터가 아니에요"));
    if (!list.length) {
      el.appendChild(node("div", "empty", "아직 지시가 없어요.\n아래에 한 번 묻고 답을 받아 보세요."));
      return;
    }
    list.forEach(function (q) {
      el.appendChild(officeEntry(q));
    });
    if (forceScroll || nearBottom) scrollToEnd(el);
  }

  function officeEntry(q) {
    var wrap = node("div", "group");
    var me = node("div", "msg me");
    var col = node("div", "col");
    col.appendChild(node("div", "bubble me", q.question || ""));
    col.appendChild(
      node("div", "meta", fmtTime(q.created_at) + " · " + persona(q.source).name + "에게")
    );
    me.appendChild(col);
    wrap.appendChild(me);

    if (q.status === "done" && q.reply) {
      wrap.appendChild(answerNode(q));
    } else {
      wrap.appendChild(typingNode(q.source));
    }
    return wrap;
  }

  function ackShownQuestions() {
    if (state.tab !== "office" || document.hidden || !state.token) return;
    var ids = state.questions
      .filter(function (q) {
        return q.status === "done" && q.reply && !q.acked;
      })
      .map(function (q) {
        return q.id;
      });
    if (!ids.length) return;
    api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } })
      .then(function () {
        ids.forEach(function (id) {
          state.questions.forEach(function (q) {
            if (q.id === id) q.acked = true;
          });
        });
        saveQuestions();
      })
      .catch(function () {
        /* 다음 폴링에서 다시 시도 */
      });
  }

  function sendOffice(event) {
    event.preventDefault();
    var text = dom.officeInput.value.trim();
    if (!text) return;
    if (state.preview) {
      toast("미리보기에서는 보낼 수 없어요.");
      return;
    }
    if (state.sending) return;
    setSending(true);
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, target: state.target, meeting_turns: 1 },
    })
      .then(function (res) {
        upsertQuestion(res.item);
        dom.officeInput.value = "";
        autosize(dom.officeInput);
        renderOffice(true);
        toast(persona(res.item.source).name + "에게 전달했어요.");
      })
      .catch(handleError)
      .then(function () {
        setSending(false);
      });
  }

  function setSending(flag) {
    state.sending = flag;
    var buttons = document.querySelectorAll(".send");
    for (var i = 0; i < buttons.length; i++) buttons[i].disabled = flag;
  }

  /* ------------------------------------------------------ tab 2: 채팅방 */
  function refreshRoom() {
    if (!state.token) return Promise.resolve();
    return api("/api/agent-chat/feed?limit=300")
      .then(function (data) {
        state.feed = data.items || [];
        state.lastSync = data.server_time || new Date().toISOString();
        renderRoom(false);
      })
      .catch(handleError);
  }

  function groupFeed(items) {
    var map = new Map();
    items.forEach(function (item) {
      var key = item.meeting_id || "s:" + item.id;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(item);
    });
    var groups = [];
    map.forEach(function (list, key) {
      list.sort(function (a, b) {
        var ai = a.turn_index || 1;
        var bi = b.turn_index || 1;
        if (ai !== bi) return ai - bi;
        return String(a.created_at || "").localeCompare(String(b.created_at || ""));
      });
      groups.push({ key: key, list: list });
    });
    groups.sort(function (a, b) {
      return String(a.list[0].created_at || "").localeCompare(String(b.list[0].created_at || ""));
    });
    return groups;
  }

  function renderRoom(forceScroll) {
    var el = dom.roomFeed;
    var nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    el.textContent = "";

    if (state.preview) el.appendChild(node("div", "notice", "미리보기 화면이에요 · 실제 데이터가 아니에요"));

    var visible = state.feed.filter(function (item) {
      return !state.clearedAt || String(item.created_at || "") > state.clearedAt;
    });

    var hiddenCount = state.feed.length - visible.length;
    if (hiddenCount > 0) {
      el.appendChild(node("div", "notice", "정리했어요 · " + hiddenCount + "개를 숨겼어요"));
    }

    if (!visible.length) {
      el.appendChild(node("div", "empty", "아직 대화가 없어요.\n아래에서 1회 질문이나 자동 회의를 시작해 보세요."));
    } else {
      groupFeed(visible).forEach(function (group) {
        el.appendChild(roomGroup(group));
      });
    }

    updateRoomStatus();
    if (forceScroll || nearBottom) scrollToEnd(el);
  }

  function roomGroup(group) {
    var wrap = node("div", "group");
    var first = group.list[0];
    var isMeeting = !!first.meeting_id;
    var parsed = parseMeetingMessage(first.message);
    var instruction = isMeeting ? first.topic || parsed.headerTopic || parsed.rest : first.message;

    var me = node("div", "msg me");
    var meCol = node("div", "col");
    meCol.appendChild(node("div", "bubble me", instruction || "(내용 없음)"));
    meCol.appendChild(node("div", "meta", fmtTime(first.created_at) + " · 나"));
    me.appendChild(meCol);
    wrap.appendChild(me);

    group.list.forEach(function (item) {
      if (item.meeting_id && (item.turn_index || 1) > 1) {
        wrap.appendChild(badgeLine(item));
      }
      if (item.status === "done" && item.reply) {
        wrap.appendChild(answerNode(item));
      } else {
        wrap.appendChild(typingNode(item.source, item));
      }
    });
    return wrap;
  }

  function badgeLine(item) {
    var p = persona(item.source);
    var div = node("div", "badge-line");
    div.textContent =
      "🤝 회의 " + (item.turn_index || 1) + "/" + (item.max_turns || 1) + " · " + p.name + "에게 전달 중";
    return div;
  }

  function answerNode(item) {
    var p = persona(item.source);
    var wrap = node("div", "msg left " + p.key);

    var av = node("span", "avatar", p.emoji);
    av.setAttribute("aria-hidden", "true");
    wrap.appendChild(av);

    var col = node("div", "col");
    var nameRow = node("div", "name-row");
    nameRow.appendChild(node("span", "name", p.name));
    if (item.meeting_id && (item.max_turns || 1) > 1) {
      nameRow.appendChild(node("span", "turn-chip", (item.turn_index || 1) + "/" + (item.max_turns || 1)));
    }
    col.appendChild(nameRow);

    var bubble = node("div", "bubble " + p.key, item.reply || "");
    col.appendChild(bubble);

    var metaText = fmtTime(item.replied_at || item.created_at);
    if (item.acked) metaText += " · 확인";
    col.appendChild(node("div", "meta", metaText));
    wrap.appendChild(col);
    return wrap;
  }

  function typingNode(source, item) {
    var p = persona(source);
    var wrap = node("div", "msg left " + p.key);
    var av = node("span", "avatar", p.emoji);
    av.setAttribute("aria-hidden", "true");
    wrap.appendChild(av);

    var col = node("div", "col");
    var nameRow = node("div", "name-row");
    nameRow.appendChild(node("span", "name", p.name));
    if (item && item.meeting_id && (item.max_turns || 1) > 1) {
      nameRow.appendChild(
        node("span", "turn-chip", (item.turn_index || 1) + "/" + (item.max_turns || 1))
      );
    }
    col.appendChild(nameRow);

    var bubble = node("div", "bubble " + p.key + " typing");
    bubble.appendChild(node("i"));
    bubble.appendChild(node("i"));
    bubble.appendChild(node("i"));
    bubble.setAttribute("aria-label", "답변을 기다리는 중");
    col.appendChild(bubble);
    wrap.appendChild(col);
    return wrap;
  }

  function updateRoomStatus() {
    var pending = state.feed.filter(function (item) {
      return item.status === "pending";
    }).length;
    dom.roomStatus.classList.toggle("is-waiting", pending > 0);
    dom.roomStatus.classList.toggle("is-idle", pending === 0);
    if (pending > 0) {
      dom.roomStatusText.textContent = "다음 답변을 기다려요 · " + pending + "개 대기";
    } else {
      dom.roomStatusText.textContent = "모두 답했어요 · " + fmtTime(state.lastSync) + " 동기화";
    }
  }

  function sendRoom(event) {
    event.preventDefault();
    var text = dom.roomInput.value.trim();
    if (!text) return;
    if (state.preview) {
      toast("미리보기에서는 보낼 수 없어요.");
      return;
    }
    if (state.sending) return;

    var isMeeting = state.mode === "meeting";
    var payload = { message: text, meeting_turns: isMeeting ? state.turns : 1 };
    if (!isMeeting) payload.target = state.roomTarget;

    setSending(true);
    api("/api/muse-chat/send", { method: "POST", body: payload })
      .then(function (res) {
        dom.roomInput.value = "";
        autosize(dom.roomInput);
        state.clearedAt = null;
        state.feed.push(res.item);
        renderRoom(true);
        toast(isMeeting ? state.turns + "턴 회의를 시작했어요." : persona(res.item.source).name + "에게 전달했어요.");
        window.setTimeout(refreshRoom, 1500);
      })
      .catch(handleError)
      .then(function () {
        setSending(false);
      });
  }

  function clearRoomView() {
    state.clearedAt = new Date().toISOString();
    dom.roomUndo.hidden = false;
    renderRoom(false);
    toast("화면에서만 정리했어요. 기록은 그대로예요.");
  }

  function undoClearRoomView() {
    state.clearedAt = null;
    dom.roomUndo.hidden = true;
    renderRoom(false);
  }

  function scrollToEnd(el) {
    el.scrollTop = el.scrollHeight;
  }

  /* ----------------------------------------------------------- prefs/UI */
  function restorePrefs() {
    try {
      var raw = sessionStorage.getItem(PREFS_KEY);
      if (raw) {
        var p = JSON.parse(raw) || {};
        if (p.tab === "room" || p.tab === "office") state.tab = p.tab;
        if (p.target === "muse" || p.target === "pickle") state.target = p.target;
        if (p.roomTarget === "muse" || p.roomTarget === "pickle") state.roomTarget = p.roomTarget;
        if (p.mode === "meeting" || p.mode === "single") state.mode = p.mode;
        if ([4, 6, 8].indexOf(p.turns) >= 0) state.turns = p.turns;
      }
    } catch (e) {
      /* noop */
    }
  }

  function savePrefs() {
    try {
      sessionStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          tab: state.tab,
          target: state.target,
          roomTarget: state.roomTarget,
          mode: state.mode,
          turns: state.turns,
        })
      );
    } catch (e) {
      /* noop */
    }
  }

  function syncTargetUI(container, value) {
    if (!container) return;
    var buttons = container.querySelectorAll("[data-target]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].classList.toggle("is-active", buttons[i].getAttribute("data-target") === value);
    }
  }

  function applyModeUI() {
    var isMeeting = state.mode === "meeting";
    var modeButtons = dom.modeToggle.querySelectorAll("[data-mode]");
    for (var i = 0; i < modeButtons.length; i++) {
      modeButtons[i].classList.toggle(
        "is-active",
        modeButtons[i].getAttribute("data-mode") === state.mode
      );
    }
    dom.turnPills.hidden = !isMeeting;
    dom.roomTarget.hidden = isMeeting;

    var pills = dom.turnPills.querySelectorAll("[data-turns]");
    for (var j = 0; j < pills.length; j++) {
      pills[j].classList.toggle(
        "is-active",
        parseInt(pills[j].getAttribute("data-turns"), 10) === state.turns
      );
    }

    if (isMeeting) {
      dom.roomInput.placeholder = "회의 주제를 적어 주세요";
      dom.roomNote.textContent = state.turns + "턴 회의 · 뮤즈↔피클 번갈아 · 28초 동기화";
    } else {
      dom.roomInput.placeholder = "질문을 적어 주세요";
      dom.roomNote.textContent = "한 번 묻고 답을 받아요 · 28초 동기화";
    }
  }

  function toast(message) {
    if (!message) return;
    dom.toast.textContent = message;
    dom.toast.hidden = false;
    window.clearTimeout(toast._timer);
    toast._timer = window.setTimeout(function () {
      dom.toast.hidden = true;
    }, 2600);
  }

  /* ------------------------------------------------------------- preview */
  function startPreview() {
    var now = Date.now();
    var iso = function (minutesAgo) {
      return new Date(now - minutesAgo * 60000).toISOString();
    };

    state.user = { name: "지안", email: "preview@local" };
    state.feed = [
      {
        id: "itm_prev0001",
        message:
          "[자동 회의 1/4] 주제: 겨울 시즌 원석 팔찌 기획\n\n겨울 시즌 원석 팔찌 기획안을 4턴으로 정리해 줘.",
        source: "agent-room",
        status: "done",
        reply:
          "초안입니다.\n1) 12월 한정 '설원' 라인 — 투명 석영 + 실버\n2) 가격대 2만 9천 원\n3) 상세페이지 3장 + 릴스 2편",
        created_at: iso(48),
        replied_at: iso(46),
        acked: false,
        meeting_id: "mtg_prev0001",
        topic: "겨울 시즌 원석 팔찌 기획",
        turn_index: 1,
        max_turns: 4,
        turns_left: 3,
      },
      {
        id: "itm_prev0002",
        message:
          "[자동 회의 2/4] 주제: 겨울 시즌 원석 팔찌 기획\n\n[지시] 겨울 시즌 원석 팔찌 기획안을 4턴으로 정리해 줘.\n\n[상대 직전 답변]\n> 초안입니다.\n\n이어서 피클 AI 답변을 주세요. (실행·자료·브라우저)",
        source: "pickle",
        status: "done",
        reply: "재고 기준으로 투명 석영 30개, 실버 925 부자재 40세트면 3주 치 제작이 가능해요.",
        created_at: iso(44),
        replied_at: iso(42),
        acked: false,
        meeting_id: "mtg_prev0001",
        topic: "겨울 시즌 원석 팔찌 기획",
        turn_index: 2,
        max_turns: 4,
        turns_left: 2,
      },
      {
        id: "itm_prev0003",
        message:
          "[자동 회의 3/4] 주제: 겨울 시즌 원석 팔찌 기획\n\n[지시] 겨울 시즌 원석 팔찌 기획안을 4턴으로 정리해 줘.",
        source: "agent-room",
        status: "done",
        reply: "가격은 2만 9천 원, 2개 묶음 5만 원으로 잡고 첫 주는 릴스 2편만 돌리는 걸 추천해요.",
        created_at: iso(40),
        replied_at: iso(38),
        acked: false,
        meeting_id: "mtg_prev0001",
        topic: "겨울 시즌 원석 팔찌 기획",
        turn_index: 3,
        max_turns: 4,
        turns_left: 1,
      },
      {
        id: "itm_prev0004",
        message:
          "[자동 회의 4/4] 주제: 겨울 시즌 원석 팔찌 기획\n\n[지시] 겨울 시즌 원석 팔찌 기획안을 4턴으로 정리해 줘.",
        source: "pickle",
        status: "pending",
        reply: null,
        created_at: iso(36),
        replied_at: null,
        acked: false,
        meeting_id: "mtg_prev0001",
        topic: "겨울 시즌 원석 팔찌 기획",
        turn_index: 4,
        max_turns: 4,
        turns_left: 0,
      },
      {
        id: "itm_prev0005",
        message: "이번 주 금요일까지 할 일을 세 개만 정리해 줘.",
        source: "pickle",
        status: "done",
        reply: "1) 상세페이지 3장 마감\n2) 릴스 2편 촬영\n3) 12월 정산 증빙 정리",
        created_at: iso(150),
        replied_at: iso(147),
        acked: true,
        meeting_id: null,
        topic: "이번 주 금요일까지 할 일을 세 개만 정리해 줘.",
        turn_index: 1,
        max_turns: 1,
        turns_left: 0,
      },
    ];

    state.questions = [
      {
        id: "itm_prev0005",
        question: "이번 주 금요일까지 할 일을 세 개만 정리해 줘.",
        source: "pickle",
        status: "done",
        reply: "1) 상세페이지 3장 마감\n2) 릴스 2편 촬영\n3) 12월 정산 증빙 정리",
        created_at: iso(150),
        replied_at: iso(147),
        acked: true,
      },
      {
        id: "itm_prev0006",
        question: "겨울 시즌에 잘 팔리는 원석 색을 알려 줘.",
        source: "muse",
        status: "pending",
        reply: "",
        created_at: iso(4),
        replied_at: "",
        acked: false,
      },
    ];

    dom.loginView.hidden = true;
    dom.mainView.hidden = false;
    dom.userName.textContent = state.user.name;
    dom.userEmail.textContent = "미리보기";
    applyModeUI();
    syncTargetUI(dom.officeTarget, state.target);
    syncTargetUI(dom.roomTarget, state.roomTarget);

    var params = new URLSearchParams(location.search);
    var tab = params.get("tab");
    var turns = parseInt(params.get("turns"), 10);
    if ([4, 6, 8].indexOf(turns) >= 0) state.turns = turns;
    if (params.get("mode") === "meeting") state.mode = "meeting";
    applyModeUI();

    state.lastSync = new Date().toISOString();
    switchTab(tab === "room" ? "room" : "office", true);
    renderOffice(true);
    renderRoom(true);
    state.token = "";
  }
})();
