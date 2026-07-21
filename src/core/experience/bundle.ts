import { sha256 } from "../lib/hash.js";
import {
  renderGithubDiscoveryExperienceBundle,
  renderLegacyGithubDiscoveryExperienceBundle
} from "./github-bundle.js";

export const MORPH_EXPERIENCE_PROTOCOL = "1" as const;
export const MORPH_RUNTIME_SDK_ABI = "1" as const;

export const EXPERIENCE_CSP = [
  "default-src 'none'",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src 'none'",
  "font-src 'none'",
  "object-src 'none'",
  "media-src 'none'",
  "frame-ancestors 'self'"
].join("; ");

export function experienceBundleContentHash(content: string): string {
  return sha256(content);
}

/**
 * Produces a content-addressed, self-contained V1 Experience. The document has
 * no network client and can only propose a typed action to its parent frame.
 * Provider access and trusted approval remain server/host responsibilities.
 */
export function renderTripExperienceBundle(artifactId: string): string {
  return renderTripExperienceBundleDocument(artifactId, "quiet-locale-stable-date", "sandbox-click");
}

/** Locale-stable renderer published before the quiet visual pass. */
export function renderLocaleStableTripExperienceBundle(artifactId: string): string {
  return renderTripExperienceBundleDocument(artifactId, "locale-stable-date", "sandbox-click");
}

/**
 * Keeps already-published V1 bundles verifiable after the date control moved
 * away from browser-localized native chrome.
 */
export function renderLegacyTripExperienceBundle(artifactId: string): string {
  return renderTripExperienceBundleDocument(artifactId, "native-date", "sandbox-click");
}

/** Exact pre-bridge renderer retained for immutable, content-addressed bundles. */
export function renderFormSubmitTripExperienceBundle(
  artifactId: string,
  renderer: "native-date" | "locale-stable-date" | "quiet-locale-stable-date" = "quiet-locale-stable-date"
): string {
  return renderTripExperienceBundleDocument(artifactId, renderer, "form-submit");
}

export function isSupportedTripExperienceBundle(content: string, artifactId: string): boolean {
  return (
    content === renderTripExperienceBundle(artifactId) ||
    content === renderLocaleStableTripExperienceBundle(artifactId) ||
    content === renderLegacyTripExperienceBundle(artifactId) ||
    content === renderFormSubmitTripExperienceBundle(artifactId, "quiet-locale-stable-date") ||
    content === renderFormSubmitTripExperienceBundle(artifactId, "locale-stable-date") ||
    content === renderFormSubmitTripExperienceBundle(artifactId, "native-date")
  );
}

export function isSupportedExperienceBundle(
  content: string,
  artifactId: string,
  uiKind: "trip-planner" | "generic-workflow"
): boolean {
  return uiKind === "generic-workflow"
    ? content === renderGithubDiscoveryExperienceBundle(artifactId)
      || content === renderLegacyGithubDiscoveryExperienceBundle(artifactId)
    : isSupportedTripExperienceBundle(content, artifactId);
}

function renderTripExperienceBundleDocument(
  artifactId: string,
  renderer: "native-date" | "locale-stable-date" | "quiet-locale-stable-date",
  submissionMode: "sandbox-click" | "form-submit"
): string {
  const encodedArtifactId = inlineJson(artifactId);
  const startDateInput = renderer === "native-date"
    ? '<input name="startDate" type="date" required>'
    : '<input name="startDate" type="text" required inputmode="numeric" autocomplete="off" maxlength="10" placeholder="YYYY-MM-DD" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}">';
  const endDateInput = renderer === "native-date"
    ? '<input name="endDate" type="date" required>'
    : '<input name="endDate" type="text" required inputmode="numeric" autocomplete="off" maxlength="10" placeholder="YYYY-MM-DD" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}">';
  const quietVisualOverrides = renderer === "quiet-locale-stable-date" ? `
    :root { font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1c1c1a; background: #fff; }
    body { background: #fff; }
    main { width: min(100%, 760px); padding: 30px; }
    .shell { overflow: visible; border: 0; border-radius: 0; background: #fff; box-shadow: none; }
    header { padding: 0 0 22px; background: #fff; border-bottom: 1px solid #e8e8e3; }
    .eyebrow { margin-bottom: 7px; color: #5b5bd6; font-size: 10px; font-weight: 650; letter-spacing: .1em; }
    h1 { font-size: clamp(27px, 5vw, 36px); font-weight: 650; letter-spacing: -.04em; }
    .lede { max-width: 610px; margin-top: 10px; color: #666660; font-size: 14px; line-height: 1.55; }
    form { gap: 15px; padding: 22px 0 18px; }
    label { gap: 6px; color: #3f3f3b; font-size: 12px; font-weight: 600; }
    input { border-color: #d9d9d3; border-radius: 9px; padding: 11px 12px; color: #1c1c1a; }
    input::placeholder { color: #9a9a93; }
    input:focus { border-color: #7777d9; box-shadow: 0 0 0 3px rgba(91,91,214,.10); }
    .hint, .guardrail { color: #777770; }
    button { border-radius: 9px; padding: 11px 17px; background: #1f1f1c; font-weight: 600; }
    button:hover { background: #363631; }
    .status { margin: 0; border: 1px solid #e6e6e0; border-radius: 9px; padding: 11px 12px; color: #5f5f59; background: #fafaf8; font-size: 12px; }
    .status[data-tone="success"] { color: #2e6c45; background: #f3f8f4; }
    .status[data-tone="error"] { color: #8a3838; background: #fbf3f3; }
    @media (max-width: 600px) { main { padding: 22px 18px; } .shell { min-height: 0; } header, form { padding-left: 0; padding-right: 0; } .status { margin: 0; } }
  ` : "";
  const submitHandlerStart = submissionMode === "sandbox-click"
    ? '    const submitAction = (event) => {'
    : '    form.addEventListener("submit", (event) => {';
  const submitHandlerEnd = submissionMode === "sandbox-click"
    ? `    };

    // The host deliberately omits the iframe sandbox's allow-forms token.
    // Handle the user gesture in script so the Experience can only propose a
    // typed host action and can never navigate or submit data on its own.
    form.addEventListener("submit", submitAction);
    button.addEventListener("click", submitAction);`
    : "    });";
  const requestSessionDeclaration = submissionMode === "sandbox-click"
    ? `
    const requestSessionId = Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) => part.toString(36)).join("");`
    : "";
  const requestIdAssignment = submissionMode === "sandbox-click"
    ? '      pendingRequestId = artifactId + ":trip.submit:" + requestSessionId + ":" + String(++sequence);'
    : '      pendingRequestId = artifactId + ":trip.submit:" + String(++sequence);';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; object-src 'none'; media-src 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Morph Trip Experience</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #17211b; background: #f4f7f2; }
    * { box-sizing: border-box; }
    body { margin: 0; min-width: 0; background: radial-gradient(circle at top left, #e6f4e9 0, #f4f7f2 44%, #edf1ec 100%); }
    main { width: min(100%, 760px); margin: 0 auto; padding: 28px 20px 34px; }
    .shell { overflow: hidden; border: 1px solid #d9e1d9; border-radius: 24px; background: rgba(255,255,255,.94); box-shadow: 0 18px 50px rgba(33,54,41,.10); }
    header { padding: 28px 30px 20px; border-bottom: 1px solid #e6ebe5; background: linear-gradient(135deg,#fafff9,#f0f7ef); }
    .eyebrow { margin: 0 0 8px; color: #39724b; font-size: 12px; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; }
    h1 { margin: 0; font-size: clamp(27px,5vw,40px); line-height: 1.08; letter-spacing: -.035em; }
    .lede { max-width: 580px; margin: 12px 0 0; color: #5c685f; font-size: 15px; line-height: 1.6; }
    form { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 18px; padding: 26px 30px 20px; }
    label { display: grid; gap: 7px; min-width: 0; color: #354239; font-size: 13px; font-weight: 680; }
    label.wide { grid-column: 1 / -1; }
    input { width: 100%; min-width: 0; border: 1px solid #ccd7ce; border-radius: 12px; padding: 12px 13px; color: #17211b; background: #fff; font: inherit; outline: none; }
    input:focus { border-color: #3d8557; box-shadow: 0 0 0 3px rgba(61,133,87,.13); }
    .hint { color: #78827b; font-size: 12px; font-weight: 450; }
    .actions { display: flex; align-items: center; justify-content: space-between; gap: 14px; grid-column: 1 / -1; padding-top: 4px; }
    button { border: 0; border-radius: 999px; padding: 12px 20px; color: #fff; background: #22633d; font: inherit; font-weight: 750; cursor: pointer; }
    button:hover { background: #194f30; }
    button:disabled { cursor: wait; opacity: .55; }
    .guardrail { color: #667269; font-size: 12px; line-height: 1.45; }
    .status { margin: 0 30px 28px; border-radius: 14px; padding: 12px 14px; color: #435047; background: #f0f4ef; font-size: 13px; line-height: 1.5; }
    .status[data-tone="success"] { color: #18572f; background: #e7f5e9; }
    .status[data-tone="error"] { color: #8a2f2f; background: #fbeaea; }
    @media (max-width: 600px) { main { padding: 0; } .shell { min-height: 100vh; border: 0; border-radius: 0; } header, form { padding-left: 20px; padding-right: 20px; } form { grid-template-columns: 1fr; } label.wide, .actions { grid-column: 1; } .actions { align-items: stretch; flex-direction: column-reverse; } button { width: 100%; } .status { margin-left: 20px; margin-right: 20px; } }${quietVisualOverrides}
  </style>
</head>
<body>
  <main>
    <section class="shell" aria-labelledby="experience-title">
      <header>
        <p class="eyebrow">Morph Experience</p>
        <h1 id="experience-title">Plan a trip you can review</h1>
        <p class="lede">Describe the trip. Morph will compile it into a deterministic workflow and hand consequential approval back to the trusted host.</p>
      </header>
      <form id="trip-form" novalidate>
        <label class="wide">Destination
          <input name="destination" required minlength="1" autocomplete="off" placeholder="Seattle">
        </label>
        <label>Start date
          ${startDateInput}
        </label>
        <label>End date
          ${endDateInput}
        </label>
        <label>Budget
          <input name="budget" type="number" required min="0" step="1" inputmode="decimal" placeholder="600">
        </label>
        <label>Calendar
          <input name="calendarName" autocomplete="off" placeholder="Personal">
        </label>
        <label class="wide">Interests
          <input name="interests" autocomplete="off" placeholder="food, neighborhoods, views">
          <span class="hint">Separate interests with commas.</span>
        </label>
        <label class="wide">Timezone
          <input name="timezone" autocomplete="off" placeholder="America/Los_Angeles">
        </label>
        <div class="actions">
          <span class="guardrail">This view can propose actions only. It cannot call a provider or approve an effect.</span>
          <button id="submit-button" type="submit" disabled>Prepare workflow</button>
        </div>
      </form>
      <p id="status" class="status" role="status" aria-live="polite">Connecting to the Morph host…</p>
    </section>
  </main>
  <script>
  (() => {
    "use strict";
    const artifactId = ${encodedArtifactId};
    const protocol = "1";
    const form = document.getElementById("trip-form");
    const button = document.getElementById("submit-button");
    const status = document.getElementById("status");
    let state = "initializing";
    let sequence = 0;
    let pendingRequestId = null;${requestSessionDeclaration}

    const send = (message) => window.parent.postMessage(message, "*");
    const envelope = (type) => ({ channel: "morph-experience", protocol, artifactId, type });
    const show = (message, tone) => {
      status.textContent = message;
      status.dataset.tone = tone || "neutral";
    };
    const setState = (nextState) => {
      if (typeof nextState !== "string") return;
      state = nextState;
      button.disabled = state !== "ready";
      if (state === "ready") show("Ready. Your submission will be validated by the Morph runtime.");
      else if (state === "waiting_for_approval") show("Workflow prepared. Review the exact effect in the trusted approval panel.", "success");
      else if (state === "running" || state === "verifying") show("The trusted runtime is processing the approved workflow.");
      else if (state === "stopped") show("The workflow finished. Review its receipt in the Morph host.", "success");
    };

${submitHandlerStart}
      event.preventDefault();
      if (state !== "ready" || !form.reportValidity()) return;
      const fields = new FormData(form);
      const destination = String(fields.get("destination") || "").trim();
      const budget = Number(fields.get("budget"));
      const input = {
        destination,
        startDate: String(fields.get("startDate") || ""),
        endDate: String(fields.get("endDate") || ""),
        budget,
        interests: String(fields.get("interests") || "").split(",").map((item) => item.trim()).filter(Boolean),
        calendarName: String(fields.get("calendarName") || "").trim(),
        timezone: String(fields.get("timezone") || "").trim()
      };
${requestIdAssignment}
      state = "submitting";
      button.disabled = true;
      show("Compiling the deterministic workflow…");
      send({
        ...envelope("action"),
        requestId: pendingRequestId,
        actionId: "trip.submit",
        payload: {
          goal: "Plan and schedule a controlled trip to " + destination,
          input,
          constraints: { maxBudget: budget }
        }
      });
${submitHandlerEnd}

    window.addEventListener("message", (event) => {
      if (event.source !== window.parent) return;
      const message = event.data;
      if (!message || typeof message !== "object" || message.channel !== "morph-host" || message.protocol !== protocol || message.artifactId !== artifactId) return;
      if (message.type === "init" || message.type === "state") {
        setState(message.payload && message.payload.state);
        return;
      }
      if (message.type !== "action-result" || message.requestId !== pendingRequestId) return;
      pendingRequestId = null;
      if (message.ok) {
        const resultState = message.payload && typeof message.payload.state === "string"
          ? message.payload.state
          : "waiting_for_approval";
        setState(resultState);
      } else {
        state = "ready";
        button.disabled = false;
        const detail = message.error && typeof message.error.message === "string" ? message.error.message : "The workflow could not be prepared.";
        show(detail, "error");
      }
    });

    send(envelope("ready"));
  })();
  </script>
</body>
</html>`;
}

function inlineJson(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}
