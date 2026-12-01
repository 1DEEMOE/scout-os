import { isStopKeyword } from "../../speed/sms";

export type ReceptionChannel = "sms" | "voice";
export type ReceptionPhase = "intake" | "offer" | "booked" | "escalated" | "closed";
export type IntakeKey = "name" | "vehicleOrJob" | "address" | "insurance";

export interface Intake {
  name: string | null;
  vehicleOrJob: string | null;
  address: string | null;
  insurance: string | null;
}

export interface SlotChoice {
  id: string;
  label: string;
}

export interface FlowState {
  phase: ReceptionPhase;
  greeted: boolean;
  intake: Intake;
  retries: number;
  offers: SlotChoice[];
  bookedSlotId: string | null;
  escalateReason: string | null;
  opening: string | null;
}

export interface FlowResult {
  state: FlowState;
  reply: string;
  bookedSlotId: string | null;
  stopped: boolean;
}

const ORDER: IntakeKey[] = ["name", "vehicleOrJob", "address", "insurance"];

const PROMPTS: Record<IntakeKey, string> = {
  name: "Who should we ask for?",
  vehicleOrJob: "What vehicle or job is this for?",
  address: "What address should we come to?",
  insurance: "Which insurance should we note, or say none?",
};

export function emptyFlow(): FlowState {
  return {
    phase: "intake",
    greeted: false,
    intake: { name: null, vehicleOrJob: null, address: null, insurance: null },
    retries: 0,
    offers: [],
    bookedSlotId: null,
    escalateReason: null,
    opening: null,
  };
}

export function greeting(): string {
  return "Thanks for contacting the shop. Who should we ask for?";
}

/** A request for a person. "agent" is intentionally not a match: callers say "insurance agent". */
export function wantsHuman(text: string): boolean {
  return /\b(human|representative|operator)\b/i.test(text) || /real person/i.test(text) || /talk to (a person|someone)/i.test(text);
}

function nextKey(intake: Intake): IntakeKey | null {
  return ORDER.find((key) => !intake[key]) ?? null;
}

function clean(text: string): string {
  return text.trim().replace(/\s+/g, " ").slice(0, 160);
}

function accepted(key: IntakeKey, text: string): string | null {
  const value = clean(text);
  if (!value || /^(idk|i don't know|i dont know|\?+|skip|unsure|not sure)$/i.test(value)) return null;
  if (!/[a-z0-9]/i.test(value)) return null;
  if ((key === "name" || key === "vehicleOrJob" || key === "insurance") && value.length < 2) return null;
  if (key === "address" && value.length < 6) return null;
  return value;
}

function slotIndex(text: string, offers: SlotChoice[]): number {
  const value = text.trim().toLowerCase();
  if (/^(1|first|the first|the first one)$/.test(value) && offers.length) return 0;
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= offers.length) return n - 1;
  return offers.findIndex((offer) => value === offer.label.toLowerCase() || value.includes(offer.label.toLowerCase()));
}

function finish(state: FlowState, reply: string, bookedSlotId: string | null, stopped: boolean): FlowResult {
  return { state, reply, bookedSlotId, stopped };
}

/**
 * One turn of the answering script. Pure: the service stores the result and
 * never delivers it. The first customer utterance is saved and answered with
 * a greeting; the next four answers fill name, vehicle or job, address, and
 * insurance, then an open slot can be held.
 */
export function stepFlow(state: FlowState, text: string, openSlots: SlotChoice[]): FlowResult {
  if (state.phase === "booked" || state.phase === "escalated" || state.phase === "closed") {
    return finish(state, "This conversation is already finished. A person can start a new one.", null, false);
  }
  if (isStopKeyword(text)) {
    return finish(
      { ...state, phase: "closed", escalateReason: "stop" },
      "You are opted out. We will not text this number again unless you text START. This confirmation was not sent.",
      null,
      true,
    );
  }
  if (wantsHuman(text)) {
    return finish(
      { ...state, phase: "escalated", escalateReason: "asked_for_human" },
      "A person on the team will take it from here. Nothing was sent outside the shop.",
      null,
      false,
    );
  }
  if (!state.greeted) {
    return finish(
      { ...state, greeted: true, opening: clean(text) || null },
      greeting(),
      null,
      false,
    );
  }
  if (state.phase === "offer") {
    const index = slotIndex(text, state.offers);
    if (index >= 0) {
      const slot = state.offers[index]!;
      return finish(
        { ...state, phase: "booked", bookedSlotId: slot.id },
        `Booked: ${slot.label}. A person will confirm before anyone is notified.`,
        slot.id,
        false,
      );
    }
    if (/^(none|later|no|not now)$/i.test(text.trim())) {
      return finish(
        { ...state, phase: "escalated", escalateReason: "declined_slots" },
        "No slot was held. A person will follow up.",
        null,
        false,
      );
    }
    return finish(state, `Reply with a number from 1 to ${state.offers.length}, or say later.`, null, false);
  }

  const key = nextKey(state.intake);
  if (!key) return finish(state, "A person will follow up.", null, false);
  const value = accepted(key, text);
  if (!value) {
    const retries = state.retries + 1;
    if (retries >= 2) {
      return finish(
        { ...state, retries, phase: "escalated", escalateReason: "intake_stuck" },
        "A person will take this so we don't guess. Nothing was booked.",
        null,
        false,
      );
    }
    return finish({ ...state, retries }, `I didn't catch that. ${PROMPTS[key]}`, null, false);
  }
  const intake: Intake = { ...state.intake, [key]: value };
  const following = nextKey(intake);
  if (following) return finish({ ...state, intake, retries: 0 }, PROMPTS[following], null, false);
  if (!openSlots.length) {
    return finish(
      { ...state, intake, retries: 0, phase: "escalated", escalateReason: "no_availability" },
      "I have the details. There is no open slot on the board, so a person will follow up.",
      null,
      false,
    );
  }
  const lines = openSlots.map((slot, i) => `${i + 1}. ${slot.label}`).join(" ");
  return finish(
    { ...state, intake, retries: 0, phase: "offer", offers: openSlots },
    `Open times: ${lines}. Reply with a number.`,
    null,
    false,
  );
}

export function summaryOf(state: FlowState): string {
  const intake = state.intake;
  const outcome =
    state.phase === "booked"
      ? "A slot was held on the board."
      : state.phase === "escalated"
        ? `Handed to a person (${state.escalateReason ?? "unspecified"}).`
        : state.phase === "closed"
          ? "The customer opted out."
          : "Still in progress.";
  return `MOCK summary. ${intake.name ?? "Unknown"} — ${intake.vehicleOrJob ?? "job not captured"} at ${intake.address ?? "address not captured"}. Insurance: ${intake.insurance ?? "not captured"}. ${outcome}`.slice(0, 500);
}

export function slotLabel(startsAt: string, endsAt: string): string {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return "";
  return `${start.toISOString().slice(0, 16).replace("T", " ")}–${end.toISOString().slice(11, 16)} UTC`;
}
