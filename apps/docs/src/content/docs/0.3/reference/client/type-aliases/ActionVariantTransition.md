---
editUrl: false
next: false
prev: false
title: "ActionVariantTransition"
---

> **ActionVariantTransition** = \{ `kind`: `"none"`; \} \| \{ `kind`: `"to"`; `variant`: `VariantName`; \} \| \{ `kind`: `"unknown_target"`; `target`: `string`; \}

Defined in: packages/client/src/lib/command-processor/action-manager.ts:89

The `transitionsTo` an Action declares on the Variant it runs from.

- `none`: the Action declares no transition.
- `to`: the Action moves the Instance to `variant`, a Variant of its Vessel.
- `unknown_target`: the Action names `target`, which its Vessel does not
  define, so no transition can apply.

## Union Members

### Type Literal

\{ `kind`: `"none"`; \}

#### kind

> `readonly` **kind**: `"none"`

No transition is declared.

***

### Type Literal

\{ `kind`: `"to"`; `variant`: `VariantName`; \}

#### kind

> `readonly` **kind**: `"to"`

The Action transitions to a defined Variant.

#### variant

> `readonly` **variant**: `VariantName`

The Variant the Action moves the Instance to.

***

### Type Literal

\{ `kind`: `"unknown_target"`; `target`: `string`; \}

#### kind

> `readonly` **kind**: `"unknown_target"`

The Action transitions to a Variant its Vessel does not define.

#### target

> `readonly` **target**: `string`

The undefined Variant name as declared.
