# AYA public native release checkpoint — 2026-12-05

## Verified browser recovery
- Source `fcc784eae75b51d0c0b475778ff5470e63e294fa`, run `47531888501`, job `145710699138`.
- Actual log markers: `NATIVE_HOST_HTTP_ADMISSION=PASS`, `NATIVE_HOST_REAL_GUEST_COMPOSER=PASS`, `NATIVE_HOST_REAL_GUEST_TURN_RELOAD=PASS`, `NATIVE_HOST_WORKSPACE_RPC_ISOLATION=PASS`, `NATIVE_HOST_DYNAMIC_REGISTRY=PASS`, `NATIVE_HOST_LONG_RELAY_TURN_LEASE=PASS`, `NATIVE_HOST_SESSION_QUOTA_PROMPT_SETTLEMENT=PASS`.
- The browser smoke uses a synthetic relay and trusted subpath reverse proxy. It is not a production-provider or Huawei deployment test.

## Release procedure
- `aya-native-public-pilot-20261204` is the existing canonical image release branch. Its push starts Host QA and both credential-free npm pack workflows in parallel. Do not publish npm packages.
- Require all three successful runs on exactly the same full source SHA and canonical branch. Then dispatch `aya-native-image.yml` with source SHA and the three run IDs. Retain its provenance and immutable GHCR digest.
- Keep production, CRM and database unchanged until image and integrated deployment checks pass. Retain previous image/configuration for rollback.
- Manifest branding corrections are included in the next candidate and require a fresh real-browser smoke.
- Connectors are profile-level management surfaces, not guest entitlements. Do not broaden public grants to expose shared credentials or MCP configuration. Public connector UX and integrated admin/production verification remain open.
