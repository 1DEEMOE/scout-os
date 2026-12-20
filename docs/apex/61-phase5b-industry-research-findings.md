# 61. Phase 5B sourced industry intelligence (bounded: four representative industries)

Method: web searches on 2026-12-08, standard mode, one query per industry; claims below are limited to what the retrieved pages say. **Scope is deliberately small**: auto glass fleets, commercial cleaning, HVAC for property managers, salon retention. The other 14 industries were not researched and keep their engineering hypotheses (doc 55). Source quality is graded: **trade press** (independent editorial), **association** (ACCA, BSCAI, ISSA named), **vendor** (software or franchise companies that sell to these businesses and have a commercial interest). Vendor figures are directional, not independent.

## Findings
### Auto glass and fleet or dealer accounts (commercial-account model)
- Shops treat commercial accounts as a category that includes fleets, body shops, dealerships, rental agencies and government departments, and some accounts act mainly as **referral sources** rather than sending work directly. [vendor: Omega EDI](https://omegaedi.com/posts/Phase-1-Commercial-Accounts/)
- Winning fleet partnerships is **highly competitive**; a shop needs a competitive advantage at low cost. [trade press: FenderBender](https://www.fenderbender.com/articles/686-excelling-at-fleet-work)
- Many large organisations are self-insured, so fleet work can carry higher margins than insurer-paid work. [trade press: FenderBender](https://www.fenderbender.com/33030783)
- Many fleets run **internal repair shops** that handle most maintenance, so a fleet is not automatically an outsourcing buyer. [vendor: Fullbay](https://www.fullbay.com/blog/how-to-attract-fleet-customers-independent-repair-shop/)
- Franchise brands package fleet work as a named program with priority scheduling. [vendor: Glass Doctor FleetCare+](https://glassdoctor.com/auto-glass/fleet-services)
What it supports: dealerships, fleets, rental and collision shops are legitimate **relevance** categories. What it does not support: that any particular listed business buys glass work. That stays unknown until a person confirms it.

### Commercial cleaning (contract model)
- Opportunity channels named: bid and RFP sites, government procurement portals, property managers, networking groups, direct outreach. [vendor: Jobber](https://www.getjobber.com/academy/cleaning/how-to-find-commercial-cleaning-contracts)
- The first sales step is identifying the person with authority to hire, such as a property manager or facility director. [vendor: Service Fusion](https://www.servicefusion.com/blog/how-to-get-commercial-cleaning-contracts)
- Facility managers can be reluctant to change contractors even when they want to. [trade press: CMM](https://cmmonline.com/articles/where-cleaning-contracts-are-really-won-or-lost)
- Industry associations named for networking: BSCAI and ISSA. [vendor: TEAM Software](https://teamsoftware.com/blog/earn-more-cleaning-contracts-and-grow-your-commercial-client-list)

### HVAC for property managers and commercial buildings (contract model)
- The biggest obstacle to selling commercial preventive-maintenance agreements is **identifying the ultimate decision maker**, per a service vice president quoted by ACCA. [association blog: ACCA](https://hvac-blog.acca.org/?p=17730)
- Some commercial agreements are won through existing-customer referrals, service-call follow-ups, and relationships technicians build. [vendor: ServiceTitan](https://servicetitan.com/blog/commercial-hvac-sales-process)
- Tenant, owner and management company may have different responsibilities for the same building, so the manager must be verified. [vendor-style guide: StartBusinessByState](https://startbusinessbystate.com/?p=15939)

### Salon retention (appointment-retention model)
- Retention benchmarks differ by vendor and by definition: Boulevard's analysis of its platform data reports about 45% average and 70% for high performers [vendor: Boulevard](https://www.joinblvd.com/blog/client-retention-formula); Phorest cites about 30% new-client and 68% existing-client retention [vendor: Phorest](https://www.phorest.com/?p=10215); Mindbody cites 30 to 40% for new and 60 to 70% for returning clients [vendor: Mindbody](https://www.mindbodyonline.com/en-gb/business/education/blog/client-retention-salon-spa). These cannot be pooled or treated as a target.
- Booking the next visit before leaving is associated with higher retention (Mindbody figure above, vendor-reported).

## What this changes
1. **Who decides is a recurring unknown** in contract-style industries (cleaning, HVAC). The engine already lists "who decides" as unknown for contract strategies; this is evidence to keep it as a first-class research question and never infer it from a listing.
2. **Existing customers and referrals are a named channel** even in contract industries. The universal layer's "existing customers" group should be added by default to the contract model's customer groups (recommended change, **not yet made**; no code changed from this research).
3. **Fleets may self-serve**, so "fleet" stays a relevance category, never an intent claim.
4. Salon benchmarks must not appear as product targets or promises; if shown at all they carry the vendor and "definitions differ".

## What this does not do
It does not validate any engine pack, turn a hypothesis into a fact, or show that any acquisition model works for Nodwright customers. Evidence of effectiveness remains zero until the pilot (doc 54) and real customer outcomes.
