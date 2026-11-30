"use client"; // Runs in the browser, needed for state and file picking

import Link from "next/link";
import { useState } from "react";
import { apiFetch, getCode } from "../../lib/access"; // Talks to Laravel and adds the saved access code

const API = process.env.NEXT_PUBLIC_API_URL; // Laravel API address (empty until the backend is connected)
const PARALLEL = 2; // How many files upload at the same time
const THUMB_SIZE = 600; // Longest side of the preview in pixels
const MAX_BYTES = 500 * 1024 * 1024; // Must match the limit in Laravel

// Sends a file straight to the storage bucket and reports progress (percent)
function putToBucket(url, contentType, file, onProgress) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest(); // XHR can report upload progress, fetch can't
    xhr.open("PUT", url); // The signed link accepts a PUT
    xhr.setRequestHeader("Content-Type", contentType); // Must match what Laravel signed
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); // Percent sent so far
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300); // 2xx means the bucket accepted it
    xhr.onerror = () => resolve(false); // Network failure
    xhr.send(file); // Start the upload
  });
}

// Fallback used when Laravel stores files on its own disk (local testing)
function postThroughLaravel(file, name, onProgress) {
  return new Promise((resolve) => {
    const form = new FormData(); // Builds the multipart form Laravel expects
    form.append("guest_name", name);
    form.append("files[]", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/uploads`);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("X-Access-Code", getCode()); // Proves the guest has the code
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => resolve(xhr.status === 201); // 201 means saved
    xhr.onerror = () => resolve(false);
    xhr.send(form);
  });
}

// Shrinks a picture (photo or video frame) into a small JPEG, or null if it cannot
function drawThumb(source, width, height) {
  if (!width || !height) return Promise.resolve(null); // Nothing to draw
  const scale = Math.min(1, THUMB_SIZE / Math.max(width, height)); // Shrink only, never enlarge
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height); // Paint the shrunk picture
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.75)); // JPEG at 75% quality
}

// Makes a small preview for a photo or a video, or null if the browser cannot
async function makeThumbnail(file) {
  try {
    if (file.type.startsWith("image/")) {
      let bitmap;
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); // Decode and fix rotation
      } catch (e) {
        bitmap = await createImageBitmap(file); // Older browsers
      }
      const blob = await drawThumb(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
      return blob;
    }
        if (file.type.startsWith("video/")) {
          return await new Promise((resolve) => {
            const video = document.createElement("video");
            const url = URL.createObjectURL(file); // Local address for the chosen file
            let timer; // Declared first so finish() can always use it
            let finished = false; // Makes sure we answer only once
            const finish = (blob) => {
              if (finished) return;
              finished = true;
              clearTimeout(timer);
              URL.revokeObjectURL(url); // Free the address
              resolve(blob);
            };
            timer = setTimeout(() => finish(null), 12000); // Give up after 12 seconds
            video.muted = true; // Lets the browser load without a tap
            video.playsInline = true; // Needed on iPhones
            video.preload = "auto"; // "metadata" often never loads a picture to draw
            video.onloadedmetadata = () => {
              video.currentTime = Math.min(1, (video.duration || 1) / 2); // Jump about 1 second in (or the middle of a very short clip)
            };
            video.onseeked = async () => {
              finish(await drawThumb(video, video.videoWidth, video.videoHeight)); // Grab that frame
            };
            video.onerror = () => finish(null); // Formats the browser cannot decode: no preview, the upload still works
            video.src = url;
            video.load(); // Starts loading (needed on some phones)
          });
        }
  } catch (e) {
    // Some formats (like iPhone HEIC photos in Chrome) cannot be decoded: no preview, the upload still works
  }
  return null;
}

export default function UploadPage() {
  const [name, setName] = useState(""); // Guest's name
  const [items, setItems] = useState([]); // Picked files with progress and status
  const [busy, setBusy] = useState(false); // True while uploading

  // Updates one file's progress or status without touching the others
  function update(index, changes) {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...changes } : it)));
  }

  // Runs when the guest picks files
  function handlePick(e) {
    const files = Array.from(e.target.files); // Turn the FileList into a normal array
    setItems(
      files.map((file) =>
        file.size > MAX_BYTES
          ? { file, progress: 0, status: "error", final: true, message: "This file is over 500 MB. Please choose a shorter video.", key: null, thumbKey: null } // Rejected at once, no retry
          : { file, progress: 0, status: "waiting", message: "", key: null, thumbKey: null, final: false }
      )
    );
  }

  // Uploads one file in steps: get signed links, send the preview and the file, record it
  async function uploadOne(item, index) {
    update(index, { status: "uploading", progress: 0, message: "" });
    try {
      let key = item.key; // Already set if the file reached the bucket in an earlier attempt
      let thumbKey = item.thumbKey || null; // Same for its preview

      if (!key) {
        // Step 1: ask Laravel for signed upload links
        const prep = await apiFetch("/uploads/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: item.file.name, size: item.file.size }),
        });

        if (prep.status === 403) {
          update(index, { status: "error", message: "The wedding code is no longer valid. Please refresh the page." });
          return;
        }
        if (prep.status === 422) {
          const j = await prep.json();
          update(index, { status: "error", final: true, message: j.message || "This file cannot be uploaded." }); // Do not retry
          return;
        }
        if (!prep.ok) throw new Error("prepare failed");

        const info = await prep.json();

        if (info.mode === "server") {
          // Laravel is using its own disk: send the file through Laravel instead
          const ok = await postThroughLaravel(item.file, name, (p) => update(index, { progress: p }));
          update(index, ok ? { status: "done", progress: 100 } : { status: "error", message: "Upload failed. Tap Upload to retry." });
          return;
        }

        // Step 2a: make a small preview and send it first (a failure here never stops the upload)
        const thumb = await makeThumbnail(item.file);
        if (thumb && info.thumb_url) {
          const thumbSent = await putToBucket(info.thumb_url, "image/jpeg", thumb, () => {});
          if (thumbSent) thumbKey = info.thumb_key; // Remember it was sent
        }

        // Step 2b: send the file itself straight to the bucket
        const sent = await putToBucket(info.url, info.content_type, item.file, (p) => update(index, { progress: p }));
        if (!sent) throw new Error("bucket upload failed");
        key = info.key;
        update(index, { key, thumbKey, progress: 100 }); // Remember both, so a retry skips the uploads
      }

      // Step 3: tell Laravel the file arrived, so it appears in the gallery
      const done = await apiFetch("/uploads/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, thumb_key: thumbKey, guest_name: name, original_name: item.file.name }),
      });
      if (!done.ok) throw new Error("complete failed");

      update(index, { status: "done", progress: 100 });
    } catch (e) {
      update(index, { status: "error", message: "Upload failed. Tap Upload to retry." }); // Retry keeps the same keys
    }
  }

  // Uploads everything that is not finished, a few files at a time
  async function handleUpload() {
    setBusy(true);
    const queue = items.map((_, i) => i).filter((i) => items[i].status !== "done" && !items[i].final); // Files still to do
    const workers = Array.from({ length: PARALLEL }, async () => {
      while (queue.length > 0) {
        const index = queue.shift(); // Take the next file
        await uploadOne(items[index], index);
      }
    });
    await Promise.all(workers); // Wait until every worker is finished
    setBusy(false);
  }

  const doneCount = items.filter((it) => it.status === "done").length; // Files uploaded so far
  const allDone = items.length > 0 && doneCount === items.length; // True when everything uploaded

  // Until the API address is set on the live site, show a friendly notice instead of a broken form
  if (!API) {
    return (
      <main className="px-4 py-16 text-center">
        <h1 className="font-display text-4xl">Uploads open soon</h1>
        <p className="mt-4 text-ink/70">Photo uploads will open on the wedding day. Please check back then.</p>
      </main>
    );
  }

  return (
    <main className="px-4 py-10">
      <div className="mx-auto max-w-md">
        <p className="text-center text-xs uppercase tracking-[0.3em] text-gold">Guest uploads</p>
        <h1 className="mt-2 text-center font-display text-4xl sm:text-5xl">Share your memories</h1>
        <div className="mx-auto my-5 h-px w-16 bg-gold" />
        <p className="text-center text-ink/70">Add the photos and videos you took at the wedding.</p>
        <p className="mt-2 text-center text-xs text-ink/50">
          Big videos can take a few minutes, so keep this page open. You can also upload later from home on Wi-Fi.
        </p>

        {/* White card holding the whole form */}
        <div className="mt-8 rounded-2xl border border-gold/20 bg-white p-5 shadow-sm">
          {/* Name field (text-base stops iPhones zooming in on focus) */}
          <label className="block text-sm text-ink/70">Your name</label>
          <input
            type="text"
            placeholder="Optional"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-gold/30 bg-cream px-4 py-3 text-base outline-none focus:border-gold"
          />

          {/* The whole box is a label, so tapping it opens the phone's file picker */}
          <label className="mt-5 block cursor-pointer rounded-xl border-2 border-dashed border-gold/40 bg-blush/40 px-4 py-8 text-center transition hover:bg-blush/70">
            <svg className="mx-auto h-8 w-8 text-gold" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2" />
            </svg>
            <span className="mt-2 block font-medium">Tap to choose photos or videos</span>
            <input type="file" multiple accept="image/*,video/*" onChange={handlePick} className="hidden" />
          </label>

          {/* One row per picked file, with a progress bar */}
          <ul className="mt-4 space-y-3">
            {items.map((it, i) => (
              <li key={i} className="rounded-lg bg-cream p-3">
                <div className="flex justify-between text-sm">
                  <span className="truncate pr-2">{it.file.name}</span>
                  <span className={it.status === "error" ? "text-red-600" : "text-ink/60"}>
                    {it.status === "done" && "Done"}
                    {it.status === "error" && "Failed"}
                    {it.status === "uploading" && `${it.progress}%`}
                    {it.status === "waiting" && "Waiting"}
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded bg-gold/20">
                  <div
                    className={`h-full transition-all ${
                      it.status === "error" ? "bg-red-500" : it.status === "done" ? "bg-sage" : "bg-gold"
                    }`}
                    style={{ width: `${it.progress}%` }} // Bar width follows progress
                  />
                </div>
                {it.status === "error" && it.message && <p className="mt-2 text-xs text-red-600">{it.message}</p>}
              </li>
            ))}
          </ul>

          {items.length > 0 && (
            <p className="mt-3 text-center text-xs text-ink/60">
              {doneCount} of {items.length} uploaded
              {busy && ". Please keep this page open until it finishes."}
            </p>
          )}

          {allDone && (
            <p className="mt-4 text-center font-medium text-sage">
              All uploaded. Thank you!{" "}
              <Link href="/gallery" className="underline">
                See the gallery
              </Link>
            </p>
          )}

          <button
            onClick={handleUpload}
            disabled={busy || items.length === 0 || allDone}
            className="mt-5 w-full rounded-full bg-ink px-4 py-3 text-sm uppercase tracking-widest text-cream transition hover:bg-gold disabled:opacity-40"
          >
            {busy ? "Uploading..." : "Upload"}
          </button>
        </div>
      </div>
    </main>
  );
}