# Working on Unborrow

- Review the working tree and the staged diff first. Keep unrelated work intact.
- Use the locked dependencies and pinned Rust toolchain. Check the installed Next.js documentation for the part you change.
- Start with a regression test that reproduces a bug. Exercise affected wallet states, both themes, keyboard controls and mobile layouts for visible changes.
- Keep Testnet submission and funding disabled for local verification. Use fixtures for signer and settlement tests. The two live scenarios in `tests/settlement.spec.ts` and `tests/sandbox.spec.ts` need separate permission.
- Treat each Guard, pool, reserve order and status policy as a unit. Keep On Ice restricted to its signed historical proof. Match an uncertain submission by its original hash and never send it again.
- Preserve signed archives byte for byte. Verify new records with `npm run check:archives` and `npm run check:guard`. Keep private keys, session data, local stores and deployment configuration outside source and browser bundles.
- Run the checks in [README](README.md) on clean inputs. Report the exact environment and any skipped checks. Review the final diff before handoff.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
