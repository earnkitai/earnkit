'use client';

import { useEffect, useRef } from 'react';
import { Avatar } from '../Avatar';
import hero from '../../../public/hero/hero.json';
import { REST, PHONE_MAX, clamp, ease, scene, shows, spots, towerAt, type Hero } from '../../../lib/front/flight';

/** Someone on a tower: they are on EarnKit and said they can be shown. Never with what they are looking for. */
export type TowerPerson = { name: string; photo: string | null; role: string; company?: string; logo?: string };

const H = hero as unknown as Hero;
const NOBODY: TowerPerson[] = [];
const file = (name: string) => `/hero/${name}`;

/** The connection asked for less data. Not every browser tells. */
const savesData = () => (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/**
 * The city behind the whole page. The still is the first frame of the video and is in the HTML; the video is fetched
 * once the page has loaded, and is only shown when a frame of it is really on the screen, so if anything about it fails
 * the still stays. It never plays: the page sets its time, first by itself, then by the scroll. The cards on the towers
 * are placed by the frame that shows, not by the one asked for.
 *
 * still: no video and no movement (reduced motion, or a connection that saves data).
 */
export function Flight({ people = NOBODY, still, calls = false }: { people?: TowerPerson[]; still: boolean; /** On the calls home page. */ calls?: boolean }) {
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = layer.current!;
    const page = box.parentElement!;
    const picture = box.querySelector<HTMLElement>('.wscene')!;
    const video = box.querySelector('video')!;
    const cards = [...box.querySelectorAll<HTMLElement>('.wk')];
    const calm = still || matchMedia('(prefers-reduced-motion: reduce)').matches || savesData();
    const say = page.querySelector<HTMLElement>('.wsay')!;
    // On a still, How it works comes up while the cards are there; in flight they are gone by then.
    const words = [...say.children, ...(calm ? page.querySelectorAll('.whow>h2') : [])] as HTMLElement[];
    const glass = [...page.querySelectorAll<HTMLElement>('.wst')];
    const stop = new AbortController();
    const on = { signal: stop.signal, passive: true } as const;

    let W = 0, Hh = 0, long = 1;
    let phone = false;
    let tops: number[] = [];
    let sizes: { w: number; h: number }[] = [];
    let text: { l: number; r: number; t: number; b: number }[] = [];
    let frame = 0, last = 0, clock = 0, seen = 0;
    let p = 0; // where the flight should be
    let shown = 0; // where the picture on the screen is
    let mx = 0, my = 0, tx = 0, ty = 0;
    let ready = false;
    let busy = 0; // when the last seek was asked for, 0 once it is done
    let slow = 0;
    let url = '';
    let loaded: boolean | null = null; // which file the video has: the phone's, the desktop's, or none yet

    /** Everything the browser has to lay out to answer is read here, never while drawing. */
    const measure = () => {
      W = box.clientWidth;
      Hh = box.clientHeight;
      phone = W <= PHONE_MAX;
      long = Math.max(1, page.offsetHeight - innerHeight);
      const from = (el: HTMLElement) => {
        let l = 0;
        let t = 0;
        for (let n: HTMLElement | null = el; n && n !== page; n = n.offsetParent as HTMLElement | null) {
          l += n.offsetLeft;
          t += n.offsetTop;
        }
        return { l, t, r: l + el.offsetWidth, b: t + el.offsetHeight };
      };
      tops = glass.map((el) => from(el).t);
      sizes = cards.map((c) => ({ w: c.offsetWidth, h: c.offsetHeight }));
      text = words.map(from);
      if (loaded !== null && loaded !== phone) void load().catch(() => {});
      wake();
    };

    /** The still again, and its towers. */
    const back = () => {
      ready = false;
      busy = shown = p = 0;
      delete video.dataset.on;
      page.dataset.flight = calm ? 'still' : 'poster';
      wake();
    };

    const seek = () => {
      if (!ready) return;
      if (busy) {
        if (performance.now() - busy < 2000) return;
        if (++slow > 2) return back();
      }
      const t = clamp(p) * (H.frames - 1) / H.fps + 0.5 / H.fps;
      if (Math.abs(t - video.currentTime) < 0.75 / H.fps) return;
      busy = performance.now();
      video.currentTime = t;
    };

    const draw = () => {
      const y = scrollY;
      const s = y / Hh;
      const side = phone ? H.phone : H.desktop;
      const at = scene(W, Hh, side, phone);
      const lean = calm ? [0, 0] : [-mx * W * 0.007, -my * Hh * 0.006];
      picture.style.transform = `translate3d(${lean[0]}px,${lean[1]}px,0)`;

      const fade = calm ? 1 : 1 - clamp((s - 0.08) / 0.42);
      const lift = calm ? 0 : -s * 40;
      if (!calm && s < 1.2) {
        say.style.opacity = String(fade);
        say.style.transform = `translateY(${lift}px)`;
        say.style.pointerEvents = s > 0.45 ? 'none' : '';
      }

      const stand = spots(cards.length, calm, W / Hh < 1.25, calls)[phone ? 'phone' : 'desktop'];
      const leaving = 1 - clamp((s - 0.78) / 0.2);
      const k = phone ? 0.72 : 0.86;
      cards.forEach((c, i) => {
        const spot = stand[i];
        const pt = spot && leaving > 0 ? towerAt(side, spot.tower, shown) : null;
        let a = 0;
        if (pt) {
          const { w, h } = { w: sizes[i].w * k, h: sizes[i].h * k };
          const X = at.x + lean[0] + pt[0] * at.w;
          const Y = at.y + lean[1] + pt[1] * at.h;
          const half = w / 2 + 12;
          const mid = clamp(X, half, W - half);
          // The pin has to stay under the card, and the card inside the screen.
          const inside = Math.abs(X - mid) < w / 2 - 24 && Y - 24 - h > 76;
          if (inside) {
            a = calm ? 1 : shows(spot, shown, clamp((seen - 1500) / 900));
            // Never over the words while they can be read.
            const gap = Math.min(...text.map((r) => Math.max(r.l - (mid + w / 2), mid - w / 2 - r.r, r.t - y + lift - (Y - 24), Y - 24 - h - (r.b - y + lift))));
            a *= Math.max(1 - fade, calm ? +(gap > 0) : clamp((gap - (calls ? 0 : 12)) / 8)) * leaving;
            c.style.transform = `translate3d(${mid}px,${Y - 24 + (calm ? 0 : 10 * (1 - a))}px,0) translate(-50%,-100%) scale(${k})`;
            c.style.setProperty('--pin', `${(X - mid) / k}px`);
          }
        }
        c.style.opacity = String(a);
        c.style.visibility = a > 0.01 ? 'visible' : 'hidden';
      });

      // Each section comes forward out of the city.
      if (!calm)
        glass.forEach((el, i) => {
          const e = ease(clamp((innerHeight * 1.02 - (tops[i] - y)) / (innerHeight * 0.42)));
          el.style.transform = e < 1 ? `translateY(${(1 - e) * 70}px) scale(${0.9 + 0.1 * e})` : '';
          el.style.opacity = e < 1 ? String(clamp(e * 1.6)) : '';
        });
    };

    const tick = (now: number) => {
      frame = 0;
      const dt = last ? Math.min(100, now - last) : 16;
      last = now;
      let moving = false;
      if (!calm) {
        seen += dt;
        if (ready) clock += dt;
        const own = REST * ease(clamp(clock / 9000));
        const goal = ready ? own + (1 - own) * clamp(scrollY / long) : 0;
        p += (goal - p) * (1 - 0.88 ** (dt / 16.7));
        if (Math.abs(goal - p) < 1e-5) p = goal;
        const soft = 1 - 0.96 ** (dt / 16.7);
        mx += (tx - mx) * soft;
        my += (ty - my) * soft;
        moving = p !== goal || seen < 2500 || (ready && (clock < 9000 || busy > 0)) || Math.abs(tx - mx) + Math.abs(ty - my) > 0.002;
        seek();
      }
      draw();
      if (moving) wake();
      else last = 0;
    };
    // One loop, and none at all while nothing changes or the tab is hidden.
    const wake = () => {
      if (!frame && !document.hidden && !stop.signal.aborted) frame = requestAnimationFrame(tick);
    };

    const sized = new ResizeObserver(measure);
    sized.observe(page);
    sized.observe(box);
    for (const c of cards) sized.observe(c);
    addEventListener('resize', measure, on);
    addEventListener('scroll', wake, on);
    document.addEventListener('visibilitychange', () => {
      last = 0;
      if (document.hidden) {
        cancelAnimationFrame(frame);
        frame = 0;
      } else {
        // A seek started just before the tab was hidden may never answer.
        busy = 0;
        wake();
      }
    }, on);
    if (!calm)
      addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch') return;
        tx = (e.clientX / innerWidth) * 2 - 1;
        ty = (e.clientY / innerHeight) * 2 - 1;
        wake();
      }, on);
    page.dataset.flight = calm ? 'still' : 'poster';
    measure();

    video.addEventListener('seeked', () => {
      busy = slow = 0;
      if (ready) shown = clamp((video.currentTime * H.fps - 0.5) / (H.frames - 1));
      wake();
    }, on);
    video.addEventListener('error', back, on);
    // iOS draws nothing until a video has played once. A muted one may, except in Low Power Mode, where a touch allows it.
    const start = () => {
      if (ready || !url || video.readyState < 2) return;
      const drawn = () => {
        if (ready || stop.signal.aborted) return;
        video.pause();
        ready = true;
        busy = 0;
        video.currentTime = 0.5 / H.fps;
        video.dataset.on = '1';
        page.dataset.flight = 'video';
        wake();
      };
      if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(drawn);
      else (video as HTMLVideoElement).addEventListener('timeupdate', drawn, { once: true, signal: stop.signal });
      video.play().catch(() => {});
    };
    video.addEventListener('loadeddata', start, on);
    addEventListener('touchend', start, on);

    async function load() {
      // A phone on its side would need the large file for so low a picture: it keeps the still.
      if (innerWidth > PHONE_MAX && innerHeight < 500) return;
      const mine = (loaded = phone);
      if (ready) back();
      // Fetched whole: moving about in it then never waits for the network.
      const res = await fetch(file((mine ? H.phone : H.desktop).video), { signal: stop.signal, priority: 'low' } as RequestInit);
      if (!res.ok) return;
      const blob = await res.blob();
      if (stop.signal.aborted || mine !== loaded) return;
      if (url) URL.revokeObjectURL(url);
      video.src = url = URL.createObjectURL(blob);
      video.load();
    }
    if (!calm) {
      const later = () => ('requestIdleCallback' in window ? requestIdleCallback(() => void load().catch(() => {}), { timeout: 1500 }) : setTimeout(() => void load().catch(() => {}), 300));
      if (document.readyState === 'complete') later();
      else addEventListener('load', later, { once: true, signal: stop.signal });
    }

    return () => {
      stop.abort();
      cancelAnimationFrame(frame);
      sized.disconnect();
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (url) URL.revokeObjectURL(url);
    };
  }, [still, calls, people.length]);

  return (
    <div className="wfly" aria-hidden="true" ref={layer}>
      <div className="wscene">
        <picture>
          <source media={`(max-width:${PHONE_MAX}px)`} type="image/avif" srcSet={file(H.phone.avif)} />
          <source media={`(max-width:${PHONE_MAX}px)`} srcSet={file(H.phone.jpg)} />
          <source type="image/avif" srcSet={file(H.desktop.avif)} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={file(H.desktop.jpg)} alt="" fetchPriority="high" decoding="async" />
        </picture>
        <video muted playsInline preload="none" tabIndex={-1} disablePictureInPicture />
      </div>
      <div className="wshade" />
      {people.map((c, i) => (
        <div className="wk" key={i}>
          <span className="wface">
            <Avatar url={c.photo} label={c.name} size={58} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {c.logo && <img src={c.logo} alt="" width={26} height={26} />}
          </span>
          <span>
            <b>{c.name}</b>
            <i>{[c.role, c.company].filter(Boolean).join(', ')}</i>
          </span>
        </div>
      ))}
    </div>
  );
}
