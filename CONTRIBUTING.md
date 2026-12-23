# Contributing

Thanks for considering a contribution.

## Ground rules

- Be precise and technically direct; keep discussions focused on the change.
- All changes must keep the quality gates green:

```bash
npm run lint           # ESLint
npm run format:check   # Prettier
npm run typecheck      # tsc --noEmit
npm test -- --coverage # Vitest with thresholds (90/90/85/90)
npm run build          # tsup build + d.ts
```

## Workflow

1. **Discuss first for behavior changes.** Open an issue describing the use
   case before changing public API.
2. **Branch & commit.** Use Conventional Commit messages
   (`feat:`, `fix:`, `test:`, `docs:`, `bench:`, `chore:`, `ci:`).
3. **Tests required.** Bug fixes need a regression test that fails without the
   fix. New behavior needs unit coverage plus (where applicable) a
   property-based test.
4. **Docs required for public API changes.** Update `README.md`, the relevant
   `docs/` file, and `CHANGELOG.md` (Unreleased section).
5. **Benchmarks for performance claims.** Any PR claiming a performance
   improvement must include a benchmark delta from `npm run bench`.

## Design constraints

- **Zero runtime dependencies** in `dependencies` — new runtime deps will be rejected.
- Adapters must validate provider shapes defensively and fail with
  `ProviderProtocolError` rather than guessing.
- No network I/O anywhere in `src/`.
- The core parser never throws for invalid input; classification is data, not control flow.

## Reporting bugs

Include: minimal reproduction (ideally a failing test), Node version, the
stream shape (provider, chunk boundaries), and expected vs actual behavior.
Never include real API keys or private credentials.
