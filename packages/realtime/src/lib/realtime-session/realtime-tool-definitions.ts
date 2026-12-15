import type { RealtimeToolSpec } from './provider-adapter.types.js';

/** Readonly Maelstrom-owned client tool definitions shared by every voice provider. */
export const REALTIME_CLIENT_TOOL_DEFINITIONS = [
  {
    name: 'submit_intent',
    description:
      'Apply a natural-language UI intent (e.g. "show labs") and update the on-screen layout accordingly. The result is withheld until the change has rendered.',
    parametersJsonSchema: {
      type: 'object',
      properties: { intent: { type: 'string' } },
      required: ['intent'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_ui_state',
    description:
      'Read the current structural UI state (what is on screen and its layout) without changing anything. In a tiling tree, "V" places its children left to right and "H" stacks them top to bottom; grid positions count rows and columns from the top left.',
    parametersJsonSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_capabilities',
    description:
      'List every view this UI can show — each vessel, its purpose, its available variants, the actions that can transform it, and the concrete values each action parameter accepts. A parameter may report that some or all of its valid values are not listed — say so and ask the user to narrow it down; never claim no values exist or invent one. Call this when the user asks what you can do or show, and whenever they ask which items are available to act on.',
    parametersJsonSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
] as const satisfies readonly RealtimeToolSpec[];

/** Union of the Maelstrom-owned realtime client tool names. */
export type RealtimeClientToolName =
  (typeof REALTIME_CLIENT_TOOL_DEFINITIONS)[number]['name'];
