"use client";

import dynamic from "next/dynamic";

const CanvasInner = dynamic(() => import("./CanvasInner"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center text-sm text-gray-500">
      Loading canvas…
    </div>
  ),
});

export default function Page() {
  return <CanvasInner />;
}
