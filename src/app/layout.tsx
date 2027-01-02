import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Dine Reserve | Dining preview",
  description: "Explore sample seating times for lunch and dinner in Manila.",
  robots: { index: false },
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
