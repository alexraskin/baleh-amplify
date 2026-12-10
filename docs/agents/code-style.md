# Code Style

Conventions for TypeScript in `src/`, `server/` and `shared/`. Formatting itself is oxfmt's job
(`mise run format`).

## TypeScript

- TS is `strict` + `noUncheckedIndexedAccess`.
- Imports: `@/` for `src/`, `@shared/` for `shared/`; relative paths in `server/`. Use
  `import type` for types.
- Named exports only.

## React components

- Files `kebab-case.tsx`, one main PascalCase component each.
- Server state via TanStack Query + `apiFetch`.
- Icon-only buttons use `IconButton` (requires `label`). Touch targets ≥ 44px.

## Styling

- Tailwind with tokens from `src/styles/index.css`. No hard-coded hex in components.
- Combine classes with `cn()`.

## RTL (Persian, Arabic)

- Logical utilities only: `ms-`, `pe-`, `start-`, `text-start`.
- Mirror directional icons with `rtl:-scale-x-100`.
- `<bdi>` for user text in rows; inputs `dir="auto"`, emails `dir="ltr"`.

## Text and translations

- No user-facing English in components: add keys to `src/locales/en.ts`; TypeScript forces the
  other locales to match.
