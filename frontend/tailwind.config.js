/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: "var(--color-primary)",
          hover: "var(--color-primary-hover)",
          active: "var(--color-primary-active)",
          light: "var(--color-primary-light)",
          foreground: "var(--color-primary-foreground)",
        },
        secondary: {
          DEFAULT: "var(--color-secondary)",
          hover: "var(--color-secondary-hover)",
          foreground: "var(--color-secondary-foreground)",
        },
        background: {
          DEFAULT: "var(--color-background)",
          subtle: "var(--color-background-subtle)",
        },
        surface: {
          DEFAULT: "var(--color-surface)",
          card: "var(--color-surface-card)",
          muted: "var(--color-surface-muted)",
          hover: "var(--color-surface-hover)",
        },
        border: {
          DEFAULT: "var(--color-border)",
          subtle: "var(--color-border-subtle)",
        },
        text: {
          DEFAULT: "var(--color-text)",
          muted: "var(--color-text-muted)",
          subtle: "var(--color-text-subtle)",
          inverted: "var(--color-text-inverted)",
        },
        muted: "var(--color-text-muted)",
        success: {
          DEFAULT: "var(--color-success)",
          surface: "var(--color-success-surface)",
          text: "var(--color-success-text)",
        },
        warning: {
          DEFAULT: "var(--color-warning)",
          surface: "var(--color-warning-surface)",
          text: "var(--color-warning-text)",
        },
        danger: {
          DEFAULT: "var(--color-danger)",
          surface: "var(--color-danger-surface)",
          text: "var(--color-danger-text)",
          foreground: "var(--color-danger-foreground)",
        },
        info: {
          DEFAULT: "var(--color-info)",
          surface: "var(--color-info-surface)",
          text: "var(--color-info-text)",
        },
      },
      borderRadius: {
        sm: "var(--radius-sm)",
        DEFAULT: "var(--radius-md)",
        md: "var(--radius-md)",
        lg: "var(--radius-lg)",
        xl: "var(--radius-xl)",
        full: "var(--radius-full)",
      },
      fontFamily: {
        base: ["var(--font-family-base)", "sans-serif"],
        heading: ["var(--font-family-heading)", "sans-serif"],
      },
      ringOffsetColor: {
        background: "var(--color-background)",
      },
      // The three dots of the chat "thinking" state (step 6b-13). The only decorative animation of the chat page. Each name carries its
      // own delay, so the dots take turns without an inline style. Used only as motion-safe:animate-thinking-dot*.
      keyframes: {
        "thinking-dot": {
          "0%, 80%, 100%": { opacity: "0.35", transform: "translateY(0)" },
          "40%": { opacity: "1", transform: "translateY(-0.25rem)" },
        },
      },
      animation: {
        "thinking-dot": "thinking-dot 1.2s ease-in-out infinite",
        "thinking-dot-b": "thinking-dot 1.2s ease-in-out 0.15s infinite",
        "thinking-dot-c": "thinking-dot 1.2s ease-in-out 0.3s infinite",
      },
    },
  },
  plugins: [],
};
