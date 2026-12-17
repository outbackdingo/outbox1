/* Shared pieces of the image upload UI: a hook that runs one upload with progress, a thin progress bar, a file
   picker button, and the "no public URL" note. Used by the image block, the block settings and the editor. */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { UploadSimple } from "@phosphor-icons/react";
import { ACCEPT_ATTR, uploadImage } from "./upload";
import type { UploadedAsset } from "../../api";
import { href } from "../../router";

export type Uploaded = UploadedAsset & { naturalWidth: number };

export interface UploadState {
  /** null = idle, else 0..1 */
  pct: number | null;
  name: string | null;
  error: string | null;
  run: (file: File) => Promise<Uploaded | null>;
  clearError: () => void;
}

/** One upload at a time per call site. `onDone` runs with the stored asset. */
export function useImageUpload(onDone: (asset: Uploaded, file: File) => void): UploadState {
  const [pct, setPct] = useState<number | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;
  const run = useCallback(async (file: File) => {
    if (busy.current) return null;
    busy.current = true;
    setError(null);
    setName(file.name || "image");
    setPct(0);
    try {
      const asset = await uploadImage(file, (f) => setPct(Math.min(0.98, f)));
      done.current(asset, file);
      return asset;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
      return null;
    } finally {
      busy.current = false;
      setPct(null);
      setName(null);
    }
  }, []);
  return { pct, name, error, run, clearError: () => setError(null) };
}

/** A 2px determinate bar. Animates transform only. */
export function UploadBar({ pct, label }: { pct: number; label?: string }) {
  return (
    <span className="ox-upbar" role="progressbar" aria-label={label ?? "Uploading image"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}>
      <i style={{ transform: `scaleX(${Math.max(0.04, pct)})` }} />
    </span>
  );
}

/** "Upload" button + hidden file input (several files allowed when `multiple`). */
export function UploadButton({ onFiles, disabled, className = "ox-img-upload", children, multiple }: { onFiles: (files: File[]) => void; disabled?: boolean; className?: string; children?: ReactNode; multiple?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => input.current?.click()}>
        <UploadSimple size={13} weight="bold" /> {children ?? "Upload"}
      </button>
      <input
        ref={input} type="file" accept={ACCEPT_ATTR} multiple={multiple} hidden tabIndex={-1}
        onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; if (f.length) onFiles(f); }}
      />
    </>
  );
}

/** Shown on an image whose URL mail clients can't reach (a local or http origin). */
export function PublicUrlNote({ className = "ox-img-warn" }: { className?: string }) {
  return (
    <span className={className} role="note">
      Won't load in recipients' inboxes until a public URL is set.{" "}
      <a href={href("/settings?tab=advanced")} target="_blank" rel="noreferrer">Settings, Advanced</a>
    </span>
  );
}
