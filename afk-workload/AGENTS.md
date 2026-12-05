# Project instructions

Read SPEC.md and docs/CONTRACT.md before editing. Follow the user's full Korean design, UX writing, security and autonomous execution requirements. No fake AI, saved-success, calendar sync, user interview or timing claims.

Use Node22+ built-ins; no framework migration unless required. npm test / npm run check / npm run build are the required local checks. Browser QA must be actual rendering; scripts/visual-qa.mjs is an OFFLINE fixture and not HTTP E2E evidence.

Never print or commit real credentials, .env, .data, OAuth tokens or personal raw messages. Never execute DB migrations, push a repository, send messages or deploy without session authorization covering the exact destination.

Preserve hard deadlines and fixed blocks. Waiting plans cannot mutate old schedules. Confirmations must be idempotent and current-version checked. Keep API errors user-readable and inputs recoverable. Maintain labels AND placeholders for the hackathon browser probe.

Split independent changes by ownership in docs/HANDOFF.md. General implementation/style choices do not require approval; continue with documented reversible defaults. Don't add unrelated dashboards/social/notifications/decorative copy.
