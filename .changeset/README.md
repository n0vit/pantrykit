# Changesets

All PantryKit packages (`@pantrykit/core`, `@pantrykit/data`, `@pantrykit/form`, `@pantrykit/place`, and `pantrykit`) are versioned together in a single lockstep (`fixed`) group.

1. Run `npm run changeset` (or `npx changeset`) when making a user-facing change and describe the bump.
2. Commit the generated `.changeset/*.md` file with your PR.
3. After merging to `main`, GitHub Actions opens or updates the `chore(release): version packages` PR, keeping all five packages and internal dependency ranges in sync.
4. Merging that Release PR runs `npm run validate && npm run ai-docs:check` and publishes all five packages to npm via Trusted Publishing (OIDC).
