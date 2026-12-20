/**
 * ZIP → US county/state helper for the setup wizard service-area step.
 *
 * Uses a compact built-in table of common metro ZIPs plus a deterministic
 * fallback that never invents a county name when unknown: callers must
 * supply county+state explicitly when ZIP is not in the table.
 *
 * This is NOT a full USPS database. Unknown ZIPs return null.
 */

export interface ZipCounty {
  zip: string;
  county: string;
  state: string; // 2-letter
  city?: string;
}

/** Curated set covering demo + common roofing pilot metros. Expand via data files later. */
const ZIP_TABLE: Record<string, Omit<ZipCounty, 'zip'>> = {
  // Metro Atlanta (Ascend Auto Glass pilot). Primary county per worldpostalcodes.org, geopostcodes.com,
  // worldpopulationreview.com and zip-codes.com (checked 2026-12-14). ZIPs that straddle counties are left out on purpose.
  '30004': { county: 'Fulton', state: 'GA', city: 'Alpharetta' },
  '30005': { county: 'Fulton', state: 'GA', city: 'Alpharetta' },
  '30022': { county: 'Fulton', state: 'GA', city: 'Alpharetta' },
  '30318': { county: 'Fulton', state: 'GA', city: 'Atlanta' },
  '30331': { county: 'Fulton', state: 'GA', city: 'Atlanta' },
  '30349': { county: 'Fulton', state: 'GA', city: 'Atlanta' },
  '30066': { county: 'Cobb', state: 'GA', city: 'Marietta' },
  '30067': { county: 'Cobb', state: 'GA', city: 'Marietta' },
  '30068': { county: 'Cobb', state: 'GA', city: 'Marietta' },
  '30127': { county: 'Cobb', state: 'GA', city: 'Powder Springs' },
  '30144': { county: 'Cobb', state: 'GA', city: 'Kennesaw' },
  '30002': { county: 'DeKalb', state: 'GA', city: 'Avondale Estates' },
  '30021': { county: 'DeKalb', state: 'GA', city: 'Clarkston' },
  '30032': { county: 'DeKalb', state: 'GA', city: 'Decatur' },
  '30033': { county: 'DeKalb', state: 'GA', city: 'Decatur' },
  '30034': { county: 'DeKalb', state: 'GA', city: 'Decatur' },
  '30035': { county: 'DeKalb', state: 'GA', city: 'Decatur' },
  '30038': { county: 'DeKalb', state: 'GA', city: 'Lithonia' },
  '30058': { county: 'DeKalb', state: 'GA', city: 'Lithonia' },
  '30083': { county: 'DeKalb', state: 'GA', city: 'Stone Mountain' },
  '30084': { county: 'DeKalb', state: 'GA', city: 'Tucker' },
  '30087': { county: 'DeKalb', state: 'GA', city: 'Stone Mountain' },
  '30088': { county: 'DeKalb', state: 'GA', city: 'Stone Mountain' },
  '30019': { county: 'Gwinnett', state: 'GA', city: 'Dacula' },
  '30039': { county: 'Gwinnett', state: 'GA', city: 'Snellville' },
  '30043': { county: 'Gwinnett', state: 'GA', city: 'Lawrenceville' },
  '30044': { county: 'Gwinnett', state: 'GA', city: 'Lawrenceville' },
  '30045': { county: 'Gwinnett', state: 'GA', city: 'Lawrenceville' },
  '30047': { county: 'Gwinnett', state: 'GA', city: 'Lilburn' },
  '30092': { county: 'Gwinnett', state: 'GA', city: 'Peachtree Corners' },
  '30093': { county: 'Gwinnett', state: 'GA', city: 'Norcross' },
  '30096': { county: 'Gwinnett', state: 'GA', city: 'Duluth' },
  '30236': { county: 'Clayton', state: 'GA', city: 'Jonesboro' },
  // Denver metro (demo SPC sample area)
  '80202': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80203': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80204': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80205': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80206': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80209': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80210': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80211': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80218': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80220': { county: 'Denver', state: 'CO', city: 'Denver' },
  '80014': { county: 'Arapahoe', state: 'CO', city: 'Aurora' },
  '80015': { county: 'Arapahoe', state: 'CO', city: 'Aurora' },
  '80016': { county: 'Arapahoe', state: 'CO', city: 'Aurora' },
  '80134': { county: 'Douglas', state: 'CO', city: 'Parker' },
  '80401': { county: 'Jefferson', state: 'CO', city: 'Golden' },
  // Dallas / Fort Worth
  '75201': { county: 'Dallas', state: 'TX', city: 'Dallas' },
  '75202': { county: 'Dallas', state: 'TX', city: 'Dallas' },
  '76001': { county: 'Tarrant', state: 'TX', city: 'Arlington' },
  // Phoenix
  '85001': { county: 'Maricopa', state: 'AZ', city: 'Phoenix' },
  '85003': { county: 'Maricopa', state: 'AZ', city: 'Phoenix' },
  // Atlanta
  '30301': { county: 'Fulton', state: 'GA', city: 'Atlanta' },
  '30303': { county: 'Fulton', state: 'GA', city: 'Atlanta' },
  '30305': { county: 'Fulton', state: 'GA', city: 'Atlanta' },
  '30080': { county: 'Cobb', state: 'GA', city: 'Smyrna' },
  '30082': { county: 'Cobb', state: 'GA', city: 'Smyrna' },
  '30060': { county: 'Cobb', state: 'GA', city: 'Marietta' },
  '30062': { county: 'Cobb', state: 'GA', city: 'Marietta' },
  '30064': { county: 'Cobb', state: 'GA', city: 'Marietta' },
  '30030': { county: 'DeKalb', state: 'GA', city: 'Decatur' },
  '30075': { county: 'Fulton', state: 'GA', city: 'Roswell' },
  '30328': { county: 'Fulton', state: 'GA', city: 'Sandy Springs' },
  // Chicago
  '60601': { county: 'Cook', state: 'IL', city: 'Chicago' },
  '60602': { county: 'Cook', state: 'IL', city: 'Chicago' },
  // Houston
  '77001': { county: 'Harris', state: 'TX', city: 'Houston' },
  '77002': { county: 'Harris', state: 'TX', city: 'Houston' },
  // Miami
  '33101': { county: 'Miami-Dade', state: 'FL', city: 'Miami' },
  '33130': { county: 'Miami-Dade', state: 'FL', city: 'Miami' },
  // Oklahoma City (hail alley)
  '73101': { county: 'Oklahoma', state: 'OK', city: 'Oklahoma City' },
  '73102': { county: 'Oklahoma', state: 'OK', city: 'Oklahoma City' },
  // Kansas City
  '64101': { county: 'Jackson', state: 'MO', city: 'Kansas City' },
  '64108': { county: 'Jackson', state: 'MO', city: 'Kansas City' },
  // Minneapolis
  '55401': { county: 'Hennepin', state: 'MN', city: 'Minneapolis' },
  // NYC (generic SMB)
  '10001': { county: 'New York', state: 'NY', city: 'New York' },
  '10002': { county: 'New York', state: 'NY', city: 'New York' },
  // LA
  '90001': { county: 'Los Angeles', state: 'CA', city: 'Los Angeles' },
  '90012': { county: 'Los Angeles', state: 'CA', city: 'Los Angeles' },
};

export function normalizeZip(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  if (digits.length < 5) return null;
  return digits.slice(0, 5);
}

/** Lookup a 5-digit ZIP. Returns null when unknown — never fabricates a county. */
export function lookupZip(zipInput: string): ZipCounty | null {
  const zip = normalizeZip(zipInput);
  if (!zip) return null;
  const row = ZIP_TABLE[zip];
  if (!row) return null;
  return { zip, ...row };
}

export function knownZipCount(): number {
  return Object.keys(ZIP_TABLE).length;
}
