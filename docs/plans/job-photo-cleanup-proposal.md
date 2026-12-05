# Tracked `.job-photos/` — privacy review and cleanup PROPOSAL (nothing deleted, rewritten or pushed)

Findings (metadata only; contents not reproduced):
- 27 tracked files under `.job-photos/<uuid>/<uuid>/<n>-<hash>`; total 429 bytes, max 20 bytes each; `file` reports ASCII text, none decodes to an image. Sensitivity class: LOW (stub/seed payloads, not customer imagery), but paths embed tenant/job UUIDs.
- Introduced by 0d8a2ec (lead-engine import), carried by 3cc38f3 and 5817881 (merged PR #20); present on 8 remote-tracking branches and on local branches of this work. They are therefore in shared history.
- Not previously ignored. Referenced by `packages/core/src/job-photos/service.ts` (local storage dir) and `apps/web/e2e/peachtree-seed.ts`.
- Applied now (additive only): `.gitignore` entry `.job-photos/` so real photos cannot be staged by accident. Existing tracked files stay tracked.

Proposal (owner decision D15):
1. Recommended: `git rm --cached -r .job-photos` in a normal follow-up commit on main; keep history (content is non-sensitive stubs). Make e2e seed write to an untracked temp dir.
2. Alternative: history rewrite (filter-repo) across all branches — only if the owner decides path UUIDs are sensitive; requires force-push, PR re-creation, collaborator re-clone. Not recommended for 429 bytes of stub data.
3. Real customer photos: must live in private object storage with encryption and a retention policy; backups/retention follow D-register entries; never in git.
