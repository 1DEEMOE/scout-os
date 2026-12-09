import { BRAND } from "@/brand";

/**
 * Approved Signal lockup. The SVG already contains the lowercase wordmark,
 * so this does not retype it. Dark surfaces use the light (white) lockup.
 */
/** `adaptive` follows the theme: the sidebar and header are light in the light theme, so they need the dark lockup there. */
export function BrandMark({ railable = false, surface = "dark", adaptive = false }: { railable?: boolean; surface?: "dark" | "light"; adaptive?: boolean }) {
  if (adaptive) {
    return (<><span className="brand-on-dark inline-flex"><BrandMark railable={railable} surface="dark" /></span><span className="brand-on-light inline-flex"><BrandMark railable={railable} surface="light" /></span></>);
  }
  const logo = surface === "dark" ? "/brand/logo-horizontal-dark.svg" : "/brand/logo-horizontal-light.svg";
  const mark = surface === "dark" ? "/brand/mark.svg" : "/brand/mark-dark.svg";
  if (!railable) {
    return <img src={logo} alt={BRAND.wordmark} className="h-9 w-auto" />;
  }
  return (
    <span className="inline-flex items-center">
      <img src={mark} alt="" className="hidden h-8 w-auto rail:block" />
      <img src={logo} alt={BRAND.wordmark} className="h-9 w-auto rail:hidden" />
    </span>
  );
}
