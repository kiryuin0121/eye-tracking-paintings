<div align="center">
<img src="./app/icon.png" alt="藝座美術館" width="160" />
<h1>藝座美術館 ─ Gazer's Museum</h1>
<p>人物画をのぞく時、人物画もまたこちらをのぞいているのだ。</p>
<p><a href="https://github.com/kiryuin0121">@kiryuin0121</a>(2005~)</p>
<p>日本語 | <a href="README.en.md">English</a></p>
</div>

<hr />

![展示室の壁に掛かった 3 枚の絵と「Gazer's Museum」の文字](./docs/images/thumbnail.png)

ブラウザの中の小さな展示室を歩いて、名画を 1 枚ずつ見て回る Web 作品です。モナ・リザ、真珠の耳飾りの少女、作者が作った肖像画 kiryuin0121 の 3 枚は、Web カメラを活用したモーショントラッキングにより、捉えた見る人の顔を目で追います。目をそらしている間も追い続けているので、視線を戻すと絵と目が合います。

動くのは虹彩とまぶただけに留め、オリジナル本来の印象を崩しすぎないよう注意を払いました。ひび割れや筆致は絵の表面に残したままなので、目元だけが CG に浮いて見えることはありません。3 枚の間の壁には、目の動かないパブリックドメインの名画が掛かっています。

- 公開サイト: https://gazers-museum.vercel.app
- 手元で動かす場合は [実行環境と手順](#-実行環境と手順) へ

PC とスマートフォンのブラウザで動きます。WebGPU が使えない環境では WebGL2 で描きます。カメラの映像は端末の中で処理し、外部へは送りません。

## <img src="./docs/icons/list.svg" width="24" height="24" alt="" /> 目次

- [鑑賞のしかた](#-鑑賞のしかた)
- [見た目のしくみ](#-見た目のしくみ)
- [読み込みと描画の負荷](#-読み込みと描画の負荷)
- [技術選定とその理由](#-技術選定とその理由)
- [コードの構成](#-コードの構成)
- [実行環境と手順](#-実行環境と手順)
- [素材の権利とライセンス](#-素材の権利とライセンス)

## <img src="./docs/icons/eye.svg" width="24" height="24" alt="" /> 鑑賞のしかた

読み込みが終わると、モナ・リザの前に立った状態で展示室が出ます。「カメラで鑑賞する」を選ぶと絵が顔を追い、カメラを使わない場合はマウスやタッチの位置を追います。

- 次・前の作品へ: 画面端の矢印、キーボードの ← →、スマートフォンでは左右に素早くスワイプ
- 見回す: ドラッグ
- 前後に歩く: ホイール、ピンチ
- BGM と入力の切り替え: 画面左下

作品の前に着くと、少し眺めてから一歩ずつ絵に近寄ります。次の作品へは壁に沿って歩いて向かい、近づく途中から次の絵がこちらを目で追い始めます。壁沿いに進み続けると、一周して最初の作品に戻ります。

## <img src="./docs/icons/palette.svg" width="24" height="24" alt="" /> 見た目のしくみ

### 視線の動き

絵の目の動きは、人の眼球運動の一般的な値を出発点にして、見ながら調整しました。値は [`lib/gaze/gazeEngine.ts`](lib/gaze/gazeEngine.ts) にあります。

| 動き | 起きるとき | 動き方 |
|---|---|---|
| 顔をなぞる | 見る人がこちらを見ている間 | 見る人の左目・右目・口へ小さく目を移す。目には 0.5〜1.4 秒、口には 0.3〜0.7 秒留まり、口を見るのは 5 回に 1 回ほど |
| サッカード（素早い視線の移動） | 見る先が 0.7 度より大きくずれたとき | 約 0.2 秒（±25%）遅れて、20ms + 2ms × 角度 で移る。止まる瞬間に、移った大きさの 5% だけ揺れ戻る。5 度を超えると 3 回に 1 回ほど 9 割の所で止まり、0.1 秒後に小さく修正する |
| 追従 | 見る人が動いている間 | 動く速さの 0.9 倍（上限 30 度/秒）でなめらかに追う。2 度遅れたら、着く頃の位置を狙ったサッカードで追いつく |
| 固視中の揺らぎ | 1 か所を見ている間 | ゆっくり漂い（標準偏差 0.12 度）、1 秒に 1.5 回ほどの小さなサッカード（0.2〜0.4 度）で漂った分を戻す |
| 輻輳 | 常に | 見る人の距離に合わせて両目を寄せる。サッカードより遅く、約 0.35 秒かけて追う |
| まぶたの連動 | 下を見るとき | 上まぶたが、目元の画像で最大 8px 下りる |
| まばたき | 常に | 閉じるのに 0.1 秒、開くのに 0.2 秒。8 度を超えるサッカードの 4 回に 1 回はまばたきを伴う |

見る人の様子によって、目の動きとまばたきの回数を切り替えています。

| 見る人の様子 | 絵の目 | まばたき |
|---|---|---|
| こちらを見ている | 顔をなぞって観察する | 1 分に 9 回 |
| 目をそらしている | 見続ける。目に留まる時間を 1.2〜2.7 秒に延ばし、口はほとんど見ない | 1 分に 13 回 |
| 顔が見えなくなった | 最後に見えた所を 1.5 秒見てから、1 秒に 6 度の速さで描かれた視線へ戻る（kiryuin0121 は正面へ戻る） | 1 分に 17 回 |

難しかったのは虹彩を動かす量です。モナ・リザの目を物理的に正しい量（絵の目が本当に見る人を向く量）だけ動かすと、画面の端へ移っても追ってくる感じがしませんでした。最終的に物理の 2.5 倍にしています。

他の 2 枚には同じやり方が通じませんでした。耳飾りの少女は顔が横を向き、kiryuin0121 は目が横を向いて描かれています。見える視線は顔の向きと目の中の虹彩の位置を足したもので決まる（ウォラストン効果）ので、2.5 倍では耳飾りの少女が見る人を通り越してその先を見ているように見え、kiryuin0121 は寄り目になりました。どちらも物理の半分に抑えましたが、耳飾りの少女は画面の端でも虹彩が絵の上で 1mm ほどしか動かず、まばたきするだけの絵に見えたので 1 倍に戻しています。虹彩を動かす基準と倍率は、両目で共通にしています。目ごとに基準を取ると、左右の目がばらばらに動いて見えたためです。

### 目元の層分け

虹彩の部分だけを動かすと、そこだけ CG に見えてしまいます。目元の画像はぼかした成分と細かい成分に分けました。動かすのはぼかした成分（白目、虹彩、まぶた）だけで、ひび割れや筆致の細かい成分は表面に固定しています。細かい成分は元の画像とぼかした画像の差ではなく比で持ち、掛け算で重ねます。差で持つと、虹彩が退いて明るい白目が出た所でひびが薄くなってしまうからです。動かしていないときの合成は、モナ・リザで元の絵と平均 0.41/255 しか違いません。

まぶたの閉じ方は絵によって変えています。モナ・リザは開いた線と閉じた線を補間すると途中で縁がまっすぐになり、同じ量ずつ下ろすと両端が先に閉じて鉤の形になりました。いまは列ごとに、その列の開きの平方根に比例した量を下ろしています。kiryuin0121 は補間のほうが自然でした。耳飾りの少女と kiryuin0121 は、上まぶたの影とまつげを虹彩と一緒に動かさない層に分けています。

これらの層は Python で絵から作っています（`tools/paintings/eye_layers.py`）。

### 展示室

部屋は約 10m × 7m の展示室 1 室で、実際の美術館の寸法と掛け方を基にしました。目が動く 3 枚は、ルーヴルのモナ・リザのように左右の余白を広く取って掛けています。壁紙・台座・巾木は青系でそろえ、金の額縁だけを差し色にしました。部屋は暗めにしてスポットライトで絵を照らし、鑑賞中の作品以外は被写界深度でぼかしています。

額縁は、実物の額縁 1 辺分の 3D スキャンを Blender で 4 本に複製して組み、角には元の額縁の角飾りを重ねました。絵の大きさに合わせるときは角を変形させず、間の葉の彫刻の区間を主に伸ばしています。元の 100 万頂点の凹凸は、法線と AO のテクスチャに焼き込みました。

壁紙の柄は 1880 年の壁紙（Cooper Hewitt、CC0）から形だけを取り出したもので、地は艶消し、柄はサテンのように光ります。絵のニスは、正面から左右 30 度ほどの鑑賞する範囲では照り返さず、斜めから見たときだけ弱く光ります。

### カメラの動き

等速で滑るカメラは作り物に見えるので、人が歩く動きに寄せました。作品の間は加速と減速をつけて歩き、視線が体より先に次の作品へ向きます。速さ（±8%）、道筋の横へのずれ（±25cm）、視線が先に向く量（±15%）は毎回少しずつ変わります。

作品に近寄るときは、体重を片足に移してから踏み出します。1 歩の中では倒立振子のように頭が上下し、止まった後に 1 秒ほど静止してから身を乗り出します。頭は絵の中心を見続けるので、揺れは画面にほとんど出ません。近寄った後も見上げる角度は 3 度ほどで、絵は画面の正面に収まります。

## <img src="./docs/icons/gauge.svg" width="24" height="24" alt="" /> 読み込みと描画の負荷

### 読み込み

絵ごと・壁ごとの値をシェーダーに定数として書き込んでいたため、値が違うだけで別のシェーダーになっていました。uniform で渡す形に直すと、目が動く作品がモナ・リザだけだったときにパイプラインが 107 個から 70 個に減りました。3 枚に増やした今は 73 個です。

画面の外の物も含めて、読み込み画面の裏で事前にコンパイルしています。初めて視界に入る額縁で 0.2 秒ほど止まっていたのが、これで無くなりました。

画像は `createImageBitmap` でデコードしてから GPU に送っています（WebGPU のときだけ）。以前はアップロードの瞬間にブラウザがその場でデコードし、メインスレッドが止まっていました。本番ビルドでは、止まる時間が 0.8〜1.3 秒から 0.5〜0.6 秒に減り、展示室が出た直後のカクつきも消えました。

モナ・リザは最初は静止画で表示し、目元の層は裏で読んでから差し替えます。他の 2 枚の層はその後に 1 枚ずつ読みます。展示室が出るまでに読む量は 19.4MB から 9.4MB になりました（手元の PC、本番ビルド）。

公開サイトをシークレットウィンドウで初めて開いたとき、展示室が出るまでの時間は iPhone SE（第 2 世代）で 8.3 秒、PC で 4.6 秒でした（2026-12-12、`?perf` で計測）。iPhone はすべてキャッシュから読んだときも 8.6 秒かかったので、残りの多くは通信ではなく端末の中の処理です。

### 顔トラッキング

MediaPipe の推論をメインスレッドで呼ぶと、結果が出るまで描画が止まり、fps が半分になりました。推論を Web Worker（CPU）に移し、前の推論が終わるまで次のコマを送らないようにしています。

| 推論の場所 | fps | 間に合わなかったフレーム |
|---|---|---|
| メインスレッド（GPU、30 回/秒） | 31 | 62% |
| Web Worker | 59〜60 | 1〜3% |

PC・WebGPU・`?fakecam` で 10 秒ずつ測った値です。Worker に移すと結果の更新が 1 秒に 11〜19 回ほどまで減るので、結果と結果の間は顔が動いていた向きと速さから予測して埋めています。顔の動きに対する遅れは 185ms から 110ms になりました。

### 描画の負荷

影を落とすスポットライトは 1 灯だけで、鑑賞中の作品へ移ります。他の作品は材質の中で同じ光を計算します。灯の数を変えると全部の材質が再コンパイルされるので、数は固定して強さだけを変えています。目が動くのも、鑑賞中と近づき中の作品だけです。歩いている間にフレームが間に合わないときは描画解像度（DPR）を下げ、止まったら少しずつ戻します。

## <img src="./docs/icons/wrench.svg" width="24" height="24" alt="" /> 技術選定とその理由

一番大きな判断は、見る人の視線ではなく顔の位置を使うことでした。絵が見つめ返すために要るのは、見る人の顔がどこにあるかです。画面のどこを見ているかまでは要りません。Web カメラで画面上の視線を推定する方法（WebGazer.js など）は、精度を出すには画面の点を見つめる校正が要ります。鑑賞の前に校正を頼むのは作品の体験に合わないので、使いませんでした。

| 技術 | 使った所 | 選んだ理由 |
|---|---|---|
| ![MediaPipe](https://img.shields.io/badge/MediaPipe-Face_Landmarker-0097A7?logo=mediapipe&logoColor=white) | 顔の検出 | 顔の位置に加えて、画面までのおおよその距離も校正なしで出せる。478 点に虹彩の点まで含まれ、虹彩の直径（人ではほぼ一定の約 11.7mm）から距離が分かる。鼻の先のずれと目の中の虹彩の位置から、画面から目をそらしたかも大まかに判定できる。推論はブラウザの中で終わり、映像を外に送らない |
| ![three.js](https://img.shields.io/badge/three.js-r187-000000?logo=threedotjs&logoColor=white)<br>![WebGPU](https://img.shields.io/badge/WebGPU-TSL-005A9C?logo=webgpu&logoColor=white)<br>![WebGL](https://img.shields.io/badge/WebGL-2-990000?logo=webgl&logoColor=white) | 描画とシェーダー | 目元の合成、金箔、壁紙など、自前のシェーダーが 10 本ほどある。`WebGPURenderer` と TSL（three.js のシェーダー言語）で 1 回書けば、WebGPU の無い端末では WebGL2 で動き、WGSL と GLSL で 2 回ずつ書かずに済む |
| ![React](https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB)<br>![React Three Fiber](https://img.shields.io/badge/React_Three_Fiber-9-20232A?logo=react&logoColor=white) | UI と 3D の場面 | 読み込み画面やボタンと同じ書き方で、壁や額縁も部品として書ける。後から読む物は別の `Suspense` に入れ、準備ができてから置くので、最初の画面の待ちに入らない |
| ![zustand](https://img.shields.io/badge/zustand-5-453F39) | 入力、鑑賞中の作品などの状態 | 顔の位置は毎フレーム変わるので、React の state に置くと毎フレーム再描画が走る。`getState()` なら再描画なしに読める。React の外で動くトラッキングの処理からも書き込め、2D の UI と 3D の場面で同じ状態を使える |
| ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white) | 全体 | TSL のシェーダーも TypeScript で書くので、絵ごとの設定の値がシェーダーまで型付きで渡る |
| ![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)<br>![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white) | アプリの枠組みと公開 | 当初は写真を油絵に変換する公開サービスとして始めたので選んだ。今はサーバーの機能を使っておらず Vite でも足りるが、Vercel では push のたびにプレビューの URL ができ、スマートフォンの実機の確認にそのまま使えた |
| ![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white) | UI の見た目 | UI は読み込み画面、入場のモーダル、画面端の矢印、左下のボタンくらいしかない。CSS のファイルを別に持つほどの量がなく、その場でクラス名で書くほうが早い |
| ![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)<br>![Pillow](https://img.shields.io/badge/Pillow-3776AB)<br>![NumPy](https://img.shields.io/badge/NumPy-013243?logo=numpy&logoColor=white)<br>![SciPy](https://img.shields.io/badge/SciPy-8CAAE6?logo=scipy&logoColor=white) | 目元の層分け、壁紙の柄など素材の下ごしらえ | 白目を埋めるラプラス方程式は SciPy の疎行列の解法で解け、ぼかしや領域の切り出しも `scipy.ndimage` で済む。重いのでブラウザでは行わず、事前に 1 回だけ計算して結果を `public/` に置く |
| ![Blender](https://img.shields.io/badge/Blender-4.5-E87D0D?logo=blender&logoColor=white) | 額縁と壁の照明器具の組み立て | 額縁は絵の大きさごとに、4 辺の複製、葉の区間の伸縮、法線と AO の焼き込みをやり直す。Blender なら Python のスクリプトで画面なしに通せるので、絵が増えても手作業を繰り返さずに済む |
| ![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white) | 依存の管理と実行 | インストールが速いので使っている。作品の中身に関わる理由は無い |
| ![Biome](https://img.shields.io/badge/Biome-2-60A5FA?logo=biome&logoColor=white) | リントと整形 | Next.js 16 で `next lint` が無くなり、リンターは自分で入れる。ESLint と Prettier の 2 つを入れる代わりに、1 つで済む Biome にした |

MediaPipe の wasm はリポジトリに入れず CDN から読んでいるので、オフラインではカメラでの鑑賞が使えず、マウスやタッチに切り替わります。three.js の材質は、ノードを差し替えただけでは再コンパイルされず、材質を作り直して対応しました。

## <img src="./docs/icons/folder-tree.svg" width="24" height="24" alt="" /> コードの構成

| パス | 役割 |
|---|---|
| [`components/canvas/Scene.tsx`](components/canvas/Scene.tsx) | レンダラーの初期化と場面全体 |
| [`components/canvas/ReadyProbe.tsx`](components/canvas/ReadyProbe.tsx) | 事前コンパイルと、準備ができたかの判定 |
| [`components/canvas/GalleryRoom.tsx`](components/canvas/GalleryRoom.tsx)、[`lib/galleryRoom.ts`](lib/galleryRoom.ts) | 展示室の形と掛け位置 |
| [`components/canvas/Painting.tsx`](components/canvas/Painting.tsx)、[`shaders/eyePainting.ts`](shaders/eyePainting.ts) | 目が動く絵 |
| [`data/paintings/`](data/paintings/) | 絵ごとの目の位置と動かす量 |
| [`lib/gaze/gazeEngine.ts`](lib/gaze/gazeEngine.ts) | 視線とまばたきの動き |
| [`lib/tracking/`](lib/tracking/) | 顔トラッキング（Worker、フィルター、入力の切り替え） |
| [`components/canvas/TourCamera.tsx`](components/canvas/TourCamera.tsx)、[`lib/tour/`](lib/tour/) | 作品の間を歩く動き |
| [`components/canvas/StandingViewer.tsx`](components/canvas/StandingViewer.tsx)、[`lib/tour/approach.ts`](lib/tour/approach.ts) | 作品の前での視点と、近寄る動き |
| [`shaders/`](shaders/) | 額縁、壁紙、床、ニスなどの材質 |
| [`components/canvas/Effects.tsx`](components/canvas/Effects.tsx) | 被写界深度、ブルーム、アンチエイリアス |
| [`tools/`](tools/) | 素材づくりのスクリプト（Python、Blender） |

## <img src="./docs/icons/terminal.svg" width="24" height="24" alt="" /> 実行環境と手順

[Bun](https://bun.sh) 1.4 以降と、WebGPU か WebGL2 が使えるブラウザが必要です。MediaPipe の wasm を読むので、インターネットに接続している必要があります。

```bash
bun install
bun run dev
```

http://localhost:3000 を開きます。ブラウザがカメラを使えるのは HTTPS か localhost のときだけなので、スマートフォンの実機で試すときは HTTPS の開発サーバーを使います。

```bash
bun run dev:lan
```

自己署名の証明書なので、スマートフォンでは警告を通してから開きます。本番ビルドは次のとおりです。

```bash
bun run build
bun run start
```

読み込みの時間は、開発サーバーと本番ビルドで大きく違います。測るときは本番ビルドで、タブを前面に出して測ってください。裏のタブやウィンドウでは、ブラウザが描画を間引いて時間が何倍にも延びます。

確認用の URL 引数:

| 引数 | 内容 |
|---|---|
| `?perf` | fps、描画解像度、読み込みの内訳（素材・コンパイル・準備の秒、読んだ量、パイプライン数）を右上に出す |
| `?debug` | 調整用のパネル（leva）と、見る人の視線が画面に当たる点を出す |
| `?webgl` | WebGPU を使わず WebGL2 で描く |
| `?fakecam` | 「カメラで鑑賞する」を選んだとき、カメラの代わりに左右に動くモナ・リザの顔を推論にかける |
| `?stop=kiritan` | 指定した作品の前から始める（`mona-lisa`、`girl-with-a-pearl-earring`、`kiritan`。`kiritan` が kiryuin0121 の絵） |
| `?gaze=x,y` | 絵の視線を固定する（`-1`〜`1`。`painted` で描かれた位置） |

`tools/` のスクリプトは、Git の対象外の `assets-src/` にある元画像から素材を作ります。このリポジトリだけでは素材を作り直せませんが、表示に必要な素材はすべて `public/` に入っています。

## <img src="./docs/icons/scale.svg" width="24" height="24" alt="" /> 素材の権利とライセンス

ソースコードは [MIT License](LICENSE) です。同梱している素材には MIT License は適用されず、それぞれのライセンスに従います。出所の一覧は [`docs/credits.md`](docs/credits.md) にあります。

- 名画（モナ・リザ、真珠の耳飾りの少女、展示室の名画）: Wikimedia Commons のパブリックドメインの画像を縮小・加工
- 額縁 "Antique Picture Frame, Green Man" by MattMakesSwords - Scans: [Sketchfab](https://sketchfab.com/3d-models/antique-picture-frame-green-man-3f8304e7a4094fd1b67f5db678edeefc)、[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。4 辺に組み、伸縮・軽量化・材質の置き換えをしています。クレジットは読み込み画面にも表示しています
- 床、壁付けの照明、予備の額縁（Fancy Picture Frame 02）、紙の質感、壁紙の柄: Poly Haven、ambientCG、Cooper Hewitt の CC0
- BGM: ムソルグスキー「展覧会の絵」より プロムナード（Musopen の録音、パブリックドメイン）
- 顔のランドマークのモデル `face_landmarker.task`: MediaPipe（Google）、Apache License 2.0
- 見出しのアイコン（`docs/icons/`）: [Lucide](https://lucide.dev)、ISC License

kiryuin0121（`public/paintings/kiritan/`、`public/paintings/gallery/kiritan.webp`、`app/icon.png`、`app/apple-icon.png`、`docs/images/thumbnail.png` に写っている絵）は Canva の画像生成で作って加工した画像で、この作品で表示するためだけに同梱しています。転載、再配布、改変、機械学習への利用を含め、ほかの用途での利用は許諾しません。
