import { create } from "zustand";
import type { DisplayAssumptions } from "@/lib/tracking/units";

// 長さは cm。原点は画面の中心、x は見ている人から見て右、y は上、z は画面から手前
export type Vec3 = { x: number; y: number; z: number };

export type ViewerSource = "none" | "camera" | "mouse";

type ViewerState = {
  source: ViewerSource;
  // 顔（またはマウス）が取れているか
  present: boolean;
  // 見ている人の両目の中点
  position: Vec3;
  // 顔をなぞる動きの目標（見ている人の左目・右目・口）
  parts: { leftEye: Vec3; rightEye: Vec3; mouth: Vec3 };
  assumptions: DisplayAssumptions | null;
  // カメラで取れた回数（確認用）
  trackedFrames: number;
  message: string | null;
  set: (values: Partial<Omit<ViewerState, "set">>) => void;
};

const zero: Vec3 = { x: 0, y: 0, z: 60 };

export const useViewerStore = create<ViewerState>((set) => ({
  source: "none",
  present: false,
  position: zero,
  parts: { leftEye: zero, rightEye: zero, mouth: zero },
  assumptions: null,
  trackedFrames: 0,
  message: null,
  set: (values) => set(values),
}));
