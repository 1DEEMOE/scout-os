import { listContacts, listInvitations, listMailboxes, listMembers } from "@wos/core";

export interface GettingStartedDone {
  customer: boolean;
  teammate: boolean;
  email: boolean;
}

/** The practice run's pretend lead. It is never "your first customer". */
const PRACTICE_EMAIL = "mock-lead@example.test";

/**
 * What the owner has really done since setup, read from the workspace itself,
 * so the Getting started card moves on when they do. Staff only.
 */
export async function gettingStartedDone(who: { actorUserId: string; orgId: string }, isManager: boolean, emailAvailable: boolean): Promise<GettingStartedDone> {
  const [contacts, members, invitations, mailboxes] = await Promise.all([
    listContacts(who).catch(() => []),
    listMembers(who).catch(() => []),
    isManager ? listInvitations(who).catch(() => []) : Promise.resolve([]),
    emailAvailable ? listMailboxes(who).catch(() => []) : Promise.resolve([]),
  ]);
  return {
    customer: contacts.some((c) => c.email?.toLowerCase() !== PRACTICE_EMAIL),
    teammate: members.length > 1 || invitations.some((i) => i.status === "pending" || i.status === "accepted"),
    email: mailboxes.length > 0,
  };
}
