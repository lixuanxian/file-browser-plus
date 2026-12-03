# Bundled components

The File Browser Plus extension code is MIT licensed. The bundled readers and codecs retain their respective licenses. The build writes the JavaScript dependency notices to `dist/THIRD-PARTY.txt` and copies the PDF.js and font notices alongside those assets.

The optional media conversion worker uses the single-thread `@ffmpeg/core` 0.12.10 WebAssembly build, licensed GPL-2.0-or-later. The distributed binary is copied unchanged from the npm package. The build configuration and corresponding upstream releases are available from the ffmpeg.wasm project. [Core package](https://www.npmjs.com/package/@ffmpeg/core/v/0.12.10) · [Build source](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/71aa99d37c02a7b4c435275ca9ef50e612f6efa1) · [GPL version 2](GPL-2.0.txt)

The Tencent SILK reader uses the MIT-licensed `silk-wasm` package and its bundled SILK codec. SQLite uses the bundled sql.js WebAssembly build. Their versions are pinned in the project lockfile. [silk-wasm](https://github.com/idranme/silk-wasm) · [sql.js](https://github.com/sql-js/sql.js)

The bundled Draco WebAssembly decoder and its wrapper come from Three.js's glTF decoder distribution and are licensed under Apache-2.0. Meshopt is included through Three.js and retains its source notice. [Draco](https://github.com/google/draco) · [Apache License 2.0](Apache-2.0.txt)
