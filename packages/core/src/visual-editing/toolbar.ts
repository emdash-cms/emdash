import { escapeHtml } from "../api/escape.js";
import { VISUAL_ACTION_TOKEN_INVALID } from "./action-token.js";

/**
 * EmDash Visual Editing Toolbar
 *
 * A floating pill injected via middleware for authenticated editors.
 * Renders as a plain HTML string with a stylesheet and a <script> tag.
 * No dependencies — works on any page with a </body> tag.
 */

interface ToolbarConfig {
	editMode: boolean;
	isPreview: boolean;
	actionToken?: string;
	labels: ToolbarLabels;
	/** Hide the pill but keep inline editing, for pages that show their own bar. */
	hidden?: boolean;
}

/**
 * A label with a count in it: its text for each plural category of `locale`,
 * or for an exact count such as `=0`, with `{count}` where the number goes.
 */
export interface ToolbarCountLabel {
	locale: string;
	forms: Record<string, string>;
}

export interface ToolbarLabels {
	publish: string;
	publishing: string;
	sessionExpired: string;
	refreshPage: string;
	publishFailed: string;
	editMode: string;
	openInAdmin: string;
	hideToolbar: string;
	draft: string;
	published: string;
	unpublishedChanges: string;
	unsaved: string;
	saving: string;
	saved: string;
	saveFailed: string;
	image: string;
	noImageSelected: string;
	altText: string;
	altTextPlaceholder: string;
	replaceImage: string;
	uploadImage: string;
	removeImage: string;
	mediaLibrary: string;
	back: string;
	loading: string;
	noImagesFound: string;
	mediaLoadFailed: string;
	uploadingFile: string;
	commentOnEntry: string;
	commentOnField: string;
	commentsOnEntryCount: string;
	commentsOnFieldCount: string;
	commentsOnEntry: string;
	commentsOnField: string;
	noOpenComments: string;
	newComment: string;
	comment: string;
	writeReply: string;
	reply: string;
	resolve: string;
	close: string;
	commentDeleted: string;
	deletedUser: string;
	unknownUser: string;
	unnamedUser: string;
	onField: string;
	onBlock: string;
	commentsLoadFailed: string;
	commentActionFailed: string;
	showMoreReplies: ToolbarCountLabel;
	commentOnSelection: string;
	selectionTooLong: string;
	selectionOneParagraph: string;
	selectionUnsupported: string;
	selectionUnkeyed: string;
}

export const TOOLBAR_STYLE = `
  .emdash-img-upload-label {
    cursor: pointer;
  }

  #emdash-toolbar {
    position: fixed;
    bottom: 16px;
    left: 50%;
    transform: translateX(-50%);
    width: max-content;
    max-width: calc(100% - 32px);
    z-index: 999999;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    line-height: 1;
    -webkit-font-smoothing: antialiased;
  }

  .emdash-tb-inner {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 10px;
    padding: 8px 16px;
    background: #1a1a1a;
    color: #e0e0e0;
    border-radius: 999px;
    box-shadow: 0 4px 24px rgba(0,0,0,0.3), 0 0 0 1px rgba(255,255,255,0.08);
    white-space: nowrap;
    user-select: none;
  }

  @media (max-width: 639px) {
    .emdash-tb-inner {
      border-radius: 12px;
    }
  }

  .emdash-tb-logo {
    font-weight: 600;
    font-size: 12px;
    letter-spacing: 0.02em;
    color: #fff;
    opacity: 0.7;
  }

  .emdash-tb-divider {
    width: 1px;
    height: 16px;
    background: rgba(255,255,255,0.15);
  }

  /* Toggle switch */
  .emdash-tb-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }

  .emdash-tb-toggle input {
    position: absolute;
    opacity: 0;
    width: 0;
    height: 0;
  }

  .emdash-tb-toggle-track {
    position: relative;
    width: 32px;
    height: 18px;
    background: #444;
    border-radius: 9px;
    transition: background 0.2s;
  }

  .emdash-tb-toggle input:checked + .emdash-tb-toggle-track {
    background: #3b82f6;
  }

  .emdash-tb-toggle-thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    background: #fff;
    border-radius: 50%;
    transition: transform 0.2s;
  }

  .emdash-tb-toggle input:checked + .emdash-tb-toggle-track .emdash-tb-toggle-thumb {
    transform: translateX(14px);
  }

  .emdash-tb-toggle-label {
    font-size: 12px;
    color: #aaa;
  }

  .emdash-tb-toggle input:checked ~ .emdash-tb-toggle-label {
    color: #fff;
  }

  /* Status area — flex for multiple badges */
  .emdash-tb-status {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  /* Badges */
  .emdash-tb-badge {
    display: inline-flex;
    align-items: center;
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    text-transform: uppercase;
  }

  .emdash-tb-badge--preview {
    background: rgba(139,92,246,0.2);
    color: #a78bfa;
  }

  .emdash-tb-badge--draft {
    background: rgba(245,158,11,0.2);
    color: #fbbf24;
  }

  .emdash-tb-badge--published {
    background: rgba(34,197,94,0.2);
    color: #4ade80;
  }

  .emdash-tb-badge--pending {
    background: rgba(59,130,246,0.2);
    color: #60a5fa;
  }

  .emdash-tb-badge--unsaved {
    background: rgba(245,158,11,0.2);
    color: #fbbf24;
  }

  .emdash-tb-badge--saving {
    background: rgba(148,163,184,0.2);
    color: #94a3b8;
  }

  .emdash-tb-badge--saved {
    background: rgba(34,197,94,0.2);
    color: #4ade80;
    transition: opacity 0.3s;
  }

  .emdash-tb-badge--error {
    background: rgba(239,68,68,0.2);
    color: #f87171;
  }

  /* Admin link */
  .emdash-tb-admin {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #888;
    text-decoration: none;
    padding: 2px;
    border-radius: 4px;
    transition: color 0.15s;
  }

  .emdash-tb-admin:hover {
    color: #fff;
  }

  /* Publish button */
  .emdash-tb-publish {
    padding: 4px 12px;
    background: #3b82f6;
    color: #fff;
    border: none;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s;
    font-family: inherit;
  }

  .emdash-tb-publish:hover {
    background: #2563eb;
  }

  .emdash-tb-publish:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* Dismiss button */
  .emdash-tb-dismiss {
    background: none;
    border: none;
    color: #666;
    cursor: pointer;
    font-size: 16px;
    line-height: 1;
    padding: 0 2px;
    font-family: inherit;
    transition: color 0.15s;
  }

  .emdash-tb-dismiss:hover {
    color: #fff;
  }

  /* Edit mode: editable hover styles — uses :has() to check toolbar state */
  body:has(#emdash-toolbar[data-edit-mode="true"]) [data-emdash-ref] {
    transition: box-shadow 0.15s, background-color 0.15s;
  }

  body:has(#emdash-toolbar[data-edit-mode="true"]) [data-emdash-ref]:hover {
    box-shadow: 0 0 0 2px rgba(59,130,246,0.5);
    border-radius: 4px;
    background-color: rgba(59,130,246,0.04);
    cursor: text;
  }

  /* Active editing state — override hover pencil cursor */
  [data-emdash-editing] {
    box-shadow: 0 0 0 2px #3b82f6 !important;
    border-radius: 4px !important;
    background-color: rgba(59,130,246,0.04) !important;
    cursor: text !important;
  }

  /* Suppress browser focus ring on contenteditable and tiptap editor */
  [data-emdash-editing]:focus,
  [data-emdash-ref] .tiptap:focus,
  [data-emdash-ref] .ProseMirror:focus {
    outline: none !important;
  }

  /* Image editor popover */
  .emdash-img-popover {
    position: fixed;
    z-index: 1000000;
    background: #1a1a1a;
    border-radius: 12px;
    box-shadow: 0 8px 32px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.08);
    color: #e0e0e0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    width: 320px;
    overflow: hidden;
    animation: emdash-img-fadein 0.15s ease-out;
  }

  @keyframes emdash-img-fadein {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }

  .emdash-img-popover-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid rgba(255,255,255,0.08);
  }

  .emdash-img-popover-title {
    font-weight: 600;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #999;
  }

  .emdash-img-popover-close {
    background: none;
    border: none;
    color: #666;
    cursor: pointer;
    padding: 2px;
    line-height: 1;
    font-size: 16px;
    border-radius: 4px;
    transition: color 0.15s;
  }

  .emdash-img-popover-close:hover {
    color: #fff;
  }

  .emdash-img-popover-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .emdash-img-preview {
    width: 100%;
    max-height: 160px;
    object-fit: contain;
    border-radius: 6px;
    background: #111;
  }

  .emdash-img-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 80px;
    border: 2px dashed rgba(255,255,255,0.15);
    border-radius: 6px;
    color: #666;
    font-size: 12px;
  }

  .emdash-img-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .emdash-img-field label {
    font-size: 11px;
    font-weight: 600;
    color: #888;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .emdash-img-field input[type="text"] {
    background: #111;
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 6px;
    color: #e0e0e0;
    padding: 6px 8px;
    font-size: 13px;
    font-family: inherit;
    outline: none;
    transition: border-color 0.15s;
  }

  .emdash-img-field input[type="text"]:focus {
    border-color: #3b82f6;
  }

  .emdash-img-actions {
    display: flex;
    gap: 6px;
  }

  .emdash-img-btn {
    flex: 1;
    padding: 6px 10px;
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 6px;
    background: #222;
    color: #e0e0e0;
    font-size: 12px;
    font-family: inherit;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
    text-align: center;
    white-space: nowrap;
  }

  .emdash-img-btn:hover {
    background: #333;
    border-color: rgba(255,255,255,0.2);
  }

  .emdash-img-btn--primary {
    background: #3b82f6;
    border-color: #3b82f6;
    color: #fff;
  }

  .emdash-img-btn--primary:hover {
    background: #2563eb;
    border-color: #2563eb;
  }

  .emdash-img-btn--danger {
    color: #f87171;
    border-color: rgba(248,113,113,0.3);
  }

  .emdash-img-btn--danger:hover {
    background: rgba(248,113,113,0.1);
    border-color: rgba(248,113,113,0.5);
  }

  /* Media browser within the popover */
  .emdash-img-browser {
    border-top: 1px solid rgba(255,255,255,0.08);
    padding: 12px;
  }

  .emdash-img-browser-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }

  .emdash-img-browser-title {
    font-size: 12px;
    font-weight: 600;
    color: #999;
  }

  .emdash-img-browser-back {
    background: none;
    border: none;
    color: #3b82f6;
    cursor: pointer;
    font-size: 12px;
    font-family: inherit;
    padding: 2px 4px;
  }

  .emdash-img-browser-back:hover {
    text-decoration: underline;
  }

  .emdash-img-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    max-height: 240px;
    overflow-y: auto;
  }

  .emdash-img-grid-item {
    aspect-ratio: 1;
    border-radius: 4px;
    overflow: hidden;
    cursor: pointer;
    border: 2px solid transparent;
    transition: border-color 0.15s;
    background: #111;
  }

  .emdash-img-grid-item:hover {
    border-color: rgba(59,130,246,0.5);
  }

  .emdash-img-grid-item--selected {
    border-color: #3b82f6;
  }

  .emdash-img-grid-item img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .emdash-img-loading {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 80px;
    color: #666;
    font-size: 12px;
  }

  .emdash-img-drop {
    border: 2px dashed #3b82f6;
    background: rgba(59,130,246,0.05);
  }

  .emdash-img-uploading {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 0;
    color: #999;
    font-size: 12px;
  }

  .emdash-img-popover-backdrop {
    position: fixed;
    inset: 0;
    z-index: 999999;
  }

  /* Editorial comments */
  .emdash-cm-layer {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    z-index: 999998;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .emdash-cm-trigger {
    position: absolute;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-width: 24px;
    height: 24px;
    padding: 0 6px;
    border: none;
    border-radius: 999px;
    /* The comment popover's dark surface, text and line. */
    background: oklch(20.5% 0 0);
    color: oklch(97% 0 0);
    box-shadow: 0 2px 8px rgba(0,0,0,0.3), 0 0 0 1px oklch(32% 0 0);
    font: 600 11px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s;
  }

  .emdash-cm-trigger[hidden] {
    display: none;
  }

  .emdash-cm-trigger--has-threads {
    background: #f59e0b;
    color: oklch(20.5% 0 0);
    box-shadow: 0 2px 8px rgba(0,0,0,0.3);
  }

  .emdash-cm-trigger--has-threads,
  .emdash-cm-trigger[data-active],
  .emdash-cm-trigger[data-focus-within],
  .emdash-cm-trigger[aria-expanded="true"],
  .emdash-cm-trigger:focus-visible {
    opacity: 1;
    pointer-events: auto;
  }

  /* The comment popover's focus ring, light or dark with the page. */
  .emdash-cm-trigger:focus-visible {
    outline: 2px solid light-dark(oklch(57.72% 0.2324 260), oklch(70.7% 0.165 254.624));
    outline-offset: 1px;
  }

  #emdash-toolbar .emdash-tb-hidden {
    display: none !important;
  }
`;

export const TOOLBAR_SCRIPT = `
(function() {
  var toolbar = document.getElementById("emdash-toolbar");
  var toggle = document.getElementById("emdash-edit-toggle");
  var statusEl = document.getElementById("emdash-tb-status");
  var saveStatusEl = document.getElementById("emdash-tb-save-status");
  var publishBtn = document.getElementById("emdash-tb-publish");
  if (!toolbar || !toggle || !statusEl || !publishBtn || !saveStatusEl) return;

  // Dismissed in this browser (localStorage flag, cleared on the next admin
  // visit). Remove the toolbar entirely instead of rendering it.
  try {
    if (localStorage.getItem("emdash-toolbar-dismissed")) {
      toolbar.remove();
      return;
    }
  } catch (e) {
    // localStorage unavailable — render normally
  }

  var isEditMode = toolbar.getAttribute("data-edit-mode") === "true";
  var visualActionToken = toolbar.getAttribute("data-action-token") || "";
  var visualActionTokenErrorCode = ${JSON.stringify(VISUAL_ACTION_TOKEN_INVALID)};
  var toolbarLabels = JSON.parse(toolbar.getAttribute("data-labels") || "{}");
  var visualActionRefreshTimer = null;

  function showVisualActionRecovery() {
    waitingForPublish = false;
    if (visualActionRefreshTimer !== null) clearTimeout(visualActionRefreshTimer);
    visualActionRefreshTimer = null;
    statusEl.innerHTML = badgeHtml("error", toolbarLabels.sessionExpired);
    publishBtn.disabled = true;
    publishBtn.textContent = toolbarLabels.refreshPage;
  }

  function showPublishError(message) {
    waitingForPublish = false;
    statusEl.textContent = message || toolbarLabels.publishFailed;
    publishBtn.disabled = false;
    publishBtn.textContent = toolbarLabels.publish;
  }

  function scheduleVisualActionTokenRefresh(delay) {
    if (visualActionRefreshTimer !== null) clearTimeout(visualActionRefreshTimer);
    visualActionRefreshTimer = setTimeout(function() {
      visualActionRefreshTimer = null;
      refreshVisualActionToken();
    }, delay);
  }

  function refreshVisualActionToken() {
    return ecFetch("/_emdash/api/visual-editing/action-token", {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-EmDash-Visual-Action": visualActionToken },
    })
    .then(function(res) {
      if (res.status === 401 || res.status === 403) {
        showVisualActionRecovery();
        return null;
      }
      if (!res.ok) throw new Error("Visual action token renewal failed");
      return res.json();
    })
    .then(function(body) {
      if (!body) return;
      if (!body.data || !body.data.token) throw new Error("Visual action token renewal returned no token");
      visualActionToken = body.data.token;
      scheduleVisualActionTokenRefresh(240000);
    })
    .catch(function(error) {
      console.error("Visual action token renewal failed:", error);
      scheduleVisualActionTokenRefresh(30000);
    });
  }

  if (visualActionToken) scheduleVisualActionTokenRefresh(240000);

  var dismissBtn = document.getElementById("emdash-tb-dismiss");
  if (dismissBtn) {
    dismissBtn.addEventListener("click", function() {
      try { localStorage.setItem("emdash-toolbar-dismissed", "1"); } catch (e) {}
      // Dismissing while edit mode is on would strand the user in edit mode
      // with no UI to leave it — clear the cookie too.
      if (isEditMode) {
        document.cookie = "emdash-edit-mode=;path=/;expires=Thu, 01 Jan 1970 00:00:00 GMT";
        toolbar.remove();
        location.replace(location.href);
        return;
      }
      toolbar.remove();
    });
  }

  // CSRF-protected fetch — adds X-EmDash-Request header to all API calls
  function ecFetch(url, init) {
    init = init || {};
    init.headers = Object.assign({ "X-EmDash-Request": "1" }, init.headers || {});
    return fetch(url, init);
  }

  // --- Save status tracking ---
  var saveState = "idle"; // idle | unsaved | saving | saved | error
  var saveHideTimer = null;
  var pendingSaves = [];
  var waitingForPublish = false;

  function trackSave(save) {
    var settled = save.then(untrack, untrack);
    function untrack() {
      pendingSaves = pendingSaves.filter(function(pending) { return pending !== settled; });
    }
    pendingSaves.push(settled);
  }

  function badgeHtml(kind, label) {
    return '<span class="emdash-tb-badge emdash-tb-badge--' + kind + '">' + escapeAttr(label) + '</span>';
  }

  function setSaveState(state) {
    saveState = state;
    clearTimeout(saveHideTimer);

    switch (state) {
      case "unsaved":
        saveStatusEl.innerHTML = badgeHtml("unsaved", toolbarLabels.unsaved);
        break;
      case "saving":
        saveStatusEl.innerHTML = badgeHtml("saving", toolbarLabels.saving);
        break;
      case "saved":
        saveStatusEl.innerHTML = badgeHtml("saved", toolbarLabels.saved);
        saveHideTimer = setTimeout(function() {
          saveStatusEl.innerHTML = "";
          saveState = "idle";
        }, 2000);
        break;
      case "error":
        saveStatusEl.innerHTML = badgeHtml("error", toolbarLabels.saveFailed);
        saveHideTimer = setTimeout(function() {
          saveStatusEl.innerHTML = "";
          saveState = "idle";
        }, 3000);
        break;
      default:
        saveStatusEl.innerHTML = "";
    }
  }

  // Listen for save events from inline editors (e.g. PT editor)
  document.addEventListener("emdash:save", function(e) {
    var detail = e.detail || {};
    if (detail.state) {
      setSaveState(detail.state);
    }
  });

  // The inline Portable Text editor sends its own save requests and reports
  // each one here, so publish() can wait for it.
  document.addEventListener("emdash:save-pending", function(e) {
    if (e.detail && e.detail.done) {
      trackSave(e.detail.done);
    }
  });

  document.addEventListener("emdash:content-changed", function(e) {
    var detail = e.detail || {};
    if (detail.collection && detail.id) {
      showUnpublishedChanges(detail.collection, detail.id);
    }
  });

  // --- Entry status ---
  var pendingEntries = new Map();

  function entryKey(collection, id) {
    return JSON.stringify([collection, id]);
  }

  function updateStatus() {
    if (!isEditMode) {
      statusEl.innerHTML = toolbar.getAttribute("data-preview") === "true"
        ? badgeHtml("preview", toolbarLabels.draft)
        : "";
      publishBtn.classList.add("emdash-tb-hidden");
      return;
    }

    var hasDraft = false;
    var hasPublished = false;
    var adminRef = null;
    document.querySelectorAll("[data-emdash-ref]").forEach(function(element) {
      try {
        var ref = JSON.parse(element.getAttribute("data-emdash-ref"));
        if (!ref || !ref.collection || !ref.id || !ref.status) return;
        if (!adminRef) adminRef = ref;
        if (ref.status === "draft" || (ref.status === "published" && ref.hasDraft)) {
          pendingEntries.set(entryKey(ref.collection, ref.id), ref);
        }
        if (ref.status === "draft") hasDraft = true;
        if (ref.status === "published") hasPublished = true;
      } catch (e) {
        // ignore parse errors
      }
    });

    var adminLink = document.getElementById("emdash-tb-admin");
    if (adminLink && adminRef) {
      adminLink.href = "/_emdash/admin/content/" + encodeURIComponent(adminRef.collection) + "/" + encodeURIComponent(adminRef.id);
      adminLink.target = adminWindowName(adminRef.collection, adminRef.id);
      adminLink.classList.remove("emdash-tb-hidden");
    }

    if (hasDraft) {
      statusEl.innerHTML = badgeHtml("draft", toolbarLabels.draft);
    } else if (pendingEntries.size) {
      statusEl.innerHTML = badgeHtml("pending", toolbarLabels.unpublishedChanges);
    } else if (hasPublished) {
      statusEl.innerHTML = badgeHtml("published", toolbarLabels.published);
    } else {
      statusEl.innerHTML = "";
    }
    publishBtn.classList.toggle("emdash-tb-hidden", !pendingEntries.size);
  }

  publishBtn.onclick = function() { publish(); };

  // Publish action
  function publish(failedEntries, publishError) {
    failedEntries = failedEntries || new Set();
    waitingForPublish = true;
    publishBtn.disabled = true;
    publishBtn.textContent = toolbarLabels.publishing;

    if (pendingSaves.length) {
      Promise.all(pendingSaves).then(function() { publish(failedEntries, publishError); });
      return;
    }

    var next = Array.from(pendingEntries.entries()).find(function(entry) {
      return !failedEntries.has(entry[0]);
    });
    if (!next) {
      if (failedEntries.size) {
        showPublishError(publishError);
        return;
      }
      if (document.startViewTransition) {
        document.startViewTransition(function() { location.reload(); });
      } else {
        location.reload();
      }
      return;
    }

    var key = next[0];
    var ref = next[1];
    ecFetch("/_emdash/api/visual-editing/content/" + encodeURIComponent(ref.collection) + "/" + encodeURIComponent(ref.id) + "/publish", {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-EmDash-Visual-Action": visualActionToken },
    })
    .then(function(res) {
      if (res.ok) {
        // A save during the request replaces the ref and still needs publishing.
        if (pendingEntries.get(key) === ref) pendingEntries.delete(key);
        publish(failedEntries, publishError);
      } else {
        if (res.status === 401) {
          showVisualActionRecovery();
          return;
        }
        return res.json().catch(function() { return null; }).then(function(body) {
          if (body && body.error && body.error.code === visualActionTokenErrorCode) {
            showVisualActionRecovery();
            return;
          }
          failedEntries.add(key);
          console.error("Publish failed:", res.status);
          publish(failedEntries, publishError || (body && body.error && body.error.message) || toolbarLabels.publishFailed);
        });
      }
    })
    .catch(function(err) {
      failedEntries.add(key);
      console.error("Publish failed:", err);
      publish(failedEntries, publishError || toolbarLabels.publishFailed);
    });
  }

  // Edit mode toggle
  toggle.addEventListener("change", function() {
    if (toggle.checked) {
      document.cookie = "emdash-edit-mode=true;path=/;samesite=lax";
    } else {
      document.cookie = "emdash-edit-mode=;path=/;expires=Thu, 01 Jan 1970 00:00:00 GMT";
    }

    var previewUrl = new URL(location.href);
    previewUrl.searchParams.set("_edit", "1");
    if (document.startViewTransition) {
      document.startViewTransition(function() { location.replace(previewUrl.href); });
    } else {
      location.replace(previewUrl.href);
    }
  });

  // --- Inline editing ---

  // Cached manifest (fetched once on first edit click)
  var manifestCache = null;
  var manifestPromise = null;

  function fetchManifest() {
    if (manifestCache) return Promise.resolve(manifestCache);
    if (manifestPromise) return manifestPromise;
    manifestPromise = ecFetch("/_emdash/api/manifest", { credentials: "same-origin" })
      .then(function(r) { return r.json(); })
      .then(function(m) {
        // The manifest endpoint wraps the payload in a { success, data } envelope (ApiResponse shape).
        // Unwrap it so getFieldKind can read manifest.collections directly.
        manifestCache = m && m.data ? m.data : m;
        return manifestCache;
      });
    return manifestPromise;
  }

  function getFieldKind(manifest, collection, field) {
    var col = manifest.collections && manifest.collections[collection];
    if (!col || !col.fields) return null;
    var f = col.fields[field];
    return f ? f.kind : null;
  }

  // Load manifest early so the first click can resolve field kinds without racing the event.
  if (isEditMode) {
    fetchManifest();
  }

  // Save a single field value. Never rejects: resolves to whether the save
  // succeeded, after the save badge already shows the outcome.
  function saveField(collection, id, field, value) {
    setSaveState("saving");
    var saved = ecFetch("/_emdash/api/content/" + encodeURIComponent(collection) + "/" + encodeURIComponent(id), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { [field]: value } }),
    })
    .then(function(res) {
      if (res.ok) {
        setSaveState("saved");
        // A save creates/updates a draft — show unpublished changes
        showUnpublishedChanges(collection, id);
        return true;
      }
      setSaveState("error");
      console.error("Save failed:", res.status);
      return false;
    })
    .catch(function(err) {
      setSaveState("error");
      console.error("Save failed:", err);
      return false;
    });
    trackSave(saved);
    return saved;
  }

  function showUnpublishedChanges(collection, id) {
    pendingEntries.set(entryKey(collection, id), { collection: collection, id: id });
    statusEl.innerHTML = badgeHtml("pending", toolbarLabels.unpublishedChanges);
    publishBtn.classList.remove("emdash-tb-hidden");
    if (!waitingForPublish) {
      publishBtn.disabled = false;
      publishBtn.textContent = toolbarLabels.publish;
    }
  }

  // Plain text inline editing (contenteditable)
  var currentlyEditing = null;

  // Browsers add line breaks while editing as <br> or <div> elements (Shift+Enter,
  // pasted lines), which textContent drops.
  function editableText(element) {
    var text = "";
    (function walk(node) {
      for (var child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === Node.TEXT_NODE) {
          text += child.data;
        } else if (child.nodeName === "BR") {
          text += "\\n";
        } else {
          if (child.nodeName === "DIV" && text && text.slice(-1) !== "\\n") text += "\\n";
          walk(child);
        }
      }
    })(element);
    return text;
  }

  function caretRangeAt(x, y) {
    if (document.caretPositionFromPoint) {
      var position = document.caretPositionFromPoint(x, y);
      // Over a text input the offset counts into its value, which a range can't hold.
      if (!position || position.offsetNode.nodeType !== Node.TEXT_NODE) return null;
      var range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      return range;
    }
    return document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
  }

  function selectionPoints() {
    var selection = window.getSelection();
    return [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset];
  }

  // A click on text moves the selection to where it landed (a caret, or the
  // end of a drag), and focusing the field keeps it there. A click on a link
  // leaves the selection where it was.
  var selectionAtMousedown = null;

  // Where to put the caret for a click, or null when the click placed it.
  function caretForClick(e) {
    var moved = !selectionAtMousedown || selectionPoints().some(function(point, i) {
      return point !== selectionAtMousedown[i];
    });
    return moved ? null : caretRangeAt(e.clientX, e.clientY);
  }

  function startTextEdit(element, annotation, caret, multiline) {
    if (currentlyEditing === element) return;
    if (currentlyEditing) endCurrentEdit();

    // Line breaks only belong in multi-line fields.
    function readText() {
      return multiline ? editableText(element) : element.textContent || "";
    }

    currentlyEditing = element;
    var originalText = readText();

    element.setAttribute("data-emdash-editing", "");
    element.contentEditable = "plaintext-only";
    element.focus();
    if (caret && element.contains(caret.startContainer)) {
      window.getSelection().collapse(caret.startContainer, caret.startOffset);
    }

    // Track dirty state via input events
    function handleInput() {
      var current = readText().trim();
      if (current !== originalText.trim()) {
        setSaveState("unsaved");
      } else {
        setSaveState("idle");
      }
    }

    function handleBlur() {
      element.removeEventListener("blur", handleBlur);
      element.removeEventListener("keydown", handleKeydown);
      element.removeEventListener("input", handleInput);
      element.contentEditable = "false";
      element.removeAttribute("data-emdash-editing");
      currentlyEditing = null;

      var newValue = readText().trim();
      if (newValue !== originalText.trim()) {
        saveField(annotation.collection, annotation.id, annotation.field, newValue);
      } else {
        setSaveState("idle");
      }
    }

    function handleKeydown(e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        element.blur();
      }
      if (e.key === "Escape") {
        element.textContent = originalText;
        setSaveState("idle");
        element.blur();
      }
    }

    element.addEventListener("input", handleInput);
    element.addEventListener("blur", handleBlur);
    element.addEventListener("keydown", handleKeydown);
  }

  function endCurrentEdit() {
    if (currentlyEditing) {
      currentlyEditing.blur();
    }
  }

  // Text fields are often rendered transformed (Markdown to HTML, truncated
  // excerpts). Saving the page text over the stored value would lose content,
  // so they are edited in place only when the page shows the stored text.
  function startTextEditIfShownAsStored(element, annotation, caret) {
    // Rendered markup means the text was transformed. Open the admin before the
    // lookup, while the click still lets popup blockers allow window.open().
    if (element.children.length > 0) {
      openAdmin(annotation);
      return;
    }
    ecFetch("/_emdash/api/content/" + encodeURIComponent(annotation.collection) + "/" + encodeURIComponent(annotation.id), {
      credentials: "same-origin"
    })
    .then(function(r) { return r.json(); })
    .then(function(body) {
      var item = body && body.data && body.data.item;
      var stored = item && item.data ? item.data[annotation.field] : null;
      if (typeof stored === "string" && stored.trim() === (element.textContent || "").trim()) {
        startTextEdit(element, annotation, caret, true);
      } else {
        openAdmin(annotation);
      }
    })
    .catch(function() {
      openAdmin(annotation);
    });
  }

  function adminWindowName(collection, id) {
    return "emdash-admin-" + encodeURIComponent(collection) + "/" + encodeURIComponent(id);
  }

  // Fallback: open admin
  function openAdmin(annotation) {
    var url = "/_emdash/admin/content/" + encodeURIComponent(annotation.collection) + "/" + encodeURIComponent(annotation.id);
    if (annotation.field) {
      url += "?field=" + encodeURIComponent(annotation.field);
    }
    window.open(url, adminWindowName(annotation.collection, annotation.id));
  }

  // --- Inline image editing ---
  var activeImagePopover = null;

  function closeImagePopover() {
    if (activeImagePopover) {
      activeImagePopover.backdrop.remove();
      activeImagePopover.popover.remove();
      if (activeImagePopover.escapeHandler) {
        document.removeEventListener("keydown", activeImagePopover.escapeHandler);
      }
      activeImagePopover = null;
    }
  }

  function startImageEdit(element, annotation) {
    closeImagePopover();

    // Find the current image value by fetching the entry
    var collection = annotation.collection;
    var id = annotation.id;
    var field = annotation.field;

    // Find img element inside the annotated container (or the element itself if it's an img)
    var imgEl = element.tagName === "IMG" ? element : element.querySelector("img");

    // Fetch current field value from the content API
    ecFetch("/_emdash/api/content/" + encodeURIComponent(collection) + "/" + encodeURIComponent(id), {
      credentials: "same-origin"
    })
    .then(function(r) { return r.json(); })
    .then(function(body) {
      if (!body || !body.success) throw new Error("Failed to load entry");
      showImagePopover(element, imgEl, annotation, body.data.item.data[field]);
    })
    .catch(function() {
      // If fetch fails, still show popover with what we can infer from DOM
      showImagePopover(element, imgEl, annotation, null);
    });
  }

  function showImagePopover(element, imgEl, annotation, currentValue) {
    closeImagePopover();

    var collection = annotation.collection;
    var id = annotation.id;
    var field = annotation.field;

    // Position near the element
    var rect = element.getBoundingClientRect();
    var viewportH = window.innerHeight;
    var viewportW = window.innerWidth;

    // Create backdrop for click-outside-to-close
    var backdrop = document.createElement("div");
    backdrop.className = "emdash-img-popover-backdrop";
    backdrop.addEventListener("click", function(e) {
      if (e.target === backdrop) closeImagePopover();
    });

    // Create popover
    var popover = document.createElement("div");
    popover.className = "emdash-img-popover";

    // Local images are stored without a URL (the site builds it at render
    // time), so preview what the page shows when the value carries none.
    var currentSrc = (currentValue && (currentValue.previewUrl || currentValue.src)) || (imgEl ? imgEl.src : null);
    var currentAlt = currentValue ? (currentValue.alt || "") : (imgEl ? (imgEl.alt || "") : "");

    // Build popover HTML
    var html = '';
    html += '<div class="emdash-img-popover-header">';
    html += '  <span class="emdash-img-popover-title">' + escapeAttr(toolbarLabels.image) + '</span>';
    html += '  <button class="emdash-img-popover-close" data-action="close">&times;</button>';
    html += '</div>';
    html += '<div class="emdash-img-popover-body" id="emdash-img-main">';

    if (currentSrc) {
      html += '<img class="emdash-img-preview" src="' + escapeAttr(currentSrc) + '" alt="" />';
    } else {
      html += '<div class="emdash-img-empty">' + escapeAttr(toolbarLabels.noImageSelected) + '</div>';
    }

    html += '<div class="emdash-img-field">';
    html += '  <label for="emdash-img-alt">' + escapeAttr(toolbarLabels.altText) + '</label>';
    html += '  <input type="text" id="emdash-img-alt" value="' + escapeAttr(currentAlt) + '" placeholder="' + escapeAttr(toolbarLabels.altTextPlaceholder) + '" />';
    html += '</div>';

    html += '<div class="emdash-img-actions">';
    html += '  <button class="emdash-img-btn emdash-img-btn--primary" data-action="browse">' + escapeAttr(toolbarLabels.replaceImage) + '</button>';
    html += '  <label class="emdash-img-btn emdash-img-upload-label">';
    html += '    ' + escapeAttr(toolbarLabels.uploadImage);
    html += '    <input type="file" accept="image/*" id="emdash-img-upload" hidden />';
    html += '  </label>';
    if (currentSrc) {
      html += '  <button class="emdash-img-btn emdash-img-btn--danger" data-action="remove">' + escapeAttr(toolbarLabels.removeImage) + '</button>';
    }
    html += '</div>';
    html += '</div>';

    popover.innerHTML = html;

    backdrop.appendChild(popover);
    document.body.appendChild(backdrop);

    // Position the popover
    positionPopover(popover, rect, viewportW, viewportH);

    // Escape key handler
    function handleEscape(e) {
      if (e.key === "Escape") {
        closeImagePopover();
        document.removeEventListener("keydown", handleEscape);
      }
    }
    document.addEventListener("keydown", handleEscape);

    activeImagePopover = {
      backdrop: backdrop,
      popover: popover,
      annotation: annotation,
      currentValue: currentValue,
      element: element,
      imgEl: imgEl,
      escapeHandler: handleEscape
    };

    // Event handlers
    popover.querySelector('[data-action="close"]').addEventListener("click", closeImagePopover);

    popover.querySelector('[data-action="browse"]').addEventListener("click", function() {
      showMediaBrowser(popover, annotation, currentValue, element, imgEl);
    });

    var uploadInput = popover.querySelector("#emdash-img-upload");
    uploadInput.addEventListener("change", function(e) {
      var file = e.target.files && e.target.files[0];
      if (file) handleImageUpload(file, popover, annotation, currentValue, element, imgEl);
    });

    var removeBtn = popover.querySelector('[data-action="remove"]');
    if (removeBtn) {
      removeBtn.addEventListener("click", function() {
        saveField(collection, id, field, null).then(function(saved) {
          if (saved && imgEl) {
            imgEl.style.display = "none";
          }
          closeImagePopover();
        });
      });
    }

    // Save alt text on change (debounced)
    var altInput = popover.querySelector("#emdash-img-alt");
    var altTimer = null;
    altInput.addEventListener("input", function() {
      clearTimeout(altTimer);
      altTimer = setTimeout(function() {
        var newAlt = altInput.value;
        if (currentValue) {
          var updated = Object.assign({}, currentValue, { alt: newAlt });
          saveField(collection, id, field, updated).then(function(saved) {
            if (saved && imgEl) imgEl.alt = newAlt;
          });
        }
      }, 500);
    });

    // Handle drag and drop on the popover body
    var body = popover.querySelector(".emdash-img-popover-body");
    body.addEventListener("dragover", function(e) {
      e.preventDefault();
      body.classList.add("emdash-img-drop");
    });
    body.addEventListener("dragleave", function() {
      body.classList.remove("emdash-img-drop");
    });
    body.addEventListener("drop", function(e) {
      e.preventDefault();
      body.classList.remove("emdash-img-drop");
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file && file.type.startsWith("image/")) {
        handleImageUpload(file, popover, annotation, currentValue, element, imgEl);
      }
    });
  }

  function positionPopover(popover, targetRect, viewportW, viewportH) {
    var popoverW = 320;
    var gap = 8;

    // Try to place to the right of the element
    var left = targetRect.right + gap;
    var top = targetRect.top;

    // If it overflows right, place to the left
    if (left + popoverW > viewportW - 16) {
      left = targetRect.left - popoverW - gap;
    }
    // If it still overflows (narrow viewport), center below
    if (left < 16) {
      left = Math.max(16, (viewportW - popoverW) / 2);
      top = targetRect.bottom + gap;
    }
    // Clamp vertically
    if (top + 400 > viewportH - 80) { // 80 for toolbar
      top = Math.max(16, viewportH - 480);
    }
    if (top < 16) top = 16;

    popover.style.left = left + "px";
    popover.style.top = top + "px";
  }

  function escapeAttr(str) {
    return String(str || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function showMediaBrowser(popover, annotation, currentValue, element, imgEl) {
    var mainBody = popover.querySelector("#emdash-img-main");
    if (mainBody) mainBody.style.display = "none";

    // Remove existing browser if any
    var existing = popover.querySelector(".emdash-img-browser");
    if (existing) existing.remove();

    var browser = document.createElement("div");
    browser.className = "emdash-img-browser";

    browser.innerHTML = '<div class="emdash-img-browser-header">' +
      '<span class="emdash-img-browser-title">' + escapeAttr(toolbarLabels.mediaLibrary) + '</span>' +
      '<button class="emdash-img-browser-back">' + escapeAttr(toolbarLabels.back) + '</button>' +
      '</div>' +
      '<div class="emdash-img-loading">' + escapeAttr(toolbarLabels.loading) + '</div>';

    popover.appendChild(browser);

    browser.querySelector(".emdash-img-browser-back").addEventListener("click", function() {
      browser.remove();
      if (mainBody) mainBody.style.display = "";
    });

    // Fetch media
    ecFetch("/_emdash/api/media?mimeType=image/&limit=30", { credentials: "same-origin" })
    .then(function(r) { return r.json(); })
    .then(function(body) {
      if (!body || !body.success) throw new Error((body && body.error && body.error.message) || "Failed to load media");
      var items = body.data.items || [];
      var loadingEl = browser.querySelector(".emdash-img-loading");
      if (loadingEl) loadingEl.remove();

      if (items.length === 0) {
        var empty = document.createElement("div");
        empty.className = "emdash-img-loading";
        empty.textContent = toolbarLabels.noImagesFound;
        browser.appendChild(empty);
        return;
      }

      var grid = document.createElement("div");
      grid.className = "emdash-img-grid";

      items.forEach(function(item) {
        var thumb = document.createElement("div");
        thumb.className = "emdash-img-grid-item";
        if (currentValue && currentValue.id === item.id) {
          thumb.classList.add("emdash-img-grid-item--selected");
        }
        var thumbUrl = item.url || item.previewUrl || ("/_emdash/api/media/file/" + item.storageKey);
        thumb.innerHTML = '<img src="' + escapeAttr(thumbUrl) + '" alt="' + escapeAttr(item.alt || item.filename || "") + '" loading="lazy" />';

        thumb.addEventListener("click", function() {
          selectMediaItem(item, annotation, currentValue, element, imgEl);
        });

        grid.appendChild(thumb);
      });

      browser.appendChild(grid);
    })
    .catch(function(err) {
      var loadingEl = browser.querySelector(".emdash-img-loading");
      if (loadingEl) loadingEl.textContent = toolbarLabels.mediaLoadFailed;
      console.error("Media fetch error:", err);
    });
  }

  function selectMediaItem(item, annotation, currentValue, element, imgEl) {
    var collection = annotation.collection;
    var id = annotation.id;
    var field = annotation.field;

    var isLocal = !item.provider || item.provider === "local";
    var itemUrl = item.url || item.previewUrl || ("/_emdash/api/media/file/" + item.storageKey);

    var newValue = {
      id: item.id,
      provider: item.provider || "local",
      src: isLocal ? itemUrl : undefined,
      previewUrl: isLocal ? undefined : itemUrl,
      alt: item.alt || "",
      width: item.width,
      height: item.height,
      focalX: item.focalX == null ? undefined : item.focalX,
      focalY: item.focalY == null ? undefined : item.focalY,
      meta: item.meta,
      // The save replaces the whole field, so a dark variant not sent is deleted.
      darkVariant: currentValue ? currentValue.darkVariant : undefined
    };

    // Clean undefined fields
    Object.keys(newValue).forEach(function(k) {
      if (newValue[k] === undefined) delete newValue[k];
    });

    saveField(collection, id, field, newValue).then(function(saved) {
      // Update the image in the DOM
      if (saved && imgEl) {
        replacePageImageSource(imgEl, itemUrl);
        imgEl.alt = item.alt || "";
        imgEl.style.display = "";
      }
      closeImagePopover();
    });
  }

  // The rendered srcset/sizes (and any <picture> sources) still describe the
  // previous media and take precedence over src, so they have to go. The next
  // server render restores responsive variants for the new image.
  function replacePageImageSource(img, url) {
    var picture = img.parentElement;
    if (picture && picture.tagName === "PICTURE") {
      Array.prototype.forEach.call(picture.querySelectorAll("source"), function(source) {
        source.removeAttribute("srcset");
        source.removeAttribute("sizes");
      });
    }
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    img.src = url;
  }

  function handleImageUpload(file, popover, annotation, currentValue, element, imgEl) {
    var collection = annotation.collection;
    var id = annotation.id;
    var field = annotation.field;

    // Show uploading state
    var mainBody = popover.querySelector("#emdash-img-main");
    var browserEl = popover.querySelector(".emdash-img-browser");
    if (browserEl) browserEl.remove();
    if (mainBody) {
      mainBody.innerHTML = '<div class="emdash-img-uploading">' +
        '<span>' + escapeAttr(toolbarLabels.uploadingFile.replace("{filename}", function() { return file.name; })) + '</span>' +
        '</div>';
      mainBody.style.display = "";
    }

    // Detect dimensions before upload
    var dimPromise = new Promise(function(resolve) {
      if (!file.type.startsWith("image/")) return resolve({});
      var img = new Image();
      img.onload = function() {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
        URL.revokeObjectURL(img.src);
      };
      img.onerror = function() {
        resolve({});
        URL.revokeObjectURL(img.src);
      };
      img.src = URL.createObjectURL(file);
    });

    dimPromise.then(function(dims) {
      // Generate a small thumbnail for server-side blurhash generation.
      // Thumbnail fits within a 64x64 box so extreme aspect ratios do not
      // create a large canvas client-side.
      var thumbPromise;
      if (dims.width && dims.height) {
        thumbPromise = new Promise(function(resolve) {
          try {
            var maxDim = Math.max(dims.width, dims.height);
            var scale = Math.min(1, 64 / maxDim);
            var thumbW = Math.max(1, Math.round(dims.width * scale));
            var thumbH = Math.max(1, Math.round(dims.height * scale));
            var canvas = document.createElement("canvas");
            canvas.width = thumbW;
            canvas.height = thumbH;
            var ctx = canvas.getContext("2d");
            if (ctx) {
              var img = new Image();
              img.onload = function() {
                try {
                  ctx.drawImage(img, 0, 0, thumbW, thumbH);
                  canvas.toBlob(function(blob) {
                    URL.revokeObjectURL(img.src);
                    resolve(blob);
                  }, "image/png");
                } catch (e) {
                  URL.revokeObjectURL(img.src);
                  resolve(null);
                }
              };
              img.onerror = function() {
                URL.revokeObjectURL(img.src);
                resolve(null);
              };
              img.src = URL.createObjectURL(file);
            } else {
              resolve(null);
            }
          } catch (e) {
            resolve(null);
          }
        });
      } else {
        thumbPromise = Promise.resolve(null);
      }

      return thumbPromise.then(function(thumbnail) {
        var formData = new FormData();
        formData.append("file", file);
        if (dims.width) formData.append("width", String(dims.width));
        if (dims.height) formData.append("height", String(dims.height));
        if (thumbnail) formData.append("thumbnail", thumbnail, "thumb.png");

        return ecFetch("/_emdash/api/media", {
          method: "POST",
          credentials: "same-origin",
          body: formData
        });
      });
    })
    .then(function(r) { return r.json(); })
    .then(function(body) {
      var item = body && body.success && body.data && body.data.item;
      if (!item) throw new Error((body && body.error && body.error.message) || "Upload failed");
      selectMediaItem(item, annotation, currentValue, element, imgEl);
    })
    .catch(function(err) {
      console.error("Upload error:", err);
      setSaveState("error");
      closeImagePopover();
    });
  }

  // Click handler for edit mode
  if (isEditMode) {
    document.addEventListener("mousedown", function() {
      selectionAtMousedown = selectionPoints();
    }, true);

    document.addEventListener("click", function(e) {
      var target = e.target;

      // Clicks inside the field being edited only move the caret; cancel them so
      // a link wrapping the field isn't followed.
      if (target.closest && target.closest("[data-emdash-editing]")) {
        e.preventDefault();
        return;
      }

      // Walk up to find annotated element
      while (target && target !== document.body) {
        var ref = target.getAttribute && target.getAttribute("data-emdash-ref");
        if (ref) {
          try {
            var annotation = JSON.parse(ref);

            // Entry-level annotation (no field) — keep walking for a field-level ancestor
            if (!annotation.field) {
              target = target.parentElement;
              continue;
            }

            // Read now: editing may only start once the manifest or the stored
            // value has loaded, and the page can scroll in the meantime.
            var caret = caretForClick(e);

            function dispatchInline(kind) {
              closeImagePopover();
              // Portable Text is edited in-page by InlinePortableTextEditor — do not open admin
              if (kind === "portableText") {
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              if (kind === "string" || kind === "text") {
                startTextEdit(target, annotation, caret);
              } else if (kind === "richText") {
                startTextEditIfShownAsStored(target, annotation, caret);
              } else if (kind === "image") {
                startImageEdit(target, annotation);
              } else {
                openAdmin(annotation);
              }
            }

            if (manifestCache) {
              dispatchInline(getFieldKind(manifestCache, annotation.collection, annotation.field));
            } else {
              // The click can only be cancelled now, so a link wrapping the field
              // isn't followed while the manifest loads.
              e.preventDefault();
              fetchManifest().then(function(manifest) {
                dispatchInline(getFieldKind(manifest, annotation.collection, annotation.field));
              });
            }
          } catch (err) {
            console.error("Failed to parse emdash ref:", err);
          }
          return;
        }
        target = target.parentElement;
      }
    }, true);
  }

  // --- Editorial comments ---
  // Controls live in a layer outside the annotated elements, because inline
  // editing reads and saves those elements' text.
  var COMMENT_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  var COMMENT_REQUEST_LIMIT = 4;
  var threadsByEntry = new Map();
  var failedCommentEntries = new Set();
  var commentTargets = [];
  var commentTargetsByElement = new Map();
  var commentLayer = null;
  var openCommentTarget = null;
  var openCommentThreadId = null;
  // Whether the open popover shows only one text's threads or a draft, not the whole list.
  var openCommentScoped = false;
  var openCommentToken = 0;
  var commentOpenCount = 0;
  var hoveredCommentTarget = null;
  var focusedCommentTarget = null;
  var commentLayoutFrame = null;

  function fillLabel(label, values) {
    return String(label).replace(/\\{(\\w+)\\}/g, function(match, name) {
      return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : match;
    });
  }

  function parseAnnotation(element) {
    try {
      var ref = JSON.parse(element.getAttribute("data-emdash-ref"));
      return ref && typeof ref.collection === "string" && typeof ref.id === "string" ? ref : null;
    } catch (e) {
      return null;
    }
  }

  // Threads anchor to top-level fields, so a nested ref such as "seo.title"
  // collects the threads of "seo".
  function anchorField(annotation) {
    return annotation.field ? String(annotation.field).split(".")[0] : null;
  }

  // A field's threads go to the entry's badge when the page shows no badge
  // for the field, so they can still be reached.
  function fieldHasBadge(key, field) {
    return commentTargets.some(function(target) {
      return target.visible !== false && anchorField(target.annotation) === field &&
        entryKey(target.annotation.collection, target.annotation.id) === key;
    });
  }

  function threadsFor(annotation) {
    var field = anchorField(annotation);
    var key = entryKey(annotation.collection, annotation.id);
    var threads = threadsByEntry.get(key) || [];
    return threads.filter(function(thread) {
      var anchor = thread.anchor || {};
      if (field) return anchor.type !== "entry" && anchor.field === field;
      return anchor.type === "entry" || !anchor.field || !fieldHasBadge(key, anchor.field);
    });
  }

  function fieldLabel(annotation) {
    var field = anchorField(annotation);
    var collection = manifestCache && manifestCache.collections && manifestCache.collections[annotation.collection];
    var definition = collection && collection.fields && collection.fields[field];
    return (definition && definition.label) || field;
  }

  function threadsUrl(annotation) {
    return "/_emdash/api/content/" + encodeURIComponent(annotation.collection) + "/" + encodeURIComponent(annotation.id) + "/threads";
  }

  function fetchOpenThreads(annotation) {
    var items = [];
    function page(cursor) {
      var url = threadsUrl(annotation) + "?status=open&limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
      return ecFetch(url, { credentials: "same-origin" })
        .then(function(res) {
          if (!res.ok) {
            var error = new Error("Thread list failed: " + res.status);
            error.status = res.status;
            throw error;
          }
          return res.json();
        })
        .then(function(body) {
          var data = body && body.data;
          if (!data || !Array.isArray(data.items)) throw new Error("Thread list returned no items");
          items = items.concat(data.items);
          return data.nextCursor ? page(data.nextCursor) : items;
        });
    }
    return page(null);
  }

  // Entries waiting for their threads, loaded at most COMMENT_REQUEST_LIMIT at a time.
  var commentLoadQueue = [];
  var commentLoadsInFlight = 0;

  function queueEntryThreads(entry) {
    if (entry.state !== null) return;
    entry.state = "queued";
    commentLoadQueue.push(entry);
    pumpEntryThreads();
  }

  function pumpEntryThreads() {
    while (commentLoadsInFlight < COMMENT_REQUEST_LIMIT && commentLoadQueue.length > 0) {
      commentLoadsInFlight++;
      loadEntryThreads(commentLoadQueue.shift()).then(finishEntryThreads, finishEntryThreads);
    }
  }

  function finishEntryThreads() {
    commentLoadsInFlight--;
    pumpEntryThreads();
  }

  function sendThreadRequest(url, method, payload) {
    return ecFetch(url, {
      method: method,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
    .then(function(res) {
      return res.json().catch(function() { return null; }).then(function(body) {
        if (!res.ok || !body || !body.data) throw new Error("Thread request failed: " + res.status);
        return body.data;
      });
    });
  }

  function storeThread(annotation, thread) {
    var key = entryKey(annotation.collection, annotation.id);
    var threads = (threadsByEntry.get(key) || []).filter(function(existing) { return existing.id !== thread.id; });
    if (thread.status === "open") {
      var index = (threadsByEntry.get(key) || []).findIndex(function(existing) { return existing.id === thread.id; });
      if (index === -1) threads.push(thread);
      else threads.splice(index, 0, thread);
    }
    threadsByEntry.set(key, threads);
    commentTargets.forEach(function(target) {
      if (entryKey(target.annotation.collection, target.annotation.id) === key && target.button) renderCommentTrigger(target);
    });
    scheduleCommentLayout();
    sendThreadsToEditors(annotation.collection, annotation.id);
  }

  function sameAnnotation(a, b) {
    return a.collection === b.collection && a.id === b.id && (a.field || null) === (b.field || null);
  }

  // Inline editors highlight the text and block threads of their field, and
  // can start new ones once this entry's threads have loaded.
  function sendThreadsToEditors(collection, id) {
    var key = entryKey(collection, id);
    var canComment = threadsByEntry.has(key) && !failedCommentEntries.has(key);
    commentTargets.forEach(function(target) {
      var annotation = target.annotation;
      if (!target.inlineEditor || entryKey(annotation.collection, annotation.id) !== key) return;
      document.dispatchEvent(new CustomEvent("emdash:editorial-threads", {
        detail: {
          collection: annotation.collection,
          id: annotation.id,
          field: annotation.field,
          threads: threadsFor(annotation),
          labels: canComment ? toolbarLabels : null,
        },
      }));
    });
  }

  function commentTitle(annotation) {
    return annotation.field
      ? fillLabel(toolbarLabels.commentsOnField, { field: fieldLabel(annotation) })
      : toolbarLabels.commentsOnEntry;
  }

  function renderCommentTrigger(target) {
    var annotation = target.annotation;
    var count = threadsFor(annotation).length;
    var button = target.button;
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "emdash-cm-trigger";
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-expanded", "false");
      button.addEventListener("click", function(e) {
        e.preventDefault();
        toggleComments(target);
      });
      button.hidden = true;
      target.button = button;
      if (hoveredCommentTarget === target) button.setAttribute("data-active", "");
      if (focusedCommentTarget === target) button.setAttribute("data-focus-within", "");
      // Keep buttons in the document order of their targets, so tabbing
      // through the layer follows the page.
      var index = commentTargets.indexOf(target);
      var next = null;
      for (var i = index + 1; i < commentTargets.length && !next; i++) next = commentTargets[i].button;
      commentLayer.insertBefore(button, next);
    }
    var name;
    if (count) {
      name = annotation.field
        ? fillLabel(toolbarLabels.commentsOnFieldCount, { field: fieldLabel(annotation), count: String(count) })
        : fillLabel(toolbarLabels.commentsOnEntryCount, { count: String(count) });
    } else {
      name = annotation.field
        ? fillLabel(toolbarLabels.commentOnField, { field: fieldLabel(annotation) })
        : toolbarLabels.commentOnEntry;
    }
    button.innerHTML = COMMENT_ICON;
    if (count) {
      var countEl = document.createElement("span");
      countEl.textContent = String(count);
      button.appendChild(countEl);
    }
    button.classList.toggle("emdash-cm-trigger--has-threads", count > 0);
    button.setAttribute("aria-label", name);
    button.title = name;
  }

  function scheduleCommentLayout() {
    if (commentLayoutFrame !== null) return;
    commentLayoutFrame = requestAnimationFrame(function() {
      commentLayoutFrame = null;
      layoutComments();
    });
  }

  function isRtl(element) {
    return getComputedStyle(element).direction === "rtl";
  }

  var COMMENT_BADGE_EDGE = 8;

  function clampX(x, width) {
    return Math.max(COMMENT_BADGE_EDGE, Math.min(x, document.documentElement.clientWidth - width - COMMENT_BADGE_EDGE));
  }

  var COMMENT_BADGE_GAP = 4;

  function isShown(element) {
    if (!element.isConnected) return false;
    if (typeof element.checkVisibility === "function" && !element.checkVisibility({ visibilityProperty: true })) return false;
    var rect = element.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  // True when an ancestor that clips its overflow, short of the page's own
  // scroller, has the point outside its padding box.
  function isClipped(element, x, y) {
    var scroller = document.scrollingElement || document.documentElement;
    for (var node = element.parentElement; node && node !== scroller && node !== document.body; node = node.parentElement) {
      var style = getComputedStyle(node);
      var clipsX = style.overflowX !== "visible";
      var clipsY = style.overflowY !== "visible";
      if (!clipsX && !clipsY) continue;
      var box = node.getBoundingClientRect();
      var left = box.left + node.clientLeft;
      var top = box.top + node.clientTop;
      if (clipsX && (x < left - 1 || x > left + node.clientWidth + 1)) return true;
      if (clipsY && (y < top - 1 || y > top + node.clientHeight + 1)) return true;
    }
    return false;
  }

  function overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }

  // Each badge sits on its element's top end corner, kept inside the page's
  // edges. A badge that would cover one already placed, such as a field's on
  // its entry's shared corner, moves towards the start of the line until it is
  // clear, or to a row below when that would take it off screen. Layout is
  // read in passes between the writes, so a scroll frame forces at most one
  // reflow.
  function layoutComments() {
    if (!commentLayer) return;
    var origin = commentLayer.getBoundingClientRect();
    var items = [];
    commentTargets.forEach(function(target) {
      if (!target.button) return;
      var rect = target.element.getBoundingClientRect();
      var rtl = isRtl(target.element);
      var visible = isShown(target.element);
      var shown = visible && !isClipped(target.element, rtl ? rect.left : rect.right, rect.top);
      items.push({ target: target, rect: rect, rtl: rtl, visible: visible, shown: shown });
    });
    var changedEntries = new Set();
    items.forEach(function(item) {
      if ((item.target.visible !== false) !== item.visible) {
        item.target.visible = item.visible;
        changedEntries.add(entryKey(item.target.annotation.collection, item.target.annotation.id));
      }
      item.target.button.hidden = !item.shown;
      if (!item.shown && openCommentTarget === item.target && commentsPopover) {
        commentsPopover.then(function(popover) { popover.close(); });
      }
    });
    items.forEach(function(item) {
      var annotation = item.target.annotation;
      if (!annotation.field && changedEntries.has(entryKey(annotation.collection, annotation.id))) {
        renderCommentTrigger(item.target);
      }
    });
    var shown = items.filter(function(item) { return item.shown; });
    shown.forEach(function(item) {
      item.width = item.target.button.offsetWidth;
      item.height = item.target.button.offsetHeight;
    });
    var placed = [];
    shown.forEach(function(item) {
      var rect = item.rect;
      var rtl = item.rtl;
      var startX = clampX(rtl ? rect.left - item.width / 2 : rect.right - item.width / 2, item.width);
      var startY = Math.max(origin.top + COMMENT_BADGE_EDGE, rect.top - item.height / 2);
      var box = { x: startX, y: startY, width: item.width, height: item.height };
      for (var i = 0; i < placed.length; i++) {
        if (!overlaps(box, placed[i])) continue;
        var x = rtl ? placed[i].x + placed[i].width + COMMENT_BADGE_GAP : placed[i].x - box.width - COMMENT_BADGE_GAP;
        if (clampX(x, box.width) === x) {
          box.x = x;
        } else {
          box.x = startX;
          box.y = placed[i].y + placed[i].height + COMMENT_BADGE_GAP;
        }
        i = -1;
      }
      placed.push(box);
      item.target.button.style.left = (box.x - origin.left) + "px";
      item.target.button.style.top = (box.y - origin.top) + "px";
    });
  }

  function setFocusedCommentTarget(target) {
    if (focusedCommentTarget === target) return;
    if (focusedCommentTarget && focusedCommentTarget.button) focusedCommentTarget.button.removeAttribute("data-focus-within");
    focusedCommentTarget = target;
    if (target && target.button) target.button.setAttribute("data-focus-within", "");
  }

  function setHoveredCommentTarget(target) {
    if (hoveredCommentTarget === target) return;
    if (hoveredCommentTarget && hoveredCommentTarget.button) hoveredCommentTarget.button.removeAttribute("data-active");
    hoveredCommentTarget = target;
    if (target && target.button) target.button.setAttribute("data-active", "");
  }

  var COMMENTS_ISLAND_PAGE = "/_emdash/visual-editing/comments";
  var commentsPopover = null;
  var commentsUnavailable = false;

  // The popover is a React island on COMMENTS_ISLAND_PAGE, which the site's
  // Astro build bundles. Astro renders a client:only island as
  // <astro-island component-url="..." component-export="..."
  // before-hydration-url="...">, and those attributes are the only part of
  // Astro's island markup the toolbar reads. Like Astro's own island loader,
  // it imports before-hydration-url first when present: in astro dev that
  // installs the React refresh preamble the component's module checks for.
  function findCommentsIsland(html) {
    var island = new DOMParser().parseFromString(html, "text/html").querySelector("astro-island[component-url]");
    if (!island) return null;
    var beforeHydration = island.getAttribute("before-hydration-url");
    return {
      url: new URL(island.getAttribute("component-url"), location.href).href,
      exportName: island.getAttribute("component-export") || "default",
      beforeHydrationUrl: beforeHydration ? new URL(beforeHydration, location.href).href : null,
    };
  }

  // Fetches the island page and imports the popover once per page; clicks
  // made while it loads share the same promise.
  function loadCommentsPopover() {
    if (!commentsPopover) {
      commentsPopover = ecFetch(COMMENTS_ISLAND_PAGE, { credentials: "same-origin" })
        .then(function(res) {
          if (!res.ok) throw new Error(COMMENTS_ISLAND_PAGE + " returned " + res.status);
          return res.text();
        })
        .then(function(html) {
          var island = findCommentsIsland(html);
          if (!island) throw new Error("No island with a component-url on " + COMMENTS_ISLAND_PAGE);
          var ready = island.beforeHydrationUrl ? import(island.beforeHydrationUrl) : Promise.resolve();
          return ready.then(function() { return import(island.url); }).then(function(module) {
            var host = module[island.exportName];
            if (!host || typeof host.mount !== "function") {
              throw new Error(island.url + " has no " + island.exportName + ".mount()");
            }
            return host.mount();
          });
        });
    }
    return commentsPopover;
  }

  function adminEntryUrl(annotation) {
    return "/_emdash/admin/content/" + encodeURIComponent(annotation.collection) + "/" + encodeURIComponent(annotation.id);
  }

  // Where a badge leads when the popover can't load: its first open thread,
  // or the entry.
  function commentFallbackUrl(target) {
    var threads = threadsFor(target.annotation);
    return threads.length
      ? adminEntryUrl(target.annotation) + "?thread=" + encodeURIComponent(threads[0].id)
      : adminEntryUrl(target.annotation);
  }

  function useCommentLinks() {
    commentsUnavailable = true;
    commentTargets.forEach(function(target) {
      if (target.button) target.button.removeAttribute("aria-haspopup");
    });
  }

  function toggleComments(target) {
    if (commentsUnavailable) {
      openComments(target, null);
      return;
    }
    loadCommentsPopover().then(
      function(popover) {
        // A badge clicked while its popover shows one text's threads switches to the whole list.
        if (openCommentTarget === target && !openCommentScoped) popover.close();
        else showComments(popover, target, null);
      },
      function() { openComments(target, null); }
    );
  }

  function dispatchCommentsClosed(target) {
    if (!target.inlineEditor) return;
    document.dispatchEvent(new CustomEvent("emdash:editorial-closed", {
      detail: { collection: target.annotation.collection, id: target.annotation.id, field: target.annotation.field },
    }));
  }

  // request: null for the badge, { threadId, threadIds } to show the threads on
  // one text, marking threadId, or { draft: { anchor } } to start a thread on
  // text in an inline editor.
  // Requests from an inline editor can add the text's position and, when
  // focus should move into the popover, the element to give it back to.
  function openComments(target, request) {
    if (commentsUnavailable) {
      window.open(commentFallbackUrl(target), adminWindowName(target.annotation.collection, target.annotation.id));
      return;
    }
    loadCommentsPopover()
      .then(function(popover) { showComments(popover, target, request); })
      .catch(function(err) {
        console.error("[emdash] The comment popover failed to load; comment badges now open the admin:", err);
        useCommentLinks();
        window.open(commentFallbackUrl(target), adminWindowName(target.annotation.collection, target.annotation.id));
      });
  }

  function showComments(popover, target, request) {
    var threadId = request && typeof request.threadId === "string" ? request.threadId : null;
    // A request that moves focus into the popover opens it again, so focus gets there.
    var takesFocus = Boolean(request && request.returnFocus);
    if (openCommentTarget === target && threadId && openCommentThreadId === threadId && !takesFocus) return;
    var token = ++commentOpenCount;
    openCommentToken = token;
    openCommentTarget = target;
    openCommentThreadId = threadId;
    openCommentScoped = Boolean(threadId || (request && request.draft));
    target.button.setAttribute("aria-expanded", "true");
    var annotation = target.annotation;
    var threads = threadsFor(annotation);
    var fieldLabels = {};
    threads.forEach(function(thread) {
      var field = thread.anchor && thread.anchor.field;
      if (field) fieldLabels[field] = fieldLabel({ collection: annotation.collection, field: field });
    });
    popover.open({
      anchor: target.button,
      position: request && request.position ? request.position : null,
      returnFocus: request && request.returnFocus ? request.returnFocus : null,
      title: commentTitle(annotation),
      field: anchorField(annotation),
      threads: threads,
      fieldLabels: fieldLabels,
      loadFailed: failedCommentEntries.has(entryKey(annotation.collection, annotation.id)),
      labels: toolbarLabels,
      threadsUrl: threadsUrl(annotation),
      adminUrl: adminEntryUrl(annotation),
      adminTarget: adminWindowName(annotation.collection, annotation.id),
      draft: request && request.draft ? request.draft : null,
      focusThreadId: threadId,
      threadIds: threadId && request.threadIds ? request.threadIds : null,
      request: sendThreadRequest,
      onThreadChange: function(thread) { storeThread(annotation, thread); },
      onClose: function() {
        // A popover that replaced this one on the same target keeps it open.
        if (openCommentToken !== token && openCommentTarget === target) return;
        target.button.setAttribute("aria-expanded", "false");
        if (openCommentToken === token) {
          openCommentToken = 0;
          openCommentTarget = null;
          openCommentThreadId = null;
          openCommentScoped = false;
        }
        dispatchCommentsClosed(target);
      },
    });
  }

  var commentEntries = new Map();
  var commentObserver = null;
  var commentManifest = null;

  function addCommentTarget(element, annotation) {
    var target = { element: element, annotation: annotation, button: null, inlineEditor: false };
    var next = commentTargets.findIndex(function(other) {
      return other.element.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING;
    });
    if (next === -1) commentTargets.push(target);
    else commentTargets.splice(next, 0, target);
    commentTargetsByElement.set(element, target);
    if (commentObserver) commentObserver.observe(element);
    var key = entryKey(annotation.collection, annotation.id);
    if (!commentEntries.has(key)) commentEntries.set(key, { annotation: annotation, targets: [], state: null });
    commentEntries.get(key).targets.push(target);
    return target;
  }

  function showEntryComments(entry) {
    return commentManifest.then(function() {
      entry.targets.forEach(renderCommentTrigger);
      scheduleCommentLayout();
      sendThreadsToEditors(entry.annotation.collection, entry.annotation.id);
    });
  }

  function loadEntryThreads(entry) {
    var key = entryKey(entry.annotation.collection, entry.annotation.id);
    entry.state = "loading";
    return fetchOpenThreads(entry.annotation)
      .then(function(threads) {
        threadsByEntry.set(key, threads);
        failedCommentEntries.delete(key);
        entry.state = "done";
        return showEntryComments(entry);
      })
      .catch(function(err) {
        console.error("Failed to load comments:", err);
        // 401 and 403 mean this user can't take part in editorial comments.
        if (err && (err.status === 401 || err.status === 403)) {
          entry.state = "forbidden";
          return;
        }
        entry.state = "done";
        if (!threadsByEntry.has(key)) failedCommentEntries.add(key);
        return showEntryComments(entry);
      });
  }

  function commentTargetFor(node) {
    for (var element = node; element && element !== document.body; element = element.parentElement) {
      var target = commentTargetsByElement.get(element);
      if (target) return target;
    }
    return null;
  }

  function registerInlineEditor(detail) {
    if (!detail || !(detail.element instanceof Element)) return;
    if (typeof detail.collection !== "string" || typeof detail.id !== "string" || typeof detail.field !== "string") return;
    var annotation = { collection: detail.collection, id: detail.id, field: detail.field };
    var target = commentTargets.find(function(candidate) {
      return candidate.element === detail.element ||
        (sameAnnotation(candidate.annotation, annotation) && candidate.element.contains(detail.element));
    });
    var added = !target;
    if (added) target = addCommentTarget(detail.element, annotation);
    target.inlineEditor = true;
    var entry = commentEntries.get(entryKey(annotation.collection, annotation.id));
    if (entry.state === null) {
      queueEntryThreads(entry);
    } else if (entry.state === "done") {
      if (added) showEntryComments(entry);
      else sendThreadsToEditors(annotation.collection, annotation.id);
    }
  }

  function inlineEditorTarget(detail) {
    if (!detail) return null;
    return commentTargets.find(function(target) {
      return target.inlineEditor && target.button &&
        target.annotation.collection === detail.collection &&
        target.annotation.id === detail.id &&
        target.annotation.field === detail.field;
    }) || null;
  }

  function startEditorialComments() {
    commentLayer = document.createElement("div");
    commentLayer.className = "emdash-cm-layer";
    document.body.appendChild(commentLayer);
    commentManifest = fetchManifest().catch(function() { return null; });
    if (typeof ResizeObserver === "function") {
      commentObserver = new ResizeObserver(scheduleCommentLayout);
      commentObserver.observe(document.body);
    }

    document.querySelectorAll("[data-emdash-ref]").forEach(function(element) {
      if (toolbar.contains(element)) return;
      var annotation = parseAnnotation(element);
      if (annotation) addCommentTarget(element, annotation);
    });
    commentEntries.forEach(queueEntryThreads);

    document.addEventListener("emdash:inline-editor-ready", function(e) {
      registerInlineEditor(e.detail);
    });
    document.addEventListener("emdash:editorial-open", function(e) {
      var target = inlineEditorTarget(e.detail);
      if (!target) return;
      var detail = e.detail;
      var request = detail.draft && detail.draft.anchor ? { draft: { anchor: detail.draft.anchor } } : { threadId: detail.threadId };
      if (detail.position && typeof detail.position.getBoundingClientRect === "function") request.position = detail.position;
      if (detail.returnFocus instanceof HTMLElement) request.returnFocus = detail.returnFocus;
      if (Array.isArray(detail.threadIds)) {
        request.threadIds = detail.threadIds.filter(function(id) { return typeof id === "string"; });
      }
      openComments(target, request);
    });
    document.addEventListener("emdash:editorial-anchors-changed", function(e) {
      var detail = e.detail;
      var entry = detail && commentEntries.get(entryKey(detail.collection, detail.id));
      if (entry && entry.state === "done") loadEntryThreads(entry);
    });

    document.addEventListener("mouseover", function(e) {
      var node = e.target;
      if (!node || !node.closest) return;
      var trigger = node.closest(".emdash-cm-trigger");
      var target = null;
      if (trigger) {
        target = commentTargets.find(function(candidate) { return candidate.button === trigger; }) || null;
      } else if (!node.closest("[data-emdash-comments]")) {
        target = commentTargetFor(node);
      } else {
        return;
      }
      setHoveredCommentTarget(target);
    });

    document.addEventListener("focusin", function(e) {
      var node = e.target;
      if (!node || !node.closest || node.closest(".emdash-cm-trigger, [data-emdash-comments]")) return;
      setFocusedCommentTarget(commentTargetFor(node));
    });
    document.addEventListener("focusout", function(e) {
      if (!e.relatedTarget) setFocusedCommentTarget(null);
    });

    document.addEventListener("scroll", scheduleCommentLayout, { capture: true, passive: true });
    window.addEventListener("resize", scheduleCommentLayout);
    window.addEventListener("load", scheduleCommentLayout);
    // Inline editors hydrate after this script; any already on the page announce themselves.
    document.dispatchEvent(new CustomEvent("emdash:editorial-comments-start"));
  }

  if (isEditMode) {
    startEditorialComments();
  }

  updateStatus();
})();
`;

export function renderToolbar(config: ToolbarConfig): string {
	const { editMode, isPreview, actionToken = "", labels, hidden = false } = config;

	return `
<!-- EmDash Visual Editing Toolbar -->
<div id="emdash-toolbar" data-edit-mode="${editMode}" data-preview="${isPreview}" data-action-token="${escapeHtml(actionToken)}" data-labels="${escapeHtml(JSON.stringify(labels))}"${hidden ? " hidden" : ""}>
  <div class="emdash-tb-inner">
    <span class="emdash-tb-logo">EmDash</span>

    <div class="emdash-tb-divider"></div>

    <label class="emdash-tb-toggle" title="${escapeHtml(labels.editMode)}">
      <input type="checkbox" id="emdash-edit-toggle" ${editMode ? "checked" : ""} />
      <span class="emdash-tb-toggle-track">
        <span class="emdash-tb-toggle-thumb"></span>
      </span>
      <span class="emdash-tb-toggle-label">${escapeHtml(labels.editMode)}</span>
    </label>

    <span class="emdash-tb-status" id="emdash-tb-status"></span>

    <span class="emdash-tb-save-status" id="emdash-tb-save-status"></span>

    <a class="emdash-tb-admin emdash-tb-hidden" id="emdash-tb-admin" href="#" title="${escapeHtml(labels.openInAdmin)}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
    </a>

    <button class="emdash-tb-publish emdash-tb-hidden" id="emdash-tb-publish">${escapeHtml(labels.publish)}</button>

    <button class="emdash-tb-dismiss" id="emdash-tb-dismiss" title="${escapeHtml(labels.hideToolbar)}" aria-label="${escapeHtml(labels.hideToolbar)}">&times;</button>
  </div>
</div>

<style>${TOOLBAR_STYLE}</style>

<script>${TOOLBAR_SCRIPT}</script>
`;
}
