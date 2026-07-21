/**
 * Produces the self-contained UI for the read-only GitHub discovery demo.
 *
 * The document intentionally has no network client. It can only submit a
 * typed `github.discover` proposal to its Morph host and render the safe result
 * projection returned by that host.
 */
export function renderGithubDiscoveryExperienceBundle(artifactId: string): string {
  return renderGithubDiscoveryExperienceBundleDocument(artifactId, "sandbox-click");
}

/** Keeps bundles published before sandbox-safe click bridging verifiable. */
export function renderLegacyGithubDiscoveryExperienceBundle(artifactId: string): string {
  return renderGithubDiscoveryExperienceBundleDocument(artifactId, "form-submit");
}

function renderGithubDiscoveryExperienceBundleDocument(
  artifactId: string,
  submissionMode: "sandbox-click" | "form-submit"
): string {
  const encodedArtifactId = inlineJson(artifactId);
  const submitHandlerStart = submissionMode === "sandbox-click"
    ? '    const submitAction = (event) => {'
    : '    form.addEventListener("submit", (event) => {';
  const submitHandlerEnd = submissionMode === "sandbox-click"
    ? `    };

    // The sandbox has no allow-forms capability. The click is translated into
    // a typed host proposal instead of permitting browser-level form egress.
    form.addEventListener("submit", submitAction);
    button.addEventListener("click", submitAction);`
    : "    });";
  const requestSessionDeclaration = submissionMode === "sandbox-click"
    ? `
    const requestSessionId = Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) => part.toString(36)).join("");`
    : "";
  const requestIdAssignment = submissionMode === "sandbox-click"
    ? '      pendingRequestId = artifactId + ":github.discover:" + requestSessionId + ":" + String(++sequence);'
    : '      pendingRequestId = artifactId + ":github.discover:" + String(++sequence);';
  const guardrailText = submissionMode === "sandbox-click"
    ? "This read-only demo uses a deterministic GitHub-shaped snapshot. The interface cannot contact GitHub directly or approve external changes."
    : "This is a read-only workflow. The interface cannot contact GitHub directly or approve external changes.";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; object-src 'none'; media-src 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Morph GitHub Discovery</title>
  <style>
    :root {
      color-scheme: light;
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #1d1d1b;
      background: #fff;
    }
    * { box-sizing: border-box; }
    body { margin: 0; min-width: 0; background: #fff; }
    button, input, select { font: inherit; }
    main { width: min(100%, 780px); margin: 0 auto; padding: 30px; }
    .shell { min-width: 0; }
    header { padding-bottom: 22px; border-bottom: 1px solid #e8e8e3; }
    .eyebrow {
      margin: 0 0 7px;
      color: #5b5bd6;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: .1em;
      text-transform: uppercase;
    }
    h1 { margin: 0; font-size: clamp(27px, 5vw, 36px); line-height: 1.08; letter-spacing: -.04em; }
    .lede { max-width: 620px; margin: 10px 0 0; color: #666660; font-size: 14px; line-height: 1.55; }
    form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 15px; padding: 22px 0 18px; }
    label { display: grid; gap: 6px; min-width: 0; color: #3f3f3b; font-size: 12px; font-weight: 650; }
    label.wide { grid-column: 1 / -1; }
    input, select {
      width: 100%;
      min-width: 0;
      border: 1px solid #d9d9d3;
      border-radius: 9px;
      padding: 11px 12px;
      color: #1c1c1a;
      background: #fff;
      outline: none;
    }
    input::placeholder { color: #9a9a93; }
    input:focus, select:focus { border-color: #7777d9; box-shadow: 0 0 0 3px rgba(91,91,214,.10); }
    .hint { color: #85857e; font-size: 11px; font-weight: 450; line-height: 1.4; }
    .actions {
      display: flex;
      grid-column: 1 / -1;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-top: 3px;
    }
    .guardrail { max-width: 440px; color: #777770; font-size: 12px; line-height: 1.45; }
    button {
      flex: 0 0 auto;
      border: 0;
      border-radius: 9px;
      padding: 11px 17px;
      color: #fff;
      background: #1f1f1c;
      font-weight: 650;
      cursor: pointer;
    }
    button:hover { background: #363631; }
    button:focus-visible { outline: 3px solid rgba(91,91,214,.22); outline-offset: 2px; }
    button:disabled { cursor: wait; opacity: .52; }
    .status {
      margin: 0;
      border: 1px solid #e6e6e0;
      border-radius: 9px;
      padding: 11px 12px;
      color: #5f5f59;
      background: #fafaf8;
      font-size: 12px;
      line-height: 1.45;
    }
    .status[data-tone="success"] { border-color: #dceadd; color: #2e6c45; background: #f3f8f4; }
    .status[data-tone="error"] { border-color: #efdddd; color: #8a3838; background: #fbf3f3; }
    .results { display: none; padding-top: 24px; }
    .results.is-visible { display: block; }
    .results-heading { display: flex; align-items: end; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
    .results-heading h2 { margin: 0; font-size: 19px; letter-spacing: -.025em; }
    .results-heading p { max-width: 580px; margin: 5px 0 0; color: #6f6f68; font-size: 12px; line-height: 1.5; }
    .result-count { flex: 0 0 auto; color: #777770; font-size: 11px; }
    .repository-list { display: grid; gap: 9px; margin: 0; padding: 0; list-style: none; }
    .repository {
      display: grid;
      grid-template-columns: 34px minmax(0, 1fr);
      gap: 12px;
      border: 1px solid #e7e7e2;
      border-radius: 11px;
      padding: 14px;
      background: #fff;
    }
    .rank {
      display: grid;
      width: 30px;
      height: 30px;
      place-items: center;
      border-radius: 8px;
      color: #5b5bd6;
      background: #f1f1fb;
      font-size: 11px;
      font-weight: 750;
    }
    .repository-main { min-width: 0; }
    .repository-title { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
    .repository-title strong { overflow-wrap: anywhere; font-size: 14px; letter-spacing: -.01em; }
    .stars { flex: 0 0 auto; color: #595952; font-size: 11px; font-weight: 650; }
    .description { margin: 5px 0 0; color: #666660; font-size: 12px; line-height: 1.5; }
    .metadata { display: flex; flex-wrap: wrap; gap: 6px 12px; margin-top: 9px; color: #85857e; font-size: 10px; }
    .analysis { margin-top: 10px; border-left: 2px solid #d9d9f4; padding-left: 10px; color: #494943; font-size: 11px; line-height: 1.5; }
    .signals { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
    .signal { border-radius: 999px; padding: 3px 7px; color: #575751; background: #f3f3f0; font-size: 9px; font-weight: 650; }
    .empty-result { border: 1px dashed #d9d9d3; border-radius: 11px; padding: 24px; color: #777770; text-align: center; font-size: 12px; }
    @media (max-width: 600px) {
      main { padding: 22px 18px; }
      form { grid-template-columns: 1fr; }
      label.wide, .actions { grid-column: 1; }
      .actions { align-items: stretch; flex-direction: column-reverse; }
      button { width: 100%; }
      .results-heading { align-items: start; flex-direction: column; }
    }
  </style>
</head>
<body>
  <main>
    <section class="shell" aria-labelledby="experience-title">
      <header>
        <p class="eyebrow">Morph Experience</p>
        <h1 id="experience-title">Find GitHub projects worth your attention</h1>
        <p class="lede">Search a recent window, rank the strongest repositories, and turn public signals into a concise, deterministic analysis.</p>
      </header>

      <form id="discovery-form" novalidate>
        <label class="wide">Topic
          <input name="topic" required minlength="2" maxlength="80" autocomplete="off" placeholder="agentic workflows">
          <span class="hint">A technology, problem space, or ecosystem keyword.</span>
        </label>
        <label>Language
          <input name="language" maxlength="40" autocomplete="off" placeholder="TypeScript">
        </label>
        <label>Recent activity
          <select name="lookbackDays">
            <option value="7">Last 7 days</option>
            <option value="30" selected>Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="180">Last 180 days</option>
          </select>
        </label>
        <label>Results
          <select name="limit">
            <option value="3">Top 3</option>
            <option value="5" selected>Top 5</option>
            <option value="8">Top 8</option>
            <option value="10">Top 10</option>
          </select>
        </label>
        <div class="actions">
          <span class="guardrail">${guardrailText}</span>
          <button id="submit-button" type="submit" disabled>Discover projects</button>
        </div>
      </form>

      <p id="status" class="status" role="status" aria-live="polite">Connecting to the Morph host…</p>

      <section id="results" class="results" aria-labelledby="results-title">
        <div class="results-heading">
          <div>
            <h2 id="results-title">Repository analysis</h2>
            <p id="result-summary"></p>
          </div>
          <span id="result-count" class="result-count"></span>
        </div>
        <ol id="repository-list" class="repository-list"></ol>
      </section>
    </section>
  </main>

  <script>
  (() => {
    "use strict";
    const artifactId = ${encodedArtifactId};
    const protocol = "1";
    const form = document.getElementById("discovery-form");
    const button = document.getElementById("submit-button");
    const status = document.getElementById("status");
    const results = document.getElementById("results");
    const resultSummary = document.getElementById("result-summary");
    const resultCount = document.getElementById("result-count");
    const repositoryList = document.getElementById("repository-list");
    let state = "initializing";
    let sequence = 0;
    let pendingRequestId = null;${requestSessionDeclaration}

    const send = (message) => window.parent.postMessage(message, "*");
    const envelope = (type) => ({ channel: "morph-experience", protocol, artifactId, type });
    const show = (message, tone) => {
      status.textContent = message;
      status.dataset.tone = tone || "neutral";
    };
    const asRecord = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const first = (record, keys, fallback) => {
      for (const key of keys) {
        if (record[key] !== undefined && record[key] !== null && record[key] !== "") return record[key];
      }
      return fallback;
    };
    const text = (value, fallback = "") => typeof value === "string" ? value : value == null ? fallback : String(value);
    const number = (value) => typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
    const formatNumber = (value) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(number(value));
    const formatDate = (value) => {
      const parsed = Date.parse(text(value));
      return Number.isFinite(parsed)
        ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(parsed))
        : "";
    };

    const setState = (nextState) => {
      if (typeof nextState !== "string") return;
      state = nextState;
      button.disabled = state !== "ready";
      if (state === "ready") show("Ready. Morph will run this public-data workflow without an approval step.");
      else if (state === "running" || state === "verifying") show("Searching and analyzing repositories…");
      else if (state === "stopped") show("Analysis complete. The ranked result is integrity-bound to this run.", "success");
      else if (state === "waiting_for_approval") show("This read-only workflow unexpectedly paused for approval.", "error");
    };

    const appendText = (parent, tag, className, value) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      node.textContent = text(value);
      parent.appendChild(node);
      return node;
    };

    const analysisText = (repository) => {
      const raw = first(repository, ["analysis", "insight", "rationale", "summary"], "");
      if (typeof raw === "string") return raw;
      if (Array.isArray(raw)) return raw.map((item) => text(item)).filter(Boolean).join(" · ");
      if (raw && typeof raw === "object") {
        return Object.entries(raw).map(([key, value]) => key.replaceAll("_", " ") + ": " + text(value)).join(" · ");
      }
      return "";
    };

    const renderResult = (rawResult) => {
      const result = asRecord(rawResult);
      const repositories = Array.isArray(result.repositories)
        ? result.repositories
        : Array.isArray(result.items)
          ? result.items
          : Array.isArray(result.ranking)
            ? result.ranking
            : [];
      const summary = text(first(result, ["summary", "analysisSummary", "overview"], "Morph ranked the matching repositories using public activity and adoption signals."));

      repositoryList.replaceChildren();
      resultSummary.textContent = summary;
      resultCount.textContent = repositories.length + (repositories.length === 1 ? " project" : " projects");
      results.classList.add("is-visible");

      if (!repositories.length) {
        appendText(repositoryList, "li", "empty-result", "No repositories matched this search window. Try a broader topic or a longer activity range.");
        return;
      }

      repositories.forEach((rawRepository, index) => {
        const repository = asRecord(rawRepository);
        const item = document.createElement("li");
        item.className = "repository";
        appendText(item, "span", "rank", String(first(repository, ["rank"], index + 1)).padStart(2, "0"));

        const main = document.createElement("div");
        main.className = "repository-main";
        const heading = document.createElement("div");
        heading.className = "repository-title";
        appendText(heading, "strong", "", first(repository, ["fullName", "full_name", "name"], "Unnamed repository"));
        appendText(heading, "span", "stars", "★ " + formatNumber(first(repository, ["stars", "stargazersCount", "stargazers_count"], 0)));
        main.appendChild(heading);

        const description = text(first(repository, ["description"], "No description provided."));
        appendText(main, "p", "description", description);

        const metadata = document.createElement("div");
        metadata.className = "metadata";
        const language = text(first(repository, ["language"], ""));
        const pushedAt = formatDate(first(repository, ["pushedAt", "pushed_at", "updatedAt", "updated_at"], ""));
        const forks = number(first(repository, ["forks", "forksCount", "forks_count"], 0));
        const score = first(repository, ["score", "analysisScore", "analysis_score"], "");
        if (language) appendText(metadata, "span", "", language);
        if (pushedAt) appendText(metadata, "span", "", "Active " + pushedAt);
        if (forks) appendText(metadata, "span", "", formatNumber(forks) + " forks");
        if (score !== "") appendText(metadata, "span", "", "Signal score " + text(score));
        if (metadata.childNodes.length) main.appendChild(metadata);

        const insight = analysisText(repository);
        if (insight) appendText(main, "p", "analysis", insight);

        const rawSignals = first(repository, ["signals", "highlights", "reasons"], []);
        const signals = Array.isArray(rawSignals)
          ? rawSignals.map((item) => text(item)).filter(Boolean).slice(0, 5)
          : [];
        if (signals.length) {
          const signalList = document.createElement("div");
          signalList.className = "signals";
          signals.forEach((signal) => appendText(signalList, "span", "signal", signal));
          main.appendChild(signalList);
        }

        item.appendChild(main);
        repositoryList.appendChild(item);
      });
    };

    const readResult = (payload) => {
      const safePayload = asRecord(payload);
      if (safePayload.result && typeof safePayload.result === "object") return safePayload.result;
      const task = asRecord(safePayload.task);
      return task.result && typeof task.result === "object" ? task.result : undefined;
    };

${submitHandlerStart}
      event.preventDefault();
      if (state !== "ready" || !form.reportValidity()) return;
      const fields = new FormData(form);
      const topic = text(fields.get("topic")).trim();
      const language = text(fields.get("language")).trim();
      const lookbackDays = Number(fields.get("lookbackDays"));
      const limit = Number(fields.get("limit"));
${requestIdAssignment}
      state = "submitting";
      button.disabled = true;
      show("Preparing the read-only discovery workflow…");
      results.classList.remove("is-visible");
      send({
        ...envelope("action"),
        requestId: pendingRequestId,
        actionId: "github.discover",
        payload: {
          goal: "Find and analyze recently active GitHub repositories about " + topic,
          input: {
            topic,
            ...(language ? { language } : {}),
            lookbackDays,
            limit
          },
          constraints: {
            readOnly: true,
            maxResults: limit
          }
        }
      });
${submitHandlerEnd}

    window.addEventListener("message", (event) => {
      if (event.source !== window.parent) return;
      const message = event.data;
      if (!message || typeof message !== "object" || message.channel !== "morph-host" || message.protocol !== protocol || message.artifactId !== artifactId) return;

      if (message.type === "init" || message.type === "state") {
        const payload = asRecord(message.payload);
        const result = readResult(payload);
        if (result) renderResult(result);
        setState(payload.state);
        return;
      }

      if (message.type !== "action-result" || message.requestId !== pendingRequestId) return;
      pendingRequestId = null;
      const payload = asRecord(message.payload);
      if (message.ok) {
        const result = readResult(payload);
        if (result) renderResult(result);
        setState(typeof payload.state === "string" ? payload.state : result ? "stopped" : "running");
      } else {
        state = "ready";
        button.disabled = false;
        const error = asRecord(message.error);
        show(typeof error.message === "string" ? error.message : "The discovery workflow could not be started.", "error");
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
