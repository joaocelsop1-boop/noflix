import type { Metadata } from "next";
import { Suspense } from "react";
import { ActivateTvScreen } from "@/components/activate-tv-screen";

export const metadata: Metadata = { title: "Ativar minha TV — CinePlus" };

export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#0f1220]" />}>
      <ActivateTvScreen />
    </Suspense>
  );
}
