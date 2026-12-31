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
export * from "./crm/assignment";
export * from "./crm/dedupe";
export * from "./crm/health";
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
export * from "./org/access";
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
export { sendPlatformMail, sendCustomerMail, MailBlocked, type CustomerMailPurpose, type PlatformMailPurpose } from "./mail/dispatch";
export { resetMailSenderForTests, setMailSenderForTests, platformEmailConfigured, ConsoleMailSender, type MailSender, type OutboundMail } from "./mail/sender";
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
export { MAX_SELF_SERVE_OWNED, selfServeOpen, startSelfServeWorkspace } from "./onboarding/self-serve";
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
  normalizePhone,
  resetMockSms,
  resetSmsPorts,
  setSmsPortForTests,
  twilioConfigFromEnv,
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
export { executeErasure } from "./privacy/execute";
export type { ErasureResult, SqlClient } from "./privacy/execute";
export { exportTenantData, EXPORT_MAX_ROWS_PER_TABLE } from "./privacy/export";
export type { ErasurePlan, ExportBundle, TableReader } from "./privacy/plan";
export { TABLE_POLICY } from "./privacy/registry";
export { InMemorySuppressionStore, SOFT_BOUNCE_LIMIT, handleMailEvent, parsePostmarkEvent, parseSesEvents, webhookSecretOk } from "./mail/bounces";
export type { MailEvent, SuppressionStore } from "./mail/bounces";
export { platformSuppressionStore, platformSuppressionDurable, lazyPlatformSuppressionStore, setPlatformSuppressionStoreForTests } from "./mail/platform-suppression";
export { PRODUCT_NAME, PRODUCT_WORDMARK, PRODUCT_TAGLINE, LEAD_FINDER_LABEL, PRO_PLAN_LABEL, brandEmailHtml } from "./brand";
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
export { SmsRegistrationBlocked, SmsWarmupBlocked, SMS_WARMUP_DAYS, SMS_WARMUP_SCHEDULE, attestSmsRegistration, effectiveFromNumber, sendSmsGuarded, smsRegistrationCheck, warmupCapForDay, warmupGate, warmupStatus } from "./speed/sms-registration";
export type { RegistrationStatus, SendCheck, SmsComplianceContext } from "./speed/sms-registration";
export { FEATURE_FLAGS, FEATURE_FLAG_LABEL, isFeatureFlag, isFlagOn, listFeatureFlags, requireFlag, setFeatureFlag, type FeatureFlag } from "./features/flags";
export { CLAIM_TRADES, exportClaimArchive, getClaimSubject, normalizeClaimSubject, recheckStoredClaim, saveClaimSubject, verifyUploadedClaimPacket, vinOk, type ClaimSubject, type ClaimTrade } from "./job-photos/claim";
export { sha256Bytes, simplePdf, unzipStore, verifyClaimArchive, verifyClaimFiles, zipStore, type PacketCheck } from "./job-photos/packet";
export { agentBookingAvailability, agentBookingDocuments, agentBookingProfile, getAgentBookingSettings, requestAgentBooking, setAgentBookingAutoConfirm } from "./agent-booking/service";
export { agentBookingLlmsTxt, agentBookingMcpManifest, agentBookingOpenApi } from "./agent-booking/discovery";
export { configureReviewLink, decideReviewReply, listReviewDesk, recordCompletedPaidWork, recordInboundReview, recordJobPaid, recordReviewClick, reviewClickToken, sendDueReviewRequests } from "./reviews/service";
export { stubReviewReply } from "./reviews/provider";
export { FLAGS, batch2Flags, flagOn } from "./flags";
export type { FlagName } from "./flags";
export {
  COMMERCIAL_PLANS,
  FOUNDING_OFFER,
  OPERATOR_SWITCHED_FEATURES,
  PRICE_COMPARISONS,
  USAGE_WARN_RATIO,
  capsForPlan,
  commercialPlan,
  formatMonthlyPrice,
} from "./billing/commercial-plans";
export type { CommercialPlan, CommercialPlanId, PriceComparison, UsageCaps } from "./billing/commercial-plans";
export { consumeCapped, effectiveCaps, recordVoiceMinutes, requestPlanUpgrade, smsSegmentCount, usageCapSummary } from "./billing/usage-caps";
export type { CapMetric, CapResult } from "./billing/usage-caps";
export { claimFoundingOffer, foundingStatus } from "./billing/founding";
export {
  PAYMENT_EVIDENCE_KINDS,
  PAYMENT_FRAUD_FLAGS,
  PAYMENT_FRAUD_LABELS,
  assessPayment,
  clearPaymentAssessment,
  markJobPaid,
  namesMatch,
  normName,
  paymentFraudByInvoice,
  paymentFraudForJob,
  scorePaymentEvidence,
  domainRelation,
  vendorAmountOutlier,
} from "./documents/payment-fraud";
export type { PaymentEvidence, PaymentEvidenceKind, PaymentFraudFlag, PaymentFraudView, PaymentScore } from "./documents/payment-fraud";
export { ComplianceBlocked, authorizeOutbound, exportReceipts, guardSms, listReceipts, packLicenseOk, prepareCall, receiptsToCsv, withStopAndHelp } from "./compliance/receipt";
export type { OutboundChannel, OutboundIntent, Receipt } from "./compliance/receipt";
export {
  cancelEnrollment,
  closeSequenceApproval,
  createSequenceTemplate,
  enrollInSequence,
  fulfillSequenceApproval,
  listEnrollments,
  listSequenceTemplates,
  runDueSequences,
  runDueSequencesAllTenants,
  SEQUENCE_MAX_STEPS,
  SEQUENCE_STEP_BODY_MAX,
  setSequenceTemplateActive,
  stopSequencesForContact,
} from "./sequences/engine";
export type { Enrollment, EnrollmentState, RunDueAllResult, RunSequencesResult, SequenceStep, SequenceStepKind, SequenceStepRecord, SequenceTemplate } from "./sequences/engine";
export {
  cancelEstimate,
  closeEstimateApproval,
  createEstimate,
  decidePublicEstimate,
  decidePublicEstimateByLink,
  ESTIMATE_ITEM_LABEL_MAX,
  ESTIMATE_MAX_ITEMS,
  ESTIMATE_NOTE_MAX,
  fulfillEstimateApproval,
  getPublicEstimate,
  getPublicEstimateByLink,
  listEstimates,
  markEstimatePaid,
  priceEstimate,
  refreshEstimateLink,
  sendEstimate,
  wonRevenueCents,
} from "./commerce/estimates";
export type { Estimate, EstimateItem, EstimateStatus } from "./commerce/estimates";
export { DEFAULT_CHAT_WIDGET, getChatWidgetConfig, getPublicChatWidget, postChatWidgetMessage, saveChatWidgetConfig } from "./chat-widget/service";
export type { ChatWidgetConfig, ChatWidgetMessage } from "./chat-widget/service";
export {
  draftReceptionistReply,
  getReceptionistDraft,
  mockReceptionistProvider,
  OpenAiCompatibleReceptionist,
  resetReceptionistProviders,
  sendReceptionistDraft,
  setReceptionistFetchForTests,
  setReceptionistProviderForTests,
} from "./receptionist/service";
export type { ReceptionistDraft, ReceptionistDraftInput, ReceptionistProvider } from "./receptionist/service";
export { BENCHMARK_MIN_OUTCOMES, BENCHMARK_MIN_TENANTS, industryBenchmarks, readBenchmarkCells, rollupBenchmarks } from "./lead-engine/benchmarks";
export type { BenchmarkCell, BenchmarkCellView, RollupBenchmarksResult } from "./lead-engine/benchmarks";
export { approveWeatherDraft, draftWeatherOutreach, listWeatherDrafts, noteWeatherConsent, outreachKind, saveServiceArea } from "./outreach/weather-drafts";
export type { OutreachKind, WeatherDraft } from "./outreach/weather-drafts";
export { buildMonthlyReport, currentReportPeriod, monthlyReport, queueMonthlyReportEmail, releaseMonthlyReport, reportToHtml, reportToPdf, REPORT_EMAIL_TOOL } from "./reports/monthly";
export { registerReportTools, reportTools } from "./tools/report";
export type { MonthlyReport } from "./reports/monthly";

export * from "./lead-engine";
export { releaseDispatchHold, dispatchHeld } from "./compliance/dispatch-hold";
export { contactKeyringStatus, logContactKeyringStatus, type ContactKeyringStatus } from "./compliance/ledger-adapter";
export { recordCommunicationConsent, revokeCommunicationConsent } from "./speed/service";

export { loadSignalKeyrings, type SignalKeyrings } from "./signals/gateway/keyring-config";
export { ingestTwilioSms, ingestTwilioSmsRequest, type SmsRequestInput, endpointHmacs, endpointHmacsForActivation, type GatewayResult, type SmsGatewayDeps, type SmsGatewayInput } from "./signals/gateway/twilio-sms";
export { buildFormSignalRow, recordFormSignalTx, loadContactKeyring, type FormSignalInput } from "./signals/gateway/web-form";
export { processSignalsOnce, type Handler as SignalHandler, type Outcome as SignalOutcome, type PassResult as SignalPassResult } from "./signals/gateway/processing";
export { reconcileInboundSms, resolveUncertainDeliveries, releaseDispatchHoldVerified, type ProviderListingPort, type SuppressionPort, type ReconcileDeps, type ReconcileResult, type InboundItem } from "./signals/gateway/reconciliation";
export { signalOpsSnapshot, type SignalOpsSnapshot, type Querier as SignalQuerier } from "./signals/gateway/ops";
export { resolveIdentity, mayAssociate, RULE_VERSION as IDENTITY_RULE_VERSION, VERIFIED_BASES, type CandidateRel, type EventFacts, type Resolution as IdentityResolution, type IdentityOutcome, type ConflictReason as IdentityConflictReason, type Suppression as IdentitySuppression } from "./identity/resolver";
export { associateOpportunity, type OpportunityFacts, type OpportunityAssociation, type OpportunityDisposition } from "./identity/opportunity";
export { createIdentityHandler, COMMITTED as IDENTITY_COMMITTED, type IdentityWorkerDeps } from "./identity/worker";
export { listIdentityReviewCases, decideIdentityCase, type ReviewCase, type ReviewCandidate, type ReviewList } from "./identity/review-service";
export * from "./intelligence/config";

export * from "./intelligence/icp";
export * from "./intelligence/worker";
export { evaluateOpportunity, canonicalResult, CHANNELS, type Channel, type EvaluationRequest, type Evaluation, type EvidenceRow, type FirstPartyEvent, type PublicRecord, type PublicKind, type IdentityState, type AuthState, type ActionRec, type Classification as IntelClassification, type Confidence as IntelConfidence } from "./intelligence/evaluate";
export * from "./identity/confirmation";
export * from "./intelligence/finder-service";
export * from "./intelligence/shadow";

export { getIcp, saveIcp, IcpFormInput } from "./intelligence/icp-service";
export { getRadar, radarAct, getDiscoveryStorage, importDiscoveryScan, getRevenueReport, getPeriodReport, recordOutcomeEvent, correctOutcomeEvent, setAttributionPolicy, listOutcomeEntries, getBudget, getAutopilot, updateAutopilot, excludeBusiness, unexcludeBusiness, prepareDraftFor, decideDraftFor, sendDraftFor, runFollowUpsNow, runResearchNow, type AutopilotView, getContinuous, updateContinuous, setContinuousPaused, getDailySummary, type ContinuousView, type DailySummary, type OutcomeEntry, type BudgetView, type RevenueReport, type RadarState, type RadarItem, type RadarActionName } from "./discovery";
export { FINANCIAL_METRICS, financialMetric, type FinancialMetric } from "./discovery/metric-registry";
export { PERIODS, isPeriodKey, changePercent, type PeriodKey, type PeriodReport, type PeriodTotals } from "./discovery/period-report";
export { getAcquisitionSetup, previewAcquisitionPlan, saveAcquisitionDraft, activateAcquisitionPlan, buildPlanReview, normalizeAnswers, resolveServiceArea, matchIndustry, industryCapabilities, ONBOARDING_INDUSTRIES, ONBOARDING_OBJECTIVES, CONTACT_NOTE, EMPTY_ANSWERS, type OnboardingAnswers, type PlanReview, type AreaInput, type CapabilityRow, type AcquisitionSetupView, type ActivateResult, type Milestone } from "./discovery";

export { getFindView, confirmServices, runClientSearch, sourceStates, type FindView, type SearchOutcome, type SearchState } from "./demand/service";
export { draftAcquisitionPlan, approveAcquisitionPlan, pauseAcquisitionPlan, resumeAcquisitionPlan, cancelAcquisitionPlan, runAcquisitionPlan, getAcquisitionPlans, PLAN_AUTONOMY, type AcquisitionPlan, type PlanRun } from "./demand/acquisition-plans";
export { getAcquisitionPath, type AcquisitionPath, type PathStage } from "./demand/acquisition-path";
export { recordPracticeQuoteRequest, verifyQuoteRequest, startQuoteFromRequest, listQuoteRequestsTx, listQuoteRequestsForOrg, QUOTE_CAPTURE, type QuoteRequest } from "./demand/quote-capture";
export { saveProspect, recordNextAction, declineOpportunity, listSavedProspects, type SaveResult, type SavedProspect } from "./demand/conversion";
export { mapsSearch, mapsSearchStatus, saveMapsBusiness, normalizeMapsResults, callMapsSearch, mapsConfig, MapsSearchError, type MapsBusiness, type MapsSearchResult, type MapsSaveResult, type MapsStatus } from "./demand/maps-search";
export { getMapsAutopilot, saveMapsAutopilot, runMapsAutopilotNow, runMapsAutopilotPass, runMapsAutopilotAllTenants, MAX_AUTOPILOT_SEARCHES, type MapsAutopilotView, type MapsAutopilotPass, type MapsAutopilotConfig } from "./demand/maps-autopilot";
export { toOpportunityView, type OpportunityView } from "./demand/opportunity-view";
export { buildSearchProfile, proposeProfile, normalizeConfirmation, CUSTOMER_TYPES, type ServiceConfirmation, type ProposedProfile } from "./demand/profile-bridge";
