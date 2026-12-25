import type { Metadata } from "next";
import "./globals.css";
import { AppProvider } from "@/lib/store";
import { Toaster } from "@/components/ui/toast";

export const metadata: Metadata = {
  title: "CryoET Tilt Series Curator",
  description:
    "A modern, full-stack web application for Cryo-ET tilt series filtering, inspection, and visualization.",
};

// Apply the stored ARC UI theme before first paint.
const themeScript = `try{document.documentElement.setAttribute("data-theme",localStorage.getItem("arc-theme")==="light"?"light":"dark")}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body suppressHydrationWarning>
        <AppProvider>
          {children}
          <Toaster />
        </AppProvider>
      </body>
    </html>
  );
}
