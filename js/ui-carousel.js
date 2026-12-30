// Reusable center-focus peek carousel (touch swipe + mouse drag + arrows + dots + keyboard)
export class PeekCarousel {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.onFocusChange = options.onFocusChange || (() => {});
    this.onItemClick = options.onItemClick || (() => {});
    this.items = [];
    this.activeIndex = 0;
    this.slides = [];
    this.dots = [];
    this._raf = null;
    this._drag = { active: false, startX: 0, startScroll: 0, moved: 0 };

    this.container.innerHTML = "";
    this.container.classList.add("carousel-wrap");

    this.prevBtn = document.createElement("button");
    this.prevBtn.className = "carousel-arrow prev";
    this.prevBtn.type = "button";
    this.prevBtn.setAttribute("aria-label", "Previous card");
    this.prevBtn.textContent = "‹";

    this.nextBtn = document.createElement("button");
    this.nextBtn.className = "carousel-arrow next";
    this.nextBtn.type = "button";
    this.nextBtn.setAttribute("aria-label", "Next card");
    this.nextBtn.textContent = "›";

    this.track = document.createElement("div");
    this.track.className = "carousel-track";
    this.track.setAttribute("tabindex", "0");

    this.dotsEl = document.createElement("div");
    this.dotsEl.className = "carousel-dots";

    this.container.appendChild(this.prevBtn);
    this.container.appendChild(this.track);
    this.container.appendChild(this.nextBtn);
    this.container.appendChild(this.dotsEl);

    this._bindEvents();
  }

  _bindEvents() {
        this.track.addEventListener("scroll", () => {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = null;
        this._updateGeometry();
      });
    }, { passive: true });

    this.track.addEventListener("scrollend", () => this._updateGeometry());

    this.prevBtn.addEventListener("click", () => this.goTo(this.activeIndex - 1));
    this.nextBtn.addEventListener("click", () => this.goTo(this.activeIndex + 1));

    this.track.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") { e.preventDefault(); this.goTo(this.activeIndex - 1); }
      if (e.key === "ArrowRight") { e.preventDefault(); this.goTo(this.activeIndex + 1); }
    });

    // Desktop mouse drag-to-scroll
    this.track.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      this._drag = { active: true, startX: e.clientX, startScroll: this.track.scrollLeft, moved: 0 };
      this.track.style.scrollSnapType = "none";
      this.track.style.scrollBehavior = "auto";
    });
    window.addEventListener("mousemove", (e) => {
      if (!this._drag.active) return;
      const dx = e.clientX - this._drag.startX;
      this._drag.moved = Math.max(this._drag.moved, Math.abs(dx));
      this.track.scrollLeft = this._drag.startScroll - dx;
    });
    window.addEventListener("mouseup", () => {
      if (!this._drag.active) return;
      this._drag.active = false;
      this.track.style.scrollSnapType = "x mandatory";
      this.track.style.scrollBehavior = "smooth";
      if (this._drag.moved > 6) {
        // Snap gently to nearest card
        this.goTo(this._computeNearestIndex());
      }
    });

    window.addEventListener("resize", () => this._updateGeometry());
  }

  setSlides(slideNodes, initialIndex = 0) {
    this.track.innerHTML = "";
    this.dotsEl.innerHTML = "";
    this.slides = [];
    this.dots = [];
    this.items = slideNodes;

    if (!slideNodes.length) {
      this.prevBtn.classList.add("hidden");
      this.nextBtn.classList.add("hidden");
      this.activeIndex = 0;
      return;
    }

    this.prevBtn.classList.toggle("hidden", slideNodes.length <= 1);
    this.nextBtn.classList.toggle("hidden", slideNodes.length <= 1);

    slideNodes.forEach((node, idx) => {
      const slide = document.createElement("div");
      slide.className = "carousel-slide";
      slide.dataset.index = String(idx);
      slide.appendChild(node);

      slide.addEventListener("click", (e) => {
        if (this._drag.moved > 6) {
          this._drag.moved = 0;
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (idx !== this.activeIndex) {
          this.goTo(idx);
          return;
        }
        this.onItemClick(idx, slide, e);
      });

      this.track.appendChild(slide);
      this.slides.push(slide);

      if (slideNodes.length > 1) {
        const dot = document.createElement("button");
        dot.type = "button";
        dot.className = "carousel-dot";
        dot.setAttribute("aria-label", `Card ${idx + 1}`);
        dot.addEventListener("click", () => this.goTo(idx));
        this.dotsEl.appendChild(dot);
        this.dots.push(dot);
      }
    });

    const clamped = Math.max(0, Math.min(slideNodes.length - 1, initialIndex));
    this.activeIndex = clamped;
    requestAnimationFrame(() => {
      this._scrollToImmediate(clamped);
      this._updateGeometry(true);
    });
  }

  _slideCenter(slide) {
    return slide.offsetLeft + slide.offsetWidth / 2;
  }

  _computeNearestIndex() {
    if (!this.slides.length) return 0;
    const viewCenter = this.track.scrollLeft + this.track.clientWidth / 2;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < this.slides.length; i++) {
      const d = Math.abs(this._slideCenter(this.slides[i]) - viewCenter);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  }

  _scrollToImmediate(idx) {
    const slide = this.slides[idx];
    if (!slide) return;
    const prevBehavior = this.track.style.scrollBehavior;
    this.track.style.scrollBehavior = "auto";
    this.track.scrollLeft = this._slideCenter(slide) - this.track.clientWidth / 2;
    this.track.style.scrollBehavior = prevBehavior || "";
  }

  goTo(idx) {
    if (!this.slides.length) return;
    const target = Math.max(0, Math.min(this.slides.length - 1, idx));
    const slide = this.slides[target];
    this.track.scrollTo({
      left: this._slideCenter(slide) - this.track.clientWidth / 2,
      behavior: "smooth"
    });
  }

  refreshGeometry() {
    this._updateGeometry(false);
  }

  _updateGeometry(forceCallback = false) {
    if (!this.slides.length) return;
    const viewCenter = this.track.scrollLeft + this.track.clientWidth / 2;
    const step = Math.max(120, this.slides[0].offsetWidth - 32);

    let best = 0;
    let bestDist = Infinity;

    for (let i = 0; i < this.slides.length; i++) {
      const s = this.slides[i];
      const rawDist = Math.abs(this._slideCenter(s) - viewCenter);
      if (rawDist < bestDist) { bestDist = rawDist; best = i; }
      const settled = rawDist < 3;
      const d = settled ? 0 : Math.min(rawDist / step, 2.2);
      const scale = settled ? 1 : Math.max(0.76, 1 - 0.16 * d);
      const opacity = settled ? 1 : Math.max(0.45, 1 - 0.34 * d);
      const z = Math.max(1, Math.round(10 - d * 3));
      s.style.setProperty("--dist-scale", scale.toFixed(3));
      s.style.setProperty("--dist-opacity", opacity.toFixed(3));
      s.style.setProperty("--dist-z", String(z));
      s.classList.toggle("is-focused", false);
      s.classList.toggle("is-settled", settled);
    }

    if (this.slides[best]) this.slides[best].classList.add("is-focused");

    this.dots.forEach((dot, idx) => dot.classList.toggle("is-active", idx === best));
    this.prevBtn.disabled = best <= 0;
    this.nextBtn.disabled = best >= this.slides.length - 1;

    if (best !== this.activeIndex || forceCallback) {
      this.activeIndex = best;
      this.onFocusChange(best);
    }
  }
}
