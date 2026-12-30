---
name: run-e2e-tests
description: Verify Astering 3.x user flows with the local isolated browser test harness.
---

# Browser checks for Astering 3.x

Read the [test rules](../../docs/testing.md) and [browser cache guidance](../../../docs/browser-cache.md). Select the focused flow from [the architecture guide](../../../docs/architecture-3.md) and its matching `docs/rewrite/` instructions. Inspect the corresponding `tools/rewrite/` runner and `web/tests/` script before running it.

- Prepare the [local build](../../../docs/build-3.md) and the isolated test dependencies for the chosen flow. Use a fresh evidence directory and synthetic accounts and files. Keep production credentials and data out of test processes.
- For a Linux runtime archive, follow the [isolated HTTPS check](../../../docs/rewrite/REVERSE-PROXY.zh-CN.md). Pass the local bundle directory name, full commit and SHA-256 together using `--bundle`, `--commit` and `--sha256`. The pinned historical default tests a different build.
- Save stdout and stderr, check the actual exit status, and inspect the saved log before rerunning a check. Serialize tests sharing a database or fixture. Check persisted state and relevant access boundaries. Exercise mobile and desktop cases where affected.

The [archived 2.7.1-aster.81 suite](https://github.com/KanameMadoka520/Astering/blob/v2.7.1-aster.81/.agents/skills/run-e2e-tests/SKILL.md) runs its own Mage tests from the legacy checkout. Keep those commands and fixtures separate from 3.x.
