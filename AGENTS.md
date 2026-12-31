# Suno application boundary

This checkout is the maintained Suno app: repository `princecjqlara/sunochatbot`, release branch `codex/suno-complete-workspace`, Vercel project `sunoworkspace` (`prj_fD3fe9c3w9SDQ8bTeeztKa3t8avP`), https://sunoworkspace.vercel.app. Its database is `cxgynadprukyeuqbchbs`. TOKKOdev and the setup-only `suno-system` project are separate applications.

- Preserve `src/legacy-runtime` and verify it with `node scripts/verify-retained-chatbot.mjs`. Do not replace the Suno chatbot with the Veo engine.
- Suno uses direct Sales. Staff shares are 20% of verified song payments, 50% of tips and additional service payments, and 20% of revision fees. Do not expose Veo Closed/Done targets, 35%/40% salary, or quota-based incentives as Suno policy.
- Keep existing customers, identities, settings, holds, queues, provider acknowledgments and Telegram ownership. No invented business records or manual worker dispatch for verification.
- SQL changes require a reviewed rollback preflight and a private restorable backup. Apply only the new migration, never the historical baseline.
- Keep credentials, raw customer data and backups in ignored `.private`/`.vercel` files. Run the full release regression gate and production build before promotion.
- The provider's automatic production branch remains `main`. Publish the reviewed release commit explicitly to this existing production project; a release-branch push alone is not a production deployment. Preserve the original Git configuration.
- Python service instructions are in `jaucian/AGENTS.md`.
