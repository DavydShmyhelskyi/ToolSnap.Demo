# CLAUDE.md: ToolSnap demo

Entry point for AI assistants. A static page that shows the real ToolSnap panel and app with invented data. `README.md` says what is
real, what is imitated and how to build.

## Team rules

These are the rules of the whole ToolSnap team, for people and AI assistants alike. The full process is in `CONTRIBUTING.md` of `ToolSnap.Server`.

- **Order of work:** issue with yes/no acceptance criteria → short branch `type/topic` → pull request → green CI → squash merge.
  Nobody pushes to the default branch; it is protected.
- **Ready to start:** the goal, the acceptance criteria and the affected parts (server, panel, app) are clear. If not, clarify first
  and do not guess.
- **One change per pull request.** Aim for up to 400 changed lines without generated code. A refactoring, a dependency update, mass
  formatting and a workflow change each go in their own pull request.
- **Conventional Commits** in Ukrainian: `feat: …`, `fix: …`, `docs: …`. The pull request title becomes the commit.
- **Undo with `revert`,** never with `reset` and a force push. A published tag is never moved.
- **Every code change comes with its documentation.** In the same pull request update whatever the change made untrue: `README.md`
  and these instructions. If nothing needs
  updating, say so in the pull request.
- **Refactoring keeps behaviour:** tests pass before and after without being edited.
- **A test must be able to fail:** run it against the code without your change. Never skip, delete or weaken a test or a CI check to get
  a green result, and never add `continue-on-error`.
- **Secrets** live in environment variables, User Secrets or GitHub Secrets. A secret that reached git is compromised: replace the key,
  deleting the line is not enough. Do not pass secrets or real personal data to AI tools.
- **Only invented data** in tests, screenshots, issues and documentation. No personal files or local machine paths in the repository.
- **Significant decision → ADR** in the server repository (`docs/adr/`): status, context, decision, consequences.
- **Known shortcut → issue** that says what was left out, why, what it costs and when it is to be repaid.
- **Incident:** restore the service first (roll back), then look for the cause, then write a blameless postmortem with owned actions.
- **The person who merges answers for the change,** whoever or whatever wrote it. Read the whole diff; check every function, number and
  claim an AI produced against the code. State plainly what was not verified.

## Rules of this repository

- Do not copy code of the panel or the app here. They are built from the commits in `sources.json`; `overlay/app/` replaces only what a
  browser does not have.
- `site/server.js` must answer like the real API. After changing it run `npm test`: `tests/recorded.json` holds real answers.
- An unknown route answers 501 and is logged. Never add a silent fallback.
- No server, keys, analytics or saved state. `site/bridge.js` replaces browser storage, because other sites share this domain.
- The closed phone must stay asleep: no frames, no requests. The app loads only after the button is pressed.
- Do not force the Flutter accessibility tree on visitors: only the tests turn it on (`?checks`).
- Photos only under CC0 or public domain, with a line in `site/photos/ATTRIBUTION.md`.
- Before a pull request: `npm run format:check`, `npm test`, `npm run build`, `npm run test:browser`;
  after changing `site/server.js` also `npm run test:buttons`.
