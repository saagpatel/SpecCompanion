# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0]

The first released version. An earlier entry here dated 2026-03-21 called itself 1.0.0, but nothing was ever published then. Its notes are folded in below.

### Added

- Disambiguate Living Spec libtest ids across workspace packages using Cargo JSON capture metadata, while preserving unique ids and rejecting ambiguous plain captures.
- Add an opt-in Rust mutation-checked tier with CLI signoffs, score freshness, web badges, roll-up counts, and a manual-only CI job.
- Document mutation outcomes, stale bindings, runtime cost, and the limits of mutation evidence.
- Add the Living Spec crate's unified score pipeline, dogfood evidence, CI gate, and offline portfolio roll-up.
- Document Living Spec badges, annotations, commands, hook, CI, and evidence limits.
- Preserve punctuation inside Quantifier Map Markdown code spans while escaping surrounding prose.
- Replace pass-equals-coverage reporting with evidence-backed `VERIFIED`, `PARTIAL`, `FAILED`, and `UNKNOWN` classifications.
- Add stable source-linked requirements, placeholder assertion rejection, deterministic JavaScript/TypeScript and Python evidence, and bounded test execution.
- Add exact evidence trails and explanatory accessible report states.
- Add explicit contained repository-test linkage and bounded Vitest/unittest execution. Desktop dogfood acceptance uses checked-in TypeScript/Vitest and Python/pytest fixtures.
- Initial implementation of Spec Companion
- Deterministic UI gates and blocking LCP checks
- Lean mode and cleanup workflows
- Comprehensive unit tests for scanner, alignment, and hooks
- A small sample project with one requirement and a Python `unittest` test, for a first check.
- A signed Mac download for Apple silicon, for macOS 15 or newer.

### Fixed

- Critical bugs found during comprehensive code review
- Lower-priority issues and audit findings across backend and frontend
- Security hardening, transactions, and frontend bugs
- Vulnerable Rust transitive crates patched
- Tauri lockfile refreshed to latest compatible patches
- Visual baselines made cross-platform
- Mobile snapshot tolerance stabilized
- Cross-OS visual test flake reduced
- UI visual tolerances tuned for Linux CI

### Changed

- The app now finds Node.js and Python in Homebrew's folders when opened by double click, and says when no Python is found.
- Removed the Research page, which checked signed research files and was unrelated to checking requirements.
- Replaced template README with comprehensive app documentation
- Improved scanner language parity and added session audit artifacts
- Approved pnpm build scripts for esbuild
- Added one-command project cleanup script
- Removed non-runtime bloat and unused tooling
- Added coverage directory to .gitignore
- Finalized codex OS bootstrap baseline
- Prepared GitHub baseline for CI
