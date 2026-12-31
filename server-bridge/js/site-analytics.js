/**
 * Website analytics for server-bridge.com and leecrowesoftware.com (PostHog, US Cloud).
 *
 * Same file on both sites; the page's <script data-site="..."> says which site it is, and every
 * event carries that as `site` so the two (and gethalera.com, which shares the PostHog project)
 * can be filtered apart.
 *
 * Cookieless, in-memory only, no autocapture, no session replay, no person profiles. What is sent:
 *   $pageview         — with the full URL, so utm_* and ct= campaign codes survive
 *   checkout_click    — a Stripe or Marketplace checkout link was clicked, with the tier (and, on
 *                       the Marketplace badge, cta and location)
 *   download_click    — a GitHub download or release link was clicked, with which product
 *   scan_copy_click   — the free scan's Install-Module "Copy" button was clicked, with the page and
 *                       which button (data-cta-location: hero, closing, ...). It's a <button>, not a
 *                       link, so the link tracking below never saw it, and it is the free-scan start.
 *   sample_report_click — the sample report PDF was opened
 *   email_click       — a mailto: link was clicked (which page only, never what was written)
 *   contact_submit    — sent by leecrowesoftware.com's contact.js once the form is accepted, with
 *                       the chosen topic only: never the name, email address or message
 * Plus `is_bot` on everything, so crawlers can be filtered out.
 *
 * Campaign codes also travel two ways, with or without PostHog, and nothing is stored to do it:
 *   - onto links to other pages of the same site, because nothing is remembered between pages, so
 *     without this the code is lost as soon as the visitor opens a second page
 *   - onto Stripe Payment Links as client_reference_id ("no_code" when there isn't one), which Stripe
 *     keeps on the checkout session. That is how a sale is tied to the post that produced it.
 *
 * The project token is a placeholder here and is filled in at deploy time by the Static Web Apps
 * workflow from the POSTHOG_PROJECT_API_KEY repo secret. phc_ tokens are public by design (every
 * visitor's browser receives one); we still keep it out of git. With no token, this does nothing.
 *
 * posthog.js is self-hosted from /assets/ so visitors don't load a third-party script CDN.
 */
(function () {
  var TOKEN = "__POSTHOG_PROJECT_API_KEY__";

  var me = document.currentScript;
  var SITE = (me && me.getAttribute("data-site")) || location.hostname;
  var BOT_UA = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|lighthouse|headless/i;

  function clean(v) {
    return String(v || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  }
  function campaign() {
    try {
      var q = new URLSearchParams(location.search);
      return clean(q.get("ct") || q.get("utm_campaign") || "");
    } catch (e) {
      return "";
    }
  }

  function tagLinks(ct) {
    document.querySelectorAll("a[href]").forEach(function (a) {
      try {
        var u = new URL(a.href);
        if (u.hostname === "buy.stripe.com") {
          u.searchParams.set("client_reference_id", ct || "no_code");
          a.href = u.href;
        } else if (
          ct &&
          u.origin === location.origin &&
          /(\/|\.html)$/.test(u.pathname) &&
          (a.getAttribute("href") || "").charAt(0) !== "#" &&
          !u.searchParams.has("ct") &&
          !u.searchParams.has("utm_campaign")
        ) {
          u.searchParams.set("ct", ct);
          a.href = u.href;
        }
      } catch (e) {
        /* never break a link */
      }
    });
  }

  function linkEvent(a) {
    var href = a.href || "";
    if (href.indexOf("mailto:") === 0) return ["email_click", {}];
    if (/sample-report\.pdf/.test(href)) return ["sample_report_click", {}];
    if (href.indexOf("marketplace.microsoft.com") !== -1) {
      var props = { tier: "hosted-marketplace" };
      // The Marketplace badge says which placement it is; the plain button does not.
      if (a.getAttribute("data-cta")) {
        props.cta = clean(a.getAttribute("data-cta"));
        props.location = clean(a.getAttribute("data-cta-location"));
      }
      return ["checkout_click", props];
    }
    if (href.indexOf("buy.stripe.com") !== -1) {
      return ["checkout_click", { tier: clean((a.textContent || "").replace(/^\s*Buy\s*/i, "")).toLowerCase() || "unknown" }];
    }
    if (/github\.com\/lbcrowe-del\/[^/]+\/releases/.test(href) || /powershellgallery\.com/.test(href)) {
      var m = href.match(/github\.com\/lbcrowe-del\/([^/]+)/);
      return ["download_click", { product: m ? m[1] : "ServerBridge.LicenseScan" }];
    }
    return null;
  }

  function boot() {
    var ph = window.posthog;
    if (!ph || typeof ph.init !== "function") return;
    var ct = campaign();

    ph.init(TOKEN, {
      api_host: "https://us.i.posthog.com",
      ui_host: "https://us.posthog.com",
      cookieless_mode: "always",
      persistence: "memory",
      person_profiles: "never",
      autocapture: false,
      disable_session_recording: true,
      capture_pageleave: false,
      // Sent by hand below, after the properties are registered, and by sendBeacon so a visitor
      // who clicks straight through to Stripe or GitHub is still counted.
      capture_pageview: false,
      loaded: function (p) {
        var props = { site: SITE, is_bot: BOT_UA.test(navigator.userAgent || "") };
        if (ct) props.ct = ct;
        p.register(props);
        p.capture("$pageview", null, { send_instantly: true, transport: "sendBeacon" });
      },
    });

    document.addEventListener(
      "click",
      function (e) {
        var btn = e.target && e.target.closest ? e.target.closest(".copy-btn[data-copy]") : null;
        if (btn && (btn.getAttribute("data-copy") || "").indexOf("ServerBridge.LicenseScan") !== -1) {
          try {
            window.posthog.capture(
              "scan_copy_click",
              { page: location.pathname, location: clean(btn.getAttribute("data-cta-location")) || "unknown" },
              { send_instantly: true, transport: "sendBeacon" }
            );
          } catch (err) {
            /* never block the copy */
          }
          return;
        }
        var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
        var ev = a && linkEvent(a);
        if (!ev) return;
        ev[1].page = location.pathname;
        try {
          window.posthog.capture(ev[0], ev[1], { send_instantly: true, transport: "sendBeacon" });
        } catch (err) {
          /* never block the link */
        }
      },
      true
    );
  }

  // Deferred script: the page is already parsed and its inline scripts have run.
  tagLinks(campaign());

  // No token (local copies, or the secret is missing): links still carry codes, nothing is sent.
  if (!TOKEN || TOKEN.indexOf("__POSTHOG_") === 0) return;

  // posthog.js is loaded with defer just before this script, so it is normally already there.
  if (window.posthog) boot();
  else if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else setTimeout(boot, 0);
})();
