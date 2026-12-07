---
name: threejs-texture-optimize
description: three.js / React Three Fiber で使うテクスチャ画像（png・jpg・webp・ktx2、glb/gltf の中の画像を含む）のサイズを小さくし、読み込むデータ量と GPU メモリを減らす。次のときに使う。「テクスチャを軽くしたい」「画像が重い」「読み込みが遅い」「GPU メモリを減らしたい」「KTX2 にしたい」「glb を軽くしたい」と頼まれたとき。表示が重い原因がテクスチャかどうか調べるときにも使う。
---

# three.js テクスチャの軽量化

このプロジェクトは Next.js 16 + @react-three/fiber 9 + @react-three/drei 10 + three 0.187、パッケージマネージャーは bun。
コマンドは `bun` / `bunx` を使い、npm・npx・yarn は使わない。

## 基本の考え方

- 減らしたいものは 2 つあり、手段が違う。
  - **読み込むデータ量**（ファイルサイズ）: WebP や AVIF にしたり、圧縮率を上げたりすると減る。
  - **GPU メモリ**: 解像度を下げるか、KTX2（Basis）のように GPU 上でも圧縮されたまま使える形式にしないと減らない。PNG や WebP は GPU 上で「幅 × 高さ × 4 バイト × 約 1.33（ミップマップ分）」に展開される。4096² のテクスチャは 1 枚で約 85MB、2048² なら約 21MB になる。
- このアプリの主役は絵画なので、絵画の画質は最後まで守る。下げすぎていないかを必ず目で確かめる。
- Next.js の画像最適化（`next/image`）は three.js のテクスチャには効かない。ファイルそのものを最適化する。

## 手順

### 1. 調べる（ファイルにはまだ手を加えない）

1. テクスチャを探す: `public/` などにある `*.{png,jpg,jpeg,webp,avif,ktx2,hdr,exr,glb,gltf}`
2. コードでどこから読み込んでいるかを grep で確かめる: `useTexture`、`useKTX2`、`useGLTF`、`useEnvironment`、`TextureLoader`、`KTX2Loader`、`new Texture`
   - どこからも参照されていないファイルは「未使用の候補」として報告するだけにし、消さない。
3. 1 枚ずつ次の項目を表にする。
   - パス、ファイルサイズ、ピクセル寸法、アルファの有無
   - 用途（カラー / 法線 / roughness・metalness・AO / 環境マップ / UI）
   - 推定 GPU メモリ（幅 × 高さ × 4 × 1.33）
   - 画面上の最大表示サイズの見積もり（使っている側のコードから、メッシュの大きさとカメラの距離を見て判断する）
4. 削る効果が大きい順に並べ、まずユーザーに見せる。

### 2. どこまで縮めるか決める

- 必要な解像度 ≒ 画面上の最大表示ピクセル数 × DPR。DPR は 2 を上限として計算する（Canvas の `dpr` 設定がある場合はそれに合わせる）。
- 上限の目安: 絵画のように主役になるカラー画像は 2048px、背景や小物は 1024px 以下、法線・roughness などは 1024px 以下。
- アスペクト比は保ち、拡大はしない。WebGL2 なので 2 の累乗にそろえる必要はない。ただし KTX2（ETC1S/UASTC）にする場合は 4 の倍数にする。
- 形式の選び方:
  - カラー画像（不透明）: WebP（品質 80〜85 前後）。GPU メモリも減らしたいなら KTX2 ETC1S。
  - アルファ付き: WebP（ロスレスかアルファ付き）か KTX2。JPEG にはしない。
  - 法線マップ: 非可逆圧縮でディテールが崩れやすいため、KTX2 にするなら UASTC。JPEG にはしない。
  - roughness / metalness / AO: 可能なら 1 枚の RGB にまとめる（チャンネルパッキング）提案をする。コードの変更が要るので、実行する前にユーザーに確認する。
  - HDR 環境マップ: 解像度を下げる（1k〜2k）のが効く。
- 方針（対象・目標解像度・形式）をユーザーに見せ、了承を得てから次へ進む。

### 3. 変換する

- **元のファイルは上書きしない。** 元画像は `assets-src/textures/` などに残すか、変換後のファイルを別名（例: `painting-01.2048.webp`）で出力する。どちらにするかは最初にユーザーに確認する。
- 単体の画像: sharp を使った bun スクリプトを `scripts/optimize-textures.ts` に作り、何度でも同じ結果になるようにする。
  - sharp が直接の依存関係にない場合は、`bun add -d sharp` してよいかをユーザーに確認する。
  - 例: `sharp(src).resize({ width, height, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 })`
  - カラーの画像は sRGB のまま扱う。ICC プロファイルが付いていたら sRGB に変換する。
- glb / gltf: `bunx @gltf-transform/cli` を使う（`resize`、`webp`、`etc1s`、`uastc`、`optimize` など）。どのコマンドとオプションで実行したかを記録する。
- KTX2 にする場合:
  - 変換には gltf-transform か KTX-Software を使う。KTX-Software が入っていなければ、自分でインストールせずユーザーに伝える。
  - 読み込みには drei の `useKTX2` か three の `KTX2Loader` を使う。Basis のトランスコーダー（`node_modules/three/examples/jsm/libs/basis/` の中のファイル）を `public/basis/` に置くかどうか、CDN を使うかをユーザーに確認する。

### 4. コードを直す

- 変換後のファイルを読み込むように参照先を書き換える。
- カラーテクスチャには `texture.colorSpace = THREE.SRGBColorSpace` が設定されていることを確認する。drei の `useTexture` で読み込んで自分でマテリアルに割り当てている場合は、特に設定漏れが起きやすい。
- データ系のテクスチャ（法線・roughness など）は sRGB にしない。
- 先読みしているもの（`useTexture.preload` / `useGLTF.preload`）があれば、そのパスも書き換える。
- 必要以上の `anisotropy` や巨大な `RenderTarget` があれば報告する（その場で直すのは、ユーザーが了承した場合だけ）。

### 5. 確かめる

1. `bun run lint` と `bun run build` が通ること。
2. `bun run dev` で起動し、ブラウザで次を確認する。
   - 絵画が変換前と比べてぼやけたり、色が変わったりしていないか（変換前後のスクリーンショットを並べてユーザーに見せる）
   - コンソールにエラーが出ていないか（KTX2 のトランスコーダーが見つからない、などのエラーを含む）
   - Network タブでのテクスチャの合計転送量
   - 可能なら `gl.info.memory.textures` と、推定 GPU メモリの合計
3. 最後に、変換前後の比較表（ファイルサイズ・寸法・推定 GPU メモリ）と、変えたファイルの一覧を報告する。

## やってはいけないこと

- 元の画像を確認なしに上書きしたり、削除したりする。
- 絵画のテクスチャを、画面上で必要な解像度より小さくする。
- 法線マップやアルファ付きの画像を JPEG にする。
- 確認なしに依存パッケージを追加したり、グローバルにツールを入れたりする。
