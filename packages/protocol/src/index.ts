export { ActionName } from './lib/action-name.ts';
export {
  CallId,
  CallIdSchema,
  ChangeId,
  ChangeIdSchema,
  RunId,
  RunIdSchema,
} from './lib/agent-ids.ts';
export type {
  AgentAcceptedEvent,
  AgentActionOutcome,
  AgentDisposition,
  AgentErrorEvent,
  AgentEvent,
  AgentFinishedEvent,
  AgentFinishReason,
  AgentHistoryEvent,
  AgentInput,
  AgentInputSource,
  AgentMessageEvent,
  AgentPlaceholderEvent,
  AgentRunMetrics,
  AgentRunToolCallCounts,
  AgentStartedEvent,
  AgentToolCallEvent,
  AgentToolResultEvent,
  AgentUiAppliedInput,
  AgentUiChangeEvent,
  AgentUtteranceInput,
} from './lib/agent-wire.ts';
export {
  AGENT_WIRE_VERSION,
  AgentEventSchema,
  AgentInputSchema,
} from './lib/agent-wire.ts';
export type { Brand } from './lib/brand.ts';
export type { ChartDimensions, ChartPosition, ChartSize } from './lib/chart.ts';
export { ChartDimensionsSchema } from './lib/chart.ts';
export * from './lib/diagnostics.ts';
export type { EngineMessage, EngineMessageBase } from './lib/engine-message.ts';
export {
  AssistantInjectionMessage,
  AssistantInjectionMessageSchema,
  ChartRequestMessage,
  ChartRequestMessageSchema,
  EngineMessageSchema,
} from './lib/engine-message.ts';
export type {
  AssistantMessageResultOutput,
  ChartResponseOutput,
  EngineOutput,
  EngineOutputBase,
} from './lib/engine-output.ts';
export type {
  ClientEnvelope,
  EnvelopeErrorKind,
  ServerEnvelope,
} from './lib/envelope.ts';
export {
  AcknowledgedAssistantMessage,
  AcknowledgedAssistantMessageSchema,
  AgentEventMessage,
  AgentEventMessageSchema,
  AgentInputMessage,
  AgentInputMessageSchema,
  AssistantMessageResultMessage,
  AssistantMessageResultMessageSchema,
  ClientEnvelopeSchema,
  decodeClientEnvelope,
  decodeServerEnvelope,
  EngineErrorMessage,
  EngineErrorMessageSchema,
  EnvelopeError,
  encodeEnvelope,
  HistoryGetMessage,
  HistoryGetMessageSchema,
  HistoryResponseMessage,
  HistoryResponseMessageSchema,
  MaelstromResponseMessage,
  MaelstromResponseMessageSchema,
  ServerEnvelopeSchema,
} from './lib/envelope.ts';
export { MaelstromError } from './lib/errors/index.ts';
export { InstanceId } from './lib/instance.ts';
export type { JsonValue } from './lib/json-value.ts';
export { JsonValueSchema } from './lib/json-value.ts';
export type { LayoutMode } from './lib/layout.ts';
export { MessageId, MessageIdSchema } from './lib/message.ts';
export {
  MAX_ACTION_PARAMETER_ENUM_CANDIDATES,
  MAX_ACTION_PARAMS_JSON_UTF8_BYTES,
  MAX_EXECUTION_PLAN_ENTRIES,
  MAX_SPLIT_CHILDREN,
  MAX_SPLIT_WEIGHT,
} from './lib/model-output-limits.ts';
export type { NeedsClarification } from './lib/needs-clarification.ts';
export {
  GridNeedsClarificationSchema,
  NeedsClarificationSchema,
  TilingNeedsClarificationSchema,
} from './lib/needs-clarification.ts';
export type {
  ChartRequest,
  ChartResizeReason,
  ClarificationReasonVerdict,
  FailedReasonVerdict,
  GridModelOutput,
  GridResponse,
  GridResponseWithoutReply,
  PlannedReasonVerdict,
  PlannerOutputFor,
  PlannerReasonVerdict,
  TilingModelOutput,
  TilingResponse,
  TilingResponseWithoutReply,
  UpdateReason,
  UserIntentReason,
  VesselInstanceSnapshot,
  VesselMutationReason,
} from './lib/request.ts';
export {
  ChartRequestSchema,
  ChartResizeReasonSchema,
  GridModelOutputSchema,
  GridResponseSchema,
  GridResponseWithoutReplySchema,
  PlannerReasonVerdictSchema,
  TilingModelOutputSchema,
  TilingResponseSchema,
  TilingResponseWithoutReplySchema,
  UpdateReasonSchema,
  UserIntentReasonSchema,
  VesselMutationReasonSchema,
} from './lib/request.ts';
export type {
  ActionExecution,
  DuplicateTilingLeaf,
  GridLayout,
  GridPosition,
  MaelstromResponse,
  ParsedTilingSplit,
  TilingInstance,
  TilingLayout,
  TilingLeafToken,
  TilingNode,
  TilingSplit,
  TilingSplitRepairReason,
  TilingSplitToken,
  TilingWeightedSplit,
} from './lib/response.ts';
export {
  assertValidSplitWeights,
  describeDuplicateTilingLeaf,
  findDuplicateTilingLeaves,
  findFirstDuplicateTilingLeaf,
  formatTilingSplitToken,
  getVisibleInstanceIds,
  isInstanceIdNode,
  isTilingLeafTokenString,
  isTilingSplit,
  isTilingSplitTokenString,
  parseTilingSplitToken,
  TILING_LEAF_PREFIX,
  tilingLeafInstanceId,
  tilingLeafToken,
} from './lib/response.ts';
export type {
  CapabilityOptionOmission,
  CapabilitySnapshot,
  CapabilitySnapshotProjection,
  VesselCapability,
  VesselCapabilityAction,
  VesselCapabilityParameter,
  VesselCapabilityVariant,
} from './lib/read-capability-snapshot.ts';
export {
  MAX_CAPABILITY_OPTION_COUNT,
  MAX_CAPABILITY_OPTIONS_TOTAL_CHARS,
  readCapabilitySnapshot,
} from './lib/read-capability-snapshot.ts';
export type { Result } from './lib/result.ts';
export { err, isErr, isOk, ok, unwrap } from './lib/result.ts';
export { sanitizeControlChars } from './lib/sanitize-control-chars.ts';
export type { DiagnosticSanitizerOptions } from './lib/sanitize-diagnostics.ts';
export { sanitizeDiagnosticValue } from './lib/sanitize-diagnostics.ts';
export {
  ActionExecutionSchema,
  ChartPositionSchema,
  ChartSizeSchema,
  GridLayoutSchema,
  GridPositionSchema,
  InstanceIdSchema,
  TilingLayoutSchema,
  TilingNodeSchema,
  TilingTreeSchema,
  VesselInstanceSnapshotSchema,
} from './lib/schemas.ts';
export { SessionId, SessionIdSchema } from './lib/session.ts';
export type { SessionHistoryEntry } from './lib/session-history-entry.ts';
export {
  SessionHistoryEntryArraySchema,
  SessionHistoryEntrySchema,
} from './lib/session-history-entry.ts';
export type { SidechannelEvent } from './lib/sidechannel-event.ts';
export { SidechannelEventSchema } from './lib/sidechannel-event.ts';
export { toError } from './lib/to-error.ts';
export { ToolCallId, ToolCallIdSchema } from './lib/tool-call-id.ts';
export { VariantName } from './lib/variant-name.ts';
export type {
  ActionEffect,
  ActionParameter,
  ValidationIssue,
  Vessel,
  VesselAction,
  VesselActionDefinition,
  VesselDefinition,
  VesselValidationResult,
  VesselVariant,
  VesselVariantDefinition,
} from './lib/vessel.ts';
export {
  ActionEffectSchema,
  ActionParameterSchema,
  defineVessel,
  VesselActionSchema,
  VesselSchema,
  VesselVariantSchema,
  validateVessel,
} from './lib/vessel.ts';
export { VesselId } from './lib/vessel-id.ts';
export { vesselOnlyShows } from './lib/vessel-only-shows.ts';

export {
  RecoveryGetMessage,
  RecoveryGetMessageSchema,
  RecoveryResponseMessage,
  RecoveryResponseMessageSchema,
} from './lib/envelope.ts';
export {
  SessionUnknownAttemptSchema,
  SessionRecoverySnapshotSchema,
  type SessionUnknownAttempt,
  type SessionRecoverySnapshot,
} from './lib/session-recovery.ts';
