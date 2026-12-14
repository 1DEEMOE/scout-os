/**
 * SYNTHETIC fixtures for the six-industry journey audit (Phase 1A). Every person and business is invented,
 * every email is @example.test, every name carries "(SYNTHETIC)". Geography is metro Atlanta, GA (the auto
 * glass pilot metro) with real county names and plausible coordinates. Signals use each trade's actual signal
 * kinds: storm reports (NOAA SPC CSV format), building permits (the permits adapter's row shape), the pest
 * pressure model, and owner-attested past customers. Nothing here is a real record or a measured result.
 */
export const AREA = [
  { state: "GA", county: "Fulton" },
  { state: "GA", county: "Cobb" },
  { state: "GA", county: "DeKalb" },
];

/** Storm reports 3 days before the run, SPC "today" CSV layout (tornado, wind, hail sections). */
export function spcCsv() {
  return [
    "Time,F_Scale,Location,County,State,Lat,Lon,Comments",
    "2140,UNK,2 NW Kennesaw,Cobb,GA,34.04,-84.64,Brief tornado touchdown, trees down. (SYNTHETIC)",
    "Time,Speed,Location,County,State,Lat,Lon,Comments",
    "2205,70,Midtown Atlanta,Fulton,GA,33.78,-84.38,Measured gust at rooftop station. (SYNTHETIC)",
    "Time,Size,Location,County,State,Lat,Lon,Comments",
    "2110,175,1 S Marietta,Cobb,GA,33.94,-84.55,Golf ball size hail on Roswell St. (SYNTHETIC)",
    "2125,075,Decatur,DeKalb,GA,33.77,-84.30,Penny size hail. (SYNTHETIC)",
  ].join("\n");
}

/** Building permits (plumbing/any-trade). One is 50+ miles away and must not match anyone. */
export function permitRows(now: Date) {
  const d = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);
  return [
    { permitId: "SYN-P-1001", address: "250 Ponce de Leon Ave NE, Atlanta", county: "Fulton", state: "GA", issuedAt: d(4), workType: "Water heater replacement", lat: 33.772, lon: -84.369 },
    { permitId: "SYN-P-1002", address: "1400 Church St, Decatur", county: "DeKalb", state: "GA", issuedAt: d(9), workType: "Bathroom remodel with new plumbing", lat: 33.79, lon: -84.29 },
    { permitId: "SYN-P-1003", address: "88 Main St, Gainesville", county: "Hall", state: "GA", issuedAt: d(5), workType: "Sewer lateral repair", lat: 34.298, lon: -83.824 },
  ];
}

export type Row = { name: string; email: string; phone: string; address: string; city: string; county: string; state: string; zip: string; lat: string; lon: string; note: string };
const r = (name: string, email: string, address: string, city: string, county: string, zip: string, lat: number | "", lon: number | "", note: string): Row =>
  ({ name: `${name} (SYNTHETIC)`, email, phone: "", address, city, county, state: "GA", zip, lat: String(lat), lon: String(lon), note });

/** Prospects per trade. `note` says what a person would expect, and why; the runner checks it. */
export const PROSPECTS: Record<string, Row[]> = {
  auto_glass: [
    r("Peachtree Fleet Services", "dispatch@peachtree-fleet.example.test", "1200 Roswell St", "Marietta", "Cobb", "30060", 33.945, -84.548, "fleet yard 0.5 mi from 1.75 in. hail: should rank high"),
    r("Cobb Motor Dealers", "service@cobb-motors.example.test", "900 Cobb Pkwy", "Marietta", "Cobb", "30060", 33.96, -84.52, "dealership lot ~2 mi from large hail: should rank"),
    r("Metro Rental Cars Midtown", "ops@metro-rental.example.test", "800 W Peachtree St", "Atlanta", "Fulton", "30318", 33.776, -84.387, "rental lot near 70 mph gust: should rank, below hail"),
    r("Decatur Body & Paint", "front@decatur-body.example.test", "330 W Ponce de Leon", "Decatur", "DeKalb", "30030", 33.775, -84.302, "body shop near small hail: lower"),
    r("Northside Property Management", "maint@northside-pm.example.test", "50 Hurt Plaza", "Atlanta", "Fulton", "30303", "", "", "county-only record: ranks lower (no coordinates)"),
    r("Gainesville Glass Directory Listing", "", "1 Directory Way", "Gainesville", "Hall", "30501", 34.3, -83.82, "directory listing only, outside service area: must never appear, never hot"),
    r("Dana Whitfield", "dana.whitfield@example.test", "14 Sandtown Rd", "Marietta", "Cobb", "30064", "", "", "attested past customer: reactivation lead"),
    r("Ruled Out Prospect", "ruled.out@example.test", "22 Atlanta Rd", "Smyrna", "Cobb", "30080", 33.88, -84.51, "will be disqualified by a person: must stay ruled out"),
  ],
  roofing: [
    r("Hilltop Homeowners Association", "board@hilltop-hoa.example.test", "5 Hilltop Ct", "Marietta", "Cobb", "30060", 33.941, -84.552, "homes 0.3 mi from 1.75 in. hail: high"),
    r("Kennesaw Townhomes", "office@kennesaw-th.example.test", "100 Chastain Rd", "Kennesaw", "Cobb", "30144", 34.035, -84.632, "near tornado report: high"),
    r("Midtown Office Tower", "facilities@midtown-tower.example.test", "999 Peachtree St", "Atlanta", "Fulton", "30318", 33.781, -84.383, "near 70 mph gust: medium"),
    r("Dana Whitfield", "dana.whitfield@example.test", "14 Sandtown Rd", "Marietta", "Cobb", "30064", "", "", "attested past customer: reactivation lead"),
  ],
  hvac: [
    r("Kennesaw Townhomes", "office@kennesaw-th.example.test", "100 Chastain Rd", "Kennesaw", "Cobb", "30144", 34.035, -84.632, "rooftop units near tornado: high"),
    r("Midtown Office Tower", "facilities@midtown-tower.example.test", "999 Peachtree St", "Atlanta", "Fulton", "30318", 33.781, -84.383, "rooftop units near 70 mph gust: ranks"),
    r("Hilltop Homeowners Association", "board@hilltop-hoa.example.test", "5 Hilltop Ct", "Marietta", "Cobb", "30060", 33.941, -84.552, "near hail only: HVAC ignores hail, must not rank on hail"),
    r("Dana Whitfield", "dana.whitfield@example.test", "14 Sandtown Rd", "Marietta", "Cobb", "30064", "", "", "attested past customer: reactivation lead"),
  ],
  plumbing: [
    r("Ponce Lofts", "manager@ponce-lofts.example.test", "260 Ponce de Leon Ave NE", "Atlanta", "Fulton", "30308", 33.773, -84.368, "next to a water-heater permit: ranks"),
    r("Church Street Residence", "owner@church-st.example.test", "1410 Church St", "Decatur", "DeKalb", "30030", 33.791, -84.291, "next to a plumbing remodel permit: ranks"),
    r("Hilltop Homeowners Association", "board@hilltop-hoa.example.test", "5 Hilltop Ct", "Marietta", "Cobb", "30060", 33.941, -84.552, "near hail only: plumbing ignores storms"),
    r("Dana Whitfield", "dana.whitfield@example.test", "14 Sandtown Rd", "Marietta", "Cobb", "30064", "", "", "attested past customer: reactivation lead"),
  ],
  pest_control: [
    r("Midtown Restaurant Group", "ops@midtown-restaurants.example.test", "55 14th St", "Atlanta", "Fulton", "30318", 33.786, -84.385, "state-wide seasonal pressure only: low (December)"),
    r("Dana Whitfield", "dana.whitfield@example.test", "14 Sandtown Rd", "Marietta", "Cobb", "30064", "", "", "attested past customer: reactivation lead"),
  ],
  general: [
    r("Hilltop Homeowners Association", "board@hilltop-hoa.example.test", "5 Hilltop Ct", "Marietta", "Cobb", "30060", 33.941, -84.552, "near large hail: ranks"),
    r("Ponce Lofts", "manager@ponce-lofts.example.test", "260 Ponce de Leon Ave NE", "Atlanta", "Fulton", "30308", 33.773, -84.368, "near a permit and a gust: ranks"),
    r("Dana Whitfield", "dana.whitfield@example.test", "14 Sandtown Rd", "Marietta", "Cobb", "30064", "", "", "attested past customer: reactivation lead"),
  ],
};

export const PAST_CUSTOMER_EMAIL = "dana.whitfield@example.test";
export const RULED_OUT_EMAIL = "ruled.out@example.test";

export function prospectsCsv(rows: Row[]) {
  const head = "name,email,phone,address,city,county,state,zip,lat,lon";
  return [head, ...rows.map((x) => [x.name, x.email, x.phone, x.address, x.city, x.county, x.state, x.zip, x.lat, x.lon].join(","))].join("\n");
}

/** Which signal sources each trade's pack actually scores (mirrors the pack signalKinds). */
export const SOURCES: Record<string, { storms: boolean; permits: boolean; pest: boolean; reactivation: true }> = {
  auto_glass: { storms: true, permits: false, pest: false, reactivation: true },
  roofing: { storms: true, permits: false, pest: false, reactivation: true },
  hvac: { storms: true, permits: false, pest: false, reactivation: true },
  plumbing: { storms: false, permits: true, pest: false, reactivation: true },
  pest_control: { storms: false, permits: false, pest: true, reactivation: true },
  general: { storms: true, permits: true, pest: true, reactivation: true },
};
