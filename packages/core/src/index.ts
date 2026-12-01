export { AppError, type AppErrorCode } from "./errors";
export { logger, makeLogger, REDACT_PATHS, scrubPii } from "./logger";
export { entryHashOf, recordAudit, type AuditEntryContent, type AuditInput } from "./audit";
export {
  acceptInvitation,
  createOrg,
  inviteMember,
  listInvitations,
  listMembers,
  listMyOrgs,
  removeMember,
  revokeInvitation,
  setMemberRole,
  type Invitation,
  type InviteResult,
  type Member,
  type MyOrg,
} from "./org/service";
export * from "./engine";
export * from "./secrets";
export * from "./integrations/mail";
export * from "./integrations/gmail";
export * from "./integrations/connections";
export * from "./inbox/mailbox";
export * from "./inbox/service";
export * from "./inbox/sync";
export * from "./tools/inbox";
export * from "./integrations/crm";
export * from "./integrations/hubspot";
export * from "./crm/resolver";
export * from "./crm/service";
export * from "./crm/pipeline";
export * from "./crm/timeline";
export * from "./crm/scoring";
export * from "./crm/leadform";
export * from "./tools/crm";
export * from "./integrations/invoicing";
export * from "./integrations/stripe-invoicing";
export * from "./finance/resolver";
export * from "./finance/service";
export * from "./tools/finance";
export * from "./audit-log/service";
export * from "./memory/service";
export * from "./tools/memory";
export * from "./tools/task";
export * from "./jobs/service";
export { jobsTools, registerJobsTools, JOBS_SEND_ESTIMATE_TOOL } from "./tools/jobs";
export * from "./billing/metering";
export * from "./billing/stripe-billing";
export * from "./chat/lead";
export * from "./chat/service";
export * from "./org/pause";
export { initOtel, shutdownOtel } from "./otel";
export * from "./billing/plans";
export * from "./billing/pricing";
export * from "./scout/service";
export * from "./scout/spc";
export * from "./scout/score";
export { vertical, activeVerticals, PLANNED_VERTICALS } from "./scout/verticals";
export { milesBetween } from "./scout/geo";
export { parseCsv } from "./scout/csv";
export * from "./scout/lifecycle";
export { checkEmailAllowed, normalizeAddress } from "./scout/consent";
export { scoutTools, registerScoutTools } from "./scout/tools";
export * from "./scout/analytics";
export { loadScoutDemo } from "./scout/demo";
export { ingestSpcSignals } from "./scout/signal-ingest";
export {
  currentSpcReportDay,
  listStormSyncTenants,
  resyncSpcDayDirect,
  resetSpcSyncForTests,
  setSpcFetchForTests,
  spcCsvUrl,
  spcDayFromKey,
  spcSyncDays,
  spcSyncKey,
  syncSpcDay,
  syncStormReportsAllTenants,
} from "./scout/storm-sync";
export { getMailSender, setMailSenderForTests, platformEmailConfigured, ConsoleMailSender, type MailSender, type OutboundMail } from "./mail/sender";
export {
  applyCommercialMail,
  commercialFooter,
  commercialUnsubscribeUrl,
  listUnsubscribeHeaders,
  readPostalAddress,
  readUnsubscribeToken,
  setPostalAddress,
  suppressCommercialRecipient,
  unsubscribeToken,
} from "./mail/commercial";
export { SmtpMailSender } from "./mail/smtp";

export * from "./routines/schedule";
export * from "./routines/briefing";
export * from "./routines/queue";
export * from "./routines/service";
export * from "./routines/reconcile";
export * from "./finance/payment-guard";

export * from "./onboarding/presets";
export * from "./onboarding/csv-map";
export * from "./onboarding/zip-to-county";
export * from "./onboarding/service";
export * from "./onboarding/quickstart";
export * from "./platform/admin";
export { INDUSTRY_PACKS, PACK_GROUPS, PACK_VERSION, closestPack, getPack, listPacks, packsUsing, searchPacks } from "./industries/packs";
export { INTAKE_ONLY_DISCLAIMER, INTAKE_ONLY_PACK_IDS, intakeOnlyDisclaimer, intakeOnlyViolation } from "./industries/intake-only";
export { handoffReliability } from "./integrations/reliability";
export { readPilotMetrics } from "./pilot/metrics";
export { readPackId, writePackId } from "./industries/store";
export { ELITE_PACKS, ELITE_VERSION, buildEstimate, disclosuresFor, elitePackSchema, getElitePack, hasElitePack, renderEstimateText, validateIntake } from "./industries/elite";
export type { Answers as EliteAnswers, Condition as EliteCondition, Estimate as EliteEstimate, EstimateConfig as EliteEstimateConfig, IntakeField as EliteIntakeField, Jurisdiction as EliteJurisdiction, ElitePack, ElitePackInput } from "./industries/elite";
export {
  approveAllTemplates,
  findLeadByExternalKey,
  findRecentSentToPhone,
  inboundSmsReceived,
  ingestLead,
  ingestLeadCore,
  listTemplates,
  missedCallReceived,
  recordSmsConsent,
  speedSummary,
  stagePackTemplates,
  systemRecordSmsStart,
  systemRecordSmsStop,
  TEXTBACK_WINDOW_MS,
  type InboundSmsInput,
  type InboundSmsResult,
  type IngestLeadInput,
  type LeadRecord,
  type MissedCallInput,
  type MissedCallResult,
} from "./speed/service";
export { handleInboundSms, handleInboundVoice, handleVoiceRecording, handleVoiceStatus, voiceAnswerTwiml } from "./speed/missed-call";
export { bookVisit, dueForRebook, reminderExternalKey, remindVisit, setVisitStatus } from "./speed/appointments";
export { collectSignals, seasonalHits } from "./signals/sources";
export { NWS_USER_AGENT, fetchNwsAlerts, parseNwsPayload, resetNwsCache, setNwsFetchForTests } from "./speed/nws";
export {
  expectedTwilioSignature,
  isHelpKeyword,
  isStartKeyword,
  isStopKeyword,
  withSmsCompliance,
  mockSmsPort,
  normalizePhone,
  resetMockSms,
  resetSmsPorts,
  setSmsPortForTests,
  smsPortForSend,
  twilioConfigFromEnv,
  twilioSmsPort,
  validTwilioSignature,
  type SmsPort,
  type SmsSendResult,
  type TwilioConfig,
} from "./speed/sms";
export { DurableCircuitBreaker, integrations } from "./events/breaker";
export { correlation, logOp } from "./events/correlation";
export { backoffMs, MemoryJournal, runEvent } from "./events/bus";
export { listDeadLetters, replayDeadLetter, registerBusHandler } from "./events/recovery";
export { registerIntegrationHandlers, PRODUCER_EVENT_TYPES } from "./events/handlers";
export { resetAppliedEffects } from "./events/bus";
export { IntegrationBusyError, produceIntegration, setIntegrationJournal } from "./events/produce";
export { setIntegrationBreaker } from "./events/bus";
export { activeJournal, auditJournal, durableJournal, durableEventsEnabled, deadLetterIdempotencyKey } from "./events/journal";
export { modelForPurpose } from "./engine/model-route";
export { assertSafeOutbound } from "./security/ssrf";
export { publicClientAllowed, sameOrigin } from "./security/origin";
export { secretFindings } from "./security/secrets";
export { checkToolOutput, resetToolRates, takeToolRate } from "./engine/tool-guard";
export { smsWindowOpen } from "./speed/hours";
export * from "./kimi/cards";
export * from "./kimi/round1";

export * from "./front-desk/service";
export * from "./ai-answers/provider";
export * from "./ai-answers/live";
export * from "./ai-answers/service";
export * from "./job-photos/service";
export * from "./documents/forgery";
export { frontDeskTools, forgeryTools, registerFrontDeskTools } from "./tools/front-desk";
export { exportTenant, erasureOrder, planErasure, tenantTables, unclassifiedTables } from "./privacy/plan";
export { exportTenantData, EXPORT_MAX_ROWS_PER_TABLE } from "./privacy/export";
export type { ErasurePlan, ExportBundle, TableReader } from "./privacy/plan";
export { TABLE_POLICY } from "./privacy/registry";
export { InMemorySuppressionStore, SOFT_BOUNCE_LIMIT, handleMailEvent, parsePostmarkEvent, parseSesEvents, webhookSecretOk } from "./mail/bounces";
export type { MailEvent, SuppressionStore } from "./mail/bounces";
export { platformSuppressionStore, platformSuppressionDurable, lazyPlatformSuppressionStore, setPlatformSuppressionStoreForTests } from "./mail/platform-suppression";
export { PRODUCT_NAME, PRODUCT_WORDMARK, PRODUCT_TAGLINE, LEAD_FINDER_LABEL, PRO_PLAN_LABEL, brandEmailHtml } from "./brand";
export { PostmarkMailSender, SuppressingMailSender } from "./mail/postmark";
export { evaluateDomainAuth } from "./mail/dns-auth";
export type { DomainAuthInput, DomainAuthReport } from "./mail/dns-auth";
export { InMemoryManagedNumberStore, ManagedNumberError, MockNumberProvisioner, TwilioNumberProvisioner, buildWebhookUrls, channelReadiness, numberProvisionerFromEnv, proposeNumbers, provisionManagedNumber, recordA2pStatus, releaseManagedNumber, repointManagedNumber } from "./speed/managed-number";
export type { A2pStatus, Approval, ManagedNumberRecord, ManagedNumberStore, NumberProvisioner, ProvisionProposal, WebhookUrls } from "./speed/managed-number";
export {
  dbManagedNumberStore,
  managedNumberStatus,
  proposeManagedNumbers,
  provisionManagedNumberForOrg,
  releaseManagedNumberForOrg,
  recordManagedNumberA2p,
  repointManagedNumberAfterRotate,
  resetManagedNumberProvisionerForTests,
  managedNumberProvisionerForTests,
} from "./speed/managed-service";
export type { ManagedNumberStatus } from "./speed/managed-service";
export { batch3Enabled, batch3Flags, requireBatch3, BATCH3_FLAG_ENV, type Batch3Flag, type Batch3FlagState } from "./batch3/flags";
export { draftWithModel } from "./batch3/draft";
export {
  getReceptionistCustomer,
  listOpenReceptionSlots,
  listReceptionTurns,
  liveReceptionistDecision,
  publishReceptionistSlots,
  receptionistSandboxPort,
  receptionistTurn,
  resetSandboxSends,
  sandboxSendCount,
} from "./batch3/receptionist/service";
export { emptyFlow, greeting, slotLabel, stepFlow, summaryOf, wantsHuman } from "./batch3/receptionist/flow";
export type { FlowState, ReceptionChannel, ReceptionPhase } from "./batch3/receptionist/flow";
export type { ReceptionTurnResult } from "./batch3/receptionist/service";
export {
  QUICK_REPLIES,
  DESK_CHANNELS,
  DESK_STATUSES,
  applyQuickReply,
  approveDeskReply,
  assignDeskThread,
  draftDeskReply,
  getDeskThread,
  ingestDeskMessage,
  listDeskThreads,
  setDeskStatus,
} from "./batch3/inbox/service";
export type { DeskChannel, DeskMessage, DeskStatus, DeskThread, DeskThreadView } from "./batch3/inbox/service";
export { completionBlocker, createCrewJob, getCrewJob, isSameLocalDay, listCrewToday, navigationLink, syncCrewOps, DEFAULT_CHECKLIST, CREW_STATUSES } from "./batch3/crew/service";
export type { CrewJob, CrewJobView, CrewOp, CrewStatus } from "./batch3/crew/service";
export {
  MOCK_REVIEWS,
  addCalendarBlock,
  columnFor,
  draftReviewReply,
  importShopCsv,
  listMockReviews,
  listScaffoldStatus,
  openWindows,
  planShopCsv,
  previewQuickBooks,
  publishReviewReply,
  scaffoldStatus,
  syncCalendar,
} from "./batch3/integrations/service";
export type { BusyBlock, PlannedImport, ScaffoldProvider, ScaffoldStatus } from "./batch3/integrations/service";
export { SmsRegistrationBlocked, attestSmsRegistration, effectiveFromNumber, sendSmsGuarded, smsRegistrationCheck } from "./speed/sms-registration";
export type { RegistrationStatus, SendCheck } from "./speed/sms-registration";
