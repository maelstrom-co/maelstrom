---
editUrl: false
next: false
prev: false
title: "ActionVariantResolution"
---

> **ActionVariantResolution** = \{ `effect`: `ActionEffect`; `status`: `"available"`; `transition`: [`ActionVariantTransition`](/reference/client/type-aliases/actionvarianttransition/); `variant`: `VariantName`; \} \| \{ `status`: `"instance_missing"`; \} \| \{ `status`: `"vessel_unknown"`; `variant`: `VariantName`; `vesselId`: `VesselId`; \} \| \{ `status`: `"action_not_on_variant"`; `variant`: `VariantName`; \}

Defined in: packages/client/src/lib/command-processor/action-manager.ts:48

How an Action resolves against its Instance's Variant at the moment the
Action's turn comes.

- `available`: the Action is defined on `variant`, the Instance's current
  Variant, `transition` describes its declared `transitionsTo` and `effect`
  its declared effect.
- `instance_missing`: the Instance is not in the store.
- `vessel_unknown`: no Vessel definition is registered for the Instance.
- `action_not_on_variant`: the current Variant does not define the Action.

## Union Members

### Type Literal

\{ `effect`: `ActionEffect`; `status`: `"available"`; `transition`: [`ActionVariantTransition`](/reference/client/type-aliases/actionvarianttransition/); `variant`: `VariantName`; \}

#### effect

> `readonly` **effect**: `ActionEffect`

The Action's declared effect on `variant`. Only an Action declared
`'none'` may run without a handler.

#### status

> `readonly` **status**: `"available"`

The Action is defined on the current Variant.

#### transition

> `readonly` **transition**: [`ActionVariantTransition`](/reference/client/type-aliases/actionvarianttransition/)

The Action's declared Variant transition on `variant`.

#### variant

> `readonly` **variant**: `VariantName`

The Instance's Variant before this Action runs.

***

### Type Literal

\{ `status`: `"instance_missing"`; \}

#### status

> `readonly` **status**: `"instance_missing"`

The Instance is not in the store.

***

### Type Literal

\{ `status`: `"vessel_unknown"`; `variant`: `VariantName`; `vesselId`: `VesselId`; \}

#### status

> `readonly` **status**: `"vessel_unknown"`

The Instance's Vessel has no registered definition.

#### variant

> `readonly` **variant**: `VariantName`

The Instance's current Variant.

#### vesselId

> `readonly` **vesselId**: `VesselId`

The unregistered Vessel.

***

### Type Literal

\{ `status`: `"action_not_on_variant"`; `variant`: `VariantName`; \}

#### status

> `readonly` **status**: `"action_not_on_variant"`

The current Variant does not define the Action.

#### variant

> `readonly` **variant**: `VariantName`

The Instance's current Variant.
