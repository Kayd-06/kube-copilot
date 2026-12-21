import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const sans = Geist({
  subsets: ["latin"],
  variable: "--font-sans",
});

const mono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: "Kube Copilot — Kubernetes Incident Workbench",
  description:
    "AI incident copilot for Kubernetes: diagnose unhealthy pods with RAG runbook citations, Isolation Forest anomaly detection, and gated safe remediation.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body
        className={`${sans.variable} ${mono.variable} min-h-screen bg-[#f5f5f2] text-[#141518] antialiased selection:bg-blue-100 selection:text-blue-950`}
      >
        {children}
      </body>
    </html>
  );
}
