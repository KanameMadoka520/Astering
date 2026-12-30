# Android field record

Generate a single HTML file from the [Chinese](../../../docs/rewrite/ANDROID-FIELD.zh-CN.md) and [English](../../../docs/rewrite/ANDROID-FIELD.en.md) field guides. The generator requires Python 3 and uses its standard library. The resulting form opens from `file://` on a phone or desktop and works without network access.

```bash
python3 -B tools/rewrite/field_android/generate.py \
  --version 3.0.0-dev \
  --revision 3fbcffdfa97301c765828bbb58cffb6629fe6a5b \
  --archive-sha256 2da519f4f81ebbf918b43962d42f39048dfdf8380e454598a0e1c10197d961c7 \
  --executable-sha256 183df351ffc474e06a12c4b362f9ad6747f1c8e6407ac76253e0439fa14869bf \
  --apk-sha256 841f174e472c46254d5788fc34b679cc1ce58a83e2ff748fb0b6fa50c4827b28 \
  --signer-sha256 3f4f572855be1b1ea7c7ff994594c3a402725635988aef71849fcdfe78d00f4c \
  ./android-field-3fbcffdfa973.html
```

The executable digest and APK digests are optional. `--apk-version`, `--apk-version-code` and `--apk-package` set the editable reference values for a different client. `--guides` selects an alternate directory with both guide files. Their order and IDs must match. Use an unused output path.

Each record begins pending. Enter device and synthetic test information, an evidence filename for observed checks, and any mismatches or conditions still pending. The loader accepts `astering.android-field.v1` receipts for the same candidate and ordered steps. Loading replaces the current entries after validation. Export saves a JSON working copy, including partially filled checks. The print layout preserves multiline observations. Record fields live in the current page until exported. Reviewers make the actual acceptance decision from device evidence.

```bash
python3 -B tools/rewrite/field_android/test_generate.py -v
node --test tools/rewrite/field_android/test_receipt.mjs
node tools/rewrite/field_android/test_browser.mjs chromium firefox webkit
```

The browser test uses the repository's existing Playwright installation and locally installed browser binaries. Set `ASTERING_FIELD_PLAYWRIGHT` to an installed Playwright module if using a separate test environment. The test generates a temporary page, opens its `file://` URL, denies HTTP(S) requests and removes the temporary page on exit.
