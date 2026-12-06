# AGENTS.md

<!-- comm-contract:start -->

## Communication Contract

- Inherit global Codex communication and reporting rules from `~/.codex/AGENTS.override.md` and `~/.codex/policies/communication/BigPictureReportingV1.md`.
- Repo-specific instructions below add project constraints only; do not restate global voice or status-reporting rules here.
<!-- comm-contract:end -->

## Inherited Operating Rules

- Inherit global git, review/fix, testing, docs, UI, security, skill-use, and reporting gates from `~/.codex/AGENTS.md` and active session instructions.
- Use `.codex/verify.commands` and `.codex/scripts/run_verify_commands.sh` as this repo-local verification authority when present.

## What This Project Does

Spec Companion is a Tauri 2 desktop app that extracts source-linked requirements from Markdown, scans JavaScript, TypeScript, and Python for implementation evidence, and runs linked or generated tests locally. The alignment report records verified, partial, failed, and unknown outcomes. A verified requirement needs deterministic implementation evidence, an exact requirement trace, a meaningful assertion, and a passing execution. The app stores its data locally in SQLite.

Test templates work offline. Optional Claude-assisted generation uses an API key entered in the app's Settings page.

Living Spec is a separate Rust CLI for linking requirements to executable tests and scoring saved evidence. It runs offline and has its own tests and CI workflow.

## Build and Verify

Use Node 20.x (20.19 or newer), 22.x (22.13 or newer), or 24+ and pnpm 10. The desktop crate requires Rust 1.95 or newer and the Tauri platform prerequisites linked in the [README](README.md).

```bash
pnpm install --frozen-lockfile
pnpm tauri dev
```

- `pnpm build:ui` type-checks and builds the frontend. On macOS, desktop CI builds the debug app bundle with `pnpm tauri build --debug --bundles app`.
- `pnpm ui:gate:static` runs frontend lint, type checking, and script tests. `pnpm test` also runs the browser regression and Lighthouse checks.
- The desktop CI test job runs `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` and `cargo test --locked --manifest-path src-tauri/Cargo.toml`.
- `make living-spec-test` runs the CLI checks and tests. `make verify` runs that suite and scores a scratch copy of its dogfood spec.

See the [README verification section](README.md#verification) for the full desktop and UI gate, browser setup, and the desktop dogfood fixtures.

## Where Things Live

- `src/` contains the React UI. `src/App.tsx` defines the routes and `src/lib/api.ts` wraps Tauri commands. Browser regression tests live in `tests/ui/`.
- `src-tauri/src/commands/` contains the Tauri command handlers. `src-tauri/src/services/` handles requirement parsing, evidence scanning, test execution, and alignment. `src-tauri/src/db/` owns SQLite storage.
- `fixtures/dogfood/` holds the desktop evidence fixtures. `living-spec/` holds the CLI crate, its integration tests in `living-spec/tests/`, and its own scored spec in `living-spec/living-spec/`.
