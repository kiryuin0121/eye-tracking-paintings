// 素材のクレジット表示。CC BY の素材は、使っている場所で作者と出典を示す必要がある（docs/credits.md）
export default function Credits() {
  return (
    <p className="pointer-events-auto fixed right-2 bottom-1 max-w-[70vw] text-right text-[10px] text-white/35 leading-tight">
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
