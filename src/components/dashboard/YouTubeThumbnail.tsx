"use client";

import { useId, useRef, useState } from "react";

export function YouTubeThumbnail({ url, shorts, onChange, disabled, onUploading }: {
  url?: string | null;
  shorts?: boolean;
  onChange: (url: string | null) => void | Promise<void>;
  disabled?: boolean;
  onUploading?: (uploading: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const hint = useId();
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState("");
  const [dimensions, setDimensions] = useState("");

  async function upload(file?: File) {
    if (!file || disabled || busy.current) return;
    setError("");
    if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setError("Choose a JPG or PNG image up to 2 MB.");
      return;
    }
    busy.current = true;
    onUploading?.(true);
    setProgress(0);
    try {
      const data = new FormData();
      data.set("file", file);
      data.set("purpose", "youtube-thumbnail");
      const uploaded = await new Promise<string>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/upload");
        xhr.responseType = "json";
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) setProgress(Math.round(100 * event.loaded / event.total));
        };
        xhr.onload = () => xhr.status === 200 && xhr.response?.url
          ? resolve(xhr.response.url) : reject(new Error(xhr.response?.error || "Thumbnail upload failed."));
        xhr.onerror = () => reject(new Error("Thumbnail upload failed. Check your connection."));
        xhr.send(data);
      });
      await onChange(uploaded);
      setDetails(`${file.name} · ${Math.ceil(file.size / 1024)} KB`);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      busy.current = false;
      onUploading?.(false);
      setProgress(null);
    }
  }

  return <section className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950 p-4">
    <h3 className="font-semibold text-zinc-100">YouTube thumbnail <span className="text-xs font-normal text-zinc-400">Optional</span></h3>
    <p id={hint} className="text-xs text-zinc-400">
      {shorts ? "1080 × 1920 recommended. YouTube may crop the image or show a different frame on Shorts surfaces." : "1280 × 720 recommended."} JPG or PNG, up to 2 MB.
    </p>
    {url && <div className={shorts ? "aspect-[9/16] w-full max-w-36 overflow-hidden rounded-lg bg-zinc-900" : "aspect-video w-full max-w-sm overflow-hidden rounded-lg bg-zinc-900"}>
      <img key={url} src={url} alt="Selected YouTube thumbnail" className="h-full w-full object-contain"
        onLoad={(event) => setDimensions(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} />
    </div>}
    {url && <p className="break-all text-xs text-zinc-400">{details || "Saved thumbnail"}{dimensions && ` · ${dimensions}`}</p>}
    <div onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
      event.preventDefault();
      void upload(event.dataTransfer.files[0]);
    }} className="rounded-lg border border-dashed border-zinc-700 p-3">
      <input ref={input} hidden type="file" accept="image/jpeg,image/png" onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        void upload(file);
      }} />
      <button type="button" aria-describedby={hint} disabled={disabled || progress !== null}
        onClick={() => input.current?.click()} className="rounded-md bg-zinc-800 px-3 py-2 text-sm text-white disabled:opacity-50">
        <span aria-hidden="true">↑ </span>{url ? "Replace thumbnail" : "Upload thumbnail"}
      </button>
      <span className="ml-2 text-xs text-zinc-400">or drag and drop</span>
      {url && <button type="button" disabled={disabled || progress !== null} className="ml-3 text-xs text-zinc-300 underline"
        onClick={async () => {
          try { await onChange(null); setDetails(""); setDimensions(""); }
          catch (caught) { setError((caught as Error).message); }
        }}>Remove thumbnail</button>}
    </div>
    {progress !== null && <progress aria-label="Thumbnail upload progress" value={progress} max={100} className="w-full" />}
    {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
  </section>;
}
