import {
  type SpotUniforms,
  setSpotUniforms,
  spotUniforms,
  type VirtualSpot,
} from "@/shaders/virtualLight";

// 目が動く作品を照らす光（段階 5b）。
// 本物のスポットライトは 1 灯だけで、鑑賞する作品の間を移る（灯の数が変わると全部の材質のシェーダーが作り直され、
// 着いた瞬間にカクつく）。どの作品の材質にも、同じ光を材質の中で計算する分（下の uniform）を持たせておき、
// 本物の灯が照らしている分だけ弱める。本物と材質の中の光の和は、いつも 1 灯分になる

const registry = new Map<
  string,
  { spot: VirtualSpot; uniforms: SpotUniforms }
>();

// 作品の材質の中の光（作品ごとに 1 つ。モナリザの絵と額縁、台座、掛けた絵で共有する）
export function stopSpotUniforms(id: string, spot: VirtualSpot): SpotUniforms {
  const found = registry.get(id);
  if (found) {
    found.spot = spot;
    return found.uniforms;
  }
  const uniforms = spotUniforms(spot);
  registry.set(id, { spot, uniforms });
  return uniforms;
}

// 本物の灯が照らしている割合（作品ごと、0〜1）から、材質の中の光の強さを決める
export function setVirtualWeights(real: { id: string; weight: number }) {
  for (const [id, entry] of registry)
    setSpotUniforms(
      entry.uniforms,
      entry.spot,
      1 - (id === real.id ? real.weight : 0),
    );
}
