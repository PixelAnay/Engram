"use strict";

/*
  Engram site interactions. Every control here does something visible:
  the mobile menu opens and closes, permission radios swap the description,
  the filter narrows the command table, install tabs switch panels, copy
  buttons report success or failure, and the header tracks reading progress.
*/

(function () {
  var prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* Mobile menu: labelled button, closes on Escape and after navigation. */
  var menuButton = document.getElementById("menuButton");
  var siteNav = document.getElementById("siteNav");
  if (menuButton && siteNav) {
    function closeMenu(returnFocus) {
      siteNav.classList.remove("is-open");
      menuButton.setAttribute("aria-expanded", "false");
      menuButton.textContent = "Menu";
      if (returnFocus) menuButton.focus();
    }
    menuButton.addEventListener("click", function () {
      var open = siteNav.classList.toggle("is-open");
      menuButton.setAttribute("aria-expanded", String(open));
      menuButton.textContent = open ? "Close" : "Menu";
    });
    siteNav.addEventListener("click", function (event) {
      var link = event.target.closest("a");
      if (!link) return;
      closeMenu(false);
      /* The link that had focus is now hidden with the menu, so move focus
         to the section it points at. Headings are not focusable by default. */
      var hash = link.getAttribute("href");
      if (hash && hash.charAt(0) === "#") {
        var target = document.querySelector(hash);
        if (target) {
          var heading = target.querySelector("h1, h2, h3") || target;
          if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
          window.setTimeout(function () {
            heading.focus({ preventScroll: true });
          }, 0);
        }
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && siteNav.classList.contains("is-open")) {
        closeMenu(true);
      }
    });
    /* The menu only exists below 760px. If the viewport grows past that
       while it is open, reset the state so it is not left open on return. */
    var desktopQuery = window.matchMedia("(min-width: 761px)");
    var onDesktopChange = function (event) {
      if (event.matches && siteNav.classList.contains("is-open")) closeMenu(false);
    };
    if (desktopQuery.addEventListener) desktopQuery.addEventListener("change", onDesktopChange);
    else if (desktopQuery.addListener) desktopQuery.addListener(onDesktopChange);
  }

  /* Permission radios: swap the description. */
  var permPanels = {
    read: document.getElementById("permDescRead"),
    append: document.getElementById("permDescAppend"),
    full: document.getElementById("permDescFull")
  };
  document.querySelectorAll('input[name="permission"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
      if (!radio.checked) return;
      Object.keys(permPanels).forEach(function (key) {
        if (permPanels[key]) permPanels[key].hidden = key !== radio.value;
      });
    });
  });

  /* Copy buttons: report success, and on failure say how to copy by hand. */
  var copyStatus = document.getElementById("copyStatus");
  function setCopyStatus(message, isError) {
    if (!copyStatus) return;
    copyStatus.textContent = message;
    copyStatus.classList.toggle("is-error", Boolean(isError));
  }
  document.querySelectorAll("[data-copy-target]").forEach(function (btn) {
    var label = btn.textContent;
    var resetTimer = 0;
    function report(message, isError) {
      setCopyStatus(message, isError);
      btn.textContent = isError ? "Failed" : "Copied";
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(function () { btn.textContent = label; }, 1800);
    }
    function legacyCopy(text, restoreFocusTo) {
      var area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(area);
      if (restoreFocusTo && typeof restoreFocusTo.focus === "function") {
        restoreFocusTo.focus({ preventScroll: true });
      }
      return ok;
    }
    btn.addEventListener("click", function () {
      var target = document.getElementById(btn.getAttribute("data-copy-target"));
      if (!target) return;
      var text = target.textContent.trim();
      function succeeded() {
        report("Copied to the clipboard.", false);
      }
      function failed() {
        report("Copy failed. Select the text and copy it by hand.", true);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(succeeded, function () {
          if (legacyCopy(text, btn)) succeeded(); else failed();
        });
      } else if (!legacyCopy(text, btn)) {
        failed();
      } else {
        succeeded();
      }
    });
  });

  /* Install tabs: full keyboard pattern (arrows, Home, End). */
  var tabs = Array.prototype.slice.call(document.querySelectorAll(".tab[data-tab]"));
  function selectTab(tab, focus) {
    tabs.forEach(function (t) {
      var selected = t === tab;
      t.classList.toggle("is-active", selected);
      t.setAttribute("aria-selected", String(selected));
      t.tabIndex = selected ? 0 : -1;
      var panel = document.getElementById("panel-" + t.getAttribute("data-tab"));
      if (panel) panel.hidden = !selected;
    });
    setCopyStatus("", false);
    if (focus) tab.focus();
  }
  tabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () { selectTab(tab, false); });
    tab.addEventListener("keydown", function (event) {
      var target = null;
      if (event.key === "ArrowRight") target = tabs[(index + 1) % tabs.length];
      if (event.key === "ArrowLeft") target = tabs[(index - 1 + tabs.length) % tabs.length];
      if (event.key === "Home") target = tabs[0];
      if (event.key === "End") target = tabs[tabs.length - 1];
      if (target) { event.preventDefault(); selectTab(target, true); }
    });
  });

  /* Command filter with a real empty state and a working clear button. */
  var commandSearch = document.getElementById("commandSearch");
  var commandRows = document.querySelectorAll("#commandList .command-row");
  var commandWrap = document.getElementById("commandWrap");
  var commandEmpty = document.getElementById("commandEmpty");
  var clearFilter = document.getElementById("clearFilter");
  var filterStatus = document.getElementById("filterStatus");
  function applyFilter() {
    if (!commandSearch) return;
    var query = commandSearch.value.trim().toLowerCase();
    var visible = 0;
    commandRows.forEach(function (row) {
      var haystack = (row.textContent + " " + (row.getAttribute("data-search") || "")).toLowerCase();
      var match = !query || haystack.indexOf(query) !== -1;
      row.hidden = !match;
      if (match) visible += 1;
    });
    if (commandWrap) commandWrap.hidden = visible === 0;
    if (commandEmpty) commandEmpty.hidden = visible !== 0;
    if (filterStatus) {
      if (!query) filterStatus.textContent = "All six commands shown.";
      else if (visible === 0) filterStatus.textContent = "No command matches.";
      else filterStatus.textContent = visible + (visible === 1 ? " command shown." : " commands shown.");
    }
  }
  if (commandSearch) {
    commandSearch.addEventListener("input", applyFilter);
    if (clearFilter) {
      clearFilter.addEventListener("click", function () {
        commandSearch.value = "";
        applyFilter();
        commandSearch.focus();
      });
    }
  }

  /* Scroll reveals: elements enter once as they reach the viewport. */
  var revealEls = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !prefersReducedMotion) {
    var revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
    revealEls.forEach(function (el) { revealObserver.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add("is-visible"); });
  }

  /* Reading progress and the active section, in one rAF pass. */
  var progress = document.getElementById("scrollProgress");
  var navSpots = Array.prototype.slice.call(document.querySelectorAll('.site-nav a[href^="#"]'))
    .map(function (link) {
      return { link: link, target: document.querySelector(link.getAttribute("href")) };
    })
    .filter(function (spot) { return spot.target; });
  var ticking = false;

  function updateScrollState() {
    ticking = false;
    var max = document.documentElement.scrollHeight - window.innerHeight;
    var ratio = max > 0 ? window.scrollY / max : 0;
    if (progress) {
      progress.style.transform = "scaleX(" + Math.min(1, Math.max(0, ratio)) + ")";
    }
    var marker = window.scrollY + 140;
    var current = null;
    navSpots.forEach(function (spot) {
      var top = spot.target.getBoundingClientRect().top + window.scrollY;
      if (top <= marker) current = spot;
    });
    navSpots.forEach(function (spot) {
      var on = spot === current;
      spot.link.classList.toggle("is-current", on);
      if (on) spot.link.setAttribute("aria-current", "location");
      else spot.link.removeAttribute("aria-current");
    });
  }
  function requestScrollUpdate() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(updateScrollState);
  }
  window.addEventListener("scroll", requestScrollUpdate, { passive: true });
  window.addEventListener("resize", requestScrollUpdate);
  requestScrollUpdate();

  window.__engramReady = true;
})();
