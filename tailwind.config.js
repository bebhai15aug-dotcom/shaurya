/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        shell: "#E2E1E0",
        canvas: "#F7F6F4",
        workspace: "#F7F6F4",
        rail: "#ECE9E5",
        panel: "#FFFFFF",
        surface: "#FFFFFF",
        "surface-2": "#F6F4F1",
        bubble: "#FFFFFF",
        raised: "#ECE9E5",
        hover: "#E6E2DD",
        selected: "#FFFFFF",
        line: "#E7E3DE",
        lineStrong: "#D6D1CA",
        ink: "#1D1D1F",
        body: "#3B3B3F",
        muted: "#6E6E73",
        faint: "#8A8A90",
        placeholder: "#A2A2A8",
        accent: "#DE6F27",
        accentHover: "#EA8039",
        accentSoft: "#B4551A",
        onAccent: "#FFFFFF",
        danger: "#D14343",
        ok: "#E8752D",
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          "Google Sans Flex",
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
        composer: "0 10px 34px rgba(31, 38, 66, 0.12), 0 1px 2px rgba(31, 38, 66, 0.05)",
        pop: "0 16px 44px rgba(31, 38, 66, 0.18), 0 2px 8px rgba(31, 38, 66, 0.08)",
        card: "0 1px 2px rgba(31, 38, 66, 0.04)",
        glow: "0 2px 14px rgba(232, 117, 45, 0.28)",
        float: "0 2px 10px rgba(31, 38, 66, 0.08), 0 1px 2px rgba(31, 38, 66, 0.05)",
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
