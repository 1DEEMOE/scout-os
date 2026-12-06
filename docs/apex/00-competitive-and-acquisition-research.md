# Project Apex, Wave 0: competitive and acquisition research

Research date: 2026-12-06. Author: implementing agent. Not independently reviewed.

**Method and limits.** Findings come from web search results (page excerpts), not from opening every vendor page or using any product. Prices are therefore "as reported on the cited page at the date shown"; many are third-party summaries of vendor pages. No competitor was logged into, scraped, or tested. Customer complaints are taken from review sites and are customer-reported, not verified. Evidence classes: **VND** vendor claim, **CUS** customer-reported, **3P** third-party analysis, **INF** my inference, **PRP** proposed for Nodwright, **UNV** not yet researched.

## 1. Competitive evidence (what was actually found)
| Competitor | Segment | Reported pricing (2026) | Reported strengths | Reported weaknesses | Class / source |
|---|---|---|---|---|---|
| Apollo.io | B2B sales teams | Free; $49 / $79 / $119 per seat/mo billed annually; credits per seat; internal use only, no resale | 240M+ contacts, built-in email sequencing | credits expire; bounce rates up to 35% reported; steep UI | 3P/VND. pipeline.zoominfo.com/sales/apollo-pricing, fullenrich.com/content/apollo-pricing, apollo.io/pricing (excerpt) |
| ZoomInfo | Mid/large B2B | No list price; entry ~$14,995/yr, median contract ~$31.9K/yr (Vendr, 1,313 purchases); intent add-ons $5-15K | deepest US B2B data | auto-renew clauses, 10-40% renewal rises, accuracy ~75-85% by third-party estimate, 231 BBB complaints/3 yrs | 3P/CUS. cleverly.co/blog/zoominfo-review, pin.com/blog/zoominfo-pricing, prospeo.io/s/zoominfo-pros-and-cons |
| Clay | GTM engineers | Free; Launch $185; Growth $495/mo; Data Credits + Actions (changed 2026-03-11) | orchestrates many data vendors | needs technical skill; two meters | VND/3P. clay.com/blog/introducing-clays-new-pricing, crustdata.com/reviews/clay |
| Lusha / Seamless.AI / RocketReach / UpLead | contact data | Lusha $37-300/mo, Seamless ~$147/mo (250 credits), RocketReach $49-209, UpLead $99 for 170 credits | cheap entry | vendor accuracy claims 85-98% unverified; credit burn | VND/3P. resources.rework.com (RocketReach vs Lusha), leadiq.com/blog/seamless-ai-pricing |
| 6sense / Demandbase / Bombora | enterprise ABM, intent | median ~$58-66K/yr; Bombora ~$25-80K/yr | co-op intent data | priced out of small business; opaque | 3P. prospeo.io/s/intent-data-pricing |
| Instantly / Smartlead | cold-email infrastructure | ~$37-$358/mo, unlimited mailboxes; reply rate avg 3.43% (Instantly's own report) | cheap volume sending | no data layer; deliverability and compliance risk fall on user | VND. instantly.ai/blog/instantly-vs-apollo-vs-smartlead-comparison |
| 11x / Artisan (AI SDRs) | B2B sales teams | 11x from ~$3,750/mo ($45K/yr annual); Artisan from ~$250/mo | autonomous outbound | reports of generic emails, hallucinated news, zero-meeting campaigns, annual-contract disputes (some from competitors' blogs) | 3P/CUS. close.com/blog/ai-sdr-sales-agent-tools-compared, artisan.co and 11x.ai guides (competitor-authored) |
| Jobber | home-service operations | Core $29-49, Connect $99-149, Grow $149-299, Plus ~$529/mo; add-ons incl. Marketing Suite $79-99, Pipeline $49 | all-in-one field-service ops | frequent 2026 price rises; no free plan | 3P. pricingsaas.com/companies/jobber, getjobber.com/pricing-plans |
| Housecall Pro / ServiceTitan | field-service | Housecall from $59/user/mo; ServiceTitan custom, ~$250-498/user/mo reported | ops + dispatch | real cost for small shop $450-700/mo | 3P. costbench.com, pipelineon.com |
| HighLevel | agencies/SMB marketing | $97 / $297 / $497 per mo | unlimited contacts, white-label | usage charges extra (email, phone +5%) | 3P. apexure.com/blog/gohighlevel-pricing |
| Podium / Birdeye / Thryv | local-business messaging and reviews | Podium quote-only; Thryv from $244/mo | texting, reviews | 78% of one Capterra sample called pricing expensive | CUS/3P. g2.com/compare/podium-vs-thryv, capterra.com Podium |
| Angi / Thumbtack | home-service marketplaces | Thumbtack ~$15-80+/lead (pro-set price); Angi per-lead, up to 5 pros per request; Angi ~$47 revenue/lead Q3 2026 | ready-made homeowner demand | pay per lead win or lose; 2023 FTC order against HomeAdvisor (up to $7.2M); refund friction | CUS/3P. involve.me/blog/are-angi-leads-worth-it, groupon.com/merchant/groupon-vs-thumbtack-vs-angi, housecallpro.com |
| Google Local Services Ads | local pay-per-lead | ~$53 blended CPL (SearchLight, Feb 2026, $6.7M spend sample); HVAC ~$51, roofer ~$162, plumbing ~$57-69; 43.9% booking rate, ~$233 per paying customer | high-intent | rises with competition; Google publishes no CPL | 3P. adwave.com/resources/cost-per-lead-by-industry, enrichlabs.ai, themediacaptain.com |
| Fresha / Vagaro / Square Appointments / Mindbody | beauty and wellness booking | Fresha $19.95 solo + 20% new-client fee via marketplace; Square free-$149/loc; Mindbody from ~$79-139 | booking + marketplace | marketplace fees; only 7 of 10 compared tools run a consumer marketplace | 3P. biz.booksy.com (competitor-authored), zenoti.com |
| **Not yet researched** | Cognism, Common Room, Unify (only a vendor stats page seen), Persana, Salesloft, Outreach, FieldPulse, Workiz, Yelp Ads, Bark, Reply.io, LeadFuze | | | | **UNV**. Matrix rows stay empty rather than guessed. |

## 2. Where the market leaves room (INF, supported by the evidence above)
1. **Price gap.** Data/intent tools start at ~$15-60K/yr; AI SDRs ~$45K+/yr; marketplaces charge $15-160 per lead whether or not it converts. The service businesses Nodwright targets mostly pay $0-$300/mo for software. Nothing found sits between "cheap contact list" and "enterprise contract".
2. **Trust gap.** The two most-cited complaints across categories are stale or wrong data (ZoomInfo, Apollo, Seamless) and generic or fabricated AI outreach (Artisan/11x). Both are fixable by design: evidence-backed claims, unknown stays unknown, no auto-send.
3. **Fit gap.** B2B sales tools assume company-employee prospects with seats and email. A mobile auto-glass or cleaning business wants fleets, property managers, dealerships and local commercial accounts; the field-service suites do not discover them.
4. **Attribution gap.** Marketplaces charge per lead; none reviewed tie spend to collected revenue for the owner. (Not verified for every product.)
5. **Where Nodwright loses today.** Contact-data breadth (Apollo 240M+ contacts vs. none), enterprise intent data, deliverability infrastructure, marketplace demand. Nodwright must not compete on those.

No market-leadership claim is made or supported.

## 3. How service businesses acquire customers (evidence limited)
- Local pay-per-lead is the benchmark alternative: Google LSA ~$53 CPL, 43.9% book rate, ~$233 per paying customer (3P, SearchLight/Enrich Labs). A discovery product has to beat roughly $233 per acquired customer, or cost far less per useful opportunity, to be credible. **INF.**
- 49% of 180 surveyed local businesses named cost as the top lead-gen challenge at scale, 24% lead quality (Neil Patel survey, unrandomized, CUS-class). neilpatel.com/marketing-stats/primary-lead-gen-challenges
- Churn drivers in lead and sales tools: stale data, nobody logs in, no visible ROI (churnkey.co martech page, vcita SMB survey July 2025, 3P). Design consequence: show usefulness weekly and tie it to outcomes.
- Not yet researched in depth: referral/partnership economics, procurement win rates, seasonal patterns per industry, B2C appointment businesses. These stay open items in the plan.

## 4. Compliance findings that bind the design
- FTC: CAN-SPAM has **no business-to-business exception**; every commercial email needs accurate headers, a physical address and an honored opt-out (within 10 business days); penalties up to $53,088 per email. ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business
- Telemarketing Sales Rule exempts most calls to businesses; TCPA text rules do not distinguish business from personal mobiles. (3P summary at resources.rework.com; not legal advice.)
- Consequence: Nodwright's existing stricter controls (suppression, per-channel authorization, default OFF) stay as they are. Any B2B outreach policy needs the separate reviewed proposal the directive requires. **Counsel review not obtained.**
