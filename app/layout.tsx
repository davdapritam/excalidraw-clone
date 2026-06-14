import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Canvas",
  description: "Excalidraw-style infinite canvas with cloud-synced boards.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full">
      <body className="h-full">{children}</body>
    </html>
  );
}
