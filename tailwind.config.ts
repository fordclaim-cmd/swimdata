import type { Config } from "tailwindcss";

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        // Jobber Atlantis typography
        sans: ["Inter", "Helvetica Neue", "Arial", "system-ui", "sans-serif"],
        display: ["Poppins", "Inter", "Helvetica Neue", "system-ui", "sans-serif"],
      },
      colors: {
              // SoFi-inspired marketing palette (used only by the public marketing site)
              sofi: {
                blue: "#0066FF",
                "blue-hover": "#0052CC",
                tile: "#E6F0FF",     // ultra-light blue icon tile
                tint: "#F5F8FF",     // cool alternate-section background
                yellow: "#FFD400",   // bright sunshine accent
                "yellow-hover": "#F5C400",
                navy: "#0A1F3F",     // ink, never pure black
                slate: "#5A6878",    // muted sub-copy
                hairline: "#E5EAF2", // border
                check: "#16A34A",    // green success ticks
              },
              // Sunshine accent, exposed through the CSS-variable contract so the
        // app can use it the same way marketing uses `sofi-yellow`.
        "brand-accent": {
          DEFAULT: "hsl(var(--brand-accent))",
          foreground: "hsl(var(--brand-accent-foreground))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        heading: "hsl(197 90% 12%)",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
          // Blue--dark / blue--800 for pressed states
          hover: "hsl(207 70% 26%)",
          active: "hsl(207 74% 19%)",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        success: {
          DEFAULT: "hsl(107 58% 33%)",
          foreground: "hsl(0 0% 100%)",
          surface: "hsl(109 28% 92%)",
          "on-surface": "hsl(107 64% 16%)",
        },
        warning: {
          DEFAULT: "hsl(51 64% 49%)",
          foreground: "hsl(51 64% 24%)",
          surface: "hsl(52 64% 89%)",
          "on-surface": "hsl(51 64% 24%)",
        },
        critical: {
          DEFAULT: "hsl(6 64% 51%)",
          surface: "hsl(7 63% 95%)",
          "on-surface": "hsl(6 100% 24%)",
        },
        info: {
          DEFAULT: "hsl(207 79% 57%)",
          foreground: "hsl(0 0% 100%)",
          surface: "hsl(207 87% 94%)",
          "on-surface": "hsl(207 61% 34%)",
        },
        gold: {
          DEFAULT: "hsl(var(--gold))",
          foreground: "hsl(var(--gold-foreground))",
          light: "hsl(var(--gold-light))",
        },
        aqua: {
          DEFAULT: "hsl(var(--aqua))",
          foreground: "hsl(var(--aqua-foreground))",
          light: "hsl(var(--aqua-light))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
      },
      borderRadius: {
        lg: "0.5rem",   // 8px  — Atlantis radius-base (buttons/inputs)
        md: "6px",
        sm: "4px",      // 4px  — Atlantis radius-small
        xl: "12px",
        "2xl": "16px",  // 16px — Atlantis radius-large
        "3xl": "24px",  // 24px — Atlantis radius-larger
      },
      boxShadow: {
        // Jobber Atlantis elevation scale
        low: "0px 1px 2px rgba(0, 0, 0, 0.25), 0px 0px 2px rgba(0, 0, 0, 0.1)",
        base: "0px 1px 4px 0px rgba(0, 0, 0, 0.1), 0px 4px 12px 0px rgba(0, 0, 0, 0.05)",
        high: "0px 16px 16px 0px rgba(0, 0, 0, 0.075), 0px 0px 8px 0px rgba(0, 0, 0, 0.05)",
      },
      keyframes: {
        "accordion-down": {
          from: {
            height: "0",
          },
          to: {
            height: "var(--radix-accordion-content-height)",
          },
        },
        "accordion-up": {
          from: {
            height: "var(--radix-accordion-content-height)",
          },
          to: {
            height: "0",
          },
        },
        "fade-in-up": {
          from: {
            opacity: "0",
            transform: "translateY(var(--fade-in-y, 8px))",
          },
          to: {
            opacity: "1",
            transform: "translateY(0)",
          },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "fade-in-up": "fade-in-up 250ms ease-out both",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
} satisfies Config;
