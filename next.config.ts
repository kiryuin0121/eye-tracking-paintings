import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

// スマホから LAN 経由で開発サーバーを見るため、このパソコンの IPv4 アドレスを許可する
// （bun run dev:lan で使う。開発サーバーにだけ効き、本番には影響しない）
const lanAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((net) => net && net.family === "IPv4" && !net.internal)
  .map((net) => net?.address as string);

const nextConfig: NextConfig = {
  allowedDevOrigins: lanAddresses,
  // 開発用の表示を隠す（批評用のスクリーンショットに写り込むため）。エラー時は表示される
  devIndicators: false,
  cacheComponents: true,
  partialPrefetching: true,
  transpilePackages: ["three"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
