import type { RouteResponse } from "spacepress/server";

export const access = "anyone";

const CLIENT_JS = `"use strict";
(function () {
  var STORE_KEY = "clm_pwa_device_v1";
  var statusEl = document.getElementById("status");
  var pairView = document.getElementById("pair-view");
  var appView = document.getElementById("app-view");
  var tabBar = document.getElementById("tab-bar");
  var contentEl = document.getElementById("content");
  var pairError = document.getElementById("pair-error");
  var appError = document.getElementById("app-error");
  var currentTab = "home";
  var currentScheduleView = "mine";
  var currentLookupView = "talks";
  var currentMe = null;
  var renderSeq = 0;
  var activeAbortController = null;
  var nextDomId = 0;

  function b64url(bytes) {
    var bin = "";
    var arr = new Uint8Array(bytes);
    for (var i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
    return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }

  function b64std(bytes) {
    var bin = "";
    var arr = new Uint8Array(bytes);
    for (var i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
  }

  function fromB64url(str) {
    var pad = str.replace(/-/g, "+").replace(/_/g, "/");
    while (pad.length % 4) pad += "=";
    var bin = atob(pad);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function sha256Hex(text) {
    var data = new TextEncoder().encode(text);
    var digest = await crypto.subtle.digest("SHA-256", data);
    var arr = new Uint8Array(digest);
    var hex = "";
    for (var i = 0; i < arr.length; i += 1) hex += arr[i].toString(16).padStart(2, "0");
    return hex;
  }

  function loadDevice() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveDevice(d) {
    localStorage.setItem(STORE_KEY, JSON.stringify(d));
  }

  function clearDevice() {
    localStorage.removeItem(STORE_KEY);
  }

  function showErr(el, msg) {
    el.setAttribute("role", "alert");
    el.setAttribute("aria-live", "assertive");
    el.setAttribute("aria-atomic", "true");
    el.classList.toggle("hidden", false);
    el.textContent = msg || "";
  }

  function initLiveRegion(el, isAlert) {
    el.setAttribute("role", isAlert ? "alert" : "status");
    el.setAttribute("aria-live", isAlert ? "assertive" : "polite");
    el.setAttribute("aria-atomic", "true");
    return el;
  }

  function ensureId(el, prefix) {
    if (!el.id) {
      nextDomId += 1;
      el.id = prefix + "-" + nextDomId;
    }
    return el.id;
  }

  function setFieldError(inputEl, errorEl) {
    if (!inputEl || !errorEl) return;
    var errId = ensureId(errorEl, "err");
    inputEl.setAttribute("aria-invalid", "true");
    inputEl.setAttribute("aria-describedby", errId);
  }

  function clearFieldError(inputEl) {
    if (!inputEl) return;
    inputEl.removeAttribute("aria-invalid");
    inputEl.removeAttribute("aria-describedby");
  }

  function focusElement(el, makeFocusable) {
    if (!el) return;
    if (makeFocusable) {
      el.setAttribute("tabindex", "-1");
    }
    if (typeof el.focus === "function") {
      el.focus();
    }
  }

  function findFirstHeading(container, tagName) {
    if (!container) return null;
    if (typeof container.querySelector === "function") {
      return container.querySelector(tagName);
    }
    if (typeof container.querySelectorAll === "function") {
      var list = container.querySelectorAll(tagName);
      return list && list.length > 0 ? list[0] : null;
    }
    return null;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function addHeading(text) {
    var h = document.createElement("h2");
    h.textContent = text;
    contentEl.appendChild(h);
    return h;
  }

  function addSubheading(text) {
    var h = document.createElement("h3");
    h.textContent = text;
    contentEl.appendChild(h);
  }

  function addItem(title, meta, badgeText) {
    var div = document.createElement("div");
    div.className = "item";
    var head = document.createElement("div");
    head.className = "item-head";
    var strong = document.createElement("div");
    strong.style.fontWeight = "600";
    strong.textContent = title;
    head.appendChild(strong);
    if (badgeText) {
      var badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = badgeText;
      head.appendChild(badge);
    }
    div.appendChild(head);
    if (meta) {
      var p = document.createElement("div");
      p.className = "muted";
      p.style.margin = "2px 0 0";
      p.textContent = meta;
      div.appendChild(p);
    }
    contentEl.appendChild(div);
  }

  function appendSubtabs(items, activeKey, onSelect) {
    var bar = document.createElement("div");
    bar.className = "subtabs";
    bar.setAttribute("role", "tablist");
    for (var i = 0; i < items.length; i += 1) {
      (function (entry) {
        var btn = document.createElement("button");
        btn.type = "button";
        var isActive = entry.key === activeKey;
        btn.className = isActive ? "active" : "";
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", isActive ? "true" : "false");
        btn.textContent = entry.label;
        btn.addEventListener("click", function () {
          onSelect(entry.key);
        });
        bar.appendChild(btn);
      })(items[i]);
    }
    contentEl.appendChild(bar);
  }

  function friendlyErrorMessage(err) {
    if (err && err.status === 401) {
      return "Session expired or unauthorized. Please reconnect this device.";
    }
    if (err && err.status === 403) {
      return "Access restricted for this device.";
    }
    if (err && err.name === "TypeError") {
      return "Network error. Check your connection and try again.";
    }
    return err && err.message ? err.message : "Request failed.";
  }

  function resetLocalSession(statusText) {
    renderSeq += 1;
    if (activeAbortController) {
      try { activeAbortController.abort(); } catch (e) {}
      activeAbortController = null;
    }
    currentMe = null;
    currentTab = "home";
    currentScheduleView = "mine";
    currentLookupView = "talks";
    clearDevice();
    if (statusText) {
      statusEl.textContent = statusText;
    }
  }

  function handleUnauthorized(err) {
    var msg = friendlyErrorMessage(err);
    resetLocalSession(msg);
    clearChildren(contentEl);
    showErr(appError, "");
    updateView();
    showErr(pairError, msg);
  }

  function canonicalQueryFromRoute(routePath) {
    var qIdx = routePath.indexOf("?");
    if (qIdx < 0) {
      return { pathname: routePath, canonicalQuery: "{}" };
    }
    var pathname = routePath.slice(0, qIdx);
    var rawQuery = routePath.slice(qIdx + 1);
    if (!rawQuery) {
      return { pathname: pathname, canonicalQuery: "{}" };
    }
    var params = new URLSearchParams(rawQuery);
    var keys = [];
    params.forEach(function (_val, key) {
      if (keys.indexOf(key) === -1) keys.push(key);
    });
    keys.sort();
    var parts = [];
    for (var i = 0; i < keys.length; i += 1) {
      var k = keys[i];
      parts.push(JSON.stringify(k) + ":" + JSON.stringify(params.get(k) || ""));
    }
    return { pathname: pathname, canonicalQuery: "{" + parts.join(",") + "}" };
  }

  function derInt(raw) {
    var i = 0;
    while (i < raw.length - 1 && raw[i] === 0) i += 1;
    var trimmed = raw.slice(i);
    if (trimmed[0] & 0x80) {
      var padded = new Uint8Array(trimmed.length + 1);
      padded[0] = 0;
      padded.set(trimmed, 1);
      return padded;
    }
    return trimmed;
  }

  function p1363ToDer(p1363) {
    var arr = new Uint8Array(p1363);
    if (arr.length !== 64) return arr;
    var r = derInt(arr.slice(0, 32));
    var s = derInt(arr.slice(32, 64));
    var totalLen = 2 + r.length + 2 + s.length;
    var out = new Uint8Array(2 + totalLen);
    var pos = 0;
    out[pos++] = 0x30;
    out[pos++] = totalLen;
    out[pos++] = 0x02;
    out[pos++] = r.length;
    out.set(r, pos);
    pos += r.length;
    out[pos++] = 0x02;
    out[pos++] = s.length;
    out.set(s, pos);
    return out;
  }

  async function signedFetch(method, routePath, bodyText, signal) {
    var dev = loadDevice();
    if (!dev) throw new Error("Device not paired.");
    var privKey = await crypto.subtle.importKey(
      "pkcs8",
      fromB64url(dev.privateKeyPkcs8),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    var ts = String(Math.floor(Date.now() / 1000));
    var nonceBytes = new Uint8Array(12);
    crypto.getRandomValues(nonceBytes);
    var nonce = b64url(nonceBytes);
    var body = bodyText || "";
    var bodyHash = await sha256Hex(body);
    var tokenHash = await sha256Hex(dev.accessToken);
    var parsedRoute = canonicalQueryFromRoute(routePath);
    var canonical = [
      "CLM-MOBILE-V1",
      method.toUpperCase(),
      parsedRoute.pathname,
      parsedRoute.canonicalQuery,
      bodyHash,
      ts,
      nonce,
      tokenHash,
    ].join("\\n");
    var sigRaw = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privKey,
      new TextEncoder().encode(canonical)
    );
    var sigDer = p1363ToDer(sigRaw);
    var headers = {
      authorization: "Bearer " + dev.accessToken,
      "x-clm-device-id": dev.deviceId,
      "x-clm-timestamp": ts,
      "x-clm-nonce": nonce,
      "x-clm-signature": b64url(sigDer),
    };
    if (body) headers["content-type"] = "application/json";
    var fetchOpts = { method: method, headers: headers, body: body || undefined };
    if (signal) fetchOpts.signal = signal;
    var res = await fetch(routePath, fetchOpts);
    var json = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var httpErr = new Error(json.message || ("HTTP " + res.status));
      httpErr.status = res.status;
      throw httpErr;
    }
    return json;
  }

  function makeTextEl(tag, text, className) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = text;
    return el;
  }

  function makeButton(label, className) {
    var btn = document.createElement("button");
    btn.type = "button";
    if (className) btn.className = className;
    btn.textContent = label;
    return btn;
  }

  function setStatusMsg(el, msg, isErr) {
    el.setAttribute("role", isErr ? "alert" : "status");
    el.setAttribute("aria-live", isErr ? "assertive" : "polite");
    el.setAttribute("aria-atomic", "true");
    el.className = isErr ? "err" : "ok";
    el.textContent = msg || "";
  }

  function appendPushSection(container) {
    var wrap = document.createElement("div");
    wrap.className = "inline-form";
    wrap.appendChild(makeTextEl("h3", "Push Notifications"));
    var msgEl = initLiveRegion(makeTextEl("p", "Checking notification settings...", "muted"), false);
    msgEl.style.margin = "0 0 8px";
    wrap.appendChild(msgEl);
    var actions = document.createElement("div");
    actions.className = "row";
    wrap.appendChild(actions);
    var feedback = initLiveRegion(makeTextEl("p", "", "ok"), false);
    wrap.appendChild(feedback);
    container.appendChild(wrap);

    function renderPushState(info, restoreFocus) {
      var activeEl = document.activeElement;
      var shouldRestoreFocus = Boolean(
        restoreFocus || (activeEl && typeof actions.contains === "function" && actions.contains(activeEl))
      );
      clearChildren(actions);
      var available = Boolean(info && info.vapidPublicKey);
      var subscribed = Boolean(info && info.subscribed);
      if (!available) {
        msgEl.textContent = "Push notifications are not enabled on this server yet.";
        if (shouldRestoreFocus) focusElement(msgEl, true);
        return;
      }
      msgEl.textContent = subscribed
        ? "Notifications are enabled for this device."
        : "Notifications are currently disabled for this device.";

      if (!subscribed) {
        var enableBtn = makeButton("Enable notifications");
        enableBtn.addEventListener("click", async function () {
          setStatusMsg(feedback, "", false);
          if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
            setStatusMsg(feedback, "This browser does not support web push notifications.", true);
            return;
          }
          enableBtn.disabled = true;
          try {
            var perm = await Notification.requestPermission();
            if (perm !== "granted") {
              setStatusMsg(feedback, "Notification permission was not granted.", true);
              enableBtn.disabled = false;
              return;
            }
            var reg = await navigator.serviceWorker.ready;
            var sub = await reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: fromB64url(info.vapidPublicKey),
            });
            var subJson = sub && typeof sub.toJSON === "function" ? sub.toJSON() : null;
            if (!subJson || !subJson.endpoint || !subJson.keys || !subJson.keys.p256dh || !subJson.keys.auth) {
              throw new Error("Browser returned an incomplete push subscription.");
            }
            var saved = await signedFetch(
              "PUT",
              "/clm-mobile/v1/web-push/subscription",
              JSON.stringify({
                endpoint: subJson.endpoint,
                keys: {
                  p256dh: subJson.keys.p256dh,
                  auth: subJson.keys.auth,
                },
                notifyMessages: true,
                notifyAssignments: true,
                notifyInbox: true,
                notifyReports: false,
              })
            );
            setStatusMsg(feedback, "Push notifications enabled.", false);
            renderPushState(saved, true);
          } catch (err) {
            if (err && err.status === 401) {
              handleUnauthorized(err);
              return;
            }
            enableBtn.disabled = false;
            setStatusMsg(feedback, err && err.message ? err.message : "Could not enable notifications.", true);
          }
        });
        actions.appendChild(enableBtn);
        if (shouldRestoreFocus) focusElement(enableBtn, false);
      } else {
        var testBtn = makeButton("Send test push", "secondary");
        testBtn.addEventListener("click", async function () {
          setStatusMsg(feedback, "", false);
          testBtn.disabled = true;
          try {
            await signedFetch("POST", "/clm-mobile/v1/web-push/test", "{}");
            setStatusMsg(feedback, "Test push notification sent.", false);
          } catch (err) {
            if (err && err.status === 401) {
              handleUnauthorized(err);
              return;
            }
            setStatusMsg(feedback, err && err.message ? err.message : "Could not send test push.", true);
          } finally {
            testBtn.disabled = false;
          }
        });
        actions.appendChild(testBtn);

        var disableBtn = makeButton("Disable notifications", "danger");
        disableBtn.addEventListener("click", async function () {
          setStatusMsg(feedback, "", false);
          disableBtn.disabled = true;
          try {
            await signedFetch("DELETE", "/clm-mobile/v1/web-push/subscription");
            if ("serviceWorker" in navigator) {
              try {
                var reg = await navigator.serviceWorker.ready;
                var existing = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
                if (existing) await existing.unsubscribe();
              } catch (e) {
                // Server subscription already removed.
              }
            }
            setStatusMsg(feedback, "Push notifications disabled.", false);
            renderPushState({
              vapidPublicKey: info.vapidPublicKey,
              subscribed: false,
            }, true);
          } catch (err) {
            if (err && err.status === 401) {
              handleUnauthorized(err);
              return;
            }
            disableBtn.disabled = false;
            setStatusMsg(feedback, err && err.message ? err.message : "Could not disable notifications.", true);
          }
        });
        actions.appendChild(disableBtn);
        if (shouldRestoreFocus) focusElement(testBtn, false);
      }
    }

    signedFetch("GET", "/clm-mobile/v1/web-push/subscription")
      .then(function (info) {
        renderPushState(info, false);
      })
      .catch(function (err) {
        if (err && err.status === 401) {
          handleUnauthorized(err);
          return;
        }
        msgEl.textContent = "Could not load push settings.";
        setStatusMsg(feedback, err && err.message ? err.message : "Request failed.", true);
      });
  }

  function appendAdminNoticeForm(container, noticeOpts) {
    var form = document.createElement("div");
    form.className = "inline-form";
    form.appendChild(makeTextEl("h3", "Post a Notice"));

    var titleLabel = makeTextEl("label", "Title (optional)");
    var titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.maxLength = 120;
    titleInput.placeholder = "Short heading";
    titleLabel.appendChild(titleInput);
    form.appendChild(titleLabel);

    var bodyLabel = makeTextEl("label", "Message");
    var bodyInput = document.createElement("textarea");
    bodyInput.placeholder = "Write a notice for the congregation...";
    bodyLabel.appendChild(bodyInput);
    form.appendChild(bodyLabel);

    var submitBtn = makeButton("Post notice");
    var feedback = initLiveRegion(makeTextEl("p", "", "ok"), false);
    ensureId(feedback, "notice-feedback");
    form.appendChild(submitBtn);
    form.appendChild(feedback);

    bodyInput.addEventListener("input", function () {
      clearFieldError(bodyInput);
    });

    submitBtn.addEventListener("click", async function () {
      clearFieldError(bodyInput);
      setStatusMsg(feedback, "", false);
      var titleVal = titleInput.value.trim();
      var bodyVal = bodyInput.value.trim();
      if (!bodyVal) {
        setStatusMsg(feedback, "Enter a notice message.", true);
        setFieldError(bodyInput, feedback);
        focusElement(bodyInput, false);
        return;
      }
      submitBtn.disabled = true;
      try {
        await signedFetch(
          "POST",
          "/clm-mobile/v1/messages",
          JSON.stringify({
            title: titleVal,
            body: bodyVal,
          })
        );
        titleInput.value = "";
        bodyInput.value = "";
        await renderTab("notices", { noticePosted: true });
      } catch (err) {
        if (err && err.status === 401) {
          handleUnauthorized(err);
          return;
        }
        submitBtn.disabled = false;
        setStatusMsg(feedback, err && err.message ? err.message : "Could not post notice.", true);
      }
    });

    container.appendChild(form);
    if (noticeOpts && noticeOpts.noticePosted) {
      setStatusMsg(feedback, "Notice posted.", false);
      focusElement(titleInput, false);
    }
  }

  function appendReportItem(container, row) {
    var existing = row.report || null;
    var locked = Boolean(existing && existing.locked);
    var mLabel = row.label || (row.year + "-" + String(row.month).padStart(2, "0"));
    var mStatus = existing
      ? (locked ? "Submitted (locked)" : "Submitted")
      : (row.due ? "Due now" : "Open");

    var wrap;
    if (locked) {
      wrap = document.createElement("div");
      wrap.className = "item";
      var titleEl = makeTextEl("h3", mLabel);
      titleEl.style.margin = "0";
      wrap.appendChild(titleEl);
    } else {
      wrap = document.createElement("fieldset");
      wrap.className = "item report-fieldset";
      var legendEl = makeTextEl("legend", mLabel);
      wrap.appendChild(legendEl);
    }
    var metaEl = makeTextEl("div", mStatus, "muted");
    metaEl.style.margin = "2px 0 0";
    wrap.appendChild(metaEl);

    if (!locked) {
      var form = document.createElement("div");
      form.className = "inline-form";

      var sharedLabel = document.createElement("label");
      sharedLabel.className = "check-row";
      var sharedInput = document.createElement("input");
      sharedInput.type = "checkbox";
      sharedInput.checked = Boolean(existing && existing.sharedInMinistry);
      sharedLabel.appendChild(sharedInput);
      sharedLabel.appendChild(document.createTextNode("Shared in the ministry"));
      form.appendChild(sharedLabel);

      var auxLabel = document.createElement("label");
      auxLabel.className = "check-row";
      var auxInput = document.createElement("input");
      auxInput.type = "checkbox";
      auxInput.checked = Boolean(existing && existing.auxiliaryPioneer);
      auxLabel.appendChild(auxInput);
      auxLabel.appendChild(document.createTextNode("Auxiliary pioneer"));
      form.appendChild(auxLabel);

      var studiesLabel = makeTextEl("label", "Bible studies (optional)");
      var studiesInput = document.createElement("input");
      studiesInput.type = "number";
      studiesInput.min = "0";
      studiesInput.step = "1";
      studiesInput.placeholder = "0";
      if (existing && typeof existing.bibleStudies === "number" && existing.bibleStudies > 0) {
        studiesInput.value = String(existing.bibleStudies);
      }
      studiesLabel.appendChild(studiesInput);
      form.appendChild(studiesLabel);

      var hoursLabel = makeTextEl("label", "Hours (auxiliary pioneer only)");
      var hoursInput = document.createElement("input");
      hoursInput.type = "number";
      hoursInput.min = "0";
      hoursInput.max = "744";
      hoursInput.step = "0.5";
      hoursInput.placeholder = "0";
      if (existing && typeof existing.hours === "number") {
        hoursInput.value = String(existing.hours);
      }
      hoursLabel.appendChild(hoursInput);
      form.appendChild(hoursLabel);

      var saveBtn = makeButton("Save report");
      saveBtn.setAttribute("aria-label", "Save report for " + mLabel);
      var feedback = initLiveRegion(makeTextEl("p", "", "ok"), false);
      ensureId(feedback, "report-feedback");
      form.appendChild(saveBtn);
      form.appendChild(feedback);

      function syncFieldState() {
        var shared = sharedInput.checked;
        auxInput.disabled = !shared;
        studiesInput.disabled = !shared;
        if (!shared) {
          auxInput.checked = false;
          studiesInput.value = "";
          clearFieldError(studiesInput);
          clearFieldError(hoursInput);
        }
        var aux = shared && auxInput.checked;
        hoursInput.disabled = !aux;
        if (!aux) {
          hoursInput.value = "";
          clearFieldError(hoursInput);
        }
      }

      sharedInput.addEventListener("change", syncFieldState);
      auxInput.addEventListener("change", syncFieldState);
      studiesInput.addEventListener("input", function () {
        clearFieldError(studiesInput);
      });
      hoursInput.addEventListener("input", function () {
        clearFieldError(hoursInput);
      });
      syncFieldState();

      saveBtn.addEventListener("click", async function () {
        clearFieldError(studiesInput);
        clearFieldError(hoursInput);
        setStatusMsg(feedback, "", false);
        var shared = sharedInput.checked;
        var aux = shared && auxInput.checked;
        var studiesStr = shared ? studiesInput.value.trim() : "";
        var studiesVal = studiesStr === "" ? 0 : Number(studiesStr);
        if (!Number.isInteger(studiesVal) || studiesVal < 0) {
          setStatusMsg(feedback, "Bible studies must be a whole number.", true);
          setFieldError(studiesInput, feedback);
          focusElement(studiesInput, false);
          return;
        }
        var hoursStr = aux ? hoursInput.value.trim() : "";
        var hoursVal = hoursStr === "" ? null : Number(hoursStr);
        if (hoursVal !== null && (isNaN(hoursVal) || hoursVal < 0 || hoursVal > 744)) {
          setStatusMsg(feedback, "Hours must be between 0 and 744.", true);
          setFieldError(hoursInput, feedback);
          focusElement(hoursInput, false);
          return;
        }
        saveBtn.disabled = true;
        try {
          await signedFetch(
            "PUT",
            "/clm-mobile/v1/reports",
            JSON.stringify({
              year: row.year,
              month: row.month,
              sharedInMinistry: shared,
              auxiliaryPioneer: aux,
              bibleStudies: studiesVal,
              hours: aux ? hoursVal : null,
            })
          );
          setStatusMsg(feedback, "Report saved.", false);
          metaEl.textContent = "Submitted";
        } catch (err) {
          if (err && err.status === 401) {
            handleUnauthorized(err);
            return;
          }
          setStatusMsg(feedback, err && err.message ? err.message : "Could not save report.", true);
        } finally {
          saveBtn.disabled = false;
        }
      });

      wrap.appendChild(form);
    }

    container.appendChild(wrap);
  }

  async function renderTab(tab, opts) {
    renderSeq += 1;
    var seq = renderSeq;
    if (activeAbortController) {
      try { activeAbortController.abort(); } catch (e) {}
      activeAbortController = null;
    }
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    activeAbortController = controller;
    var signal = controller ? controller.signal : undefined;

    currentTab = tab;
    var btns = tabBar.querySelectorAll("button");
    for (var i = 0; i < btns.length; i += 1) {
      var isCurrent = btns[i].getAttribute("data-tab") === tab;
      btns[i].classList.toggle("active", isCurrent);
      if (isCurrent) {
        btns[i].setAttribute("aria-current", "page");
      } else {
        btns[i].removeAttribute("aria-current");
      }
    }
    showErr(appError, "");
    clearChildren(contentEl);
    var loadingHeading = addHeading("Loading...");
    if (opts && opts.focusHeading) {
      focusElement(loadingHeading, true);
    }
    try {
      if (tab === "home") {
        var me = await signedFetch("GET", "/clm-mobile/v1/me", undefined, signal);
        if (seq !== renderSeq) return;
        currentMe = me;
        clearChildren(contentEl);
        var displayName = me.participant ? (me.participant.displayName || me.participant.name || "Connected") : "Connected";
        addHeading(displayName);
        addItem("Mode", me.mode || "participant");
        var firstGroup = me.groupLeader && me.groupLeader.groups && me.groupLeader.groups[0] ? me.groupLeader.groups[0].label : "";
        if (firstGroup) {
          addItem("Group", firstGroup);
        }
        statusEl.textContent = "Paired as " + displayName;
        var quickWrap = document.createElement("div");
        quickWrap.className = "inline-form";
        quickWrap.appendChild(makeTextEl("h3", "Quick Lookup"));
        var quickRow = document.createElement("div");
        quickRow.className = "row";
        var talksBtn = makeButton("Public talks", "secondary");
        talksBtn.addEventListener("click", function () {
          currentLookupView = "talks";
          renderTab("lookup");
        });
        var terrBtn = makeButton("My territories", "secondary");
        terrBtn.addEventListener("click", function () {
          currentLookupView = "territories";
          renderTab("lookup");
        });
        quickRow.appendChild(talksBtn);
        quickRow.appendChild(terrBtn);
        quickWrap.appendChild(quickRow);
        contentEl.appendChild(quickWrap);
        appendPushSection(contentEl);
      } else if (tab === "schedule") {
        if (!currentMe) {
          var schedMe = await signedFetch("GET", "/clm-mobile/v1/me", undefined, signal);
          if (seq !== renderSeq) return;
          currentMe = schedMe;
        }
        var isAdmin = Boolean(currentMe && currentMe.isAdministrator === true);
        if (currentScheduleView === "requests" && !isAdmin) {
          currentScheduleView = "mine";
        }
        var schedSubtabs = [
          { key: "mine", label: "My Parts" },
          { key: "congregation", label: "Congregation" },
        ];
        if (isAdmin) {
          schedSubtabs.push({ key: "requests", label: "Requests" });
        }
        if (currentScheduleView === "mine") {
          var data = await signedFetch("GET", "/clm-mobile/v1/assignments", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Schedule");
          appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
            currentScheduleView = nextKey;
            renderTab("schedule");
          });
          var list = data.assignments || [];
          if (list.length === 0) addItem("No upcoming parts", "Check back after the next schedule update.");
          for (var j = 0; j < list.length; j += 1) {
            var item = list[j];
            var meta = [item.meetingDate || item.date || "", item.roleLabel || ""].filter(Boolean).join(" • ");
            var partBadge = item.cancelled ? "Cancelled" : (item.circuitVisit ? "CO visit" : (item.rescheduled ? "Rescheduled" : ""));
            addItem(item.title || "Assignment", meta, partBadge);
          }
          var myEvents = data.specialEvents || [];
          if (myEvents.length > 0) {
            addSubheading("Upcoming Special Events");
            for (var e = 0; e < myEvents.length; e += 1) {
              var ev = myEvents[e];
              var evDates = [ev.startDate || "", ev.endDate && ev.endDate !== ev.startDate ? ev.endDate : ""].filter(Boolean).join(" to ");
              addItem(ev.label || "Special event", evDates, ev.type || "");
            }
          }
        } else if (currentScheduleView === "congregation") {
          var sched = await signedFetch("GET", "/clm-mobile/v1/schedule", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Congregation Schedule");
          appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
            currentScheduleView = nextKey;
            renderTab("schedule");
          });
          var schedWeeks = sched.weeks || [];
          if (schedWeeks.length === 0) addItem("No upcoming meetings", "Check back after the next schedule update.");
          for (var sw = 0; sw < schedWeeks.length; sw += 1) {
            var wk = schedWeeks[sw];
            var wkBadge = wk.cancelled ? "Cancelled" : (wk.circuitVisit ? "CO visit" : (wk.rescheduled ? "Rescheduled" : ""));
            var wkHeading = (wk.meetingDate || wk.weekDate || "Meeting week");
            addSubheading(wk.bibleReading ? (wkHeading + " — " + wk.bibleReading) : wkHeading);
            if (wkBadge) {
              addItem("Week status", wkBadge, wkBadge);
            }
            var parts = wk.parts || [];
            if (parts.length === 0) {
              addItem("No parts listed", "");
            }
            for (var p = 0; p < parts.length; p += 1) {
              var pt = parts[p];
              var assignedNames = [];
              var ptAssigns = pt.assignments || [];
              for (var a = 0; a < ptAssigns.length; a += 1) {
                if (ptAssigns[a] && ptAssigns[a].displayName) {
                  assignedNames.push(ptAssigns[a].displayName);
                }
              }
              var ptMeta = [pt.section || "", assignedNames.join(", ")].filter(Boolean).join(" • ");
              addItem(pt.title || "Part", ptMeta);
            }
          }
        } else if (currentScheduleView === "requests") {
          var reqs = await signedFetch("GET", "/clm-mobile/v1/assignment-notices", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Pending Requests");
          appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
            currentScheduleView = nextKey;
            renderTab("schedule");
          });
          var openReqs = reqs.publisherNotices || [];
          if (openReqs.length === 0) {
            addItem("No pending requests", "All swap and assignment notices have been handled.");
          }
          for (var r = 0; r < openReqs.length; r += 1) {
            var nr = openReqs[r];
            var nrTitle = nr.part || nr.target || "Assignment request";
            var nrMeta = [nr.participantName || "", nr.date || "", nr.role || "", nr.reason || ""].filter(Boolean).join(" • ");
            addItem(nrTitle, nrMeta, nr.kind || "open");
          }
          var handledCount = reqs.handledNotices ? reqs.handledNotices.length : 0;
          if (handledCount > 0) {
            addItem("Recently handled", handledCount + " notice" + (handledCount === 1 ? "" : "s") + " resolved.");
          }
        }
      } else if (tab === "notices") {
        if (!currentMe) {
          var noticeMe = await signedFetch("GET", "/clm-mobile/v1/me", undefined, signal);
          if (seq !== renderSeq) return;
          currentMe = noticeMe;
        }
        var msgs = await signedFetch("GET", "/clm-mobile/v1/messages?board=1", undefined, signal);
        if (seq !== renderSeq) return;
        clearChildren(contentEl);
        addHeading("Notice Board");
        if (currentMe && currentMe.isAdministrator === true) {
          appendAdminNoticeForm(contentEl, opts);
        }
        var notices = msgs.messages || [];
        if (notices.length === 0) addItem("No active notices", "");
        for (var k = 0; k < notices.length; k += 1) {
          var n = notices[k];
          var nMeta = [n.body || "", n.authorName ? ("Posted by " + n.authorName) : "", n.createdAt || ""].filter(Boolean).join(" • ");
          addItem(n.title || "Notice", nMeta, n.isPinned ? "Pinned" : "");
        }
      } else if (tab === "reports") {
        var rep = await signedFetch("GET", "/clm-mobile/v1/reports", undefined, signal);
        if (seq !== renderSeq) return;
        clearChildren(contentEl);
        addHeading("Field Service Reports");
        var selfPerson = rep.people && rep.people[0] ? rep.people[0] : null;
        var months = selfPerson && selfPerson.reports ? selfPerson.reports : (rep.months || []);
        if (months.length === 0) addItem("No open report months", "");
        for (var m = 0; m < months.length; m += 1) {
          appendReportItem(contentEl, months[m]);
        }
      } else if (tab === "hall") {
        var hall = await signedFetch("GET", "/clm-mobile/v1/hall-duties", undefined, signal);
        if (seq !== renderSeq) return;
        clearChildren(contentEl);
        addHeading("Shared Hall Duties");
        var weeks = hall.weeks || [];
        if (weeks.length === 0) addItem("No duties scheduled", "");
        for (var w = 0; w < weeks.length; w += 1) {
          var c = weeks[w].cleaning;
          var g = weeks[w].gardening;
          var cLabel = c && typeof c === "object" ? (c.label || "-") : (c || "-");
          var gLabel = g && typeof g === "object" ? (g.label || "-") : (g || "-");
          var weekBadge = (hall.thisWeek && weeks[w].weekStart === hall.thisWeek) ? "This week" : "";
          addItem(weeks[w].weekStart || "Week", "Cleaning: " + cLabel + " | Gardening: " + gLabel, weekBadge);
        }
      } else if (tab === "lookup") {
        var lookupSubtabs = [
          { key: "talks", label: "Public Talks" },
          { key: "territories", label: "Territories" },
        ];
        if (currentLookupView === "talks") {
          var ptData = await signedFetch("GET", "/clm-mobile/v1/public-talks", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Public Talks");
          appendSubtabs(lookupSubtabs, currentLookupView, function (nextKey) {
            currentLookupView = nextKey;
            renderTab("lookup");
          });
          var talks = ptData.talks || [];
          if (talks.length === 0) {
            addItem("No public talks scheduled", "");
          }
          for (var t = 0; t < talks.length; t += 1) {
            var tk = talks[t];
            var tkTitle = tk.title || (tk.outlineNumber ? ("Outline #" + tk.outlineNumber) : "Public talk");
            var tkMeta = [
              tk.date || "",
              tk.speakerName || "",
              tk.speakerCongregation || "",
              tk.chairmanName ? ("Chair: " + tk.chairmanName) : "",
              tk.watchtowerReaderName ? ("WT reader: " + tk.watchtowerReaderName) : "",
            ].filter(Boolean).join(" • ");
            addItem(tkTitle, tkMeta, tk.isDraft ? "Draft" : "");
          }
          var awayTalks = ptData.awayTalks || [];
          if (awayTalks.length > 0) {
            addSubheading("Away Talks");
            for (var at = 0; at < awayTalks.length; at += 1) {
              var awk = awayTalks[at];
              var awkMeta = [awk.date || "", awk.speakerName || "", awk.hostCongregation || ""].filter(Boolean).join(" • ");
              addItem(awk.title || "Away talk", awkMeta);
            }
          }
        } else {
          var trData = await signedFetch("GET", "/clm-mobile/v1/my-territories", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("My Territories");
          appendSubtabs(lookupSubtabs, currentLookupView, function (nextKey) {
            currentLookupView = nextKey;
            renderTab("lookup");
          });
          var cards = trData.territories || [];
          if (cards.length === 0) {
            addItem("No assigned territories", "Cards assigned to you will appear here.");
          }
          for (var cIdx = 0; cIdx < cards.length; cIdx += 1) {
            var card = cards[cIdx];
            var cardTitle = [card.code || "", card.label || ""].filter(Boolean).join(" — ") || "Territory";
            var cardMeta = [
              card.checkedOutDate ? ("Checked out: " + card.checkedOutDate) : "",
              card.dueDate ? ("Due: " + card.dueDate) : "",
              card.lastWorkedDate ? ("Worked: " + card.lastWorkedDate) : "",
            ].filter(Boolean).join(" • ");
            addItem(cardTitle, cardMeta, card.category || "");
          }
          var trReqs = trData.requests || [];
          if (trReqs.length > 0) {
            addSubheading("Territory Requests");
            for (var trIdx = 0; trIdx < trReqs.length; trIdx += 1) {
              var trReq = trReqs[trIdx];
              var trMeta = [trReq.note || "", trReq.decidedAt ? ("Decided: " + trReq.decidedAt) : ""].filter(Boolean).join(" • ");
              addItem(trReq.territoryId || "Territory request", trMeta, trReq.status || "");
            }
          }
        }
      }
      if (opts && opts.focusHeading) {
        focusElement(findFirstHeading(contentEl, "h2"), true);
      }
      if (seq === renderSeq) activeAbortController = null;
    } catch (err) {
      if (seq !== renderSeq || (err && err.name === "AbortError")) return;
      activeAbortController = null;
      if (err && err.status === 401) {
        handleUnauthorized(err);
        return;
      }
      clearChildren(contentEl);
      var errHeading = addHeading("Could not load");
      if (opts && opts.focusHeading) {
        focusElement(errHeading, true);
      }
      showErr(appError, friendlyErrorMessage(err));
    }
  }

  function updateView(moveFocus) {
    var paired = Boolean(loadDevice());
    pairView.classList.toggle("hidden", paired);
    appView.classList.toggle("hidden", !paired);
    tabBar.classList.toggle("hidden", !paired);
    if (paired) {
      renderTab(currentTab, moveFocus ? { focusHeading: true } : null);
    } else if (moveFocus) {
      focusElement(findFirstHeading(pairView, "h2"), true);
    }
  }

  var pairCodeInput = document.getElementById("pair-code");
  if (pairCodeInput) {
    pairCodeInput.addEventListener("input", function () {
      clearFieldError(pairCodeInput);
    });
  }

  document.getElementById("pair-btn").addEventListener("click", async function () {
    clearFieldError(pairCodeInput);
    showErr(pairError, "");
    var code = pairCodeInput ? pairCodeInput.value.trim() : "";
    var modeEl = document.getElementById("pair-mode");
    var mode = modeEl && modeEl.value === "admin" ? "admin" : "participant";
    var deviceName = document.getElementById("device-name").value.trim() || "Web Companion";
    if (!code) {
      showErr(pairError, "Enter a pairing code first.");
      setFieldError(pairCodeInput, pairError);
      focusElement(pairCodeInput, false);
      return;
    }
    try {
      var kp = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"]
      );
      var spki = await crypto.subtle.exportKey("spki", kp.publicKey);
      var pkcs8 = await crypto.subtle.exportKey("pkcs8", kp.privateKey);
      var res = await fetch("/clm-mobile/v1/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pairingCode: code,
          pairingVersion: 2,
          mode: mode,
          publicKey: b64std(spki),
          deviceName: deviceName,
          platform: "web",
          appVersion: "pwa-1.0",
        }),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.message || ("Pairing failed (HTTP " + res.status + ")"));
      saveDevice({
        deviceId: data.deviceId,
        accessToken: data.accessToken,
        privateKeyPkcs8: b64url(pkcs8),
      });
      currentMe = null;
      currentTab = "home";
      currentScheduleView = "mine";
      currentLookupView = "talks";
      updateView(true);
    } catch (err) {
      showErr(pairError, err && err.message ? err.message : "Pairing failed.");
    }
  });

  document.getElementById("refresh-btn").addEventListener("click", function () {
    renderTab(currentTab);
  });

  document.getElementById("disconnect-btn").addEventListener("click", async function () {
    renderSeq += 1;
    if (activeAbortController) {
      try { activeAbortController.abort(); } catch (e) {}
      activeAbortController = null;
    }
    try {
      await signedFetch("POST", "/clm-mobile/v1/disconnect", "{}");
    } catch (e) {
      // Clear local key material even if offline.
    }
    resetLocalSession("Disconnected.");
    clearChildren(contentEl);
    showErr(appError, "");
    updateView(true);
  });

  tabBar.addEventListener("click", function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-tab]") : null;
    if (btn) renderTab(btn.getAttribute("data-tab"));
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/app/sw.js", { scope: "/app" }).catch(function () {});
  }

  updateView(false);
})();
`;

export async function GET(): Promise<RouteResponse> {
  return {
    status: 200,
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
    body: CLIENT_JS,
  };
}
