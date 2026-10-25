# Third-party notices

Source paths below are relative to the complete pinned source archive in `dependencies/`, not the outer project root.

## Included MIT source

This package includes modified source from [Mochall/codex-model-picker](https://github.com/Mochall/codex-model-picker).

Copyright (c) 2026 Codex Model Picker contributors.

Licensed under the MIT License. The copied source and its complete license are retained in `vendor/codex-model-picker/`.

## Adapted reset-classification rules (MIT)

`scripts/tibo-reset-monitor.mjs` adapts reset-signal classification rules from `src/codex_reset_scout/classify.py` in [xlsophiebrighter-beep/codex-reset-scout](https://github.com/xlsophiebrighter-beep/codex-reset-scout).

Copyright (c) 2026 xlsophiebrighter-beep. The complete upstream MIT license is retained at `vendor/codex-reset-scout/LICENSE`. Source identity, reply/context handling, fetching, persistence and presentation in this package have additional local implementation and changes; this notice is not a claim that this package ships the complete Scout application.

## Research and comparison only

- [keaipiao/codex-quota](https://github.com/keaipiao/codex-quota) was reviewed as a comparable Windows Codex sidebar quota project. Its source is not copied here.
- [onllm-dev/onWatch](https://github.com/onllm-dev/onwatch) informed local-first, fail-closed quota product boundaries. No GPL-3.0 source, binary, or UI from onWatch is included here.

## Runtime packaging

These project packages and their pinned shared-runtime v2.3.0 ZIP do not bundle Node.js, Codex Desktop, provider credentials, account data, local reset-event state, or timing observations. Install Node.js 22+ separately before using the launcher. Runtime components are copied only from the user's registered official Codex installation and verified locally; they are not distributed in this ZIP. A generic upstream vendor notice mentioning other release archives bundling Node does not describe this ZIP.
