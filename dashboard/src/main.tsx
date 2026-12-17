import "@fontsource-variable/geist";        // family "Geist Variable", wght 100-900
import "@fontsource-variable/geist-mono";   // family "Geist Mono Variable", wght 100-900
import sansUrl from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import monoUrl from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyTheme } from "./theme";

applyTheme();

/* Fonts: preload the latin files (kills the Menlo → Geist Mono swap) and register them through the
   FontFace API with a plain "woff2" format, so a browser that ignores fontsource's
   format("woff2-variations") hint still gets the real faces instead of a fallback. */
for (const href of [sansUrl, monoUrl]) {
  const l = document.createElement("link");
  l.rel = "preload"; l.as = "font"; l.type = "font/woff2"; l.crossOrigin = ""; l.href = href;
  document.head.appendChild(l);
}
try {
  for (const [family, url] of [["Geist Variable", sansUrl], ["Geist Mono Variable", monoUrl]] as const) {
    const face = new FontFace(family, `url(${url}) format("woff2")`, { weight: "100 900", style: "normal", display: "swap", unicodeRange: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" });
    document.fonts.add(face);
    void face.load().catch(() => { /* fontsource @font-face rules remain as the fallback */ });
  }
} catch { /* FontFace API unavailable */ }

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
