// 素材のクレジット表示。CC BY の素材は、使っている場所で作者と出典を示す必要がある（docs/credits.md）
export default function Credits() {
  return (
    // 読み込み画面の右下に出す（2026-12-10 のユーザーの判断: 展示室の画面ではスマホに入る場所が無いので、PC もそろえる）
    <p
      className="pointer-events-auto absolute right-3 max-w-[80vw] text-right text-[10px] text-white/45 leading-tight"
      style={{ bottom: "calc(env(safe-area-inset-bottom) + 0.5rem)" }}
    >
      額縁:{" "}
      <a
        className="underline decoration-white/20 hover:text-white/70"
        href="https://sketchfab.com/3d-models/antique-picture-frame-green-man-3f8304e7a4094fd1b67f5db678edeefc"
        target="_blank"
        rel="noreferrer"
      >
        “Antique Picture Frame, Green Man”
      </a>{" "}
      by MattMakesSwords - Scans (CC BY 4.0、改変あり)
      <br />
      音楽: ムソルグスキー「展覧会の絵」より プロムナード（演奏:
      Musopen、パブリックドメイン）
    </p>
  );
}
