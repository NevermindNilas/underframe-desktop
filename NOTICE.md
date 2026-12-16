# Notice

## Underframe Desktop (this repository)

Copyright (C) the Underframe Desktop contributors.

The front end, main process, shared stat logic, tests and packaging in this
repository are licensed under the **GNU Affero General Public License v3.0 only**
(`AGPL-3.0-only`). See [LICENSE](LICENSE).

## Underframe core (`core/` submodule)

The `core/` directory is a **private** git submodule containing the Underframe
damage engine (`dps_calculator.wasm`), its JavaScript loader, the update
script and the bundled game data.

- Copyright the Underframe developer ([underframe.site](https://www.underframe.site)). All rights reserved.
- Included in this project with the developer's explicit permission.
- It is **not** covered by the AGPL and is not open source.
- Do not redistribute, extract or reuse it in other projects without asking the
  Underframe developer first (via the Discord linked on underframe.site).

## Binary releases

Installers and portable executables built from this repository bundle the
`core/` contents with the Underframe developer's permission. That permission
does not extend to the core when redistributed separately.

## Third-party software in the app

Text recognition uses [tesseract.js](https://github.com/naptha/tesseract.js) and the
[Tesseract OCR](https://github.com/tesseract-ocr/tesseract) engine and English
language data, all under the Apache License 2.0.

## Warframe

Warframe, its names, game data and related assets are the property of
Digital Extremes Ltd. This project is not affiliated with or endorsed by
Digital Extremes Ltd.

Card images (mod cards, arcane images, polarity icons) are Digital Extremes' artwork; they ship only in the private `core/` submodule (`core/images/`), and this repository contains none of them.
