---
editUrl: false
next: false
prev: false
title: "ClarifyingLlmPlannerInput"
---

> **ClarifyingLlmPlannerInput** = `Retryable`\<`LlmPlanningInput`, `ReplylessCandidate`\>

Defined in: packages/planner-llm/src/lib/llm-planner.ts:78

Input accepted by [clarifyingLlmPlanner](/reference/planner-llm/functions/clarifyingllmplanner/): the same as
[LlmPlannerInput](/reference/planner-llm/type-aliases/llmplannerinput/), except that the retry feedback may carry a
ReplylessCandidate from the previous attempt, so the planner fits
`withRetry` for a stage that returns any `PlannerOutput`.
