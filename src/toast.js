(function (root) {
  "use strict";

  class ToastManager {
    constructor(options = {}) {
      this.document = options.document || root.document;
      this.maxVisible = options.maxVisible || 4;
      this.fadeDuration = options.fadeDuration ?? options.exitDuration ?? 140;
      this.collapseDuration = options.collapseDuration ?? options.exitDuration ?? 220;
      this.durations = { info: 2600, success: 3000, error: 4200, ...options.durations };
      this.items = [];
      this.container = this.document.createElement("div");
      this.container.className = "toast-container";
      this.container.setAttribute("aria-live", "polite");
      this.container.setAttribute("aria-atomic", "false");
      this.document.body.append(this.container);
    }

    info(message, options) { return this.show(message, "info", options); }
    success(message, options) { return this.show(message, "success", options); }
    error(message, options) { return this.show(message, "error", options); }

    show(message, type = "info", options = {}) {
      const normalizedType = ["info", "success", "error"].includes(type) ? type : "info";
      while (this.items.length >= this.maxVisible) this.dismiss(this.items[0]);
      const element = this.document.createElement("div");
      element.className = `toast toast-${normalizedType}`;
      element.setAttribute("role", normalizedType === "error" ? "alert" : "status");

      const indicator = this.document.createElement("span");
      indicator.className = "toast-indicator";
      indicator.setAttribute("aria-hidden", "true");
      indicator.textContent = normalizedType === "success" ? "✓" : normalizedType === "error" ? "×" : "i";

      const text = this.document.createElement("span");
      text.className = "toast-message";
      text.textContent = String(message || "");

      const close = this.document.createElement("button");
      close.type = "button";
      close.className = "toast-close";
      close.setAttribute("aria-label", "Dismiss notification");
      close.textContent = "×";
      close.addEventListener("click", () => this.dismiss(element));

      element.append(indicator, text, close);
      this.container.append(element);
      this.items.push(element);
      const duration = options.duration ?? this.durations[normalizedType];
      if (duration > 0) element.toastTimer = setTimeout(() => this.dismiss(element), duration);
      return { element, close: (immediate = false) => this.dismiss(element, immediate) };
    }

    dismiss(element, immediate = false) {
      if (!element || !this.items.includes(element)) return;
      clearTimeout(element.toastTimer);
      this.items = this.items.filter((item) => item !== element);
      if (immediate) {
        element.remove();
        return;
      }
      const height = element.getBoundingClientRect?.().height || element.offsetHeight || element.scrollHeight || 0;
      element.style.height = `${height}px`;
      element.style.overflow = "hidden";
      // Commit the current rendered height before switching to zero. Without
      // this layout read, browsers may batch both writes and skip the collapse.
      element.getBoundingClientRect?.();
      const nextFrame = root.requestAnimationFrame || ((callback) => setTimeout(callback, 0));
      nextFrame(() => {
        element.classList.add("toast-leaving");
        element.toastFadeTimer = setTimeout(() => {
          element.classList.add("toast-collapsing");
          element.toastExitTimer = setTimeout(() => element.remove(), this.collapseDuration);
        }, this.fadeDuration);
      });
    }

    clear() {
      for (const element of [...this.items]) this.dismiss(element, true);
    }
  }

  root.ToastManager = ToastManager;
})(typeof self !== "undefined" ? self : globalThis);
