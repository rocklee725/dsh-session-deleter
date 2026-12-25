/**
 * DSH 会话删除助手 浏览器半侧扩展（dsh-session-deleter）
 * 挂载位置：
 *   - 会话右键菜单 & 「...」操作菜单（红色「彻底删除会话」）
 *   - contextMenu.icon（key: "dsh-session-deleter.trash"）
 *   - shell.overlay（二次确认弹窗，自动停止活跃任务并实时从侧边栏移除）
 *   - sidebar.panellist + main（左侧导航栏「会话清理」工作台）
 *   - plugins.bundle.config（插件设置页复用同一工作台）
 */
window.__ModuleLoader__.load({
  id: "dsh-session-deleter",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require("react");
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useCallback = React.useCallback;

    var PLUGIN_ID = "dsh-session-deleter";
    var API_BASE = "/api/dsh-session-deleter";
    var CLIENT_HEADER = "X-DSH-Plugin-Client";
    var EVO_COPY_NOTE = "注意：仅删除 DSH 会话目录与缓存，Evo 轨迹库中的历史副本不会一并删除。";
    var STYLE_ID = "dsh-session-deleter-styles";

    function apiFetch(path, init) {
      var opts = init ? Object.assign({}, init) : {};
      var headers = Object.assign({}, opts.headers || {});
      headers[CLIENT_HEADER] = PLUGIN_ID;
      opts.headers = headers;
      return fetch(API_BASE + path, opts);
    }
    var HIDDEN_STYLE_ID = "dsh-session-deleter-hidden-rows";
    var HIDDEN_STORAGE_KEY = "dsh-session-deleter:hidden-ids";
    var hiddenSessionIds = {};

    function escapeAttrValue(str) {
      return String(str || "").replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
    }

    function loadHiddenSessionIds() {
      try {
        if (typeof sessionStorage === "undefined") return;
        var raw = sessionStorage.getItem(HIDDEN_STORAGE_KEY);
        if (!raw) return;
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return;
        for (var i = 0; i < arr.length; i++) {
          if (typeof arr[i] === "string" && arr[i]) {
            hiddenSessionIds[arr[i]] = true;
          }
        }
      } catch (_err) {}
    }

    function saveHiddenSessionIds() {
      try {
        if (typeof sessionStorage === "undefined") return;
        sessionStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify(Object.keys(hiddenSessionIds)));
      } catch (_err) {}
    }

    function getHiddenSessionIds() {
      return Object.keys(hiddenSessionIds);
    }

    function syncHiddenRowsStyle() {
      if (typeof document === "undefined") return;
      var ids = Object.keys(hiddenSessionIds);
      var style = document.getElementById(HIDDEN_STYLE_ID);
      if (ids.length === 0) {
        if (style) style.textContent = "";
        return;
      }
      if (!style) {
        style = document.createElement("style");
        style.id = HIDDEN_STYLE_ID;
        document.head.appendChild(style);
      }
      var rules = [];
      for (var i = 0; i < ids.length; i++) {
        rules.push('[data-row-key="session:' + escapeAttrValue(ids[i]) + '"]{display:none!important;}');
      }
      style.textContent = rules.join("\n");
    }

    function removeHiddenRowsStyle() {
      if (typeof document === "undefined") return;
      var style = document.getElementById(HIDDEN_STYLE_ID);
      if (style && style.parentNode && typeof style.parentNode.removeChild === "function") {
        style.parentNode.removeChild(style);
      } else if (style) {
        style.textContent = "";
      }
    }

    function markSessionHidden(sessionIds) {
      var list = Array.isArray(sessionIds) ? sessionIds : [sessionIds];
      var changed = false;
      for (var i = 0; i < list.length; i++) {
        var id = typeof list[i] === "string" ? list[i].trim() : "";
        if (id && !hiddenSessionIds[id]) {
          hiddenSessionIds[id] = true;
          changed = true;
        }
      }
      if (changed) {
        saveHiddenSessionIds();
        syncHiddenRowsStyle();
      }
    }

    var SCOPED_CSS = [
      ".dsd-root{--dsd-bg:#0d0e11;--dsd-surface:#131418;--dsd-card:#181a20;--dsd-line:rgba(255,255,255,.08);--dsd-line-strong:rgba(255,255,255,.15);--dsd-hover:rgba(255,255,255,.05);--dsd-text:#f3f4f6;--dsd-sec:#9ca3af;--dsd-muted:#6b7280;--dsd-ok:#10b981;--dsd-warn:#f59e0b;--dsd-danger:#ef4444;color-scheme:dark;min-height:100%;background:var(--dsd-bg);color:var(--dsd-text);font:400 14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;overflow-y:auto;}",
      ".dsd-root,.dsd-root *,.dsd-root *::before,.dsd-root *::after{box-sizing:border-box;}",
      ".dsd-shell{max-width:1100px;margin:0 auto;padding:24px 28px 40px;display:grid;gap:18px;}",
      ".dsd-header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding-bottom:16px;border-bottom:1px solid var(--dsd-line);}",
      ".dsd-title{margin:0;font-size:21px;font-weight:650;letter-spacing:-.01em;color:var(--dsd-text);}",
      ".dsd-sub{font-size:12px;color:var(--dsd-muted);margin-top:3px;}",
      ".dsd-actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;}",
      ".dsd-btn{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:6px 13px;border-radius:8px;border:1px solid var(--dsd-line);background:var(--dsd-card);color:var(--dsd-text);font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;}",
      ".dsd-btn:hover:not(:disabled){border-color:var(--dsd-line-strong);background:#1f2229;}",
      ".dsd-btn:disabled{opacity:.5;cursor:not-allowed;}",
      ".dsd-btn.danger{background:rgba(239,68,68,.14);color:#f87171;border-color:rgba(239,68,68,.35);}",
      ".dsd-btn.danger:hover:not(:disabled){background:rgba(239,68,68,.24);border-color:rgba(239,68,68,.55);}",
      ".dsd-btn.sm{min-height:28px;padding:4px 10px;font-size:12px;}",
      ".dsd-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;}",
      ".dsd-card{background:var(--dsd-card);border:1px solid var(--dsd-line);border-radius:12px;padding:16px 18px;}",
      ".dsd-stat-label{font-size:12.5px;color:var(--dsd-sec);}",
      ".dsd-stat-val{font-size:26px;font-weight:700;color:var(--dsd-text);margin-top:6px;font-variant-numeric:tabular-nums;}",
      ".dsd-stat-sub{font-size:11.5px;color:var(--dsd-muted);margin-top:4px;}",
      ".dsd-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;}",
      ".dsd-seg{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--dsd-line);border-radius:8px;background:var(--dsd-surface);}",
      ".dsd-seg-btn{border:1px solid transparent;background:transparent;color:var(--dsd-sec);padding:5px 12px;border-radius:6px;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;}",
      ".dsd-seg-btn:hover{background:var(--dsd-hover);color:var(--dsd-text);}",
      ".dsd-seg-btn.active{background:var(--dsd-card);border-color:var(--dsd-line-strong);color:var(--dsd-text);font-weight:650;}",
      ".dsd-banner{padding:10px 14px;border-radius:9px;font-size:12.5px;border:1px solid var(--dsd-line);background:var(--dsd-surface);color:var(--dsd-sec);}",
      ".dsd-banner.ok{border-color:rgba(16,185,129,.35);background:rgba(16,185,129,.1);color:#34d399;}",
      ".dsd-banner.bad{border-color:rgba(239,68,68,.35);background:rgba(239,68,68,.1);color:#f87171;}",
      ".dsd-table-wrap{overflow-x:auto;}",
      ".dsd-table{width:100%;border-collapse:collapse;font-size:13px;}",
      ".dsd-table th{text-align:left;font-weight:600;color:var(--dsd-muted);font-size:12px;padding:8px 10px;border-bottom:1px solid var(--dsd-line);white-space:nowrap;}",
      ".dsd-table td{padding:10px;border-bottom:1px solid var(--dsd-line);vertical-align:middle;color:var(--dsd-text);}",
      ".dsd-table tr:last-child td{border-bottom:none;}",
      ".dsd-name{font-weight:550;max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dsd-id{font-size:11px;color:var(--dsd-muted);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;margin-top:2px;}",
      ".dsd-pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11.5px;border:1px solid var(--dsd-line);background:var(--dsd-surface);color:var(--dsd-sec);white-space:nowrap;}",
      ".dsd-pill.archived{color:#fbbf24;border-color:rgba(245,158,11,.35);background:rgba(245,158,11,.1);}",
      ".dsd-pill.active{color:#34d399;border-color:rgba(16,185,129,.35);background:rgba(16,185,129,.1);}",
      ".dsd-empty{text-align:center;padding:34px 16px;color:var(--dsd-muted);font-size:13px;}",
      ".dsd-backdrop{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:20px;}",
      ".dsd-modal{width:100%;max-width:440px;background:#181a20;color:#f3f4f6;border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:20px 22px;box-shadow:0 24px 60px rgba(0,0,0,.55);font:400 14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;}",
      ".dsd-modal-title{margin:0 0 10px;font-size:16.5px;font-weight:650;color:#f3f4f6;}",
      ".dsd-modal-desc{margin:0 0 16px;font-size:13px;color:#cbd5e1;line-height:1.55;word-break:break-word;}",
      ".dsd-modal-warn{margin:0 0 18px;padding:9px 12px;border-radius:8px;background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.28);color:#fca5a5;font-size:12px;}",
      ".dsd-modal-foot{display:flex;justify-content:flex-end;gap:10px;}",
      "@media(max-width:780px){.dsd-stats{grid-template-columns:1fr;}}",
    ].join("\n");

    function injectStyles() {
      if (typeof document === "undefined") return;
      if (document.getElementById(STYLE_ID)) return;
      var style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = SCOPED_CSS;
      document.head.appendChild(style);
    }

    function formatBytes(bytes) {
      var n = Number(bytes) || 0;
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
      if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + " MB";
      return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    }

    function formatTime(ms) {
      var n = Number(ms) || 0;
      if (!n) return "-";
      try {
        var d = new Date(n);
        var pad = function (v) { return v < 10 ? "0" + v : String(v); };
        return (
          d.getFullYear() + "-" +
          pad(d.getMonth() + 1) + "-" +
          pad(d.getDate()) + " " +
          pad(d.getHours()) + ":" +
          pad(d.getMinutes())
        );
      } catch (_err) {
        return "-";
      }
    }

    // 跨组件共享的轻量事件总线（连接右键菜单、确认弹窗与清理台）
    var currentConfirm = null;
    var confirmListeners = [];
    var refreshListeners = [];
    var hostContext = null;
    var contextMenusSvc = null;
    var workspacesSvc = null;
    var sessionsSvc = null;

    function bindOptional(ctx, serviceName, onReady) {
      var mountOn = function (targetCtx, svc) {
        if (!svc) return;
        if (targetCtx && typeof targetCtx.effect === "function") {
          targetCtx.effect(function () {
            return onReady(svc);
          }, "dsh-session-deleter:" + serviceName);
          return;
        }
        var fallbackCleanup = onReady(svc);
        if (ctx && typeof ctx.effect === "function" && typeof fallbackCleanup === "function") {
          ctx.effect(function () { return fallbackCleanup; }, "dsh-session-deleter:" + serviceName);
        }
      };

      var direct = ctx && typeof ctx.get === "function" ? ctx.get(serviceName) : null;
      if (direct) {
        mountOn(ctx, direct);
        return;
      }
      if (ctx && typeof ctx.inject === "function") {
        var fiberDispose = ctx.inject([serviceName], function (subCtx) {
          var svc = subCtx && typeof subCtx.get === "function" ? subCtx.get(serviceName) : null;
          mountOn(subCtx, svc);
        });
        if (ctx && typeof ctx.effect === "function" && typeof fiberDispose === "function") {
          ctx.effect(function () { return fiberDispose; }, "dsh-session-deleter:inject:" + serviceName);
        }
      }
    }

    function refreshHostSessions() {
      try {
        var sess = sessionsSvc || (hostContext && typeof hostContext.get === "function" ? hostContext.get("sessions") : null);
        if (sess && typeof sess.refresh === "function") {
          return Promise.resolve(sess.refresh()).catch(function () {});
        }
      } catch (_err) {}
      return Promise.resolve();
    }

    function emitConfirm(next) {
      currentConfirm = next;
      for (var i = 0; i < confirmListeners.length; i++) {
        try { confirmListeners[i](currentConfirm); } catch (_err) {}
      }
    }

    function emitRefresh() {
      for (var i = 0; i < refreshListeners.length; i++) {
        try { refreshListeners[i](); } catch (_err) {}
      }
    }

    function subscribeConfirm(fn) {
      confirmListeners.push(fn);
      return function () {
        confirmListeners = confirmListeners.filter(function (item) { return item !== fn; });
      };
    }

    function subscribeRefresh(fn) {
      refreshListeners.push(fn);
      return function () {
        refreshListeners = refreshListeners.filter(function (item) { return item !== fn; });
      };
    }

    function requestDeleteSingle(sessionId, displayTitle) {
      emitConfirm({
        kind: "single",
        sessionId: sessionId,
        title: displayTitle || sessionId,
      });
    }

    function requestDeleteArchived(count, sizeBytes) {
      apiFetch("/sessions/delete-archived/preview", { method: "POST" })
        .then(function (res) {
          return res.json().then(function (data) {
            if (!res.ok || data.ok === false) {
              throw new Error(data.error || data.message || ("HTTP " + res.status));
            }
            emitConfirm({
              kind: "archived",
              count: typeof data.count === "number" ? data.count : (count || 0),
              sizeBytes: typeof data.totalBytes === "number" ? data.totalBytes : (sizeBytes || 0),
              confirmToken: data.confirmToken || "",
              expiresAt: data.expiresAt || 0,
              sessionIds: Array.isArray(data.sessionIds) ? data.sessionIds : [],
            });
          });
        })
        .catch(function (err) {
          notifyHost("生成批量删除预览失败：" + (err && err.message ? err.message : String(err)), false);
        });
    }

    function notifyHost(text, success) {
      try {
        var cm = contextMenusSvc || (hostContext && typeof hostContext.get === "function" ? hostContext.get("contextMenus") : null);
        if (cm && typeof cm.notify === "function") {
          cm.notify(text, Boolean(success));
        }
      } catch (_err) {}
    }

    function executeDeleteSingle(sessionId, title) {
      var archivePromise = Promise.resolve();
      try {
        var ws = workspacesSvc || (hostContext && typeof hostContext.get === "function" ? hostContext.get("workspaces") : null);
        if (ws && typeof ws.archiveSession === "function") {
          archivePromise = Promise.resolve(
            ws.archiveSession(sessionId, { stopActivity: true })
          ).catch(function () {
            // 若会话已归档或不在侧边栏，继续删除本地文件
          });
        }
      } catch (_err) {}

      return archivePromise.then(function () {
        return apiFetch("/sessions/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: sessionId }),
        });
      }).then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok || data.ok === false) {
            throw new Error(data.error || data.message || ("HTTP " + res.status));
          }
          markSessionHidden([sessionId]);
          return refreshHostSessions().then(function () {
            notifyHost("已彻底删除会话「" + (title || sessionId) + "」（释放 " + formatBytes(data.freedBytes) + "）", true);
            emitRefresh();
            return data;
          });
        });
      }).catch(function (err) {
        var msg = "删除会话失败：" + (err && err.message ? err.message : String(err));
        notifyHost(msg, false);
        throw new Error(msg);
      });
    }

    function executeDeleteArchived(confirmToken) {
      var tokenPromise = confirmToken
        ? Promise.resolve(confirmToken)
        : apiFetch("/sessions/delete-archived/preview", { method: "POST" })
            .then(function (res) {
              return res.json().then(function (preview) {
                if (!res.ok || preview.ok === false || !preview.confirmToken) {
                  throw new Error(preview.error || preview.message || ("HTTP " + res.status));
                }
                return preview.confirmToken;
              });
            });

      return tokenPromise.then(function (token) {
        return apiFetch("/sessions/delete-archived", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirmToken: token }),
        });
      }).then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok || data.ok === false) {
            throw new Error(data.error || data.message || ("HTTP " + res.status));
          }
          if (Array.isArray(data.deletedSessionIds) && data.deletedSessionIds.length > 0) {
            markSessionHidden(data.deletedSessionIds);
          }
          return refreshHostSessions().then(function () {
            var text = "已清空 " + data.deletedCount + " 个已归档会话（释放 " + formatBytes(data.freedBytes) + "）";
            if (data.failedCount > 0) {
              text += "，另有 " + data.failedCount + " 个删除失败";
            }
            notifyHost(text, data.failedCount === 0);
            emitRefresh();
            return data;
          });
        });
      }).catch(function (err) {
        var msg = "清空已归档会话失败：" + (err && err.message ? err.message : String(err));
        notifyHost(msg, false);
        throw new Error(msg);
      });
    }

    function TrashIcon(props) {
      var size = (props && props.size) || 14;
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.9,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M3 6h18" }),
        h("path", { d: "M8 6V4h8v2" }),
        h("path", { d: "M19 6l-1 14H6L5 6" }),
        h("path", { d: "M10 11v6" }),
        h("path", { d: "M14 11v6" })
      );
    }

    function DeleterNavIcon() {
      return h(TrashIcon, { size: 16 });
    }

    function ConfirmOverlay() {
      var reqState = useState(currentConfirm);
      var req = reqState[0];
      var setReq = reqState[1];

      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];

      var errState = useState("");
      var errText = errState[0];
      var setErrText = errState[1];

      useEffect(function () {
        injectStyles();
        return subscribeConfirm(function (next) {
          setReq(next);
          setErrText("");
          setBusy(false);
        });
      }, []);

      if (!req) return null;

      var onCancel = function () {
        if (busy) return;
        emitConfirm(null);
      };

      var onConfirm = function () {
        if (busy) return;
        setBusy(true);
        setErrText("");
        var task = req.kind === "single"
          ? executeDeleteSingle(req.sessionId, req.title)
          : executeDeleteArchived(req.confirmToken);

        task.then(function () {
          setBusy(false);
          emitConfirm(null);
        }).catch(function (err) {
          setBusy(false);
          setErrText(err && err.message ? err.message : String(err));
        });
      };

      var isSingle = req.kind === "single";
      return h(
        "div",
        {
          className: "dsd-backdrop",
          role: "dialog",
          "aria-modal": "true",
          "aria-label": isSingle ? "彻底删除会话" : "清空全部已归档会话",
          onClick: onCancel,
        },
        h(
          "div",
          {
            className: "dsd-modal",
            onClick: function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); },
          },
          h("h3", { className: "dsd-modal-title" }, isSingle ? "彻底删除会话？" : "清空全部已归档会话？"),
          h(
            "p",
            { className: "dsd-modal-desc" },
            isSingle
              ? "确定永久删除会话「" + req.title + "」（" + req.sessionId + "）吗？若该会话仍在运行任务，将先停止任务并从侧边栏移除。"
              : "确定永久删除全部 " + req.count + " 个已归档会话吗？预计可释放约 " + formatBytes(req.sizeBytes) + " 磁盘空间。"
          ),
          h(
            "div",
            { className: "dsd-modal-warn" },
            "此操作会直接删除本地聊天记录与缓存文件，删除后无法恢复。" + EVO_COPY_NOTE
          ),
          errText ? h("div", { className: "dsd-banner bad", style: { marginBottom: "12px" } }, errText) : null,
          h(
            "div",
            { className: "dsd-modal-foot" },
            h("button", { type: "button", className: "dsd-btn", disabled: busy, onClick: onCancel }, "取消"),
            h(
              "button",
              { type: "button", className: "dsd-btn danger", disabled: busy, onClick: onConfirm },
              busy ? "正在删除…" : (isSingle ? "确认彻底删除" : "确认清空已归档")
            )
          )
        )
      );
    }

    function CleanupWorkbench() {
      var dataState = useState(null);
      var data = dataState[0];
      var setData = dataState[1];

      var loadingState = useState(true);
      var loading = loadingState[0];
      var setLoading = loadingState[1];

      var errState = useState("");
      var errText = errState[0];
      var setErrText = errState[1];

      var filterState = useState("all");
      var filter = filterState[0];
      var setFilter = filterState[1];

      var msgState = useState("");
      var statusMsg = msgState[0];
      var setStatusMsg = msgState[1];

      var loadSessions = useCallback(function () {
        setLoading(true);
        setErrText("");
        apiFetch("/sessions")
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (json) {
            setData(json);
            setLoading(false);
          })
          .catch(function (err) {
            setErrText("未连接到同源会话清理接口（" + API_BASE + "）：" + (err && err.message ? err.message : String(err)));
            setLoading(false);
          });
      }, []);

      useEffect(function () {
        injectStyles();
        loadSessions();
        return subscribeRefresh(function () {
          setStatusMsg("列表已刷新");
          loadSessions();
        });
      }, [loadSessions]);

      var summary = (data && data.summary) || {
        totalCount: 0,
        archivedCount: 0,
        activeCount: 0,
        totalSizeBytes: 0,
        archivedSizeBytes: 0,
      };
      var sessions = (data && data.sessions) || [];
      var visible = sessions.filter(function (s) {
        if (filter === "archived") return s.archived;
        if (filter === "active") return !s.archived;
        return true;
      });

      return h(
        "div",
        { className: "dsd-root" },
        h(
          "div",
          { className: "dsd-shell" },
          h(
            "header",
            { className: "dsd-header" },
            h(
              "div",
              null,
              h("h1", { className: "dsd-title" }, "会话清理"),
              h("div", { className: "dsd-sub" }, "彻底删除 DSH 本地会话记录与缓存 · 也可在左侧任意会话上右键选择「彻底删除会话」")
            ),
            h(
              "div",
              { className: "dsd-actions" },
              h("button", { type: "button", className: "dsd-btn", onClick: loadSessions, disabled: loading }, "刷新"),
              h(
                "button",
                {
                  type: "button",
                  className: "dsd-btn danger",
                  disabled: loading || summary.archivedCount === 0,
                  onClick: function () {
                    requestDeleteArchived(summary.archivedCount, summary.archivedSizeBytes);
                  },
                },
                "一键清空全部已归档会话"
              )
            )
          ),
          errText ? h("div", { className: "dsd-banner bad" }, errText) : null,
          statusMsg && !errText ? h("div", { className: "dsd-banner ok" }, statusMsg) : null,
          h(
            "section",
            { className: "dsd-stats" },
            h(
              "div",
              { className: "dsd-card" },
              h("div", { className: "dsd-stat-label" }, "全部会话"),
              h("div", { className: "dsd-stat-val" }, String(summary.totalCount)),
              h("div", { className: "dsd-stat-sub" }, "总占用 " + formatBytes(summary.totalSizeBytes))
            ),
            h(
              "div",
              { className: "dsd-card" },
              h("div", { className: "dsd-stat-label" }, "已归档（可安全清理）"),
              h("div", { className: "dsd-stat-val" }, String(summary.archivedCount)),
              h("div", { className: "dsd-stat-sub" }, "预计释放 " + formatBytes(summary.archivedSizeBytes))
            ),
            h(
              "div",
              { className: "dsd-card" },
              h("div", { className: "dsd-stat-label" }, "活跃会话"),
              h("div", { className: "dsd-stat-val" }, String(summary.activeCount)),
              h("div", { className: "dsd-stat-sub" }, "删除前会自动停止任务并隐藏")
            )
          ),
          h(
            "section",
            { className: "dsd-card" },
            h(
              "div",
              { className: "dsd-toolbar" },
              h(
                "div",
                { className: "dsd-seg" },
                [
                  { id: "all", label: "全部 (" + summary.totalCount + ")" },
                  { id: "archived", label: "仅已归档 (" + summary.archivedCount + ")" },
                  { id: "active", label: "仅活跃 (" + summary.activeCount + ")" },
                ].map(function (tab) {
                  return h(
                    "button",
                    {
                      key: tab.id,
                      type: "button",
                      className: "dsd-seg-btn" + (filter === tab.id ? " active" : ""),
                      onClick: function () { setFilter(tab.id); },
                    },
                    tab.label
                  );
                })
              )
            ),
            loading && !data
              ? h("div", { className: "dsd-empty" }, "正在读取本地会话列表…")
              : visible.length === 0
                ? h("div", { className: "dsd-empty" }, "当前筛选下没有会话。")
                : h(
                    "div",
                    { className: "dsd-table-wrap" },
                    h(
                      "table",
                      { className: "dsd-table" },
                      h(
                        "thead",
                        null,
                        h(
                          "tr",
                          null,
                          h("th", null, "会话名称"),
                          h("th", null, "工作区"),
                          h("th", null, "状态"),
                          h("th", null, "占用空间"),
                          h("th", null, "更新时间"),
                          h("th", null, "操作")
                        )
                      ),
                      h(
                        "tbody",
                        null,
                        visible.map(function (s) {
                          return h(
                            "tr",
                            { key: s.sessionId },
                            h(
                              "td",
                              null,
                              h("div", { className: "dsd-name", title: s.title }, s.title),
                              h("div", { className: "dsd-id" }, s.sessionId)
                            ),
                            h("td", null, s.workspaceTitle || "未分组"),
                            h(
                              "td",
                              null,
                              h(
                                "span",
                                { className: "dsd-pill " + (s.archived ? "archived" : "active") },
                                s.archived ? "已归档" : "活跃"
                              )
                            ),
                            h("td", null, formatBytes(s.sizeBytes)),
                            h("td", null, formatTime(s.updatedAt)),
                            h(
                              "td",
                              null,
                              h(
                                "button",
                                {
                                  type: "button",
                                  className: "dsd-btn danger sm",
                                  onClick: function () {
                                    requestDeleteSingle(s.sessionId, s.title);
                                  },
                                },
                                "彻底删除"
                              )
                            )
                          );
                        })
                      )
                    )
                  )
          )
        )
      );
    }

    var inject = ["slots"];

    function apply(ctx) {
      hostContext = ctx;
      loadHiddenSessionIds();
      syncHiddenRowsStyle();
      if (typeof ctx.effect === "function") {
        ctx.effect(function () {
          return function () {
            removeHiddenRowsStyle();
          };
        }, "dsh-session-deleter:hidden-rows-style");
      }
      var slots = ctx.get("slots");
      if (!slots) return;

      // 1. 注册右键菜单垃圾桶图标
      slots.inject("contextMenu.icon", function () {
        return slots.register(
          {
            name: "contextMenu.icon",
            key: "dsh-session-deleter.trash",
          },
          TrashIcon
        );
      });

      // 2. 注册全局二次确认弹窗
      slots.inject("shell.overlay", function () {
        return slots.register(
          {
            name: "shell.overlay",
            id: "dsh-session-deleter-confirm",
          },
          ConfirmOverlay
        );
      });

      // 3. 注册左侧导航栏「会话清理」入口与主工作区页面
      slots.inject("sidebar.panellist", function () {
        return slots.register(
          {
            name: "sidebar.panellist",
            id: "dsh-session-deleter",
            order: 26,
            label: "会话清理",
          },
          DeleterNavIcon
        );
      });

      slots.inject("main", function () {
        return slots.register(
          {
            name: "main",
            key: "dsh-session-deleter",
          },
          CleanupWorkbench
        );
      });

      // 4. 插件设置页复用同一工作台
      slots.inject("plugins.bundle.config", function () {
        return slots.register(
          {
            name: "plugins.bundle.config",
            key: "dsh-session-deleter",
          },
          CleanupWorkbench
        );
      });

      // 5. 动态绑定可选服务（不写入强制 inject，确保低版本或沙箱不挂起）
      bindOptional(ctx, "workspaces", function (ws) {
        workspacesSvc = ws;
        return function () {
          if (workspacesSvc === ws) workspacesSvc = null;
        };
      });

      bindOptional(ctx, "sessions", function (sess) {
        sessionsSvc = sess;
        return function () {
          if (sessionsSvc === sess) sessionsSvc = null;
        };
      });

      bindOptional(ctx, "contextMenus", function (cm) {
        contextMenusSvc = cm;
        if (typeof window !== "undefined" && typeof window.__DSH_SESSION_DELETER_DISPOSE_MENU__ === "function") {
          try {
            window.__DSH_SESSION_DELETER_DISPOSE_MENU__();
          } catch (_err) {}
          window.__DSH_SESSION_DELETER_DISPOSE_MENU__ = null;
        }
        var disposeMenu = null;
        if (cm && typeof cm.register === "function") {
          try {
            disposeMenu = cm.register({
              id: "dsh-session-deleter.delete",
              target: "session",
              order: 700,
              resolve: function (target) {
                return [
                  {
                    id: "delete-session",
                    label: "彻底删除会话",
                    danger: true,
                    afterContent: true,
                    icon: { key: "dsh-session-deleter.trash" },
                    run: function () {
                      requestDeleteSingle(target.sessionId, target.displayTitle);
                    },
                  },
                ];
              },
            });
          } catch (regErr) {
            var msg = regErr && regErr.message ? regErr.message : String(regErr);
            if (msg.indexOf("Duplicate menu contribution") === -1) {
              throw regErr;
            }
          }
        }
        var cleanup = function () {
          if (contextMenusSvc === cm) contextMenusSvc = null;
          if (typeof window !== "undefined" && window.__DSH_SESSION_DELETER_DISPOSE_MENU__ === cleanup) {
            window.__DSH_SESSION_DELETER_DISPOSE_MENU__ = null;
          }
          if (typeof disposeMenu === "function") {
            var fn = disposeMenu;
            disposeMenu = null;
            fn();
          }
        };
        if (typeof window !== "undefined" && typeof disposeMenu === "function") {
          window.__DSH_SESSION_DELETER_DISPOSE_MENU__ = cleanup;
        }
        return cleanup;
      });
    }

    exports.TrashIcon = TrashIcon;
    exports.DeleterNavIcon = DeleterNavIcon;
    exports.ConfirmOverlay = ConfirmOverlay;
    exports.CleanupWorkbench = CleanupWorkbench;
    exports.executeDeleteSingle = executeDeleteSingle;
    exports.executeDeleteArchived = executeDeleteArchived;
    exports.getHiddenSessionIds = getHiddenSessionIds;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
});
