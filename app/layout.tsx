import type { Metadata } from "next";

import "./globals.css";

const description = "Demand forecasts per brand, tested against simple baselines.";

export const metadata: Metadata = {
  title: "ForecastIQ",
  description,
  openGraph: {
    title: "ForecastIQ",
    description,
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
