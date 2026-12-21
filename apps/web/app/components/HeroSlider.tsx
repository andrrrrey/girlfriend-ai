"use client";

import React, { useCallback, useRef, useState } from "react";

type Slide = { src: string; alt: string; href?: string };

// Баннеры главной (1600×533, ~3:1; текст и кнопки нарисованы на самих картинках).
// ?v= — сброс кеша браузера/CDN при замене картинок с теми же именами.
const V = "2";
const SLIDES: Slide[] = [
  { src: `/banners/webcam-coming-soon.jpg?v=${V}`, alt: "AI Webcam Streams — coming soon" },
  { src: `/banners/ai-date.jpg?v=${V}`, alt: "Your perfect AI date — Start Dating", href: "#characters" },
  { src: `/banners/new-year-sale.jpg?v=${V}`, alt: "New Year Sale — 70% off", href: "/subscription" },
  { src: `/banners/create-girlfriend.jpg?v=${V}`, alt: "Create your own AI girlfriend", href: "/create" },
  { src: `/banners/create-girlfriend-2.jpg?v=${V}`, alt: "Create your own AI girlfriend", href: "/create" },
];

const INTERVAL_MS = 5000;

const SLIDER_CSS = `
  .hero-slider {
    position: relative; margin: 8px 36px 0; border: 1px solid #313131; border-radius: 8px;
    overflow: hidden; aspect-ratio: 1600 / 400; background: #1a0a1e; user-select: none;
  }
  .hero-slide {
    position: absolute; inset: 0; opacity: 0; transition: opacity 0.7s ease;
    pointer-events: none; display: block;
  }
  .hero-slide.active { opacity: 1; pointer-events: auto; }
  /* Полоса баннера на 25% ниже самих картинок (3:1): картинка видна целиком —
     текст и кнопки нарисованы на ней, обрезать нельзя, — а бока закрывает её же
     размытая копия с плавным переходом. */
  .hero-slide-bg {
    position: absolute; inset: -24px; background-size: cover; background-position: center;
    filter: blur(18px) brightness(0.75);
  }
  .hero-slide img {
    position: relative; width: 100%; height: 100%; object-fit: contain; display: block; -webkit-user-drag: none;
    -webkit-mask-image: linear-gradient(90deg, transparent 12.5%, #000 16%, #000 84%, transparent 87.5%);
    mask-image: linear-gradient(90deg, transparent 12.5%, #000 16%, #000 84%, transparent 87.5%);
  }
  .hero-slider .sr-only {
    position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap;
  }
  .hero-dots {
    position: absolute; left: 12px; right: 12px; bottom: 8px; z-index: 2; display: flex; gap: 6px;
  }
  .hero-dot {
    flex: 1; height: 14px; padding: 6px 0; background: none; border: none; cursor: pointer; position: relative;
  }
  .hero-dot-track {
    position: absolute; left: 0; right: 0; top: 6px; height: 2px; border-radius: 1px;
    background: rgba(255,255,255,0.25); overflow: hidden;
  }
  .hero-dot-fill {
    position: absolute; inset: 0; width: 0; background: #f95bad;
    box-shadow: 0 0 5px 1px rgba(228,0,120,0.6);
  }
  .hero-dot.done .hero-dot-fill { width: 100%; }
  .hero-dot.active .hero-dot-fill { animation: hero-dot-progress linear forwards; }
  .hero-slider.paused .hero-dot.active .hero-dot-fill { animation-play-state: paused; }
  @keyframes hero-dot-progress { from { width: 0; } to { width: 100%; } }
  @media (max-width: 768px) {
    /* На телефоне баннер и так ~115px: оставляем пропорцию картинки, чтобы текст читался. */
    .hero-slider { margin: 8px 16px 0; aspect-ratio: 1600 / 533; }
    .hero-slide-bg { display: none; }
    .hero-slide img { -webkit-mask-image: none; mask-image: none; }
    .hero-dots { left: 8px; right: 8px; bottom: 4px; gap: 4px; }
  }
`;

export default function HeroSlider({ title }: { title: string }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchX = useRef<number | null>(null);
  const count = SLIDES.length;

  const go = useCallback((i: number) => setIndex(((i % count) + count) % count), [count]);

  // Автопрокрутка: следующий слайд — по окончании анимации полоски активной точки,
  // поэтому пауза при наведении продолжает отсчёт с того же места.

  const onTouchStart = (e: React.TouchEvent) => { touchX.current = e.touches[0].clientX; };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchX.current == null) return;
    const dx = e.changedTouches[0].clientX - touchX.current;
    touchX.current = null;
    if (Math.abs(dx) > 40) go(index + (dx < 0 ? 1 : -1));
  };

  return (
    <div
      className={`hero-slider${paused ? " paused" : ""}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <style>{SLIDER_CSS}</style>
      <h1 className="sr-only">{title}</h1>
      {SLIDES.map((s, i) => {
        const img = (
          <>
            <span className="hero-slide-bg" style={{ backgroundImage: `url("${s.src}")` }} aria-hidden />
            <img
              src={s.src}
              alt={s.alt}
              width={1600}
              height={533}
              loading={i === 0 ? "eager" : "lazy"}
              decoding="async"
              draggable={false}
            />
          </>
        );
        const cls = `hero-slide${i === index ? " active" : ""}`;
        return s.href ? (
          <a key={s.src} href={s.href} className={cls} aria-hidden={i !== index} tabIndex={i === index ? 0 : -1}>
            {img}
          </a>
        ) : (
          <div key={s.src} className={cls} aria-hidden={i !== index}>{img}</div>
        );
      })}
      <div className="hero-dots">
        {SLIDES.map((s, i) => (
          <button
            key={s.src}
            type="button"
            aria-label={`Slide ${i + 1}`}
            className={`hero-dot${i === index ? " active" : i < index ? " done" : ""}`}
            onClick={() => go(i)}
          >
            <span className="hero-dot-track">
              <span
                key={i === index ? `a${index}` : "i"}
                className="hero-dot-fill"
                style={i === index ? { animationDuration: `${INTERVAL_MS}ms` } : undefined}
                onAnimationEnd={i === index ? () => go(index + 1) : undefined}
              />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
