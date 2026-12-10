import { useLoader, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { ImageBitmapLoader, Texture, TextureLoader } from "three";

// 画像を別のスレッドで展開（デコード）してから渡すテクスチャの読み込み。
// <img> のままだと、ブラウザは GPU へ送る瞬間（copyExternalImageToTexture）に展開し、
// メインのスレッドが止まる（展示室の画像で合計約 2 秒）。img.decode() で前もって展開しても、
// Chrome は結果を保たないので効かなかった。ImageBitmap は展開した結果を持ち続ける。
// WebGPU は送るときに上下を返せる（flipY）。WebGL2 は ImageBitmap の上下を返せないので <img> のまま
class DecodedTextureLoader extends TextureLoader {
  bitmap = false;

  load(
    url: string,
    onLoad?: (texture: Texture<HTMLImageElement>) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (error: unknown) => void,
  ): Texture<HTMLImageElement> {
    if (!this.bitmap) return super.load(url, onLoad, onProgress, onError);
    const texture = new Texture<HTMLImageElement>();
    const loader = new ImageBitmapLoader(this.manager);
    // <img> と同じ結果にする: アルファは乗算しない、色の変換はブラウザの既定
    loader.setOptions({
      imageOrientation: "none",
      premultiplyAlpha: "none",
      colorSpaceConversion: "default",
    });
    loader.setCrossOrigin(this.crossOrigin);
    loader.setPath(this.path);
    loader.load(
      url,
      (bitmap) => {
        texture.image = bitmap as unknown as HTMLImageElement;
        texture.needsUpdate = true;
        onLoad?.(texture);
      },
      onProgress,
      onError,
    );
    return texture;
  }
}

// drei の useTexture と同じ使い方（1 枚・配列・名前付き）。読み込んだら GPU へ先に送っておく
type Input = string | string[] | Record<string, string>;
type Output<T extends Input> = T extends string
  ? Texture
  : T extends string[]
    ? Texture[]
    : { [K in keyof T]: Texture };

export function useDecodedTexture<T extends Input>(
  input: T,
  onLoad?: (textures: Output<T>) => void,
): Output<T> {
  const gl = useThree((state) => state.gl);
  const keyed = typeof input === "object" && !Array.isArray(input);
  const urls = keyed ? Object.values(input) : input;
  const webgpu = Boolean(
    (gl as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend
      ?.isWebGPUBackend,
  );
  const loaded = useLoader(
    DecodedTextureLoader,
    urls as string | string[],
    (loader) => {
      (loader as DecodedTextureLoader).bitmap = webgpu;
    },
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: 中身は loaded で決まる（input は毎回新しい物）
  const textures = useMemo(() => {
    if (!keyed) return loaded;
    const list = loaded as Texture[];
    return Object.fromEntries(
      Object.keys(input).map((key, i) => [key, list[i]]),
    );
  }, [loaded, keyed]) as Output<T>;
  // biome-ignore lint/correctness/useExhaustiveDependencies: drei と同じく、読み込んだときに 1 回
  useLayoutEffect(() => {
    onLoad?.(textures);
  }, [onLoad]);
  useEffect(() => {
    const list = Array.isArray(loaded) ? loaded : [loaded];
    for (const texture of list) gl.initTexture(texture);
  }, [gl, loaded]);
  return textures;
}
