/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        shell: "#F3F3F1",
        canvas: "#FBFBFA",
        workspace: "#FBFBFA",
        rail: "#E9E9E6",
        panel: "#FFFFFF",
        surface: "#FFFFFF",
        "surface-2": "#F5F5F3",
        bubble: "#F1F1EF",
        raised: "#EDEDEB",
        hover: "#E8E8E5",
        selected: "#E8E8E5",
        line: "#E5E5E2",
        lineStrong: "#D4D4D0",
        ink: "#252725",
        body: "#3A3D3A",
        muted: "#5C5F5C",
        faint: "#6C6F6C",
        placeholder: "#747774",
        accent: "#6DA34D",
        accentHover: "#7CB356",
        accentSoft: "#4C7A30",
        onAccent: "#FFFFFF",
        danger: "#C03A3A",
        ok: "#6DA34D",
      },
      fontFamily: {
        sans: [
          "Google Sans Flex",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "system-ui",
          "sans-serif",
        ],
        mono: ["DM Mono", "SF Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      borderRadius: {
        md: "6px",
        lg: "8px",
        xl: "12px",
        "2xl": "14px",
        "3xl": "18px",
      },
      boxShadow: {
        composer: "0 1px 2px rgba(20, 35, 28, 0.05), 0 4px 14px rgba(20, 35, 28, 0.05)",
        pop: "0 10px 32px rgba(20, 35, 28, 0.16), 0 2px 6px rgba(20, 35, 28, 0.08)",
        card: "0 1px 2px rgba(20, 35, 28, 0.04)",
      },
      keyframes: {
        pulseSoft: {
          "0%, 100%": { opacity: "0.4" },
          "50%": { opacity: "1" },
        },
        fadeUp: {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        slideUp: {
          from: { opacity: "0", transform: "translateY(6px) scale(0.985)" },
          to: { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        shimmer: {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
      },
      animation: {
        pulseSoft: "pulseSoft 1.5s ease-in-out infinite",
        fadeUp: "fadeUp 160ms cubic-bezier(0.22, 1, 0.36, 1) both",
        slideUp: "slideUp 160ms cubic-bezier(0.22, 1, 0.36, 1) both",
      },
    },
  },
  plugins: [],
};
