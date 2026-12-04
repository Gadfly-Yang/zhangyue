/* 万象 · 汪洋 入口页交互
   左侧粒子、指针视差、键盘选择、进入转场。全部可选，禁用 JS 也能用链接。 */
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const doors = Array.from(document.querySelectorAll('.door'));
  if (!doors.length) return;

  const root = document.documentElement;
  const off = { x: 0, y: 0 };   // 视差偏移，-1..1
  let entering = false;

  /* ── 左侧尘埃 ───────────────────────────── */
  const canvas = document.querySelector('.dust');
  if (canvas) {
    const ctx = canvas.getContext('2d', { alpha: true });
    const COLORS = ['102,224,255', '255,209,102', '238,244,255'];
    let w = 0, h = 0, dpr = 1, parts = [], raf = 0, last = 0, running = false;

    const seed = () => {
      const n = Math.round(Math.min(170, Math.max(36, (w * h) / 7000)));
      parts = Array.from({ length: n }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 0.6 + Math.random() * 1.6,
        halo: Math.random() < 0.16 ? 2.6 + Math.random() * 3.4 : 0,
        a: 0.16 + Math.random() * 0.46,
        c: COLORS[(Math.random() * COLORS.length) | 0],
        vx: (Math.random() - 0.5) * 9,
        vy: -2 - Math.random() * 9,
        tw: Math.random() * 6.28,
      }));
    };

    const size = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      if (!w || !h) return false;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed();
      return true;
    };

    const draw = (t) => {
      const dt = last ? Math.min(0.05, (t - last) / 1000) : 0.016;
      last = t;
      ctx.clearRect(0, 0, w, h);

      for (const p of parts) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y < -14) { p.y = h + 14; p.x = Math.random() * w; }
        if (p.x < -14) p.x = w + 14;
        else if (p.x > w + 14) p.x = -14;
      }

      const ox = off.x * 16, oy = off.y * 12;

      if (w > 620) {
        ctx.lineWidth = 0.6;
        for (let i = 0; i < parts.length; i++) {
          const a = parts[i];
          for (let j = i + 1; j < parts.length; j++) {
            const b = parts[j];
            const dx = a.x - b.x, dy = a.y - b.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < 15000) {
              const k = 1 - d2 / 15000;
              ctx.strokeStyle = 'rgba(150,200,255,' + (k * 0.115).toFixed(3) + ')';
              ctx.beginPath();
              ctx.moveTo(a.x + ox * 0.6, a.y + oy * 0.6);
              ctx.lineTo(b.x + ox * 0.6, b.y + oy * 0.6);
              ctx.stroke();
            }
          }
        }
      }

      for (const p of parts) {
        const tw = 0.72 + 0.28 * Math.sin(t / 1600 + p.tw);
        const x = p.x + ox, y = p.y + oy;
        if (p.halo) {
          ctx.fillStyle = 'rgba(' + p.c + ',' + (p.a * tw * 0.1).toFixed(3) + ')';
          ctx.beginPath();
          ctx.arc(x, y, p.halo, 0, 6.2832);
          ctx.fill();
        }
        ctx.fillStyle = 'rgba(' + p.c + ',' + (p.a * tw).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(x, y, p.r, 0, 6.2832);
        ctx.fill();
      }
    };

    const loop = (t) => { draw(t); raf = requestAnimationFrame(loop); };
    const start = () => {
      if (running) return;
      running = true;
      last = 0;
      raf = requestAnimationFrame(loop);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    if (size()) {
      if (reduce.matches) draw(0);
      else start();
    }
    addEventListener('resize', () => { if (size() && reduce.matches) draw(0); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else if (!reduce.matches) start();
    });
  }

  /* ── 指针视差 ───────────────────────────── */
  if (fine.matches && !reduce.matches) {
    let tx = 0, ty = 0, mx = 0, my = 0, raf = 0;
    const step = () => {
      raf = 0;
      mx += (tx - mx) * 0.075;
      my += (ty - my) * 0.075;
      off.x = mx;
      off.y = my;
      root.style.setProperty('--px', mx.toFixed(3));
      root.style.setProperty('--py', my.toFixed(3));
      if (Math.abs(tx - mx) > 0.002 || Math.abs(ty - my) > 0.002) raf = requestAnimationFrame(step);
    };
    addEventListener('pointermove', (e) => {
      tx = (e.clientX / innerWidth - 0.5) * 2;
      ty = (e.clientY / innerHeight - 0.5) * 2;
      if (!raf) raf = requestAnimationFrame(step);
    }, { passive: true });
  }

  /* ── 键盘 ───────────────────────────────── */
  const focusDoor = (i) => doors[i].focus({ preventScroll: true });
  addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const i = doors.indexOf(document.activeElement);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      focusDoor(i < 0 ? 0 : (i + 1) % doors.length);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      focusDoor(i < 0 ? doors.length - 1 : (i - 1 + doors.length) % doors.length);
    } else if (e.key === 'Enter' && i < 0) {
      e.preventDefault();
      focusDoor(0);
    }
  });

  /* ── 进入：预取 + 转场 ───────────────────── */
  const prefetched = new Set();
  const prefetch = (door) => {
    const href = door.getAttribute('href');
    if (!href || prefetched.has(href)) return;
    prefetched.add(href);
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = href;
    document.head.append(link);
  };

  doors.forEach((door, idx) => {
    const warm = () => prefetch(door);
    door.addEventListener('pointerenter', warm, { once: true });
    door.addEventListener('focus', warm, { once: true });

    door.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (entering) return;
      if (reduce.matches) {
        location.href = door.getAttribute('href');
        return;
      }
      entering = true;
      document.body.dataset.entering = idx === 0 ? 'wx' : 'wy';
      setTimeout(() => { location.href = door.getAttribute('href'); }, 520);
    });
  });

  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    entering = false;
    delete document.body.dataset.entering;
  });
})();
