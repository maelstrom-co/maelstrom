---
editUrl: false
next: false
prev: false
title: "DiagnosticChannel"
---

Defined in: packages/client/src/lib/diagnostic-channel.ts:36

Per-client observation seam shared by optional library integrations.

## Constructors

### Constructor

> **new DiagnosticChannel**(`sessionId`): `DiagnosticChannel`

Defined in: packages/client/src/lib/diagnostic-channel.ts:47

Creates an isolated stream for one application session.

#### Parameters

##### sessionId

[`SessionId`](/reference/client/type-aliases/sessionid/)

#### Returns

`DiagnosticChannel`

## Accessors

### diagnosticsObserved

#### Get Signature

> **get** **diagnosticsObserved**(): `boolean`

Defined in: packages/client/src/lib/diagnostic-channel.ts:60

Whether a consumer holds full diagnostics, including optional remote and capture sources.

##### Returns

`boolean`

***

### locallyObserved

#### Get Signature

> **get** **locallyObserved**(): `boolean`

Defined in: packages/client/src/lib/diagnostic-channel.ts:55

Whether local producer work has a metadata or full diagnostic consumer.

##### Returns

`boolean`

***

### observed

#### Get Signature

> **get** **observed**(): `boolean`

Defined in: packages/client/src/lib/diagnostic-channel.ts:50

Whether a full diagnostic consumer is attached.

:::caution[Deprecated]
Use diagnosticsObserved.
:::

##### Returns

`boolean`

## Methods

### addDiagnosticSource()

> **addDiagnosticSource**(`start`): () => `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:110

Registers remote or content observation work available only to full diagnostic consumers.

#### Parameters

##### start

() => () => `void`

#### Returns

() => `void`

***

### addLocalSource()

> **addLocalSource**(`start`): () => `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:105

Registers local metadata producer work, started for metadata or full diagnostic consumers.

#### Parameters

##### start

() => () => `void`

#### Returns

() => `void`

***

### ~~addSource()~~

> **addSource**(`start`): () => `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:100

Registers full diagnostic observation work.

:::caution[Deprecated]
Use addDiagnosticSource.
:::

#### Parameters

##### start

() => () => `void`

#### Returns

() => `void`

***

### dispose()

> **dispose**(): `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:191

Releases observers and optional sources.

#### Returns

`void`

***

### emit()

> **emit**\<`Kind`\>(`kind`, ...`args`): `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:129

Emits an isolated observation. Observer failures never change application behavior.

#### Type Parameters

##### Kind

`Kind` *extends* `string`

#### Parameters

##### kind

`Kind`

##### args

...\[`...ObservationArguments<NoInfer<Kind>>[]`, () => `unknown`, `string`\]

#### Returns

`void`

***

### emitDiagnostic()

> **emitDiagnostic**(`kind`, `metadata?`, `readContent?`, `requestId?`, `runId?`): `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:158

Emits diagnostic-only evidence without notifying operational metadata observers.

`requestId` names the chart request that owns the evidence and `runId` names the Agent Run.
The event carries `runId` only when one is given. Neither identifier reaches metadata observers or telemetry.

#### Parameters

##### kind

`string`

##### metadata?

`DiagnosticMetadata` = `{}`

##### readContent?

() => `unknown`

##### requestId?

`string`

##### runId?

`string`

#### Returns

`void`

***

### observeControls()

> **observeControls**(`listener`): () => `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:76

Replays current controls and observes changes without keeping collection sources alive.

#### Parameters

##### listener

(`event`) => `void`

#### Returns

() => `void`

***

### subscribe()

> **subscribe**(`listener`): () => `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:87

Observes events; unsubscribe releases optional sources after the last observer.

#### Parameters

##### listener

(`observation`) => `void`

#### Returns

() => `void`

***

### subscribeMetadata()

> **subscribeMetadata**(`listener`): () => `void`

Defined in: packages/client/src/lib/diagnostic-channel.ts:65

Observes local producer metadata; forwarded and diagnostic-only evidence is excluded.

#### Parameters

##### listener

`TelemetryMetadataObserver`

#### Returns

() => `void`
