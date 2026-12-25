# License and third-party notices

## Scope of Apache-2.0

Unborrow’s original application code, tests and Rust Guard contract are licensed under the [Apache License, Version 2.0](LICENSE). This includes the project’s own source in [app](app/), [lib](lib/), [scripts](scripts/), [review](review/), [tests](tests/) and [contracts/close_quote_guard](contracts/close_quote_guard/). Keep the license and applicable notices with distributions. Mark modified files as required by the license.

Third-party code and fonts retain their own terms, including the SIL Open Font License for the bundled fonts. The project grant excludes trademarks, logos, artwork, documentation and archived evidence, including signed records and ledger data. The recorded Guard Wasm also contains third-party code. See the [component notices](public/third-party-notices.txt).

This release distributes source. The Vercel deployment uses source inputs. Neither the source archive nor the deployment inputs include a built server image, `node_modules` or Sharp/libvips binaries. The [server redistribution requirements](#server-and-optional-dependencies) apply if a built server package or image is distributed separately.

## What was checked

| Artifact | Findings |
| --- | --- |
| [Source archive](README.md#repository-map) | Application and Guard sources, lockfiles, signed Testnet evidence, one standalone Guard Wasm, four local fonts, brand assets and documentation. No dependency tree, build tree, native libvips library or Sharp fallback binary. Signed XDR can embed executable bytes, including the recorded Guard upload. A public ledger does not grant blanket rights to third-party material. |
| Browser | Examined 34 client and worker entry points, their import graph and the Linux static output. The separate browser graph retained 13 npm package roots outside Next.js. The adapter imports the [Varial module](lib/wallet.ts). No other wallet adapter, `rpc-websockets`, native image library or Sharp Wasm was found in the browser output. Minification limits what a marker scan can establish. |
| Server | Examined the production `.next/server` output, source maps and 25 Next.js file traces on Linux x64. Traces name 28 npm roots, including native Sharp bindings, two libvips shared libraries and a Wasm fallback. Source maps also show bundled Vercel utilities. A WalletConnect reference is a compatibility comment in the wallet kit. File tracing is conservative and does not establish which modules run on every request. |
| Distribution boundary | Serving pages, sharing source and conveying a built server or container have different contents. No hosted artifact was built or inspected on Vercel. Recheck the exact deployment package, including any added runtimes or platform libraries, before distributing it. |

The [served notices](public/third-party-notices.txt) cover browser dependencies, fonts, the icon, target-side Rust dependencies and additional server JavaScript notices. Preserve them in source and at `/third-party-notices.txt`. They do not license Unborrow or supply a complete redistribution package for server binaries.

## Guard Wasm

The [pinned 8,906-byte file](evidence/close_quote_guard.wasm) matched a fresh locked [Stellar CLI build](DEPLOYMENT.md#verification) and the original Testnet upload. Both market instances use this executable. The normal target graph from `cargo tree --locked --target wasm32v1-none -e normal,no-proc-macro` has 16 third-party crates. This is a conservative attribution boundary because the linker can remove unused code.

- Apache-2.0 covers the Soroban SDK, environment and spec, Stellar XDR, StrKey and escape-bytes. Use the Apache option for dual-licensed crates where available and retain the [Rust runtime notices](https://rust-lang.org/policies/licenses/).
- Include the MIT texts for data-encoding and the MIT option for byteorder. No GPL or LGPL package was found in that target graph. Test utilities and build-time macros are separate from this count.
- Keep the digest, [constructor records](DEPLOYMENT.md#contract-ids), source and dependency versions together. Before wider binary distribution, confirm rights for any embedded code and generated bindings. No new Guard binary replaces the recorded one.

## Browser, fonts and artwork

- Retain the MIT notices for Next.js, React, React DOM, Scheduler, Stellar Wallets Kit, the browser utilities and bundled helpers. Keep Apache-2.0 for Stellar SDK, JS XDR, Freighter API, SWC helpers, web-vitals and the server-side Vercel packages. Preserve the separate base58 attribution, bundled BSD and ISC notices and tslib’s terms. The Freighter package declares Apache-2.0 in its metadata. Its npm tarball does not contain a separate license text. No standalone upstream NOTICE file was found in the selected browser packages.
- All four [WOFF2 files](fonts/) match the emitted fonts byte for byte. Overused Grotesk 0.600 Light, Regular and Medium are by Bao Nguyen. LT Superior Mono 2.001 Regular is by LyonsType with a reserved font name. Both declare SIL OFL 1.1. Retain the copyright and [OFL terms](https://openfontlicense.org/ofl-faq/) with the files. The two Fontsource families in the lock were absent from the emitted fonts. The README banner uses paths. The four diagrams reference system fonts without embedding font binaries.
- The black and white Stellar PNGs matched the [Stellar logo pack](https://stellar.org/brand-resources). The [footer](app/footer.module.css) uses the black image as a mask. Review resulting theme colors, clear space and placement under the [SDF policy](https://stellar.org/brand-policy). Keep the independence disclaimer in the notices and confirm its visibility in the public distribution.
- The Blend PNGs matched the [official wordmarks](https://docs.blend.capital/media-kit). Keep original colors, proportions and separation. They are in the public directory even when a screen displays only the name. The Varial SVG matched the [official mark](https://varialwallet.com/brand). Check the scope of integration use against [Varial terms](https://varialwallet.com/terms).
- The inline [GitHub mark](app/footer.tsx) matches the [Octicons artwork](https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg). Its [MIT notice](https://github.com/primer/octicons/blob/main/LICENSE) is included. Check the [GitHub logo rules](https://brand.github.com/foundations/logo) and clear the separately drawn [USDC and XLM symbols](app/icons.tsx) for their intended use. The artwork license does not convey trademark rights. Confirm the ownership of the Unborrow icon, wordmark, banner and diagrams. No media license is implied by a link to a demo.

## Server and optional dependencies

**Resolve the following before redistributing a server binary or image.** A Linux trace includes `@img/sharp-libvips-linux-x64` and `@img/sharp-libvips-linuxmusl-x64` 1.3.5 with libvips 8.18.8, the Sharp 0.35.6 platform loaders and `@img/sharp-wasm32` 0.35.6. Both native library packages declare LGPL-3.0-or-later. The fallback declares Apache-2.0 AND LGPL-3.0-or-later AND MIT. The Wasm fallback is an image-processing dependency separate from the Soroban Guard.

1. Establish which [Sharp binaries](https://github.com/lovell/sharp-libvips) the recipient actually receives. For each, retain the exact versions, component copyright notices, [GPLv3](https://spdx.org/licenses/GPL-3.0-only.html) and [LGPLv3](https://spdx.org/licenses/LGPL-3.0-or-later.html) texts. Provide corresponding library source and build materials by an allowed method. Preserve modification and debugging rights.
2. Verify a suitable shared-library replacement mechanism or provide the materials needed to relink the combined work. Check the Wasm case separately. A dynamic native loader does not establish replaceability inside a Wasm binary. Include installation information where required. License links alone do not discharge these obligations.
3. Review the vendor component lists for glib, libexif, libheif and libvips, plus native fribidi, librsvg, pango and proxy-libintl. Retain the separate Cairo MPL, AOM patent and BSD terms, fontconfig, FreeType, libpng, TIFF, JPEG, zlib, Emscripten and other applicable notices. Check bundled Next.js submodules lacking standalone license files and all platform-specific additions.

The lock contains 566 npm entries across platforms and tools. Linux installed 505, macOS 501. Lockfile presence alone does not establish distribution. `rpc-websockets` 9.3.9 (LGPL-3.0-only), LOBSTR signer 2.0.0 (GPL-3.0), Reown and WalletConnect community-license packages and Trezor crypto-utils were absent from the selected client graph and server traces. Before enabling or shipping those modules, resolve each version’s license, network and distribution terms. The Trezor package points to a license file absent from its installed directory. Do not redistribute an entire dependency tree based on this review.

Five lock entries omit a license field. The installed files identify `eyes` as MIT, describe `text-encoding-utf-8` as a public-domain dedication with Encoding Standard material, and reference MIT and Apache terms in the NEAR selector README. Obtain version-specific licensing for xBull and HOT SDK before distributing either. Recheck copied notices on every dependency change. This inventory supports release decisions and does not establish legal clearance.
