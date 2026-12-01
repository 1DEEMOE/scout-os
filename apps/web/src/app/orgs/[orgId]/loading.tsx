import { opsCenterEnabled } from "@/ops/flag";
import { OpsSkeleton } from "@/ops/board";

/** The chat-first shell has no loading placeholder. The command center does. */
export default function OrgLoading() {
  if (!opsCenterEnabled()) return null;
  return <OpsSkeleton />;
}
