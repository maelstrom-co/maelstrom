---
editUrl: false
next: false
prev: false
title: "DevtoolsSnapshot"
---

Defined in: packages/devtools/src/types.ts:58

Immutable external-store view of diagnostic state.

## Properties

### activity

> `readonly` **activity**: readonly `DiagnosticEvent`[]

Defined in: packages/devtools/src/types.ts:62

Recent metadata observations; application content is absent.

***

### droppedActivityEvents

> `readonly` **droppedActivityEvents**: `number`

Defined in: packages/devtools/src/types.ts:64

Number of older metadata events evicted from the recent-event buffer.

***

### droppedRequestEvents

> `readonly` **droppedRequestEvents**: `number`

Defined in: packages/devtools/src/types.ts:68

Number of request metadata events evicted from request history.

***

### droppedRunEvents

> `readonly` **droppedRunEvents**: `number`

Defined in: packages/devtools/src/types.ts:76

Number of agent metadata events evicted from run history.

***

### imported

> `readonly` **imported**: `unknown`

Defined in: packages/devtools/src/types.ts:80

Capture opened for read-only inspection.

***

### requestActivity

> `readonly` **requestActivity**: readonly `DiagnosticEvent`[]

Defined in: packages/devtools/src/types.ts:66

Request metadata retained independently of recent activity; application content is absent.

***

### runActivity

> `readonly` **runActivity**: readonly `DiagnosticEvent`[]

Defined in: packages/devtools/src/types.ts:74

Agent Run metadata and session-level agent metadata, retained
independently of recent activity and request history. Events that report
a requestId are absent, and so is application content.

***

### sessions

> `readonly` **sessions**: readonly [`DevtoolsSession`](/reference/devtools/interfaces/devtoolssession/)[]

Defined in: packages/devtools/src/types.ts:60

Isolated Provider lifetimes.

***

### transportHistory

> `readonly` **transportHistory**: readonly `DiagnosticEvent`[]

Defined in: packages/devtools/src/types.ts:78

Latest terminal transport summaries, retained independently of recent activity.
