import { Card } from "../../../ui";

/** Shown when this deployment's database does not include the discovery tables (migrations 0056 to 0059 are not applied). */
export function StorageOff({ what }: { what: string }) {
  return (
    <Card title={`${what} is not switched on in this preview`}>
      <p className="text-base text-muted">This preview's database was set up with the accepted migrations only. {what} needs the discovery tables, which are still waiting for review, so nothing here is running and nothing is recorded. This is a missing prerequisite, not an error with your account.</p>
    </Card>
  );
}
