(function (root) {
  "use strict";

  class ToastManager {
    constructor(options = {}) {
      this.document = options.document || root.document;
      this.maxVisible = options.maxVisible || 4;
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
      while (this.items.length >= this.maxVisible) this.dismiss(this.items[0], true);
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
      close.setAttribute("aria-label", "关闭提示");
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
      element.classList.add("toast-leaving");
      setTimeout(() => element.remove(), 160);
    }

    clear() {
      for (const element of [...this.items]) this.dismiss(element, true);
    }
  }

  root.ToastManager = ToastManager;
})(typeof self !== "undefined" ? self : globalThis);
