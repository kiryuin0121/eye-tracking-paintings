"use client";

import { useEffect, useRef, useState } from "react";
import { useExhibitStore } from "@/stores/exhibit";

// BGM: ムソルグスキー「展覧会の絵」最初のプロムナード（Musopen のピアノ録音、パブリックドメイン。docs/credits.md）
const BGM_URL = "/audio/promenade.mp3";
const VOLUME = 0.35;
const FADE_IN_S = 3;
// 音を消したかどうかを、次に来たときも覚えておく（使えない環境では毎回鳴らす）
const MUTED_KEY = "gazers-museum:bgm-muted";

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeMuted(muted: boolean) {
  try {
    window.localStorage.setItem(MUTED_KEY, muted ? "1" : "0");
  } catch {
    // 保存できなくても、今回の表示では切り替わる
  }
}

export default function BgmPlayer({ hideButton }: { hideButton: boolean }) {
  const entered = useExhibitStore((state) => state.entered);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    setMuted(readMuted());
  }, []);

  // 入場したら（ユーザーの操作の直後なので）鳴らし始め、音量をゆっくり上げる
  useEffect(() => {
    const audio = audioRef.current;
    if (!entered || !audio || muted) return;
    audio.volume = 0;
    let frame = 0;
    const start = performance.now();
    const fade = (now: number) => {
      const t = Math.min((now - start) / 1000 / FADE_IN_S, 1);
      audio.volume = VOLUME * t;
      if (t < 1) frame = requestAnimationFrame(fade);
    };
    audio
      .play()
      .then(() => {
        setPlaying(true);
        frame = requestAnimationFrame(fade);
      })
      .catch(() => setPlaying(false));
    return () => cancelAnimationFrame(frame);
  }, [entered, muted]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = !muted;
    setMuted(next);
    writeMuted(next);
    if (next) {
      audio.pause();
      setPlaying(false);
    }
  };

  return (
    <>
      {/* biome-ignore lint/a11y/useMediaCaption: 歌詞の無い器楽曲の BGM */}
      <audio ref={audioRef} src={BGM_URL} loop preload="auto" />
      {entered && !hideButton && (
        <button
          type="button"
          onClick={toggle}
          aria-label={muted ? "音楽を流す" : "音楽を止める"}
          className="fixed bottom-1 left-2 z-40 px-1 text-[10px] tracking-[0.2em] text-white/40 hover:text-white/75"
        >
          {muted || !playing ? "♪ 音楽 オフ" : "♪ 音楽 オン"}
        </button>
      )}
    </>
  );
}
