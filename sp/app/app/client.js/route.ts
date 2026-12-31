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
  var currentMe = null;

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
    el.textContent = msg || "";
    el.classList.toggle("hidden", !msg);
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function addHeading(text) {
    var h = document.createElement("h2");
    h.textContent = text;
    contentEl.appendChild(h);
  }

  function addItem(title, meta) {
    var div = document.createElement("div");
    div.className = "item";
    var strong = document.createElement("div");
    strong.style.fontWeight = "600";
    strong.textContent = title;
    div.appendChild(strong);
    if (meta) {
      var p = document.createElement("div");
      p.className = "muted";
      p.style.margin = "2px 0 0";
      p.textContent = meta;
      div.appendChild(p);
    }
    contentEl.appendChild(div);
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

  async function signedFetch(method, routePath, bodyText) {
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
    var canonical = [
      "CLM-MOBILE-V1",
      method.toUpperCase(),
      routePath,
      "{}",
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
    var res = await fetch(routePath, { method: method, headers: headers, body: body || undefined });
    var json = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      throw new Error(json.message || ("HTTP " + res.status));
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
    el.textContent = msg || "";
    el.className = isErr ? "err" : "ok";
    el.classList.toggle("hidden", !msg);
  }

  function appendPushSection(container) {
    var wrap = document.createElement("div");
    wrap.className = "inline-form";
    wrap.appendChild(makeTextEl("h3", "Push Notifications"));
    var msgEl = makeTextEl("p", "Checking notification settings...", "muted");
    msgEl.style.margin = "0 0 8px";
    wrap.appendChild(msgEl);
    var actions = document.createElement("div");
    actions.className = "row";
    wrap.appendChild(actions);
    var feedback = makeTextEl("p", "", "hidden");
    wrap.appendChild(feedback);
    container.appendChild(wrap);

    function renderPushState(info) {
      clearChildren(actions);
      var available = Boolean(info && info.vapidPublicKey);
      var subscribed = Boolean(info && info.subscribed);
      if (!available) {
        msgEl.textContent = "Push notifications are not enabled on this server yet.";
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
            renderPushState(saved);
          } catch (err) {
            enableBtn.disabled = false;
            setStatusMsg(feedback, err && err.message ? err.message : "Could not enable notifications.", true);
          }
        });
        actions.appendChild(enableBtn);
      } else {
        var testBtn = makeButton("Send test push", "secondary");
        testBtn.addEventListener("click", async function () {
          setStatusMsg(feedback, "", false);
          testBtn.disabled = true;
          try {
            await signedFetch("POST", "/clm-mobile/v1/web-push/test", "{}");
            setStatusMsg(feedback, "Test push notification sent.", false);
          } catch (err) {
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
            });
          } catch (err) {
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
        msgEl.textContent = "Could not load push settings.";
        setStatusMsg(feedback, err && err.message ? err.message : "Request failed.", true);
      });
  }

  function appendAdminNoticeForm(container) {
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
    var feedback = makeTextEl("p", "", "hidden");
    form.appendChild(submitBtn);
    form.appendChild(feedback);

    submitBtn.addEventListener("click", async function () {
      setStatusMsg(feedback, "", false);
      var titleVal = titleInput.value.trim();
      var bodyVal = bodyInput.value.trim();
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
        submitBtn.disabled = false;
        setStatusMsg(feedback, err && err.message ? err.message : "Could not post notice.", true);
      }
    });

    container.appendChild(form);
  }

  function appendReportItem(container, row) {
    var existing = row.report || null;
    var locked = Boolean(existing && existing.locked);
    var mLabel = row.label || (row.year + "-" + String(row.month).padStart(2, "0"));
    var mStatus = existing
      ? (locked ? "Submitted (locked)" : "Submitted")
      : (row.due ? "Due now" : "Open");

    var wrap = document.createElement("div");
    wrap.className = "item";
    var titleEl = makeTextEl("div", mLabel);
    titleEl.style.fontWeight = "600";
    wrap.appendChild(titleEl);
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
      var feedback = makeTextEl("p", "", "hidden");
      form.appendChild(saveBtn);
      form.appendChild(feedback);

      function syncFieldState() {
        var shared = sharedInput.checked;
        auxInput.disabled = !shared;
        studiesInput.disabled = !shared;
        if (!shared) {
          auxInput.checked = false;
          studiesInput.value = "";
        }
        var aux = shared && auxInput.checked;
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
        var shared = sharedInput.checked;
        var aux = shared && auxInput.checked;
        var studiesStr = shared ? studiesInput.value.trim() : "";
        var studiesVal = studiesStr === "" ? 0 : Number(studiesStr);
        if (!Number.isInteger(studiesVal) || studiesVal < 0) {
          setStatusMsg(feedback, "Bible studies must be a whole number.", true);
          return;
        }
        var hoursStr = aux ? hoursInput.value.trim() : "";
        var hoursVal = hoursStr === "" ? null : Number(hoursStr);
        if (hoursVal !== null && (isNaN(hoursVal) || hoursVal < 0 || hoursVal > 744)) {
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
    currentTab = tab;
    var btns = tabBar.querySelectorAll("button");
    for (var i = 0; i < btns.length; i += 1) {
      btns[i].classList.toggle("active", btns[i].getAttribute("data-tab") === tab);
    }
    showErr(appError, "");
    clearChildren(contentEl);
    addHeading("Loading...");
    try {
      if (tab === "home") {
        var me = await signedFetch("GET", "/clm-mobile/v1/me");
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
        appendPushSection(contentEl);
      } else if (tab === "schedule") {
        var data = await signedFetch("GET", "/clm-mobile/v1/assignments");
        clearChildren(contentEl);
        addHeading("My Assignments");
        var list = data.assignments || [];
        if (list.length === 0) addItem("No upcoming parts", "Check back after the next schedule update.");
        for (var j = 0; j < list.length; j += 1) {
          var item = list[j];
          var meta = [item.meetingDate || item.date || "", item.roleLabel || ""].filter(Boolean).join(" • ");
          addItem(item.title || "Assignment", meta);
        }
      } else if (tab === "notices") {
        if (!currentMe) {
          currentMe = await signedFetch("GET", "/clm-mobile/v1/me");
        }
        var msgs = await signedFetch("GET", "/clm-mobile/v1/messages");
        clearChildren(contentEl);
        addHeading("Notice Board");
        if (currentMe && currentMe.isAdministrator === true) {
          appendAdminNoticeForm(contentEl);
        }
        var notices = msgs.messages || [];
        if (notices.length === 0) addItem("No active notices", "");
        for (var k = 0; k < notices.length; k += 1) {
          addItem(notices[k].title || "Notice", notices[k].body || "");
        }
      } else if (tab === "reports") {
        var rep = await signedFetch("GET", "/clm-mobile/v1/reports");
        clearChildren(contentEl);
        addHeading("Field Service Reports");
        var selfPerson = rep.people && rep.people[0] ? rep.people[0] : null;
        var months = selfPerson && selfPerson.reports ? selfPerson.reports : (rep.months || []);
        if (months.length === 0) addItem("No open report months", "");
        for (var m = 0; m < months.length; m += 1) {
          appendReportItem(contentEl, months[m]);
        }
      } else if (tab === "hall") {
        var hall = await signedFetch("GET", "/clm-mobile/v1/hall-duties");
        clearChildren(contentEl);
        addHeading("Shared Hall Duties");
        var weeks = hall.weeks || [];
        if (weeks.length === 0) addItem("No duties scheduled", "");
        for (var w = 0; w < weeks.length; w += 1) {
          var c = weeks[w].cleaning;
          var g = weeks[w].gardening;
          var cLabel = c && typeof c === "object" ? (c.label || "-") : (c || "-");
          var gLabel = g && typeof g === "object" ? (g.label || "-") : (g || "-");
          addItem(weeks[w].weekStart || "Week", "Cleaning: " + cLabel + " | Gardening: " + gLabel);
        }
      }
    } catch (err) {
      clearChildren(contentEl);
      addHeading("Could not load");
      showErr(appError, err && err.message ? err.message : "Request failed.");
    }
  }

  function updateView() {
    var paired = Boolean(loadDevice());
    pairView.classList.toggle("hidden", paired);
    appView.classList.toggle("hidden", !paired);
    tabBar.classList.toggle("hidden", !paired);
    if (paired) renderTab(currentTab);
  }

  document.getElementById("pair-btn").addEventListener("click", async function () {
    showErr(pairError, "");
    var code = document.getElementById("pair-code").value.trim();
    var modeEl = document.getElementById("pair-mode");
    var mode = modeEl && modeEl.value === "admin" ? "admin" : "participant";
    var deviceName = document.getElementById("device-name").value.trim() || "Web Companion";
    if (!code) {
      showErr(pairError, "Enter a pairing code first.");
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
      updateView();
    } catch (err) {
      showErr(pairError, err && err.message ? err.message : "Pairing failed.");
    }
  });

  document.getElementById("refresh-btn").addEventListener("click", function () {
    renderTab(currentTab);
  });

  document.getElementById("disconnect-btn").addEventListener("click", async function () {
    try {
      await signedFetch("POST", "/clm-mobile/v1/disconnect", "{}");
    } catch (e) {
      // Clear local key material even if offline.
    }
    currentMe = null;
    clearDevice();
    statusEl.textContent = "Disconnected.";
    updateView();
  });

  tabBar.addEventListener("click", function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-tab]") : null;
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
