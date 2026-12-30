# Bifrost dashboard

The admin dashboard: a React single-page app, built with Vite. How to run it, and
how to deploy its container: the root [README.md](../README.md), "Optional: Admin
Dashboard". How it is built: [AGENTS.md](../AGENTS.md), "Dashboard".

```bash
pnpm -C shared build   # once, from the repository root
pnpm -C admin dev      # port 3001; settings in admin/.env.local (admin/.env.example)
pnpm -C admin test
```

## Linting and formatting

The dashboard has no ESLint. It is linted by the repository's Oxlint config
(`.oxlintrc.json` at the repository root), which includes the type-aware rules
and React Fast Refresh's `react/only-export-components`, and formatted by Biome
(`biome.json`). `pnpm -C admin lint` runs Oxlint from this directory. See
`AGENTS.md` → Linting Architecture.
