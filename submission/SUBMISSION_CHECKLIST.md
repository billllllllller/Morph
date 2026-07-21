# OpenAI Build Week Submission Checklist

Do not submit until every required item below is complete. The official website and rules remain the source of truth.

## Official references and submission values

| Item | Value |
| --- | --- |
| Challenge overview | https://openai.devpost.com/ |
| Official rules | https://openai.devpost.com/rules |
| Official FAQ | https://openai.devpost.com/details/faqs |
| Submission deadline | **July 21, 2026 at 5:00 PM PDT** (`2026-07-21T17:00:00-07:00`) |
| Judging period | July 22, 2026 at 10:00 AM PDT through **August 5, 2026 at 5:00 PM PDT** |
| Category | **Apps for Your Life** |
| Repository URL | `[PASTE_GITHUB_REPOSITORY_URL]` |
| Public YouTube URL | `[PASTE_PUBLIC_YOUTUBE_URL]` |
| Working demo URL | `[PASTE_REAL_DEPLOYMENT_URL_IF_ONE_EXISTS]` — otherwise do not invent one; provide the repository test build and `submission/JUDGE_GUIDE.md` |
| Primary Codex Session ID | `[PASTE_PRIMARY_SESSION_ID_SHOWN_BY_CODEX_/status]` |
| Submitted commit SHA/tag | `[PASTE_IMMUTABLE_SUBMISSION_COMMIT_OR_TAG]` |
| Repository license | `[PASTE_LICENSE_NAME_AND_LINK]` |

## Eligibility and project identity

- [ ] The entrant has joined OpenAI Build Week on Devpost and satisfies the official age, residence, and conflict-of-interest requirements.
- [ ] The project title is **Morph** and the selected single category is **Apps for Your Life**.
- [ ] The project description accurately presents a consumer outcome: visible Workflow, purpose-built Experience, exact-effect approval, readback verification, and Receipt.
- [ ] The description clearly labels Calendar, Trip, and GitHub providers as deterministic local demo adapters; it does not claim a real calendar connection, live GitHub search, or arbitrary-goal generation.
- [ ] All included third-party libraries, data, names, screenshots, music, and other materials are authorized and comply with their licenses and applicable terms.

## Required Codex and GPT-5.6 evidence

- [ ] Codex was used for meaningful core implementation, not only submission copy or cosmetic changes.
- [ ] GPT-5.6 was used meaningfully for a real part of the project, not incidentally or decoratively.
- [ ] The README explains specifically where Codex accelerated the work, what it implemented or tested, and which product/engineering decisions remained human decisions.
- [ ] The README explains exactly how GPT-5.6 is integrated and what it does. It distinguishes the optional Sentra runtime-Agent path from the deterministic Trip/GitHub core demos.
- [ ] The stated GPT-5.6 model identifier and actual configured run evidence agree; no model usage is claimed without a real run or timestamped record.
- [ ] In the primary Codex task, run `/status` and paste the resulting primary `/feedback` Session ID into `[PASTE_PRIMARY_SESSION_ID_SHOWN_BY_CODEX_/status]` above and the Devpost field.
- [ ] The selected Session ID is the task where the majority of core functionality was built, not a submission-only or test conversation.
- [ ] Timestamped Codex task history, model/run evidence, and the submitted commit are retained through judging.

## Public demo video — hard requirement

- [ ] The final video is **3:00 or shorter**; target 2:50–2:55 because judges are not required to watch beyond three minutes.
- [ ] The video is uploaded to YouTube with visibility set to **Public**, not Private or Unlisted.
- [ ] The video contains a clear recording of the working product, not only slides, mockups, or architecture diagrams.
- [ ] The video has audible narration explaining all three required topics: what Morph does, how Codex was used, and how GPT-5.6 was used/integrated.
- [ ] The narration is specific about Codex's workflow and key decisions; it does not merely say “Codex generated the backend.”
- [ ] The video is in English. If any portion is not English, a complete English translation is supplied as part of the submission materials.
- [ ] The video does not reveal API keys, bearer tokens, `.env` files, local secret stores, browser storage, terminal history, personal accounts, or private notifications.
- [ ] The video contains no unauthorized copyrighted music, logos, trademarks, screenshots, or other third-party material.
- [ ] The YouTube URL has been tested in a signed-out/private browser window and pasted into `[PASTE_PUBLIC_YOUTUBE_URL]` above and Devpost.
- [ ] The demonstrated behavior exactly matches the submitted commit and the claims in the project description.

## Repository access and licensing — hard requirement

Complete one, and only one, repository-access path:

- [ ] **Public path:** the GitHub repository is public and includes an explicit relevant `LICENSE` file.
- [ ] **Private path:** the private repository has been shared with both `testing@devpost.com` and `build-week-event@openai.com` with sufficient access for cloning and testing through the judging period.

Then confirm:

- [ ] `[PASTE_GITHUB_REPOSITORY_URL]` resolves in a signed-out browser for a public repository, or from the invited judge accounts for a private repository.
- [ ] The repository default branch points at `[PASTE_IMMUTABLE_SUBMISSION_COMMIT_OR_TAG]`.
- [ ] A fresh clone succeeds with the exact commands in `submission/JUDGE_GUIDE.md`.
- [ ] `npm ci`, `npm run check`, `npm run dev`, the health request, and `POST /api/v1/demo/bootstrap` have been tested from that fresh clone.
- [ ] Both Seattle Trip Planner paths have been tested: reject produces no write; approve produces the independently read-back verified Receipt.
- [ ] GitHub Trend Analyst has been tested with the judge-guide inputs and completes as a verified read-only run without approval.
- [ ] If a real hosted demo is supplied, it is free to access, contains no private credentials, and remains available through **August 5, 2026 at 5:00 PM PDT**.
- [ ] If there is no real hosted deployment, no URL has been invented; the repository is presented as the functioning test build and the judge guide is linked prominently.

## README and testing instructions — hard requirement

- [ ] README setup requirements specify Node.js 22.5+, npm, service URLs, and the credential-free demo path.
- [ ] README includes the exact bootstrap command and explains the seeded sample data: three sources, eight active Capabilities, and two published Workflow/Experience releases.
- [ ] README tells judges exactly how to run and test Trip and GitHub, or links prominently to `submission/JUDGE_GUIDE.md`.
- [ ] README documents Codex collaboration, GPT-5.6 integration, key decisions, Build Week provenance, and deliberate V1 limitations.
- [ ] README does not imply that the deterministic Trip demo is driven by GPT-5.6 or Sentra.
- [ ] README includes the chosen license and links to `LICENSE` when the repository is public.
- [ ] All README relative links work on GitHub, including submission materials and the optional Sentra bridge guide.

## Existing-versus-new provenance — hard requirement when prior work existed

- [ ] The submission states that the pre-Build-Week work was the Morph product/architecture exploration and the separately developed Sentra Agent.
- [ ] The submission states that the pre-existing Sentra source is not vendored as newly built Morph code.
- [ ] The submission enumerates what was newly implemented or meaningfully extended during July 13–21: Morph core, React UI, SDKs, deterministic demos, Sentra–Morph Bridge, tests, and documentation.
- [ ] The consolidated July 21 initial commit is explained honestly; it is not presented as a complete incremental Git history.
- [ ] Timestamped Codex task history and any GPT-5.6 run evidence are retained as the supporting development record.
- [ ] All third-party and pre-existing code/data are disclosed and comply with applicable licenses.

## Secret, privacy, and security release gate

- [ ] The TokenRouter/API credential previously pasted during development has been revoked or rotated. The replacement has never been committed, placed in documentation, or shown in the video.
- [ ] All other API keys, Agent bootstrap tokens, signing secrets, cookies, CSRF values, personal paths, and test-account credentials have been reviewed and rotated where necessary.
- [ ] `.env`, `.env.local`, `.morph/`, databases, logs, coverage, `node_modules/`, and build output remain excluded from Git; only placeholder `.env.example` files are tracked.
- [ ] The current tree and complete Git history have both been scanned for secrets using an established scanner or an equivalent manual review. Example checks:

  ```bash
  git status --short
  git ls-files
  git grep -nE 'sk-[A-Za-z0-9_-]{16,}|Bearer[[:space:]]+[A-Za-z0-9._-]{16,}'
  ```

- [ ] Any scanner finding has been investigated; deleting a secret only from the latest file is not considered sufficient if it exists in Git history.
- [ ] No personal calendar, real account data, private Sentra event data, or production provider metadata is included in the repository, video, sample database, screenshots, or logs.
- [ ] The public demo does not expose the localhost-only trusted approval boundary to the internet.

## Devpost form and final freeze

- [ ] Every required Devpost field is complete: category, English project description, repository URL, public YouTube URL, testing/access information, and primary Codex Session ID.
- [ ] The project description and video explicitly cover both Codex and GPT-5.6 and remain truthful about which path each one powers.
- [ ] The repository URL, video URL, and any real demo URL have been opened from a signed-out/private browser.
- [ ] The final repository commit/tag, YouTube upload, and Devpost text all describe the same build.
- [ ] The project remains free and accessible for testing throughout the official judging period ending August 5, 2026 at 5:00 PM PDT.
- [ ] The submission is finalized before **July 21, 2026 at 5:00 PM PDT**; do not rely on post-deadline edits.
- [ ] A private copy of the submitted Devpost text, URLs, commit SHA/tag, Session ID, and confirmation screen has been retained.
