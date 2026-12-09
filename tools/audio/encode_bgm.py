"""BGM を、どのブラウザでも鳴る MP3 に変換する（Blender に同梱の ffmpeg を使う）。

使い方（リポジトリのルートで）:
    "C:/Program Files/Blender Foundation/Blender 4.5/blender.exe" -b --factory-startup \
        --python tools/audio/encode_bgm.py

入力: assets-src/audio/promenade/promenade-musopen.ogg
    （ムソルグスキー「展覧会の絵」最初のプロムナード、Musopen のピアノ録音、パブリックドメイン。
      Wikimedia Commons から取得。docs/credits.md）
出力: public/audio/promenade.mp3（ステレオ 160kbps。Ogg は Safari で鳴らないことがあるため MP3 にする）
"""

import pathlib

import bpy

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / "assets-src" / "audio" / "promenade" / "promenade-musopen.ogg"
OUTPUT = ROOT / "public" / "audio" / "promenade.mp3"


def main() -> None:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    scene.render.fps = 30
    scene.sequence_editor_create()
    strip = scene.sequence_editor.sequences.new_sound("bgm", str(SOURCE), channel=1, frame_start=1)
    scene.frame_start = 1
    scene.frame_end = strip.frame_final_end - 1
    scene.render.ffmpeg.audio_mixrate = 44100
    bpy.ops.sound.mixdown(
        filepath=str(OUTPUT),
        container="MP3",
        codec="MP3",
        format="S16",
        bitrate=160,
        accuracy=1024,
        split_channels=False,
    )
    print("[encode_bgm] wrote", OUTPUT, OUTPUT.stat().st_size)


main()
