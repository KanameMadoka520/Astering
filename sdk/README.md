# Astering TypeScript SDK

`generated/` contains the checked-in client consumed by the Svelte web application. The generator and its dependencies are installed separately using Node.js 24 and pnpm 12.15.0.

```bash
cd sdk
pnpm install --frozen-lockfile --ignore-scripts
```

With a prewarmed pnpm cache, add `--offline` to the install command. To export the full OpenAPI input from a local Rust test executable, use the [native schema verification procedure](../docs/rewrite/SCHEMA-NATIVE.md). Its `--check-client` option generates into a temporary directory and verifies the SDK there.

To regenerate the checked-in client intentionally, point the generator at the exported local JSON file.

```bash
ASTERING_OPENAPI_INPUT=/absolute/path/to/openapi.json pnpm generate:api-client
```

Set `ASTERING_SDK_OUTPUT` to an absolute directory to review the generated files before updating `generated/`.

Use `ASTERING_SDK_KEEP_V81=1` when adding a native path or documented field to the shipped compatibility client. This keeps the .81 operations and types, adds the native SMTP test and Compass audience options, and updates the specific connection and Compass fields selected by the generator.
