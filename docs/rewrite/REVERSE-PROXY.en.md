# Serving a self-hosted Astering instance over HTTPS with Nginx

Run Nginx and Astering on the same host. Bind the Astering HTTP listener to loopback and terminate TLS for the site domain at Nginx. Serve the frontend, REST API, and WebSocket on the same HTTPS origin. Follow the [operator guide](OPERATOR-GUIDE.en.md) to install the release and initialize the database.

## Configure Astering and Nginx

Set these options in the Astering service environment. Replace `aster.example.test` with the site domain. Keep the trailing slash on `ASTERING_SERVICE_PUBLICURL`.

```bash
ASTERING_SERVICE_INTERFACE=127.0.0.1:13458
ASTERING_SERVICE_PUBLICURL=https://aster.example.test/
ASTERING_SERVICE_IPEXTRACTIONMETHOD=xff
ASTERING_SERVICE_TRUSTEDPROXIES=127.0.0.1/32
```

For a separate proxy namespace, trust the fixed proxy address as seen by Astering and restrict the application listener to that proxy. Use the [Nginx example](REVERSE-PROXY.nginx.conf) and replace `server_name`, the certificate chain path, and the private key path. Set `client_max_body_size` for the expected upload size and multipart overhead. Include the file in the `http` context and run `nginx -t` before reloading the configuration.

- Forward the full request path. Astering serves the homepage and history deep links, and returns errors for API failures and missing assets.
- The example replaces any client-supplied `X-Forwarded-For` with the address observed by Nginx. Review the trusted chain for deployments with multiple proxy hops.
- `Upgrade` and `Connection` enable WebSocket upgrades at `/api/v2/ws`. Disabling response buffering delivers chat events as they arrive. `proxy_read_timeout` limits the interval between reads.
- Preserve Astering’s `Cache-Control`, `Vary`, `Last-Modified`, and `Content-Encoding` headers. Fingerprinted assets permit long caching, HTML requires revalidation, and `/web-version.json` uses `no-store`. The example disables proxy caching for sign-in, private resources, and writes.

## Verify the deployment

From a client, check the HTTPS `/ready`, `/web-version.json`, and `/`. As an ordinary user, create a synthetic project and task and open the task at its full URL in a fresh page. Verify that an account without access cannot read the private task. If time tracking is enabled, open it in a second window, start a timer in the main window, and verify that the second window updates over WSS. With an explicitly authorized model connection, verify that Arona shows part of the response while the answer is still in progress.

The local rehearsal uses the verified `dist297a` archive, an installed Nginx binary, PostgreSQL 18.7, and Chromium. It creates a private Docker network and runs Nginx on loopback inside its network namespace. A disposable local TLS endpoint supplies model fragments. curl and Playwright's Node process use the temporary CA, and the Chromium process pins the temporary server key.

```bash
cd /opt/astering/feat-astering-3
source ../tools/env.sh
export L=/opt/astering/worklogs/a3 ASTERING_LAB_DIR=/opt/astering/worklogs/a3
source "$L/pw-env"
flock "$L/heavy.lock" nice -n15 python3 -Bu tools/rewrite/installed_proxy.py reverse-proxy306z
```

Choose a fresh evidence identifier for each run. The rehearsal removes its containers, network, proxy processes, certificates, and keys. Verify the actual domain, production certificate chain, and any additional proxy hops in the deployment environment.

## Rehearsal results

The 2026-12-29 run `reverse-proxy306c` used release `12e4d2296bfe1dcdd8dbdf24b50ed9028bff9acf` and Nginx `1.26.3`. The command and its checks both exited `0`.

| Operation | Result |
| --- | --- |
| TLS and static paths | Default trust rejected the temporary certificate. With the temporary CA, the homepage and a history deep link returned the packaged HTML. HTML required revalidation and the version file returned `no-store`. The fingerprinted script matched the archive in identity, gzip, and Brotli representations, and a conditional request returned `304`. Missing assets, direct compression suffixes, and a missing API path returned `404` |
| Sign-in, authorization, and writes | Chromium signed in with HTTP `200`. The private task returned `401` for an anonymous request and `403` for a different ordinary account. Project, task, and timer creation from the UI each returned `201`. A forged forwarding address did not reach the application's persisted session record |
| WSS | `/api/v2/ws` upgraded with HTTP `101` and authenticated. A timer created from the UI sent `timer.created` to the second window and updated it without reloading |
| SSE | Arona's Rust event stream returned HTTP `200` via HTTPS. Chromium received data and rendered the first fragment while the local model still held the second fragment. Releasing it completed the visible answer and the persisted run |

Evidence is under `$L/reverse-proxy306c/` in `static.json`, `browser.json`, and four UI screenshots. The initial runs retain the curl output-file handling failure (`306a`) and the sanitized Playwright-process certificate failure (`306b`).

## Regression check for 3d3c0f13d

The first run, `reverse-proxy348a`, stopped before streaming because the model fixture assumed a single private subnet. Docker can choose different private pools for new internal bridges. The fixture still requires a labelled container on the one internal rehearsal network with no published ports. The peer binds to that container's exact address inside its network namespace. The address tests exercise all three RFC 1918 ranges and reject unsuitable addresses and address families.

The same archive passed `reverse-proxy348b` using an address in 172.16.0.0/12. The other pools have address checks only. The test covered 30 language packs, TLS trust, compression, revalidation, access control, live timer updates between browsers, two separately delivered SSE fragments and the stored result. The application connection rules and the production proxy are unchanged.
