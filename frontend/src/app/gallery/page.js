"use client"; // Runs in the browser, needed for state and timers

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/access"; // Talks to Laravel (reading is public, the code is optional)

const API = process.env.NEXT_PUBLIC_API_URL; // Laravel API address (empty until the backend is connected)

export default function GalleryPage() {
  const [items, setItems] = useState([]); // All uploads loaded so far
  const [page, setPage] = useState(1); // Last page we loaded
  const [hasMore, setHasMore] = useState(false); // True if Laravel has more pages
  const [loading, setLoading] = useState(true); // True until the first load finishes
  const [loadingMore, setLoadingMore] = useState(false); // True while the next batch is loading
  const [total, setTotal] = useState(0); // Total uploads on the server
  const [playing, setPlaying] = useState(null); // Id of the video being played right now
  const sentinel = useRef(null); // Invisible marker near the bottom of the grid

  // Fetches one page of uploads from Laravel
  async function fetchPage(p) {
    const res = await apiFetch(`/uploads?page=${p}`); // The code header is added automatically if saved
    if (!res.ok) throw new Error("request failed"); // The callers below catch this
    return res.json();
  }

  useEffect(() => {
    if (!API) {
      setLoading(false); // No API address on this site yet, so skip loading
      return;
    }

    // First load: get page 1
    async function firstLoad() {
      try {
        const json = await fetchPage(1);
        setItems(json.data); // Show the newest uploads
        setTotal(json.total); // Remember the total count
        setHasMore(json.next_page_url !== null); // Laravel says if there is a next page
      } catch (e) {
        console.error(e); // Log the error so we can debug it
      }
      setLoading(false); // Hide the loading text
    }
    firstLoad();

    // Every 15 seconds, check page 1 for new uploads so the gallery feels live
    const timer = setInterval(async () => {
      if (document.visibilityState !== "visible") return; // Skip when the page is in the background
      try {
        const json = await fetchPage(1);
        setTotal(json.total); // Keep the counter current
        setItems((prev) => {
          const known = new Set(prev.map((i) => i.id)); // IDs we already show
          const fresh = json.data.filter((i) => !known.has(i.id)); // Only the new ones
          return [...fresh, ...prev]; // New uploads go at the top
        });
      } catch (e) {
        console.error(e); // Ignore a failed check, the next one will retry
      }
    }, 30000);

    return () => clearInterval(timer); // Stop the timer when leaving the page
  }, []);

  // Loads the next batch of older photos
  async function loadMore() {
    if (loadingMore || !hasMore) return; // Ignore if already loading or nothing is left
    setLoadingMore(true);
    try {
      const next = page + 1;
      const json = await fetchPage(next);
      setItems((prev) => {
        const known = new Set(prev.map((i) => i.id)); // Avoid showing a photo twice
        return [...prev, ...json.data.filter((i) => !known.has(i.id))]; // Older uploads go at the bottom
      });
      setPage(next); // Remember which page we are on
      setHasMore(json.next_page_url !== null); // Is there still more?
    } catch (e) {
      console.error(e); // The button below lets the guest try again
    }
    setLoadingMore(false);
  }

  // Watches the marker at the bottom and loads more when it is nearly on screen
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) loadMore(); // Marker is close: load the next batch
      },
      { rootMargin: "600px" } // Start loading 600px before the guest reaches the bottom
    );
    observer.observe(el);
    return () => observer.disconnect(); // Re-created every render so it always uses fresh values
  });

  return (
    <main className="px-3 py-10">
      <div className="mx-auto max-w-5xl">
        <p className="text-center text-xs uppercase tracking-[0.3em] text-gold">Shared by our guests</p>
        <h1 className="mt-2 text-center font-display text-4xl sm:text-5xl">Wedding gallery</h1>
        <div className="mx-auto my-5 h-px w-16 bg-gold" />
        {total > 0 && (
          <p className="text-center text-ink/70">
            {total} {total === 1 ? "moment" : "moments"} shared so far
          </p>
        )}

        {loading && <p className="mt-10 text-center text-ink/60">Loading...</p>}

        {!loading && items.length === 0 && (
          <div className="mt-10 text-center text-ink/60">
            <p>No photos yet.</p>
            <Link href="/upload" className="mt-2 inline-block text-gold underline">
              Be the first to share one
            </Link>
          </div>
        )}

        {/* Grid: 2 columns on phones, 3 on tablets, 4 on large screens */}
        <div className="mt-8 grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
          {items.map((it) => (
            <div key={it.id} className="group relative overflow-hidden rounded-xl bg-blush shadow-sm transition hover:shadow-lg">
              {it.type === "video" ? (
                playing === it.id ? (
                  // Video plays only after a tap, so nothing heavy loads on its own
                  <video src={it.url} controls autoPlay playsInline className="aspect-square w-full bg-black object-contain" />
                ) : (
                  <button onClick={() => setPlaying(it.id)} aria-label="Play video" className="relative block aspect-square w-full bg-ink/80">
                    {it.thumb_url && (
                      <img src={it.thumb_url} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
                    )}
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 text-2xl text-white">▶</span>
                    </span>
                  </button>
                )
              ) : (
                <a href={it.url} target="_blank" rel="noreferrer">
                  {/* Small preview in the grid, the full photo opens on tap */}
                  <img
                    src={it.thumb_url || it.url}
                    alt={it.guest_name ? `Photo by ${it.guest_name}` : "Wedding photo"}
                    loading="lazy" // Only load photos as they scroll into view
                    className="aspect-square w-full object-cover transition duration-500 group-hover:scale-105"
                  />
                </a>
              )}

              {/* Small name label in the corner */}
              {it.guest_name && (
                <span className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-black/50 px-3 py-0.5 text-xs text-white backdrop-blur">
                  {it.guest_name}
                </span>
              )}
            </div>
          ))}
        </div>

        {/* Marker + backup button: reaching this loads the next batch automatically */}
        {hasMore && (
          <div ref={sentinel} className="mt-8 text-center">
            <button
              onClick={loadMore}
              disabled={loadingMore}
              className="rounded-full border border-ink px-8 py-3 text-sm uppercase tracking-widest transition hover:border-gold hover:text-gold disabled:opacity-40"
            >
              {loadingMore ? "Loading..." : "Load more"}
            </button>
          </div>
        )}
      </div>
    </main>
  );
}