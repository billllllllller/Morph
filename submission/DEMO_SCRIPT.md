# Morph — OpenAI Build Week Demo Script

**Category:** Apps for Your Life
**Target runtime:** 2:50; hard stop at 2:55
**Main story:** Seattle Trip Planner
**Recording format:** 1920×1080, browser zoom 90–100%, narrated in one continuous take

## Exact demo input

Use these values exactly so the approval preview and narration stay aligned:

| Field | Value |
| --- | --- |
| Destination | `Seattle` |
| Start date | `2026-08-01` |
| End date | `2026-08-02` |
| Budget | `600` |
| Calendar | `Personal` |
| Interests | `food, neighborhoods, views` |
| Timezone | `America/Los_Angeles` |

The expected consequential effect is a calendar event titled **Trip to Seattle**, located in **Seattle**. Morph should stop at **Approval required**, then finish with **Verified by Morph** and the summary **Calendar event created and independently read back** after approval.

## Narrated shot-by-shot script

### 0:00–0:14 — Outcome first

**On screen:** Open Morph on **Workflow Studio**, with **Seattle Trip Planner** selected and the workflow graph visible.

**Narration:**
“AI agents are powerful, but their actions can feel opaque. Morph turns a goal into a visible workflow and a purpose-built interface, while keeping every consequential action reviewable, controlled, and verifiable.”

### 0:14–0:42 — Show the deterministic workflow

**On screen:** Slowly move across the graph. Pause on the parallel first stage, **Compile trip plan into a calendar event**, the **Trusted approval before the write** gate, **Create calendar event**, and **Verify calendar event**. Click one node to reveal **Selected step** details.

**Narration:**
“Here is a two-day Seattle trip workflow. Weather, places, and route context can run in parallel. Morph compiles those results into one calendar event, inserts a trusted approval boundary before the write, and declares read-after-write verification as part of the workflow—not as an afterthought. Every capability is version locked.”

### 0:42–1:00 — Check, publish, and hand off to Runs

**On screen:** Point to **Brief → Compose → Check → Publish**, the passed **Checks**, and **Version active**. Click **Open in Runs**. If recording a fresh unpublished project, click **Run checks**, then **Publish version**, then **Open in Runs**.

**Narration:**
“Production is explicit: brief, compose, check, and publish. Release checks replay the workflow without provider side effects. Publishing binds the workflow, interface, capability locks, and contracts into an immutable version. Now I’ll open that exact version in Runs.”

### 1:00–1:28 — Configure the generated Experience

**On screen:** Show **Choose → Configure → Approve → Verify** and select **Seattle Trip Planner** if needed. In **Plan a trip you can review**, enter the exact values above. Keep the guardrail visible, then click **Prepare workflow**.

**Narration:**
“The published Experience collects only the workflow’s declared inputs. I’ll plan Seattle from August first to second, with a six-hundred-dollar budget, my Personal calendar, and interests in food, neighborhoods, and views. This sandboxed interface can propose work, but it cannot call a provider or approve an effect.”

### 1:28–1:58 — Exact-effect approval

**On screen:** Wait for **Approval required**. Hold on **What will change**. Point to the title **Trip to Seattle**, dates, location **Seattle**, then briefly expand **More context** to show the binding. Collapse it and hover over **Approve and continue**.

**Narration:**
“Morph performs the permitted reads, prepares the plan, and stops before the calendar write. This trusted surface shows the exact effect: the event title, start and end, location, target operation, and an integrity-bound snapshot. Approval applies only to this input, account, and implementation; any relevant change invalidates it.”

### 1:58–2:25 — Approve, read back, and verify

**On screen:** Click **Approve and continue**. Let the progress advance through **Verify** and **Receipt**. Hold on **Workflow completed**, **Verified by Morph**, and **Verification evidence**. Expand the evidence long enough to show **Calendar event readback** and **Strong**.

**Narration:**
“I’ll approve this exact change. Morph issues a single-use server-side permit, invokes the calendar capability, then independently reads the created event back. The run completes only when the provider state matches the approved effect. The receipt records strong readback evidence and binds the result to the released artifacts.”

### 2:25–2:49 — Codex and GPT-5.6

**On screen:** Show a clean split view or quick cuts of the typed contracts, the full-stack UI, the test suite, and the **Agent integration** boundary. Do not show a terminal containing environment variables.

**Narration:**
“Codex helped us build Morph’s typed contracts, full-stack interface, runtime safeguards, and test coverage. Our existing Sentra agent uses GPT-5.6 Terra to generate one bounded semantic proposal at a time through the bridge. Morph never gives the model execution authority: contracts, approval, permits, provider calls, and verification stay outside the model.”

### 2:49–2:55 — Close

**On screen:** Return to the verified receipt or Morph home screen.

**Narration:**
“Morph makes agentic software understandable before it acts—and provable after it acts.”

## Presenter click checklist

1. Open **Workflow Studio** and select **Seattle Trip Planner**.
2. Confirm **Workflow graph** is selected and all stages fit on screen.
3. Show the parallel reads, approval gate, write, verification, and result nodes.
4. Show the completed lifecycle and passed checks; publish only if using a fresh project.
5. Click **Open in Runs**.
6. Confirm **Seattle Trip Planner** is selected and the Experience says **Plan a trip you can review**.
7. Fill all seven fields with the exact demo input.
8. Click **Prepare workflow** once; do not double-click while it is compiling.
9. At **Approval required**, verify the title is **Trip to Seattle** and the location is **Seattle**.
10. Expand **More context** briefly, collapse it, then click **Approve and continue**.
11. Wait without navigating until **Workflow completed** appears.
12. Expand **Verification evidence** and hold on **Calendar event readback — Strong**.
13. Deliver the Codex/GPT-5.6 segment over clean code and boundary visuals, then return to the receipt for the closing line.

## Rehearsal checklist

- Start both the Morph API and web app, then load the page once before recording.
- Confirm the **Seattle Trip Planner** release is active and **Open in Runs** opens the matching bundle.
- Run the complete golden path once with the exact values above; confirm the receipt summary is **Calendar event created and independently read back**.
- Start the recorded take with a new run so no prior task status is visible.
- Verify the date fields accept ISO `YYYY-MM-DD` values in the recording browser.
- Keep browser zoom stable and ensure the approval card and receipt fit without horizontal scrolling.
- Rehearse the narration at a calm 125–135 words per minute; the Codex/GPT-5.6 section should take 20–25 seconds.
- Enable Do Not Disturb, close unrelated tabs, hide bookmarks, and disable password-manager overlays.
- Record a silent backup screen capture of the full golden path before the narrated take.

## Recording safety

- Never show API keys, bearer tokens, `.env` files, `.morph/stack.env`, request headers, browser storage, or terminal history.
- Use the deterministic local demo calendar; do not connect or display a personal calendar account.
- Do not open DevTools or network inspectors during the take.
- Do not display the local Sentra event file: it contains provider metadata that is unnecessary for the story.
- If any notification, credential prompt, token, personal path, or unrelated account appears, discard the take rather than cropping around it.
- The approval is safe for this demo because it targets the local deterministic provider. Still verify **demo-calendar** under **More context** before approving.

## Fallback when the live Agent segment is skipped

The Seattle golden path does not require the external Agent and should remain the entire live demo. For the 20–25 second technology segment, show the repository’s **Agent integration** page, the Sentra–Morph bridge diagram or clean code excerpts, and narrate the Codex/GPT-5.6 paragraph exactly as written. Do not imply that Sentra drove the trip run shown on screen. If needed, add this sentence:

> “For demo reliability, this trip uses Morph’s deterministic compiled workflow; the GPT-5.6 Sentra path is an optional runtime proposal integration behind the same authority boundary.”

This fallback is still truthful: Sentra produces bounded semantic proposals through the implemented bridge, while the recorded trip demonstrates Morph’s independent execution, approval, and verification path.
