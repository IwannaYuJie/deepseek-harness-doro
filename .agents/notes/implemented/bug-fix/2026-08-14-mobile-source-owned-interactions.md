# Agent Note: Mobile interactions stay in source-owned components

Status: implemented

English | [中文](2026-08-14-mobile-source-owned-interactions.zh.md)

## Problem

The deployed Web profile carried mobile behavior in local compiled-package overrides rather than the monorepo source. Those overrides selected component internals through generated CSS Module hashes, duplicated touch and click paths around one toggle action, changed React-controlled layout attributes directly in the DOM, and created document listeners and fallback file inputs outside package lifecycle ownership. A rebuild could change a hash or replace the local bundle while leaving the profile patch active, so the source tree, tests, and running page described different products.

## Decision

Mobile behavior lives in the package that owns each interaction. `ui-layout` turns the sidebar and details columns into fixed drawers below 769px and owns the sidebar backdrop, Escape listener, and idempotent `closeSidebar()` store/service action. `ui-conversation` owns its mobile sidebar trigger and a React-ref image picker restricted to `image/*`; paste, drop, and picker selection share the existing image intake checks. `ui-settings-general` owns its full-viewport mobile panel and renders one header-labelled section select plus localized close controls. `ui-settings-models` owns its narrow row layout through semantic CSS Module classes.

The source uses media queries and component-owned classes rather than generated bundle hashes. React and the layout store remain the only writers of layout state. DOM listeners are component effects with cleanup, and one pointer event path reaches each action.

## Alternatives considered

**Keep a standalone profile-only responsive package.** Rejected because it would still depend on private DOM structure and would not travel with the source package versions it modifies.

**Create a tracked global responsive plugin that selects every feature package.** Rejected because cross-package selectors recreate the generated-hash and ownership problem with more stable names; each feature already has the correct component and CSS lifecycle.

**Keep toggle-only backdrop handling and suppress duplicate events.** Rejected because event suppression does not make an inverse operation idempotent. A close request must remain closed when delivered twice.

## Testing

Component tests cover the image picker, settings section select, header sidebar callback, and layout close action. Layout tests pin narrow drawer state and prove repeated backdrop/close requests cannot reopen the sidebar. CSS tests assert the model editor carries its own mobile rules. The assembled Web replay lane verifies the source-built browser surface rather than a profile-local bundle.

## Consequences

Desktop geometry and existing mobile interaction direction remain unchanged, while mobile behavior becomes reproducible from the repository. Rebuilding a package can change CSS Module hashes without breaking another package, stopping a plugin removes its listeners with the owning React tree, and the profile no longer needs local compiled overrides for these interactions.
