/**
 * Buyer-intent screening for public text. A record is rejected only on POSITIVE evidence that it is not a request
 * (advertising by a seller, or educational/how-to content). Absence of a buying verb stays "unknown" and passes,
 * because real notices are often imperative ("Install sod on a new retail pad").
 */
export type TextIntent = "request" | "seller" | "educational" | "unknown";

const EDUCATIONAL_TITLE = /^\s*(?:is|are|do|does|can|should|what|why|how)\b[^.]*\?|\bhere(?:'s| is) why\b|\bexplained\b|\bchecklist for (?:fall|spring|winter|summer)\b|\b(?:seasonal|spring|fall|winter|summer) (?:cleaning )?(?:tips|checklist)\b|\bbuyer'?s guide\b|\b(?:how to|how often|how do|how much|how long|what is|what are|guide|tips|basics|explainer|beginner'?s?|diy|checklist for homeowners|pros and cons|vs\.?)\b|^\s*\d+\s+(?:signs|ways|tips|reasons|things|mistakes|questions)\b|\bwhy\b.*\bmatters?\b|\bwhen to\b|\bsigns? (?:you|your)\b|\bdeductions you may\b|\bquestions to ask\b/i;
const EDUCATIONAL_BODY = /\b(?:a guide to|read our tips|learn (?:the|how)|warning signs|beginner'?s explainer|an explainer|homeowner'?s guide|seasonal .* tips|maintenance interval guide|five (?:reasons|questions)|how long (?:shingles|it takes))\b/i;
const SELLER = /\b(?:we (?:offer|provide|prepare|clean|do|specialize|serve|are (?:a|an|the))\b|our (?:technicians|crews|team|mechanics|company|experts|staff)\b|call (?:us )?(?:now|today)|call for (?:a )?(?:free )?(?:quote|pricing|estimate)|free (?:quotes?|estimates?|inspections?|diagnostics?|walkthroughs?|walk-through)|licensed and insured|insured crews|serving (?:the )?(?:metro|roswell|atlanta|north|south|east|west)|from \$\d|same-day|family-owned|financing available|affordable|made easy|file with us|reliable crews|available 24\/7|ase certified|best (?:\w+ ){0,2}(?:pros|experts|company)|maximum refund|satisfaction guaranteed)\b/i;
const BUYER = /\b(?:(?:we|i|our \w+|county|city|school|authority|district|hoa|firm|company|contractor|nonprofit|restaurant|clinic|congregation|office|department)\s+(?:needs?|seeks?|requests?|requires?|is requesting|are requesting|is seeking|are seeking|wants?)|(?:requests?|seeks?|seeking|requesting|invitation to bid|solicitation|request for proposals?|rfp|rfq|looking for|wanted|vendors? (?:invited|wanted)|quotes? due|bids? due|please send (?:pricing|quotes?)|need help)\b)/i;

export function classifyIntent(title: string, excerpt: string): TextIntent {
  const text = `${title}. ${excerpt}`;
  const seller = SELLER.test(text);
  if (EDUCATIONAL_TITLE.test(title) || EDUCATIONAL_BODY.test(text)) return "educational";
  const buyer = BUYER.test(text.replace(/\byou(?:r)?\s+\w+\s+needs?\b/gi, ""));
  if (seller && !buyer) return "seller";
  if (seller && buyer && /\b(?:we (?:offer|provide)|call (?:us )?(?:now|today)|free (?:quotes?|estimates?))\b/i.test(text)) return "seller";
  return buyer ? "request" : "unknown";
}
