// 不具合の調査用の記録（?diag のときだけ。2026-12-11）。
// 「カメラで鑑賞する」を押した直後に、キー・クリック・ホイールが効かなくなることがある、というユーザーの報告の切り分け。
// 描画のループが止まっているのか、入力が届いていないのか、カメラの起動のどこで起きるのかを、時刻つきで溜める。
// ブラウザのコンソールで window.__diag.dump() を呼ぶと、まとめて文字にする

export const DIAG_ON =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("diag");

type Entry = [number, string];
const entries: Entry[] = [];
const MAX_ENTRIES = 2000;

// 出来事を 1 件記録する（時刻は読み込みからの ms）
export function diag(event: string) {
  if (!DIAG_ON) return;
  if (entries.length >= MAX_ENTRIES) entries.shift();
  entries.push([Math.round(performance.now()), event]);
}

if (DIAG_ON) {
  // 描画のループ（requestAnimationFrame）が 100ms 以上止まった所
  let last = 0;
  let frames = 0;
  const loop = (now: number) => {
    frames += 1;
    if (last > 0 && now - last > 100)
      diag(`フレームの間隔 ${Math.round(now - last)}ms`);
    last = now;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  // 1 秒ごとのフレーム数（隠れたウィンドウで絞られていないかも分かる）
  window.setInterval(() => {
    diag(
      `1 秒のフレーム数 ${frames}${document.hidden ? "（隠れている）" : ""}${document.hasFocus() ? "" : "（フォーカス無し）"}`,
    );
    frames = 0;
  }, 1000);
  // メインのスレッドの長い処理
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        diag(`長い処理 ${Math.round(entry.duration)}ms`);
    }).observe({ type: "longtask", buffered: true });
  } catch {
    // longtask に対応していないブラウザ
  }
  // 入力が届いたか（捕捉の段階で記録する。どこかで止められても記録が残る）
  const describe = (target: EventTarget | null) =>
    target instanceof Element
      ? `${target.tagName.toLowerCase()}${target.getAttribute("aria-label") ? `[${target.getAttribute("aria-label")}]` : ""}`
      : String(target);
  window.addEventListener(
    "keydown",
    (e) => diag(`keydown ${e.key} → ${describe(e.target)}`),
    { capture: true },
  );
  window.addEventListener(
    "pointerdown",
    (e) => diag(`pointerdown ${e.pointerType} → ${describe(e.target)}`),
    { capture: true },
  );
  window.addEventListener(
    "pointerup",
    (e) => diag(`pointerup ${e.pointerType} → ${describe(e.target)}`),
    { capture: true },
  );
  window.addEventListener(
    "wheel",
    (e) => diag(`wheel ${Math.round(e.deltaY)} → ${describe(e.target)}`),
    { capture: true, passive: true },
  );
  // 捕まえられなかった例外（描画のループの中の例外で、ループが止まることがある）
  window.addEventListener("error", (e) =>
    diag(`例外: ${e.message} (${e.filename?.split("/").pop()}:${e.lineno})`),
  );
  window.addEventListener("unhandledrejection", (e) =>
    diag(
      `拒否された Promise: ${String((e.reason as Error)?.message ?? e.reason)}`,
    ),
  );
  window.addEventListener("blur", () => diag("ウィンドウのフォーカスが外れた"));
  window.addEventListener("focus", () =>
    diag("ウィンドウにフォーカスが戻った"),
  );
  document.addEventListener("visibilitychange", () =>
    diag(`表示の状態 ${document.visibilityState}`),
  );
  (
    window as unknown as {
      __diag: { entries: Entry[]; dump: () => string };
    }
  ).__diag = {
    entries,
    dump: () => entries.map(([t, e]) => `${t}\t${e}`).join("\n"),
  };
}
