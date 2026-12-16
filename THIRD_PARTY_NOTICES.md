# Third-party source and license notices

## GuDong2003 / xianyu-auto-reply-fix

- Upstream: https://github.com/GuDong2003/xianyu-auto-reply-fix
- Revision: `7dd6fc253b9c0e6dda3eca46fce9a9adfdebc9b8`
- Source: `vendor/gudong-xianyu/` (GitHub workflow files omitted; application source is unmodified; `.gitignore` additionally retains the upstream tracked tests and diagnostic scripts when vendored)
- License: GNU Affero General Public License, version 3; see `vendor/gudong-xianyu/LICENSE` and its original notices, acknowledgements and README.

The desktop host in `integrations/gudong/serve.py`, runtime installer and accompanying integration files are supplied under AGPL-3.0 for this integration. They adapt lifecycle, loopback binding, desktop sign-in and initially paused account state without replacing upstream chat or delivery execution.

The original project's source acknowledgements remain in its README. This integrated distribution includes AGPL components and must be distributed with the corresponding source and license notices; the existing ISC metadata for the original application is not a license for the entire combined distribution. Existing notices on the original application's files remain applicable.

Node.js is installed separately from the npm registry. Its license and notices are available at https://github.com/nodejs/node/blob/v24.22.3/LICENSE . Python packages and Playwright browser distributions retain their respective upstream licenses.

## Chart.js 4.5.1

`integrations/gudong/assets/chart.umd.js` is the unmodified UMD build from the npm `chart.js@4.5.1` package, licensed under MIT. Its full license is retained in `integrations/gudong/assets/chart.LICENSE.md`. The desktop host serves this copy in place of upstream's unversioned blocking CDN script so the workbench can load without CDN access.

## Agent TARS / Tarko 0.3.1

- Upstream: https://github.com/bytedance/UI-TARS-desktop/tree/main/multimodal/tarko
- Reused module: `@tarko/agent@0.3.1`, the multimodal agent loop inherited by Agent TARS through `MCPAgent`. Related `@tarko/*` dependency versions and registry integrity hashes are pinned in `package-lock.json`.
- Copyright (c) 2025 Bytedance, Inc. and its affiliates. SPDX-License-Identifier: Apache-2.0, as declared in the published module sources.
- Lantern uses the published package without modifying it. `desktop/research-tars-*` implements Lantern's own Playwright page adapter and restricted research tools. It does not bundle the complete Agent TARS application or reuse its Puppeteer browser operator.
- The published package's original source copyright and SPDX headers remain in the installed dependency and packaged application. Apache-2.0 text is retained in `resources/tarko/LICENSE` and attribution in `resources/tarko/NOTICE`.
