/**
 * How long the consent page must have been in front of the user before Approve
 * responds. Longer than the double-click interval desktops accept (about half
 * a second by default).
 */
export const APPROVE_GUARD_MS = 1000;

/**
 * Approve responds only once the page has been visible and focused for
 * APPROVE_GUARD_MS without a pointer or key press; a press before that starts
 * the wait again. Deny always works.
 *
 * Approve is rendered `disabled`, so it stays unusable wherever this script does
 * not run. The script swaps that for `aria-disabled` because browsers differ on
 * whether a disabled control reports the presses that restart the wait. It is
 * served from APPROVE_GUARD_PATH rather than inline so that it also runs under a
 * site-wide `script-src 'self'`.
 */
export const APPROVE_GUARD_SCRIPT = `(function () {
  var approve = document.querySelector("button.approve");
  var status = document.querySelector("#approve-status");
  var help = document.querySelector("#approve-help");
  var ready = false;
  var timer;
  approve.disabled = false;
  if (help) help.remove();
  function restart() {
    clearTimeout(timer);
    ready = false;
    approve.setAttribute("aria-disabled", "true");
    approve.removeAttribute("data-filling");
    if (status) status.textContent = "";
    if (document.visibilityState === "visible" && document.hasFocus()) {
      // Reading the width restarts the fill from empty.
      void approve.offsetWidth;
      approve.setAttribute("data-filling", "");
      timer = setTimeout(function () {
        ready = true;
        approve.removeAttribute("aria-disabled");
        approve.removeAttribute("data-filling");
        if (status) status.textContent = "You can now approve.";
      }, ${APPROVE_GUARD_MS});
    }
  }
  function press() { if (!ready) restart(); }
  document.addEventListener("visibilitychange", restart);
  window.addEventListener("focus", restart);
  window.addEventListener("blur", restart);
  window.addEventListener("pageshow", restart);
  document.addEventListener("pointerdown", press, true);
  document.addEventListener("keydown", press, true);
  approve.addEventListener("click", function (event) { if (!ready) event.preventDefault(); });
  restart();
})();`;

/** Where the consent page loads APPROVE_GUARD_SCRIPT from, before Astro's base. */
export const APPROVE_GUARD_PATH = "/_emdash/oauth/authorize-guard";

let approveGuardVersion: Promise<string> | undefined;

/** A hex SHA-256 of APPROVE_GUARD_SCRIPT, so each version has its own cacheable URL. */
export function getApproveGuardVersion(): Promise<string> {
	approveGuardVersion ??= crypto.subtle
		.digest("SHA-256", new TextEncoder().encode(APPROVE_GUARD_SCRIPT))
		.then((digest) =>
			Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""),
		);
	return approveGuardVersion;
}
