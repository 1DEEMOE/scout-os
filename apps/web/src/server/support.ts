/**
 * Where people can reach whoever runs this Nodwright (optional).
 * Set WOS_SUPPORT_EMAIL to show it on Help and wherever the app can't do the
 * job itself (for example password reset with no mailer). Unset or not an
 * email address: nothing is shown and screens use neutral wording instead.
 */
export function supportEmail(): string | null {
  const v = (process.env.WOS_SUPPORT_EMAIL ?? "").trim();
  return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v) && v.length <= 254 ? v : null;
}
