/** The quick setup steps and a plain time estimate for each point in them. */
export const QUICKSTART_STEPS = [
  { n: 1, title: "Your business", minutesLeft: 5 },
  { n: 2, title: "Connect your email", minutesLeft: 3 },
  { n: 3, title: "What Nodwright should watch", minutesLeft: 1 },
] as const;

export type QuickstartStep = 1 | 2 | 3;

export function stepFromOnboarding(step: string | null): QuickstartStep {
  if (step === "connect") return 2;
  if (step === "invite" || step === "data" || step === "finish") return 3;
  return 1;
}

/**
 * The steps a person actually sees. The email step is shown only when this
 * server can connect email (or it's already connected): otherwise it would be
 * a dead end that only says "not available".
 */
export function visibleSteps(emailStep: boolean): QuickstartStep[] {
  return emailStep ? [1, 2, 3] : [1, 3];
}

/** Where `step` sits in what the person sees: "Step n of total" and minutes left. */
export function stepPosition(step: QuickstartStep, emailStep: boolean): { n: number; total: number; minutesLeft: number; title: string } {
  const steps = visibleSteps(emailStep);
  // A hidden email step counts as done: show the next visible one.
  const shown = steps.includes(step) ? step : 3;
  const idx = steps.indexOf(shown);
  const minutesLeft = emailStep ? QUICKSTART_STEPS[shown - 1]!.minutesLeft : shown === 1 ? 2 : 1;
  return { n: idx + 1, total: steps.length, minutesLeft, title: QUICKSTART_STEPS[shown - 1]!.title };
}

export function quickstartProgress(step: string | null, emailStep = true): { done: number; total: number; nextLabel: string; minutesLeft: number } {
  const p = stepPosition(stepFromOnboarding(step), emailStep);
  return { done: p.n - 1, total: p.total, nextLabel: p.title, minutesLeft: p.minutesLeft };
}

export const minutesText = (m: number) => (m <= 1 ? "about a minute left" : `about ${m} minutes left`);

/** Shown first so nobody has to scroll 60 business types. Search and "See all" cover the rest. */
export const POPULAR_PACKS = ["plumbing", "hvac", "roofing", "house_cleaning", "landscaping", "auto_repair", "hair_salon", "restaurant", "general"] as const;
