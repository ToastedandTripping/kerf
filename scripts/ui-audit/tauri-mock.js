/* global window, TextEncoder */
/*
 * tauri-mock.js: a scripted native side for browser audits. Nothing here reaches hardware.
 *
 * Install it before the app loads, by handing the file's text to puppeteer's
 * evaluateOnNewDocument. It defines window.__TAURI_INTERNALS__, the bridge the Tauri
 * packages call, and window.__kerfMock to script it. Reply shapes follow the serde
 * structs in src-tauri/src/commands.
 *
 * Set window.__kerfMockOptions = { recovery: true } before this file to offer a
 * recovery file at load.
 *
 * window.__kerfMock:
 *   log                         [seq, ms, cmd, args] for every invoke
 *   stopMode                    "confirmed" (default) | "unconfirmed" | "failed" | "reject" | "hold"
 *   releaseStop(i, outcome, epochAfter)   answer the i-th held stop (negative counts from the end)
 *   releaseStops(outcome)       answer every held stop, oldest first
 *   dialogMode                  "cancel" (default) | "hold"
 *   releaseDialog(i, value)
 *   holdJobLines                true holds every serial_send that carries a jobEpoch
 *   holdPrefixes                serial_send lines starting with one of these are held ("$J=", "G0")
 *   holdCommands                { serial_job_begin: true, serial_stream_job: true }
 *   release()                   answer every held line, job begin and stream as a reset would
 *   held                        how many of those are waiting
 *   setStatus({ state, motionPending, silent })
 *   unknown                     commands it did not know; they never answer
 */
(function () {
  "use strict";
  var options = window.__kerfMockOptions || {};
  var BANNER = "Grbl 1.1h ['$' for help]";
  var SETTINGS = [
    "$20=0",
    "$21=0",
    "$22=0",
    "$30=1000",
    "$32=1",
    "$100=80",
    "$101=80",
    "$110=6000",
    "$111=6000",
    "$120=500",
    "$121=500",
    "$130=400",
    "$131=400",
    "ok",
  ];
  var status = { state: "idle", motionPending: false, silent: false };
  var seq = 0;
  var epoch = 1;
  var conn = 0;
  var callbackId = 0;
  var heldStops = [];
  var heldDialogs = [];
  var heldWork = [];

  var mock = {
    log: [],
    unknown: {},
    stopMode: "confirmed",
    dialogMode: "cancel",
    holdJobLines: false,
    holdPrefixes: [],
    holdCommands: {},
  };

  function sent(responses) {
    return { responses: responses, drained: [], connId: conn };
  }

  function stopReply(outcome, epochAfter) {
    if (outcome === "confirmed") {
      var before = epoch;
      epoch = typeof epochAfter === "number" ? Math.max(epoch, epochAfter) : epoch + 1;
      return {
        outcome: "confirmed",
        epochBefore: before,
        epochAfter: typeof epochAfter === "number" ? epochAfter : epoch,
        messages: ["STOP: 0x18 sent", "STOP: reset confirmed. (scripted)"],
      };
    }
    if (outcome === "failed") {
      return {
        outcome: "submissionFailed",
        epoch: epoch,
        error: "write failed",
        messages: ["STOP failed: could not send reset. (scripted)"],
      };
    }
    return {
      outcome: "submittedUnconfirmed",
      epoch: epoch,
      inFlightWrite: false,
      messages: ["STOP: 0x18 sent", "STOP: unconfirmed (scripted)"],
    };
  }

  function answerStop(entry, outcome, epochAfter) {
    if (outcome === "reject") entry.reject("ipc closed (scripted)");
    else entry.resolve(stopReply(outcome, epochAfter));
  }

  function hold(list, extra) {
    return new Promise(function (resolve, reject) {
      var entry = { resolve: resolve, reject: reject };
      for (var key in extra) entry[key] = extra[key];
      list.push(entry);
    });
  }

  function take(list, i) {
    var at = i < 0 ? list.length + i : i;
    var entry = list[at];
    if (entry) list[at] = null;
    return entry;
  }

  function report() {
    if (status.silent) {
      return { status: "", events: [], kind: "noResponse", snapshot: null, connId: conn };
    }
    seq += 1;
    var word =
      typeof status.state === "string" ? status.state : String(Object.keys(status.state)[0]);
    var raw =
      "<" +
      word.charAt(0).toUpperCase() +
      word.slice(1) +
      "|MPos:0.000,0.000,0.000|FS:0,0|WCO:0.000,0.000,0.000>";
    return {
      status: raw,
      events: [],
      kind: "report",
      connId: conn,
      snapshot: {
        epoch: epoch,
        seq: seq,
        state: status.state,
        positionKind: "MPos",
        position: [0, 0, 0],
        wco: [0, 0, 0],
        feed: 0,
        spindle: 0,
        accessory: "Unknown",
        units: "Mm",
        raw: raw,
        unknownFields: [],
        homed: false,
        // "$22=0" above: read, and this machine does not home.
        homing: "off",
        resetLock: false,
        unitsMm: true,
        motionPending: status.motionPending,
        observedSeq: seq,
        observedPos: [0, 0, 0],
      },
    };
  }

  function dialog(cmd) {
    if (mock.dialogMode === "hold") return hold(heldDialogs, {});
    if (cmd === "plugin:dialog|message") return "Cancel";
    if (cmd === "plugin:dialog|ask" || cmd === "plugin:dialog|confirm") return false;
    return null;
  }

  function file(cmd, args) {
    if (cmd === "plugin:path|resolve_directory") return "/kerf-mock/appdata";
    if (cmd === "plugin:path|join") return args.paths.join("/");
    if (cmd === "plugin:fs|stat") {
      if (!options.recovery) return Promise.reject("not found (scripted)");
      return {
        isFile: true,
        isDirectory: false,
        isSymlink: false,
        size: 2,
        mtime: Date.now(),
        atime: null,
        birthtime: null,
        readonly: false,
      };
    }
    if (cmd === "plugin:fs|read_text_file") {
      var project = JSON.stringify({ version: 1, objects: [], layers: [] });
      return Array.from(new TextEncoder().encode(project));
    }
    return null;
  }

  function answer(cmd, args) {
    if (cmd.indexOf("plugin:dialog|") === 0) return dialog(cmd);
    if (cmd.indexOf("plugin:") === 0) return file(cmd, args);
    if (cmd.indexOf("keep_awake") === 0) return null;
    switch (cmd) {
      case "list_serial_ports":
        return [
          {
            name: "/dev/ttyKERF0",
            portType: "USB",
            vid: null,
            pid: null,
            manufacturer: null,
            product: "scripted",
          },
        ];
      case "serial_connect":
        conn += 1;
        return { banner: BANNER, connId: conn };
      case "serial_get_status":
        return report();
      case "serial_send": {
        var line = String(args.command);
        if (line === "$$") return sent(SETTINGS);
        var isJob = args.jobEpoch !== undefined;
        var byPrefix = mock.holdPrefixes.some(function (p) {
          return line.indexOf(p) === 0;
        });
        if ((isJob && mock.holdJobLines) || byPrefix) {
          // An empty reply is a line a reset aborted.
          return hold(heldWork, { value: sent([]) });
        }
        return sent(["ok"]);
      }
      case "serial_job_begin":
        if (mock.holdCommands.serial_job_begin) return hold(heldWork, { value: 1 });
        return 1;
      case "serial_stream_job":
        if (mock.holdCommands.serial_stream_job) return hold(heldWork, { value: "aborted: reset" });
        return "complete";
      case "serial_stop":
        if (mock.stopMode === "hold") return hold(heldStops, {});
        return new Promise(function (resolve, reject) {
          answerStop({ resolve: resolve, reject: reject }, mock.stopMode);
        });
      case "serial_send_byte":
      case "serial_job_end":
      case "serial_disconnect":
      case "serial_abort_job":
        return null;
      default:
        mock.unknown[cmd] = (mock.unknown[cmd] || 0) + 1;
        return new Promise(function () {});
    }
  }

  mock.releaseStop = function (i, outcome, epochAfter) {
    var entry = take(heldStops, i);
    if (entry) answerStop(entry, outcome || "confirmed", epochAfter);
    return Boolean(entry);
  };
  mock.releaseStops = function (outcome) {
    var count = 0;
    for (var i = 0; i < heldStops.length; i++) {
      if (mock.releaseStop(i, outcome)) count += 1;
    }
    return count;
  };
  mock.releaseDialog = function (i, value) {
    var entry = take(heldDialogs, i);
    if (entry) entry.resolve(value === undefined ? null : value);
    return Boolean(entry);
  };
  mock.release = function () {
    var waiting = heldWork.splice(0);
    waiting.forEach(function (entry) {
      entry.resolve(entry.value);
    });
    return waiting.length;
  };
  mock.setStatus = function (patch) {
    for (var key in patch) status[key] = patch[key];
  };
  Object.defineProperty(mock, "held", {
    get: function () {
      return heldWork.length;
    },
  });

  window.__kerfMock = mock;
  window.__TAURI_INTERNALS__ = {
    transformCallback: function () {
      callbackId += 1;
      return callbackId;
    },
    unregisterCallback: function () {},
    convertFileSrc: function (path) {
      return path;
    },
    invoke: function (cmd, args) {
      var given = args || {};
      mock.log.push([mock.log.length + 1, Date.now(), cmd, given]);
      try {
        return Promise.resolve(answer(cmd, given));
      } catch (e) {
        return Promise.reject(String(e));
      }
    },
  };
})();
