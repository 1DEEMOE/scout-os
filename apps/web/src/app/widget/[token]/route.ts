import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * The embeddable lead-capture widget. A business pastes one tag on its site:
 *
 *   <script src="https://<app>/widget/<channel-token>.js" async></script>
 *
 * and every visitor gets a chat box that files straight into the owner's
 * inbox (never auto-replied to — a person approves every outbound message).
 * The script below is dependency-free, styles itself under a wosw- prefix,
 * reads its config from /api/chat-widget/<token> and posts messages there.
 * The token in the URL is the capability; abuse is bounded server-side
 * (honeypot + per-IP and per-day limits in core).
 */

const JS = `(function () {
  "use strict";
  var script = document.currentScript || (function () {
    var s = document.getElementsByTagName("script");
    return s[s.length - 1];
  })();
  if (!script || !script.src) return;
  var u = new URL(script.src);
  var api = u.origin + "/api/chat-widget/" + encodeURIComponent(__WOS_WIDGET_TOKEN__);
  var state = { open: false, sent: false, busy: false, cfg: null };

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    return e;
  }

  var css = document.createElement("style");
  css.textContent =
    ".wosw-bubble{position:fixed;right:16px;bottom:16px;z-index:2147483000;border:0;border-radius:999px;padding:14px 18px;font:600 14px/1 system-ui,sans-serif;color:#fff;background:#1c1917;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)}" +
    ".wosw-panel{position:fixed;right:16px;bottom:72px;z-index:2147483000;width:320px;max-width:calc(100vw - 32px);background:#fff;border:1px solid #e7e5e4;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.2);font:14px/1.4 system-ui,sans-serif;color:#1c1917;display:none}" +
    ".wosw-panel.wosw-open{display:block}" +
    ".wosw-head{padding:12px 14px;border-bottom:1px solid #e7e5e4;font-weight:600}" +
    ".wosw-greet{padding:10px 14px 0;color:#57534e;font-size:13px}" +
    ".wosw-body{padding:12px 14px;display:flex;flex-direction:column;gap:8px}" +
    ".wosw-body input,.wosw-body textarea{width:100%;box-sizing:border-box;border:1px solid #d6d3d1;border-radius:8px;padding:8px;font:inherit}" +
    ".wosw-body textarea{min-height:72px;resize:vertical}" +
    ".wosw-send{border:0;border-radius:8px;padding:10px;font:600 14px/1 system-ui,sans-serif;color:#fff;background:#1c1917;cursor:pointer}" +
    ".wosw-send:disabled{opacity:.6;cursor:default}" +
    ".wosw-fine{padding:0 14px 12px;color:#a8a29e;font-size:11px}" +
    ".wosw-err{color:#b91c1c;font-size:12px}" +
    ".wosw-hp{position:absolute;left:-9999px;top:-9999px;height:1px;width:1px;overflow:hidden}";
  document.head.appendChild(css);

  var bubble = el("button", { class: "wosw-bubble", type: "button", "aria-label": "Chat with us" }, "Chat with us");
  var panel = el("div", { class: "wosw-panel", role: "dialog", "aria-label": "Contact us" });
  document.body.appendChild(bubble);
  document.body.appendChild(panel);

  function render() {
    panel.innerHTML = "";
    var head = el("div", { class: "wosw-head" }, (state.cfg && state.cfg.businessName) || "Contact us");
    panel.appendChild(head);
    if (state.cfg && state.cfg.greeting) panel.appendChild(el("div", { class: "wosw-greet" }, state.cfg.greeting));
    var body = el("div", { class: "wosw-body" });
    if (state.sent) {
      body.appendChild(el("div", null, "Thanks — your message is in. A real person will get back to you shortly."));
      panel.appendChild(body);
      return;
    }
    var name = el("input", { type: "text", name: "name", placeholder: "Your name", autocomplete: "name", "aria-label": "Your name" });
    var contact = el("input", { type: "text", name: "contact", placeholder: "Phone or email", autocomplete: "tel", "aria-label": "Phone or email" });
    var msg = el("textarea", { name: "message", placeholder: "How can we help?", "aria-label": "Your message" });
    // Honeypot: hidden from humans, irresistible to bots. Server files nothing when filled.
    var hp = el("input", { type: "text", name: "website", class: "wosw-hp", tabindex: "-1", autocomplete: "off", "aria-hidden": "true" });
    var send = el("button", { class: "wosw-send", type: "button" }, "Send");
    var err = el("div", { class: "wosw-err" });
    body.appendChild(name); body.appendChild(contact); body.appendChild(msg); body.appendChild(hp); body.appendChild(send); body.appendChild(err);
    panel.appendChild(body);
    if (state.cfg && state.cfg.disclosure) panel.appendChild(el("div", { class: "wosw-fine" }, state.cfg.disclosure));

    send.addEventListener("click", function () {
      if (state.busy) return;
      err.textContent = "";
      var contactVal = contact.value.trim();
      var isEmail = contactVal.indexOf("@") !== -1;
      state.busy = true;
      send.disabled = true;
      fetch(api, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.value,
          phone: isEmail ? undefined : contactVal,
          email: isEmail ? contactVal : undefined,
          body: msg.value,
          website: hp.value,
          clientMessageId: (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : "m" + Date.now() + Math.random().toString(36).slice(2, 12)),
        }),
      })
        .then(function (r) {
          return r.json().then(function (data) {
            if (!r.ok && r.status !== 202) throw new Error((data && data.error) || "Something went wrong. Try again in a moment.");
            state.sent = true;
            render();
          });
        })
        .catch(function (e) {
          err.textContent = e && e.message ? e.message : "Something went wrong. Try again in a moment.";
        })
        .finally(function () {
          state.busy = false;
          send.disabled = false;
        });
    });
  }

  bubble.addEventListener("click", function () {
    state.open = !state.open;
    panel.className = state.open ? "wosw-panel wosw-open" : "wosw-panel";
  });

  fetch(api)
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (cfg) {
      if (!cfg) { bubble.remove(); panel.remove(); css.remove(); return; }
      state.cfg = cfg;
      render();
    })
    .catch(function () { bubble.remove(); panel.remove(); css.remove(); });
})();
`;

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Channel tokens are URL-safe base64. Anything else (path tricks, dots,
  // unicode) gets a flat 404 — the script must never reflect odd input.
  const raw = token.replace(/\.js$/, "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(raw)) {
    return new NextResponse("// not found", { status: 404, headers: { "content-type": "application/javascript" } });
  }
  const body = JS.replace("__WOS_WIDGET_TOKEN__", JSON.stringify(raw));
  return new NextResponse(body, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "access-control-allow-origin": "*",
    },
  });
}
