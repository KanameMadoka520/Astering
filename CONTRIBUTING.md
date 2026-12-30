# Contributing to Astering

Astering 基于 Vikunja 改造而来。3.0 服务端采用 Rust，网页使用 Svelte 5。开始前先看[架构导览](docs/architecture-3.md)、[本地构建](docs/build-3.md)和[开发约定](AGENTS.md)。遇到部署问题请先查阅[运维手册](docs/rewrite/OPERATOR-GUIDE.zh-CN.md)。

## Where to start

Choose a reproducible problem or discuss a substantial feature in the [issue tracker](https://github.com/KanameMadoka520/Astering/issues). Include the version, affected platform, expected behavior, observed result and a short synthetic example. For private reports follow the [security policy](.github/SECURITY.md). Keep credentials, user data and recordings out of tickets and fixtures.

| Change | Source | First check |
| --- | --- | --- |
| API, access, storage, migrations | [Rust workspace](server/) | Run the relevant crate tests with an isolated PostgreSQL instance. Check owner, shared access and revoked access. |
| Web client or rendering | [Svelte client](web/) | Check types and behavior, both languages, narrow screens, keyboard operation and reduced motion. |
| Model, speech or MCP adapter | [Runtime](server/crates/agent-runtime/) | Use a local test provider and synthetic input. Verify the selected connection and permitted operations. |
| Android or WebView bridge | [Android app](android/) | Run JVM tests, lint and device checks appropriate to the change. Verify account and site isolation. |
| Release packaging | [Distribution tools](tools/rewrite/distribution/) | Verify the archived commit, component manifest and installation on an empty test database. |

The Go server and Vue client are archived on [legacy/v2.7.1-aster.81](https://github.com/KanameMadoka520/Astering/tree/legacy/v2.7.1-aster.81). Use [sdk/](sdk/) for client generation, [assets/](assets/) for translations and artwork, and [compat/v81/](compat/v81/) for versioned compatibility inputs. Building the 3.x service and client requires no legacy checkout.

## Local checks

Prepare dependencies using the [build guide](docs/build-3.md). Run applicable checks from the repository root.

```bash
(cd server && cargo fmt --all --check)
(cd server && cargo clippy --locked --workspace --all-targets -- -D warnings)
(cd server && cargo test --locked --workspace)
(cd web && pnpm typecheck && pnpm test && pnpm build)
(cd tools/rewrite/distribution && python3 -B -m unittest discover)
(cd android && ./gradlew testDebugUnitTest lintDebug)
```

- Preserve the existing API contracts, project permissions, file ownership, draft recovery and device boundaries. Record a focused regression test alongside the change.
- Use isolated databases and file roots. For migrations, prove that both upgrade and rollback preserve writes. Do not send live reminders, mail or model requests from fixtures.
- Keep behavior and labels aligned in English and Simplified Chinese. Use synthetic data for screenshots. Include attribution when adding code, art or fonts.
- Review every change you submit and disclose significant AI assistance in your contribution notes. Include local test results and any device coverage that remains outstanding.
- Use Conventional Commits with a Chinese description, for example `fix(看板): 保留切换分组后的任务焦点`. Builds and releases run locally. Keep GitHub Actions disabled.

See the [license](LICENSE), [upstream acknowledgements](README.upstream.md) and [release notes](docs/release-3.0.0.md).
