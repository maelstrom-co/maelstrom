---
editUrl: false
next: false
prev: false
title: "PlannerReasonVerdict"
---

> **PlannerReasonVerdict** = [`PlannedReasonVerdict`](/reference/protocol/interfaces/plannedreasonverdict/) \| [`FailedReasonVerdict`](/reference/protocol/interfaces/failedreasonverdict/) \| [`ClarificationReasonVerdict`](/reference/protocol/interfaces/clarificationreasonverdict/)

Defined in: packages/protocol/src/lib/request.ts:301

One Planner verdict on a `user_intent` reason it can name by
[UserIntentReason.id](/reference/protocol/interfaces/userintentreason/#id), discriminated by `status`. `planned` means the
result plans for that reason, `needs_clarification` means the Planner needs
the user to answer `question` first, and `failed` means it cannot plan for
it. A result without verdicts gives every reason the result's own outcome.
Only a replyless result or a [NeedsClarification](/reference/protocol/interfaces/needsclarification/) carries verdicts.
