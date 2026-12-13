"use client";

import { useRef, useEffect, useCallback, useState } from "react";
import { createPortal } from "react-dom";

type Photo = { src: string; full: string; key: string; w: number; h: number };

const DRAG_THRESHOLD = 6;
/* Horizontal look-ahead per side, in px. b37: back to the plain band (no
   base shift, no staging — they churned on real phones). 1200 covers drags;
   latched loading (below) makes band edges impossible to flash. */
const LOAD_MARGIN = 1200;
/* Vertical band: rows compute their in-range cards only near the viewport */
const V_BAND = 900;

function PhotoCard({
  photo,
  dataIdx,
  active,
  onClick,
}: {
  photo: Photo;
  dataIdx: number;
  active: boolean;
  onClick: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  // Double rAF: guarantee the not-loaded state (cropped-to-point image,
  // corners converged in the middle) paints once before the expansion runs.
  // "Loaded" is a direct DOM class, NOT React state: dozens of thumbs finish
  // around the same time while the marquee runs — a setState per image
  // re-renders on the main thread and the rows visibly froze mid-scroll (b20).
  // Already-complete thumbnails (cache/preload) skip the choreography (b22):
  // the rushed-looking fast animation reads wrong for the calm feel.
  const flip = useCallback(() => {
    const el = cardRef.current;
    if (!el) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const img = el.querySelector("img");
        if (img?.complete) el.classList.add("instant");
        el.classList.add("loaded");
      })
    );
  }, []);

  // b31: `active` (src on/off) is DERIVED FROM THE MARQUEE MATH by ScrollRow —
  // IntersectionObserver here was a dead end: the rows' clipping ancestors
  // (overflow-x clip, needed for the hover-pop) clip cards geometrically and
  // IO intersects against ancestor clips BEFORE rootMargin applies — margins
  // silently did nothing (proved: fresh IO with 2000px margin ≡ 0px).
  // We are the transform source, so we know each card's layout span and the
  // live offset — direction-symmetric by construction.

  return (
    <div
      ref={cardRef}
      className="photo-card"
      data-photo-idx={dataIdx}
      style={{ aspectRatio: `${photo.w} / ${photo.h}` }}
      onClick={onClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* b49b: inner wrapper carries the hover scale — the card element itself
          holds the JS ring transform, and a scale THERE composes with the
          translation (offset grew with distance from the first card). */}
      <div className="card-body">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={active ? photo.src : undefined}
          alt=""
          width={photo.w}
          height={photo.h}
          decoding="async"
          draggable={false}
          onLoad={flip}
        />
        <span className="corner tl" />
        <span className="corner tr" />
        <span className="corner bl" />
        <span className="corner br" />
      </div>
    </div>
  );
}

/* Lightbox stage: big image + corners uncrop together, exactly like the cards */
/* ===== Lightbox stage v3 (b48): SERIAL swap. The outgoing image first
   CLOSES — the opening animation in reverse (clip to the center point,
   corners converge) — and only when it has fully collapsed does the
   incoming image OPEN from the middle (corners ride out, clip expands).
   The incoming's bytes preload invisibly during the close so the open
   starts the moment the close settles. No two images are ever visible at
   once, and nothing stays open behind the new one. Close (✕ / backdrop)
   freezes any mid-swap stage to its settled image. ===== */
/* b62: the opened photo must sit on the screen the user actually sees.
   100svh = the height with the browser bars SHOWN, so while Safari keeps its
   bars collapsed (the usual state mid-page) the svh box is shorter than the
   screen and everything centres visibly high. Measure the visual viewport
   instead and write its corner offsets onto the overlay as --lb-ox/--lb-oy;
   the stage's "+ -" frame is inset from those corners, so the frame lands on
   the visible corners and the photo centres between them. Re-measures on
   resize / visualViewport changes / orientation change. */
/* b64: JS is the source of truth for the lightbox's vertical geometry —
   the "it gets lower every hard refresh" creep. iOS's CSS safe heights are
   unreliable here: 100svh is captured at load (a cold refresh mid bar-
   animation bakes in a short one), and every visualViewport resize fires
   while Safari animates its bars, so a per-event sync reads intermediate
   heights and each check leaves the box a little off. So:
   - the canvas height is measured and written ONCE on open;
   - it only ever GROWS, and a reading only counts once the viewport has
     been stable for 250ms (a settled number can't ratchet downward). */
function useViewportCornerFit(active: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    let best = 0;
    let settle: ReturnType<typeof setTimeout> | null = null;
    const current = () => {
      const vv = (window as any).visualViewport;
      return vv ? vv.height : window.innerHeight;
    };
    const write = (h: number) => {
      if (h > best) best = h;
      el.style.setProperty("--lb-cv", `${Math.round(best)}px`);
    };
    write(current());
    const schedule = () => {
      const h = current();
      if (h > best) write(h); // a taller settled reading is always safe
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => write(current()), 250);
    };
    window.visualViewport?.addEventListener("resize", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("orientationchange", schedule);
    return () => {
      if (settle) clearTimeout(settle);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("orientationchange", schedule);
    };
  }, [active]);
  return ref;
}

export function LightboxStage({
  photo,
  onBusyChange,
  closing,
}: {
  photo: Photo;
  onBusyChange?: (busy: boolean) => void;
  closing?: boolean;
}) {
  type SlotLb = {
    photo: Photo | null;
    attempt: number; // b49b: 0 = first request, 1 = one cache-busted retry
    revealed: boolean; // its close phase finished; visible from now on
    bytes: boolean; // full image loaded (may still be hidden)
    loaded: boolean; // expansion choreography running/done
    above: boolean;
    hidden: boolean; // preloading invisibly during the outgoing close
  };
  const [slots, setSlots] = useState<SlotLb[]>([
    { photo, attempt: 0, revealed: true, bytes: false, loaded: false, above: true, hidden: false },
    { photo: null, attempt: 0, revealed: true, bytes: false, loaded: false, above: false, hidden: false },
  ]);
  const activeRef = useRef(0);
  const incomingRef = useRef<number | null>(null);
  const shownRef = useRef<string | null>(null);
  const revealTimer = useRef<number | null>(null);
  const settleTimer = useRef<number | null>(null);
  /* b46: busy gate — one swipe at a time. A swap is busy from start to
     finalize; reported to the Gallery so flicks/nav during a swap are
     ignored (rapid retargets piled up decodes → device crash). */
  const busyRef = useRef(false);
  const busyWatch = useRef<number | null>(null);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const setBusy = useCallback((b: boolean) => {
    busyRef.current = b;
    onBusyChangeRef.current?.(b);
  }, []);
  const armBusyWatch = useCallback(() => {
    if (busyWatch.current) clearTimeout(busyWatch.current);
    busyWatch.current = window.setTimeout(() => {
      busyWatch.current = null;
      setBusy(false);
    }, 12000);
  }, [setBusy]);
  const clearTimers = useCallback(() => {
    if (busyWatch.current) { clearTimeout(busyWatch.current); busyWatch.current = null; }
    if (revealTimer.current) { clearTimeout(revealTimer.current); revealTimer.current = null; }
    if (settleTimer.current) { clearTimeout(settleTimer.current); settleTimer.current = null; }
  }, []);

  // Finalize: the incoming slot becomes the background; the outgoing (fully
  // closed by now) is unmounted. Swap settled — next swipe may start.
  const finalize = useCallback((promoted: number) => {
    incomingRef.current = null;
    activeRef.current = promoted;
    setSlots(prev =>
      prev.map((s, i) =>
        i === promoted ? { ...s, above: false } : { ...s, photo: null }
      )
    );
    setBusy(false);
  }, [setBusy]);

  /* b49b: at close-end the outgoing slot FOLDS away unconditionally — its
     converged corner marks must never linger at the middle while the next
     image opens ("it should feel like one model opening"). The incoming
     slot is revealed ONLY when its bytes are present (markLoaded), so no
     empty converged box ever shows. Until then the stage sits empty. */
  const revealTimerFired = useRef(false); // phase A concluded
  const doFold = useCallback(() => {
    const i = incomingRef.current;
    if (i === null) return;
    revealTimerFired.current = true;
    setSlots(prev =>
      prev.map((s, j) => {
        if (j === i) {
          // bytes already arrived while hidden: expand now
          return s.bytes ? { ...s, revealed: true, hidden: false, loaded: true } : s;
        }
        return s.photo ? { ...s, photo: null } : s; // fold the closed outgoing
      })
    );
    if (inBytes.current) scheduleSettle(i);
  }, []);

  const inBytes = useRef(false); // incoming's bytes arrived during preload
  const attemptRef = useRef(0); // 0 = initial request, 1 = one retry

  const scheduleSettle = useCallback((i: number) => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      if (incomingRef.current === i) finalize(i);
    }, 950);
  }, [finalize]);

  const markLoaded = useCallback((i: number) => {
    /* b50: the INITIAL open (slot === activeRef, no swap running) never
       went through a fold — revealTimerFired is false there, which froze
       the opening image at the converged middle forever. Distinguish:
       initial open reveals immediately; a swap's incoming waits for doFold. */
    const initialOpen = incomingRef.current === null && i === activeRef.current;
    const wasFoldDone = revealTimerFired.current;
    setSlots(prev => {
      const s = prev[i];
      if (!s?.photo || s.bytes) return prev;
      const next = prev.map((x, j) => (j === i ? { ...x, bytes: true } : x));
      if (wasFoldDone || initialOpen)
        next[i] = { ...next[i], revealed: true, hidden: false, loaded: true };
      return next;
    });
    if (initialOpen) return; // no fold/settle choreography on the first open
    inBytes.current = true;
    // reveal happens now if phase A already concluded (doFold handles the
    // case where bytes beat the fold); then settle after the expansion.
    if (wasFoldDone) {
      scheduleSettle(i);
    } else {
      // fold timer is still pending — it will reveal; clear any stale settle
      if (settleTimer.current) {
        clearTimeout(settleTimer.current);
        settleTimer.current = null;
      }
    }
  }, [scheduleSettle]);

  /* b49b: full failed to arrive — one cache-busted retry, then give the slot
     up (empty stage; gate released so the user can swipe onward). */
  const handleLoadError = useCallback((i: number) => {
    if (incomingRef.current !== i) return;
    if (attemptRef.current === 0) {
      attemptRef.current = 1;
      setTimeout(() => {
        setSlots(prev =>
          prev.map((s, j) => (j === i && s.photo && !s.bytes ? { ...s, attempt: 1 } : s))
        );
      }, 1200);
      return;
    }
    // second failure: drop the unseen preload, release the gate
    incomingRef.current = null;
    setSlots(prev => prev.map((s, j) => (j === i ? { ...s, photo: null, bytes: false } : s)));
    setBusy(false);
    if (busyWatch.current) { clearTimeout(busyWatch.current); busyWatch.current = null; }
  }, [setBusy]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  /* Close during a swap: the close CSS already collapses every slot image;
     just drop the not-yet-arrived preload and release the gate. */
  useEffect(() => {
    if (!closing) return;
    clearTimers();
    setBusy(false);
    if (incomingRef.current !== null) {
      const i = incomingRef.current;
      incomingRef.current = null;
      setSlots(prev =>
        prev.map((s, j) => (j === i && s.photo && !s.bytes ? { ...s, photo: null } : s))
      );
    }
  }, [closing, clearTimers, setBusy]);

  useEffect(() => {
    if (shownRef.current === photo.full) return;
    const first = shownRef.current === null;
    shownRef.current = photo.full;
    if (first || closing) return;
    // b49b SERIAL swap begins: close the old, preload the new invisibly.
    clearTimers();
    setBusy(true);
    armBusyWatch();
    inBytes.current = false;
    attemptRef.current = 0;
    revealTimerFired.current = false;
    const target = 1 - activeRef.current;
    incomingRef.current = target;
    setSlots(prev =>
      prev.map((s, j) =>
        j === target
          ? { photo, attempt: 0, revealed: false, bytes: false, loaded: false, above: true, hidden: true }
          : { ...s, attempt: 0, above: false, loaded: false } // outgoing closes now
      )
    );
    // Phase B: once the close fully played (clip transition is 0.85s), the
    // outgoing folds away; the incoming reveals only when its bytes arrive.
    revealTimer.current = window.setTimeout(doFold, 880);
  }, [photo, closing, clearTimers, setBusy, armBusyWatch, doFold]);

  return (
    /* b62: the stage's corners (the "+/-" frame) land on the VISIBLE viewport
       corners, not on 100svh — on iOS the svh box is shorter than the screen
       while Safari keeps its bars collapsed, so the frame sat visibly high. */
    <div
      className="lightbox-stage"
      style={{
        left: "calc(var(--lb-ox, 0px) + 24px)",
        right: "calc(var(--lb-ox, 0px) + 24px)",
        top: "calc(var(--lb-oy, 0px) + 24px)",
        bottom: "calc(var(--lb-oy, 0px) + 24px)",
      }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {slots.map((s, i) =>
        s.photo ? (
          <div
            key={`${i}-${s.photo.full}`}
            className={`lb-slot${s.above ? " lb-above" : ""}${s.hidden ? " lb-hidden" : ""}`}
          >
            <div className={`lb-inner${s.loaded ? " loaded" : ""}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={
                  s.attempt > 0
                    ? `${s.photo.full}${s.photo.full.includes("?") ? "&" : "?"}cb=${s.attempt}`
                    : s.photo.full
                }
                alt=""
                className="lightbox-img"
                width={s.photo.w || undefined}
                height={s.photo.h || undefined}
                decoding="async"
                draggable={false}
                onLoad={() => markLoaded(i)}
                onError={() => handleLoadError(i)}
                ref={(el) => {
                  /* b42: CACHED fulls are complete synchronously — flipping
                     loaded during the first paint skips the b14 start state
                     entirely and the photo just pops in with no animation.
                     Double-rAF so the converged corners + center-point clip
                     paint FIRST, then expand. */
                  if (el && el.complete && el.naturalWidth > 0) {
                    requestAnimationFrame(() => requestAnimationFrame(() => markLoaded(i)));
                  }
                }}
              />
              <span className="corner lt-tl" />
              <span className="corner lt-tr" />
              <span className="corner lt-bl" />
              <span className="corner lt-br" />
            </div>
          </div>
        ) : null
      )}
    </div>
  );
}

/* Exported for the share-roll page (own Gallery shell, same mech/look). */
export function ScrollRow({
  photos,
  direction,
  day,
  onOpen,
  variant,
  year,
  registerApi,
  onFrontChange,
  restoreFront,
}: {
  photos: Photo[];
  direction: "left" | "right";
  day: string;
  onOpen: (index: number) => void;
  variant?: "share"; // bigger cards, single-roll share pages
  year?: string; // landing page: URL-scroll bookkeeping
  registerApi?: (key: string, api: { getFront: () => number } | null) => void;
  onFrontChange?: (front: number) => void; // b55: fine-grained permalinks
  restoreFront?: number | null; // b55: restore ?p= after the geometry measures
}) {
  const frontRef = useRef(0); // photo index currently at the left viewport edge
  const onFrontChangeRef = useRef(onFrontChange);
  onFrontChangeRef.current = onFrontChange;
  const restoreRef = useRef<number | null>(restoreFront ?? null);
  const frontCheckRef = useRef(0);
  useEffect(() => {
    restoreRef.current = restoreFront ?? null; // re-armed when the prop changes
  }, [restoreFront]);
  useEffect(() => {
    if (!registerApi) return;
    const key = `${year ?? ""}/${day}`;
    registerApi(key, { getFront: () => frontRef.current });
    return () => registerApi(key, null);
  }, [registerApi, year, day]);
  const viewportRef = useRef<HTMLDivElement>(null);
  /* b44 WINDOWED RING: the huge max-content track is GONE. What remains is a
     zero-width group element whose COMPOSITED LAYER covers only the painted
     window (viewport + LOAD_MARGIN on both sides ≈ ~2.7k CSS px — far under
     Metal's 16,384-device-px texture ceiling that killed the iPhone rows).
     Instances are repositioned only when coverage re-syncs (rare); between
     re-syncs every instance rides rigidly with ONE per-frame transform write
     on the group ⇒ GPU-composited 60fps smoothness (the b40 motion the user
     wants back) with a small, bounded layer (no b41 tap-deadness). */
  const stripRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const isDragging = useRef(false);
  const dragMoved = useRef(false);
  const lastX = useRef(0);
  const startX = useRef(0);
  const posRef = useRef(0); // continuous position (px, unbounded — no wrap jump)
  const velRef = useRef(0); // drag inertia, px/frame
  const velSamples = useRef<number[]>([]);
  const speedRef = useRef(direction === "left" ? 0.35 : -0.35);
  const pSyncRef = useRef(0); // position anchor of the last coverage re-sync
  const halfRef = useRef(0);
  const measured = useRef(false);
  const spansRef = useRef<{ l: number; r: number }[] | null>(null);
  const latchedRef = useRef<Set<number>>(new Set());
  const inRangeRef = useRef<Set<number>>(new Set());
  const [inRange, setInRangeState] = useState<Set<number>>(new Set());
  const [poolK, setPoolK] = useState(2); // instances per index (coverage tiles)
  const poolKRef = useRef(2);
  const inBandRef = useRef(true);
  const bandCheckRef = useRef(0);
  const initPhase = useRef(false);

  // setState only when the set actually changes (rAF loop calls every frame)
  const setInRange = useCallback((next: Set<number>) => {
    const prev = inRangeRef.current;
    if (prev.size === next.size && [...next].every((x) => prev.has(x))) return;
    inRangeRef.current = next;
    setInRangeState(next);
  }, []);

  /* Measure card spans from the DOM. Images carry width/height + aspect-ratio,
     so widths are laid out before any bytes load. */
  const measure = useCallback((): boolean => {
    const strip = stripRef.current;
    const vp = viewportRef.current;
    if (!strip || !vp) return false;
    const nP = photos.length;
    if (!nP) return false;
    const kids = strip.children;
    if (!kids.length) return false;
    const first = kids[0] as HTMLElement;
    if (!first.offsetWidth || first.offsetWidth < 8) return false; // layout not ready
    const spans: { l: number; r: number }[] = [];
    let x = 0;
    for (let i = 0; i < nP; i++) {
      const el = kids[i * poolKRef.current] as HTMLElement; // instance 0
      const w = el.offsetWidth;
      if (!w || w < 8) return false; // collapsed or mid-init
      spans.push({ l: x, r: x + w });
      x += w + 14; // inter-card gap == trailing pad (b38 invariant)
    }
    const half = x;
    if (half <= 100) return false;
    // Enough instances to cover viewport + full load band, one tile to spare
    const vw = vp.clientWidth;
    const need = Math.ceil((vw + 2 * LOAD_MARGIN) / half) + 1;
    if (need > poolKRef.current && poolKRef.current < 6) {
      poolKRef.current = Math.min(6, need);
      setPoolK(poolKRef.current);
      spansRef.current = null;
      return false; // re-rendered pool gets measured on the next frames
    }
    const K = poolKRef.current;
    if (K * Math.round(half) < vw + 2 * LOAD_MARGIN) return false; // still short
    spansRef.current = spans;
    halfRef.current = half;
    return true;
  }, [photos.length]);

  /* b44c wave: reposition every instance so the strip tiles CONTIGUOUSLY over
     the coverage window. Global tiling — instance (i, j) sits at
     base_i + (nMin(i,j) + j)·half − pSync, with nMin chosen per index so the
     first tile is in [−M, −M + half) relative to the CURRENT position. The
     earlier per-index `mod half` anchor wrapped WIDE-period rows one period
     behind their neighbours (left hole: "images on the left don't load
     initially" — user, fixed on scroll because a re-sync re-measured).
     Between waves all instances ride rigidly on the group transform; at the
     wave boundary instance (i, j) hands over to instance (i, j±1) — the same
     photo, pixel-identical. */
  const syncWave = useCallback(() => {
    const strip = stripRef.current;
    const spans = spansRef.current;
    const half = halfRef.current;
    if (!strip || !spans || !half) return;
    const stripEl = strip as HTMLElement;
    const kids = stripEl.children;
    const K = poolKRef.current;
    const p = posRef.current;
    for (let i = 0; i < spans.length; i++) {
      const base = spans[i].l;
      // first tile covering the window: base + n·half ∈ [−M, −M + half)
      const nMin = Math.ceil((-LOAD_MARGIN - base + p) / half);
      for (let j = 0; j < K; j++) {
        (kids[i * K + j] as HTMLElement).style.transform =
          `translate3d(${base - p + (nMin + j) * half}px, 0, 0)`;
      }
    }
    pSyncRef.current = p;
    stripEl.style.transform = "translate3d(0px, 0, 0)";
  }, []);

  const tick = useCallback(
    (now: number) => {
      const vp = viewportRef.current;
      const strip = stripRef.current;
      if (!vp || !strip) {
        rafRef.current = requestAnimationFrame(tick);
        return;
      }
      const dt = Math.min(3, Math.max(0.25, (now - (lastFrameRef.current || now)) / 16.7));
      lastFrameRef.current = now;
      // Vertical band, rechecked every ~10th frame (cheap: one rect read)
      if (++bandCheckRef.current % 10 === 0 || !measured.current) {
        const rc = vp.getBoundingClientRect();
        inBandRef.current = rc.bottom > -V_BAND && rc.top < innerHeight + V_BAND;
        if (inBandRef.current && !measured.current) {
          measured.current = measure();
          if (measured.current && !initPhase.current) {
            // Mirrored start (b10): left-streaming rows begin with the strip's
            // END at the right edge. Continuous position = (half − vw).
            initPhase.current = true;
            if (direction === "left") {
              posRef.current = halfRef.current - vp.clientWidth;
            }
            pSyncRef.current = posRef.current;
          }
        }
      }
      if (inBandRef.current && measured.current) {
        /* b55 restore ?p= — once spans are measured, shift the anchored
           position so the linked photo's left edge sits at the viewport
           edge, then re-place instances on this same tick. */
        if (restoreRef.current !== null && spansRef.current && halfRef.current) {
          const idx = Math.max(0, restoreRef.current);
          const target = spansRef.current[idx % spansRef.current.length];
          restoreRef.current = null;
          if (target) {
            const half0 = halfRef.current;
            const want = ((target.l + 2) % half0 + half0) % half0;
            const cur = ((posRef.current % half0) + half0) % half0;
            posRef.current += want - cur;
            pSyncRef.current = posRef.current;
            syncWave();
          }
        }
        /* b44b: DETERMINISTIC placement — the poolK-effect syncWave raced
           measure completion (some mount orders got placed, others never
           did until drift > half/2; the unplaced rows stacked every instance
           at x=0 ⇒ "one image, the rest empty", every 2nd row on the
           phone). After the first successful measure — and after any pool
           change / resize that invalidates positions — wave immediately. */
        if (!placedRef.current) {
          placedRef.current = true;
          syncWave();
        }
        if (!isDragging.current) {
          if (Math.abs(velRef.current) > 0.02) {
            posRef.current += velRef.current * dt;
            velRef.current *= Math.pow(0.94, dt);
          } else {
            velRef.current = 0;
            posRef.current += speedRef.current * dt;
          }
        }
        const drift = posRef.current - pSyncRef.current;
        const half = halfRef.current;
        const spans = spansRef.current;
        if (spans) {
          // ONE per-frame write: the group transform (compositor-smooth)
          if (Math.abs(drift - (lastDriftRef.current ?? 0)) >= 0.01 || !lastDriftRef.current) {
            lastDriftRef.current = drift;
            strip.style.transform = `translate3d(${-drift}px, 0, 0)`;
          }
          // coverage guard: re-sync before any instance leaves the coverage
          if (Math.abs(drift) > half / 2) syncWave();
          // Latch: index i is latched when its instance chain overlaps
          // [−LOAD_MARGIN, vw + LOAD_MARGIN]. b44c: chain = global tiling —
          // first tile at base_i − p + nMin(i)·half, K consecutive tiles.
          const vw = vp.clientWidth;
          const K = poolKRef.current;
          const next = new Set(latchedRef.current);
          for (let i = 0; i < spans.length; i++) {
            const base = spans[i].l;
            const nMin = Math.ceil((-LOAD_MARGIN - base + posRef.current) / half);
            const l = base - posRef.current + nMin * half;
            if (l < vw + LOAD_MARGIN && l + (K - 1) * half + (spans[i].r - spans[i].l) > -LOAD_MARGIN) {
              next.add(i);
            }
          }
          latchedRef.current = next;
          setInRange(next);
          // b55: which photo sits at the viewport's left edge right now —
          // the fine-position unit of the permalink. Sampled every 6th
          // frame; fires ONLY on an index change (≈ once every 15–30 s
          // while auto-streaming, never per-pixel).
          if (++frontCheckRef.current % 6 === 0) {
            const sp = spansRef.current;
            if (sp && sp.length && half > 0) {
              const x0 = ((posRef.current % half) + half) % half;
              let f = 0;
              for (let i = 0; i < sp.length; i++) {
                f = i;
                if (x0 < sp[i].r) break;
              }
              if (f !== frontRef.current) {
                frontRef.current = f;
                onFrontChangeRef.current?.(f);
              }
            }
          }
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [measure, syncWave]
  );

  const lastFrameRef = useRef(0);
  const lastDriftRef = useRef<number | null>(null);
  const placedRef = useRef(false); // b44b: coverage instances placed at least once

  useEffect(() => {
    lastFrameRef.current = 0;
    rafRef.current = requestAnimationFrame((t) => tick(t));
    const onResize = () => {
      measured.current = false;
      spansRef.current = null;
      placedRef.current = false;
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", onResize);
    };
  }, [tick]);

  /* After a pool change the DOM children are fresh (empty transforms) — the
     tick loop's placedRef gate re-places them on the next frame. (Resize
     invalidates directly in its handler.) */
  useEffect(() => {
    placedRef.current = false;
    measured.current = false;
    spansRef.current = null;
  }, [poolK]);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    isDragging.current = true;
    dragMoved.current = false;
    velRef.current = 0;
    velSamples.current = [];
    lastX.current = e.clientX;
    startX.current = e.clientX;
    const viewport = viewportRef.current;
    if (viewport) {
      try { viewport.setPointerCapture(e.pointerId); } catch {}
      viewport.style.cursor = "grabbing";
    }
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!isDragging.current) return;
    const dx = e.clientX - lastX.current;
    lastX.current = e.clientX;
    if (Math.abs(e.clientX - startX.current) > DRAG_THRESHOLD) {
      dragMoved.current = true;
    }
    if (dx === 0) return;
    posRef.current -= dx;
    velSamples.current.push(-dx);
    if (velSamples.current.length > 6) velSamples.current.shift();
  }, []);

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if (!isDragging.current) return;
    isDragging.current = false;
    const viewport = viewportRef.current;
    if (viewport) {
      try { viewport.releasePointerCapture?.(e.pointerId); } catch {}
      viewport.style.cursor = "";
    }
    const s = velSamples.current.slice(-6);
    velRef.current = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
    velSamples.current = [];
    setTimeout(() => { dragMoved.current = false; }, 250);
    if (!dragMoved.current) {
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const card = el?.closest("[data-photo-idx]") as HTMLElement | null;
      if (card) {
        const i = Number(card.getAttribute("data-photo-idx"));
        if (!Number.isNaN(i) && photos.length > 0) onOpen(i % photos.length);
      }
    }
  }, [photos, onOpen]);

  const handleCardClick = useCallback((idx: number) => {
    if (dragMoved.current) return;
    onOpen(idx);
  }, [onOpen]);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    const dx = e.deltaMode === 0 ? e.deltaX : e.deltaX * (e.deltaMode === 1 ? 16 : 100);
    if (!dx) return;
    posRef.current -= dx;
  }, []);

  return (
    <div
      className={`scroll-viewport${variant === "share" ? " share-roll" : ""}`}
      ref={viewportRef}
      data-day={day}
      data-year={year}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
    >
      <div className="scroll-strip" ref={stripRef}>
        {Array.from({ length: poolK * photos.length }, (_, f) => {
          const i = Math.floor(f / poolK);
          return (
            <PhotoCard
              key={`${i}-${f % poolK}`}
              photo={photos[i]}
              dataIdx={i}
              active={inRange.has(i)}
              onClick={() => handleCardClick(i)}
            />
          );
        })}
      </div>
    </div>
  );
}

function YearSection({
  year,
  days,
  onPhotoClick,
  anchorDay,
  stayOpen,
  restore,
  registerApi,
  onFrontChange,
}: {
  year: string;
  days: Record<string, Photo[]>;
  onPhotoClick: (photos: Photo[], index: number, meta: { year: string; day: string }) => void;
  anchorDay: string | null; // permalink ?d=: scroll this day row into view
  stayOpen: boolean; // permalink ?y=: expand this year on load
  restore: { day: string; front: number } | null; // b55: ?p= marquee restore
  registerApi?: (key: string, api: { getFront: () => number } | null) => void;
  onFrontChange?: (year: string, day: string, front: number) => void;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const dayEntries = Object.entries(days);
  const contentRef = useRef<HTMLDivElement>(null);
  const animRef = useRef<Animation | null>(null);

  const toggleCollapsed = () => {
    const el = contentRef.current;
    if (!el) {
      setCollapsed((c) => !c);
      return;
    }
    /* b43: year open/close via WAAPI height animation — the old 0fr↔1fr grid
       transition is treated as DISCRETE (verified: transitionrun fires, height
       snaps 0→870 in one step), and plain height transitions proved
       unreliable on this element; WAAPI is rAF-driven and exact. */
    animRef.current?.cancel();
    animRef.current = null;
    const dur = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 500;
    if (collapsed) {
      // EXPAND: flip the class first (React commit), then pin + animate.
      setCollapsed(false);
      requestAnimationFrame(() => {
        const target = el.scrollHeight;
        el.style.overflowY = "hidden";
        const a = el.animate(
          [{ height: "0px" }, { height: `${target}px` }],
          { duration: dur, easing: "cubic-bezier(0.4, 0, 0.2, 1)" }
        );
        animRef.current = a;
        a.onfinish = () => {
          el.style.overflowY = "";
          animRef.current = null;
        };
      });
    } else {
      // COLLAPSE: animate from today's height to 0, THEN collapse the class
      // (which skips rendering the rows) — content stays put while shrinking.
      const from = el.getBoundingClientRect().height;
      el.style.overflowY = "hidden";
      const a = el.animate(
        [{ height: `${from}px` }, { height: "0px" }],
        { duration: dur, easing: "cubic-bezier(0.4, 0, 0.2, 1)" }
      );
      animRef.current = a;
      a.onfinish = () => {
        el.style.overflowY = "";
        setCollapsed(true);
        animRef.current = null;
      };
    }
  };

  // Expand client-side only (SSR renders collapsed; hydration timing with
  // window-dependent initial state is unreliable) — permalink ?y= expands.
  useEffect(() => {
    if (stayOpen) setCollapsed(false);
  }, [stayOpen]);

  // Permalink scroll: wait for a tick so the expanded content is laid out.
  useEffect(() => {
    if (!anchorDay) return;
    const t = setTimeout(() => {
      const el = document.querySelector(`[data-day="${CSS.escape(anchorDay)}"]`);
      el?.scrollIntoView({ block: "center" });
    }, 120);
    return () => clearTimeout(t);
  }, [anchorDay]);

  return (
    <section className={`year-section${collapsed ? " collapsed" : ""}`}>
      <button
        className="year-header"
        onClick={toggleCollapsed}
        aria-expanded={!collapsed}
        aria-label={collapsed ? `Expand ${year}` : `Collapse ${year}`}
      >
        <h2 className="year-text">{year}</h2>
        <div className="year-toggle-wrapper">
          <span className="toggle-icon" />
        </div>
      </button>
      <div className="year-content" ref={contentRef}>
        <div className="year-content-inner">
          {dayEntries.map(([day, photos], i) => (
            <ScrollRow
              key={day}
              photos={photos}
              direction={i % 2 === 0 ? "right" : "left"}
              day={day}
              year={year}
              onOpen={(index) => onPhotoClick(photos, index, { year, day })}
              registerApi={registerApi}
              onFrontChange={onFrontChange ? (f) => onFrontChange(year, day, f) : undefined}
              restoreFront={restore?.day === day ? restore.front : null}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

export default function Gallery({
  data,
}: {
  data: Record<string, Record<string, Photo[]>>;
}) {
  const [lightbox, setLightbox] = useState<{
    photos: Photo[];
    index: number;
    meta: { year: string; day: string };
  } | null>(null);
  const [mounted, setMounted] = useState(false);
  /* Download is owner-only again (b67): the OPENED photo grows a Download
     button only while the admin session from /admin is present. Never on the
     cards, never for guests. */
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/admin/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (alive) setAdmin(!!d?.admin);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  /* b55: ?p=<front index> from a shared link — restore that row's marquee
     position once it has measured. null = plain load. */
  const [restore, setRestore] = useState<{ day: string; front: number } | null>(null);
  /* b42: lightbox CLOSING animation — the open choreography's exact inverse
     (overlay fades, loaded image collapses to the center point, corners
     converge). The overlay stays mounted ~700ms, then unmounts. */
  const [lbClosing, setLbClosing] = useState(false);
  const lbCloseTimer = useRef<number | null>(null);
  /* b46: one swipe at a time — LightboxStage reports swap busy; flicks,
     arrow buttons and keys are ignored until the current swap settles.
     Rapid retargets piled up full-size decodes (device crash) and mid-swap
     closes fought the swap choreography (bad close animation). */
  const lbBusyRef = useRef(false);
  const handleLbBusy = useCallback((b: boolean) => {
    lbBusyRef.current = b;
  }, []);
  const stepLightbox = useCallback((dir: 1 | -1) => {
    if (lbBusyRef.current) return;
    setLightbox((p) => {
      if (!p) return p;
      if (dir < 0) return p.index < p.photos.length - 1 ? { ...p, index: p.index + 1 } : p;
      return p.index > 0 ? { ...p, index: p.index - 1 } : p;
    });
  }, []);
  const lbFitRef = useViewportCornerFit(mounted && !!lightbox);
  const closeLightbox = useCallback(() => {
    if (lbCloseTimer.current) return; // already closing
    setLbClosing(true);
    lbCloseTimer.current = window.setTimeout(() => {
      lbCloseTimer.current = null;
      setLbClosing(false);
      setLightbox(null);
    }, 700);
  }, []);

  useEffect(() => setMounted(true), []);

  const openLightbox = useCallback(
    (photos: Photo[], index: number, meta: { year: string; day: string }) => {
      // b42: reopening while a close animation is still running cancels it
      if (lbCloseTimer.current) {
        clearTimeout(lbCloseTimer.current);
        lbCloseTimer.current = null;
        setLbClosing(false);
      }
      setLightbox({ photos, index, meta });
    },
    []
  );

  // Permalinks: ?y=YEAR[&d=YYYY-MM-DD[&i=filename.jpg[&p=<front index>]]]
  // preselect a year, a day row, restore the marquee position and/or open a
  // photo's lightbox directly (shareable URLs).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const y = params.get("y");
    const d = params.get("d");
    const i = params.get("i");
    const p = params.get("p");
    if (!y || !data[y]) return;
    if (!d) return;
    const photos = data[y][d];
    if (p && photos) {
      const front = Math.max(0, Math.min(photos.length - 1, Number(p) || 0));
      setRestore({ day: d, front });
    }
    if (!photos || !i) return;
    const idx = photos.findIndex((p) => p.key.split("/").pop() === i);
    if (idx >= 0) setLightbox({ photos, index: idx, meta: { year: y, day: d } });
  }, [data]);

  const writeUrl = useCallback((mk: () => string, force = false) => {
    const now = Date.now();
    if (!force && now - lastWriteRef.current < 1200) return;
    lastWriteRef.current = now;
    try {
      history.replaceState(null, "", mk());
    } catch {
      /* Safari rate limit — drop this write; the next tick converges */
    }
  }, []);

  const syncLightboxUrl = useCallback(
    (lb: { photos: Photo[]; index: number; meta: { year: string; day: string } } | null) => {
      if (!lb) {
        // b54: closing the lightbox leaves the address bar at the landing —
        // the old code only stripped `i`, so the last photo's y/d lingered.
        writeUrl(() => window.location.pathname, true); // forced: state event
        return;
      }
      const params = new URLSearchParams(window.location.search);
      params.set("y", lb.meta.year);
      params.set("d", lb.meta.day);
      params.set("i", lb.photos[lb.index]?.key.split("/").pop() || "");
      writeUrl(() => `${window.location.pathname}?${params.toString()}`, true);
    },
    [writeUrl]
  );

  // b54: the URL follows scroll position. Topmost visible day row -> ?y&d
  // (no `i`); back at the very top -> bare landing path. rAF-throttled and
  // only a replaceState when the day CHANGE — no re-render, near-zero cost.
  // b55: the URL also carries `&p=<front photo index>` — where the topmost
  // row's marquee stands — from the row registry, so a copied link restores
  // the exact streaming position, not just the day.
  const rowApiRef = useRef<Map<string, { getFront: () => number }>>(new Map());
  const registerRow = useCallback(
    (key: string, api: { getFront: () => number } | null) => {
      if (api) rowApiRef.current.set(key, api);
      else rowApiRef.current.delete(key);
    },
    []
  );
  const topRowRef = useRef<string>(""); // "<year>/<day>" the tracker last saw on top
  const lastWriteRef = useRef(0);
  /* b56b: rate-limited + exception-safe history writes. Mobile Safari
     hard-throws SecurityError past ~100 replaceState calls per 30 s — an
     uncaught throw here took the whole page down (the "This page couldn't
     load" report at the roll end, where front-index writes spike under
     drags). Chrome only silently throttles, so desktop never showed it. */
  const writeScrollUrl = useCallback((year: string, day: string, front: number) => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("i")) return; // lightbox owns the URL
    params.set("y", year);
    params.set("d", day);
    params.set("p", String(front));
    writeUrl(() => `${window.location.pathname}?${params.toString()}`);
  }, [writeUrl]);
  const handleFront = useCallback(
    (year: string, day: string, front: number) => {
      if (window.scrollY <= 12) return; // at the landing: top stays clean
      if (topRowRef.current === `${year}/${day}`) writeScrollUrl(year, day, front);
    },
    [writeScrollUrl]
  );
  useEffect(() => {
    if (!mounted) return;
    let raf = 0;
    let lastKey = "";
    let lastFull = "";
    const track = () => {
      raf = 0;
      if (lbBusyRef.current || document.body.style.overflow === "hidden") return;
      const params = new URLSearchParams(window.location.search);
      if (params.get("i")) return; // lightbox owns the URL while open
      let key = ""; // "<year>/<day>" or "" = at the landing
      let year = "";
      let day = "";
      if (window.scrollY > 12) {
        // the day row NEAREST the viewport's vertical center (matches the
        // permalink anchor's centering; collapsed years' clipped rows skip)
        const mid = window.innerHeight / 2;
        let bestDay = "";
        let bestYear = "";
        let bestDist = Infinity;
        const rows = document.querySelectorAll<HTMLElement>(".scroll-viewport[data-day]");
        for (const row of rows) {
          const sec = row.closest(".year-section");
          if (sec?.classList.contains("collapsed")) continue;
          const r = row.getBoundingClientRect();
          if (r.bottom <= 60 || r.height <= 0) continue;
          const dist = Math.abs((r.top + r.bottom) / 2 - mid);
          if (dist < bestDist) {
            bestDist = dist;
            bestDay = row.getAttribute("data-day") || "";
            bestYear = row.getAttribute("data-year") || "";
          }
        }
        day = bestDay;
        year = bestYear;
        key = bestDay ? `${bestYear}/${bestDay}` : "";
      }
      // front index of the topmost row (row registry; 0 until measured)
      topRowRef.current = key;
      const api = key ? rowApiRef.current.get(key) : undefined;
      const front = key ? (api?.getFront() ?? 0) : 0;
      const full = key ? `y=${year}&d=${day}&p=${front}` : "";
      if (key === lastKey && full === lastFull) return;
      if (key !== lastKey) lastKey = key;
      lastFull = full;
      writeUrl(() =>
        key ? `${window.location.pathname}?${full}` : window.location.pathname
      );
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(track);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    // Re-evaluate even without scroll events: the WAAPI year expansion and
    // the permalink anchor's scrollIntoView shift geometry without them (a
    // stale transient pick otherwise sticks forever — seen on ?p loads).
    const iv = window.setInterval(track, 1500);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.clearInterval(iv);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [mounted, writeUrl]);

  // Keyboard nav + scroll lock when lightbox is open
  useEffect(() => {
    if (!lightbox) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeLightbox();
      else if (e.key === "ArrowLeft") stepLightbox(1);
      else if (e.key === "ArrowRight") stepLightbox(-1);
    };
    window.addEventListener("keydown", handler);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handler);
      document.body.style.overflow = "";
    };
  }, [lightbox, closeLightbox, stepLightbox]);

  // Mobile: a discrete horizontal flick acts exactly like an arrow key —
  // one step per gesture, no continuous drag/scroll mechanic (b22). The
  // gesture starts on the lightbox layer only; a vertical flick does nothing.
  const touchStart = useRef<{ x: number; y: number; t: number } | null>(null);

  // Shareable URL stays in sync as the user browses the lightbox
  useEffect(() => {
    if (!mounted) return;
    syncLightboxUrl(lightbox);
  }, [lightbox, mounted, syncLightboxUrl]);

  const years = Object.entries(data).sort((a, b) => b[0].localeCompare(a[0]));
  const params = new URLSearchParams(
    typeof window === "undefined" ? "" : window.location.search
  );
  const linkY = params.get("y");

  // b51: auto-open the latest year on a plain load — no ?y= permalink means
  // the newest (first in the desc-sorted list) expands on mount.
  const defaultYear = linkY ? null : years[0]?.[0];

  return (
    <>
      {years.map(([year, days]) => (
        <YearSection
          key={year}
          year={year}
          days={days}
          onPhotoClick={openLightbox}
          anchorDay={linkY === year ? params.get("d") : null}
          stayOpen={linkY === year || defaultYear === year}
          restore={restore}
          registerApi={registerRow}
          onFrontChange={handleFront}
        />
      ))}

      {mounted && lightbox &&
        createPortal(
          <div
            ref={lbFitRef}
            className={`lightbox${lbClosing ? " closing" : ""}`}
            onClick={closeLightbox}
            onContextMenu={(e) => e.preventDefault()}
            onTouchStart={(e) => {
              if (lbClosing || lbBusyRef.current) return; // b46: one swipe at a time
              const t = e.touches[0];
              touchStart.current = { x: t.clientX, y: t.clientY, t: Date.now() };
            }}
            onTouchEnd={(e) => {
              const s = touchStart.current;
              touchStart.current = null;
              if (!s || lbClosing || lbBusyRef.current) return; // b46: gated
              const t = e.changedTouches[0];
              const dx = t.clientX - s.x;
              const dy = t.clientY - s.y;
              // Discrete flick: mostly horizontal, real distance, quick. One
              // gesture = one arrow-key step — no drag tracking in between.
              if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
              if (Date.now() - s.t > 700) return;
              e.stopPropagation();
              stepLightbox(dx < 0 ? -1 : 1);
            }}
          >
            {/* Safe-viewport box: sits between the iOS browser bars, which
                overlap plain fixed/vh sizes — top AND bottom were cut. */}
            <div className="lightbox-fit">
              <LightboxStage photo={lightbox.photos[lightbox.index]} onBusyChange={handleLbBusy} closing={lbClosing} />
              {lightbox.photos.length > 1 && (
                <>
                  <span className="lightbox-counter">
                    {lightbox.index + 1} / {lightbox.photos.length}
                  </span>
                  {lightbox.index > 0 && (
                    <button
                      className="lightbox-nav lightbox-prev"
                      onClick={(e) => {
                        e.stopPropagation();
                        stepLightbox(1);
                      }}
                      aria-label="Previous"
                    >
                      &#8249;
                    </button>
                  )}
                  {lightbox.index < lightbox.photos.length - 1 && (
                    <button
                      className="lightbox-nav lightbox-next"
                      onClick={(e) => {
                        e.stopPropagation();
                        stepLightbox(-1);
                      }}
                      aria-label="Next"
                    >
                      &#8250;
                    </button>
                  )}
                </>
              )}
              {/* b62: top bar — actions gather at the top, Download sits in the
                  top-RIGHT corner left of the close button (it used to be a
                  bottom-right fragment, competing with the counter). */}
              <div className="lightbox-topbar" onClick={(e) => e.stopPropagation()}>
                <span className="lightbox-topbar-label">photo archive</span>
                <span className="lightbox-topbar-actions">
                  {admin && (
                    <a
                      className="lightbox-download"
                      href={`/api/admin/download?key=${encodeURIComponent(
                        lightbox.photos[lightbox.index].key
                      )}`}
                      onClick={async (e) => {
                        e.stopPropagation();
                        // b71: a download that fails at the HTTP layer shows up
                        // only as the browser's generic "check your connection".
                        // Verify the session first so an expired cookie gets a
                        // real sentence instead.
                        try {
                          const r = await fetch("/api/admin/status", {
                            cache: "no-store",
                          });
                          const d = await r.json().catch(() => ({}));
                          if (!d?.admin) {
                            e.preventDefault();
                            alert("Admin session expired — log in again at /admin.");
                          }
                        } catch {
                          e.preventDefault();
                          alert("Download failed — the archive did not respond.");
                        }
                      }}
                      download
                    >
                      Download
                    </a>
                  )}
                  <button
                    className="lightbox-close"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeLightbox();
                    }}
                    aria-label="Close"
                  >
                    &times;
                  </button>
                </span>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
