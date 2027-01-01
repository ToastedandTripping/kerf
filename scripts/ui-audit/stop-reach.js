/* global window, document, getComputedStyle, innerWidth, innerHeight */
/*
 * stop-reach.js: in-page helpers for "can a pointer reach STOP with this open?".
 * jsdom cannot answer that; only a browser's own hit-testing can.
 *
 * Evaluate the file in a page served by the Vite dev server (the helpers import the app's
 * store by its /src path), with tauri-mock.js installed before load. It defines
 * window.kerfStopReach. The driver sends the trusted click or key; these open the
 * surfaces and measure.
 */
(function () {
  "use strict";
  var LAYER_Z = 1000000;
  var store = function () {
    return import("/src/app/store/index.ts").then(function (m) {
      return m.useStore;
    });
  };
  var wait = function (ms) {
    return new Promise(function (r) {
      setTimeout(r, ms);
    });
  };
  var stopButton = function () {
    return document.querySelector("[data-stop-variant]");
  };
  var outcomeLine = function () {
    return document.querySelector('[data-testid="stop-outcome"]');
  };
  var rect = function (el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
    };
  };
  var intersects = function (a, b) {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  };
  var named = function (el) {
    var text = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40);
    return el.tagName.toLowerCase() + (text ? ' "' + text + '"' : "");
  };
  var exact = function (el) {
    if (!el) return "none";
    var r = el.getBoundingClientRect();
    return [r.left, r.top, r.width, r.height]
      .map(function (n) {
        return n.toFixed(1);
      })
      .join(",");
  };
  /** The job bar's four buttons, in order: START, FRAME, PAUSE or RESUME, STOP. */
  var rowButtons = function () {
    var stop = stopButton();
    return stop ? Array.from(stop.parentElement.querySelectorAll("button")) : [];
  };
  /** The answer's box inside the outcome line's slot, or null with no line. */
  var lineBox = function () {
    var line = outcomeLine();
    return line && line.firstElementChild;
  };
  /** True if an element's contents need more height than it has. */
  var spills = function (el) {
    return Boolean(el && el.scrollHeight > el.clientHeight + 1);
  };
  /** The job bar: the button row's parent. */
  var jobBar = function () {
    var stop = stopButton();
    return stop && stop.parentElement.parentElement;
  };
  /** The controls that move the head or fire, by their words. */
  var MOTION_WORDS = [
    "\u25B2",
    "\u25C0",
    "\u2302",
    "\u25B6",
    "\u25BC",
    "Fire",
    "Home",
    "Set Origin",
    "Position",
  ];
  /** The sidebar's scrolling middle: its second child, above the job bar. */
  var scroller = function () {
    var stop = stopButton();
    var bar = stop && stop.parentElement.parentElement;
    return bar && bar.parentElement.children[1];
  };
  var buttonByText = function (text) {
    return Array.prototype.find.call(document.querySelectorAll("button"), function (b) {
      return b.textContent.trim() === text;
    });
  };

  var SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">' +
    '<path d="M1 1H9V9Z" stroke="#f00" fill="none"/></svg>';
  var PDF =
    "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\n" +
    "trailer<</Root 1 0 R>>\n%%EOF\n";

  function picture() {
    var c = document.createElement("canvas");
    c.width = c.height = 20;
    var g = c.getContext("2d");
    g.fillRect(4, 4, 12, 12);
    return c.toDataURL("image/png");
  }

  function imageObject() {
    return {
      id: "reach-image",
      type: "image",
      name: "reach image",
      transform: { x: 10, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
      imageData: picture(),
    };
  }

  function selectImage(useStore) {
    var image = imageObject();
    useStore.setState({
      objects: [image],
      objectsById: new Map([[image.id, image]]),
      selectedIds: [image.id],
      selectedSet: new Set([image.id]),
    });
  }

  // Surfaces the store opens: [name, openDialogs key, what to set first].
  var STORE_SURFACES = [
    ["Preferences", "settings"],
    ["GRBL settings", "grbl"],
    ["Project notes", "notes"],
    ["QR code", "qr"],
    ["Trace, no image", "trace"],
    ["Trace", "trace", selectImage],
    ["Material test", "materialTest"],
    [
      "SVG import",
      "svgImport",
      function (s) {
        s.getState().setDialogData({ svgContent: SVG });
      },
    ],
    [
      "Image import",
      "imageImport",
      function (s) {
        s.getState().setDialogData({
          pendingImage: { data: picture(), name: "reach.png", width: 20, height: 20 },
        });
      },
    ],
    [
      "PDF import",
      "pdfImport",
      function (s) {
        var bytes = Uint8Array.from(PDF, function (ch) {
          return ch.charCodeAt(0);
        });
        s.getState().setDialogData({ pendingPdf: { data: bytes.buffer, name: "reach.pdf" } });
      },
    ],
    ["Variable text", "variableText"],
    ["Nesting", "nesting"],
    [
      "Dither preview",
      "ditherPreview",
      function (s) {
        selectImage(s);
        s.getState().setDialogData({ ditherPreviewObjectId: "reach-image" });
      },
    ],
    ["Shortcut sheet", "shortcuts"],
    ["Command palette", "commandPalette"],
  ];

  async function openPowerCurve() {
    var useStore = await store();
    // The curve is offered only on a layer that holds a picture.
    selectImage(useStore);
    var layer = useStore.getState().layers[0];
    useStore.getState().updateLayer(layer.index, { mode: "fill" });
    await wait(100);
    var toggle = document.querySelector('button[aria-label="' + layer.name + ' settings"]');
    if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
    await wait(100);
    var label = Array.prototype.find.call(document.querySelectorAll("span"), function (s) {
      return s.textContent === "Curve";
    });
    var button = label && label.parentElement.querySelector("button");
    if (button) button.click();
  }

  var api = {
    names: STORE_SURFACES.map(function (s) {
      return s[0];
    }).concat(["Power curve"]),

    /** Open one surface by name. Onboarding and the recovery prompt are load-time states. */
    async open(name) {
      var useStore = await store();
      if (name === "Power curve") return openPowerCurve();
      var found = STORE_SURFACES.find(function (s) {
        return s[0] === name;
      });
      if (!found) return;
      if (found[2]) found[2](useStore);
      useStore.getState().openDialog(found[1]);
    },

    /** Put an object on the canvas and select it, so a right-click raises its menu. */
    async selectForMenu() {
      selectImage(await store());
      var canvas = document.querySelector("canvas");
      return rect(canvas);
    },

    isOpen(name) {
      if (name === "none") return true;
      if (name === "Context menu") {
        return Array.prototype.some.call(document.querySelectorAll("div"), function (d) {
          return d.style.zIndex === "101";
        });
      }
      return document.querySelector('[aria-modal="true"]') !== null;
    },

    /** Close whatever an earlier case left open, and clear its canvas. */
    async reset() {
      var useStore = await store();
      Array.from(useStore.getState().openDialogs).forEach(function (key) {
        useStore.getState().closeDialog(key);
      });
      await wait(150);
      var menuBack = Array.prototype.find.call(document.querySelectorAll("div"), function (d) {
        return d.style.zIndex === "100" && d.style.position === "fixed";
      });
      if (menuBack) menuBack.click();
      var modal = document.querySelector('[aria-modal="true"]');
      if (modal) {
        // Only the curve editor is left: it closes from its own backdrop.
        modal.dispatchEvent(
          new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        );
      }
      useStore.setState({
        objects: [],
        objectsById: new Map(),
        selectedIds: [],
        selectedSet: new Set(),
      });
      await wait(150);
      return document.querySelector('[aria-modal="true"]') === null;
    },

    /** G-code that START and FRAME accept. */
    async seed() {
      var useStore = await store();
      var y = useStore.getState().originTop ? -10 : 10;
      useStore.setState({
        workspaceVerified: true,
        gcodeStale: false,
        gcodeResult: {
          gcode: "G21\nG90\nM5\nG1 X20 Y" + y + " F600 S0\nM5",
          moves: [
            { x: 10, y: y, moveType: "cut", speed: 600, power: 0 },
            { x: 20, y: y, moveType: "cut", speed: 600, power: 0 },
          ],
          totalDistance: 10,
          cutDistance: 10,
          travelDistance: 0,
          estimatedTimeSecs: 300,
          lineCount: 5,
        },
      });
    },

    /** A real START with what it waits for held: its first line ("line"), or the whole
     *  buffered stream ("stream"). */
    async startJob(kind) {
      var useStore = await store();
      await api.seed();
      var stream = kind === "stream";
      if (stream) window.localStorage.setItem("streamingMode", "buffered");
      else window.localStorage.removeItem("streamingMode");
      window.__kerfMock.holdJobLines = !stream;
      window.__kerfMock.holdCommands.serial_stream_job = stream;
      window.__kerfMock.setStatus({ state: "idle", motionPending: false, silent: false });
      await wait(400);
      var start = buttonByText("START");
      if (!start || start.disabled) return "START disabled: " + (start && start.title);
      // element.click() reaches the button even under an overlay.
      start.click();
      for (var i = 0; i < 50 && window.__kerfMock.held === 0; i++) await wait(100);
      if (window.__kerfMock.held === 0) return "nothing of the job was posted";
      useStore.setState({ machineState: "run" });
      await wait(100);
      return "";
    },

    /** Answer what the job was waiting for, and wait for its session to end. */
    async endJob() {
      var session = await import("/src/lib/machine/jobSession.ts");
      // A case whose press never arrived ends through the job's own stop.
      window.__kerfMock.stopMode = "confirmed";
      for (var i = 0; i < 50; i++) {
        window.__kerfMock.release();
        await wait(100);
        if (!session.jobSessionBusy()) return "";
      }
      return "the job session did not end";
    },

    async state() {
      var s = (await store()).getState();
      return {
        machineState: s.machineState,
        statusStale: s.statusStale,
        motionPending: s.motionPending,
        jobRunning: s.jobRunning,
        stopPhase: s.stopOutcome && s.stopOutcome.phase,
      };
    },

    /** Centre of one of the row's buttons: 0 START, 1 FRAME, 2 PAUSE, 3 STOP. */
    centre: function (i) {
      return rect(rowButtons()[i]);
    },

    markFocus: function () {
      var el = document.activeElement;
      window.__kerfFocus = { el: el, value: el && el.value };
    },
    /** "" if the same element still has focus and its value is what it was. */
    focusKept: function () {
      var was = window.__kerfFocus;
      var el = document.activeElement;
      if (el !== was.el) return "focus moved to " + (el ? named(el) : "nothing");
      return el && el.value !== was.value ? "the focused field's value changed" : "";
    },

    /** Record every text the outcome line shows from here on. */
    watchLine: function () {
      if (window.__kerfWatch) window.__kerfWatch.disconnect();
      var line = outcomeLine();
      window.__kerfSeen = [];
      window.__kerfWatch = new window.MutationObserver(function () {
        window.__kerfSeen.push(line.textContent);
      });
      window.__kerfWatch.observe(line, { subtree: true, childList: true, characterData: true });
    },
    seenLines: function () {
      return window.__kerfSeen || [];
    },

    /** Open the jog pad and scroll the sidebar's middle to its end. */
    async sidebarToEnd() {
      var header = Array.prototype.find.call(document.querySelectorAll("button"), function (b) {
        return b.textContent.indexOf("Positioning") !== -1;
      });
      if (header) header.click();
      await wait(200);
      var region = scroller();
      region.scrollTop = region.scrollHeight;
      await wait(100);
      return { scrolls: region.scrollHeight > region.clientHeight, jog: Boolean(header) };
    },
    /** Where the middle region sits, and every control inside it. */
    sidebar: function () {
      var region = scroller();
      return {
        region: exact(region),
        controls: Array.from(region.querySelectorAll("button")).map(exact).join(" "),
      };
    },

    /** Every layer renamed at length, switched out of the output, and holding an object: the
     *  longest skipped-layers note the bar can be asked to show. `false` puts the layers back. */
    async excludeAll(on) {
      var useStore = await store();
      if (!window.__kerfLayers) window.__kerfLayers = useStore.getState().layers;
      if (!on) {
        useStore.setState({
          layers: window.__kerfLayers,
          objects: [],
          objectsById: new Map(),
          selectedIds: [],
          selectedSet: new Set(),
        });
        await wait(200);
        return "";
      }
      var objects = window.__kerfLayers.map(function (layer) {
        var o = imageObject();
        o.id = "reach-excluded-" + layer.index;
        o.layerIndex = layer.index;
        return o;
      });
      useStore.setState({
        layers: window.__kerfLayers.map(function (layer) {
          return Object.assign({}, layer, {
            name: "A layer with a very long name, number " + layer.index + ", left out of this job",
            output: false,
          });
        }),
        objects: objects,
        objectsById: new Map(
          objects.map(function (o) {
            return [o.id, o];
          })
        ),
      });
      await wait(300);
      var note = document.querySelector('[data-testid="job-exclusion"]');
      return note ? note.textContent : "";
    },

    /**
     * Whatever would show a shift: the job bar's height and place, the scrolling middle's, each
     * jog, Home and Fire button by name, every control above the bar, what the slot holds, and
     * whether any part of the bar holds more than it shows.
     */
    still: function () {
      var bar = jobBar();
      var region = scroller();
      var buttons = region ? Array.from(region.querySelectorAll("button")) : [];
      var motion = buttons.filter(function (b) {
        return MOTION_WORDS.indexOf(b.textContent.trim()) !== -1;
      });
      var has = function (query) {
        return Boolean(bar && bar.querySelector(query));
      };
      var slot = has("[data-stop-tone]")
        ? "answer"
        : has('[data-testid="job-progress"]')
          ? "progress"
          : has('[data-testid="job-exclusion"]')
            ? "note"
            : "empty";
      var parts = bar ? Array.from(bar.children) : [];
      return {
        barHeight: bar ? bar.getBoundingClientRect().height : -1,
        bar: exact(bar),
        parts: parts.map(exact).join(" | "),
        region: exact(region),
        // What the panel itself holds and where it is scrolled: if a control moved while the
        // bar and the region did not, these say whether the panel's own content did it.
        content: region ? region.scrollHeight : -1,
        scrollTop: region ? Math.round(region.scrollTop) : -1,
        scrolledToEnd: Boolean(
          region && region.scrollTop + region.clientHeight >= region.scrollHeight - 1
        ),
        motion: motion
          .map(function (b) {
            return b.textContent.trim() + " " + exact(b);
          })
          .join(" | "),
        motionCount: motion.length,
        controls: buttons.map(exact).join(" "),
        slot: slot,
        refusal: has('[data-testid="job-refusal"]'),
        // Scrolling inside a part is how a long text stays reachable; it is reported, not failed.
        scrolls: [
          '[data-testid="job-progress"]',
          '[data-testid="job-exclusion"]',
          "[data-stop-text]",
          '[data-testid="job-refusal"]',
        ]
          .filter(function (query) {
            return spills(bar && bar.querySelector(query));
          })
          .join(" "),
        // The bar itself must never hold more than its height.
        barSpills: spills(bar) || parts.some(spills),
      };
    },

    /** Record where each trusted pointerdown lands, and whether that was STOP. */
    logPointer: function () {
      if (window.__kerfPointer) return;
      window.__kerfPointer = [];
      window.addEventListener(
        "pointerdown",
        function (e) {
          var stop = stopButton();
          window.__kerfPointer.push({
            stop: Boolean(stop && stop.contains(e.target)),
            target: e.target && e.target.tagName ? named(e.target) : "?",
          });
        },
        true
      );
    },
    lastPointer: function () {
      var log = window.__kerfPointer || [];
      return log[log.length - 1] || null;
    },

    measure: function () {
      var stop = stopButton();
      var line = outcomeLine();
      var box = lineBox();
      var r = rect(stop);
      var hit = stop && document.elementFromPoint(r.cx, r.cy);
      return {
        stop: r,
        variant: stop && stop.getAttribute("data-stop-variant"),
        disabled: stop && stop.disabled,
        inWindow: Boolean(
          r && r.x >= 0 && r.y >= 0 && r.x + r.w <= innerWidth && r.y + r.h <= innerHeight
        ),
        hitIsStop: Boolean(hit && stop.contains(hit)),
        line: line ? line.textContent : null,
        lineRect: rect(box),
        // The box is the slot's size; its words scroll in their own column when too long.
        lineClipped: spills(box) || spills(box && box.querySelector("[data-stop-text]")),
        lineTone: box ? box.getAttribute("data-stop-tone") : null,
        lineTitle: box ? box.title : null,
        buttons: rowButtons().map(exact),
        bar: stop ? exact(stop.parentElement.parentElement) : "none",
        modals: document.querySelectorAll('[aria-modal="true"]').length,
      };
    },

    /** What would make STOP coverable: a z-index as high, the top layer, a stacking ancestor. */
    scan: function () {
      var stop = stopButton();
      var line = outcomeLine();
      var banner = document.getElementById("kerf-stop-failsafe");
      var high = [];
      document.querySelectorAll("*").forEach(function (el) {
        if (el === stop || (line && line.contains(el)) || el === banner) return;
        var z = Number(getComputedStyle(el).zIndex);
        if (z >= LAYER_Z) high.push(named(el) + " z=" + z);
      });
      var topLayer = 0;
      [":modal", ":popover-open"].forEach(function (selector) {
        try {
          topLayer += document.querySelectorAll(selector).length;
        } catch {
          // a browser without the selector has nothing to match
        }
      });
      var triggers = [];
      [stop, line].forEach(function (start) {
        for (var el = start && start.parentElement; el; el = el.parentElement) {
          var found = triggersOf(getComputedStyle(el));
          if (found.length) triggers.push(named(el) + ": " + found.join(","));
        }
      });
      var dead = [];
      for (var at = stop; at; at = at.parentElement) {
        var s = getComputedStyle(at);
        var why = [];
        if (at.hasAttribute("inert")) why.push("inert");
        if (s.pointerEvents === "none") why.push("pointer-events");
        if (s.visibility === "hidden") why.push("visibility");
        if (s.display === "none") why.push("display");
        if (why.length) dead.push(named(at) + ": " + why.join(","));
      }
      return {
        stopZ: stop && getComputedStyle(stop).zIndex,
        high: high,
        topLayer: topLayer,
        triggers: triggers,
        dead: dead,
      };
    },

    /** Controls of the open surface that lie under STOP, or under the outcome line. */
    overlaps: function () {
      var surfaces = Array.from(document.querySelectorAll('[aria-modal="true"]'));
      document.querySelectorAll("div").forEach(function (d) {
        if (d.style.zIndex === "101") surfaces.push(d);
      });
      var under = function (raised) {
        if (!raised) return [];
        var r = raised.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return [];
        var found = [];
        surfaces.forEach(function (surface) {
          surface
            .querySelectorAll('button, input, select, textarea, a[href], [role="tab"]')
            .forEach(function (control) {
              var c = control.getBoundingClientRect();
              if (c.width && c.height && intersects(r, c)) found.push(named(control));
            });
        });
        return found;
      };
      return { stop: under(stopButton()), line: under(lineBox()) };
    },

    /** Focus the open surface's first text field, else its root. */
    focusSurface: function () {
      var dialog = document.querySelector('[aria-modal="true"]');
      if (!dialog) return false;
      var field = dialog.querySelector(
        'input:not([type]), input[type="text"], input[type="number"], input[type="search"], textarea'
      );
      if (!field) dialog.setAttribute("tabindex", "-1");
      (field || dialog).focus();
      return true;
    },
  };

  function triggersOf(s) {
    var found = [];
    var set = function (name, harmless) {
      var v = s[name];
      return Boolean(v) && harmless.indexOf(v) === -1;
    };
    if (set("zIndex", ["auto"])) found.push("zIndex");
    if (s.position === "fixed" || s.position === "sticky") found.push("position");
    [
      "transform",
      "translate",
      "rotate",
      "scale",
      "perspective",
      "filter",
      "backdropFilter",
      "webkitBackdropFilter",
      "clipPath",
      "mask",
      "maskImage",
      "webkitMaskImage",
      "maskBorder",
    ].forEach(function (name) {
      // Computed mask shorthands read "none ..." when unset.
      if (set(name, ["none"]) && s[name].indexOf("none") !== 0) found.push(name);
    });
    if (set("mixBlendMode", ["normal"])) found.push("mixBlendMode");
    if (s.isolation === "isolate") found.push("isolation");
    if (
      /transform|translate|rotate|scale|perspective|filter|blend|clip|mask|isolation|opacity|z-index|position|contain/.test(
        s.willChange
      )
    ) {
      found.push("willChange");
    }
    if (/layout|paint|strict|content/.test(s.contain)) found.push("contain");
    if (set("containerType", ["normal"])) found.push("containerType");
    if (Number(s.opacity) < 1) found.push("opacity");
    return found;
  }

  window.kerfStopReach = api;
})();
