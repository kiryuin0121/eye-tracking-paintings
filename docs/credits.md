# 素材の出所とライセンス

| 素材 | 使っている場所 | 出所 | ライセンス |
|---|---|---|---|
| モナ・リザ（レオナルド・ダ・ヴィンチ） | `public/paintings/mona-lisa/` | [Wikimedia Commons: Mona Lisa, by Leonardo da Vinci, from C2RMF retouched.jpg](https://commons.wikimedia.org/wiki/File:Mona_Lisa,_by_Leonardo_da_Vinci,_from_C2RMF_retouched.jpg)（C2RMF の高解像度画像を切り抜き・レベル補正したもの） | Public domain |
| 額縁 Fancy Picture Frame 02（Scan & Painting: Rob Tuytel、Modeling: Rico Cilliers） | `public/models/fancy-frame-02/` | [Poly Haven](https://polyhaven.com/a/fancy_picture_frame_02)（中の絵を外し、質感を 2K に縮小: `tools/frames/prepare_frame.py`） | CC0 |
| 額縁: "Antique Picture Frame, Green Man"（彫刻の額縁の 1 辺の 3D スキャン）by MattMakesSwords - Scans | `public/models/green-man/` | [Sketchfab](https://sketchfab.com/3d-models/antique-picture-frame-green-man-3f8304e7a4094fd1b67f5db678edeefc)（4 辺に複製して 45 度で留め継ぎ、絵の大きさに合わせて伸縮、軽量化、法線と AO を焼き込み、金箔の素材に置き換え: `tools/frames/build_rail_frame.py`） | **CC BY 4.0（クレジット表示が必要）** |
| 紙の繊維の質感 Paper001 | `public/textures/wallpaper/paper-*.jpg` | [ambientCG](https://ambientcg.com/view?id=Paper001) | CC0 |
| 壁紙の柄: Sidewall（1880年、木版刷り） | `public/textures/wallpaper/damask-mask.png` | [Cooper Hewitt, Smithsonian Design Museum](https://collection.cooperhewitt.org/view/objects/asitem/id/106271)（柄の形だけを取り出し、継ぎ目なく敷き詰められるようにした: `tools/wallpaper/make_damask_tile.py`） | CC0 |
| BGM: ムソルグスキー「展覧会の絵」より プロムナード（Allegro giusto, nel modo russico, senza allegrezza, ma poco sostenuto）、ピアノ演奏 | `public/audio/promenade.mp3` | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Modest_Mussorgsky_-_pictures_at_an_exhibition_-_promenade_-_allegro_giusto,_nel_modo_russico_senza_allegrezza,_ma.ogg)（録音の出所は [Musopen](https://musopen.org/)。Ogg から MP3 に変換: `tools/audio/encode_bgm.py`） | Public domain |
| 顔のランドマークのモデル face_landmarker.task | `public/models/face_landmarker.task` | [MediaPipe（Google）](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) | Apache License 2.0 |

- 元画像は `assets-src/`（Git の対象外）に置き、`tools/paintings/prepare.py` で表示用の素材を作る
- 表示用の素材は `tools/optimize_assets.py` で WebP（法線とデータはロスレス）と meshopt に軽量化する。変換前のファイルは `assets-src/optimized-originals/` に残す
- CC BY の素材を足したときは、サイト上にもクレジットを表示する
