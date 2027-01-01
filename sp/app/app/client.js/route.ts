import type { RouteResponse } from "spacepress/server";

export const access = "anyone";

const CLIENT_JS = `"use strict";
(function () {
  const STORE_KEY = "clm_pwa_device_v1";
  const statusEl = document.getElementById("status");
  const pairView = document.getElementById("pair-view");
  const appView = document.getElementById("app-view");
  const tabBar = document.getElementById("tab-bar");
  const contentEl = document.getElementById("content");
  const pairError = document.getElementById("pair-error");
  const appError = document.getElementById("app-error");
  let currentTab = "home";
  let currentScheduleView = "mine";
  let currentLookupView = "talks";
  let currentMe = null;
  let renderSeq = 0;
  let activeAbortController = null;

  function b64url(bytes) {
    let bin = "";
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
    return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }

  function b64std(bytes) {
    let bin = "";
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
  }

  function fromB64url(str) {
    let pad = str.replace(/-/g, "+").replace(/_/g, "/");
    while (pad.length % 4) pad += "=";
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function sha256Hex(text) {
    const data = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", data);
    const arr = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < arr.length; i += 1) hex += arr[i].toString(16).padStart(2, "0");
    return hex;
  }

  function loadDevice() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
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
    el.textContent = msg || "";
    el.classList.toggle("hidden", !msg);
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function addHeading(text) {
    const h = document.createElement("h2");
    h.textContent = text;
    contentEl.appendChild(h);
  }

  function addSubheading(text) {
    const h = document.createElement("h3");
    h.textContent = text;
    contentEl.appendChild(h);
  }

  function addItem(title, meta, badgeText) {
    const div = document.createElement("div");
    div.className = "item";
    const head = document.createElement("div");
    head.className = "item-head";
    const strong = document.createElement("div");
    strong.style.fontWeight = "600";
    strong.textContent = title;
    head.appendChild(strong);
    if (badgeText) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = badgeText;
      head.appendChild(badge);
    }
    div.appendChild(head);
    if (meta) {
      const p = document.createElement("div");
      p.className = "muted";
      p.style.margin = "2px 0 0";
      p.textContent = meta;
      div.appendChild(p);
    }
    contentEl.appendChild(div);
  }

  function appendSubtabs(items, activeKey, onSelect) {
    const bar = document.createElement("div");
    bar.className = "subtabs";
    bar.setAttribute("role", "tablist");
    for (let i = 0; i < items.length; i += 1) {
      (function (entry) {
        const btn = document.createElement("button");
        btn.type = "button";
        const isActive = entry.key === activeKey;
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
    const msg = friendlyErrorMessage(err);
    resetLocalSession(msg);
    clearChildren(contentEl);
    showErr(appError, "");
    updateView();
    showErr(pairError, msg);
  }

  function canonicalQueryFromRoute(routePath) {
    const qIdx = routePath.indexOf("?");
    if (qIdx < 0) {
      return { pathname: routePath, canonicalQuery: "{}" };
    }
    const pathname = routePath.slice(0, qIdx);
    const rawQuery = routePath.slice(qIdx + 1);
    if (!rawQuery) {
      return { pathname: pathname, canonicalQuery: "{}" };
    }
    const params = new URLSearchParams(rawQuery);
    const keys = [];
    params.forEach(function (_val, key) {
      if (keys.indexOf(key) === -1) keys.push(key);
    });
    keys.sort();
    const parts = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      parts.push(JSON.stringify(k) + ":" + JSON.stringify(params.get(k) || ""));
    }
    return { pathname: pathname, canonicalQuery: "{" + parts.join(",") + "}" };
  }

  function derInt(raw) {
    let i = 0;
    while (i < raw.length - 1 && raw[i] === 0) i += 1;
    const trimmed = raw.slice(i);
    if (trimmed[0] & 0x80) {
      const padded = new Uint8Array(trimmed.length + 1);
      padded[0] = 0;
      padded.set(trimmed, 1);
      return padded;
    }
    return trimmed;
  }

  function p1363ToDer(p1363) {
    const arr = new Uint8Array(p1363);
    if (arr.length !== 64) return arr;
    const r = derInt(arr.slice(0, 32));
    const s = derInt(arr.slice(32, 64));
    const totalLen = 2 + r.length + 2 + s.length;
    const out = new Uint8Array(2 + totalLen);
    let pos = 0;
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
    const dev = loadDevice();
    if (!dev) throw new Error("Device not paired.");
    const privKey = await crypto.subtle.importKey(
      "pkcs8",
      fromB64url(dev.privateKeyPkcs8),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    const ts = String(Math.floor(Date.now() / 1000));
    const nonceBytes = new Uint8Array(12);
    crypto.getRandomValues(nonceBytes);
    const nonce = b64url(nonceBytes);
    const body = bodyText || "";
    const bodyHash = await sha256Hex(body);
    const tokenHash = await sha256Hex(dev.accessToken);
    const parsedRoute = canonicalQueryFromRoute(routePath);
    const canonical = [
      "CLM-MOBILE-V1",
      method.toUpperCase(),
      parsedRoute.pathname,
      parsedRoute.canonicalQuery,
      bodyHash,
      ts,
      nonce,
      tokenHash,
    ].join("\\n");
    const sigRaw = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privKey,
      new TextEncoder().encode(canonical)
    );
    const sigDer = p1363ToDer(sigRaw);
    const headers = {
      authorization: "Bearer " + dev.accessToken,
      "x-clm-device-id": dev.deviceId,
      "x-clm-timestamp": ts,
      "x-clm-nonce": nonce,
      "x-clm-signature": b64url(sigDer),
    };
    if (body) headers["content-type"] = "application/json";
    const fetchOpts = { method: method, headers: headers, body: body || undefined };
    if (signal) fetchOpts.signal = signal;
    const res = await fetch(routePath, fetchOpts);
    const json = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      const httpErr = new Error(json.message || ("HTTP " + res.status));
      httpErr.status = res.status;
      throw httpErr;
    }
    return json;
  }

  function makeTextEl(tag, text, className) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = text;
    return el;
  }

  function makeButton(label, className) {
    const btn = document.createElement("button");
    btn.type = "button";
    if (className) btn.className = className;
    btn.textContent = label;
    return btn;
  }

  function setStatusMsg(el, msg, isErr) {
    el.textContent = msg || "";
    el.className = isErr ? "err" : "ok";
    el.classList.toggle("hidden", !msg);
  }

  function appendPushSection(container) {
    const wrap = document.createElement("div");
    wrap.className = "inline-form";
    wrap.appendChild(makeTextEl("h3", "Push Notifications"));
    const msgEl = makeTextEl("p", "Checking notification settings...", "muted");
    msgEl.style.margin = "0 0 8px";
    wrap.appendChild(msgEl);
    const actions = document.createElement("div");
    actions.className = "row";
    wrap.appendChild(actions);
    const feedback = makeTextEl("p", "", "hidden");
    wrap.appendChild(feedback);
    container.appendChild(wrap);

    function renderPushState(info) {
      clearChildren(actions);
      const available = Boolean(info && info.vapidPublicKey);
      const subscribed = Boolean(info && info.subscribed);
      if (!available) {
        msgEl.textContent = "Push notifications are not enabled on this server yet.";
        return;
      }
      msgEl.textContent = subscribed
        ? "Notifications are enabled for this device."
        : "Notifications are currently disabled for this device.";

      if (!subscribed) {
        const enableBtn = makeButton("Enable notifications");
        enableBtn.addEventListener("click", async function () {
          setStatusMsg(feedback, "", false);
          if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
            setStatusMsg(feedback, "This browser does not support web push notifications.", true);
            return;
          }
          enableBtn.disabled = true;
          try {
            const perm = await Notification.requestPermission();
            if (perm !== "granted") {
              setStatusMsg(feedback, "Notification permission was not granted.", true);
              enableBtn.disabled = false;
              return;
            }
            const reg = await navigator.serviceWorker.ready;
            const sub = await reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: fromB64url(info.vapidPublicKey),
            });
            const subJson = sub && typeof sub.toJSON === "function" ? sub.toJSON() : null;
            if (!subJson || !subJson.endpoint || !subJson.keys || !subJson.keys.p256dh || !subJson.keys.auth) {
              throw new Error("Browser returned an incomplete push subscription.");
            }
            const saved = await signedFetch(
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
            renderPushState(saved);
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
      } else {
        const testBtn = makeButton("Send test push", "secondary");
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

        const disableBtn = makeButton("Disable notifications", "danger");
        disableBtn.addEventListener("click", async function () {
          setStatusMsg(feedback, "", false);
          disableBtn.disabled = true;
          try {
            await signedFetch("DELETE", "/clm-mobile/v1/web-push/subscription");
            if ("serviceWorker" in navigator) {
              try {
                const reg = await navigator.serviceWorker.ready;
                const existing = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
                if (existing) await existing.unsubscribe();
              } catch (e) {
                // Server subscription already removed.
              }
            }
            setStatusMsg(feedback, "Push notifications disabled.", false);
            renderPushState({
              vapidPublicKey: info.vapidPublicKey,
              subscribed: false,
            });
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
      }
    }

    signedFetch("GET", "/clm-mobile/v1/web-push/subscription")
      .then(renderPushState)
      .catch(function (err) {
        if (err && err.status === 401) {
          handleUnauthorized(err);
          return;
        }
        msgEl.textContent = "Could not load push settings.";
        setStatusMsg(feedback, err && err.message ? err.message : "Request failed.", true);
      });
  }

  function appendAdminNoticeForm(container) {
    const form = document.createElement("div");
    form.className = "inline-form";
    form.appendChild(makeTextEl("h3", "Post a Notice"));

    const titleLabel = makeTextEl("label", "Title (optional)");
    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.maxLength = 120;
    titleInput.placeholder = "Short heading";
    titleLabel.appendChild(titleInput);
    form.appendChild(titleLabel);

    const bodyLabel = makeTextEl("label", "Message");
    const bodyInput = document.createElement("textarea");
    bodyInput.placeholder = "Write a notice for the congregation...";
    bodyLabel.appendChild(bodyInput);
    form.appendChild(bodyLabel);

    const submitBtn = makeButton("Post notice");
    const feedback = makeTextEl("p", "", "hidden");
    form.appendChild(submitBtn);
    form.appendChild(feedback);

    submitBtn.addEventListener("click", async function () {
      setStatusMsg(feedback, "", false);
      const titleVal = titleInput.value.trim();
      const bodyVal = bodyInput.value.trim();
      if (!bodyVal) {
        setStatusMsg(feedback, "Enter a notice message.", true);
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
        await renderTab("notices");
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
  }

  function appendReportItem(container, row) {
    const existing = row.report || null;
    const locked = Boolean(existing && existing.locked);
    const mLabel = row.label || (row.year + "-" + String(row.month).padStart(2, "0"));
    const mStatus = existing
      ? (locked ? "Submitted (locked)" : "Submitted")
      : (row.due ? "Due now" : "Open");

    const wrap = document.createElement("div");
    wrap.className = "item";
    const titleEl = makeTextEl("div", mLabel);
    titleEl.style.fontWeight = "600";
    wrap.appendChild(titleEl);
    const metaEl = makeTextEl("div", mStatus, "muted");
    metaEl.style.margin = "2px 0 0";
    wrap.appendChild(metaEl);

    if (!locked) {
      const form = document.createElement("div");
      form.className = "inline-form";

      const sharedLabel = document.createElement("label");
      sharedLabel.className = "check-row";
      const sharedInput = document.createElement("input");
      sharedInput.type = "checkbox";
      sharedInput.checked = Boolean(existing && existing.sharedInMinistry);
      sharedLabel.appendChild(sharedInput);
      sharedLabel.appendChild(document.createTextNode("Shared in the ministry"));
      form.appendChild(sharedLabel);

      const auxLabel = document.createElement("label");
      auxLabel.className = "check-row";
      const auxInput = document.createElement("input");
      auxInput.type = "checkbox";
      auxInput.checked = Boolean(existing && existing.auxiliaryPioneer);
      auxLabel.appendChild(auxInput);
      auxLabel.appendChild(document.createTextNode("Auxiliary pioneer"));
      form.appendChild(auxLabel);

      const studiesLabel = makeTextEl("label", "Bible studies (optional)");
      const studiesInput = document.createElement("input");
      studiesInput.type = "number";
      studiesInput.min = "0";
      studiesInput.step = "1";
      studiesInput.placeholder = "0";
      if (existing && typeof existing.bibleStudies === "number" && existing.bibleStudies > 0) {
        studiesInput.value = String(existing.bibleStudies);
      }
      studiesLabel.appendChild(studiesInput);
      form.appendChild(studiesLabel);

      const hoursLabel = makeTextEl("label", "Hours (auxiliary pioneer only)");
      const hoursInput = document.createElement("input");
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

      const saveBtn = makeButton("Save report");
      const feedback = makeTextEl("p", "", "hidden");
      form.appendChild(saveBtn);
      form.appendChild(feedback);

      function syncFieldState() {
        const shared = sharedInput.checked;
        auxInput.disabled = !shared;
        studiesInput.disabled = !shared;
        if (!shared) {
          auxInput.checked = false;
          studiesInput.value = "";
        }
        const aux = shared && auxInput.checked;
        hoursInput.disabled = !aux;
        if (!aux) {
          hoursInput.value = "";
        }
      }

      sharedInput.addEventListener("change", syncFieldState);
      auxInput.addEventListener("change", syncFieldState);
      syncFieldState();

      saveBtn.addEventListener("click", async function () {
        setStatusMsg(feedback, "", false);
        const shared = sharedInput.checked;
        const aux = shared && auxInput.checked;
        const studiesStr = shared ? studiesInput.value.trim() : "";
        const studiesVal = studiesStr === "" ? 0 : Number(studiesStr);
        if (!Number.isInteger(studiesVal) || studiesVal < 0) {
          setStatusMsg(feedback, "Bible studies must be a whole number.", true);
          return;
        }
        const hoursStr = aux ? hoursInput.value.trim() : "";
        const hoursVal = hoursStr === "" ? null : Number(hoursStr);
        if (hoursVal !== null && (Number.isNaN(hoursVal) || hoursVal < 0 || hoursVal > 744)) {
          setStatusMsg(feedback, "Hours must be between 0 and 744.", true);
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

  async function renderTab(tab) {
    renderSeq += 1;
    const seq = renderSeq;
    if (activeAbortController) {
      try { activeAbortController.abort(); } catch (e) {}
      activeAbortController = null;
    }
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    activeAbortController = controller;
    const signal = controller ? controller.signal : undefined;

    currentTab = tab;
    const btns = tabBar.querySelectorAll("button");
    for (let i = 0; i < btns.length; i += 1) {
      const isCurrent = btns[i].getAttribute("data-tab") === tab;
      btns[i].classList.toggle("active", isCurrent);
      if (isCurrent) {
        btns[i].setAttribute("aria-current", "page");
      } else {
        btns[i].removeAttribute("aria-current");
      }
    }
    showErr(appError, "");
    clearChildren(contentEl);
    addHeading("Loading...");
    try {
      if (tab === "home") {
        const me = await signedFetch("GET", "/clm-mobile/v1/me", undefined, signal);
        if (seq !== renderSeq) return;
        currentMe = me;
        clearChildren(contentEl);
        const displayName = me.participant ? (me.participant.displayName || me.participant.name || "Connected") : "Connected";
        addHeading(displayName);
        addItem("Mode", me.mode || "participant");
        const firstGroup = me.groupLeader && me.groupLeader.groups && me.groupLeader.groups[0] ? me.groupLeader.groups[0].label : "";
        if (firstGroup) {
          addItem("Group", firstGroup);
        }
        statusEl.textContent = "Paired as " + displayName;
        const quickWrap = document.createElement("div");
        quickWrap.className = "inline-form";
        quickWrap.appendChild(makeTextEl("h3", "Quick Lookup"));
        const quickRow = document.createElement("div");
        quickRow.className = "row";
        const talksBtn = makeButton("Public talks", "secondary");
        talksBtn.addEventListener("click", function () {
          currentLookupView = "talks";
          renderTab("lookup");
        });
        const terrBtn = makeButton("My territories", "secondary");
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
          const schedMe = await signedFetch("GET", "/clm-mobile/v1/me", undefined, signal);
          if (seq !== renderSeq) return;
          currentMe = schedMe;
        }
        const isAdmin = Boolean(currentMe && currentMe.isAdministrator === true);
        if (currentScheduleView === "requests" && !isAdmin) {
          currentScheduleView = "mine";
        }
        const schedSubtabs = [
          { key: "mine", label: "My Parts" },
          { key: "congregation", label: "Congregation" },
        ];
        if (isAdmin) {
          schedSubtabs.push({ key: "requests", label: "Requests" });
        }
        if (currentScheduleView === "mine") {
          const data = await signedFetch("GET", "/clm-mobile/v1/assignments", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Schedule");
          appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
            currentScheduleView = nextKey;
            renderTab("schedule");
          });
          const list = data.assignments || [];
          if (list.length === 0) addItem("No upcoming parts", "Check back after the next schedule update.");
          for (let j = 0; j < list.length; j += 1) {
            const item = list[j];
            const meta = [item.meetingDate || item.date || "", item.roleLabel || ""].filter(Boolean).join(" • ");
            const partBadge = item.cancelled ? "Cancelled" : (item.circuitVisit ? "CO visit" : (item.rescheduled ? "Rescheduled" : ""));
            addItem(item.title || "Assignment", meta, partBadge);
          }
          const myEvents = data.specialEvents || [];
          if (myEvents.length > 0) {
            addSubheading("Upcoming Special Events");
            for (let e = 0; e < myEvents.length; e += 1) {
              const ev = myEvents[e];
              const evDates = [ev.startDate || "", ev.endDate && ev.endDate !== ev.startDate ? ev.endDate : ""].filter(Boolean).join(" to ");
              addItem(ev.label || "Special event", evDates, ev.type || "");
            }
          }
        } else if (currentScheduleView === "congregation") {
          const sched = await signedFetch("GET", "/clm-mobile/v1/schedule", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Congregation Schedule");
          appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
            currentScheduleView = nextKey;
            renderTab("schedule");
          });
          const schedWeeks = sched.weeks || [];
          if (schedWeeks.length === 0) addItem("No upcoming meetings", "Check back after the next schedule update.");
          for (let sw = 0; sw < schedWeeks.length; sw += 1) {
            const wk = schedWeeks[sw];
            const wkBadge = wk.cancelled ? "Cancelled" : (wk.circuitVisit ? "CO visit" : (wk.rescheduled ? "Rescheduled" : ""));
            const wkHeading = (wk.meetingDate || wk.weekDate || "Meeting week");
            addSubheading(wk.bibleReading ? (wkHeading + " — " + wk.bibleReading) : wkHeading);
            if (wkBadge) {
              addItem("Week status", wkBadge, wkBadge);
            }
            const parts = wk.parts || [];
            if (parts.length === 0) {
              addItem("No parts listed", "");
            }
            for (let p = 0; p < parts.length; p += 1) {
              const pt = parts[p];
              const assignedNames = [];
              const ptAssigns = pt.assignments || [];
              for (let a = 0; a < ptAssigns.length; a += 1) {
                if (ptAssigns[a] && ptAssigns[a].displayName) {
                  assignedNames.push(ptAssigns[a].displayName);
                }
              }
              const ptMeta = [pt.section || "", assignedNames.join(", ")].filter(Boolean).join(" • ");
              addItem(pt.title || "Part", ptMeta);
            }
          }
        } else if (currentScheduleView === "requests") {
          const reqs = await signedFetch("GET", "/clm-mobile/v1/assignment-notices", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Pending Requests");
          appendSubtabs(schedSubtabs, currentScheduleView, function (nextKey) {
            currentScheduleView = nextKey;
            renderTab("schedule");
          });
          const openReqs = reqs.publisherNotices || [];
          if (openReqs.length === 0) {
            addItem("No pending requests", "All swap and assignment notices have been handled.");
          }
          for (let r = 0; r < openReqs.length; r += 1) {
            const nr = openReqs[r];
            const nrTitle = nr.part || nr.target || "Assignment request";
            const nrMeta = [nr.participantName || "", nr.date || "", nr.role || "", nr.reason || ""].filter(Boolean).join(" • ");
            addItem(nrTitle, nrMeta, nr.kind || "open");
          }
          const handledCount = reqs.handledNotices ? reqs.handledNotices.length : 0;
          if (handledCount > 0) {
            addItem("Recently handled", handledCount + " notice" + (handledCount === 1 ? "" : "s") + " resolved.");
          }
        }
      } else if (tab === "notices") {
        if (!currentMe) {
          const noticeMe = await signedFetch("GET", "/clm-mobile/v1/me", undefined, signal);
          if (seq !== renderSeq) return;
          currentMe = noticeMe;
        }
        const msgs = await signedFetch("GET", "/clm-mobile/v1/messages?board=1", undefined, signal);
        if (seq !== renderSeq) return;
        clearChildren(contentEl);
        addHeading("Notice Board");
        if (currentMe && currentMe.isAdministrator === true) {
          appendAdminNoticeForm(contentEl);
        }
        const notices = msgs.messages || [];
        if (notices.length === 0) addItem("No active notices", "");
        for (let k = 0; k < notices.length; k += 1) {
          const n = notices[k];
          const nMeta = [n.body || "", n.authorName ? ("Posted by " + n.authorName) : "", n.createdAt || ""].filter(Boolean).join(" • ");
          addItem(n.title || "Notice", nMeta, n.isPinned ? "Pinned" : "");
        }
      } else if (tab === "reports") {
        const rep = await signedFetch("GET", "/clm-mobile/v1/reports", undefined, signal);
        if (seq !== renderSeq) return;
        clearChildren(contentEl);
        addHeading("Field Service Reports");
        const selfPerson = rep.people && rep.people[0] ? rep.people[0] : null;
        const months = selfPerson && selfPerson.reports ? selfPerson.reports : (rep.months || []);
        if (months.length === 0) addItem("No open report months", "");
        for (let m = 0; m < months.length; m += 1) {
          appendReportItem(contentEl, months[m]);
        }
      } else if (tab === "hall") {
        const hall = await signedFetch("GET", "/clm-mobile/v1/hall-duties", undefined, signal);
        if (seq !== renderSeq) return;
        clearChildren(contentEl);
        addHeading("Shared Hall Duties");
        const weeks = hall.weeks || [];
        if (weeks.length === 0) addItem("No duties scheduled", "");
        for (let w = 0; w < weeks.length; w += 1) {
          const c = weeks[w].cleaning;
          const g = weeks[w].gardening;
          const cLabel = c && typeof c === "object" ? (c.label || "-") : (c || "-");
          const gLabel = g && typeof g === "object" ? (g.label || "-") : (g || "-");
          const weekBadge = (hall.thisWeek && weeks[w].weekStart === hall.thisWeek) ? "This week" : "";
          addItem(weeks[w].weekStart || "Week", "Cleaning: " + cLabel + " | Gardening: " + gLabel, weekBadge);
        }
      } else if (tab === "lookup") {
        const lookupSubtabs = [
          { key: "talks", label: "Public Talks" },
          { key: "territories", label: "Territories" },
        ];
        if (currentLookupView === "talks") {
          const ptData = await signedFetch("GET", "/clm-mobile/v1/public-talks", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("Public Talks");
          appendSubtabs(lookupSubtabs, currentLookupView, function (nextKey) {
            currentLookupView = nextKey;
            renderTab("lookup");
          });
          const talks = ptData.talks || [];
          if (talks.length === 0) {
            addItem("No public talks scheduled", "");
          }
          for (let t = 0; t < talks.length; t += 1) {
            const tk = talks[t];
            const tkTitle = tk.title || (tk.outlineNumber ? ("Outline #" + tk.outlineNumber) : "Public talk");
            const tkMeta = [
              tk.date || "",
              tk.speakerName || "",
              tk.speakerCongregation || "",
              tk.chairmanName ? ("Chair: " + tk.chairmanName) : "",
              tk.watchtowerReaderName ? ("WT reader: " + tk.watchtowerReaderName) : "",
            ].filter(Boolean).join(" • ");
            addItem(tkTitle, tkMeta, tk.isDraft ? "Draft" : "");
          }
          const awayTalks = ptData.awayTalks || [];
          if (awayTalks.length > 0) {
            addSubheading("Away Talks");
            for (let at = 0; at < awayTalks.length; at += 1) {
              const awk = awayTalks[at];
              const awkMeta = [awk.date || "", awk.speakerName || "", awk.hostCongregation || ""].filter(Boolean).join(" • ");
              addItem(awk.title || "Away talk", awkMeta);
            }
          }
        } else {
          const trData = await signedFetch("GET", "/clm-mobile/v1/my-territories", undefined, signal);
          if (seq !== renderSeq) return;
          clearChildren(contentEl);
          addHeading("My Territories");
          appendSubtabs(lookupSubtabs, currentLookupView, function (nextKey) {
            currentLookupView = nextKey;
            renderTab("lookup");
          });
          const cards = trData.territories || [];
          if (cards.length === 0) {
            addItem("No assigned territories", "Cards assigned to you will appear here.");
          }
          for (let cIdx = 0; cIdx < cards.length; cIdx += 1) {
            const card = cards[cIdx];
            const cardTitle = [card.code || "", card.label || ""].filter(Boolean).join(" — ") || "Territory";
            const cardMeta = [
              card.checkedOutDate ? ("Checked out: " + card.checkedOutDate) : "",
              card.dueDate ? ("Due: " + card.dueDate) : "",
              card.lastWorkedDate ? ("Worked: " + card.lastWorkedDate) : "",
            ].filter(Boolean).join(" • ");
            addItem(cardTitle, cardMeta, card.category || "");
          }
          const trReqs = trData.requests || [];
          if (trReqs.length > 0) {
            addSubheading("Territory Requests");
            for (let trIdx = 0; trIdx < trReqs.length; trIdx += 1) {
              const trReq = trReqs[trIdx];
              const trMeta = [trReq.note || "", trReq.decidedAt ? ("Decided: " + trReq.decidedAt) : ""].filter(Boolean).join(" • ");
              addItem(trReq.territoryId || "Territory request", trMeta, trReq.status || "");
            }
          }
        }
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
      addHeading("Could not load");
      showErr(appError, friendlyErrorMessage(err));
    }
  }

  function updateView() {
    const paired = Boolean(loadDevice());
    pairView.classList.toggle("hidden", paired);
    appView.classList.toggle("hidden", !paired);
    tabBar.classList.toggle("hidden", !paired);
    if (paired) renderTab(currentTab);
  }

  document.getElementById("pair-btn").addEventListener("click", async function () {
    showErr(pairError, "");
    const code = document.getElementById("pair-code").value.trim();
    const modeEl = document.getElementById("pair-mode");
    const mode = modeEl && modeEl.value === "admin" ? "admin" : "participant";
    const deviceName = document.getElementById("device-name").value.trim() || "Web Companion";
    if (!code) {
      showErr(pairError, "Enter a pairing code first.");
      return;
    }
    try {
      const kp = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"]
      );
      const spki = await crypto.subtle.exportKey("spki", kp.publicKey);
      const pkcs8 = await crypto.subtle.exportKey("pkcs8", kp.privateKey);
      const res = await fetch("/clm-mobile/v1/pair", {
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
      const data = await res.json().catch(function () { return {}; });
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
      updateView();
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
    updateView();
  });

  tabBar.addEventListener("click", function (ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest("button[data-tab]") : null;
    if (btn) renderTab(btn.getAttribute("data-tab"));
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/app/sw.js", { scope: "/app" }).catch(function () {});
  }

  updateView();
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
