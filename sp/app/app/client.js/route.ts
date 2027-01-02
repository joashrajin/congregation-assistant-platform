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
  var CACHE_FRESH_TTL_MS = 30000;
  var responseCache = Object.create(null);

  function getCacheEntry(routePath) {
    var entry = responseCache[routePath];
    if (!entry) return null;
    return {
      data: entry.data,
      fetchedAt: entry.fetchedAt,
      isFresh: (Date.now() - entry.fetchedAt) < CACHE_FRESH_TTL_MS,
    };
  }

  function setCacheEntry(routePath, data) {
    responseCache[routePath] = {
      data: data,
      fetchedAt: Date.now(),
    };
  }

  function invalidateCache(routePath) {
    delete responseCache[routePath];
  }

  function clearCache() {
    responseCache = Object.create(null);
  }

  function rememberGet(routePath, promise) {
    return promise.then(function (data) {
      setCacheEntry(routePath, data);
      return data;
    });
  }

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

  function findSubtabButton(container, key) {
    if (!container || !key || typeof container.querySelectorAll !== "function") return null;
    var buttons = container.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i += 1) {
      if (
        buttons[i].getAttribute("role") === "tab" &&
        buttons[i].getAttribute("data-subtab") === key
      ) {
        return buttons[i];
      }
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

  function addSubheading(text, container) {
    var h = document.createElement("h3");
    h.textContent = text;
    (container || contentEl).appendChild(h);
  }

  function addItem(title, meta, badgeText, container) {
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
    (container || contentEl).appendChild(div);
  }

  function appendSubtabs(items, activeKey, onSelect, tablistLabel, idPrefix) {
    var prefix = idPrefix || "subtab";
    var panelId = prefix + "-panel";
    var bar = document.createElement("div");
    bar.className = "subtabs";
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", tablistLabel || "Views");
    var tabButtons = [];
    var activeIdx = 0;
    var activeTabId = "";
    for (var i = 0; i < items.length; i += 1) {
      (function (entry, idx) {
        var btn = document.createElement("button");
        btn.type = "button";
        var isActive = entry.key === activeKey;
        var tabId = prefix + "-tab-" + entry.key;
        if (isActive) {
          activeIdx = idx;
          activeTabId = tabId;
        }
        btn.id = tabId;
        btn.className = isActive ? "active" : "";
        btn.setAttribute("role", "tab");
        btn.setAttribute("data-subtab", entry.key);
        btn.setAttribute("aria-selected", isActive ? "true" : "false");
        btn.setAttribute("aria-controls", panelId);
        btn.setAttribute("tabindex", isActive ? "0" : "-1");
        btn.textContent = entry.label;
        btn.addEventListener("click", function () {
          onSelect(entry.key);
        });
        tabButtons.push(btn);
        bar.appendChild(btn);
      })(items[i], i);
    }
    bar.addEventListener("keydown", function (ev) {
      if (!items.length || !ev) return;
      var key = ev.key;
      var curIdx = tabButtons.indexOf(ev.target);
      if (curIdx < 0) curIdx = activeIdx;
      var nextIdx = -1;
      if (key === "ArrowRight") {
        nextIdx = (curIdx + 1) % items.length;
      } else if (key === "ArrowLeft") {
        nextIdx = (curIdx - 1 + items.length) % items.length;
      } else if (key === "Home") {
        nextIdx = 0;
      } else if (key === "End") {
        nextIdx = items.length - 1;
      } else {
        return;
      }
      if (typeof ev.preventDefault === "function") {
        ev.preventDefault();
      }
      var nextKey = items[nextIdx].key;
      if (nextKey === activeKey) {
        focusElement(tabButtons[nextIdx], false);
        return;
      }
      onSelect(nextKey);
    });
    var panel = document.createElement("div");
    panel.id = panelId;
    panel.setAttribute("role", "tabpanel");
    if (activeTabId) {
      panel.setAttribute("aria-labelledby", activeTabId);
    }
    contentEl.appendChild(bar);
    contentEl.appendChild(panel);
    return panel;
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
    clearCache();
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
    updateView(true);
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

  function appendPushSection(container, opts) {
    var pushOpts = opts || {};
    var pushSignal = pushOpts.signal;
    var pushSeq = pushOpts.seq;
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
            invalidateCache("/clm-mobile/v1/web-push/subscription");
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
            invalidateCache("/clm-mobile/v1/web-push/subscription");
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

    if (Object.prototype.hasOwnProperty.call(pushOpts, "info")) {
      renderPushState(pushOpts.info, false);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(pushOpts, "error")) {
      var initErr = pushOpts.error;
      if (initErr && initErr.name === "AbortError") return;
      if (initErr && initErr.status === 401) {
        handleUnauthorized(initErr);
        return;
      }
      msgEl.textContent = "Could not load push settings.";
      setStatusMsg(feedback, initErr && initErr.message ? initErr.message : "Request failed.", true);
      return;
    }

    var pushReq = pushOpts.promise || rememberGet(
      "/clm-mobile/v1/web-push/subscription",
      signedFetch("GET", "/clm-mobile/v1/web-push/subscription", undefined, pushSignal)
    );
    pushReq
      .then(function (info) {
        if (pushSeq !== undefined && pushSeq !== renderSeq) return;
        renderPushState(info, false);
      })
      .catch(function (err) {
        if ((pushSeq !== undefined && pushSeq !== renderSeq) || (err && err.name === "AbortError")) {
          return;
        }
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
        invalidateCache("/clm-mobile/v1/messages?board=1");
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
          invalidateCache("/clm-mobile/v1/reports");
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

  function renderHomeView(me, pushOpts) {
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
      renderTab("lookup", { focusHeading: true });
    });
    var terrBtn = makeButton("My territories", "secondary");
    terrBtn.addEventListener("click", function () {
      currentLookupView = "territories";
      renderTab("lookup", { focusHeading: true });
    });
    quickRow.appendChild(talksBtn);
    quickRow.appendChild(terrBtn);
    quickWrap.appendChild(quickRow);
    contentEl.appendChild(quickWrap);
    appendPushSection(contentEl, pushOpts);
  }

  function renderScheduleMineView(schedSubtabs, data) {
    clearChildren(contentEl);
    addHeading("Schedule");
    var panel = appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
      currentScheduleView = nextKey;
      renderTab("schedule", { focusSubtabKey: nextKey });
    }, "Schedule views", "schedule");
    var list = data.assignments || [];
    if (list.length === 0) addItem("No upcoming parts", "Check back after the next schedule update.", "", panel);
    for (var j = 0; j < list.length; j += 1) {
      var item = list[j];
      var meta = [item.meetingDate || item.date || "", item.roleLabel || ""].filter(Boolean).join(" • ");
      var partBadge = item.cancelled ? "Cancelled" : (item.circuitVisit ? "CO visit" : (item.rescheduled ? "Rescheduled" : ""));
      addItem(item.title || "Assignment", meta, partBadge, panel);
    }
    var myEvents = data.specialEvents || [];
    if (myEvents.length > 0) {
      addSubheading("Upcoming Special Events", panel);
      for (var e = 0; e < myEvents.length; e += 1) {
        var ev = myEvents[e];
        var evDates = [ev.startDate || "", ev.endDate && ev.endDate !== ev.startDate ? ev.endDate : ""].filter(Boolean).join(" to ");
        addItem(ev.label || "Special event", evDates, ev.type || "", panel);
      }
    }
  }

  function renderScheduleCongregationView(schedSubtabs, sched) {
    clearChildren(contentEl);
    addHeading("Congregation Schedule");
    var panel = appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
      currentScheduleView = nextKey;
      renderTab("schedule", { focusSubtabKey: nextKey });
    }, "Schedule views", "schedule");
    var schedWeeks = sched.weeks || [];
    if (schedWeeks.length === 0) addItem("No upcoming meetings", "Check back after the next schedule update.", "", panel);
    for (var sw = 0; sw < schedWeeks.length; sw += 1) {
      var wk = schedWeeks[sw];
      var wkBadge = wk.cancelled ? "Cancelled" : (wk.circuitVisit ? "CO visit" : (wk.rescheduled ? "Rescheduled" : ""));
      var wkHeading = (wk.meetingDate || wk.weekDate || "Meeting week");
      addSubheading(wk.bibleReading ? (wkHeading + " — " + wk.bibleReading) : wkHeading, panel);
      if (wkBadge) {
        addItem("Week status", wkBadge, wkBadge, panel);
      }
      var parts = wk.parts || [];
      if (parts.length === 0) {
        addItem("No parts listed", "", "", panel);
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
        addItem(pt.title || "Part", ptMeta, "", panel);
      }
    }
  }

  function renderScheduleRequestsView(schedSubtabs, reqs) {
    clearChildren(contentEl);
    addHeading("Pending Requests");
    var panel = appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
      currentScheduleView = nextKey;
      renderTab("schedule", { focusSubtabKey: nextKey });
    }, "Schedule views", "schedule");
    var openReqs = reqs.publisherNotices || [];
    if (openReqs.length === 0) {
      addItem("No pending requests", "All swap and assignment notices have been handled.", "", panel);
    }
    for (var r = 0; r < openReqs.length; r += 1) {
      var nr = openReqs[r];
      var nrTitle = nr.part || nr.target || "Assignment request";
      var nrMeta = [nr.participantName || "", nr.date || "", nr.role || "", nr.reason || ""].filter(Boolean).join(" • ");
      addItem(nrTitle, nrMeta, nr.kind || "open", panel);
    }
    var handledCount = reqs.handledNotices ? reqs.handledNotices.length : 0;
    if (handledCount > 0) {
      addItem("Recently handled", handledCount + " notice" + (handledCount === 1 ? "" : "s") + " resolved.", "", panel);
    }
  }

  function renderNoticesView(msgs, opts) {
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
  }

  function renderReportsView(rep) {
    clearChildren(contentEl);
    addHeading("Field Service Reports");
    var selfPerson = rep.people && rep.people[0] ? rep.people[0] : null;
    var months = selfPerson && selfPerson.reports ? selfPerson.reports : (rep.months || []);
    if (months.length === 0) addItem("No open report months", "");
    for (var m = 0; m < months.length; m += 1) {
      appendReportItem(contentEl, months[m]);
    }
  }

  function renderHallView(hall) {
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
  }

  function renderLookupTalksView(lookupSubtabs, ptData) {
    clearChildren(contentEl);
    addHeading("Public Talks");
    var panel = appendSubtabs(lookupSubtabs, currentLookupView, function (nextKey) {
      currentLookupView = nextKey;
      renderTab("lookup", { focusSubtabKey: nextKey });
    }, "Lookup views", "lookup");
    var talks = ptData.talks || [];
    if (talks.length === 0) {
      addItem("No public talks scheduled", "", "", panel);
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
      addItem(tkTitle, tkMeta, tk.isDraft ? "Draft" : "", panel);
    }
    var awayTalks = ptData.awayTalks || [];
    if (awayTalks.length > 0) {
      addSubheading("Away Talks", panel);
      for (var at = 0; at < awayTalks.length; at += 1) {
        var awk = awayTalks[at];
        var awkMeta = [awk.date || "", awk.speakerName || "", awk.hostCongregation || ""].filter(Boolean).join(" • ");
        addItem(awk.title || "Away talk", awkMeta, "", panel);
      }
    }
  }

  function renderLookupTerritoriesView(lookupSubtabs, trData) {
    clearChildren(contentEl);
    addHeading("My Territories");
    var panel = appendSubtabs(lookupSubtabs, currentLookupView, function (nextKey) {
      currentLookupView = nextKey;
      renderTab("lookup", { focusSubtabKey: nextKey });
    }, "Lookup views", "lookup");
    var cards = trData.territories || [];
    if (cards.length === 0) {
      addItem("No assigned territories", "Cards assigned to you will appear here.", "", panel);
    }
    for (var cIdx = 0; cIdx < cards.length; cIdx += 1) {
      var card = cards[cIdx];
      var cardTitle = [card.code || "", card.label || ""].filter(Boolean).join(" — ") || "Territory";
      var cardMeta = [
        card.checkedOutDate ? ("Checked out: " + card.checkedOutDate) : "",
        card.dueDate ? ("Due: " + card.dueDate) : "",
        card.lastWorkedDate ? ("Worked: " + card.lastWorkedDate) : "",
      ].filter(Boolean).join(" • ");
      addItem(cardTitle, cardMeta, card.category || "", panel);
    }
    var trReqs = trData.requests || [];
    if (trReqs.length > 0) {
      addSubheading("Territory Requests", panel);
      for (var trIdx = 0; trIdx < trReqs.length; trIdx += 1) {
        var trReq = trReqs[trIdx];
        var trMeta = [trReq.note || "", trReq.decidedAt ? ("Decided: " + trReq.decidedAt) : ""].filter(Boolean).join(" • ");
        addItem(trReq.territoryId || "Territory request", trMeta, trReq.status || "", panel);
      }
    }
  }

  function getScheduleSubtabs(me) {
    var isAdmin = Boolean(me && me.isAdministrator === true);
    var schedSubtabs = [
      { key: "mine", label: "My Parts" },
      { key: "congregation", label: "Congregation" },
    ];
    if (isAdmin) {
      schedSubtabs.push({ key: "requests", label: "Requests" });
    }
    return schedSubtabs;
  }

  async function loadCachedEndpoint(routePath, signal, controller, seq, forceRefresh, renderFn, focusLoading) {
    var cached = !forceRefresh ? getCacheEntry(routePath) : null;
    if (cached) {
      renderFn(cached.data);
      if (!cached.isFresh) {
        rememberGet(routePath, signedFetch("GET", routePath, undefined, signal))
          .then(function (freshData) {
            if (seq !== renderSeq) return;
            var activeSubtabKey =
              document.activeElement &&
              typeof document.activeElement.getAttribute === "function" &&
              document.activeElement.getAttribute("role") === "tab"
                ? document.activeElement.getAttribute("data-subtab")
                : null;
            renderFn(freshData);
            if (activeSubtabKey) {
              focusElement(findSubtabButton(contentEl, activeSubtabKey), false);
            }
          })
          .catch(function (err) {
            if (seq !== renderSeq || (err && err.name === "AbortError")) return;
            if (err && err.status === 401) {
              handleUnauthorized(err);
            }
          })
          .finally(function () {
            if (seq === renderSeq && activeAbortController === controller) {
              activeAbortController = null;
            }
          });
        return true;
      }
      return false;
    }
    clearChildren(contentEl);
    var loadingHeading = addHeading("Loading...");
    if (focusLoading) {
      focusElement(loadingHeading, true);
    }
    var data = await rememberGet(routePath, signedFetch("GET", routePath, undefined, signal));
    if (seq !== renderSeq) return false;
    renderFn(data);
    return false;
  }

  async function renderTab(tab, opts) {
    var forceRefresh = Boolean(opts && opts.forceRefresh);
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
    var shouldFocusOnLoad = Boolean(opts && (opts.focusHeading || opts.focusSubtabKey));
    var backgroundPending = false;
    try {
      if (tab === "home") {
        var meCached = !forceRefresh ? getCacheEntry("/clm-mobile/v1/me") : null;
        var pushCached = !forceRefresh ? getCacheEntry("/clm-mobile/v1/web-push/subscription") : null;
        if (meCached && pushCached) {
          currentMe = meCached.data;
          renderHomeView(currentMe, { info: pushCached.data, signal: signal, seq: seq });
          if (!meCached.isFresh || !pushCached.isFresh) {
            backgroundPending = true;
            var meBg = meCached.isFresh
              ? Promise.resolve(meCached.data)
              : rememberGet("/clm-mobile/v1/me", signedFetch("GET", "/clm-mobile/v1/me", undefined, signal));
            var pushBg = pushCached.isFresh
              ? Promise.resolve(pushCached.data)
              : rememberGet("/clm-mobile/v1/web-push/subscription", signedFetch("GET", "/clm-mobile/v1/web-push/subscription", undefined, signal));
            Promise.allSettled([meBg, pushBg])
              .then(function (results) {
                if (seq !== renderSeq) return;
                var meRes = results[0];
                var pushRes = results[1];
                if (meRes.status === "rejected" && meRes.reason && meRes.reason.status === 401) {
                  handleUnauthorized(meRes.reason);
                  return;
                }
                if (pushRes.status === "rejected" && pushRes.reason && pushRes.reason.status === 401) {
                  handleUnauthorized(pushRes.reason);
                  return;
                }
                var updated = false;
                var nextMe = meCached.data;
                if (meRes.status === "fulfilled") {
                  nextMe = meRes.value;
                  currentMe = nextMe;
                  if (!meCached.isFresh) updated = true;
                }
                var nextPushOpts = { info: pushCached.data, signal: signal, seq: seq };
                if (pushRes.status === "fulfilled") {
                  nextPushOpts = { info: pushRes.value, signal: signal, seq: seq };
                  if (!pushCached.isFresh) updated = true;
                }
                if (updated) {
                  renderHomeView(nextMe, nextPushOpts);
                }
              })
              .finally(function () {
                if (seq === renderSeq && activeAbortController === controller) {
                  activeAbortController = null;
                }
              });
          }
        } else if (meCached && !pushCached) {
          currentMe = meCached.data;
          backgroundPending = true;
          var pushFillPromise = rememberGet(
            "/clm-mobile/v1/web-push/subscription",
            signedFetch("GET", "/clm-mobile/v1/web-push/subscription", undefined, signal)
          );
          renderHomeView(currentMe, { promise: pushFillPromise, signal: signal, seq: seq });
          if (!meCached.isFresh) {
            var meStaleBg = rememberGet("/clm-mobile/v1/me", signedFetch("GET", "/clm-mobile/v1/me", undefined, signal));
            Promise.allSettled([meStaleBg, pushFillPromise])
              .then(function (results) {
                if (seq !== renderSeq) return;
                var meRes = results[0];
                var pushRes = results[1];
                if (meRes.status === "rejected" && meRes.reason && meRes.reason.status === 401) {
                  handleUnauthorized(meRes.reason);
                  return;
                }
                if (pushRes.status === "rejected" && pushRes.reason && pushRes.reason.status === 401) {
                  handleUnauthorized(pushRes.reason);
                  return;
                }
                if (meRes.status === "fulfilled") {
                  currentMe = meRes.value;
                  var resolvedPushOpts = pushRes.status === "fulfilled"
                    ? { info: pushRes.value, signal: signal, seq: seq }
                    : { error: pushRes.reason, signal: signal, seq: seq };
                  renderHomeView(currentMe, resolvedPushOpts);
                }
              })
              .finally(function () {
                if (seq === renderSeq && activeAbortController === controller) {
                  activeAbortController = null;
                }
              });
          } else {
            pushFillPromise.catch(function () {}).finally(function () {
              if (seq === renderSeq && activeAbortController === controller) {
                activeAbortController = null;
              }
            });
          }
        } else {
          clearChildren(contentEl);
          var homeLoading = addHeading("Loading...");
          if (shouldFocusOnLoad) {
            focusElement(homeLoading, true);
          }
          var mePromise = rememberGet("/clm-mobile/v1/me", signedFetch("GET", "/clm-mobile/v1/me", undefined, signal));
          var pushPromise = rememberGet(
            "/clm-mobile/v1/web-push/subscription",
            signedFetch("GET", "/clm-mobile/v1/web-push/subscription", undefined, signal)
          );
          var homeResults = await Promise.allSettled([mePromise, pushPromise]);
          if (seq !== renderSeq) return;
          var meResult = homeResults[0];
          var pushResult = homeResults[1];
          if (meResult.status === "rejected") {
            throw meResult.reason;
          }
          if (pushResult.status === "rejected" && pushResult.reason && pushResult.reason.status === 401) {
            handleUnauthorized(pushResult.reason);
            return;
          }
          currentMe = meResult.value;
          var homePushOpts = pushResult.status === "fulfilled"
            ? { info: pushResult.value, signal: signal, seq: seq }
            : { error: pushResult.reason, signal: signal, seq: seq };
          renderHomeView(currentMe, homePushOpts);
        }
      } else if (tab === "schedule") {
        var coldScheduleRendered = false;
        if (!currentMe) {
          if (currentScheduleView === "requests") {
            clearChildren(contentEl);
            var reqLoading = addHeading("Loading...");
            if (shouldFocusOnLoad) {
              focusElement(reqLoading, true);
            }
            var reqMe = await rememberGet("/clm-mobile/v1/me", signedFetch("GET", "/clm-mobile/v1/me", undefined, signal));
            if (seq !== renderSeq) return;
            currentMe = reqMe;
          } else {
            clearChildren(contentEl);
            var coldSchedLoading = addHeading("Loading...");
            if (shouldFocusOnLoad) {
              focusElement(coldSchedLoading, true);
            }
            var coldSchedRoute = currentScheduleView === "congregation"
              ? "/clm-mobile/v1/schedule"
              : "/clm-mobile/v1/assignments";
            var schedPair = await Promise.all([
              rememberGet("/clm-mobile/v1/me", signedFetch("GET", "/clm-mobile/v1/me", undefined, signal)),
              rememberGet(coldSchedRoute, signedFetch("GET", coldSchedRoute, undefined, signal)),
            ]);
            if (seq !== renderSeq) return;
            currentMe = schedPair[0];
            var coldSchedSubtabs = getScheduleSubtabs(currentMe);
            if (currentScheduleView === "congregation") {
              renderScheduleCongregationView(coldSchedSubtabs, schedPair[1]);
            } else {
              renderScheduleMineView(coldSchedSubtabs, schedPair[1]);
            }
            coldScheduleRendered = true;
          }
        }
        if (!coldScheduleRendered) {
          var isAdmin = Boolean(currentMe && currentMe.isAdministrator === true);
          if (currentScheduleView === "requests" && !isAdmin) {
            currentScheduleView = "mine";
          }
          var schedSubtabs = getScheduleSubtabs(currentMe);
          if (currentScheduleView === "mine") {
            backgroundPending = await loadCachedEndpoint(
              "/clm-mobile/v1/assignments",
              signal,
              controller,
              seq,
              forceRefresh,
              function (data) {
                renderScheduleMineView(schedSubtabs, data);
              },
              shouldFocusOnLoad
            );
          } else if (currentScheduleView === "congregation") {
            backgroundPending = await loadCachedEndpoint(
              "/clm-mobile/v1/schedule",
              signal,
              controller,
              seq,
              forceRefresh,
              function (sched) {
                renderScheduleCongregationView(schedSubtabs, sched);
              },
              shouldFocusOnLoad
            );
          } else if (currentScheduleView === "requests") {
            backgroundPending = await loadCachedEndpoint(
              "/clm-mobile/v1/assignment-notices",
              signal,
              controller,
              seq,
              forceRefresh,
              function (reqs) {
                renderScheduleRequestsView(schedSubtabs, reqs);
              },
              shouldFocusOnLoad
            );
          }
        }
      } else if (tab === "notices") {
        if (!currentMe) {
          clearChildren(contentEl);
          var noticeLoading = addHeading("Loading...");
          if (shouldFocusOnLoad) {
            focusElement(noticeLoading, true);
          }
          var noticePair = await Promise.all([
            rememberGet("/clm-mobile/v1/me", signedFetch("GET", "/clm-mobile/v1/me", undefined, signal)),
            rememberGet("/clm-mobile/v1/messages?board=1", signedFetch("GET", "/clm-mobile/v1/messages?board=1", undefined, signal)),
          ]);
          if (seq !== renderSeq) return;
          currentMe = noticePair[0];
          renderNoticesView(noticePair[1], opts);
        } else {
          backgroundPending = await loadCachedEndpoint(
            "/clm-mobile/v1/messages?board=1",
            signal,
            controller,
            seq,
            forceRefresh,
            function (msgs) {
              renderNoticesView(msgs, opts);
            },
            shouldFocusOnLoad
          );
        }
      } else if (tab === "reports") {
        backgroundPending = await loadCachedEndpoint(
          "/clm-mobile/v1/reports",
          signal,
          controller,
          seq,
          forceRefresh,
          renderReportsView,
          shouldFocusOnLoad
        );
      } else if (tab === "hall") {
        backgroundPending = await loadCachedEndpoint(
          "/clm-mobile/v1/hall-duties",
          signal,
          controller,
          seq,
          forceRefresh,
          renderHallView,
          shouldFocusOnLoad
        );
      } else if (tab === "lookup") {
        var lookupSubtabs = [
          { key: "talks", label: "Public Talks" },
          { key: "territories", label: "Territories" },
        ];
        if (currentLookupView === "talks") {
          backgroundPending = await loadCachedEndpoint(
            "/clm-mobile/v1/public-talks",
            signal,
            controller,
            seq,
            forceRefresh,
            function (ptData) {
              renderLookupTalksView(lookupSubtabs, ptData);
            },
            shouldFocusOnLoad
          );
        } else {
          backgroundPending = await loadCachedEndpoint(
            "/clm-mobile/v1/my-territories",
            signal,
            controller,
            seq,
            forceRefresh,
            function (trData) {
              renderLookupTerritoriesView(lookupSubtabs, trData);
            },
            shouldFocusOnLoad
          );
        }
      }
      if (opts && opts.focusSubtabKey) {
        var targetSubtab = findSubtabButton(contentEl, opts.focusSubtabKey);
        if (targetSubtab) {
          focusElement(targetSubtab, false);
        } else {
          focusElement(findFirstHeading(contentEl, "h2"), true);
        }
      } else if (opts && opts.focusHeading) {
        focusElement(findFirstHeading(contentEl, "h2"), true);
      }
      if (seq === renderSeq && !backgroundPending) activeAbortController = null;
    } catch (err) {
      if (seq !== renderSeq || (err && err.name === "AbortError")) return;
      activeAbortController = null;
      if (err && err.status === 401) {
        handleUnauthorized(err);
        return;
      }
      clearChildren(contentEl);
      var errHeading = addHeading("Could not load");
      if (opts && (opts.focusHeading || opts.focusSubtabKey)) {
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
      clearCache();
      currentTab = "home";
      currentScheduleView = "mine";
      currentLookupView = "talks";
      updateView(true);
    } catch (err) {
      showErr(pairError, err && err.message ? err.message : "Pairing failed.");
    }
  });

  document.getElementById("refresh-btn").addEventListener("click", function () {
    renderTab(currentTab, { forceRefresh: true });
  });

  document.getElementById("disconnect-btn").addEventListener("click", async function () {
    renderSeq += 1;
    clearCache();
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
