# Clef-flash against Jev as the decision model for the light tier and router

Ticket: ClickUp MAE-849 "Clef-flash against Jev as the decision model for the light tier and
router" (https://app.clickup.com/t/123nktjvmpd). Research date: 2026-12-06. Follows
`docs/research/jev-replacement-candidates.md` (MAE-958) and `docs/research/jev-1-14-vs-1-13.md`
(MAE-960), which set the baseline at `jev-1.13.0`.

Every number below was measured on 2026-12-06 from a local machine (the local-server path), with
all arms run against the same sets. Raw output is under `docs/research/clef-flash-vs-jev/raw/`.

## Recommendation

Keep TypeSafe `jev-1.13.0` for both the light tier and the router. No Clef arm matches Jev's
light-tier result (13/13 correct, 0 wrong, 13/14 recall), and every Clef arm ships at least one
wrong action in every repeat. From the local server Clef-flash is no faster than Jev (decision
call p50 174 to 467 ms against 176 to 301 ms). Clef-omni ties Jev on the router's clear cases
at a lower median (123 against 165 ms) but with a worse tail. A saving of about 40 ms does not
justify a second provider for the router alone.

## Method

| Set | Harness | Runs |
| --- | --- | --- |
| Light tier | `apps/demo/prototype-mae826/composed-planner-eval.ts` on `ktrz/composed-planner-prototype` @ `febb0912`, 30 intents (14 light expected), 26 decision calls per run. This branch adds `DECISION_PROVIDER=workers-ai` + `WORKERS_AI_MODEL`, which sends the identical request to Workers AI REST, and logs `usage.input_tokens`. | 3 repeats per arm. Repeats 2 and 3 interleave Jev, Clef-flash, Clef-omni and Clef. |
| Router | `docs/research/clef-flash-vs-jev/router-replay.ts` and `router-cases.json`, carried from MAE-960. `clef*` models go to Workers AI REST. 33 labeled cases (18 calls of borderline cases) x 3 repeats = 99 calls per arm. | One run per arm, sequential. |

- Request body: Jev's `state` plus `questions` with `type: "choice"`, plus `model` (`clef-flash`,
  `clef-omni`, `clef`). Workers AI REST wraps the reply in `{ result, success }`. The answer shape
  (`answers.<id>.choice`, `confidence`, `probabilities`, `usage`) matches Jev's. Schemas:
  https://developers.cloudflare.com/workers-ai/models/clef-flash/schema-input.json and
  `schema-output.json` on each model page.
- Endpoint: `https://api.cloudflare.com/client/v4/accounts/<account>/ai/run/@cf/cloudflare/<model>`.
- Light tier decision timeout is the production 800 ms (`DECISION_TIMEOUT_MS`). The confidence
  gate is off (`minConfidence` 0), as in the prototype.
- Prompt size: light tier p50 3,394 to 3,415 input tokens, max 3,505, across all models. That is
  well under Clef-flash's 24,576 hosted context.

## Results

### Light tier

Source: `raw/light-tier-<model>-r{1,2,3}.txt`.

| Model | Answered | Correct / answered | Wrong light | Recall (of 14) | Decision call p50 / max ms |
| --- | --- | --- | --- | --- | --- |
| jev-1.13.0 r1-r3 | 13, 13, 13 | 13/13 each | 0, 0, 0 | 13, 13, 13 | 176/382, 180/244, 301/376 |
| clef-flash r1-r3 | 10, 9, 10 | 8/10, 7/9, 8/10 | 2, 2, 2 | 8, 7, 8 | 174/454, 467/762, 198/499 |
| clef-omni r1-r3 | 11, 11, 11 | 10/11 each | 1, 1, 1 | 10, 10, 10 | 194/339, 194/265, 191/251 |
| clef (27B) r1-r3 | 12, 13, 13 | 11/12, 12/13, 12/13 | 1, 1, 1 | 11, 12, 12 | 363/577, 365/610, 364/785 |

Wrong light answers, the ones that would put a wrong action on screen:

- All three Clef models, every repeat: #14 "Search the catalog for salmon" picked
  `catalog.searchProducts {}`, which drops the query. Expected a hand-off
  (`parameter_needs_generated_text`). Jev hands it off.
- Clef-flash only, every repeat: #2 "Open order ORD-10388" picked `orders.showMostRecentOrder`
  at confidence 0.23 (expected `orders.showOrderDetails {"orderId":"ORD-10388"}`).

Missed light answers beyond Jev's one miss (#11 "Clear the search and list the whole catalog",
which every arm misses):

- Clef-flash: #4 similar to Summit Trail (`parameter_missing sku`), #5 dry cat food, #6 dog food
  at most 12% fat, #24 most recent order. All are handed off as `needs_screen_change`, except #4.
- Clef-omni: #3 and #21 lower-fat similar to the usual food, #4, plus #26 with the wrong reason.
  It labels `findSimilarProducts` with `lowerFatOnly` as `several_actions`.
- Clef 27B: #4 (`parameter_missing sku`), plus one 800 ms timeout in r1.

Can a confidence gate fix this? Lowest confidence on a correct light answer against the
confidence on wrong ones:

| Model | Correct, lowest four | Wrong |
| --- | --- | --- |
| jev-1.13.0 | 0.76, 0.78, 0.78, 0.95 | none |
| clef-flash | 0.60, 0.60, 0.63, 0.63 | 0.23, 0.41 |
| clef-omni | 0.32, 0.32, 0.32, 0.41 | 0.51 |
| clef | 0.35, 0.35, 0.35, 0.40 | 0.75 |

A gate at about 0.5 removes Clef-flash's wrong answers, but recall stays at 7 to 8 of 14. For
Clef-omni and Clef 27B the wrong answer is more confident than several correct ones, so no gate
separates them. Clef confidence is not the top probability (a 0.61 / 0.39 split came back as
confidence 0.05 on the router), so any Jev-tuned threshold does not carry over.

### Router

Source: `raw/router-<model>.txt` and `.json`.

| Model | Clear cases (of 81) | Borderline (of 18) | needs_tools sent to ui_only | p50 / p95 / max ms |
| --- | --- | --- | --- | --- |
| jev-1.13.0 | 81 (100%) | 9 | 3 | 165 / 189 / 225 |
| clef-flash | 78 (96.3%) | 7 | 9 | 109 / 368 / 760 |
| clef-omni | 81 (100%) | 12 | 3 | 123 / 207 / 1183 |
| clef (27B) | 78 (96.3%) | 9 | 3 | 150 / 580 / 3375 |

- Clef-flash misses `tools-grain-free-question` all three times (routes a question needing a data
  lookup to `ui_only`, confidence 0.03). Sending a tool request to the UI path is the costly
  error, and Clef-flash makes it 9 times against Jev's 3.
- Clef 27B misses `ui-whole-catalog` all three times (routes to `needs_tools`, the cheap error).
- Clef-omni matches Jev on every clear case and gets 3 more borderline cases. Its median is
  about 40 ms lower. Its p95 is 18 ms higher, with one 1.2 s outlier.

### Latency, vendor claims against measurement

Cloudflare claims about 39 ms median for Clef-flash and about 20 ms for Clef-omni. From the local
server, the decision call p50 is 174 to 467 ms for Clef-flash and about 192 ms for Clef-omni on
a 3.4K-token prompt, which is the same as or slower than Jev. On the small router prompt, the
medians come in 15 to 55 ms under Jev's. Network and REST overhead dominate, and the vendor figure
is model time only.

Not measured: latency from inside the Worker through the `env.AI` binding. The binding skips the
public REST hop, so Clef may come out faster from the Worker than from the local server. This
does not change the recommendation, because the light tier fails on accuracy and the router saves
about 40 ms at best. The ticket notes that a faster decision model moves the first screen by at
most 0.2 s, since loop turns of about 1.9 s are the critical path.

## Revisit when

- Cloudflare publishes a new Clef version. Re-run both harnesses here (`DECISION_PROVIDER=workers-ai`
  and `router-replay.ts --model clef-*`). Pass bar: 0 wrong light answers and at least 13/14
  recall.
- TypeSafe announces a `jev-1.13.0` sunset. Clef-omni is then the router fallback. No Clef model
  is a light-tier fallback today.

## Reproduce

```
# .env: TYPESAFE_API_KEY, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (Workers AI Read)
JEV_MODEL=jev-1.13.0 bun --conditions=@maelstrom-co/source --env-file=.env apps/demo/prototype-mae826/composed-planner-eval.ts
DECISION_PROVIDER=workers-ai WORKERS_AI_MODEL=clef-flash bun --conditions=@maelstrom-co/source --env-file=.env apps/demo/prototype-mae826/composed-planner-eval.ts
bun --env-file=.env docs/research/clef-flash-vs-jev/router-replay.ts --model clef-omni --repeats 3 --out out.json
```
